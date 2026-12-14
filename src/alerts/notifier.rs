//! Delivery: a bounded queue, one worker, bounded retries.
//!
//! There is one receiver, so when it cannot be reached nothing can be delivered:
//! the worker keeps trying the first notification, with pauses that grow to a
//! quarter of an hour, for up to a day. When the receiver answers, but with an
//! error, the trouble may be that one message, so the others get their turn first.
//! Meanwhile the queue holds what follows. A
//! repeat of an alert replaces the queued one it repeats, and if the queue still
//! fills, reports go before alerts. All of it is one task and at most one
//! connection, however long the receiver is away.

use super::client::{Client, DeliveryError};
use super::metrics::AlertMetrics;
use super::payload::{Notification, PayloadFormat};
use super::policy::Target;
use super::{Clock, Secret};
use std::collections::VecDeque;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;
use tokio::sync::{Notify, watch};

/// Smallest queue. It grows with the number of sites, since all their reports
/// fall due at the same moment.
pub const MIN_QUEUE_CAPACITY: usize = 64;

/// How long a notification is kept for a receiver that cannot be reached.
const GIVE_UP_AFTER: chrono::Duration = chrono::Duration::hours(24);
/// Longest pause between rounds of attempts.
const LONGEST_PAUSE: Duration = Duration::from_mins(15);

/// How a notification is sent and re-sent.
pub struct DeliveryPolicy {
    pub target: Target,
    pub secret: Option<Secret>,
    pub format: PayloadFormat,
    /// Attempts per notification, including the first.
    pub max_attempts: u32,
    /// Delay before the second attempt; doubles each time.
    pub backoff_base: Duration,
    /// Longest delay between attempts.
    pub backoff_cap: Duration,
    /// Pause after a round of `max_attempts` failed; doubles each time, up to
    /// a quarter of an hour.
    pub round_pause: Duration,
}

/// The wait before retry number `attempt` (1 = after the first failure).
///
/// Exponential with "equal jitter": half the delay is fixed, half is random,
/// so retries from many instances do not synchronise and the delay still grows.
/// `unit` is a uniform number in `[0, 1]`; it is a parameter so the schedule is
/// testable.
pub fn backoff(attempt: u32, base: Duration, cap: Duration, unit: f64) -> Duration {
    let doubled = base.saturating_mul(1u32 << attempt.saturating_sub(1).min(20));
    let full = doubled.min(cap);
    let half = full / 2;
    half + half.mul_f64(unit.clamp(0.0, 1.0))
}

/// Sends notifications one at a time with retries.
pub struct Deliverer {
    client: Client,
    policy: DeliveryPolicy,
    clock: Arc<dyn Clock>,
    metrics: Arc<AlertMetrics>,
}

impl Deliverer {
    pub fn new(
        client: Client,
        policy: DeliveryPolicy,
        clock: Arc<dyn Clock>,
        metrics: Arc<AlertMetrics>,
    ) -> Self {
        Self {
            client,
            policy,
            clock,
            metrics,
        }
    }

    /// `scheme://host` of the receiver, for logs.
    pub fn target_display(&self) -> String {
        self.policy.target.display()
    }

    /// One attempt. Each attempt carries a fresh timestamp and signature.
    async fn attempt(&self, n: &Notification, body: &[u8]) -> Result<u16, DeliveryError> {
        let timestamp = self.clock.now().timestamp();
        let signature = self
            .policy
            .secret
            .as_ref()
            .map(|s| super::sign::signature(s.expose(), timestamp, body));
        let timestamp_text = timestamp.to_string();
        let user_agent = concat!("mallard-metrics/", env!("CARGO_PKG_VERSION"));
        let mut headers: Vec<(&str, &str)> = vec![
            ("Content-Type", "application/json"),
            ("User-Agent", user_agent),
            ("X-Mallard-Event", n.kind.as_str()),
            ("X-Mallard-Delivery", &n.delivery_id),
            ("X-Mallard-Timestamp", &timestamp_text),
        ];
        if let Some(sig) = &signature {
            headers.push(("X-Mallard-Signature", sig));
        }
        self.client.post(&self.policy.target, &headers, body).await
    }

    /// Deliver `n`, retrying transient failures until `max_attempts`, a
    /// permanent failure, or `closing` turning true. Updates the counters.
    pub async fn deliver(
        &self,
        n: &Notification,
        closing: &mut watch::Receiver<bool>,
    ) -> Result<u32, DeliveryError> {
        let body = n.body(self.policy.format);
        let host = self.policy.target.display();
        let mut attempt = 0u32;
        loop {
            attempt += 1;
            match self.attempt(n, &body).await {
                Ok(status) => {
                    let at = u64::try_from(self.clock.now().timestamp()).unwrap_or(0);
                    self.metrics.sent(n.kind, at);
                    tracing::info!(
                        kind = n.kind.as_str(),
                        target = %host,
                        status,
                        attempt,
                        "Webhook notification delivered"
                    );
                    return Ok(attempt);
                }
                Err(e) => {
                    let last = attempt >= self.policy.max_attempts || !e.retryable();
                    if last || *closing.borrow() {
                        self.metrics.failed(n.kind);
                        tracing::warn!(
                            kind = n.kind.as_str(),
                            target = %host,
                            attempt,
                            error = %e,
                            "Webhook notification abandoned"
                        );
                        return Err(e);
                    }
                    let wait = backoff(
                        attempt,
                        self.policy.backoff_base,
                        self.policy.backoff_cap,
                        rand::random_range(0.0..=1.0),
                    );
                    tracing::warn!(
                        kind = n.kind.as_str(),
                        target = %host,
                        attempt,
                        retry_in_ms = u64::try_from(wait.as_millis()).unwrap_or(u64::MAX),
                        error = %e,
                        "Webhook delivery failed; will retry"
                    );
                    tokio::select! {
                        () = tokio::time::sleep(wait) => {}
                        _ = closing.changed() => {
                            self.metrics.failed(n.kind);
                            return Err(e);
                        }
                    }
                }
            }
        }
    }
}

struct Inner {
    queue: parking_lot::Mutex<VecDeque<Notification>>,
    capacity: usize,
    wake: Notify,
    closed: AtomicBool,
    metrics: Arc<AlertMetrics>,
}

/// The producer side of the queue. Cloning shares the queue.
#[derive(Clone)]
pub struct Notifier {
    inner: Arc<Inner>,
}

impl Notifier {
    pub fn new(capacity: usize, metrics: Arc<AlertMetrics>) -> Self {
        Self {
            inner: Arc::new(Inner {
                queue: parking_lot::Mutex::new(VecDeque::new()),
                capacity: capacity.max(1),
                wake: Notify::new(),
                closed: AtomicBool::new(false),
                metrics,
            }),
        }
    }

    /// Queue `n` without waiting. Never blocks the evaluator: a full queue
    /// discards its oldest entry, and a closed one discards `n`.
    pub fn enqueue(&self, n: Notification) {
        if self.inner.closed.load(Ordering::Acquire) {
            self.inner.metrics.dropped(n.kind);
            return;
        }
        let depth = {
            let mut queue = self.inner.queue.lock();
            if n.repeats
                && let Some(same) = queue
                    .iter_mut()
                    .find(|q| q.alert_id.is_some() && q.alert_id == n.alert_id && q.kind == n.kind)
            {
                *same = n;
                return;
            }
            if queue.len() >= self.inner.capacity {
                let expendable = queue
                    .iter()
                    .position(|q| q.kind == super::metrics::Kind::Report);
                if let Some(old) = queue.remove(expendable.unwrap_or(0)) {
                    self.inner.metrics.dropped(old.kind);
                    tracing::warn!(
                        kind = old.kind.as_str(),
                        "Webhook queue full; discarded a notification"
                    );
                }
            }
            queue.push_back(n);
            queue.len()
        };
        self.inner.metrics.set_queue_depth(depth);
        self.inner.wake.notify_one();
    }

    /// Take the next notification, if any.
    pub fn pop(&self) -> Option<Notification> {
        let (item, depth) = {
            let mut queue = self.inner.queue.lock();
            (queue.pop_front(), queue.len())
        };
        self.inner.metrics.set_queue_depth(depth);
        item
    }

    /// Queue length.
    pub fn len(&self) -> usize {
        self.inner.queue.lock().len()
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    /// Stop accepting work and count whatever is still queued as dropped.
    pub fn close(&self) {
        self.inner.closed.store(true, Ordering::Release);
        while let Some(n) = self.pop() {
            self.inner.metrics.dropped(n.kind);
        }
        self.inner.wake.notify_waiters();
        self.inner.wake.notify_one();
    }

    pub fn is_closed(&self) -> bool {
        self.inner.closed.load(Ordering::Acquire)
    }

    /// Put back a notification that could not be delivered.
    ///
    /// To the front when the receiver cannot be reached, since nothing else would
    /// get through either. When it answered with an error, the trouble may be this
    /// one message, so the others go first. An alert takes its own later messages
    /// along: "resolved" must not arrive before "firing".
    fn put_back(&self, n: Notification, others_first: bool) {
        let depth = {
            let mut queue = self.inner.queue.lock();
            if self.is_closed() {
                self.inner.metrics.dropped(n.kind);
                return;
            }
            if others_first {
                let same = |q: &Notification| q.alert_id.is_some() && q.alert_id == n.alert_id;
                let (own, others): (Vec<_>, Vec<_>) = queue.drain(..).partition(same);
                queue.extend(others);
                queue.push_back(n);
                queue.extend(own);
            } else {
                queue.push_front(n);
            }
            queue.len()
        };
        self.inner.metrics.set_queue_depth(depth);
    }

    /// Run the delivery loop until [`Notifier::close`] and `closing` say stop.
    pub async fn run_worker(self, deliverer: Deliverer, mut closing: watch::Receiver<bool>) {
        let first_pause = deliverer.policy.round_pause;
        let mut pause = first_pause;
        // How many messages in a row the receiver has answered with an error.
        let mut refused = 0;
        loop {
            let next = loop {
                if let Some(n) = self.pop() {
                    break Some(n);
                }
                if self.is_closed() || *closing.borrow() {
                    break None;
                }
                tokio::select! {
                    () = self.inner.wake.notified() => {}
                    _ = closing.changed() => {}
                }
            };
            let Some(n) = next else { return };
            // Each round is counted and logged by `deliver`.
            let Err(e) = deliverer.deliver(&n, &mut closing).await else {
                pause = first_pause;
                refused = 0;
                continue;
            };
            if self.is_closed() {
                return;
            }
            if !e.retryable() || deliverer.clock.now() - n.created > GIVE_UP_AFTER {
                continue;
            }
            let answered = matches!(e, DeliveryError::Status(_));
            self.put_back(n, answered);
            if answered {
                refused += 1;
                if refused < self.len() {
                    continue;
                }
                refused = 0;
            }
            tokio::select! {
                () = tokio::time::sleep(pause) => {}
                // A new message deserves a try if the receiver does answer.
                () = self.inner.wake.notified(), if answered => {}
                _ = closing.changed() => {}
            }
            pause = (pause * 2).min(LONGEST_PAUSE);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::metrics::Kind;
    use super::*;

    #[test]
    fn backoff_doubles_stays_under_the_cap_and_is_jittered() {
        let base = Duration::from_secs(1);
        let cap = Duration::from_secs(30);
        for attempt in 1..=10 {
            let lo = backoff(attempt, base, cap, 0.0);
            let hi = backoff(attempt, base, cap, 1.0);
            let full = base.saturating_mul(1 << (attempt - 1)).min(cap);
            assert_eq!(hi, full, "attempt {attempt}");
            assert_eq!(lo, full / 2, "attempt {attempt}");
            assert!(hi <= cap);
        }
        assert_eq!(backoff(1, base, cap, 1.0), Duration::from_secs(1));
        assert_eq!(backoff(3, base, cap, 1.0), Duration::from_secs(4));
        assert_eq!(backoff(30, base, cap, 1.0), cap);
        assert_eq!(
            backoff(500, base, cap, 7.0),
            cap,
            "no overflow, unit clamped"
        );
    }

    fn note(kind: Kind) -> Notification {
        let mut n = Notification::test(chrono::Utc::now());
        n.kind = kind;
        n
    }

    #[test]
    fn a_full_queue_gives_up_reports_before_alerts_and_counts_them() {
        let metrics = Arc::new(AlertMetrics::default());
        let q = Notifier::new(2, Arc::clone(&metrics));
        q.enqueue(note(Kind::Alert));
        q.enqueue(note(Kind::Report));
        q.enqueue(note(Kind::Resolved));
        assert_eq!(q.len(), 2);
        assert_eq!(metrics.dropped_count(Kind::Report), 1);
        assert_eq!(metrics.dropped_count(Kind::Alert), 0);
        assert_eq!(q.pop().unwrap().kind, Kind::Alert);
        assert_eq!(q.pop().unwrap().kind, Kind::Resolved);
    }

    #[test]
    fn a_repeat_replaces_the_queued_alert_it_repeats() {
        let q = Notifier::new(4, Arc::default());
        let alert = |id: &str, repeats: bool, text: &str| Notification {
            alert_id: Some(id.to_string()),
            repeats,
            text: text.to_string(),
            ..note(Kind::Alert)
        };
        q.enqueue(alert("a", false, "a, first"));
        q.enqueue(alert("b", false, "b, first"));
        q.enqueue(alert("a", true, "a, again"));
        let texts: Vec<String> = std::iter::from_fn(|| q.pop()).map(|n| n.text).collect();
        assert_eq!(texts, ["a, again", "b, first"]);
    }

    #[test]
    fn a_refused_message_lets_the_others_pass_but_not_its_own_sequel() {
        let q = Notifier::new(8, Arc::default());
        let about = |id: &str, kind: Kind| Notification {
            alert_id: Some(id.to_string()),
            ..note(kind)
        };
        q.enqueue(about("a", Kind::Alert));
        let refused = q.pop().unwrap();
        q.enqueue(about("a", Kind::Resolved));
        q.enqueue(about("b", Kind::Alert));
        q.put_back(refused, true);
        let order: Vec<_> = std::iter::from_fn(|| q.pop())
            .map(|n| (n.alert_id.unwrap(), n.kind))
            .collect();
        let expected = [
            ("b", Kind::Alert),
            ("a", Kind::Alert),
            ("a", Kind::Resolved),
        ];
        assert_eq!(order, expected.map(|(id, kind)| (id.to_string(), kind)));
    }

    #[test]
    fn a_closed_queue_refuses_and_counts() {
        let metrics = Arc::new(AlertMetrics::default());
        let q = Notifier::new(4, Arc::clone(&metrics));
        q.enqueue(note(Kind::Alert));
        q.close();
        assert!(q.is_empty());
        assert_eq!(metrics.dropped_count(Kind::Alert), 1);
        q.enqueue(note(Kind::Alert));
        assert!(q.is_empty());
        assert_eq!(metrics.dropped_count(Kind::Alert), 2);
    }
}

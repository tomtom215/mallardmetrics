//! Downloads: daily summaries, raw events, and Parquet.
//!
//! Raw and Parquet exports can be large, so they are written to a file first and
//! sent afterwards. The query then holds its reader connection and the tier lock
//! only for as long as it runs, not for as long as the client takes to download:
//! a flush waits for that lock, and every later query waits behind the flush.

use crate::api::errors::{ApiError, ApiQuery};
use crate::api::stats::{
    DEFAULT_EXPORT_LIMIT, StatsParams, default_period, parse_filters, run_scoped,
};
use crate::ingest::handler::AppState;
use crate::query::scoped::ColdReads;
use crate::query::{QueryScope, export, parquet_export};
use axum::body::{Body, Bytes};
use axum::extract::State;
use axum::http::{HeaderValue, header};
use axum::response::IntoResponse;
use serde::Deserialize;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

/// Longest a client may take to download an export file.
const DOWNLOAD_LIMIT: Duration = Duration::from_secs(600);

/// Longest a client may go without taking any of it. The next export waits for
/// this one, so a stalled client must not hold it up for the whole limit.
const STALL_LIMIT: Duration = Duration::from_secs(30);

/// Parameters for the export endpoint.
#[derive(Debug, Deserialize)]
pub struct ExportParams {
    pub site_id: String,
    #[serde(default = "default_period")]
    pub period: String,
    pub start_date: Option<String>,
    pub end_date: Option<String>,
    /// `csv` (default) or `json`.
    #[serde(default = "default_export_format")]
    pub format: String,
    /// `daily` (default) or `raw`.
    #[serde(default = "default_export_kind")]
    pub kind: String,
    pub limit: Option<usize>,
    /// Segment filters, e.g. `browsers==Chrome;countries!=US`.
    pub filters: Option<String>,
}

fn default_export_format() -> String {
    "csv".to_string()
}

fn default_export_kind() -> String {
    "daily".to_string()
}

/// GET /api/stats/export — download analytics data.
pub async fn get_export(
    State(state): State<Arc<AppState>>,
    ApiQuery(params): ApiQuery<ExportParams>,
) -> Result<impl IntoResponse, ApiError> {
    let common = StatsParams {
        site_id: params.site_id.clone(),
        period: params.period.clone(),
        start_date: params.start_date.clone(),
        end_date: params.end_date.clone(),
        limit: params.limit,
        filters: params.filters.clone(),
        compare: None,
    };
    let range = common.validated()?;

    let format = export::ExportFormat::from_slug(&params.format).ok_or_else(|| {
        ApiError::BadRequest(format!(
            "Invalid format: '{}'. Use 'csv' or 'json'.",
            params.format
        ))
    })?;
    let kind = export::ExportKind::from_slug(&params.kind).ok_or_else(|| {
        ApiError::BadRequest(format!(
            "Invalid kind: '{}'. Use 'daily' or 'raw'.",
            params.kind
        ))
    })?;

    // Exports are not cached — they are large and read once — so no cache key.
    let filters = parse_filters(params.filters.as_deref().unwrap_or_default())?;
    let scope = state
        .scope(&params.site_id, &range.start, &range.end)
        .with_filters(filters);

    let (body, filename) = match kind {
        export::ExportKind::Raw => {
            let limit = common.limit_or(DEFAULT_EXPORT_LIMIT, export::MAX_RAW_ROWS)?;
            (
                raw_export(&state, scope, limit, format).await?,
                "mallard-events",
            )
        }
        export::ExportKind::Daily => {
            let rows = run_scoped(&state, move |conn, cold| {
                export::query_daily_export(conn, &cold.scope(scope, 0))
            })
            .await?;
            let text = match format {
                export::ExportFormat::Csv => export::daily_to_csv(&rows),
                export::ExportFormat::Json => {
                    serde_json::to_string(&rows).unwrap_or_else(|_| "[]".to_string())
                }
            };
            (Body::from(text), "mallard-daily")
        }
    };

    let disposition = format!(
        "attachment; filename=\"{filename}-{}.{}\"",
        range.start,
        format.extension()
    );
    let disposition = HeaderValue::from_str(&disposition)
        .unwrap_or_else(|_| HeaderValue::from_static("attachment"));

    Ok((
        [
            (
                header::CONTENT_TYPE,
                HeaderValue::from_static(format.content_type()),
            ),
            (header::CONTENT_DISPOSITION, disposition),
        ],
        body,
    ))
}

/// The file an export is written to. Dropping it deletes the file and lets the
/// next export start.
struct Spool {
    file: parquet_export::TempFile,
    _slot: parquet_export::ExportSlot,
}

impl Spool {
    /// The finished file and its length.
    async fn open(&self) -> Result<(tokio::fs::File, u64), ApiError> {
        let open = async {
            let file = tokio::fs::File::open(&self.file.0).await?;
            let length = file.metadata().await?.len();
            Ok((file, length))
        };
        open.await.map_err(|e: std::io::Error| {
            ApiError::Internal(format!("Could not read the export file: {e}"))
        })
    }
}

/// Run `write` as a query that fills a file. Returns its result and the file.
///
/// The [`Spool`] travels with the query, so a client that leaves while it is
/// queued or running leaves no file behind.
async fn spool<T, F>(
    state: &Arc<AppState>,
    kind: &'static str,
    write: F,
) -> Result<(T, Spool), ApiError>
where
    T: Send + 'static,
    F: FnOnce(&duckdb::Connection, ColdReads<'_>, &Path) -> Result<T, duckdb::Error>
        + Send
        + 'static,
{
    let slot = parquet_export::ExportSlot::try_claim(&state.data_dir, kind).ok_or_else(|| {
        ApiError::TooManyRequests(
            "Another export is running. Please retry when it has finished.".to_string(),
        )
    })?;
    let data_dir = state.data_dir.clone();
    let spool = tokio::task::spawn_blocking(move || {
        parquet_export::new_export_path(&data_dir).map(|path| Spool {
            file: parquet_export::TempFile(path),
            _slot: slot,
        })
    })
    .await
    .map_err(|e| ApiError::Internal(format!("Export task panicked: {e}")))?
    .map_err(|e| ApiError::Internal(format!("Could not prepare the exports directory: {e}")))?;

    run_scoped(state, move |conn, cold| {
        let value = write(conn, cold, &spool.file.0)?;
        Ok((value, spool))
    })
    .await
}

async fn raw_export(
    state: &Arc<AppState>,
    scope: QueryScope,
    limit: usize,
    format: export::ExportFormat,
) -> Result<Body, ApiError> {
    let (written, spool) = spool(state, "raw", move |conn, cold, path| {
        export::write_raw_export(conn, &cold.scope(scope, 0), limit, format, path)
    })
    .await?;
    written.map_err(|e| ApiError::Internal(format!("Could not write the export file: {e}")))?;
    let (file, _) = spool.open().await?;
    Ok(Body::from_stream(send_file(file, spool)))
}

/// The response body of an export: the file, read in chunks.
struct FileBody {
    rx: tokio::sync::mpsc::Receiver<Result<Bytes, std::io::Error>>,
}

impl futures_core::Stream for FileBody {
    type Item = Result<Bytes, std::io::Error>;

    fn poll_next(
        mut self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
    ) -> std::task::Poll<Option<Self::Item>> {
        self.rx.poll_recv(cx)
    }
}

/// Stream `file` to the client, then delete it.
///
/// `spool` is dropped before the body can end (`tx` goes last), so a client that
/// has read to the end can ask for another export at once.
fn send_file(mut file: tokio::fs::File, spool: Spool) -> FileBody {
    let (tx, rx) = tokio::sync::mpsc::channel::<Result<Bytes, std::io::Error>>(2);
    tokio::spawn(async move {
        // `Err` when the client took too long, over the whole or over one part.
        let copy = async {
            use tokio::io::AsyncReadExt;
            let mut buf = vec![0u8; 64 * 1024];
            loop {
                let chunk = match file.read(&mut buf).await {
                    Ok(0) => return Ok(()),
                    Ok(n) => Ok(Bytes::copy_from_slice(&buf[..n])),
                    Err(e) => Err(e),
                };
                let failed = chunk.is_err();
                let sent = tokio::time::timeout(STALL_LIMIT, tx.send(chunk)).await?;
                if sent.is_err() || failed {
                    return Ok(());
                }
            }
        };
        let finished = tokio::time::timeout(DOWNLOAD_LIMIT, copy)
            .await
            .and_then(|copied| copied);
        drop(spool);
        if finished.is_err() {
            tracing::warn!("An export download stalled or took too long; aborting");
            // An error, so the client does not take a truncated file for a whole one.
            let _ = tx
                .send(Err(std::io::Error::other("the export download timed out")))
                .await;
        }
    });
    FileBody { rx }
}

/// Parameters for the Parquet export endpoint.
#[derive(Debug, Deserialize)]
pub struct ParquetExportParams {
    pub site_id: String,
    #[serde(default = "default_period")]
    pub period: String,
    pub start_date: Option<String>,
    pub end_date: Option<String>,
}

/// GET /api/admin/export/parquet — one site and date range as a Parquet file.
///
/// Admin scope. `visitor_id` is not in the file; the schema is documented in
/// `docs/src/exporting-parquet.md`. A range with more than
/// [`parquet_export::MAX_ROWS`] rows is a `400`, not a truncated file.
pub async fn export_parquet(
    State(state): State<Arc<AppState>>,
    ApiQuery(params): ApiQuery<ParquetExportParams>,
) -> Result<impl IntoResponse, ApiError> {
    let range = StatsParams {
        site_id: params.site_id.clone(),
        period: params.period.clone(),
        start_date: params.start_date.clone(),
        end_date: params.end_date.clone(),
        limit: None,
        filters: None,
        compare: None,
    }
    .validated()?;

    let scope = state.scope(&params.site_id, &range.start, &range.end);
    let (outcome, spool) = spool(&state, "parquet", move |conn, cold, path| {
        parquet_export::write_parquet(conn, &cold.scope(scope, 0), path, parquet_export::MAX_ROWS)
    })
    .await?;
    let parquet_export::Outcome::Written { rows } = outcome else {
        return Err(ApiError::BadRequest(format!(
            "More than {} events match; choose a shorter date range.",
            parquet_export::MAX_ROWS
        )));
    };

    let (file, length) = spool.open().await?;

    let disposition = HeaderValue::from_str(&format!(
        "attachment; filename=\"mallard-events-{}-{}.parquet\"",
        params.site_id, range.start
    ))
    .unwrap_or_else(|_| HeaderValue::from_static("attachment"));
    Ok((
        [
            (
                header::CONTENT_TYPE,
                HeaderValue::from_static(parquet_export::CONTENT_TYPE),
            ),
            (header::CONTENT_DISPOSITION, disposition),
            (header::CONTENT_LENGTH, HeaderValue::from(length)),
            (header::CACHE_CONTROL, HeaderValue::from_static("no-store")),
            (
                axum::http::HeaderName::from_static("x-mallard-rows"),
                HeaderValue::from(rows),
            ),
        ],
        Body::from_stream(send_file(file, spool)),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use futures_core::Stream;

    #[tokio::test(start_paused = true)]
    async fn a_client_that_stops_reading_lets_the_next_export_start() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("export");
        std::fs::write(&path, vec![0; 1024 * 1024]).unwrap();
        let claim = || parquet_export::ExportSlot::try_claim(dir.path(), "raw");
        let spool = Spool {
            file: parquet_export::TempFile(path.clone()),
            _slot: claim().unwrap(),
        };
        let file = tokio::fs::File::open(&path).await.unwrap();
        let mut body = Box::pin(send_file(file, spool));
        assert!(claim().is_none());

        tokio::time::sleep(STALL_LIMIT * 2).await;
        assert!(!path.exists());
        assert!(claim().is_some());
        // What is left ends in an error, not as if it were the whole file.
        let mut last = None;
        while let Some(item) = std::future::poll_fn(|cx| body.as_mut().poll_next(cx)).await {
            last = Some(item.is_err());
        }
        assert_eq!(last, Some(true));
    }
}

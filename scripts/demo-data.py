#!/usr/bin/env python3
"""Print demo traffic for one site as a GA4 BigQuery export.

    scripts/demo-data.py [DAYS] | mallard-metrics import ga4-bigquery \
        --site-id demo.example --file -

The data ends now and is the same on every run of the same day: a site with a
weekly rhythm and slow growth, visits of one to six pages, a pricing funnel that
ends in sign-ups and purchases, and visitors who come back.
"""
import json
import random
import sys
from datetime import datetime, timedelta, timezone

DAYS = int(sys.argv[1]) if len(sys.argv) > 1 else 90
SITE = "https://demo.example"
NOW = datetime.now(timezone.utc)
rng = random.Random(NOW.date().toordinal())

PATHS = {
    "/": ["/pricing", "/features", "/blog/self-hosting", "/docs", None],
    "/pricing": ["/signup", "/signup", "/features", "/docs", None, None],
    "/features": ["/pricing", "/docs", "/", None],
    "/docs": ["/docs/install", "/docs/api", "/pricing", None],
    "/docs/install": ["/docs/api", "/docs", None],
    "/docs/api": ["/docs/install", None, None],
    "/blog/self-hosting": ["/", "/blog/cookieless", "/features", None, None],
    "/blog/cookieless": ["/", "/blog/self-hosting", None, None],
    "/signup": ["/", None, None],
}
LANDINGS = [("/", 5), ("/blog/self-hosting", 3), ("/blog/cookieless", 2), ("/docs", 2), ("/pricing", 1)]
SOURCES = [
    (None, "", 30), ("https://www.google.com/", "", 26), ("https://news.ycombinator.com/item?id=1", "", 7),
    ("https://github.com/", "", 7), ("https://chatgpt.com/", "", 6), ("https://www.bing.com/", "", 4),
    ("https://www.reddit.com/r/selfhosted/", "", 5), ("https://duckduckgo.com/", "", 4),
    ("https://blog.example/links", "", 3), (None, "?utm_source=weekly&utm_medium=newsletter&utm_campaign=issue-12", 5),
    ("https://www.google.com/", "?utm_source=google&utm_medium=cpc&utm_campaign=brand", 3),
]
PLACES = [("US", "California", "San Francisco", 28), ("DE", "Berlin", "Berlin", 14), ("GB", "England", "London", 12),
          ("FR", "Ile-de-France", "Paris", 8), ("NL", "North Holland", "Amsterdam", 7), ("CA", "Ontario", "Toronto", 7),
          ("IN", "Karnataka", "Bengaluru", 8), ("BR", "Sao Paulo", "Sao Paulo", 5), ("JP", "Tokyo", "Tokyo", 4)]
DEVICES = [("desktop", "Windows", "Chrome", 30), ("desktop", "Macintosh", "Safari", 14), ("desktop", "Macintosh", "Chrome", 12),
           ("desktop", "Linux", "Firefox", 9), ("mobile", "Android", "Chrome", 18), ("mobile", "iOS", "Safari", 17)]


def pick(weighted):
    return rng.choices(weighted, weights=[w[-1] for w in weighted])[0]


def emit(when, name, visitor, session, url, referrer=None, revenue=None):
    if when > NOW:
        return
    params = [{"key": "ga_session_id", "value": {"int_value": str(session)}},
              {"key": "page_location", "value": {"string_value": url}}]
    if referrer:
        params.append({"key": "page_referrer", "value": {"string_value": referrer}})
    if name == "sign_up":
        params.append({"key": "plan", "value": {"string_value": rng.choice(["free", "pro", "team"])}})
    if revenue:
        params += [{"key": "value", "value": {"double_value": revenue}}, {"key": "currency", "value": {"string_value": "USD"}}]
    country, region, city, _ = visitor["place"]
    device, system, browser, _ = visitor["device"]
    print(json.dumps({
        "event_date": when.strftime("%Y%m%d"), "event_timestamp": str(int(when.timestamp() * 1e6)), "event_name": name,
        "event_params": params, "user_pseudo_id": visitor["id"], "platform": "WEB",
        "geo": {"country": country, "region": region, "city": city},
        "device": {"category": device, "operating_system": system, "web_info": {"browser": browser, "browser_version": "140.0"}},
    }))


visitors = []
for back in range(DAYS - 1, -1, -1):
    day = NOW.replace(hour=0, minute=0, second=0, microsecond=0) - timedelta(days=back)
    weekend = 0.55 if day.weekday() >= 5 else 1.0
    for _ in range(int(rng.gauss(60 + 70 * (1 - back / DAYS), 9) * weekend)):
        if visitors and rng.random() < 0.28:
            visitor = rng.choice(visitors[-900:])
        else:
            visitor = {"id": f"v{len(visitors)}.1", "place": pick(PLACES), "device": pick(DEVICES)}
            visitors.append(visitor)
        when = day + timedelta(seconds=min(86000, max(0, rng.gauss(50400, 15000))))
        session, (referrer, tags, _) = int(when.timestamp()), pick(SOURCES)
        path = pick(LANDINGS)[0]
        for step in range(6):
            emit(when, "page_view", visitor, session, SITE + path + (tags if step == 0 else ""), referrer if step == 0 else None)
            if path == "/signup" and rng.random() < 0.6:
                when += timedelta(seconds=40)
                emit(when, "sign_up", visitor, session, SITE + path)
                if rng.random() < 0.4:
                    when += timedelta(seconds=90)
                    emit(when, "purchase", visitor, session, SITE + path, revenue=rng.choice([19.0, 49.0, 99.0]))
            path = rng.choice(PATHS[path])
            if path is None:
                break
            when += timedelta(seconds=rng.expovariate(1 / 70) + 4)

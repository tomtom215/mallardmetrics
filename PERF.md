# Performance

## Measured

Single machines, synthetic data. The first table is from DuckDB 1.5.6, the rest from
DuckDB 2.0.1 on 2026-12-29. Use a table to compare the two sides of a row, not as a
promise: the machines differ, and the 2.0.1 report rows are slower than the 1.5.6 ones on
both sides, 1.4 to 3 times, without the cause being isolated.

| What | Result |
|---|---|
| One site and one week out of 100 sites x 90 days (9,000 files), opening **only the files needed** instead of all | Headline figures 4.2 ms instead of 618 to 659 ms; breakdown 5.1 to 5.5 instead of 608 to 645; time series 6.3 to 7.5 instead of 574 to 630. Release build, 4 cores at 2.1 GHz, 3 runs. |
| Inserting into the **full report cache** | 40 to 44 µs at 1,000 entries, about 0.4 ms at the default 10,000. A cache library was not worth adding. |
| Parquet export of 976,696 rows **without sorting** | 178 MB peak memory instead of 800 MB with `ORDER BY`, in the same time. Debug build, 3 runs. |

### Events per second over HTTP, DuckDB 2.0.1

Measured on 2026-12-29 with the release binary (`cargo build --release` profile: `lto =
true`, `codegen-units = 1`, `panic = "abort"`, the downloaded DuckDB 2.0.1 library),
Rust 1.101.0, on one machine with 4 cores (Intel Xeon at 2.1 GHz) and 15 GB of memory,
Ubuntu 24.04. The load generator ran on the same machine: a Node 22 script with 64
keep-alive connections posting one pageview per request to `/api/event` for 20 seconds,
with varying paths, referrers and `X-Forwarded-For` addresses. Default settings, no rate
limit, no GeoIP.

| Run | Requests per second | Answers | Lost | Commit failures | Buffer empty after |
|---|---|---|---|---|---|
| 1 | 28,375 | 567,531 x `202` | 0 | 0 | 1 s |
| 2 | 28,371 | 567,431 x `202` | 0 | 0 | 1 s |
| 3 | 28,443 | 568,862 x `202` | 0 | 0 | 1 s |

After the three runs the site reported 1,703,824 events, the number sent. The generator
shared the 4 cores with the server, so the server alone handles more than this; how much
more is not known. Nothing is measured for one site with years of traffic, and the
machine's limit for reports under load is not known.

### Criterion benchmarks, DuckDB 2.0.1

Same machine, same day, `cargo bench` with the downloaded DuckDB library and Rust
1.101.0, the machine otherwise idle. One Criterion run per row unless two are shown;
the interval is Criterion's 95% confidence interval of the mean, not the spread of
separate runs, so the rule below (three runs) was not applied here.

| What | Result |
|---|---|
| **Reports on one site and one week out of 100 sites x 90 days** (9,000 files, 60 events each, 540,000 in all), scoped read of the 7 files needed instead of the whole tree. Two runs. | Headline figures 9.5 and 13.1 ms instead of 919 and 1,081 ms; pages breakdown 14.1 and 15.8 instead of 978 and 1,075; daily time series 20.4 and 18.9 instead of 1,031 and 993. |
| Reading the same week with `read_parquet` over the whole tree, by file layout | Hive directories with typed partitions 279 and 324 ms; the same with `union_by_name` 1.28 s; `union_by_name` without Hive partitions 2.71 s. Listing the 7 files to open: 5.9 and 7.0 ms. |
| **Buffering and committing events** to the database, in one thread | 100 events 15.1 ms, 1,000 events 18.8 ms, 10,000 events 69.9 ms: a fixed cost of about 15 ms per commit, then about 143,000 events per second. |
| **Moving committed events to a Parquet file** | 1,000 events 31.0 ms, 10,000 events 75.4 ms. |
| **Reports on 10,000 events in the database**, hot tier only | Headline figures 8.9 ms, time series 8.6, pages 3.8, UTM source 15.1, goals 5.8, revenue 10.6. |
| Inserting into the **full report cache** | 48 µs at 1,000 entries, 0.45 ms at 10,000, 5.7 ms at 100,000. |
| Parsing one User-Agent | 6.4 µs |
| Computing one visitor ID | 447 ns |

## Measuring

Benchmarks use Criterion and live in `benches/ingest_bench.rs`.

```bash
cargo bench                  # everything; results in target/criterion/
cargo bench -- query         # one group
```

`MALLARD_BENCH_SITES` and `MALLARD_BENCH_DAYS` make the data set of `query_scale` smaller.

- Run three times before comparing. Accept an improvement only if the 95% intervals do not
  overlap.
- Change one thing per measurement.
- Keep setup out of `b.iter()`. The first benchmarks here opened the database inside it,
  and 100 events took as long as 1,000.
- Report the size of the data, the machine, the Rust version and the interval, also when
  the result is bad.

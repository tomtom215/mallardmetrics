# Performance

## Measured

Single machines, synthetic data, DuckDB 1.5.6. None of it has been repeated since the
move to DuckDB 2.0.1, so use it to compare the two sides of a row, not as a promise.

| What | Result |
|---|---|
| One site and one week out of 100 sites x 90 days (9,000 files), opening **only the files needed** instead of all | Headline figures 4.2 ms instead of 618 to 659 ms; breakdown 5.1 to 5.5 instead of 608 to 645; time series 6.3 to 7.5 instead of 574 to 630. Release build, 4 cores at 2.1 GHz, 3 runs. |
| Inserting into the **full report cache** | 40 to 44 µs at 1,000 entries, about 0.4 ms at the default 10,000. A cache library was not worth adding. |
| Parquet export of 976,696 rows **without sorting** | 178 MB peak memory instead of 800 MB with `ORDER BY`, in the same time. Debug build, 3 runs. |

There are no figures for events per second, for large data sets on one site, or for how
much traffic a given server handles.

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

# Contributing

1. For anything large, open an issue first.
2. Branch from `main` and make the change, with tests.
3. Run `make check`, `make test` and, for the tracker, the dashboard or a route,
   `make e2e`.
4. If behaviour changed, update `docs/src/`. If an operator would notice, add a line to
   `[Unreleased]` in [CHANGELOG.md](CHANGELOG.md).
5. Open a pull request. The check named `CI` must pass.

By participating you agree to the [Code of Conduct](CODE_OF_CONDUCT.md).

## Commands

`rustup` installs the Rust version named in `rust-toolchain.toml`. The browser tests need
Node 22 or later. `make help` lists the shortcuts.

| Command | Does |
|---|---|
| `cargo fmt` | Formats the code |
| `cargo lint` | Clippy. CI treats warnings as errors. |
| `cargo tests` | Unit and integration tests |
| `cargo docs` | API documentation |
| `cargo dev` | Builds `target/debug/mallard-metrics` |
| `make check` | Format, lint, API documentation, shell scripts |
| `make test` | `cargo tests`, failing if the extension or Node is missing |
| `make e2e` | The real program: smoke test, then the tests in `tests/e2e` with a browser |
| `make run` | Starts the server on `./data` |
| `make seed` | Imports 90 days of demo traffic into `./data`; stop the server first |
| `make image` | Builds the container image and tests it as it runs in production |

`cargo lint`, `tests`, `docs` and `dev` are aliases in `.cargo/config.toml`. They use
DuckDB's official library, downloaded once. Plain `cargo build` compiles DuckDB from
source, which takes many minutes and several GB; that is what is released.

Plain `cargo tests` **skips** tests that need the `behavioral` extension or Node when they
are missing. Use `make test` before changing a query that uses the extension.

In `tests/e2e`, once `make e2e` has installed everything, `npm run lint` checks the
JavaScript of the dashboard and the trackers.

## Rules

- **SQL.** Bind values from requests as parameters. Names of columns come from an enum,
  never from a request. Where DuckDB accepts no parameters (`COPY`, the extension's
  functions, file paths), validate and quote.
- **Privacy.** IP addresses are used while a request is answered and never stored or
  logged. Log lines about logins may contain `anonymize_ip(address)`.
- **Honest answers.** A figure that cannot be computed is `null` or an error with a code,
  never 0 or an empty list.
- **No panics** on input: no `unwrap()` or `expect()` that a request, a file or a setting
  can trigger.
- **Blocking work** (DuckDB, files, password hashing) goes through `spawn_blocking`.
- **Locks.** The tier lock before the writer connection, always.
- **Tracker size.** CI limits `tracking/script.js` to 4,096 bytes gzipped and
  `tracking/extras.js` to 2,048. Every visitor downloads them.
- **GitHub Actions** are pinned to commit hashes.
- **Performance claims** need a measurement: what, on which data and machine, how often.
  See [PERF.md](PERF.md).

[LESSONS.md](LESSONS.md) explains the mistakes behind several of these. How the code is
organised is in [docs/src/architecture.md](docs/src/architecture.md#module-map).

## Tests

- Test behaviour, not wording. Check results against real DuckDB output.
- Use `tempfile::TempDir`; never write to a shared directory.
- Pass the time to a function instead of reading the clock in it.
- `tests/*.rs` call the router inside the test process. A change to the tracker or the
  dashboard needs a test in `tests/e2e`, where a real browser runs it.

## CI

| Workflow | Runs |
|---|---|
| `ci.yml` | Pull requests, `main`, Mondays. Jobs: `check` (format, lint, API documentation, scripts, licences), `test` (tests, smoke and browser tests, coverage), `deploy` (compose, Caddy and Prometheus files, if they changed), `build`. |
| `build.yml` | Called by `ci.yml`. Builds the binaries and images that are released, and tests them. On a pull request only if dependencies, the Dockerfile, shell scripts or these workflows changed. |
| `security.yml` | Known vulnerabilities: Mondays, and when `Cargo.lock` or `deny.toml` changes. |
| `pages.yml` | The documentation site, with mdBook. |
| `release.yml` | Version tags. |

## Releasing

1. Set the version in `Cargo.toml` and `Cargo.lock`.
2. In `CHANGELOG.md`, rename `[Unreleased]` to `[x.y.z] - date` and add an empty
   `[Unreleased]` above it. The section becomes the release notes.
3. Merge to `main`, then `git tag -a vx.y.z -m vx.y.z && git push origin vx.y.z`.

The workflow runs all of CI on the tag and publishes the binaries and images it tested.

## Changing the DuckDB version

The `duckdb` crate is pinned exactly; `1.20001.0` means DuckDB 2.0.1. Check first that the
`behavioral` extension exists for the new version on every platform, then run `make test`.
Open a database made by the released version, and try going back to that version.

# Shortcuts for the commands in CONTRIBUTING.md. `cargo lint`, `tests`, `docs` and
# `dev` are aliases from .cargo/config.toml that link a downloaded DuckDB instead
# of compiling it.
.DEFAULT_GOAL := help
.PHONY: help check test e2e run image seed

BIN := $(or $(CARGO_TARGET_DIR),target)/debug/mallard-metrics
LIB = $(dir $(shell find $(or $(CARGO_TARGET_DIR),target) -path '*duckdb-download*' -name 'libduckdb.*' 2>/dev/null | head -1))

help: ## List the targets
	@grep -E '^[a-z0-9-]+:.*## ' $(MAKEFILE_LIST) | awk -F':.*## ' '{printf "  %-8s %s\n", $$1, $$2}'

check: ## Format, lints, API docs, shell scripts
	cargo fmt -- --check
	cargo lint -- -D warnings
	RUSTDOCFLAGS="-D warnings" cargo docs
	shellcheck scripts/*.sh deploy/*.sh

test: ## Unit and integration tests; fails rather than skips without the extension or Node
	MALLARD_REQUIRE_BEHAVIORAL=1 MALLARD_REQUIRE_NODE=1 cargo tests

e2e: ## The real binary: smoke test, then a browser
	cargo dev
	LD_LIBRARY_PATH=$(LIB) MALLARD_REQUIRE_BEHAVIORAL=1 scripts/smoke-test.sh $(BIN)
	cd tests/e2e && npm ci && npx playwright install chromium && LD_LIBRARY_PATH=$(LIB) npm test

run: ## Run the server on ./data
	cargo run --no-default-features --features prebuilt

seed: ## Import 90 days of demo traffic into ./data (stop the server first)
	scripts/demo-data.py | cargo run --no-default-features --features prebuilt -- import ga4-bigquery --site-id demo.example --file -

image: ## Build the container image from source (compiles DuckDB)
	docker build -t mallard-metrics:test .
	scripts/docker-smoke.sh mallard-metrics:test

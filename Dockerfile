# syntax=docker/dockerfile:1
#
# The one definition of the shipped binary and image.
#
#   docker build .                                      image, from source
#   docker build --target binary --output dist .        just dist/<arch>/mallard-metrics
#   docker buildx build --build-context binary=dist .   image around that binary
#
# CI and the release workflow use the last two, so the binary in the image is
# byte for byte the one on the release page.
#
# glibc, not musl: DuckDB's `behavioral` extension is not published for musl.
# Built on Debian 12 so the binary runs on glibc 2.36 and later; the runtime
# image may be newer than the builder, never older.

# The tag must match rust-toolchain.toml (CI compares them).
FROM rust:1.100.1-bookworm AS builder
ARG TARGETARCH
WORKDIR /build

# Compile the dependencies, DuckDB above all, in a layer that only the manifests
# invalidate. The placeholders stand in for every target Cargo.toml declares.
COPY Cargo.toml Cargo.lock ./
RUN mkdir -p src benches \
 && echo 'fn main() {}' | tee src/main.rs > benches/ingest_bench.rs \
 && touch src/lib.rs \
 && cargo build --locked --release \
 && rm -rf src benches

COPY . .
RUN touch src/main.rs src/lib.rs \
 && cargo build --locked --release \
 && scripts/check-binary-abi.sh target/release/mallard-metrics 2.36 3.4.30 \
 && mkdir -p "/out/${TARGETARCH}" /out/data \
 && cp target/release/mallard-metrics "/out/${TARGETARCH}/"

FROM scratch AS binary
COPY --from=builder /out /

# No shell, UID 65532.
FROM gcr.io/distroless/cc-debian13:nonroot
ARG TARGETARCH
LABEL org.opencontainers.image.title="Mallard Metrics" \
      org.opencontainers.image.description="Self-hosted, privacy-focused web analytics powered by DuckDB" \
      org.opencontainers.image.source="https://github.com/tomtom215/mallardmetrics" \
      org.opencontainers.image.licenses="AGPL-3.0-only"

# An empty directory owned by the runtime user: a new named volume copies its
# ownership, and would otherwise be writable by root only.
COPY --from=binary --chown=65532:65532 /data /data
COPY --from=binary --chmod=755 /${TARGETARCH}/mallard-metrics /mallard-metrics

USER 65532:65532
WORKDIR /data
# DuckDB installs extensions under HOME unless told otherwise, and the data
# volume is the only writable path.
ENV HOME=/data \
    MALLARD_DATA_DIR=/data \
    MALLARD_EXTENSION_DIR=/data/extensions
EXPOSE 8000
VOLUME ["/data"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
    CMD ["/mallard-metrics", "--healthcheck"]
ENTRYPOINT ["/mallard-metrics"]

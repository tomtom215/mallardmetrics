# Deployment

| You have | Use |
|---|---|
| An empty server and a domain on Cloudflare | [VPS Guide](deploy-vps.md): one script sets up TLS, firewall, backups |
| A Docker host with its own proxy | [Docker Compose](#docker-compose) |
| A server without Docker | [systemd](#systemd) |

## Checklist

- [ ] `MALLARD_SECRET`: 16 characters or more, random, stored somewhere safe.
- [ ] `MALLARD_ADMIN_PASSWORD`: 12 characters or more.
- [ ] A TLS proxy in front, then `MALLARD_DASHBOARD_ORIGIN=https://<your address>` and
      `MALLARD_SECURE_COOKIES=true`.
- [ ] `MALLARD_TRUST_PROXY_HEADERS=true` and `MALLARD_TRUSTED_PROXY_HOPS`; see
      [Behind a proxy](configuration.md#behind-a-proxy).
- [ ] `MALLARD_SITE_IDS`, so that nobody can store events for other sites.
- [ ] `MALLARD_METRICS_TOKEN`.
- [ ] `MALLARD_RETENTION_DAYS` as your privacy notice says.
- [ ] `MALLARD_DUCKDB_MEMORY_LIMIT` at about 60% of the container's memory limit.
- [ ] 45 seconds to stop: `stop_grace_period`, `--stop-timeout` or `TimeoutStopSec`.
- [ ] [Backups](backup-restore.md) that leave the machine, and a tested restore.
- [ ] [Monitoring](monitoring.md) of `/health/detailed`.

## The image

`ghcr.io/tomtom215/mallardmetrics`, for x86-64 and arm64. Pin a version, and use one
newer than 0.2.0.

It is based on Debian 13 without a shell or package manager ("distroless"), runs as user
65532, listens on port 8000 and stores everything in `/data`, which that user must be able
to write. The root file system can be read-only.

There is no Alpine image, because the `behavioral` extension does not exist for musl.

## Docker Compose

`docker-compose.yml` in the repository builds the image and starts it on
`127.0.0.1:8000`, read-only and without Linux capabilities.

```bash
echo "MALLARD_SECRET=$(openssl rand -hex 32)" > .env
echo "MALLARD_ADMIN_PASSWORD=choose-a-long-password" >> .env
docker compose up -d --build
```

It passes these settings from `.env`: `MALLARD_SECRET`, `MALLARD_ADMIN_PASSWORD`,
`MALLARD_METRICS_TOKEN`, `MALLARD_DASHBOARD_ORIGIN`, `MALLARD_SECURE_COOKIES`,
`MALLARD_TRUST_PROXY_HEADERS`, `MALLARD_TRUSTED_PROXY_HOPS`, `MALLARD_SITE_IDS`,
`MALLARD_GDPR_MODE`, `MALLARD_RATE_LIMIT_PER_IP`, `MALLARD_LOG_FORMAT`,
`MALLARD_DUCKDB_MEMORY_LIMIT` (640MB) and `MALLARD_DUCKDB_THREADS` (2). For others, add a
line to the compose file. `MALLARD_BIND`, `MALLARD_HOST_PORT`, `MALLARD_MEM_LIMIT` (1g) and
`MALLARD_CPUS` (2) change the container itself.

After changing `.env`, run `docker compose up -d`. `restart` does not read it again.

## Proxy

With Caddy, `MALLARD_TRUSTED_PROXY_HOPS=1`:

```caddy
analytics.example.com {
    reverse_proxy 127.0.0.1:8000
}
```

With nginx, also `1`:

```nginx
server {
    listen 443 ssl;
    server_name analytics.example.com;
    ssl_certificate     /etc/ssl/certs/analytics.example.com.crt;
    ssl_certificate_key /etc/ssl/private/analytics.example.com.key;

    location / {
        proxy_pass http://127.0.0.1:8000;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    }
}
```

With a CDN in front of either, use `2`, and let the firewall accept only the CDN's
addresses. Caddy discards the CDN's `X-Forwarded-For` unless you configure
`trusted_proxies` for it.

Mallard closes idle connections after 30 seconds. If your proxy keeps connections open,
set its limit below that.

To serve the tracking script from the tracked site's own domain instead of this host,
see [Serving the script from your own domain](tracking-script.md#serving-the-script-from-your-own-domain).

## systemd

Use a release archive for Linux (`*-unknown-linux-gnu`, needs glibc 2.36 or later) or your
own build. The unit file runs it as its own user, sandboxed, on `127.0.0.1:8000`, with data
in `/var/lib/mallard-metrics`.

```bash
sudo install -m 0755 mallard-metrics /usr/local/bin/mallard-metrics
sudo install -d -m 0700 /etc/mallard-metrics
sudo install -m 0600 /dev/null /etc/mallard-metrics/mallard.env    # then edit it
sudo install -m 0644 deploy/systemd/mallard-metrics.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now mallard-metrics
```

`mallard.env` contains `NAME=value` lines without quotes.

## Building

```bash
cargo build --release     # target/release/mallard-metrics
docker build -t mallard-metrics .
```

Both compile DuckDB from source.

## Health checks

Use `/health` to decide whether to restart, `/health/ready` to decide whether to send
traffic. In Kubernetes:

```yaml
livenessProbe:
  httpGet: { path: /health, port: 8000 }
readinessProbe:
  httpGet: { path: /health/ready, port: 8000 }
startupProbe:
  httpGet: { path: /health, port: 8000 }
  failureThreshold: 30
  periodSeconds: 5
```

On the first start the port opens only after the server has tried to download the
extension.

## Locations

Create a free MaxMind account and download `GeoLite2-City.mmdb`. Put it in the data
directory, set `MALLARD_GEOIP_DB=/data/GeoLite2-City.mmdb` and recreate the container.
`/health/detailed` then shows `"geoip_loaded": true`. The file is read at startup, so
restart after replacing it. Events stored without it stay without a location.

# Quick Start

You need Docker, or Rust and a C++ toolchain to build from source.

The server downloads the `behavioral` extension on first start (plain HTTP, port
80). Without it everything works except funnels, retention, sequences and flow.

## With Docker Compose

```bash
git clone https://github.com/tomtom215/mallardmetrics.git && cd mallardmetrics
echo "MALLARD_SECRET=$(openssl rand -hex 32)" > .env
echo "MALLARD_ADMIN_PASSWORD=choose-a-long-password" >> .env
docker compose up -d --build
```

The first build compiles DuckDB, which takes several minutes. The dashboard is then
at `http://localhost:8000`, reachable only from this machine.

- `MALLARD_SECRET` needs at least 16 characters. Keep it: a new secret gives every
  visitor a new ID.
- `MALLARD_ADMIN_PASSWORD` needs at least 12 characters. Without one, anyone who can
  reach the port can read the reports, and the first to open the setup form owns the
  instance.

## With a released image

```bash
docker run -d --name mallard-metrics --stop-timeout 45 \
  -p 127.0.0.1:8000:8000 -v mallard-data:/data \
  -e MALLARD_SECRET="$(openssl rand -hex 32)" \
  -e MALLARD_ADMIN_PASSWORD='choose-a-long-password' \
  ghcr.io/tomtom215/mallardmetrics:<version>
```

Use a version **newer than 0.2.0**. The 0.2.0 image cannot load the extension, and
its tracking script records nothing when it is served from another domain than the
page ([Upgrading](upgrading.md)).

## From source

```bash
cargo build --release          # compiles DuckDB
MALLARD_DATA_DIR=/tmp/mallard-try MALLARD_HOST=127.0.0.1 ./target/release/mallard-metrics
```

`rustup` installs the right Rust version from `rust-toolchain.toml`. The log line
`Listening addr=127.0.0.1:8000` means it is ready.

## Add the script to your site

```html
<script defer
        src="https://analytics.example.com/mallard.js"
        data-domain="example.com"></script>
```

`src` is your Mallard server. `data-domain` is the name the events are stored under;
if you set `MALLARD_SITE_IDS` it must be in that list. For anything public, put a TLS
proxy in front first: [Deployment](deployment.md).

The script sends nothing from `localhost`, `file:` pages or private addresses unless
you add `data-include-local="true"`.

## Check that events arrive

```bash
curl -i http://localhost:8000/api/event \
  -H 'User-Agent: Mozilla/5.0 (X11; Linux x86_64) Chrome/131.0 Safari/537.36' \
  -d '{"d":"example.com","n":"pageview","u":"https://example.com/hello"}'
# HTTP/1.1 202 Accepted
```

The User-Agent matters: curl's own is treated as a bot, answered `202` and dropped.
The event appears in the dashboard after about a second.

## Next

- [Tracking Script](tracking-script.md): custom events, revenue, options.
- [Configuration](configuration.md): every setting.
- [Deployment](deployment.md): TLS, proxies, checklist.
- [Backup and Restore](backup-restore.md).

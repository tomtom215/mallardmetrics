# VPS Guide

`deploy/setup.sh` turns an Ubuntu or Debian server into a Mallard Metrics installation with
Caddy for TLS.

## You need

- **Ubuntu 22.04, 24.04 or Debian 12**, x86-64 or arm64. The script changes SSH, the
  firewall and kernel settings: use a server that does nothing else.
- **Memory.** Mallard may use 2 GB and Caddy 256 MB. On a smaller server lower
  `MALLARD_MEM_LIMIT` and `MALLARD_DUCKDB_MEMORY_LIMIT` in `deploy/.env`. Building the image
  on the server takes several GB; use a released image instead (below).
- **Disk.** 20 GB for the data volume, and more for the system, images and backups: about
  40 GB.
- **A domain on Cloudflare**, with an A record for the server set to "DNS only" (grey
  cloud).
- **A Cloudflare API token** for that zone, with `Zone: Read` and `DNS: Edit`. Caddy uses
  it to get certificates.
- **An SSH key for a user other than root, with `sudo`.** The script turns off root login
  and passwords. Without such a key you lock yourself out.

## Install

```bash
git clone https://github.com/tomtom215/mallardmetrics.git
cd mallardmetrics
sudo MM_IMAGE=ghcr.io/tomtom215/mallardmetrics:<version> bash deploy/setup.sh
```

Use a version newer than 0.2.0. Without `MM_IMAGE` the image is built on the server.

The script asks for the domain, an email address and the token, and prints the generated
admin password **once**. Everything it generated is in `deploy/.env`. To run it without
questions, set `MM_DOMAIN`, `MM_EMAIL` and `MM_CF_TOKEN`, and if you like `MM_ADMIN_PASS`,
`MM_SECRET` and `MM_METRICS_TOKEN`.

It does this, in order:

1. Updates the system and turns on automatic security updates.
2. Turns off SSH root login and password login, and stops if `sshd` would not apply that.
3. Resets the firewall (`ufw`) to SSH, 80 and 443, and turns on `fail2ban`.
4. Sets kernel options and installs Docker.
5. Creates a 20 GB encrypted volume at `/srv/mallard/data`.
6. Writes `deploy/.env`.
7. Downloads the `behavioral` extension and starts Mallard and Caddy.
8. Installs a daily [backup](backup-restore.md#deploybackupsh).

`MM_RUN_VPS_AUDIT=1` also downloads the author's `vps-audit` script, runs it as root and
repeats it weekly.

Check the result:

```bash
curl https://analytics.example.com/health/detailed
```

`status` should be `ok` and `behavioral_version` not `null`. Then set `MALLARD_SITE_IDS` in
`deploy/.env` (next section) and [add the script to your site](tracking-script.md).

## Settings

Settings are in `deploy/.env`, which only root can read, so the commands need `sudo`. Any `MALLARD_*` variable from
[Configuration](configuration.md) can be added there. Apply changes with

```bash
sudo docker compose -f deploy/docker-compose.production.yml up -d
```

`restart` is not enough: it does not read `.env` again. Compose refuses to start while
`DOMAIN`, `ACME_EMAIL`, `CLOUDFLARE_API_TOKEN`, `MALLARD_SECRET`, `MALLARD_ADMIN_PASSWORD` or
`MALLARD_METRICS_TOKEN` is empty.

These differ from the program's own defaults: retention 365 days, 200 events per second
and site, report cache 300 seconds, JSON logs, 1280 MB and 2 threads for DuckDB.

To change the admin password, change `MALLARD_ADMIN_PASSWORD` and apply.

## Seed the behavioral extension

Mallard runs on a Docker network without internet access, so it cannot download the
extension itself. `setup.sh` does it once. Repeat it when an update brings a new DuckDB:

```bash
sudo docker run --rm --user 65532:65532 -v /srv/mallard/data:/data \
  <image> --install-extension
sudo docker compose -f deploy/docker-compose.production.yml restart mallard
```

`<image>` is the value of `MALLARD_IMAGE`, or `mallard-metrics:latest` if you build it
yourself.

## Update

```bash
git pull
# With a released image: set the new version in MALLARD_IMAGE in deploy/.env, then
sudo docker compose -f deploy/docker-compose.production.yml pull mallard
# With your own build instead:
sudo docker compose -f deploy/docker-compose.production.yml build mallard
```

Seed the extension again with the new image, then

```bash
sudo docker compose -f deploy/docker-compose.production.yml up -d
```

Mallard is down for some seconds, and events sent in that time are lost. Take a backup and
read the [changelog](https://github.com/tomtom215/mallardmetrics/blob/main/CHANGELOG.md)
first.

## Locations

```bash
sudo install -o 65532 -g 65532 -m 0644 GeoLite2-City.mmdb /srv/mallard/data/
echo "MALLARD_GEOIP_DB=/data/GeoLite2-City.mmdb" | sudo tee -a deploy/.env
sudo docker compose -f deploy/docker-compose.production.yml up -d
```

The file must be a copy inside the data directory. A link to a file elsewhere on the server
does not work, because the container cannot see it. To update it, copy the new file there
and restart `mallard`.

## Importing old events

Copy the files to the server, stop Mallard, import, start it again:

```bash
C="sudo docker compose -f deploy/docker-compose.production.yml"
$C stop mallard
cat events/*.ndjson | $C run --rm -T --no-deps mallard \
  import ga4-bigquery --site-id example.com --file -
$C start mallard
```

Retention is 365 days here, so older days are deleted at the next start. Raise
`MALLARD_RETENTION_DAYS` first if you want to keep them. See
[Importing Data](importing-data.md).

## The encrypted volume

The data is in an encrypted file, `/srv/mallard/data.img`, mounted at `/srv/mallard/data`.
The key is `/etc/mallard-data.key`, so the server can start without a password.

**The key is on the same disk.** Somebody who copies the whole disk, such as a provider's
snapshot or a stolen drive, has the key too and can read everything. The encryption only
helps if somebody gets `data.img` alone. [Backups](backup-restore.md) are outside the
volume and **not encrypted**.

If the volume is not mounted after a restart, Docker does not start. To mount it by hand:

```bash
sudo cryptsetup luksOpen --key-file /etc/mallard-data.key /srv/mallard/data.img mallard-data
sudo mount /srv/mallard/data
sudo systemctl start docker
```

To make it larger, take a backup, then:

```bash
sudo docker compose -f deploy/docker-compose.production.yml down
sudo umount /srv/mallard/data
sudo cryptsetup luksClose mallard-data
sudo fallocate -l 40G /srv/mallard/data.img          # the new total size
sudo cryptsetup luksOpen --key-file /etc/mallard-data.key /srv/mallard/data.img mallard-data
sudo e2fsck -f /dev/mapper/mallard-data
sudo resize2fs /dev/mapper/mallard-data
sudo mount /srv/mallard/data
sudo docker compose -f deploy/docker-compose.production.yml up -d
```

## Logs and problems

```bash
sudo docker compose -f deploy/docker-compose.production.yml logs -f mallard
sudo docker compose -f deploy/docker-compose.production.yml logs -f caddy
```

Caddy's log contains no visitor addresses.

- **No certificate:** look for `acme` in Caddy's log. Usually the token is wrong or the DNS
  record is missing. After several failures Let's Encrypt blocks new attempts for a while;
  `deploy/Caddyfile` has a commented line for its test service.
- **Mallard does not start:** the first lines of its log say why; see
  [Troubleshooting](troubleshooting.md#the-server-does-not-start).

## Without Cloudflare

Port 80 is open, so Caddy can also get certificates without a DNS provider. Remove the
`acme_dns` line from `deploy/Caddyfile`. The compose file still asks for
`CLOUDFLARE_API_TOKEN`; put any text there.

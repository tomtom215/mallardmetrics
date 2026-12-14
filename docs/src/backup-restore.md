# Backup and Restore

**Never copy `mallard.duckdb` while the server runs.** The copy may not open. Use one of
these two:

| | Online backup | `deploy/backup.sh` |
|---|---|---|
| Server | keeps running; reports and writes pause briefly | is stopped for the copy; events sent meanwhile are lost |
| Where | inside the data directory, on the same disk | any directory |
| Works with | any installation | the production compose setup |
| Includes `deploy/.env` | no | yes |
| Deletes old ones | no | yes |

Either way, **copy the result to another machine**. Backups are **not encrypted**. They
contain the analytics data, the password hash and, depending on your setup, the secrets.

Neither contains `salt.json`, on purpose. Without it, IDs from past days cannot be
recomputed from a backup. After restoring to a new machine, visitors of the current day
are counted once more.

## Online backup

```bash
curl -X POST -H "Authorization: Bearer mm_<admin key>" \
  "https://analytics.example.com/api/admin/backup?name=before-upgrade"
```

```json
{"status": "created", "name": "before-upgrade", "path": "/data/backups/before-upgrade",
 "parquet_files": 212, "parquet_bytes": 48123456, "hot_rows": 318, "state_files": 3}
```

Without `name` it is called `mallard-<time>`. A name may contain letters, digits, `-`,
`_` and `.`. An existing name is `409`. The dashboard has a button for this under **API
keys**.

The folder holds `mallard.duckdb`, `events/`, a `MANIFEST.json`, and those of `.secret`,
`admin.json`, `api_keys.json`, `share_links.json` and `segments.json` that exist. If you
set `MALLARD_SECRET` in the environment, back that up yourself. The Parquet files share
their disk space with the originals, so a backup takes little room until you copy it
elsewhere.

### Restoring one

Run this as root (`sudo -i`, then change to the repository). `DATA` is the data directory and `NAME` the backup.

```bash
DATA=/srv/mallard/data NAME=before-upgrade
docker compose -f deploy/docker-compose.production.yml stop mallard
mkdir "$DATA/replaced"
for f in mallard.duckdb mallard.duckdb.wal events .secret admin.json api_keys.json share_links.json segments.json; do
  if [ -e "$DATA/$f" ]; then mv "$DATA/$f" "$DATA/replaced/"; fi
done
cp -a "$DATA/backups/$NAME/." "$DATA/"
chown -R 65532:65532 "$DATA"
docker compose -f deploy/docker-compose.production.yml start mallard
```

Delete `replaced` when you have [checked the result](#after-a-restore).

## deploy/backup.sh

`setup.sh` installs it as a daily job at 02:30. It stops Mallard, copies the data
directory and `deploy/.env`, checks the copy, and starts Mallard again even if something
went wrong. It keeps the newest 14.

```bash
sudo deploy/backup.sh [--dest DIR] [--keep N]
```

Backups go to `/srv/mallard/backups/<time>/`. Files that did not change share their disk
space with the previous backup. If the daily job fails, cron mails root, provided the
machine can send mail; details are in `journalctl -t mallard-backup`.

It does not copy `backups/` and `exports/`.

### Restoring one

```bash
sudo docker compose -f deploy/docker-compose.production.yml stop mallard
sudo rsync -a --delete --exclude /deploy.env --exclude /backups/ \
  /srv/mallard/backups/<time>/ /srv/mallard/data/
sudo chown -R 65532:65532 /srv/mallard/data
sudo docker compose -f deploy/docker-compose.production.yml start mallard
```

`--delete` removes everything that is not in the backup, so check the paths. Without
`--exclude /backups/` it would also delete your online backups. On a new machine, also
copy `<time>/deploy.env` to `deploy/.env`.

## Without Docker

Stop the service, copy the data directory, start the service:

```bash
sudo systemctl stop mallard-metrics
sudo rsync -a --exclude salt.json /var/lib/mallard-metrics/ /path/to/backup/
sudo systemctl start mallard-metrics
```

Also keep a copy of `/etc/mallard-metrics/mallard.env`.

## After a restore

- `/health/detailed` should say `"status": "ok"`.
- Compare a report for a past week with what you remember.
- Open the list of share links. A link revoked after the backup was made works again;
  revoke it again.
- Data erased after the backup was made is back. Erase it again.

Try a restore before you need one: copy a backup to another directory and start Mallard
there with another `MALLARD_DATA_DIR` and `MALLARD_PORT`.

# YB Rental website (backend stack)

## Run the stack
- Base (demo): `docker compose up -d`. Publishes only the gateway on `:8080`, plus MinIO `127.0.0.1:9000`
  (the browser uploads to and views images through presigned URLs) and the Mailpit web UI `127.0.0.1:8025`
  (dev mail catcher). Test drivers are off.
- TEST stack (what the integration and load tests need): `.\tools\test-stack.ps1` (add `-Build` to rebuild,
  `-Down` to stop), or `docker compose -f docker-compose.yml -f docker-compose.test.yml up -d`.
  The override republishes the service, Postgres, Redis, RabbitMQ and MinIO console ports on 127.0.0.1 and
  sets `RENTAL_TEST_DRIVER=1` and `MOCK_GATEWAY_TEST_DRIVER=1`.

## Tests
`.venv\Scripts\python -m pytest tests -q --basetemp=.cache/pytest_tmp` with the TEST stack up.
`tests/conftest.py` and `tests/integration/helpers.py` set `COMPOSE_FILE` to base + override
(`;`-separated on Windows) so every `docker compose` call in the tests uses the TEST stack.
Load scripts: `tests/load/README_load.md`.

## Backup and restore
- Accounts: `owner_admin` accounts are created and changed only with `python -m customer.admin` (`docker compose exec -T customer ...`); the it_admin screen and API treat them as read-only.
- Backup: `.\tools\backup.ps1` (stack running). Writes `D:\yb-backups\<yyyy-MM-dd_HHmmss>\` (outside the repo and off C:; `-OutDir` changes the parent folder, `-Keep` the number of folders kept, default 7; only timestamped folders inside it are ever deleted).
  It lists the schemas from the database (today: booking, billing, fleet, rental, customer, notification, reporting, plus `public` for `schema_migrations`) and writes one `pg_dump -Fc` file per schema. All dumps and the row counts come from ONE exported snapshot (`REPEATABLE READ`), so the files and `MANIFEST.txt` describe the same instant even while the relays are running. `MANIFEST.txt` has one tab-separated record per line: `FILE name size sha256` and `ROWS schema.table count`.
  MinIO (licence/ID images, rental photos) is saved as `minio-data.tar.gz`, a read-only tar of the data volume made by a throwaway container. The Chainguard MinIO image has no `mc`, and `mc mirror` would need the root key on a command line, so the volume is archived instead (no secret leaves its container or is printed).
- Roles are NOT in the backup. `pg_dumpall --globals` carries the role password hashes, so it is skipped on purpose. The service roles are created by the migrations (`db/migrations/_cluster`) and get their passwords from `.env` in the `migrate` container, which is how a fresh database gets them back. Schema dumps still keep grants and RLS policies (they refer to the roles by name). `.env` itself is not backed up: keep it in your own password manager.
- Restore test: `.\tools\restore-test.ps1` (newest backup, or `-BackupDir <folder>`). Verifies size and SHA-256 of every file, restores into a scratch database `yb_restore` in the same Postgres container (the live database is never dropped or written; `public` first, then `CREATE EXTENSION btree_gist` for the `no_double_booking` EXCLUDE constraint, then the other schemas, `--no-owner`), compares exact per-table row counts with the manifest (PASS/FAIL per schema), checks the MinIO archive can be listed, times the restore (`CREATE DATABASE` + `pg_restore`, and the total), drops `yb_restore`, and appends one line to `docs/website/security/backup-restore-log.md` (`-NoLog` skips that). Exit code 1 on any FAIL. To restore for real, follow the same steps against an empty database and untar `minio-data.tar.gz` into the `miniodata` volume with the MinIO container stopped.
- Test: `tests/integration/test_b6_backup.py` (about 25 s on the demo data) backs up into `.cache\backup-test-*`, checks manifest, sizes and SHA-256, runs the restore test with `-NoLog` and checks the scratch database is gone. It skips itself when `powershell.exe` is not found (the scripts are Windows PowerShell), so it does not run in the Linux CI job.
- **Privacy:** a backup folder holds personal data (licence numbers, IDs, mobile, address; the Data Privacy Act of 2012, RA 10173). The Postgres columns are field-encrypted, but the key is in `.env`, and the MinIO images are plain files. Keep the folder private, never commit it (it lives outside the repo), and delete it, or encrypt it before it leaves this PC.

## CI (GitHub Actions)
`.github/workflows/ci.yml` at the repo root (GitHub only reads it there). On push and pull request to `main`, and manually (`workflow_dispatch`): `unit` (Python 3.12, `tests/unit`), `audit` (`pip-audit -r requirements.txt`, fails on any known vulnerability), `build` (`docker compose build`). The `integration` job (full stack with the test override, `pytest tests/integration`, 90-minute limit, logs uploaded as an artifact on failure, `docker compose down -v` at the end) runs only on pushes to `main` and manual runs, because the suite takes 30-45 minutes. Secrets: none; `tools/ci_env.py` writes a throwaway `.env` from `.env.example` with random values (nothing printed, never committed; `python tools/ci_env.py [OUT] [--force]` also works locally). Permissions: `contents: read`.

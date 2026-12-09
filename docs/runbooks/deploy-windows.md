# Windows Deployment Runbook

## Scope

Deploy the Bestar unloading system on a Windows workstation or mini PC using
Docker Desktop. This document is written for warehouse operators and local IT.
It does not change business behavior.

Use `infra/docker/compose.local.yml` for the full local stack:

- nginx
- web
- API
- worker-python runtime
- PostgreSQL
- Redis


> **Start command rule:** every `docker compose` command in this runbook
> includes `--env-file .env`. Without it, Compose uses `infra/docker/` as the
> project directory and does not read the root `.env`; a first start then
> initializes PostgreSQL with the development default password and later
> starts fail with Prisma `P1000` (see
> [production-startup-troubleshooting.md](production-startup-troubleshooting.md)).
>
> The commands below are for a **LAN-only** host. The current production host
> also publishes through Cloudflare Tunnel: on such a host use the production
> command with the public and tunnel overlays from
> [production-startup-troubleshooting.md](production-startup-troubleshooting.md)
> section 1, and update with `scripts\update-production.cmd`. To build a new
> Windows production host from scratch, follow
> [fresh-windows-production-host.md](fresh-windows-production-host.md).

## Safety Rules

- Preserve `storage/`; it contains original uploaded Excel files, parsed JSON,
  generated Excel reports, label PDFs, task reports, and corrections.
- Preserve Docker Desktop volumes, especially `bestar_postgres_data`.
- Back up PostgreSQL and `storage/` before restore, Windows reinstall, disk
  replacement, or destructive testing.
- Do not run `docker compose down -v` unless data loss is intentional and a
  verified backup exists.
- Change default passwords and `JWT_SECRET` before warehouse pilot use.
- Print 150mm x 100mm label PDFs with scaling disabled. QR target size is
  25mm x 25mm.

## Install Docker Desktop

1. Install Docker Desktop for Windows.
2. Enable the WSL 2 backend when prompted.
3. Keep Docker Desktop set to Linux containers.
4. Start Docker Desktop and wait until it says Docker is running.
5. Open PowerShell and verify:

```powershell
docker --version
docker compose version
docker run --rm hello-world
```

Install one shell that can run `.sh` scripts:

- Recommended: Git Bash from Git for Windows.
- Also possible: an explicitly installed WSL 2 Ubuntu distribution. Do not call
  `C:\Windows\System32\bash.exe` directly; it may target an unconfigured WSL
  installation.

Use PowerShell for Docker status commands if preferred. Use WSL or Git Bash for
`scripts/*.sh` backup, restore, and healthcheck commands.

## Prepare The Project Directory

Use a short local path. Avoid OneDrive or synced folders.

PowerShell:

```powershell
mkdir C:\bestar-unloading
cd C:\bestar-unloading
```

Clone the repository into `C:\bestar-unloading` with Git (do not copy a
developer working directory). The directory must contain:

```text
infra\docker\compose.local.yml
infra\nginx\nginx.conf
scripts\healthcheck.sh
scripts\backup-postgres.sh
scripts\backup-storage.sh
scripts\restore-postgres.sh
scripts\restore-storage.sh
.env.example
storage\
```

The report templates are not in Git. Copy them from the approved release
bundle or the development machine **before the first build** (the API image
copies `samples/` at build time; adding them later requires rebuilding `api`):

```text
samples/templates/卸柜报告-En.xlsx
samples/templates/卸柜报告-Zh.xlsx
```

Create runtime directories:

```powershell
mkdir storage
mkdir backups
```

If using WSL, open Ubuntu and move to the Windows directory:

```bash
cd /mnt/c/bestar-unloading
```

If using Git Bash:

```bash
cd /c/bestar-unloading
```

## Configure `.env`

PowerShell:

```powershell
copy .env.example .env
notepad .env
```

Minimum values:

```dotenv
HTTP_PORT=80
POSTGRES_USER=bestar
POSTGRES_PASSWORD=replace-with-strong-password
POSTGRES_DB=bestar_unloading
POSTGRES_PORT=127.0.0.1:15432
REDIS_PORT=127.0.0.1:16379
CORS_ORIGINS=http://localhost,http://127.0.0.1,http://<windows-lan-ip>
TZ=America/Edmonton
OPERATIONAL_TIME_ZONE=America/Edmonton
NEXT_PUBLIC_API_BASE_URL=/api
NEXT_PUBLIC_OPERATIONAL_TIME_ZONE=America/Edmonton
WEB_SERVER_API_BASE_URL=http://api:4000/api
WEB_API_PROXY_BASE_URL=http://api:4000/api
REDIS_URL=redis://redis:6379
STORAGE_ROOT=/workspace/storage
HOST_STORAGE_ROOT=./storage
JWT_SECRET=replace-with-long-random-secret
JWT_EXPIRES_IN_SECONDS=900
BROWSER_ACCESS_TOKEN_EXPIRES_IN_SECONDS=900
BROWSER_SESSION_IDLE_EXPIRES_IN_SECONDS=34560000
BROWSER_SESSION_ABSOLUTE_EXPIRES_IN_SECONDS=34560000
WORKER_PYTHON_DIR=/workspace/apps/worker-python
REPORT_TEMPLATE_PATH=/workspace/samples/templates/卸柜报告-En.xlsx
WAGE_TEMPLATE_PATH=/workspace/apps/worker-python/templates/wage/bestar-wage-template-v1.xls
WAGE_TEMPLATE_VERSION=bestar-wage-template-v1
WAGE_TEMPLATE_SHA256=f9e11d6f2c6f45b0453f8346df2ff8347f2e6f5c8b7505a642367f1dade4206c
```

Notes:

- Keep `NEXT_PUBLIC_API_BASE_URL=/api` for LAN phones and PDA devices.
- Do not set container URLs to `localhost`; containers use service names such
  as `api`, `postgres`, and `redis`.
- Keep timezone values as IANA names (`America/Edmonton`). Business time is
  computed in code as MDT (UTC-6) all year from November 2026 and does not
  depend on host or container tz data. Do not change it to a fixed offset or
  to MST.
- `POSTGRES_PASSWORD` takes effect only when the PostgreSQL volume is first
  initialized. Decide it before the first start and do not change it later.
- `POSTGRES_PORT` and `REDIS_PORT` are bound to `127.0.0.1` so the database and
  Redis are not reachable from the LAN.
- Browser access cookies are short lived; the rotating opaque server-side
  session uses the separate idle/absolute values and is capped at 400 days.
  Browsers may still cap persistent cookie lifetimes.
- Do not commit `.env`.
- The wage template is baked into both API and Worker images at the path above.
  Startup fails closed if its fixed identity, BIFF structure/privacy audit, or
  read-only mode does not match. Never point this setting at
  `samples/wage/20260601-0630_wageRecords.xls`; that file is historical reference
  data and is not present in a clean production checkout.

## Start Services

PowerShell:

```powershell
docker compose --env-file .env -f infra/docker/compose.local.yml up -d --build
```

Later restarts:

```powershell
docker compose --env-file .env -f infra/docker/compose.local.yml up -d
```

Expected containers:

```text
bestar_postgres_local
bestar_redis_local
bestar_api_local
bestar_web_local
bestar_worker_python_local
bestar_nginx_local
```

The first start can take several minutes because Docker downloads images and
Node/Python dependencies.

## Initialize Accounts

The API startup applies committed Prisma migrations. It does not create
warehouse users automatically. After the first start, seed default permissions
and roles.

PowerShell:

```powershell
docker compose --env-file .env -f infra/docker/compose.local.yml exec -T api pnpm --filter api prisma db seed
```

For an empty database, create the first administrator with one-time seed
variables. Replace the email and password before running the command:

```powershell
docker compose --env-file .env -f infra/docker/compose.local.yml exec -T `
  -e SEED_ADMIN_EMAIL="<admin-email>" `
  -e SEED_ADMIN_PASSWORD="<unique-strong-admin-password>" `
  -e SEED_ADMIN_NAME="Initial Administrator" `
  api pnpm --filter api prisma db seed
```

The seed is idempotent, rejects weak administrator passwords, and only creates
or updates the administrator when both `SEED_ADMIN_EMAIL` and
`SEED_ADMIN_PASSWORD` are provided. Do not write production passwords into the
repository or manually edit account tables. After the administrator logs in,
create office, warehouse, HR manager, and warehouse manager staff through the
user management API. For production pilot roster and password handoff, follow
[pilot-account-assignment.md](pilot-account-assignment.md).

## Verify Deployment

PowerShell:

```powershell
docker compose --env-file .env -f infra/docker/compose.local.yml ps
curl.exe http://localhost/api/health
curl.exe -I http://localhost/
```

WSL or Git Bash:

```bash
scripts/healthcheck.sh
```

The API health response should include `"status":"ok"` and database status
`"up"`.

Verify administrator login and API access.

PowerShell:

```powershell
curl.exe -sS -X POST http://localhost/api/auth/login `
  -H "Content-Type: application/json" `
  -d '{"email":"<admin-email>","password":"<unique-strong-admin-password>"}'

$env:TOKEN = "<accessToken from login response>"
curl.exe -sS http://localhost/api/auth/me -H "Authorization: Bearer $env:TOKEN"
curl.exe -sS http://localhost/api/users -H "Authorization: Bearer $env:TOKEN"
```

## P5-PILOT-01 Target Verification Record

Run this section on the target Windows 11 host before pilot. Do not treat a
developer machine or macOS rehearsal as final production evidence.

Never paste real passwords, JWT secrets, private keys, or full access tokens
into reports. Record only the vault/reference owner and the command result.

Minimum command evidence:

```bash
docker compose --env-file .env -f infra/docker/compose.local.yml up -d --build
docker compose --env-file .env -f infra/docker/compose.local.yml ps
scripts/healthcheck.sh

export BACKUP_DIR=/mnt/d/bestar-backups
BACKUP_DIR="$BACKUP_DIR" scripts/backup-postgres.sh
BACKUP_DIR="$BACKUP_DIR" scripts/backup-storage.sh
BACKUP_DIR="$BACKUP_DIR" scripts/check-backups.sh
DRY_RUN=1 BACKUP_DIR="$BACKUP_DIR" scripts/restore-postgres.sh "$BACKUP_DIR/postgres-bestar_unloading-YYYYmmdd-HHMMSS.sql"
DRY_RUN=1 scripts/restore-storage.sh "$BACKUP_DIR/storage-YYYYmmdd-HHMMSS.tar.gz"

DISK_USAGE_PATHS="/mnt/c/bestar-unloading /mnt/c/bestar-unloading/storage $BACKUP_DIR" scripts/check-disk-usage.sh
OUTPUT_DIR=/mnt/d/bestar-audit SIEM_SINCE_INTERVAL='24 hours' scripts/export-siem-audit.sh
```

Record the result in [pilot-run-checklist.md](pilot-run-checklist.md), including:

- target Windows host name, Docker Desktop version, LAN IP, and Git commit
- confirmation that sample secrets were replaced, without recording values
- real `ADMIN`, `OFFICE`, `WAREHOUSE`, `HR_MANAGER`, and `WAREHOUSE_MANAGER`
  account login and permission-denial evidence
- real Excel upload, parse, correction, report, label, scan, duplicate scan,
  reprint, and inventory evidence
- 150mm x 100mm paper label measurement and QR scan evidence
- backup, restore dry-run, disk check, and SIEM export evidence
- Windows Task Scheduler, cron, or local IT scheduler entries for backup
  freshness, disk usage, and SIEM export

Record every failure or workaround in [error-fix-log.md](error-fix-log.md).

## LAN Access

Find the Windows LAN IP:

```powershell
ipconfig
```

Use the IPv4 address for the active Ethernet or Wi-Fi adapter.

Office staff:

```text
http://<windows-lan-ip>/
```

Mobile or PDA loading scan:

```text
http://<windows-lan-ip>/mobile/load-jobs
```

Allow inbound HTTP through Windows Firewall:

1. Open Windows Security.
2. Go to Firewall & network protection.
3. Allow an app through firewall or create an inbound rule for TCP port 80.
4. Confirm the network profile is Private for the warehouse LAN.

Phones and PDA devices must be on the same LAN or Wi-Fi network as the Windows
host.

## View Logs

PowerShell:

```powershell
docker compose --env-file .env -f infra/docker/compose.local.yml logs --tail=200
docker compose --env-file .env -f infra/docker/compose.local.yml logs -f nginx
docker compose --env-file .env -f infra/docker/compose.local.yml logs -f api
docker compose --env-file .env -f infra/docker/compose.local.yml logs -f web
docker compose --env-file .env -f infra/docker/compose.local.yml logs -f worker-python
docker compose --env-file .env -f infra/docker/compose.local.yml logs -f postgres
docker compose --env-file .env -f infra/docker/compose.local.yml logs -f redis
```

## Stop And Restart

Stop application containers while keeping database and files:

```powershell
docker compose --env-file .env -f infra/docker/compose.local.yml down
```

Start again:

```powershell
docker compose --env-file .env -f infra/docker/compose.local.yml up -d
```

Then verify from WSL or Git Bash:

```bash
scripts/healthcheck.sh
```

Restart one service:

```powershell
docker compose --env-file .env -f infra/docker/compose.local.yml restart api
```

## Backup

Use a backup folder outside the project directory, preferably on another drive:

```text
D:\bestar-backups
```

From WSL:

```bash
export BACKUP_DIR=/mnt/d/bestar-backups
mkdir -p "$BACKUP_DIR"
BACKUP_DIR="$BACKUP_DIR" scripts/backup-postgres.sh
BACKUP_DIR="$BACKUP_DIR" scripts/backup-storage.sh
ls -lh "$BACKUP_DIR"
```

From Git Bash:

```bash
export BACKUP_DIR=/d/bestar-backups
mkdir -p "$BACKUP_DIR"
BACKUP_DIR="$BACKUP_DIR" scripts/backup-postgres.sh
BACKUP_DIR="$BACKUP_DIR" scripts/backup-storage.sh
ls -lh "$BACKUP_DIR"
```

Back up both PostgreSQL and `storage/`. A database dump alone is not enough
because uploaded Excel files and generated PDFs live in `storage/`.

## Restore

Read [backup-restore.md](backup-restore.md) before restore. Restore can change
database and file state.

From WSL:

```bash
export BACKUP_DIR=/mnt/d/bestar-backups
DRY_RUN=1 scripts/restore-postgres.sh "$BACKUP_DIR/postgres-bestar_unloading-YYYYmmdd-HHMMSS.sql"
DRY_RUN=1 scripts/restore-storage.sh "$BACKUP_DIR/storage-YYYYmmdd-HHMMSS.tar.gz"
```

Confirmed restore:

```bash
CONFIRM_RESTORE=yes scripts/restore-postgres.sh "$BACKUP_DIR/postgres-bestar_unloading-YYYYmmdd-HHMMSS.sql"
CONFIRM_RESTORE=yes scripts/restore-storage.sh "$BACKUP_DIR/storage-YYYYmmdd-HHMMSS.tar.gz"
scripts/healthcheck.sh
```

PostgreSQL restore creates a pre-restore dump first. Storage restore moves the
current `storage/` directory aside before extracting the archive.

## Common Faults

| Symptom | Check |
| --- | --- |
| Docker command fails | Docker Desktop is running, WSL 2 backend is enabled, and Linux containers are selected. |
| Port 80 already in use | Change `HTTP_PORT` in `.env`, restart compose, and use the new URL port. |
| Phone/PDA cannot connect | Windows Firewall, Private network profile, same LAN/Wi-Fi, correct IPv4 address. |
| nginx returns 502 | `api` or `web` is unhealthy; inspect `docker compose ... ps` and logs. |
| Startup fails, `dependency api failed to start`, Prisma `P1000` | The stack was started without `--env-file .env` and the public/tunnel overlays. Follow [production-startup-troubleshooting.md](production-startup-troubleshooting.md); never delete the PostgreSQL volume. |
| Upload succeeds but file missing | `storage\` exists, is shared with Docker Desktop, and is writable. |
| Backup script cannot run | Use Git Bash (or an installed WSL Ubuntu), not plain PowerShell or `C:\Windows\System32\bash.exe`, for `scripts/*.sh`. |
| Report generation fails | `samples\templates\卸柜报告-En.xlsx` is missing; copy it and rebuild `api`. |
| QR scans but API rejects | Confirm labels came from this environment and the pallet exists in the database. |
| Printed label is scaled | Disable "Fit to page" or automatic scaling in print dialog. |

## Daily Operator Checks

PowerShell:

```powershell
docker compose --env-file .env -f infra/docker/compose.local.yml ps
curl.exe http://localhost/api/health
```

WSL or Git Bash:

```bash
scripts/healthcheck.sh
ls -lh "$BACKUP_DIR" | tail
```

Confirm that office users can open `http://<windows-lan-ip>/` and PDA users can
open `http://<windows-lan-ip>/mobile/load-jobs`.

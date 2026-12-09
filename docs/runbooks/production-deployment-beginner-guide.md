# 生产环境小白部署指导手册 (Windows and Linux)

## Purpose

This is the beginner-friendly production deployment guide for the Bestar
Warehouse Unloading System. It is the Windows and Linux production deployment
manual for non-developer operators.

Use this guide when setting up a Windows 11 or Linux warehouse computer for
office users, warehouse mobile scanning, report generation, label generation,
and local data storage.

> **New Windows production host with public access (current production
> route):** follow the step-by-step
> [新 Windows 生产主机从零部署](fresh-windows-production-host.md) runbook. It
> covers this guide's Windows steps plus the Cloudflare Named Tunnel cutover in
> one order. This guide remains the reference for the LAN-only baseline, Linux
> and the acceptance checklist.

> **Start command rule (applies to every section below):** every
> `docker compose` command on a production or pilot host must include
> `--env-file .env`. With only `-f infra/docker/compose.local.yml`, Compose uses
> `infra/docker/` as the project directory and does **not** read the root
> `.env`. The first start then initializes PostgreSQL with the development
> default password, and every later correct start fails with Prisma `P1000`
> (see [production-startup-troubleshooting.md](production-startup-troubleshooting.md)).
> A host that publishes through Cloudflare Tunnel must additionally use the
> public and tunnel overlays shown in that runbook.

For platform-specific details, also keep these runbooks nearby:

- New Windows production host, end to end:
  [fresh-windows-production-host.md](fresh-windows-production-host.md)
- Production startup failures (`P1000`, `dependency api failed to start`):
  [production-startup-troubleshooting.md](production-startup-troubleshooting.md)
- Windows: [deploy-windows.md](deploy-windows.md)
- Linux: [deploy-linux.md](deploy-linux.md)
- Cloudflare Named Tunnel 中英双语操作手册:
  [cloudflare-named-tunnel-deployment.md](cloudflare-named-tunnel-deployment.md)
- Public access and free cloud choices:
  [public-access-and-free-cloud-deployment.md](public-access-and-free-cloud-deployment.md)
- Backup and restore: [backup-restore.md](backup-restore.md)
- Database migrations: [database-migrations.md](database-migrations.md)
- Account and permission setup:
  [account-role-permission-management.md](account-role-permission-management.md)

## Recommended Deployment Method

The Compose configuration in this guide is a local/LAN deployment baseline. Do
not forward its ports from an Internet router or attach it directly to a public
IP. For off-site browser access, first follow the public-access guide and its
security task sequence. It requires one canonical writer and exposes only the
protected HTTPS nginx entry point; PostgreSQL, Redis and internal API ports stay
private.

For the recommended dynamic-IP public pilot, do not hand-write a
`docker run cloudflared ...token...` command. Follow the named-tunnel profile,
token-file preflight, Access/MFA/cache checklist, backups and failure drills in
[Cloudflare Named Tunnel Deployment / Cloudflare 命名隧道部署](cloudflare-named-tunnel-deployment.md).
The broader platform comparison and architecture decision remain in
[public-access-and-free-cloud-deployment.md](public-access-and-free-cloud-deployment.md).
The public connector is optional to LAN operation and must never become a
health dependency of Web, API, PostgreSQL, Redis or document generation.

Use Git to download and update the source code.

Do not copy the whole developer working directory as the normal deployment
method. A developer directory often contains machine-specific caches and build
outputs such as `node_modules/`, `.venv/`, `.next/`, `dist/`, logs, and local
test data.

Git deployment keeps the production host reproducible:

```bash
git clone <your-git-repository-url> bestar-unloading
cd bestar-unloading
```

For updates, follow "Updating An Existing Production Host" below. Do not use a
bare `docker compose -f infra/docker/compose.local.yml up -d --build` on a
production host.

## Important Git Ignore Notice

The current repository intentionally does not track all local runtime files.

Git pull includes:

- application source code
- Docker Compose and nginx configuration
- Prisma migrations
- backup, restore, and healthcheck scripts
- committed runbooks
- empty `storage/` directory placeholders
- `.env.example`

Git pull does not include:

- `.env`
- production secrets
- PostgreSQL Docker volume data
- runtime files under `storage/`
- backup archives under `backups/`
- dependency caches such as `node_modules/`, `.venv/`, `.next/`, and `dist/`
- local Excel samples under `samples/`

The approved wage template is an exception to the old sample-dependent pattern:
it is a fully deidentified tracked asset at
`apps/worker-python/templates/wage/bestar-wage-template-v1.xls` and is baked into
both API and Worker images. The historical wage workbook under `samples/wage/`
is not a template and must not be copied to production.

This matters because the Docker API service expects the report template at:

```text
samples/templates/卸柜报告-En.xlsx
```

The path is fixed in `infra/docker/compose.local.yml`
(`REPORT_TEMPLATE_PATH=/workspace/samples/templates/卸柜报告-En.xlsx`), and the
API image copies `samples/` at **build** time. Put the templates in place before
the first `up --build`; if they are added later, rebuild `api`. The tracked
`apps/worker-python/templates/report/unloading-report-en-v1.xlsx` is used only by
the suspended cloud profile and is not a drop-in replacement for this path.

Before production testing, copy the required template files from the approved
release bundle, the development machine, or the current pilot machine:

```text
samples/templates/卸柜报告-En.xlsx
samples/templates/卸柜报告-Zh.xlsx
```

For pilot import testing, also copy real test unloading files if needed:

```text
samples/unloading-plans/
```

If the team wants a pure Git-only deployment later, the non-sensitive template
files should be explicitly unignored and committed after approval.

## Production Data Rule

Production data is not source code.

Always protect these items:

- PostgreSQL data volume `bestar_postgres_data`
- `storage/`, including original uploads, parsed JSON, reports, labels,
  corrections, and task reports
- `.env`, especially `POSTGRES_PASSWORD` and `JWT_SECRET`
- backup files

Do not run this command on a production or pilot host unless data loss is
intentional and a verified backup exists:

```bash
docker compose -f infra/docker/compose.local.yml down -v
```

## Windows 11 Deployment

### 1. Install Required Software

Install:

- WSL 2 (`wsl --install` in an administrator PowerShell, then reboot). Docker
  Desktop needs it as its engine; no Linux distribution setup is required.
- Docker Desktop for Windows
- Git for Windows, which provides Git Bash for running `scripts/*.sh`
- `jq` (`winget install jqlang.jq`), required by the Cloudflare Tunnel preflight

In Docker Desktop:

- choose the WSL 2 backend ("Use WSL 2 instead of Hyper-V"). Docker VMM is a
  macOS-only option.
- use Linux containers
- enable "Start Docker Desktop when you sign in to your computer". Docker
  Desktop runs only while the deployment user is signed in.
- start Docker Desktop before running commands

Verify in PowerShell:

```powershell
docker --version
docker compose version
docker run --rm hello-world
git --version
```

Run repository `.sh` scripts from Git Bash. Do not call
`C:\Windows\System32\bash.exe`; it may target an unconfigured WSL distribution.

### 2. Download The Project

Use a short local path. Avoid OneDrive, Desktop sync folders, or network drives.

PowerShell:

```powershell
cd C:\
git clone <your-git-repository-url> bestar-unloading
cd C:\bestar-unloading
```

If the project already exists:

```powershell
cd C:\bestar-unloading
git pull
```

### 3. Copy Required Template Files

Create the template directory if it does not exist:

```powershell
mkdir samples
mkdir samples\templates
```

Copy these files from the approved release bundle or existing pilot machine:

```text
samples\templates\卸柜报告-En.xlsx
samples\templates\卸柜报告-Zh.xlsx
```

Do not skip this step. Report generation can fail if
`samples\templates\卸柜报告-En.xlsx` is missing.

### 4. Configure Environment

PowerShell:

```powershell
copy .env.example .env
notepad .env
```

Generate `POSTGRES_PASSWORD` and `JWT_SECRET` as separate random hex strings
(hex avoids characters that would break the database connection URL):

```powershell
$bytes = New-Object byte[] 32
[System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
-join ($bytes | ForEach-Object { $_.ToString('x2') })
```

Minimum production values:

```dotenv
HTTP_PORT=80
POSTGRES_USER=bestar
POSTGRES_PASSWORD=<strong-production-password>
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
JWT_SECRET=<long-random-production-secret>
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

Rules:

- Do not commit `.env`.
- Do not use default passwords in production.
- Keep `NEXT_PUBLIC_API_BASE_URL=/api` for LAN phones and PDA devices.
- Keep Docker internal API URLs as `http://api:4000/api`.
- Keep the wage template identity values unchanged for this template version.
  API startup checks SHA/version, OLE/BIFF structure/privacy, and read-only mode
  before migrations; never work around a preflight failure by copying into a
  running container.
- `POSTGRES_PASSWORD` takes effect only when the PostgreSQL data volume is
  initialized for the first time. Decide it before the first start and do not
  change it afterwards; changing `.env` later does not change the database
  password and causes `P1000`.
- `POSTGRES_PORT` and `REDIS_PORT` are bound to `127.0.0.1` so the database and
  Redis are not reachable from the LAN. Only nginx port 80 is for LAN users.
- Keep timezone values as IANA names (`America/Edmonton`). Business time is
  computed in code as MDT (UTC-6) all year from November 2026; it does not
  depend on the Windows or container tz data. Do not change it to a fixed
  offset or to MST.
- Browser access cookies are short lived; the rotating opaque server-side
  session uses the separate idle/absolute values and is capped at 400 days.
  Browsers may still cap persistent cookie lifetimes.

### 5. Create Runtime Folders

PowerShell:

```powershell
mkdir storage -Force
mkdir C:\bestar-backups -Force
```

### 6. Start The Full Stack

PowerShell. Define the command arguments once per window; `--env-file .env` is
mandatory (see the start command rule at the top of this guide):

```powershell
Set-Location C:\bestar-unloading
$lanCompose = @('--env-file', '.env', '-f', 'infra/docker/compose.local.yml')
docker compose @lanCompose up -d --build
```

First startup can take several minutes. If Windows Firewall asks about Docker
Desktop, allow private networks only.

This is the LAN-only command. When the host will also publish through
Cloudflare Tunnel, follow
[fresh-windows-production-host.md](fresh-windows-production-host.md): after the
LAN baseline it switches to the production command with the public and tunnel
overlays, and `$lanCompose` is no longer used.

Expected containers:

```text
bestar_postgres_local
bestar_redis_local
bestar_api_local
bestar_web_local
bestar_worker_python_local
bestar_nginx_local
```

### 7. Initialize Accounts

Seed roles and permissions:

```powershell
docker compose @lanCompose exec -T api pnpm --filter api prisma db seed
```

Create the first administrator. The prompts keep the password out of the
PowerShell history:

```powershell
$adminEmail = Read-Host 'Admin email'
$secure = Read-Host 'Admin password' -AsSecureString
$adminPassword = [Runtime.InteropServices.Marshal]::PtrToStringAuto(
  [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure))
docker compose @lanCompose exec -T `
  -e "SEED_ADMIN_EMAIL=$adminEmail" `
  -e "SEED_ADMIN_PASSWORD=$adminPassword" `
  -e "SEED_ADMIN_NAME=Initial Administrator" `
  api pnpm --filter api prisma db seed
Remove-Variable adminPassword, secure
```

After the administrator logs in, create office, warehouse, HR manager, and
warehouse manager accounts through the system user management screen or API.
For production pilot roster and password handoff, follow
[pilot-account-assignment.md](pilot-account-assignment.md). Do not manually edit
password hashes in PostgreSQL.

### 8. Verify Windows Deployment

PowerShell:

```powershell
docker compose @lanCompose ps
curl.exe http://localhost/api/health
curl.exe -I http://localhost/
```

Git Bash (from `/c/bestar-unloading`):

```bash
scripts/healthcheck.sh
```

Expected API health:

```json
{"status":"ok","database":{"status":"up"}}
```

Office URL:

```text
http://<windows-lan-ip>/
```

Mobile scan URL:

```text
http://<windows-lan-ip>/mobile/load-jobs
```

Allow inbound TCP port 80 in Windows Firewall from the approved LAN range only
(administrator PowerShell):

```powershell
New-NetFirewallRule -DisplayName "Bestar approved LAN browser" `
  -Direction Inbound -Action Allow -Protocol TCP `
  -LocalPort 80 -RemoteAddress <approved-lan-cidr> -Profile Private
```

Do not create inbound rules for PostgreSQL, Redis or API ports, and do not add
router port forwarding.

### 9. Windows Backup

Use Git Bash for backup scripts:

```bash
cd /c/bestar-unloading
BACKUP_DIR=/c/bestar-backups scripts/backup-postgres.sh
BACKUP_DIR=/c/bestar-backups scripts/backup-storage.sh
ls -lh /c/bestar-backups
```

Copy the backup folder to a second disk or another approved location
regularly; a backup on the same single disk does not survive a disk failure.

Back up both PostgreSQL and `storage/`. A database dump alone is not enough.

## Linux Deployment

### 1. Install Required Software

Install Docker Engine, Docker Compose plugin, and Git.

Ubuntu or Debian example:

```bash
sudo apt-get update
sudo apt-get install -y ca-certificates curl git
sudo install -m 0755 -d /etc/apt/keyrings
sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
sudo chmod a+r /etc/apt/keyrings/docker.asc
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo "$VERSION_CODENAME") stable" | sudo tee /etc/apt/sources.list.d/docker.list >/dev/null
sudo apt-get update
sudo apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
```

Verify:

```bash
docker --version
docker compose version
sudo docker run --rm hello-world
git --version
```

Optional: allow the deployment user to run Docker without `sudo`.

```bash
sudo usermod -aG docker "$USER"
```

Log out and log back in after changing Docker group membership.

### 2. Download The Project

Use a stable host directory:

```bash
sudo mkdir -p /opt/bestar-unloading
sudo chown "$USER":"$USER" /opt/bestar-unloading
cd /opt
git clone <your-git-repository-url> bestar-unloading
cd /opt/bestar-unloading
```

If the project already exists:

```bash
cd /opt/bestar-unloading
git pull
```

### 3. Copy Required Template Files

Create the template directory:

```bash
mkdir -p samples/templates
```

Copy these files from the approved release bundle or existing pilot machine:

```text
samples/templates/卸柜报告-En.xlsx
samples/templates/卸柜报告-Zh.xlsx
```

Do not skip this step. Report generation can fail if
`samples/templates/卸柜报告-En.xlsx` is missing.

### 4. Configure Environment

```bash
cp .env.example .env
nano .env
```

Minimum production values:

```dotenv
HTTP_PORT=80
POSTGRES_USER=bestar
POSTGRES_PASSWORD=<strong-production-password>
POSTGRES_DB=bestar_unloading
POSTGRES_PORT=127.0.0.1:15432
REDIS_PORT=127.0.0.1:16379
CORS_ORIGINS=http://localhost,http://127.0.0.1,http://<server-lan-ip>
TZ=America/Edmonton
OPERATIONAL_TIME_ZONE=America/Edmonton
NEXT_PUBLIC_API_BASE_URL=/api
NEXT_PUBLIC_OPERATIONAL_TIME_ZONE=America/Edmonton
WEB_SERVER_API_BASE_URL=http://api:4000/api
WEB_API_PROXY_BASE_URL=http://api:4000/api
REDIS_URL=redis://redis:6379
STORAGE_ROOT=/workspace/storage
HOST_STORAGE_ROOT=./storage
JWT_SECRET=<long-random-production-secret>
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

### 5. Create Runtime Folders

```bash
mkdir -p storage backups
test -w storage
```

### 6. Start The Full Stack

`--env-file .env` is mandatory (see the start command rule at the top of this
guide):

```bash
docker compose --env-file .env -f infra/docker/compose.local.yml up -d --build
```

First startup can take several minutes.

### 7. Initialize Accounts

Seed roles and permissions:

```bash
docker compose --env-file .env -f infra/docker/compose.local.yml exec -T api \
  pnpm --filter api prisma db seed
```

Create the first administrator:

```bash
read -r -p 'Admin email: ' SEED_ADMIN_EMAIL
read -r -s -p 'Admin password: ' SEED_ADMIN_PASSWORD; printf '\n'
docker compose --env-file .env -f infra/docker/compose.local.yml exec -T \
  -e "SEED_ADMIN_EMAIL=$SEED_ADMIN_EMAIL" \
  -e "SEED_ADMIN_PASSWORD=$SEED_ADMIN_PASSWORD" \
  -e SEED_ADMIN_NAME='Initial Administrator' \
  api pnpm --filter api prisma db seed
unset SEED_ADMIN_EMAIL SEED_ADMIN_PASSWORD
```

### 8. Verify Linux Deployment

```bash
docker compose --env-file .env -f infra/docker/compose.local.yml ps
scripts/healthcheck.sh
curl http://localhost/api/health
curl -I http://localhost/
```

Expected API health:

```json
{"status":"ok","database":{"status":"up"}}
```

Find the LAN IP:

```bash
hostname -I
```

Office URL:

```text
http://<server-lan-ip>/
```

Mobile scan URL:

```text
http://<server-lan-ip>/mobile/load-jobs
```

Open firewall port 80 if needed:

```bash
sudo ufw allow 80/tcp
sudo ufw status
```

### 9. Linux Backup

```bash
export BACKUP_DIR=/var/backups/bestar-unloading
mkdir -p "$BACKUP_DIR"
BACKUP_DIR="$BACKUP_DIR" scripts/backup-postgres.sh
BACKUP_DIR="$BACKUP_DIR" scripts/backup-storage.sh
ls -lh "$BACKUP_DIR"
```

## Updating An Existing Production Host

Before updating:

```bash
BACKUP_DIR=<backup-directory> scripts/backup-postgres.sh
BACKUP_DIR=<backup-directory> scripts/backup-storage.sh
```

Windows production host published through Cloudflare Tunnel (current
production route): do not run Compose by hand. Use the gated update script,
which pauses on dirty worktrees, backs up PostgreSQL and `storage/`, builds
before stopping anything and verifies health afterwards:

```powershell
git pull --ff-only
scripts\update-production.cmd -ValidateOnly
# pause business writes (imports, generation, scanning)
scripts\update-production.cmd -BusinessPaused
```

See [cloudflare-named-tunnel-deployment.md](cloudflare-named-tunnel-deployment.md)
section 13.2 for its gates and failure codes.

LAN-only host (no public overlay), after the backups above:

```bash
git pull --ff-only
docker compose --env-file .env -f infra/docker/compose.local.yml up -d --build
docker compose --env-file .env -f infra/docker/compose.local.yml exec -T api pnpm --filter api prisma migrate status
docker compose --env-file .env -f infra/docker/compose.local.yml exec -T api pnpm --filter api prisma db seed
scripts/healthcheck.sh
```

The API container runs committed Prisma migrations during startup. If a schema
change exists, verify migration status before business testing.

## Fresh Install Or Migration

Fresh install:

- new Windows production host with public access: follow
  [fresh-windows-production-host.md](fresh-windows-production-host.md) step by
  step
- otherwise:
  - clone the repository
  - copy required template files before the first build
  - create `.env` with new secrets
  - start Docker Compose with `--env-file .env`
  - seed roles and the first administrator

When a new host replaces an existing public host, stop the old host's stack
and refresh the Cloudflare Tunnel token before the new host connects; two
connectors on one tunnel would split traffic between two writers.

Migration from another host:

- back up PostgreSQL on the old host
- back up `storage/` on the old host
- copy required template files
- recreate `.env` with approved production secrets
- restore PostgreSQL and `storage/`
- run healthcheck

Do not rely on Git to move production data.

## Production Acceptance Checklist

Before warehouse users start real work, verify:

- `docker compose --env-file .env -f infra/docker/compose.local.yml ps` (or the
  production command with the public and tunnel overlays) shows services healthy
- `GET /api/health` returns API status `ok` and database status `up`
- administrator login works
- office user login works
- warehouse user login works
- unauthorized user cannot access admin-only pages or APIs
- a real Excel unloading file can be imported
- duplicate import detection works for the same file
- an unloading report can be generated and downloaded
- a label PDF can be generated and downloaded
- a 150mm x 100mm label prints with scaling disabled
- mobile scan page opens from a phone or PDA on the warehouse LAN
- a scan transaction changes pallet state once
- backup scripts create PostgreSQL and storage backups
- restore procedure has been reviewed by the local owner

## Common Problems

| Symptom | Most likely check |
| --- | --- |
| API health is degraded | PostgreSQL is unhealthy, migrations failed, or `.env` database values are wrong. |
| Database status is down | Check `bestar_postgres_local` logs and `POSTGRES_PASSWORD` consistency. |
| Startup fails with `dependency api failed to start` or Prisma `P1000` | Usually the wrong start command. Follow [production-startup-troubleshooting.md](production-startup-troubleshooting.md). |
| Report generation fails | Confirm `samples/templates/卸柜报告-En.xlsx` exists on the host, then rebuild `api` (the template is copied into the image at build time). |
| Web opens but API calls fail | Use Docker/nginx routing consistently. Browser API calls should go through `/api`. |
| Phone cannot open the site | Check LAN IP, same Wi-Fi/LAN, firewall port 80, and `HTTP_PORT`. |
| Backup scripts fail on Windows | Run scripts from Git Bash, not plain PowerShell or `C:\Windows\System32\bash.exe`. |
| Tunnel preflight fails with `JQ_REQUIRED` | Install `jq` (`winget install jqlang.jq`) and reopen Git Bash. |
| Printed labels are wrong size | Use 150mm x 100mm paper and disable automatic print scaling. |
| Permission errors after login | Seed roles and permissions, then assign the correct role to the user. |

## What To Keep Written Down Offline

Keep these outside Git in an approved password manager or locked operations
document:

- production host name and LAN IP
- administrator account owner
- `.env` secret owner
- PostgreSQL password
- `JWT_SECRET`
- backup location
- restore approval owner
- printer model and label stock settings

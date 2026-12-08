# PUBLIC-DEPLOY-07 Linux Cloud Host Operations and Off-Provider Backup — Verification

- Task: `prompts/tasks/PUBLIC-DEPLOY-07Linux Cloud Host Operations and Off-Provider Backup.md`
- Date: 2026-12-08 (America/Edmonton)
- Host: macOS development machine (Intel), Docker Desktop, Docker 29.10.1, Compose v5.8.1
- Scope: repository implementation and automated contract. No cloud resource, real credential, real off-site
  target, domain or IP was used. The development stack, its `storage/` and its volumes were not touched.

## 1. What was delivered

| File | Purpose |
| --- | --- |
| `scripts/cloud-production.sh` | Linux entry point: `start`, `stop`, `status`, `update --validate-only [--allow-dirty]`, `update --business-paused`, `backup`. Always the root `.env` + `compose.local.yml` + `compose.cloudflare-tunnel.yml` + `compose.cloud.yml` + `--profile public-tunnel`; operators never type `-f`. Never `down -v`. |
| `scripts/cloud-backup.sh` | `create` (quiesced recovery point, age-encrypted), `upload` (S3-compatible, verified), `prune` (local retention), `scheduled`, `list` |
| `scripts/cloud-backup-pull.sh` | Default off-site mode: the office machine pulls (`ssh:` alias or `local:`), verifies and confirms back to the VM; also downloads in S3 mode |
| `scripts/cloud-restore-drill.sh` | Decrypt + verify + restore into the isolated project `bestar-cloud-restore-drill`, compare, health/read-only smoke, clean up |
| `scripts/cloud-backup-decrypt.sh` | Decrypt and verify one set into the plain inputs of `restore-postgres.sh` / `restore-storage.sh` (Windows fallback) |
| `scripts/check-cloud-backups.sh` | Integrity, freshness, off-site copy age, size and file-count drop |
| `scripts/cloud-monitor.sh` | Health, public listener, memory, CPU, data/boot disks, PostgreSQL/storage growth, queue backlog, failed generation jobs, backup checks, 7-day idle evidence |
| `scripts/cloud-install-systemd.sh`, `infra/systemd/bestar-cloud{,-backup,-monitor}.{service,timer}` | Reboot recovery (`RequiresMountsFor=` the data volume), daily backup 08:15 UTC (= 02:15 Edmonton), monitoring every 15 min |
| `scripts/cloud-ops/lib.sh`, `scripts/cloud-ops/container/*.sh` | Shared host helpers (bash 3.2+) and the steps that run inside the tools image |
| `infra/docker/cloud-ops-tools.Dockerfile` | Tools image on `postgres:17-alpine` (+ age, rclone, jq, GNU tar, curl); nothing is installed on the host |
| `infra/docker/compose.cloud-restore-drill.yml` | Drill overlay: own project, container names, subnet `10.250.51.0/24`, tunnel network |
| `infra/docker/compose.cloud-ops-test.yml` | Test-only: offline cloudflared stub, appended only with `BESTAR_CLOUD_OPS_TEST_MODE=1` (announced on every call) |
| `scripts/test-cloud-operations-contract.sh` | Contract (positive flow + all negative cases) |
| `infra/docker/compose.cloud.yml`, `scripts/test-cloud-compose-contract.sh` | Cloud API uses the Git-tracked report template; contract assertion + negative mutation `REPORT_TEMPLATE_UNTRACKED` |
| `scripts/cloud-data-root-init.sh` | Writes the volume marker `.bestar-data-root` (additive) |
| `docs/runbooks/cloud-host-operations.md` | Operator runbook (start/update, failure codes, backup modes, retention, restore drill, monitoring, idle-reclaim review) |
| `.env.example`, `docs/runbooks/{backup-restore,deploy-linux,monitoring-alerting-siem,production-startup-troubleshooting}.md` | Settings and pointers |

## 2. Design decisions

- **Equivalence with `update-production.ps1`.** Same order: validate (Git clean, `main`, synchronized with
  upstream; `.env` keys and values; secret paths ignored and not group/world readable; rendered config; no
  non-loopback port; all containers healthy; BullMQ `active/wait/paused/delayed/prioritized/waiting-children`
  = 0) → backup (stop on failure) → build before downtime → stop `cloudflared nginx web api` → `up --no-build
  --wait` → health, API restart count 0, API startup errors (`P1000|P3009|P3018|...`), `prisma migrate status`,
  tunnel-origin probe, public HTTPS. Additions for the cloud: data-volume marker/mount check, Docker-root free
  space, report-template check. Every failure prints `CLOUD_OPS_FAILED:<CODE>`.
- **Same recovery point.** `api` and `worker-python` (the only writers of PostgreSQL and `storage/`) are paused
  with `docker pause` while the dump, the storage inventory/archive, the row counts and the migration list are
  taken (measured: 3–4 s per backup in this run); they resume in a trap even on failure.
- **Encryption before anything leaves the host.** `pg_dump` and the tar stream go straight into `age` inside
  the tools container; plaintext SHA-256 and size are measured on the stream, so no plaintext dump/archive is
  written to disk. The manifest is encrypted too; only `index.json` (counts, sizes, commit — no path or file
  name) is plaintext. The VM holds only `age1…` recipients; a private key in the recipients file or `.env`
  fails with `CLOUD_BACKUP_PRIVATE_KEY_ON_HOST`.
- **Edmonton time** in the manifest uses the project's explicit permanent-MDT rule (UTC-6 from
  2026-11-01T06:00Z), not the image's tz data: e.g. `createdAtEdmonton=2026-12-08T11:18:48-06:00` for `17:18:48Z`.
- **Off-site.** Default pull mode: the VM keeps ciphertext; the office machine pulls through an ssh alias of
  the operator's own config (the VM has no inbound port), verifies, and writes `OFFSITE_CONFIRMED` (bound to
  that set's `SHA256SUMS`) back. Optional S3 mode: `rclone copy` + `rclone check --download`, credentials only
  through `docker run --env-file` from a `0600` file.
- **Retention never deletes the only off-site copy.** VM: newest `CLOUD_BACKUP_LOCAL_KEEP` always kept; older
  sets deleted only with a valid confirmation. S3: pruned only after the current upload verified, keep ≥ 1, and
  refused unless the protected set is among the kept ones. Office: keep ≥ 1, newest never pruned.
- **Reboot.** `ExecStop` leaves containers stopped, so Docker's `unless-stopped` does not start them before
  the unit; the unit requires the data mount, and `start` refuses a data root without the volume marker.
- **Report template on a clean checkout (handed over by 06).** `compose.cloud.yml` sets
  `REPORT_TEMPLATE_PATH` to the Git-tracked de-identified template; the Windows profile is unchanged. Found by
  this Task's contract: the old `bestar_api_cloud` image had been built from the development worktree and
  contained the git-ignored `samples/templates/`, hiding the gap; the contract now builds the cloud images from
  a clean copy first.
- **Local S3 simulator.** `quay.io/minio/minio` answered 401 and Docker Hub's MinIO image is not mirrored, so
  the S3-compatible test target is `rclone serve s3` from the tools image (a real S3 API server).

## 3. Contract run (`scripts/test-cloud-operations-contract.sh`, full mode)

Throw-away cloud host: clean Git copy of the worktree on `main` synchronized with a local bare origin; root
`.env` with synthetic secrets (`0600`); synthetic `eyJ…` token file (`0400`); temporary `BESTAR_DATA_ROOT`;
age key pair whose private key lives only in a separate "office" directory; offline cloudflared stub; local
webhook receiver; local S3 simulator. Storage seeded with the tracked pallet-contract sample, a real
unloading-plan workbook (CJK file name) and a boundary file with a space/CJK name.

Result: `CLOUD_OPERATIONS_CONTRACT:PASS`, 99 result lines, 669 s (includes building the cloud images from the
clean copy). Evidence (git-ignored): `test-results/public-deploy-07/{results.txt,contract.log,webhook-payloads.jsonl}`.

### 3.1 Positive flow

| Step | Result |
| --- | --- |
| Build `api web worker-python` from the clean copy; `start` | `CLOUD_START:PASS`; 7 services healthy; no host port; report template readable |
| `status`; seed the empty DB | `CLOUD_STATUS:HEALTHY` |
| `update --validate-only` | `CLOUD_UPDATE_VALIDATION:PASS` (and with `--allow-dirty`: pass + `CLOUD_UPDATE_VALIDATION_WARNING:CLOUD_GIT_WORKTREE_DIRTY`) |
| `backup create` | set = `postgres.sql.age storage.tar.gz.age manifest.json.age index.json SHA256SUMS COMPLETE`; all three `.age` files are age ciphertext; no `PostgreSQL database dump` or `AGE-SECRET-KEY` anywhere under backups, storage, `.env` or the VM key dir; `index.json` has no path |
| `check-cloud-backups.sh` before any pull | exit 1, `CLOUD_BACKUP_OFFSITE_MISSING` (critical) |
| Office pull (`local:` transport) | `pulled=1`; `OFFSITE_CONFIRMED` written on the VM; check → exit 0, `CLOUD_BACKUP_OFFSITE_CONFIRMED`; second pull idempotent |
| Restore drill on the pulled copy | `CLOUD_RESTORE_DRILL:PASS … tables=42 rows=191 migrations=39 files=10`; production row counts, container start times and storage hashes unchanged; drill containers and target removed |
| Decrypt for another host | `postgres.sql` is a pg_dump file; `restore-storage.sh` and `restore-postgres.sh` accept the outputs (`DRY_RUN=1`) |
| Retention | VM keep=1 with sets (confirmed, unconfirmed, newest): `deleted=1 skipped_unconfirmed=1`; after pulling: `deleted=1`, only newest left; office `--keep 1`: `pruned=2`, newest kept |
| S3 mode (`scheduled` ×2, off-site keep=1) | upload + download-verify, `CLOUD_BACKUP_UPLOAD:PASS`; remote holds exactly the newest set; office download from S3; restore drill on it → `CLOUD_RESTORE_DRILL:PASS` |
| Monitor baseline | exit 0; containers, public listener, memory, disks, queue, generation jobs, backup fresh + off-site confirmed, idle evidence insufficient — all ok; metrics recorded |
| Reboot | `ExecStop` → all stopped; `ExecStart` without the volume marker → `CLOUD_DATA_ROOT_NOT_MOUNTED`, nothing started; with the marker → healthy, same row counts |
| `update --business-paused` | backup → build → stop → up → health, migrations, tunnel probe → `CLOUD_UPDATE:PASS`, exactly one new backup; status healthy |

### 3.2 Negative cases (each failed with its code)

| Case | Code |
| --- | --- |
| Root `.env` missing (start, backup) | `CLOUD_ENV_FILE_MISSING` |
| `.env` readable by others | `CLOUD_ENV_FILE_PERMISSIONS` |
| Required key missing | `CLOUD_ENV_JWT_SECRET_MISSING` |
| Data disk not mounted: directory missing / empty mount point without marker | `CLOUD_DATA_ROOT_MISSING` / `CLOUD_DATA_ROOT_NOT_MOUNTED` |
| `update` without a mode; `--allow-dirty` with `--business-paused` | `CLOUD_UPDATE_MODE_REQUIRED`; `CLOUD_DIRTY_SWITCH_REQUIRES_VALIDATE_ONLY` |
| Worktree not clean | `CLOUD_GIT_WORKTREE_DIRTY` |
| Branch ahead of upstream | `CLOUD_GIT_NOT_SYNCHRONIZED` |
| Queue not empty (job in `waiting-children`) | `CLOUD_QUEUE_NOT_EMPTY` |
| Disk insufficient (Docker root / backup dir, controllable threshold) | `CLOUD_DISK_INSUFFICIENT` |
| Tunnel token readable by others | `CLOUD_TUNNEL_TOKEN_FILE_PERMISSIONS` |
| Encryption public key missing | `CLOUD_BACKUP_RECIPIENTS_MISSING` |
| Private key placed as recipients | `CLOUD_BACKUP_PRIVATE_KEY_ON_HOST` |
| Backup failure (database down) — no set, no partial left | `CLOUD_BACKUP_POSTGRES_DUMP_FAILED` |
| Update with a failing pre-update backup — image and start time unchanged | `CLOUD_UPDATE_BACKUP_FAILED` (inner `CLOUD_DISK_INSUFFICIENT`) |
| Restore target not empty | `CLOUD_RESTORE_TARGET_NOT_EMPTY` |
| Restore target inside the production data root — nothing created there | `CLOUD_RESTORE_TARGET_IS_PRODUCTION` |
| Ciphertext modified | `CLOUD_BACKUP_CHECKSUM_MISMATCH` |
| Manifest file hash / dump hash / row count does not match (re-encrypted with the public key) | `CLOUD_RESTORE_STORAGE_HASH_MISMATCH` / `CLOUD_RESTORE_DUMP_HASH_MISMATCH` / `CLOUD_RESTORE_ROW_COUNT_MISMATCH` |
| Wrong private key | `CLOUD_RESTORE_DECRYPT_FAILED` |
| Decrypt into a non-empty directory | `CLOUD_RESTORE_TARGET_NOT_EMPTY` |
| Office retention `--keep 0` | `CLOUD_BACKUP_RETENTION_INVALID` |
| S3 credentials missing | `CLOUD_OFFSITE_S3_CREDENTIALS_MISSING` |
| Off-site prune that would drop the protected copy — remote unchanged | `CLOUD_OFFSITE_PRUNE_UNSAFE` |

### 3.3 Monitoring and alerts

Induced problems (thresholds lowered for the run, web stopped, a job in `waiting-children`, one `FAILED`
async job, a new storage file, backup age limit 0) → exit 2 with `CLOUD_CONTAINER_UNHEALTHY` (`subject":"web"`),
`CLOUD_DISK_DATA_CRITICAL`, `CLOUD_DISK_BOOT_CRITICAL`, `CLOUD_MEMORY_CRITICAL`, `CLOUD_QUEUE_BACKLOG`,
`CLOUD_GENERATION_FAILURES`, `CLOUD_STORAGE_GROWTH_HIGH`, `CLOUD_IDLE_RECLAIM_RISK`, `CLOUD_BACKUP_STALE`; nginx
stopped → `CLOUD_PUBLIC_LISTENER_UNHEALTHY`. (`CLOUD_POSTGRES_GROWTH_HIGH` also fired: with the minimum interval
forced to 0 s a few KiB over seconds extrapolates above 500 MiB/day; production uses ≥ 20 h.)

The webhook receiver got 14 alerts. Each has only `event, check, code, severity, value, threshold, unit,
subject`; codes match `^CLOUD_[A-Z_]+$`; values are numbers or null. None contains the PostgreSQL password, JWT
secret, tunnel token, S3 key/secret, the public host name, `example.test`, the data root/work paths, a
`bestar-cloud_` network name, or any IPv4 address.

## 4. Other checks run

| Command | Result |
| --- | --- |
| `scripts/test-cloud-compose-contract.sh` | PASS (05 contract + new `REPORT_TEMPLATE_UNTRACKED` mutation) |
| `scripts/healthcheck.sh` (development stack) | `Healthcheck passed.` |
| `scripts/check-backups.sh` (development `./backups`) | exit 1, both kinds `alert`: the newest development backups are from 2026-07-22. The script behaves as designed; no new development dump was taken for this Task. The cloud equivalent (`check-cloud-backups.sh`) is covered by §3. |
| `systemd-analyze verify` (Ubuntu 24.04 container, rendered units, stub `docker.service`) | exit 0; `OnCalendar` normalized to `*-*-* 08:15:00 UTC` and `*-*-* *:00/15:00` |
| shellcheck (`koalaman/shellcheck:stable`, `-S warning`) | only accepted warnings remain (fixed-format `ls \| grep`, intentional word splitting, variables used by sourcing scripts). Three `pipefail` + early-exit `grep -q`/`head` races were found and removed. |
| `scripts/run-public-deploy-05-cloud-profile.sh` (cloud profile with the tracked template) | see §5 |

Not run: API/Web unit and e2e suites (no application code changed).

## 5. Cloud profile runtime with the tracked report template

`scripts/run-public-deploy-05-cloud-profile.sh` → `PUBLIC-DEPLOY-05 cloud profile runtime verification: PASS`
(427 s): tunnel probe, Chromium en/zh-CN login/refresh/logout and ingress-claim checks (3 passed), workload
upload → parse → report + label generation with `REPORT_TEMPLATE_PATH` = the tracked template (1 passed;
`storage/reports` files under the data root: 2), worker pytest subset 46 passed, persistence after down/up
(1 passed). The cloud API therefore generates unloading reports without `samples/templates/`.

## 6. Limits and external items (PUBLIC-DEPLOY-10)

- Native Ubuntu 24.04 arm64 VM: real systemd boot with a real block-volume mount, `mountpoint` check, real
  `docker pause` timings on A1, real disk/memory figures and 7 days of idle evidence.
- Real off-site target: the office machine's ssh path to the VM (cloudflared access ssh or OCI Bastion), or a
  real S3-compatible bucket; first real encrypted backup, pull and restore drill; one drill with the Windows
  host as target (decrypt + `restore-postgres.sh`/`restore-storage.sh` were proved only with `DRY_RUN=1` here).
- A real `ALERT_WEBHOOK_URL` delivery must be observed before it is recorded as connected.
- The cloudflared container and the public HTTPS probe (`CLOUD_PUBLIC_PROBE`, `CLOUD_MONITOR_PUBLIC_URL_PROBE`)
  were disabled/stubbed in the contract; they need the real tunnel token and domain.
- Windows Git Bash for `cloud-backup-pull.sh` / `cloud-backup-decrypt.sh` (path conversion via
  `MSYS_NO_PATHCONV`/`cygpath`) is implemented but not executed on Windows here.

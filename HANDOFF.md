# Bestar Agent Handoff

> 新会话必须先读 `AGENTS.md` 和本文件，再核对当前 Task、任务索引、完成度报告与 `git status`。本文件用于交接，不替代验收证据。

## 交接元数据

- Generated at: `2026-12-08T20:10:00Z`
- Source: `claude-code /bestar-task PUBLIC-DEPLOY-08`
- Active Task: `prompts/tasks/PUBLIC-DEPLOY-08Single-Writer Migration and Cutover Tooling.md` — `DONE`.
- Next Task file: `prompts/tasks/PUBLIC-DEPLOY-09Web Mobile Scan Through Cloudflare Access.md` (`OPEN`, not started).
- Parallel items: `PUBLIC-DEPLOY-04` stays `CODE_COMPLETE_EXTERNAL_VERIFICATION_PENDING` (Published Route → `http://nginx:8080`).
- Session: `not supervised`. Git HEAD `bf32fbd`; both 07 and 08 work are uncommitted; the user commits personally.

## 现在在做什么

Nothing active. 08 closed: `scripts/test-cloud-migration-contract.sh` → `CLOUD_MIGRATION_CONTRACT:PASS`.

## 已完成（本会话）

- `scripts/cloud-migration.sh` (14 subcommands, dry-run unless `--apply`, `CLOUD_OPS_FAILED:<CODE>`):
  source-preflight/freeze/export, target-build/preflight/import/verify, cutover-checklist (10 items × operator+checker,
  in order), rollback-assess, cloud-freeze/export, source-rollback-prepare/import, source-start.
  Windows wrapper `scripts/cloud-migration.cmd` (CRLF, Windows-only subcommands).
- Container helpers `scripts/cloud-ops/container/migration-state.sh` + `migration-data.sh`; test overlay
  `infra/docker/compose.migration-source-test.yml`; runbook `docs/runbooks/cloud-migration-cutover.md`;
  report `docs/reports/public-deploy-08-migration-verification.md` (both whitelisted in `.gitignore`).
- Shared changes: `lib.sh` passes `BESTAR_BUILD_REVISION` (image label `org.opencontainers.image.revision`, set in
  `compose.cloud.yml`) and adds `ops_wait_postgres_tcp`; `backup-finalize.sh` skips chown/chmod when `HOST_UID` is empty
  (Windows); `cloud-restore-drill.sh` waits for TCP readiness; `.gitattributes` adds `*.sh text eol=lf`; `.env.example`
  documents `CLOUD_MIGRATION_*`. Task file, index and completion report updated.

### Tests actually run

- `scripts/test-cloud-migration-contract.sh` → PASS (108 PASS lines, 686 s): forward migration, every Task §4 negative,
  rollback B (old snapshot refused, newer cloud point restored) and A, Windows static checks + simulated Git Bash.
  Evidence (git-ignored): `test-results/public-deploy-08/`.
- Regression after the shared changes: `scripts/test-cloud-compose-contract.sh` PASS; `scripts/test-cloud-operations-contract.sh`
  full mode PASS (98); `scripts/healthcheck.sh` passed; shellcheck only accepted SC2010; `git diff --check` clean.
- Not run: API/Web/worker unit and e2e (no application code or UI text changed).

## 卡在哪里

- Remaining implementation: none. Blockers: none.
- External (PUBLIC-DEPLOY-10): dry-run of `scripts\cloud-migration.cmd source-preflight` / `source-freeze --role operator`
  on the real Windows host; Docker Desktop for Windows bind-mount export/restore; real-data rehearsal timings; the cutover.

## 下一步

- `/bestar-task PUBLIC-DEPLOY-09` in a fresh session.

## 不要再踩的坑

- A fresh postgres data dir reports healthy during the image's socket-only init server, then restarts: wait with
  `ops_wait_postgres_tcp` before restoring (else "the database system is shutting down").
- Test copies: `git add -A --force` before cloning, or tracked-but-ignored files (`docs/fixtures.md`) vanish and builds fail.
- Public-mode API rejects non-private `LAN_BROWSER_ORIGINS` (`LAN_BROWSER_ORIGIN_PRIVATE_REQUIRED`).
- Do not edit a contract script while it runs (bash reads lazily). Contracts share project `bestar-cloud`: run them one at a time.
- The VM never holds the backup private key; migration uses a one-time key removed by `target-verify --apply`.
- Earlier pitfalls still apply: never `down -v`; Docker Hub via `mirror.gcr.io`; do not "fix" UTC-6 back to MST.

## 权威参考

- `docs/reports/public-deploy-08-migration-verification.md`, `docs/runbooks/cloud-migration-cutover.md`,
  `docs/reports/public-deploy-07-cloud-operations-verification.md`, `docs/runbooks/cloud-host-operations.md`
- `prompts/tasks/PUBLIC-DEPLOY-09…10` Task files, `prompts/tasks/OPEN-FUNCTIONS-20260707Task Index.md`,
  `docs/reports/project-completion-status.html`, `docs/product/07-free-cloud-deployment-plan.md`

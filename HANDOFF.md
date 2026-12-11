# Bestar Agent Handoff

> 新会话必须先读 `AGENTS.md` 和本文件，再核对当前 Task、任务索引、完成度报告与 `git status`。本文件用于交接，不替代验收证据。

## 交接元数据

- Generated at: `2026-12-10T23:45:00Z`
- Source: `claude-code /bestar-task AMZ-POD-05`
- Active route: **Route A**. The new Windows production host completed `fresh-windows-production-host.md` steps 0–11
  on 2026-12-10 (see "运维进度" below). Next come the `PUBLIC-DEPLOY-04` and `PUBLIC-DEPLOY-02` field gates.
- **Task `AMZ-POD-05`: `DONE`.** **Next development Task: `AMZ-POD-06`** (fresh session, `/bestar-task AMZ-POD-06`).
  `AMZ-POD-01`…`04` are DONE and committed (`f866dc6`). `POD-00`…`05` are ARCHIVED. OCI line unchanged
  (`PUBLIC-DEPLOY-10` `ON_HOLD`).
- Session: `not supervised`.
- Git HEAD: `f866dc6`. This session's changes are **uncommitted**.

## 现在在做什么

`AMZ-POD-05` POD Document, Revision and Generation API is done (backend only). The Task file ends with a completion record.

- Report: `docs/reports/amz-pod-05-pod-document-api-verification.md`. It lists the routes, every stable code for
  AMZ-POD-06, the rules→tests mapping and the decisions taken.

### What was implemented

- Migration `20261212090000_pod_documents`:
  - 6 tables: `pod_documents`, `pod_revisions`, `pod_revision_containers`, `pod_revision_lines`, `pod_print_events`
    and `pod_audit_events`.
  - New enum values: `GeneratedFileType` `POD_DELIVERY_ORDER_PDF`/`_XLSX` and `AsyncJobType` `POD_DOCUMENT_GENERATION`.
  - Grants `pod.document.read/create/update/print/void`: ADMIN/OFFICE get all five; WAREHOUSE_MANAGER gets read and print.
- API module `apps/api/src/pod-documents/` under `/api/pod-documents`:
  - Endpoints: candidates, create, revise (`expectedRevision`), generate/regenerate, archive list/detail/revision,
    PDF/XLSX download, print (event + bytes) and void.
  - The rules live in `pod-rules.ts`.
- Generation: the save transaction writes an outbox `AsyncJob` that is dispatched after commit. The processor runs
  `unloading-worker pod-render` inside the api container and links the two `GeneratedFile` rows only when both are written.
- `infra/docker/api.Dockerfile` now installs `fonts-liberation`. Without it the renderer returns
  `POD_RENDER_FONT_UNAVAILABLE` inside the api container.

### Changed files (uncommitted)

- API:
  - `prisma/schema.prisma` and the new migration directory
  - `src/pod-documents/**` (new)
  - `src/app.module.ts`
  - `src/async-jobs/{async-jobs.module,async-jobs.processor,async-jobs.types}.ts` and `async-jobs.processor.pod.spec.ts` (new)
  - `src/auth/{permissions,default-rbac,default-rbac.spec,route-permissions}.ts`
  - `src/common/operational-time{,.spec}.ts` (new `operationalUsDateTimeText`)
  - `test/pod-documents.e2e-spec.ts` and `test/pod-documents-queue.e2e-spec.ts` (new)
- Infra: `infra/docker/api.Dockerfile`
- Scripts: `scripts/verify-amz-pod-05-migration.sh` (new)
- Docs:
  - the report above (whitelisted in `.gitignore`)
  - the Task file (DONE), `prompts/tasks/OPEN-FUNCTIONS-20260707Task Index.md` and
    `docs/reports/project-completion-status.html`
  - `HANDOFF.md`

### Tests actually run (Docker, rebuilt images)

- Red first: before the implementation, `pod-documents.e2e-spec.ts` failed (module not found).
- API:
  - `lint` → exit 0; `typecheck` → clean.
  - `test --runInBand` → 60 suites, 514 passed.
  - `test:e2e --runInBand` → 25 suites, 153 passed. This includes 13 cases on real samples and 1 case on the real
    Redis queue.
- Worker: `uv run pytest` → 384 passed (no worker change).
- `scripts/verify-amz-pod-05-migration.sh` → PASS. It covers the empty DB and a pre-migration copy of local data;
  every existing table is unchanged and the grants are exact.
- `scripts/healthcheck.sh` → passed.
- `git diff --check` → clean.
- Cleanup check afterwards: 0 POD rows, 0 POD files and 0 leftover queue keys. The real `storage/` was untouched.

## 运维进度：新 Windows 生产主机（2026-12-10，单独的 Claude Code 运维会话）

The operator ran the runbook on the host, and this session guided them step by step. Everything below is what the
operator **reported**. The agent had no access to the host or to Cloudflare, so none of it is agent-verified evidence.

- Done (operator-reported PASS):
  - Steps 0–5 (LAN baseline): `.env` phase 1, first `up` with `--env-file .env`, the healthy API/DB, admin seed,
    the LAN-CIDR firewall rule on port 80, the Docker subnet recorded, and the first backup.
  - Steps 6–9:
    - Case A: the old host was already stopped. The Tunnel token was refreshed, the route was checked for
      `http://nginx:8080`, and the token file was written and passed the ACL check.
    - Phase-2 `.env`, then preflight PASS, `start`/`status`/`probe`/`healthcheck.sh` PASS. `docker port` shows
      no host port for PostgreSQL or Redis.
  - Step 10:
    - **The Access application did not exist.** It was created this session: Self-hosted, full hostname with an empty
      path, session 24h, One-time PIN login plus Independent MFA (authenticator app), and one Allow policy that lists
      approved emails. There is no Bypass policy.
    - The cache-bypass rule already existed and is Active.
  - Step 11: every LAN and off-site acceptance item passed, as reported by the operator.
- Host specifics:
  - The repo is at `C:\bestar\stripSystem` (Git Bash: `/c/bestar/stripSystem`), not the runbook's
    `C:\bestar-unloading`.
  - Backups go to `C:\bestar-backups`.
  - The host now runs `1b13cf8`, which includes the AMZ-POD-03/04/05 migrations. `migrate status` reports
    42 migrations, up to date.
- First production update (`1b13cf8`), operator-reported:
  - The new stack started and all 7 containers were healthy, but `update-production.ps1` stopped right after the
    start. The red line was `Loaded Prisma config from prisma.config.ts.` and no `PRODUCTION_UPDATE_FAILED` code was
    printed.
  - Root cause: Windows PowerShell 5.1 with `$ErrorActionPreference='Stop'` turns `docker logs ... 2>&1` stderr into a
    terminating error. A second latent bug: the healthcheck defaulted to `http://localhost/`, which public mode no
    longer serves.
  - The remaining gates were finished by hand and passed: no error keywords in the API logs, `migrate status`
    (exit 0), `healthcheck.sh` with the LAN URLs, `probe`, and public `curl` = 302 (Access).
  - Business was resumed.
- Script fix (this session, **uncommitted**):
  - `scripts/update-production.ps1`: `Invoke-NativeChecked` and `Get-ComposeConfig` now relax the preference only
    around the native call, judge success by exit code alone, and turn captured stderr into text. The healthcheck
    uses the first `LAN_BROWSER_ORIGINS` origin (new code `LAN_BROWSER_ORIGIN_INVALID`).
  - `scripts/test-update-production-contract.ps1`: adds a behavioural check that loads the real helper from the AST,
    feeds it a `cmd.exe` stderr line with exit 0 and then exit 3, and confirms the preference is restored.
  - `docs/runbooks/cloudflare-named-tunnel-deployment.md` §13.2 (zh and en): adds a note on both changes.
  - Verification so far:
    - pwsh (Linux, `mcr.microsoft.com/powershell:lts-alpine-3.20`) parses both files with 0 errors.
    - A behavioural run of the helper with `sh` passed: stderr was captured as text, a nonzero exit failed with the
      code, and the preference was restored.
  - **External gate: Windows PowerShell 5.1 on the host.** Run `test-update-production-contract.ps1`, then
    `-ValidateOnly` and one real `-BusinessPaused` run that ends in `PRODUCTION_UPDATE:PASS`. The status of this fix
    is `CODE_COMPLETE_EXTERNAL_VERIFICATION_PENDING`.
- Owner question, answered: the owner asked how to disable Access or use a shared passphrase.
  - Access has no shared-password mode.
  - Recommended instead: add people's emails to the Allow policy, and let warehouse staff use the LAN URL.
  - Removing the application (runbook `cloudflare-named-tunnel-deployment.md` §9.1) is a documented, risk-accepted
    downgrade. It does not satisfy `PUBLIC-DEPLOY-02`.
  - The owner has not chosen a downgrade, so Access + MFA stays on.
- Not done yet:
  - Step 12: the daily backup routine and an off-machine backup copy.
  - The `PUBLIC-DEPLOY-04` and `PUBLIC-DEPLOY-02` field gates (redacted evidence goes into their reports).
  - The post-update steps from AMZ-POD-03/04: the shipment backfill and the Warehouse List import. They are **now
    due**, because the host runs `1b13cf8`.
- Changed files in this session: `HANDOFF.md` and the three script/runbook files listed above. The commands given to
  the operator were checked
  against `.env.example`, `compose.local.yml`, `scripts/cloudflare-tunnel-local.sh`,
  `scripts/verify-cloudflare-tunnel-contract.sh`, `apps/api/prisma/seed.ts` and the backup scripts.

## 卡在哪里

- Remaining implementation: `AMZ-POD-06` and `07` (both `OPEN`, in order).
- External verification:
  1. Unchanged from AMZ-POD-04: on the new production host, after the code update, import the Warehouse List once.
  2. Unchanged from AMZ-POD-03: run the shipment-field backfill (`docs/runbooks/shipment-fields-backfill.md`).
  3. The production update must rebuild the api image because of the font package. `scripts\update-production.cmd`
     already does this.
- Blockers: none.
- Known, not fixed: `migrate diff --exit-code` = 2 because of the same 11 pre-existing drift statements. None of them
  touches POD objects. A separate corrective Task is still recommended.

## 下一步

- Development: run `/bestar-task AMZ-POD-06` in a fresh session.
  - Prerequisite: images rebuilt with this diff. The owner may commit first.

## 不要再踩的坑

- AMZ-POD-06 must add `en.ts`/`zh.ts` copy for every code in the report's "Stable codes" section.
  - The role page also needs a `pod.document` resource and `print`/`void` action labels in `admin-labels.ts`.
    Until then the role page shows the generic "description unavailable" text for these permissions.
- The composer must send `idempotencyKey` (8–128 characters, `[A-Za-z0-9._:-]`) once per save attempt and reuse it on retry.
  - Edits must send `expectedRevision` = current revision number. `POD_REVISION_CONFLICT` means another save happened.
  - Clients must not send `totals`: the API rejects the field.
- When the composer edits a POD, call candidates with `excludePodDocumentId` so the POD's own pallets and FBA IDs are
  not counted as "used elsewhere".
- The API invokes the worker CLI inside the **api** container. Any new worker system dependency (fonts, native libs)
  must go into both `api.Dockerfile` and `worker-python.Dockerfile`.
- E2E with the queue enabled must use a run-owned `QUEUE_NAME`. With the default queue, the running api container
  consumes the job and writes into the real `storage/`.
- Never quote real FC codes or addresses, FBA IDs, Ref#, ISA IDs or container numbers in tracked files.
- On the production host, the first `up` must include `--env-file .env` (otherwise `P1000`). Never run `down -v`.
  Do not "fix" UTC-6 back to MST.
- Cloudflare Access: the "Add application" wizard creates nothing until its final **Save**. After any Access change,
  confirm with an anonymous `curl` that the response is a 302 to `*.cloudflareaccess.com`, and test in a private
  window. A PWA-cached Bestar page can make it look as if Access is missing.
- If the Tunnel is up while Access is missing, the public hostname has no edge gate. Stop `cloudflared`
  (`scripts/cloudflare-tunnel-local.sh stop`; the LAN is unaffected) until Access is saved.
- Preflight `CORS_ORIGIN_MISMATCH`: `CORS_ORIGINS` must be byte-identical to `PUBLIC_BASE_URL`. A shell variable with
  the same name overrides `.env`.

## 新会话启动清单

1. Read `AGENTS.md` and `.codex/skills/bestar-handoff/SKILL.md` (Claude Code: `/bestar-start`).
2. Check `git status`. Preserve the uncommitted AMZ-POD-05 changes unless the owner has committed them.
3. For development, start `AMZ-POD-06`. For operations, the new host is live (steps 0–11 done). Next:
   - the step-12 backup routine;
   - the `PUBLIC-DEPLOY-04` and `PUBLIC-DEPLOY-02` field gates;
   - after a code update, the Warehouse List import and the shipment backfill.

## 权威参考

- `docs/product/08-amazon-pod-delivery-order.md`, `prompts/tasks/AMZ-POD-0*.md`
- `docs/reports/amz-pod-05-pod-document-api-verification.md`, `docs/reports/amz-pod-04-warehouse-list-verification.md`
- `apps/worker-python/src/worker_python/pod/layout_contract.md`, `docs/reports/amz-pod-02-renderer-verification.md`
- `docs/runbooks/shipment-fields-backfill.md`
- `prompts/tasks/OPEN-FUNCTIONS-20260707Task Index.md`, `docs/reports/project-completion-status.html`
- `docs/runbooks/fresh-windows-production-host.md`, `docs/runbooks/production-startup-troubleshooting.md`

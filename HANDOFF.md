# Bestar Agent Handoff

> 新会话必须先读 `AGENTS.md` 和本文件，再核对当前 Task、任务索引、完成度报告与 `git status`。本文件用于交接，不替代验收证据。

## 交接元数据

- Generated at: `2026-12-11T18:10:00Z`
- Source: `claude-code /bestar-task AMZ-POD-07`
- Active route: **Route A**. The new Windows production host runs steps 0–11 (see "运维进度"); the `PUBLIC-DEPLOY-04` and
  `PUBLIC-DEPLOY-02` field gates come next on the ops side.
- **Task `AMZ-POD-07`: `CODE_COMPLETE_EXTERNAL_VERIFICATION_PENDING`.** Every automated gate passed. Only the office
  acceptance remains: a real print, Microsoft Excel, the production import and backfill, and business sign-off.
  `AMZ-POD-01`…`06` are DONE (06 committed in `7eb1b29`). `POD-00`…`05` are ARCHIVED. The OCI line is unchanged
  (`PUBLIC-DEPLOY-10` `ON_HOLD`).
- Session: `not supervised`.
- Git HEAD: `7eb1b29`. This session's AMZ-POD-07 changes are **uncommitted**.

## 现在在做什么

`AMZ-POD-07` exit gate. The report is `docs/reports/amz-pod-07-exit-gate.md`. It maps every scope item to evidence and
records the measured times.

### What was done

- New API gate `apps/api/test/pod-exit-gate.e2e-spec.ts` (9 cases):
  - Inputs: copies of 10 real plans with only the container number changed (`TSGU…`).
  - Chain: a historical container is backfilled → one POD with 10 containers and 300 lines → generate → print →
    revision 2 → reprint → void.
  - Side effects: the before/after snapshots are equal.
  - RBAC: a five-role × 14-route matrix.
  - Security: storage containment, including an outside path, a relative escape and a symlink swap; no path
    appears in any response; input length limits.
  - Concurrency: concurrent idempotent saves and concurrent edits.
  - Timings: save 0.5 s, generate PDF+Excel ≈ 8 s.
- `apps/web/e2e/pod-documents.spec.ts` gained:
  - a five-role menu/page/403 test;
  - a JavaScript-disabled first-paint single-language test (no flash);
  - a 200% zoom test;
  - 768 px in the layout matrix.
  - The run produced 60 screenshots, all reviewed.
- Minimal fix: `apps/web/src/app/pod/warehouses/page.tsx` now returns the shared POD 403 page without
  `pod.warehouse.read`. Before, it showed an inline alert; no data leaked.
- Docs:
  - the operator manual gained the section "Making An Amazon POD (制作 Amazon POD)";
  - the report was written and whitelisted in `.gitignore`;
  - the Task file, the Task Index and the completion report were updated.
- Confirmed, not changed: a replay with the same idempotency key but a different body returns the original POD and
  stores nothing new (the AMZ-POD-05 design).

### Changed files (uncommitted)

- `apps/api/test/pod-exit-gate.e2e-spec.ts` (new)
- `apps/web/e2e/pod-documents.spec.ts`
- `apps/web/src/app/pod/warehouses/page.tsx`
- `docs/reports/amz-pod-07-exit-gate.md` (new) and `.gitignore`
- `docs/runbooks/warehouse-operator-manual.md`
- `prompts/tasks/AMZ-POD-07Full Stack Print Exit Gate.md`, `prompts/tasks/OPEN-FUNCTIONS-20260707Task Index.md`
  and `docs/reports/project-completion-status.html`
- `HANDOFF.md`

### Tests actually run (Docker, rebuilt `api`, `web` and `e2e-web` images)

- API:
  - `lint` exit 0; `typecheck` exit 0.
  - unit 60 suites / 514 passed.
  - `test:e2e --runInBand` 26 suites / 162 passed.
- Web: `lint` exit 0; `typecheck` exit 0; `test` 316/316.
- Worker: `uv run pytest` 384 passed.
- Playwright (chromium):
  - `pod-documents.spec.ts` + `pod-warehouse-list.spec.ts`: 9/9.
  - Regression `brand-shell`, `core-pages` and `locale-switch`: 12/12. Two cases first got login `429` and passed
    when rerun after the window.
- Scripts:
  - `scripts/render-amz-pod-02-visual.sh` PASS; the sample comparison was reviewed again.
  - `scripts/verify-amz-pod-05-migration.sh` PASS on an empty database and on a copy of the populated one.
  - `migrate diff` still shows the same 11 legacy drift statements; none touches POD.
  - `scripts/healthcheck.sh` passed; `git diff --check` is clean.
- After cleanup: 0 POD rows or files, 0 `TSGU` containers, 0 run users or pay containers, and 0 FCs.
- A local-only E2E admin (`e2e-admin-amzpod07@…`) was created through the seed, as the owner approved for the local
  stack. Its password is only in the session scratchpad.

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
- Script fix (committed in `87270a2`):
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

## 卡在哪里

- Remaining implementation: none for the AMZ-POD line.
- External verification (AMZ-POD-07; the office does these; details are in the report's "External acceptance"):
  1. Print a real-data POD on the office printer at US Letter, scan the ISA barcode, and compare it with the
     hand-made POD. Confirm that per-page totals on multi-page PODs are acceptable.
  2. Open the Excel export in Microsoft Excel: no repair or external-link prompt, totals recalculate, and printing
     from Excel is acceptable.
  3. On the production host, import the Warehouse List once (AMZ-POD-04).
  4. On the production host, run the shipment backfill (AMZ-POD-03, `docs/runbooks/shipment-fields-backfill.md`).
  5. Business sign-off. After that, mark AMZ-POD-07 as `DONE` in the Task file, the index and the completion report.
- Blockers: none.
- Known, not fixed: `migrate diff --exit-code` = 2 from 11 pre-existing drift statements. A separate corrective Task is
  still recommended; it does not exist yet.

## 下一步

- Office/ops: run the AMZ-POD-07 external acceptance above. The production host first needs the code update that
  contains this diff, using `scripts\update-production.cmd`.
- Development: no OPEN development Task is queued. Candidates, both of which need a `/bestar-plan` session first:
  - the migration-drift corrective Task;
  - the deferred AI-assisted parsing, which the index says may be planned once the AMZ-POD line is complete.

## 不要再踩的坑

- The API gate derives workbooks by replacing the container number in the XML. Four of the ten plans carry it only in
  the file name, so each copy gets a ZIP archive comment instead. Otherwise the SHA-256 equals the original and the
  upload can fail as `DUPLICATE_IMPORT`.
- `api` lint (`--fix`) reformats only inside the container. Copy the file back with `docker compose cp` after linting.
- The local database has no Fulfillment Centers. The gates create a synthetic `YYC4`/`YEG2` row and delete it.
- About 54 old `TSPU…` containers (from July E2E runs) are in the local database. They are not POD data; leave them.
- Back-to-back Playwright runs hit the login rate limit (429). Wait instead of changing the limit.
- LAN access to the dev Mac (diagnosed 2026-12-11, read-only): `http://<Mac-LAN-IP>/` gets a TCP reset inside Docker
  Desktop's port forwarder before nginx sees it, while a plain host server on the same IP answers 200. Confirmed cause:
  `com.docker.backend.log` shows `rejected connection ... on fallback listener for loopback`; the privileged helper
  `com.docker.vmnetd` is not installed, so port 80 is loopback-only. Fix: Docker Desktop Settings → Advanced → "Allow
  privileged port mapping", or use a high `HTTP_PORT` such as 8088. Separately, the local API only allows the localhost
  `CORS_ORIGINS`, so a LAN origin must be added in `.env` (the owner edits it) and `api` recreated.
- The `test-results/amz-pod-02/png` sample rasters contain real business data. They are git-ignored; never copy them
  into tracked files.
- Unchanged from before:
  - The Web CSP allows frames only from `'self'` and `blob:`.
  - Headless Chromium downloads the PDF instead of printing it.
  - The Web image only has the API sources that `web.Dockerfile` copies.
  - The i18n guard forbids `document.body`.
  - POD `POST …/print` returns 201.
  - Never quote real FC codes, addresses, FBA IDs, Ref#, ISA or container numbers in tracked docs.
  - On the production host, the first `up` needs `--env-file .env`; never run `down -v`.
  - Do not "fix" UTC-6 back to MST.
  - After any Cloudflare Access change, check that anonymous `curl` gets a 302.

## 新会话启动清单

1. Read `AGENTS.md` and `.codex/skills/bestar-handoff/SKILL.md` (Claude Code: `/bestar-start`).
2. Check `git status`. Keep the uncommitted AMZ-POD-07 changes unless the owner has committed them.
3. For development, no Task is queued; plan first with `/bestar-plan`.
4. For operations, the next items are:
   - the AMZ-POD-07 office acceptance;
   - the step-12 backup routine;
   - the `PUBLIC-DEPLOY-04` and `PUBLIC-DEPLOY-02` field gates;
   - the Warehouse List import and the shipment backfill.

## 权威参考

- `docs/reports/amz-pod-07-exit-gate.md`, `prompts/tasks/AMZ-POD-07Full Stack Print Exit Gate.md`
- `docs/product/08-amazon-pod-delivery-order.md`, `docs/runbooks/warehouse-operator-manual.md`
- `prompts/tasks/OPEN-FUNCTIONS-20260707Task Index.md`, `docs/reports/project-completion-status.html`
- `docs/runbooks/fresh-windows-production-host.md`, `docs/runbooks/production-startup-troubleshooting.md`

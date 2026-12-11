# Bestar Agent Handoff

> 新会话必须先读 `AGENTS.md` 和本文件，再核对当前 Task、任务索引、完成度报告与 `git status`。本文件用于交接，不替代验收证据。

## 交接元数据

- Generated at: `2026-12-11T16:45:00Z`
- Source: `claude-code /bestar-task AMZ-POD-06`
- Active route: **Route A**. The new Windows production host runs steps 0–11 (see "运维进度"); the `PUBLIC-DEPLOY-04` and
  `PUBLIC-DEPLOY-02` field gates come next on the ops side.
- **Task `AMZ-POD-06`: `DONE`.** **Next development Task: `AMZ-POD-07`** (fresh session, `/bestar-task AMZ-POD-07`).
  `AMZ-POD-01`…`05` are DONE and committed (`1b13cf8`). `POD-00`…`05` are ARCHIVED. OCI line unchanged (`PUBLIC-DEPLOY-10` `ON_HOLD`).
- Session: `not supervised`.
- Git HEAD: `87270a2`. This session's AMZ-POD-06 changes are **uncommitted**.

## 现在在做什么

`AMZ-POD-06` POD Composer, Print and Archive Web is done (Web only; the API is unchanged from AMZ-POD-05).
Report: `docs/reports/amz-pod-06-pod-composer-web-verification.md` (behaviour, decisions, tests, manual steps).

### What was implemented

- `/pod` is now the POD list and archive. Users who have only `pod.warehouse.read` are redirected to `/pod/warehouses`.
  The other pages are `/pod/new`, `/pod/[id]` and `/pod/[id]/edit`, plus the download route `/pod/[id]/revisions/[n]/pdf|xlsx`.
  Every POD page shows the POD list / Warehouse List sub-navigation, and a URL opened without permission shows a 403 page.
- The composer rules live in `apps/web/src/components/pod/pod-flow.ts` and are unit tested.
- Print uses a hidden same-origin frame with the PDF blob. The Web CSP gained `frame-src 'self' blob:`, and that is the only
  CSP change. When the browser has no PDF viewer, Print downloads the PDF instead.
- There are 176 new en/zh keys. `admin-labels.ts` now has the `pod.document` resource and the `print`/`void` actions.

### Changed files (uncommitted)

- Web src:
  - `app/pod/{page.tsx,new/,[id]/}` (new pages and route; `page.tsx` is no longer a redirect) and `app/pod/warehouses/page.tsx`
  - `components/pod/{pod-flow.ts,pod-composer.tsx,pod-detail-panel.tsx,pod-page-chrome.tsx,pod-styles.ts}` (new)
  - `components/layout/office-shell.tsx` and `middleware.ts`
  - `lib/{api-client,date-time,permissions}.ts` and `lib/i18n/{admin-labels.ts,locales/en.ts,locales/zh.ts}`
- Web tests:
  - `tests/pod-flow.test.ts` (new), plus changes to `tests/i18n.test.ts` and `tsconfig.test.json`
  - `e2e/pod-documents.spec.ts` (new), plus changes to `e2e/pod-warehouse-list.spec.ts` and `e2e/real-workbook-fixture.ts`
- Infra: `infra/docker/web.Dockerfile` now copies `apps/api/src/pod-documents/pod-rules.ts` for the code-coverage unit test.
- Docs:
  - the report above, whitelisted in `.gitignore`
  - the Task file (DONE), the Task Index and `docs/reports/project-completion-status.html`
  - `HANDOFF.md`

### Tests actually run (Docker, rebuilt `web` and `e2e-web` images)

- `web lint` exit 0; `web typecheck` exit 0; `web test` 316/316.
- Playwright `pod-documents.spec.ts` and `pod-warehouse-list.spec.ts` (chromium): 7/7 passed.
  - The full flow ran in both en and zh-CN.
  - RBAC and 403 checks passed.
  - The layout matrix produced 36 screenshots: 390, 1366 and 1920 px, light and dark, en and zh. They were reviewed, and
    three layout fixes were made.
  - Browser errors: 0.
- Regression `core-pages.spec.ts`, `brand-shell.spec.ts` and `locale-switch.spec.ts`: passed. Two cases first got login `429`
  from the rate limit and passed when rerun after the window.
- `scripts/healthcheck.sh` passed; `git diff --check` is clean.
- After cleanup: 0 POD rows, 0 POD files, 0 run containers or pay containers, and no synthetic FC.
- API and worker tests were not rerun: there was no API or worker change this session.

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

- Remaining implementation: `AMZ-POD-07` (`OPEN`).
- External verification:
  1. From AMZ-POD-04 (unchanged): on the production host, after the code update, import the Warehouse List once.
  2. From AMZ-POD-03 (unchanged): run the shipment-field backfill (`docs/runbooks/shipment-fields-backfill.md`).
  3. A real printer and the in-browser print dialog are covered by AMZ-POD-07. Headless E2E covers only the download fallback.
- Blockers: none.
- Known, not fixed: `migrate diff --exit-code` = 2 because of 11 pre-existing drift statements. A separate corrective Task is
  still recommended.

## 下一步

- Development: run `/bestar-task AMZ-POD-07` in a fresh session.
  - Prerequisite: the `web` image is rebuilt with this diff. The owner may commit first.

## 不要再踩的坑

- The Web CSP (`apps/web/src/middleware.ts`) allows frames only from `'self'` and `blob:`. Before this Task it had no
  `frame-src`, so blob frames fell back to `default-src 'self'` and were blocked. Do not relax `object-src` or
  `frame-ancestors`.
- Headless Chromium has `navigator.pdfViewerEnabled === false`, so POD Print downloads the PDF there. E2E must expect that
  branch.
- The Web image only has the API sources it copies explicitly (see `web.Dockerfile`). A Web test that reads API source must
  add a `COPY` line.
- The i18n source guard forbids `document.body` in runtime code. Click a detached `<a download>` instead.
- POD `POST …/print` returns 201, not 200.
- POD E2E copies real plans and changes only the container number (`createDerivedSampleWorkbook`). Cleanup deletes POD rows,
  `storage/pod-documents/<podId>` and the run's pay containers before `DELETE /api/imports`.
- Back-to-back Playwright runs can hit the login rate limit (429). Wait for the window instead of changing the limit.
- Unchanged from before:
  - Never quote real FC codes, addresses, FBA IDs, Ref#, ISA or container numbers in tracked files.
  - On the production host, the first `up` needs `--env-file .env`; never run `down -v`.
  - Do not "fix" UTC-6 back to MST.
  - After any Cloudflare Access change, check that anonymous `curl` gets a 302.

## 新会话启动清单

1. Read `AGENTS.md` and `.codex/skills/bestar-handoff/SKILL.md` (Claude Code: `/bestar-start`).
2. Check `git status`. Keep the uncommitted AMZ-POD-06 changes unless the owner has committed them.
3. For development, start `AMZ-POD-07`.
4. For operations, the next items are:
   - the step-12 backup routine;
   - the `PUBLIC-DEPLOY-04` and `PUBLIC-DEPLOY-02` field gates;
   - after a code update, the Warehouse List import and the shipment backfill.

## 权威参考

- `prompts/tasks/AMZ-POD-07Full Stack Print Exit Gate.md`, `docs/product/08-amazon-pod-delivery-order.md`
- `docs/reports/amz-pod-06-pod-composer-web-verification.md`, `docs/reports/amz-pod-05-pod-document-api-verification.md`
- `prompts/tasks/OPEN-FUNCTIONS-20260707Task Index.md`, `docs/reports/project-completion-status.html`
- `docs/runbooks/fresh-windows-production-host.md`, `docs/runbooks/production-startup-troubleshooting.md`

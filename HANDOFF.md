# Bestar Agent Handoff

> 新会话必须先读 `AGENTS.md` 和本文件，再核对当前 Task、任务索引、完成度报告与 `git status`。本文件用于交接，不替代验收证据。

## 交接元数据

- Generated at: `2026-12-17T22:22:57Z`
- Source: claude-code `/bestar-task WEB-E2E-01` (resumed). Session: not supervised.
- **Task `WEB-E2E-01`: `DONE`.** No remaining implementation, no external verification, no blockers.
- Git HEAD: `8115c48`. Worktree: WEB-E2E-01's changes only, **uncommitted** (owner commits): `apps/web/e2e`, two `scripts/`, docs.
- `WEB-OPS-10/11/12`, `FILE-UPLOAD-02`: `DONE`. `FILE-UPLOAD-03`, `AMZ-POD-07`: `CODE_COMPLETE_EXTERNAL_VERIFICATION_PENDING` (office only).
- Active route: **Route A**. Ops side still has the `PUBLIC-DEPLOY-04` / `PUBLIC-DEPLOY-02` field gates (see "运维进度").
- **Next development action:** `/bestar-task WEB-E2E-02` in a fresh session.

## 本会话：WEB-E2E-01 修复过时的 E2E（DONE）

- Handoff at start: current (resumed the 2026-12-12 `CONTINUE` snapshot). Report: `docs/reports/web-e2e-01-stale-spec-repair-verification.md`.
- All 11 failures were stale tests, no product defect. Shared `apps/web/e2e/fixtures/db-fixture.ts` is the only `INSERT INTO import_files`
  and owns DB path lookups and cleanup.
- Two stale scripts fixed (needed for the required runners): `scripts/render-unload-report-02-visual.sh` (`height-overflow` now
  requires exactly 1 page with all 16 destinations, per UNLOAD-REPORT-03/05; it used to require early pagination) and
  `scripts/verify-unload-report-02.sh` (temp admin email lower-cased; the seed lower-cases, so cleanup never matched).

### Changed files (uncommitted)

- New: `apps/web/e2e/fixtures/db-fixture.ts`, the report (+ `.gitignore` line).
- `apps/web/e2e/{helpers,adaptive-report-layout.spec,dashboard.spec,dashboard-drilldown.spec,detail-back-navigation.spec,`
  `file-upload-unicode.spec,pallet-policy-full-stack.spec,parser-profile-review.spec,unload-report-rich-text.spec,`
  `web-ops-container-detail.spec,web-ops-exit-gate.spec,web-ops-inventory.spec,work-hours.spec}.ts`, `apps/web/e2e/fixtures/dashboard-exit-gate-fixture.ts`.
- `scripts/{render-unload-report-02-visual.sh,verify-unload-report-02.sh}`.
- Docs: Task file (DONE), Task index, completion report, WEB-OPS-12 report §6 pointer, `HANDOFF.md`.

### Tests actually run (Docker; rebuilt `api`, `web`, `e2e-web`; one spec per minute)

- Every spec twice, all passed, DB row counts and storage file count unchanged around each run: `parser-profile-review` 1,
  `web-ops-container-detail` 1, `web-ops-inventory` 1, `work-hours` 6, `detail-back-navigation` 6, `pallet-policy-full-stack` 1,
  `web-ops-exit-gate` 1, `dashboard` 8 and `dashboard-drilldown` 3 (via `run-dashboard-exit-gate-e2e.sh`), `file-upload-unicode`
  (via `run-file-upload-01-e2e.sh`, incl. its probe).
- `verify-unload-report-02.sh` / `-05.sh`: before the script fix, 02 failed at the visual step twice (spec itself passed) and both
  leaked 1 user per run (4 removed). After the fix: both scripts passed twice, counts unchanged.
- Mid-run failure probes (temp copies mounted over the spec, repo untouched) for `web-ops-container-detail` and `web-ops-exit-gate`:
  failed as intended, cleaned up. Direct `file-upload-unicode` run: fails at once naming the script, uploads nothing.
- Web lint 0, typecheck 0, test 338/338; eslint on `e2e/` in the `e2e-web` image 0; `scripts/healthcheck.sh` passed; `git diff --check` clean.
- Local E2E admin `e2e-admin-webe2e01@example.invalid` re-seeded; password only in a session temp dir (not in repo).

### Local cleanup (owner approved 2026-12-17, after the Task)

- Deleted 17 test accounts (14 `e2e-web-ops-02-*`, 3 `unload-report-02-*`) + 12 `E2E_WEB_OPS_02_*` roles, and 40 orphan storage
  dirs with no DB row or path reference (`WEBOPS02/09`, `TSPU…`, 2 empty attendance dirs). New baseline: users 82, roles 13,
  storage files 676; other tables unchanged. Healthcheck passed.
- Second approval: deleted `unload-report-01-e2e`'s 12 TSPU test containers with their 12 imports and 24 stored files, plus
  15 `unload-report-03/05-*` accounts with their 86 corrections and 23 failed report jobs. Baseline now: imports 100,
  containers 218, generated 220, users 67, roles 13, attendance 12, load_jobs 112, storage files 676 -> 652.
- Third approval: deleted `unload-report-01-e2e` + its last 14 imports with the 14 learning cases, 10 DRAFT profile versions,
  their 10 now-empty families, replay files, jobs and profile audit rows (24 stored files). 3 role rows it had assigned to other
  `e2e…` users were kept with `assigned_by_id` set to NULL. Baseline now: imports 86, containers 218, generated 210, users 66,
  roles 13, attendance 12, load_jobs 112, learning cases 13, profile versions 7, families 7, storage files 628.
- Fourth approval: deleted 8 `unload-report-…@example.invalid` accounts with their 1222 detached pallet events (CREATED /
  LABEL_PRINTED, no pallet/load job/adjustment), 5 corrections, 20 jobs, and the last 4 orphan dirs. Final local baseline:
  imports 86, containers 218, attendance 12, generated 210, load_jobs 112, users 58, roles 13, storage files 593. Nothing left
  from the residue list.
- Observation, no Task: attendance / unloading-wage / unloading-summary DTOs still expose `storagePath`.

## 之前的会话：WEB-OPS-12 详情页返回导航（DONE）

- Handoff at start: current. Web only: no API, worker, schema or dependency change.
- `components/layout/back-link.tsx` on import detail/new, container detail, parser profile detail/review, POD detail/new/edit
  (load failures included). Fixed parents, no browser history.
- `lib/return-to.ts`: `withReturnTo` (lists add their URL state) and `resolveReturnTo` (path must equal the parent, else the
  default list). Container quick-open carries it too; corrections and POD edit pass it on.
- Task assumptions that did not hold: the import list has no paging (status filters only); the profile list has no URL state.
- POD edit "Cancel" and the redirect after save are unchanged by requirement, so they drop the POD list state.

### Changed files (uncommitted)

- New: `apps/web/src/{lib/return-to.ts,components/layout/back-link.tsx,components/parser-profiles/parser-profile-detail-view.tsx}`,
  `apps/web/tests/return-to.test.ts`, `apps/web/e2e/detail-back-navigation.spec.ts`, the report (+ `.gitignore`).
- `apps/web/src/app/`: `imports/{page,new/page,[id]/page}.tsx`, `containers/{page,[id]/page,[id]/corrections/page}.tsx`,
  `parser-profiles/[id]/{page,review/page}.tsx`, `pod/{page,new/page,[id]/page,[id]/edit/page}.tsx`.
- `apps/web/src/`: `components/containers/{container-index-flow.ts,container-search-controls.tsx}`,
  `components/pod/pod-detail-panel.tsx`, `lib/i18n/locales/{en,zh}.ts`.
- `apps/web/tests/i18n.test.ts`, `apps/web/e2e/{web-ops-container-index,web-ops-exit-gate}.spec.ts` (URL now has `returnTo`).
- Docs: Task file, Task index, completion report, warehouse operator manual, `HANDOFF.md`.

### Tests actually run (Docker; rebuilt `web`, `e2e-web`)

- Red first (unit and Playwright). Web lint 0, typecheck 0, test 338/338; healthcheck and `git diff --check` clean.
- Playwright: `detail-back-navigation` 6/6; 11 regression specs passed (list in the report).
- **Four specs fail as committed, for older reasons, and were not fixed in the repo:** `parser-profile-review` (fixture lacks
  `storage_basename`), `web-ops-container-detail` (stale zh heading), `file-upload-unicode` (never cleans up, then 409),
  `web-ops-exit-gate` (stale dashboard selector, then `storagePath` missing in its cleanup). With temporary patched copies
  the first two pass, the exit gate passes every business assertion, and the import half of the unicode spec passes.
- Remaining / blockers / external verification: none.

## 之前的会话：WEB-OPS-10 按 FBA 号检索柜号（DONE）

- Handoff at start: current for FILE-UPLOAD-03; during the session a parallel WEB-OPS-11 session appeared in this checkout
  and then paused itself (its section below). Its files were not touched here; both added en/zh keys (no overlap).
- API: `common/container-search.ts` adds `FBA_SEARCH_MIN_LENGTH = 4`, `normalizeFbaSearchValue` (strip all whitespace,
  upper-case), `fbaSearchTerm`, `CONTAINER_MATCH_SOURCES`, `containerMatchFields`.
  - `ContainerSuggestionsService.list(query, { includeFba })`: only the `/api/containers/suggestions` controller passes
    `includeFba: true`. ≥ 4 chars → one SQL with `fba_match` CTE; ranks: number exact/prefix/substring 0-2, then FBA 3-5.
    Inventory endpoint runs the original SQL and response unchanged.
  - `ContainerIndexService`: same `containerNo` param, now "number or FBA"; `fba_match` CTE gated by a bound boolean
    (`One-Time Filter: false` below 4 chars), still one SQL, sorting still in Node.
  - New response fields (containers surface only): `matchedBy`, `matchedFbaShipmentIds` (≤ 3, distinct, asc),
    `matchedFbaShipmentCount`. No schema change, no migration, no permission change.
- Web: `components/containers/container-fba-match.tsx` (new) used in the combobox options and the list rows; helpers
  `fbaMatchView`, `fbaHighlightSegments` in `container-combobox-flow.ts`; combobox gets `instructions`; new i18n keys
  `i18n.containers.search.{label,placeholder,instructions,fbaPrefix,moreFba,fbaTitle}`; key `Search container index` removed
  (three Playwright specs renamed to "Container or FBA number" / "柜号或 FBA 号").
- Perf (100k synthetic lines, removed after): p95 suggestions 102.8 ms, list 164.7 ms → no `pg_trgm` index.

### Changed files (uncommitted)

- API: `src/common/container-search{,.spec}.ts`, `src/container-suggestions/{container-suggestions.service{,.spec},container-suggestions.controller}.ts`,
  `src/container-suggestions/dto/container-suggestion-response.dto.ts`, `src/corrections/container-index.service{,.spec}.ts`,
  `src/corrections/dto/container-index.dto.ts`, `test/container-suggestions.e2e-spec.ts`, `test/container-fba-search.e2e-spec.ts` (new).
- Web: `src/components/containers/{container-fba-match.tsx (new),container-combobox.tsx,container-combobox-flow.ts,container-search-controls.tsx}`,
  `src/app/containers/page.tsx`, `src/lib/api-client.ts`, `src/lib/i18n/locales/{en,zh}.ts`, `tests/container-fba-match.test.ts` (new),
  `e2e/container-fba-search.spec.ts` (new), `e2e/{web-ops-container-search,web-ops-container-index,web-ops-exit-gate}.spec.ts` (label rename;
  container-search also accepts the new match fields on the containers endpoint).
- Docs: Task file (DONE), Task Index, completion report, new report (+ `.gitignore` whitelist), `docs/runbooks/warehouse-operator-manual.md`, `HANDOFF.md`.

### Tests actually run (Docker; rebuilt `api`, `web`, `e2e-web`)

- Red first: API unit 3 suites failing; real-DB E2E 5 failing; web new test missing modules.
- API lint 0, typecheck 0, unit 62/539, `test:e2e --runInBand` 28/184.
- Web lint 0, typecheck 0, test 331/332 — the 1 failure is WEB-OPS-11's unfinished `office-nav-icons.tsx` (translator gate).
- Playwright chromium: `container-fba-search` 1/1 (en+zh, 390/1366/1920), `web-ops-container-search` 1/1, `web-ops-container-index` 1/1,
  `consolidated-container` 2/2, `locale-switch` 1/1.
- `web-ops-exit-gate.spec.ts`: **timeout (30 min) in an untouched dashboard step** — selector `a[href="/inventory"]` vs the tile's
  `/inventory?scope=REMAINING&…` href (since `cfd3d9b`). Container-page steps before it passed. Pre-existing, not fixed; no Task yet.
- `git diff --check` clean. Local E2E admin re-seeded (password only in this session's scratchpad).

### Ops (not blocking)

- Production finds historical FBAs only after the AMZ-POD-03 shipment backfill (`docs/runbooks/shipment-fields-backfill.md`).

## 之前的会话：WEB-OPS-11 左侧菜单收起（DONE）

- Handoff at start: current. This session compiled and verified the code a previous session had left unrun, and fixed it.
- Behaviour: desktop rail toggles 256px / 64px; cookie `bestar_sidebar`; server-rendered `data-sidebar`; one CSS variable
  `--office-sidebar-width` drives both rail width and content offset; tooltips on hover/focus; Web only, no new dependency.
- Fixed this session: E2E type error; translator-gate exemption for the copy-free icon file; Settings icon is now sliders
  (the old one looked like the theme sun); rail vertical padding tightened because the new toggle cut off "Admin" at 1366x768.
- Changed files: `apps/web/src/lib/sidebar.ts`, `src/components/layout/{office-sidebar.tsx,office-nav-items.ts,office-nav-icons.tsx}`
  (new); `src/components/layout/{office-shell,office-navigation}.tsx`, `src/app/{layout.tsx,globals.css}`,
  `src/lib/i18n/locales/{en,zh}.ts`; tests `tests/office-sidebar.test.ts` (new), `tests/{shell-brand-integration,i18n}.test.ts`,
  `e2e/office-sidebar-collapse.spec.ts` (new); Task file, Task index, completion report, new report (+ `.gitignore`),
  `docs/runbooks/warehouse-operator-manual.md`, `HANDOFF.md`.
- Tests run (Docker, rebuilt `web` + `e2e-web`): web lint 0, typecheck 0, test 332/332; Playwright chromium
  `office-sidebar-collapse` 1/1, `brand-shell` 2/2, `core-pages` 9/9, `locale-switch` 1/1, `web-ops-layout` 1/1 (the last two ran
  before the final padding tweak); `scripts/healthcheck.sh` passed; `git diff --check` clean.
- Not run: `web-ops-exit-gate.spec.ts` (known stale dashboard selector, see WEB-OPS-10).
- Remaining / blockers / external verification: none.

## 之前的会话：FILE-UPLOAD-03 多 sheet 版式与拼柜标记（CODE_COMPLETE_EXTERNAL_VERIFICATION_PENDING）

- Worker:
  - Shared rule `parser/container_identity.py`: system number = 11 chars without `B`; `B` in the sheet or the original file
    name → `consolidated` + `consolidatedSource` (`content` wins, else `filename`); `CONTAINER_NO_FILENAME_MISMATCH`,
    `CONTAINER_NO_SUFFIX_UNKNOWN`. Used by both built-in parsers and both profile contracts.
  - `parse-file` / `profile-execute` take `--original-filename`; the API passes `ImportFile.originalFilename`.
  - `workbook_source._read_xls` skips `XL_CELL_BLANK` (the real 2-sheet `.xls` read as 256 columns before).
  - Mapping contract `parser-profile-mapping-v2` (`sheets`, header/container consistency, row offsets for later sheets,
    `skip_unlabeled_total` → `SUMMARY_ROW_TOTAL_MISMATCH`). v1 unchanged.
  - `后补` reference placeholders → `REFERENCE_MISSING`; several refs in one cell → `REFERENCE_MULTIPLE_IN_CELL`.
- API: migration `20261213090000_container_consolidated_flag` (`is_consolidated`, `consolidated_source`); written on import
  parse and profile accept; list filter `consolidated=true|false`; detail fields; review `canonicalResult` shows the flag;
  `dist/src/corrections/backfill-consolidated-marker.js [--apply]` (dry-run default, never renames).
- Web: Consolidated / 拼柜 badge (list + detail, `components/containers/consolidated-badge.tsx`) and list filter; en/zh labels
  for the new codes; wizard "Read every visible sheet" (→ v2), "Skip a numbers-only total row", fields FBA Shipment ID /
  Reference / Weight.
- Finding for the office (counts only): on both sheets of the real `.xls` the bottom PCS total ≠ the sum of the rows (GW/VOL
  match). Import keeps all 183 detail rows and warns `SUMMARY_ROW_TOTAL_MISMATCH` per sheet.
- Rule 9: no existing test re-parses the ZCSU plan for its number, so none changed (list in the report).

### Changed files (this session, uncommitted)

- Worker: `parser/{container_identity.py (new),workbook_source.py,unloading_plan_cn.py,bestar_receiving.py,shipment_fields.py}`,
  `parser_profiles/{contracts,mapping,issue_registry,__init__}.py`, `batch.py`, `cli.py`; tests
  `unit/{test_container_identity,test_multi_sheet_profile}.py` (new), `fixtures/parser_profiles/east-west-multi-sheet-v2.json` (new),
  `unit/{test_xls_source,test_parser_profile_engine}.py`.
- API: `prisma/schema.prisma`, migration (new), `src/common/container-consolidation{,.spec}.ts` (new),
  `src/corrections/{consolidated-marker-backfill,backfill-consolidated-marker}.ts` (new),
  `src/corrections/{container-index.service{,.spec},corrections.service}.ts`, `src/corrections/dto/{container-index,correction-response}.dto.ts`,
  `src/imports/{imports.service{,.spec},worker-parser.service}.ts`, `src/parser-learning-cases/{parser-learning-cases,parser-profile-worker}.service.ts`,
  `src/parser-profiles/parser-profile-reviews.service.ts`, `package.json` (script `check:consolidated-marker`),
  `test/consolidated-container.e2e-spec.ts` (new).
- Web: `src/components/containers/{consolidated-badge.tsx (new),container-index-flow.ts,container-detail-flow.ts}`,
  `src/app/containers/{page.tsx,[id]/page.tsx}`, `src/components/imports/import-detail-flow.ts`,
  `src/components/parser-profiles/parser-profile-review-labels.ts`, `src/components/parser-learning/{parser-learning-flow.ts,parser-learning-labels.ts,parser-learning-wizard.tsx}`,
  `src/lib/{api-client.ts,i18n/status-labels.ts,i18n/locales/en.ts,i18n/locales/zh.ts}`,
  tests `{container-index-flow,import-detail-flow,parser-learning-flow}.test.ts`, `e2e/consolidated-container.spec.ts` (new).
- Docs: Task file (status), Task Index, completion report, new report + runbook (whitelisted in `.gitignore`), `HANDOFF.md`.

### Tests actually run (Docker; rebuilt `api`, `web`, `worker-python`, `e2e-web`)

- Worker `pytest` 428 passed; `ruff check src tests` clean; `mypy` on changed modules clean (14 old errors in `detector.py`).
- API lint 0, typecheck 0, unit 62/531. `test:e2e --runInBand` run 3×: first run 1 failure in the new suite (not reproduced,
  detail not captured), then 27/177 green twice. New suite then extended (learning case → inspect → v2 draft → preview) and
  passes 3/3 alone on the rebuilt image. `prisma migrate status` up to date (43).
- Web lint 0, typecheck 0, test 322/322.
- Playwright chromium: `consolidated-container.spec.ts` 2/2 (en, zh-CN), `parser-learning-wizard.spec.ts` 1/1, `locale-switch.spec.ts` 1/1.
- Backfill CLI dry-run on local DB: 3 legacy `…B` containers, 0 written. `git diff --check` clean.

### External verification (office) — why not DONE

1. Run the real learning case with the wizard (all sheets + total row option + 3 shipment fields), completion replay, approval.
2. Ask the customer about the PCS bottom totals.
3. Production: after the update, `consolidated-container-marker.md` dry-run; apply only after the office confirms the list.

## 之前的会话：FILE-UPLOAD-02 原始清单 `.xls` 导入（DONE）

- API: format is decided from content (zip vs OLE2 + BIFF8 records); extension must match. Stable codes
  `IMPORT_FILE_CONTENT_MISMATCH`, `IMPORT_FILE_ENCRYPTED`, `IMPORT_FILE_MACRO_NOT_ALLOWED`, `EMPTY_IMPORT_FILE`,
  `INVALID_IMPORT_FILE_TYPE`. Original bytes/SHA unchanged. New `GET /api/imports/:id/original` (`imports.read`).
- Worker: new `worker_python/parser/workbook_source.py`; detector, built-in parsers, profile inspection and mapping
  all open workbooks through it. `.xls` is read by `xlrd` into an in-memory openpyxl workbook. `XLS_CELL_ERROR`,
  `XLS_CONVERSION_TIMEOUT`, `XLS_CONVERSION_LIMIT_EXCEEDED`. Inspection: `sourceFormat: XLS`, `workbookType` stays
  `OOXML_XLSX` so the fingerprint equals the `.xlsx` one.
- Web: `accept=".xlsx,.xls,…"`, all upload copy says ".xlsx or .xls" (en + zh), new codes localized, import detail has
  "Download original file" / 下载原始文件 via `src/app/imports/[id]/original/download/route.ts`.
- Intended behaviour change: text bytes named `.xlsx` are now rejected at upload (were stored, then failed at parse).
  Three existing tests were updated for that (batch CLI, profile inspection, API "worker parse error" E2E).

### Changed files (uncommitted, this session)

- API: `src/common/workbook-file-format{,.spec}.ts` (new), `test/synthetic-cfb.ts` (new),
  `src/imports/imports.{service,controller}.ts`, `src/auth/route-permissions.ts`,
  `src/parser-learning-cases/parser-learning-cases.service.ts`, `test/imports.e2e-spec.ts`,
  `test/shipment-fields-backfill.e2e-spec.ts`.
- Worker: `parser/workbook_source.py` (new), `parser/{detector,unloading_plan_cn,bestar_receiving}.py`,
  `parser_profiles/{inspection,mapping,contracts,issue_registry}.py`, `task_reports/html_task_report.py`,
  `batch.py`, `cli.py`, `imports/registry.py`; tests `unit/test_xls_source.py` (new),
  `fixtures/xls_equivalence/{README.md,convert-xlsx-to-xls.sh}` (new), `integration/test_batch_cli.py`,
  `unit/test_parser_profile_engine.py`.
- Web: `e2e/file-upload-xls.spec.ts` (new), `e2e/public-tunnel-local.spec.ts`, `src/app/imports/{page,new/page,[id]/page}.tsx`,
  `src/app/imports/[id]/original/download/route.ts` (new), `src/components/imports/{import-upload-form.tsx,import-upload-flow.ts,import-detail-flow.ts}`,
  `src/components/parser-learning/parser-learning-labels.ts`, `src/lib/api-client.ts`,
  `src/lib/i18n/{locales/en.ts,locales/zh.ts,status-labels.ts}`, `tests/{api-client-imports,import-upload-flow}.test.ts`.
- Docs: Task file (DONE), Task Index, completion report, `docs/reports/file-upload-02-xls-import-verification.md` (new,
  whitelisted in `.gitignore`), `docs/runbooks/warehouse-operator-manual.md`, `HANDOFF.md`.
- Still uncommitted from the earlier planning session (keep): `CONTEXT.md`, both FILE-UPLOAD-02/03 Task files.
- Git-ignored, not committed: `samples/xls-equivalence/` (5 LibreOffice conversions of real samples).

### Tests actually run (Docker; rebuilt `api`, `web`, `worker-python`, `e2e-web`)

- Red first: worker test module missing; API E2E got `INVALID_IMPORT_FILE_TYPE` for `.xls` on the old image.
- Worker `pytest` 402 passed; `ruff check` and `mypy` on changed files clean.
- API lint 0 (formatting copied back from the container), typecheck 0, unit 61 suites / 527, `test:e2e --runInBand` 26 / 174.
- Web lint 0, typecheck 0, test 317/317.
- Playwright chromium: `file-upload-xls.spec.ts` 2/2 (en + zh-CN); regressions `public-tunnel-local` 1, `file-upload-unicode` 1, `locale-switch` 1, `core-pages` 9, `parser-learning-wizard` 1 — all passed (run one spec per minute; a first combined run hit login `429` on 5 cases, not a code failure).
- `git diff --check` clean. No schema change, no migration.
- A local-only E2E admin `e2e-admin-fileupload02@example.invalid` was seeded (owner-approved pattern); its password is only
  in the session scratchpad.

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

## 并行规划：WEB-OPS-10 按 FBA 号检索柜号（2026-12-11，claude-code product planning）

- Separate planning session, run while another session executes FILE-UPLOAD-03. No code changed.
- New Task file `prompts/tasks/WEB-OPS-10Container Search by FBA Shipment Id.md` (`OPEN`, already whitelisted by
  `WEB-OPS*`). Added one entry to the Task index and one section to the completion report.
- Scope: the `/containers` search box (suggestions + `?containerNo=` list filter) also matches
  `container_lines.fba_shipment_id`: whitespace removed, case-insensitive, substring, FBA only when the query is 4+ chars.
  Results show the matched FBA. An FBA in several containers lists all of them. `/inventory` suggestions stay unchanged.
  Add the `pg_trgm` index migration only if the 100k-row p95 is above 200 ms.
- Order: run **after FILE-UPLOAD-03** reaches a terminal state (both touch `container-index.service.ts` and the list filters).
- Note: production only finds historical FBAs after the AMZ-POD-03 shipment backfill. The local DB has 1376 lines, all
  with an empty FBA.
- Tests: none run (planning only). `git diff --check` clean on the touched docs.

## 卡在哪里

- FILE-UPLOAD-02: nothing remaining, no external step. The production host gets it with the next code update.
- FILE-UPLOAD-03: only the office steps listed above.
- AMZ-POD-07 external verification (office), unchanged: real US Letter print + ISA scan, Microsoft Excel open/print,
  production Warehouse List import (AMZ-POD-04), production shipment backfill (AMZ-POD-03,
  `docs/runbooks/shipment-fields-backfill.md`), business sign-off.
- Blockers: none.
- Known, not fixed: `migrate diff --exit-code` = 2 from 11 pre-existing drift statements (no corrective Task yet).

## 下一步

- Development: `/bestar-task WEB-E2E-02` in a fresh session (prerequisite: owner may commit WEB-E2E-01 first; keep its changes either way).
- Office/ops: AMZ-POD-07 acceptance, step-12 backups, `PUBLIC-DEPLOY-04`/`02` field gates.

## 不要再踩的坑

- WEB-E2E-01 specifics:
  - New DB fixtures go through `e2e/fixtures/db-fixture.ts` (`insertImportFilesSql`, `*StoragePath`, `cleanup*`); never read
    `storedPath`/`storagePath` from import/report/label responses.
  - Dashboard tiles: `dashboardRemainingTile(page)`, not `a[href="/inventory"]`.
  - `file-upload-unicode`, `dashboard*`, rich-text, adaptive specs only via their scripts; the verify-unload-report scripts run
    `up -d --build` (restart nginx after).
  - Emails passed to `prisma db seed` are stored lower-cased; exact-match cleanup must lower-case too.
  - `pnpm --filter web lint` does not cover `e2e/`; lint it in the `e2e-web` image.
  - Docker Desktop may be stopped at session start: `open -a Docker`.
- WEB-OPS-12 specifics:
  - Back targets go through `BackLink` + `resolveReturnTo(value, parent)`; never put a raw `returnTo` into an href or use
    `router.back()`. A new list filter must be part of the list's href helper, or it is lost on return.
  - Detail URLs opened from a filtered list now end in `?returnTo=…`; do not assert them with `$`.

- WEB-OPS-11 specifics:
  - Rail width and content offset come only from `--office-sidebar-width`; never hard-code `w-64` / `lg:pl-64` again.
  - A new nav entry needs an item in `office-nav-items.ts` and an icon in `office-nav-icons.tsx` (unit test enforces both).
    At 1366x768 the expanded rail has about 3px to spare, so a 13th entry will make it scroll.
  - Every Playwright run wipes `test-results/`; copy screenshots out before running the next spec.
  - In zsh `$C up` fails (no word splitting); use a bash script or function for the compose prefix.
- WEB-OPS-10 specifics:
  - FBA matching goes only through `fbaSearchTerm` / the `fba_match` CTE; the inventory endpoint must keep `includeFba` off.
  - `/containers/suggestions` items now carry `matchedBy` etc.; tests comparing them to `{containerId, containerNo}` must map first.
  - Playwright `fill()` with the value already in the box fires no input event: clear first.
  - Never run two Playwright specs at once: they share `test-results/` and corrupt each other's traces.

- FILE-UPLOAD-03 specifics:
  - Container numbers go only through `container_identity.resolve_container_identity`; never re-add a local regex.
    The flag comes from the parse result (`consolidatedFieldsFromParse`), never from the number.
  - The worker needs `--original-filename`: the stored file has a sanitized/SHA name; ZCSU names its container only in the
    file name.
  - v2 `lineNo` offsets later sheets (`max_row` of earlier sheets); do not renumber, `@@unique([containerId, lineNo])`.
  - A learning-case draft stays `MAPPING` until a completed container is linked; that is not a v2 problem.
  - After `up -d --build api web`, nginx may keep stale upstreams (502, unhealthy) → `restart nginx` before Playwright.
  - The local E2E admin password was re-seeded this session; it is only in that session's scratchpad. Re-seed per the memory
    rule if needed.
- FILE-UPLOAD-02 specifics:
  - Open workbooks only via `worker_python.parser.workbook_source.open_source_workbook`; never call
    `openpyxl.load_workbook` directly in parsers, or `.xls` silently breaks.
  - LibreOffice `.xls` conversions drop `""` and formatted-empty cells; only `Unloading Plan SMCU1012780` is affected and
    its test is scoped. Do not widen that normalization to other fixtures.
  - openpyxl normal mode mutates on `iter_rows`; the `.xls` cache stores cell data and rebuilds a fresh workbook per open.
    Do not cache the Workbook object itself.
  - A test that uploads arbitrary text as `.xlsx` now gets 400; use a synthetic zip header to reach the worker.
  - The API imports list caps `limit` at 100.
  - Run Playwright specs one per minute (login limit 10/60 s), see the scratchpad batch pattern.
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
2. Check `git status`. Keep any uncommitted WEB-E2E-01 changes.
3. For development, start `WEB-E2E-02`.
4. For operations, the next items are:
   - the AMZ-POD-07 office acceptance;
   - the step-12 backup routine;
   - the `PUBLIC-DEPLOY-04` and `PUBLIC-DEPLOY-02` field gates;
   - the Warehouse List import and the shipment backfill.

## 权威参考

- `docs/reports/web-e2e-01-stale-spec-repair-verification.md`, `prompts/tasks/WEB-E2E-02Full Playwright Baseline and Runner.md`
- `docs/reports/web-ops-12-back-navigation-verification.md`, `docs/reports/web-ops-11-collapsible-sidebar-verification.md`
- `docs/reports/file-upload-03-multi-sheet-consolidated-verification.md`, `docs/runbooks/consolidated-container-marker.md`,
  `prompts/tasks/FILE-UPLOAD-03Multi Sheet Shipment Id Layout via Parser Profile.md`, `prompts/tasks/WEB-OPS-10Container Search by FBA Shipment Id.md`
- `docs/reports/file-upload-02-xls-import-verification.md`
- `docs/reports/amz-pod-07-exit-gate.md`, `prompts/tasks/AMZ-POD-07Full Stack Print Exit Gate.md`
- `docs/product/08-amazon-pod-delivery-order.md`, `docs/runbooks/warehouse-operator-manual.md`
- `prompts/tasks/OPEN-FUNCTIONS-20260707Task Index.md`, `docs/reports/project-completion-status.html`
- `docs/runbooks/fresh-windows-production-host.md`, `docs/runbooks/production-startup-troubleshooting.md`

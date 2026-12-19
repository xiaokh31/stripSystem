# Bestar Agent Handoff

> 新会话必须先读 `AGENTS.md` 和本文件，再核对当前 Task、任务索引、完成度报告与 `git status`。本文件用于交接，不替代验收证据。

## 交接元数据

- Generated at: `2026-12-19T20:20:34Z`
- Source: claude-code business Task (`/bestar-task PUBLIC-DEPLOY-11`). Session: not supervised.
- **Active Task `PUBLIC-DEPLOY-11` (Static Asset Caching and Compression on Production Ingress):
  `CODE_COMPLETE_EXTERNAL_VERIFICATION_PENDING`.** Local acceptance 1–12 passed; only item 13 (owner before/after measurement on the
  production host) is left.
- Git HEAD: `a24fd0a` (owner committed PUBLIC-DEPLOY-11). Worktree: runbook + Task doc fix for the PowerShell `nginx -T` check, `HANDOFF.md`.
- `FILE-UPLOAD-04`, `WEB-OPS-13`, `WEB-E2E-01/02`, `WEB-OPS-10/11/12`, `FILE-UPLOAD-02`: `DONE`. `FILE-UPLOAD-03`, `AMZ-POD-07`:
  `CODE_COMPLETE_EXTERNAL_VERIFICATION_PENDING` (office only). Ops side still has the `PUBLIC-DEPLOY-04` / `PUBLIC-DEPLOY-02` field gates.
- **Next action:** the production update at `a24fd0a` stopped at `PUBLIC_HTTPS_CHECK_FAILED` (see the section below): get the curl exit
  code from the host, then fix the cause (likely `update-production.ps1`) before rerunning; then PD-11 external verification (report §8).

## 本会话（续）：生产更新 `a24fd0a` 停在最后的公网检查（运维诊断，进行中）

- Owner ran `scripts\update-production.cmd -BusinessPaused` on the production host at commit `a24fd0a` (PUBLIC-DEPLOY-11 committed).
  Operator-reported, not agent-verified: backups written, images built, stop -> `up` all 7 healthy, `migrate status` 43 up to date,
  LAN `healthcheck.sh` passed, `tunnel-origin-probe` passed (exits silently), then `PRODUCTION_UPDATE_FAILED:PUBLIC_HTTPS_CHECK_FAILED`.
- Meaning: the last step `curl.exe` from the Windows host to `PUBLIC_BASE_URL` exited nonzero (an HTTP status problem would be
  `PUBLIC_HTTPS_STATUS_INVALID`). The script discards curl's stderr in `-Capture` mode, so the cause is unknown. An anonymous request
  is answered by Access at the edge (302) before the tunnel, so the PD-11 nginx change is an unlikely cause.
- First time the script reaches this step on this host (the 87270a2 fix was never run end to end; the 1b13cf8 update finished by hand).
  Candidates: Schannel revocation check (curl exit 35), DNS (6), timeout (28). Asked the owner for the curl exit code and the PD-11
  `nginx -T` / static header checks.
- Docs fixed: runbook 13.2 / 16.1 (zh + en) and the Task step 5 now give the PowerShell form of the `nginx -T` check (the bash form
  fails in PowerShell). No script change yet: fix `update-production.ps1` (print curl exit code + message; maybe
  `--ssl-revoke-best-effort`) after the cause is known, then run `test-update-production-contract.ps1` in the pwsh container.

## 本会话：PUBLIC-DEPLOY-11 生产入口静态文件缓存与压缩（CODE_COMPLETE_EXTERNAL_VERIFICATION_PENDING）

- Handoff at start: current (HEAD `93e8b72`, only the 4 planning files uncommitted).
- nginx: new http-level `infra/nginx/shared/response-policy.conf`, included by `nginx.public.conf` and `nginx.cloud.conf`:
  `map "$status:$uri" $bestar_cache_control` (empty only for 200/304 under `/_next/static/`, else `no-store`); `gzip` for
  `application/json` only, `gzip_min_length 1024`, `gzip_vary on`, `gzip_proxied any`. Both listeners (`nginx.public.conf` LAN server,
  `shared/public-listener.conf`) use `add_header Cache-Control $bestar_cache_control always;`. No new `location`, so security headers,
  `proxy_set_header`, ingress markers and the 413 contract are unchanged. Dev `nginx.conf` untouched.
- `cloudflared` `cpus: "1.00"` (`compose.cloudflare-tunnel.yml`; contract asserts `cpus == 1`). The cloud overlay does not override it, so
  the `ON_HOLD` cloud profile's `cloudflared` is 1 CPU too (cloud contract still passes, `compose.cloud.yml` unchanged).
- New runner `scripts/run-public-deploy-11-ingress-performance.sh` + spec `apps/web/e2e/public-deploy-11-static-cache.spec.ts`
  (`manifest.tsv` `script`): prepare (real-sample containers, report/labels, real `.xls`, POD) → check (headers / no-store list incl. dot
  segments / JSON gzip / single encoding for HTML+RSC / 5 downloads SHA vs storage / Chromium via the PD-09 HTTPS Access emulator with
  CDP) → cleanup; then nginx access-log windows. `verify-cloudflare-tunnel-local-integration.sh` gained both-listener cache asserts.
- Results: refresh/reopen 0 `/_next/static/` requests reach nginx (bytes ~336 KB → 65–95 KB); JSON 23,366 → 2,481 bytes; downloads
  unencoded, SHA equal, `Content-Disposition` unchanged on both listeners. Numbers in the report §4–§5.
- Found and fixed: the PD-04/PD-09 runners (and this runner's first version) ran the public-mode `up` without `--no-deps`, so Compose
  recreated postgres/redis with the public overlay (`ports: !reset []`) and the cleanup (api/web/nginx only) left the dev stack without
  host ports 15432/16379. All three runners now use `--no-deps`. This session restored them with `up -d --no-deps postgres redis`
  (volume `docker_bestar_postgres_data` kept).
- Observation (non-goal, not changed): each `/containers` load sends 43 `?_rsc=` prefetches (`no-store`), the main remaining bytes on refresh.
  A follow-up planning lead if the field numbers still show slow refreshes.
- Rule 7: `update-production.ps1` stops then starts nginx, so the single-file bind mount is remounted; macOS virtiofs cannot reproduce the
  Linux/WSL2 stale-inode case, so the production check is external step 5 (`nginx -T | grep -c "gzip on"`); runbook 13.2 has the fallback.

### Changed files (uncommitted)

- New: `infra/nginx/shared/response-policy.conf`, `scripts/run-public-deploy-11-ingress-performance.sh`,
  `apps/web/e2e/public-deploy-11-static-cache.spec.ts`, `docs/reports/public-deploy-11-ingress-performance-verification.md`
  (+ `.gitignore` line), Task file (from planning).
- Modified: `infra/nginx/{nginx.public.conf,nginx.cloud.conf,shared/public-listener.conf}`, `infra/docker/compose.cloudflare-tunnel.yml`,
  `scripts/{verify-cloudflare-tunnel-contract.sh,verify-cloudflare-tunnel-local-integration.sh,run-public-deploy-04-dual-ingress.sh,run-public-deploy-09-access-emulator.sh}`,
  `apps/web/e2e/manifest.tsv`, `docs/runbooks/{cloudflare-named-tunnel-deployment.md (§10, §13.2, new §16.1, zh+en),public-access-and-free-cloud-deployment.md,web-e2e.md}`,
  Task index, completion report, `.gitignore`, `HANDOFF.md`.
- Not changed: `apps/*/src`, `infra/nginx/nginx.conf`, prisma schema/migrations, dependencies, `compose.cloud.yml`, Cloudflare.

### Tests actually run (Docker)

- Red first (old config): new runner 3 failed / 3 passed (exit 1); integration `LAN_STATIC_CACHE_CONTROL_COUNT`; contract `CONNECTOR_HARDENING`.
- `nginx -t` on `nginx.public.conf` and `nginx.cloud.conf` (throwaway container): ok. Contract PASS; `test-cloud-compose-contract.sh` PASS;
  `verify-cloudflare-tunnel-local-integration.sh` PASS.
- New runner with build: 6/6 + nginx-log check PASS, exit 0.
- `scripts/run-web-e2e.sh --run-id pd11-20261219 public-deploy-04-dual-ingress public-deploy-09-access-scan public-deploy-11-static-cache locale-switch`:
  4/4 PASS, rows/files unchanged, RESIDUE 0, exit 0 (after the `--no-deps` change and the dot-segment cases).
- `run-public-deploy-05-cloud-profile.sh --reuse-local-images`: PASS.
- `run-web-e2e.sh --check` OK (43 specs); `test-run-web-e2e.sh` passed; `e2e/` eslint + `tsc --noEmit` in `e2e-web` clean; `bash -n` on
  the 5 scripts; `healthcheck.sh` passed; `git diff --check` clean.
- Not run: full 70-min runner; API/Web/worker lint/typecheck/unit (no app code changed).
- Local E2E admin `e2e-admin@example.invalid` re-seeded; password only in this session's scratchpad.

## 之前：规划 PUBLIC-DEPLOY-11（product planning，同日，已执行完毕）

- From the diagnosis below. User decisions (2026-12-19): one Task for all three items; change both production listeners (LAN 80
  and public 8080); `cloudflared` `cpus` fixed at `"1.00"`; completion needs an owner before/after measurement on the production
  host (local gates -> `CODE_COMPLETE_EXTERNAL_VERIFICATION_PENDING`, field record -> `DONE`).
- Task rules in short: only `/_next/static/` passes Next's immutable header (404 stays `no-store`); everything else keeps `no-store`;
  nginx gzip only for JSON (`gzip_proxied any`, min 1 KB), never for downloads; no `apps/*/src` change, no dependency, no migration;
  Cloudflare cache rule and Access untouched; dev `nginx.conf` untouched.
- Checked while planning: Web middleware matcher skips dotted paths; `update-production.ps1` stops then starts nginx/cloudflared
  (Task rule 7 still asks to confirm the single-file bind mount picks up the new config); the cloud contract concatenates
  `shared/*.conf` and fails on a LAN marker; `public-deploy-05` asserts public `/api/health` is exactly `no-store`.
- Open (defaults in the Task): dev `nginx.conf` compression (no); `cloudflared --protocol http2` (no, wait for field data).
- Files: new `prompts/tasks/PUBLIC-DEPLOY-11Static Asset Caching and Compression on Production Ingress.md` (covered by
  `!prompts/tasks/PUBLIC-DEPLOY*.md`), Task index (2026-12-19 entry), completion report (new section, `Open`), `HANDOFF.md`.
- Tests: none (planning only). `git diff --check` clean.

## 之前：诊断公网（Cloudflare Tunnel）访问慢（只读，同一会话）

- Handoff at start: stale (said HEAD `cfa370b` with FILE-UPLOAD-04 uncommitted; the owner committed it in `93e8b72`, worktree clean).
- User report: "通过 cloudflare 通道外网访问，速度很慢". No field data yet (where users are, which pages, first load vs refresh).
- Found in the repo (facts):
  - `infra/nginx/shared/public-listener.conf` adds `Cache-Control: no-store` with `always` to every 8080 response, including the
    content-hashed `/_next/static/*` files. Next sends `public, max-age=31536000, immutable`; nginx adds a second header and
    `no-store` wins, so every full page load re-downloads all JS/CSS through the Tunnel. LAN `nginx.conf` has no such header.
  - Measured locally (LAN nginx): `/login` loads 12 static files, 980 KB raw / 280 KB gzip; `.next/static/chunks` is 2.3 MB.
  - Web is `next start` (gzip on). The API has no compression and nginx has no `gzip`, so API JSON crosses the Tunnel uncompressed.
  - `cloudflared` is capped at `cpus: "0.50"`, `mem_limit: 256m`; protocol is the default (QUIC with fallback).
  - The Cloudflare Cache Rule bypasses cache for the whole hostname (documented security posture, keep it).
- Candidate Task (later created as `PUBLIC-DEPLOY-11`, see above; scope widened to the LAN listener too): public listener keeps `no-store` for HTML, `/api` and downloads, but lets
  `/_next/static/` keep Next's immutable header; nginx `gzip` for JSON on 8080; extend `verify-cloudflare-tunnel-local-integration.sh`
  (today it only asserts `no-store` on `/api/health`). Pitfall: an `add_header` inside a `location` drops all server-level
  `add_header`s (HSTS, nosniff, …), so the static location must repeat them.
- Field checks given to the owner: browser DevTools timing (TTFB vs download, refresh vs first load), `cloudflare.com/cdn-cgi/trace`
  `colo=` from the slow client, `cloudflared` "Registered tunnel connection" lines (edge location + protocol), `docker stats` CPU of
  `bestar_cloudflared_local`, office upload bandwidth. Paid Argo Smart Routing not recommended (zero-cost hosting).
- Tests: none (diagnosis only). Local `curl` against LAN nginx only; production host and Cloudflare not touched.

## 之前的会话：review FILE-UPLOAD-04（只读，Can commit: Yes）

- Handoff at start: current. No code or doc changed except this file.
- Blockers: none. Checked scope, i18n (9 `i18n.mergedCell.*` keys in en and zh), raw_json/original file, schema (none),
  Docker-only, `.gitignore` (report + Task visible, `samples/` ignored), temp storage in the API E2E, privacy of docs.
- Major (follow-up, not a regression): the dashboard queue `DESTINATION_CARTON_VOLUME_MISSING`
  (`apps/api/src/dashboard/operations-review.service.ts:226-236`) counts `container_lines` with `volume IS NULL`. Covered rows
  of a merged volume are stored with `NULL` on purpose, so they show as "目的仓、箱数或体积缺失" and can never be cleared (corrections
  are per destination). Merged sample: 2 rows (on HEAD they sat in `ZERO_VOLUME_WITH_CARTONS` via hidden 0s). The line has no marker:
  `volumeCbm` SHARED is top-level only (`unloading_plan_cn.py:163`). Needs a product decision -> `/bestar-plan`.
- Minor: merge reader reads the whole sheet XML without the inspection archive budget (`workbook_source.py:285`); malformed merge refs
  skipped without a count (`workbook_source.py:297-300`); lazy import pallets -> parser (`pallets/calculator.py:132`); revision-level
  warnings drop `field`/merged rows (`pod-rules.ts:657-670`, no Web consumer today); synthetic workbooks reuse a real sample's
  container number (`tests/unit/test_merged_cells.py:256`).
- Tests run this session: `worker-python` `uv run pytest tests/unit/test_merged_cells.py -q` 14 passed; one read-only count script
  on the real merged sample (31 lines, 2 with empty volume, both covered). Nothing else rerun (results of the Task session stand).

## 之前的会话：FILE-UPLOAD-04 合并单元格覆盖多行 FBA（DONE）

- Handoff at start: current (planning docs of FILE-UPLOAD-04 uncommitted, HEAD `cfa370b`).
- Worker: one merge reader `parser/workbook_source.read_merged_ranges` (`.xlsx` sheet XML, `.xls` BIFF8; inspection now calls it,
  old vs new inspection output identical in 72 runs); rules in new `parser/merged_cells.py` (`plan_merged_cells`, sorted by row/column),
  used by both built-in parsers. Text merges apply to every covered row; quantities stay on the anchor row with
  `MERGED_CELL_VALUE_SHARED` / `TOTAL` (placement table in the Task), `CROSSES_DESTINATION`, `LIMIT_EXCEEDED` (>5000 per sheet).
  Merged issues are subclasses, so other issues keep their JSON shape. `rawMetadata.mergedCells` always present; `raw_json` unchanged.
- Found during the work (not in the Task text, required by its rule 5): the pallet calculation runs per line, so covered volume rows
  (volume now empty) hit the 0.01 CBM zero-volume rule. `pallets/calculator.py` now reads `rawMetadata.mergedCells`
  (`quantity_shared_rows`) and skips that rule for them (red light first).
- Sample (prefix `UETU`): blank destinations 22 -> 0, groups 10 -> 9, FC lines 2/6/7/11, volume 73.388 -> 73.368, pallets 35 -> 36.
  Its legacy digest changed (old/new in the report); the other 25 digests, the Bestar sample digest and `raw_json` are unchanged.
- API: `sanitizeShipmentWarnings` keeps safe-integer `mergedFirstRow`/`mergedLastRow` (drops only an invalid field); POD candidates and
  revision lines carry `field` + merged rows; `resolveLine`: covered row with empty weight -> `SHARED` instead of `WEIGHT_MISSING`,
  anchor row unchanged -> `TOTAL` (weight and cartons). No schema/migration.
- Web: new `src/lib/i18n/merged-cell-labels.ts` (localized field names, no "row ?" when rows are missing) used by import detail,
  container detail and the POD composer chip; composer shows SHARED/TOTAL and drops them once a value is typed. en + zh keys `i18n.mergedCell.*`.

### Changed files (uncommitted)

- Worker: `src/worker_python/parser/{merged_cells.py (new),workbook_source.py,unloading_plan_cn.py,bestar_receiving.py}`,
  `src/worker_python/{parser_profiles/inspection.py,task_reports/html_task_report.py,pallets/calculator.py}`;
  tests `unit/test_merged_cells.py (new)`, `unit/{test_shipment_line_fields,test_xls_source}.py`,
  `fixtures/xls_equivalence/{convert-xlsx-to-xls.sh,README.md}`.
- API: `src/imports/shipment-line-fields{,.spec}.ts`, `src/pod-documents/{pod-rules{,.spec}.ts,pod-documents.service.ts,dto/pod-document.dto.ts}`,
  `test/merged-cell-destination.e2e-spec.ts (new)`.
- Web: `src/lib/i18n/merged-cell-labels.ts (new)`, `src/components/{imports/import-detail-flow.ts,containers/container-detail-flow.ts,pod/pod-flow.ts,pod/pod-composer.tsx}`,
  `src/lib/{api-client.ts,i18n/locales/en.ts,i18n/locales/zh.ts}`, `tests/{import-detail-flow,pod-flow}.test.ts`,
  `e2e/merged-cell-destination.spec.ts (new)`, `e2e/manifest.tsv`.
- Docs: Task file (DONE + evidence), Task index, completion report, new report
  `docs/reports/file-upload-04-merged-cells-verification.md` (+ `.gitignore` line), `docs/runbooks/warehouse-operator-manual.md`
  ("Lists with merged cells"), `.codex/skills/unloading-excel-parser/SKILL.md` (merged-cell rule), `HANDOFF.md`.
- Git-ignored, not committed: `samples/xls-equivalence/` gained the `.xls` conversion of the merged sample.

### Tests actually run (Docker; final `worker-python`, `api`, `web`, `e2e-web` images; nginx restarted)

- Red first: worker 6 tests + `ImportError` (no shared reader) + 3 pallet assertions failed on old code; API E2E 4/4 failed on the old
  `api` image (blank destinations, 10 label groups, POD candidates without covered rows). Summary in report §2.
- Worker: focused `-k "merged or shipment_line or xls or inspection or fingerprint"` 170 passed; full `pytest` 470 passed; ruff clean;
  mypy on 7 changed modules clean.
- API: lint 0 (two `--fix` reflows copied back), typecheck 0, unit 62/548, `test:e2e --runInBand` 29/189 (new suite 4/4).
- Web: lint 0, typecheck 0, test 349/349; `e2e/` eslint + `tsc --noEmit` in the `e2e-web` image clean.
- Runner: `--check` OK (42 specs); `fu04-20261218b` `merged-cell-destination` PASS (en + zh-CN); `fu04-20261218c` `consolidated-container`,
  `file-upload-xls`, `pod-documents`, `locale-switch` PASS, rows/files unchanged, exit 0. `scripts/healthcheck.sh` passed; `git diff --check` clean.
- First run `fu04-20261218a` failed (wrong input locator, cleanup in `finally` after timeout) and left 2 imports + containers; listed
  (dry-run), deleted via API, tombstones purged; local baseline back to imports 66, containers 35, storage files 208.
- Not run: full 70-min runner (unrelated specs untouched).
- Local E2E admin `e2e-admin@example.invalid` re-seeded; password only in this session's scratchpad.

## 之前的会话：规划 FILE-UPLOAD-04（product planning，已执行完毕）

- 2026-12-18: created the Task from the user report "有些拆柜清单中，存在多行 FBA 号，但是对应同一个目的仓…". User decisions: merged
  text applies to every covered row; blank not-merged destination still `MISSING_DESTINATION`; merged quantities stay on the first row,
  no split. Implemented above.

## 之前的会话：WEB-OPS-13 运营时钟渲染频率与只保留生效的设置项（DONE，已提交 `cfa370b`）

- Handoff at start: current (WEB-E2E-02 and the planning docs had just been committed in `ed44ff2`; worktree clean).
- Clock (`apps/web/src/lib/operational-clock-scheduler.ts`): remembers the last rendered second; an early timer in the same second
  only checks drift and reschedules; delay `Math.max(1, Math.ceil(1000 - remainder))`. Mount/resume/resync still render at once.
- Settings API (`apps/api/src/settings/`): only `palletLengthM`, `palletWidthM` and the two unloading wage rates are editable; the
  other 13 are read-only with the value the system uses (time zone = `operationalTimeZone()`), new field `readOnlyReason`
  (`SYSTEM_FIXED` / `DEPLOYMENT_CONFIG`), read-only selects carry one option, DB query only reads editable keys. `PATCH
  /api/settings/operational` checks keys first: any read-only key -> 400 `SETTING_NOT_EDITABLE`, nothing written. `deliveryPhase`
  default now `Production`. No migration; old rows kept.
- Settings page: read-only controls disabled with a localized reason and localized value, no "Default" line; time zone mismatch
  warning (API vs web `OPERATIONAL_TIME_ZONE`) renders only after hydration. Descriptions of `siteName`, `deliveryPhase`,
  `operationalTimeZone` corrected (en + zh, API English too). Report: `docs/reports/web-ops-13-clock-and-settings-verification.md`.

### Changed files (committed in `cfa370b`)

- API: `src/settings/{settings.service.ts,settings.service.spec.ts,dto/operational-settings-response.dto.ts}`, `test/settings.e2e-spec.ts`.
- Web: `src/lib/operational-clock-scheduler.ts`, `src/components/settings/{operational-settings-form.tsx,operational-settings-flow.ts (new)}`,
  `src/lib/{api-client.ts,i18n/operational-settings-labels.ts,i18n/locales/en.ts,i18n/locales/zh.ts}`,
  tests `{operational-clock,admin-localization,api-client-admin}.test.ts`, `tests/operational-settings-read-only.test.ts` (new),
  `e2e/{settings,pallet-policy-full-stack}.spec.ts`.
- Docs: new report (+ `.gitignore` line), `docs/runbooks/warehouse-operator-manual.md` ("Operational settings"), WEB-OPS-13 and
  WEB-E2E-02 Task files, Task index, completion report, `docs/reports/web-e2e-02-full-baseline.md`, `HANDOFF.md`.
- Not changed: worker, mobile app, Prisma schema/migrations, dependencies, `web-ops-clock.spec.ts`.

### Tests actually run (Docker; rebuilt `api`, `web`, `e2e-web`, restarted nginx)

- Red first (files copied into the running old containers): clock unit 151 renders/60 s on the old scheduler; API unit 7 failing;
  new web unit did not compile (helpers missing).
- API lint 0 (two `--fix` reflows copied back), typecheck 0, unit 62 suites / 545, `test:e2e --runInBand` 28 / 185.
- Web lint 0, typecheck 0, test 346/346; `e2e/` eslint + `tsc --noEmit` in the `e2e-web` image clean.
- `scripts/run-web-e2e.sh --check` OK; runner `webops13-20261218`: `web-ops-clock` (60 + 60 renders, limit 62), `settings`,
  `pallet-policy-full-stack`, `brand-identity`, `locale-switch`, `core-pages`, `dashboard-clock-integrity` all PASS, RESIDUE 0, exit 0.
- `operational_settings` 15 rows, values unchanged before deploy -> after runs; only the 4 editable keys' `updated_at` changed.
- Screenshots viewed: settings en/zh light 1366x768 and zh 390x844, no mixed language.
- `scripts/healthcheck.sh` passed; `git diff --check` clean. Not run: full 70-min runner, worker tests (worker untouched).
- Local data: `dashboard-clock-integrity` left 2 empty dirs under `storage/unloading_wage_settlements/2001-01/`; removed by literal
  path (dirs back to 242). Local E2E admin `e2e-admin@example.invalid` re-seeded; password only in this session's scratchpad.

## 之前的会话：规划 WEB-OPS-13（product planning，已执行完毕）

- 2026-12-18: created the Task from the user report "后台修改区域时间保存后并没有真正修改". User decisions: time zone read-only showing
  the value in effect; the 10 other unused settings read-only too; clock fix limited to the duplicate render. Implemented above.

## 之前的会话：WEB-E2E-02 全量 Playwright 基线与 runner（DONE 2026-12-18，已提交 `ed44ff2`）

- Handoff at start: current (WEB-E2E-01 DONE and committed in `cc5b8ed`). Report: `docs/reports/web-e2e-02-full-baseline.md`.
- Built: `apps/web/e2e/manifest.tsv` (41 specs: 27 direct, 12 script, 2 via, 0 manual; unregistered spec = exit 2),
  `scripts/run-web-e2e.sh` (one spec at a time, 65 s between direct specs, continues after failure, per-spec results in
  `web-e2e-results/<run-id>/`, `--check/--list/--direct-only/--run-id`, credentials env-only, refuses public mode, row/file
  counts around every entry -> `RESIDUE`), `scripts/test-run-web-e2e.sh` (16 fake-docker checks), English runbook
  `docs/runbooks/web-e2e.md`.
- Baseline before fixes: 27 pass, 4 fail, 10 residue. 3 failures (`brand-identity`, `wage-hours-08`, `public-deploy-09`) and all
  10 residues were test problems, fixed (root causes per spec in report §3). `pallet-policy-full-stack` also changed a local
  setting without changing row counts (restored hard-coded defaults); now restores the original values.
- **Blocker (product defect, not fixable here because `apps/web/src` is out of scope):** `web-ops-clock` renders the clock about
  1.5x per second (85-104 renders/60 s, limit 62). Cause: `apps/web/src/lib/operational-clock-scheduler.ts` since WEB-DASHBOARD-09
  uses fractional `performance.now()` time, so `delayMs` is fractional, Chromium truncates it, the timer fires ~1 ms early and
  re-renders the same second. Suggested Task `WEB-OPS-13` (file not created): round the delay up and/or skip a render when the
  second is unchanged; unit test with fractional time and early timers. Close WEB-E2E-02 after `scripts/run-web-e2e.sh web-ops-clock` passes.

### Changed files (committed in `ed44ff2`)

- New: `apps/web/e2e/manifest.tsv`, `scripts/{run-web-e2e.sh,test-run-web-e2e.sh}`, `docs/runbooks/web-e2e.md`, the report
  (both whitelisted in `.gitignore`; `web-e2e-results/` ignored).
- `apps/web/e2e/fixtures/db-fixture.ts` (`cleanupContainerFixtures` + `importIds`, `purgeDeletedImports`,
  `cleanupUnloadingWageSettlements`, `cleanupUnloadingWorkers`).
- Specs: `brand-identity`, `consolidated-container`, `current-artifact-replacement`, `file-upload-xls`, `locale-switch`,
  `pallet-policy-full-stack`, `pilot-unloading-scan`, `pod-documents`, `public-deploy-09-access-scan`, `wage-hours-08`,
  `web-ops-container-index`, `web-ops-layout`.
- Scripts: `run-public-deploy-04-dual-ingress.sh`, `run-public-deploy-09-access-emulator.sh`, `run-wage-hours-08-e2e.sh`,
  `verify-unload-report-02.sh`, `verify-unload-report-04.sh`.
- Docs: Task file (`BLOCKED`), Task index, completion report, `CLAUDE.md` §5 and `docs/runbooks/vibe-coding-with-claude-code.md`
  (runner pointers), `HANDOFF.md`.
- Not changed: `apps/web/src`, `apps/api/src`, prisma schema/migrations, worker.

### Tests actually run (Docker)

- Red first: `scripts/test-run-web-e2e.sh` failed before the runner existed ("3 check(s) failed"); now 16/16.
- Full baseline `baseline-20261217` (4050 s), fix reruns `fixes-20261218`, `fixes2-20261218`, `settings-restore-20261218`.
- **Final full run `final-20261218`** (`--direct-only`, then resumed with the same id; 4297 s): 40 PASS, 1 FAIL (`web-ops-clock`,
  85 renders), 0 RESIDUE, exit 1. All tables and `storage/` file count equal start->end (imports 86, containers 218, pallets 1025,
  load_jobs 112, attendance 12, users 58, files 593); audit/session tables grew (+112/+184/+185); 20 empty dirs it left were removed.
- Runbook commands run literally: prepare (`up -d --build api web worker-python`, `restart nginx`, `--profile e2e build e2e-web`,
  `healthcheck.sh`), seed via `read -rs` + env pass-through, `--check`, `--list`, `locale-switch`, `core-pages settings`, trace viewer.
- `pallet-policy-full-stack` with a non-default width (1.1): still 1.1 afterwards; set back to 1.2.
- Web lint 0, typecheck 0, test 338/338; `e2e/` eslint + tsc in the `e2e-web` image clean; `bash -n` on all changed scripts;
  `scripts/healthcheck.sh` passed; `git diff --check` clean.

### Local data (this session)

- Residue from this session's own baseline/diagnostic runs was removed (rows and files back to the baseline start; details in report §7).
- The pre-existing June attendance import was re-parsed by every past `locale-switch` run; its current wage files were put back
  to their pre-run state (row ids of its re-created attendance rows could not be restored).
- Owner approved (2026-12-18): local `palletWidthM` set back to 1.0 through the settings API (length 1.0, QR 25 unchanged).
- Owner approved (2026-12-18) and done: historical local E2E residue deleted in one transaction (dry-run first): 150 `LQ?U…`
  + 33 `TSPU…` containers with their 20 imports, pallets, events, load jobs, pay containers, files; 53 settlements for 2026-06;
  49 `LSW-…` workers; the 12-08 June attendance import; 385 storage files (literal paths). Details in report §7.
  New local baseline: imports 66, containers 35, pallets 31, load_jobs 1, attendance 11, users 58, storage files 208.
  Healthcheck + `core-pages` + `dashboard-drilldown` passed afterwards.
- Kept on purpose (outside the approval): 9 `TSPU…` containers linked to 9 July parser learning cases (restrict FK), 1 `LSW-…`
  worker assigned to an out-of-scope pay container, 11 other July June-attendance imports, the shared June original file,
  3 pay containers left `SETTLED` without a settlement, 3 unreferenced old month dirs under `storage/unloading_wage_settlements/`.
- Local E2E admin re-seeded; its password is only in this session's scratchpad.

## 之前的会话：WEB-E2E-01 修复过时的 E2E（DONE，已提交 `cc5b8ed`）

- 11 stale specs fixed; shared `apps/web/e2e/fixtures/db-fixture.ts` is the only `INSERT INTO import_files`. Two stale scripts fixed
  (`render-unload-report-02-visual.sh`, `verify-unload-report-02.sh`). Report `docs/reports/web-e2e-01-stale-spec-repair-verification.md`.
- Owner-approved local cleanup on 2026-12-17 left the baseline this session started from (imports 86, containers 218, users 58,
  storage files 593).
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

- PUBLIC-DEPLOY-11: `CODE_COMPLETE_EXTERNAL_VERIFICATION_PENDING`. Remaining implementation: none. External verification (required,
  owner, production host; Task section 外部验证 steps 1–8, record in report §8): before/after `colo`, transferred/Load on first open and
  refresh, `(disk cache)` for `/_next/static/`, `cloudflared` location/protocol and CPU; `PRODUCTION_UPDATE:PASS`; `nginx -T | grep -c
  "gzip on"` not 0; LAN PDA scan page, native app login + one scan, report/label download; off-site login, container detail, a download,
  anonymous browser stops at Access. Blockers: none.
- FILE-UPLOAD-04: `DONE`. Remaining implementation none; external verification none (suggested, not blocking: the office imports
  one new merged-layout list after the production update); blockers none. Open product question, not a Task: blank not-merged
  destinations can only be corrected per destination, not per line.
- WEB-OPS-13: remaining implementation none; external verification none; blockers none. The production host gets it with the next
  code update (settings page then shows the system values; old production rows stay but are ignored).
- WEB-E2E-02: `DONE`, nothing remaining.
- FILE-UPLOAD-02: nothing remaining, no external step. The production host gets it with the next code update.
- FILE-UPLOAD-03: only the office steps listed above.
- AMZ-POD-07 external verification (office), unchanged: real US Letter print + ISA scan, Microsoft Excel open/print,
  production Warehouse List import (AMZ-POD-04), production shipment backfill (AMZ-POD-03,
  `docs/runbooks/shipment-fields-backfill.md`), business sign-off.
- Other blockers: none.
- Known, not fixed: `migrate diff --exit-code` = 2 from 11 pre-existing drift statements (no corrective Task yet).

## 下一步

- Owner commits this worktree, then runs the PUBLIC-DEPLOY-11 external verification on the production host (prerequisite: record the
  "before" numbers before `scripts\update-production.cmd`). No OPEN development Task; new work starts with `/bestar-plan`.
- If refresh is still slow after the update: plan a follow-up on the 43 RSC prefetches per page (report §10), or on the line (colo/protocol).
- Unplanned: `/bestar-plan` a small follow-up so the dashboard "destination, cartons or volume missing" queue ignores rows covered by
  a merged quantity (see the FILE-UPLOAD-04 review section).
- Optional, not blocking (WEB-OPS-13 review minor points, no Task yet): the settings page subtitle still says
  values are "read from and saved to" the API although 13 of 17 are read-only (`apps/web/src/app/settings/page.tsx:52`, en/zh);
  the read-only `backupPolicy` value reads as a daily backup the system itself does not run (host step 12 is still open).
- Office/ops (unchanged): AMZ-POD-07 acceptance, step-12 backups, `PUBLIC-DEPLOY-04`/`02` field gates.

## 不要再踩的坑

- PUBLIC-DEPLOY-11 execution pitfalls:
  - Chromium never caches responses with a certificate error: trust the emulator's self-signed cert with
    `--ignore-certificate-errors-spki-list=<base64 sha256 SPKI>` (the runner computes it); never `ignoreHTTPSErrors` for cache tests.
  - A public-mode `up` must use `--no-deps`, or postgres/redis are recreated from `compose.public.yml` without host ports and the cleanup
    does not bring them back. Check `docker port bestar_postgres_local` after any public-mode script.
  - The cache rule is one http-level `map "$status:$uri"`; do not add a `/_next/static/` `location` (drops server `add_header`s).
  - `nginx.cloud.conf` must include `response-policy.conf` too, or the shared listener's variable is undefined and the cloud profile fails.
  - nginx `$body_bytes_sent` per window varies by ~±15 KB between runs (RSC prefetches); assert on request kinds, not exact bytes.
- PUBLIC-DEPLOY-11 planning pitfalls (details in the Task):
  - nginx `add_header` in a `location` drops every server-level `add_header` (HSTS, nosniff, …); never put a long cache header with
    `always` on `/_next/static/` (404s would be cached for a year).
  - `gzip_proxied` defaults to `off`: requests with a `Via` header are not compressed; test with `Via`.
  - Everything in `infra/nginx/shared/` is checked by the cloud contract: no LAN marker or `listen 80` there.
  - `nginx.public.conf` is a single-file bind mount: use `--force-recreate nginx` locally; confirm the production update picks it up.
- FILE-UPLOAD-04 specifics:
  - Merges only via `workbook_source.read_merged_ranges` + `merged_cells.plan_merged_cells`; never `read_only=False`, never the hidden
    values of covered cells. `raw_json` stays raw.
  - A consumer that sums quantities per line must honour `rawMetadata.mergedCells` (`quantity_shared_rows`): the pallet calculation
    did not, and silently added 0.01 CBM per covered row.
  - The CLI prints `parsed_result` with `sort_keys=True`, so `raw_json` keys are alphabetical: map covered cells by header name, not by position.
  - `apps/web` unit tests compile to CommonJS: a runtime import via `@/…` fails (`MODULE_NOT_FOUND`); use a relative path in flow modules.
  - POD composer inputs have no `name`; target `[data-pod-field="weightKg"] input`. Put Playwright cleanup in `test.afterEach`, not in a
    `finally` inside the test (the request context is closed after a timeout).
  - A manifest line with an empty note column must not end in a tab, or `git diff --check` fails (3 columns are accepted).
- WEB-OPS-13 specifics:
  - A setting is editable only if backend code reads it at runtime, with a test for that read. Do not "fix" the time zone by
    making it switchable: the user chose read-only (2026-12-18); the permanent-MDT rule exists only for `America/Edmonton`.
  - Read-only values come from code/deployment (`fixedSetting`/`effectiveValue` in `settings.service.ts`), never from old
    `operational_settings` rows; keep those rows (no migration, no delete). Specs and clients must not send read-only keys
    (the whole PATCH fails with `SETTING_NOT_EDITABLE`).
  - Clock: the same-second skip in `runTick` is the guarantee, `Math.ceil` alone is not. Mount/resume/resync renders stay
    forced through `emitTick`. Do not relax `web-ops-clock.spec.ts` (62 renders / 60 s) or add retries.
  - Read-only select options use the localized label as their value; Playwright asserts `toHaveValue("生产环境")`, not the raw value.
  - The time zone warning renders only after hydration (the browser bundle's value differs from SSR when
    `NEXT_PUBLIC_OPERATIONAL_TIME_ZONE` is only a runtime env).
  - `dashboard-clock-integrity` (via its script) leaves empty dirs under `storage/unloading_wage_settlements/2001-01/`; the runner
    reports `storage_dirs` as information only. Remove them by literal path.
- WEB-E2E-02 specifics:
  - Run Playwright through `scripts/run-web-e2e.sh` (see `docs/runbooks/web-e2e.md`). A new spec needs a `manifest.tsv` line,
    or the runner and `--check` exit 2.
  - `DELETE /api/imports/:id` keeps a tombstone `import_files` row plus a `correction_feedback` row, and leaves report/label
    `*_manifest.json` files and empty dirs. Specs must purge their own tombstones (`purgeDeletedImports`); scripts sweep manifests.
  - Never accept a 409 and reuse an existing import: derive a unique-SHA copy (`real-workbook-fixture.ts`; attendance `.xls`
    header bytes 52-55).
  - Month-level data (settlements, summaries) only in dedicated empty months: `2001-01` (unloading-wage, dashboard-09), `2001-02`
    (`locale-switch`). Edmonton was MST in 2001 (month starts 07:00Z).
  - Settings changed by a spec are restored to the values it found, never to hard-coded defaults; row counts cannot catch it.
  - Wait for the page to select the new record before clicking its action (`wage-hours-08` parsed another import otherwise).
  - `public-deploy-09` needs >= 10 pallets in one destination at the current pallet size; the sample it now uses has 15 at 1.0x1.2.
  - Label regeneration detaches `CREATED`/`LABEL_PRINTED` events (`pallet_id` NULL): clean them by `operator_id`.
  - A full run takes ~70 min; Docker Hub metadata timeouts add ~120 s per script build. In zsh `$C …` does not split: use `bash -c`
    with a `C()` function.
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
- The July `TSPU…` / `LQ?U…` test residue was deleted on 2026-12-18; 9 `TSPU…` containers remain because parser learning cases
  reference them. Bulk deletes: dry-run in a rolled-back transaction first; remove files only by literal absolute paths
  (a `dirname`/`rmdir` loop is blocked by Claude Code's safety check).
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
2. Check `git status`. Keep any uncommitted changes.
3. No OPEN development Task. `PUBLIC-DEPLOY-11` waits for the owner's production measurement; new features start with `/bestar-plan`.
4. For operations, the next items are:
   - the AMZ-POD-07 office acceptance;
   - the step-12 backup routine;
   - the `PUBLIC-DEPLOY-04` and `PUBLIC-DEPLOY-02` field gates;
   - the Warehouse List import and the shipment backfill.

## 权威参考

- `prompts/tasks/PUBLIC-DEPLOY-11Static Asset Caching and Compression on Production Ingress.md`,
  `docs/reports/public-deploy-11-ingress-performance-verification.md`,
  `docs/runbooks/cloudflare-named-tunnel-deployment.md` (§10, §13.2, §16.1)
- `prompts/tasks/FILE-UPLOAD-04Merged Cells Across FBA Rows.md`, `docs/reports/file-upload-04-merged-cells-verification.md`
- `prompts/tasks/WEB-OPS-13Operational Clock Render Rate and Effective Settings Only.md`,
  `docs/reports/web-ops-13-clock-and-settings-verification.md`
- `docs/reports/web-e2e-02-full-baseline.md`, `docs/runbooks/web-e2e.md`, `apps/web/e2e/manifest.tsv`,
  `prompts/tasks/WEB-E2E-02Full Playwright Baseline and Runner.md`
- `docs/reports/web-e2e-01-stale-spec-repair-verification.md`
- `docs/reports/web-ops-12-back-navigation-verification.md`, `docs/reports/web-ops-11-collapsible-sidebar-verification.md`
- `docs/reports/file-upload-03-multi-sheet-consolidated-verification.md`, `docs/runbooks/consolidated-container-marker.md`,
  `prompts/tasks/FILE-UPLOAD-03Multi Sheet Shipment Id Layout via Parser Profile.md`, `prompts/tasks/WEB-OPS-10Container Search by FBA Shipment Id.md`
- `docs/reports/file-upload-02-xls-import-verification.md`
- `docs/reports/amz-pod-07-exit-gate.md`, `prompts/tasks/AMZ-POD-07Full Stack Print Exit Gate.md`
- `docs/product/08-amazon-pod-delivery-order.md`, `docs/runbooks/warehouse-operator-manual.md`
- `prompts/tasks/OPEN-FUNCTIONS-20260707Task Index.md`, `docs/reports/project-completion-status.html`
- `docs/runbooks/fresh-windows-production-host.md`, `docs/runbooks/production-startup-troubleshooting.md`

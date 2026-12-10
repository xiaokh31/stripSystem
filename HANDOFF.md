# Bestar Agent Handoff

> 新会话必须先读 `AGENTS.md` 和本文件，再核对当前 Task、任务索引、完成度报告与 `git status`。本文件用于交接，不替代验收证据。

## 交接元数据

- Generated at: `2026-12-10T21:58:52Z`
- Source: `claude-code /bestar-task AMZ-POD-04`
- Active route: **Route A** (new Windows production host, unchanged). Operators are still following
  `docs/runbooks/fresh-windows-production-host.md`; after that come the `PUBLIC-DEPLOY-04` and `PUBLIC-DEPLOY-02` field gates.
- **Task `AMZ-POD-04`: `DONE`.** **Next development Task: `AMZ-POD-05`** (fresh session, `/bestar-task AMZ-POD-05`).
  `AMZ-POD-01`…`03` are DONE and committed (`0a7f2fe`). `POD-00`…`05` are ARCHIVED. OCI line unchanged
  (`PUBLIC-DEPLOY-10` `ON_HOLD`).
- Session: `not supervised`.
- Git HEAD: `0a7f2fe`. This session's changes are **uncommitted**.

## 现在在做什么

`AMZ-POD-04` Fulfillment Center Warehouse List is done. The Task file ends with a completion record.

- Report: `docs/reports/amz-pod-04-warehouse-list-verification.md`.

### What was implemented

- Migration `20261211090000_fulfillment_center_warehouse_list`:
  - Tables `fulfillment_centers`, `fulfillment_center_imports` and `fulfillment_center_audit_events`, plus 3 enums.
  - Incremental grants: ADMIN/OFFICE get `pod.warehouse.read` and `pod.warehouse.manage`; WAREHOUSE_MANAGER gets read.
  - No Warehouse List rows are seeded. The seed's `default-rbac.ts` carries the same grants.
- API module `apps/api/src/fulfillment-centers/`:
  - CRUD, list filter (`q`, `status=all|active|inactive`), activate/deactivate, delete and audit events.
  - Import: upload → preview (NEW / SAME / CONFLICT / INVALID with stable codes) → confirm in one transaction.
  - The rules live in `fulfillment-center-rules.ts`.
- Worker CLI `unloading-worker fc-warehouse-list-read --file` (`worker_python/pod/warehouse_list.py`) reads raw
  `Warehouse#` and `Address` only. It rejects macro packages and missing sheets or headers.
- Web: `POD` nav item → `/pod` → `/pod/warehouses`, with list, search, filter, editor, inline delete and deactivate
  confirmation, and the import panel. All copy is in `en.ts` and `zh.ts`; `POD` is a same-text key.
  - 中文译法不确定：Warehouse List 用"亚马逊仓库列表"，Fulfillment Center 用"亚马逊仓库"。可按业务习惯改。

### Changed files (uncommitted)

- API:
  - `prisma/schema.prisma` and the new migration directory
  - `src/fulfillment-centers/*` (new)
  - `src/app.module.ts`
  - `src/auth/{permissions,default-rbac,default-rbac.spec,route-permissions}.ts`
  - `test/fulfillment-centers.e2e-spec.ts` and `test/warehouse-list-workbook.ts` (new)
- Worker:
  - `src/worker_python/cli.py`
  - `src/worker_python/pod/warehouse_list.py` (new)
  - `tests/unit/test_fc_warehouse_list.py` (new)
- Web:
  - `src/app/pod/**` and `src/components/pod/*` (new)
  - `src/components/layout/office-shell.tsx`
  - `src/lib/{api-client,permissions}.ts`
  - `src/lib/i18n/{catalog,admin-labels}.ts` and `locales/{en,zh}.ts`
  - `tests/i18n.test.ts` (exempts the redirect-only `src/app/pod/page.tsx`) and `tests/warehouse-list-flow.test.ts` (new)
  - `tsconfig.test.json`
  - `e2e/pod-warehouse-list.spec.ts` and `e2e/fixtures/warehouse-list-workbook.ts` (new)
- Scripts: `scripts/verify-amz-pod-04-migration.sh` (new)
- Docs: the report above (whitelisted in `.gitignore`), the Task file (DONE),
  `prompts/tasks/OPEN-FUNCTIONS-20260707Task Index.md`, `docs/reports/project-completion-status.html` and `HANDOFF.md`

### Tests actually run (Docker)

- Worker: `uv run pytest` → 384 passed.
- API:
  - `typecheck` → clean.
  - `lint` (`--fix`, copied back) → exit 0.
  - `test --runInBand` → 57 suites, 465 passed.
  - `test:e2e --runInBand` → 23 suites, 139 passed, including the real-PostgreSQL `fulfillment-centers.e2e-spec.ts`.
- Web: `lint` and `typecheck` → clean; `test` → 305 passed.
- Playwright (chromium):
  - `pod-warehouse-list.spec.ts` → 3 passed.
  - `locale-switch.spec.ts` → 1 passed.
  - Cleanup check afterwards: 0 leftover Fulfillment Center rows and 0 stored import files.
- `scripts/verify-amz-pod-04-migration.sh` → PASS. It covers the empty DB and a pre-migration copy of local data, and
  every existing table is unchanged.
- `scripts/healthcheck.sh` → passed.
- `git diff --check` → clean.

## 卡在哪里

- Remaining implementation: `AMZ-POD-05`…`07` (all `OPEN`, in order).
- External verification:
  1. On the new production host, after the code update, the office imports the template once
     (`POD → Warehouse List → Import`). They then add the 1 `FC_POSTAL_CODE_INVALID` row by hand. See the report's
     operator step.
  2. Still pending from AMZ-POD-03: the production shipment-field backfill (`docs/runbooks/shipment-fields-backfill.md`).
  3. The AMZ-POD-07 office print items and the Route A operator runbooks are unchanged.
- Blockers: none.
- Known, not fixed: `migrate diff --exit-code` = 2 because of the same 11 pre-existing drift statements. None of them
  touches the Warehouse List objects. A separate corrective Task is still recommended.

## 下一步

- Development: run `/bestar-task AMZ-POD-05` in a fresh session.
  - Prerequisite: images rebuilt with this diff. The owner may commit first.

## 不要再踩的坑

- AMZ-POD-05 POD tables must reference `fulfillment_centers` with `ON DELETE RESTRICT`. The `FC_IN_USE` delete guard
  depends on the FK violation (P2003). POD revisions must snapshot code and address, and must not read them live.
- Only active Fulfillment Centers may be offered for new PODs (`status=active`). Inactive ones stay readable by id.
- The `ADMIN`/`OFFICE` roles exist only after `prisma db seed`. On an empty DB the migration grants only
  `WAREHOUSE_MANAGER`. This is expected.
- Playwright: when an input or select sits inside a `<label>`, the hint text and the selected option become part of
  the accessible name. Use `{ exact: true }` with hints kept outside the label, or locate by `name`.
- Local Playwright admin: if `E2E_ADMIN_*` is not in Claude's shell, create a local-only admin through
  `prisma db seed` (`SEED_ADMIN_EMAIL`/`SEED_ADMIN_PASSWORD`, owner-approved). Never write the password into a file
  in the repo.
- Never quote real FC codes or addresses, FBA IDs, Ref# or container numbers in tracked files. Record counts only.
- On the production host, the first `up` must include `--env-file .env` (otherwise `P1000`). Never run `down -v`.
  Do not "fix" UTC-6 back to MST.

## 新会话启动清单

1. Read `AGENTS.md` and `.codex/skills/bestar-handoff/SKILL.md` (Claude Code: `/bestar-start`).
2. Check `git status`. Preserve the uncommitted AMZ-POD-04 changes unless the owner has committed them.
3. For development, start `AMZ-POD-05`. For operations, ask how far the operator got with the new host, then run the
   Warehouse List import and the shipment backfill after the code update.

## 权威参考

- `docs/product/08-amazon-pod-delivery-order.md`, `prompts/tasks/AMZ-POD-0*.md`
- `docs/reports/amz-pod-04-warehouse-list-verification.md`, `docs/reports/amz-pod-03-shipment-fields-verification.md`
- `docs/runbooks/shipment-fields-backfill.md`, `docs/reports/amz-pod-02-renderer-verification.md`
- `prompts/tasks/OPEN-FUNCTIONS-20260707Task Index.md`, `docs/reports/project-completion-status.html`
- `docs/runbooks/fresh-windows-production-host.md`, `docs/runbooks/production-startup-troubleshooting.md`

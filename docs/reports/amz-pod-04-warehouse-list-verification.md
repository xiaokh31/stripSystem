# AMZ-POD-04 Fulfillment Center Warehouse List — verification

- Date: 2026-12-10
- Task: `prompts/tasks/AMZ-POD-04Fulfillment Center Warehouse List.md`
- Scope: Prisma model + migration, NestJS module, worker reader, Web page under `POD`,
  RBAC, audit, one-time upload → preview → confirm import.
- Data policy: all test codes and addresses are synthetic (`TST*`, per-run `Q…`/`W…` prefixes).
  The real office template is used only for a preview whose **counts** are recorded below.

## Implementation summary

| Area | Files |
| --- | --- |
| Migration | `apps/api/prisma/migrations/20261211090000_fulfillment_center_warehouse_list/migration.sql` |
| Schema | `FulfillmentCenter`, `FulfillmentCenterImport`, `FulfillmentCenterAuditEvent` (+3 enums) in `schema.prisma` |
| RBAC | `pod.warehouse.read`, `pod.warehouse.manage` in `permissions.ts` / `default-rbac.ts` (seed) and the migration (existing DBs) |
| API | `apps/api/src/fulfillment-centers/*` (rules, classifier, worker bridge, service, controller, DTOs) |
| Worker | `worker_python/pod/warehouse_list.py`, CLI `unloading-worker fc-warehouse-list-read --file` |
| Web | `/pod` (redirect) and `/pod/warehouses`; `components/pod/warehouse-list-panel.tsx`, `warehouse-list-flow.ts`; `POD` nav item |

### Routes (`/api/fulfillment-centers`)

| Method | Path | Permission |
| --- | --- | --- |
| GET | `/` (`q`, `status=all\|active\|inactive`) | `pod.warehouse.read` |
| GET | `/:id`, `/:id/audit-events` | `pod.warehouse.read` |
| POST | `/` | `pod.warehouse.manage` |
| PATCH | `/:id` | `pod.warehouse.manage` |
| POST | `/:id/deactivate`, `/:id/activate` | `pod.warehouse.manage` |
| DELETE | `/:id` | `pod.warehouse.manage` |
| POST | `/imports` (multipart `file`) → preview | `pod.warehouse.manage` |
| GET | `/imports/:importId` | `pod.warehouse.manage` |
| POST | `/imports/:importId/confirm` | `pod.warehouse.manage` |

### Stable codes

`FC_CODE_INVALID`, `FC_CODE_DUPLICATE`, `FC_ADDRESS_INVALID`, `FC_POSTAL_CODE_INVALID`, `FC_NOT_FOUND`, `FC_IN_USE`,
`FC_IMPORT_FILE_REQUIRED`, `FC_IMPORT_FILE_INVALID`, `FC_IMPORT_MACRO_REJECTED`, `FC_IMPORT_SHEET_INVALID`,
`FC_IMPORT_TOO_MANY_ROWS`, `FC_IMPORT_NOT_FOUND`, `FC_IMPORT_STALE_PREVIEW`, `FC_IMPORT_WORKER_FAILED`.
Import row result codes: `FC_IMPORT_NEW`, `FC_IMPORT_SAME`, `FC_IMPORT_CONFLICT`, `FC_IMPORT_DUPLICATE_IN_FILE`
and the field codes above.

## Business rules → evidence

| Rule | Behavior | Tests |
| --- | --- | --- |
| 1 Fields | code trimmed + upper-cased, `^[A-Z0-9]{2,10}$`, unique over active and inactive rows (DB unique index) → `FC_CODE_DUPLICATE`; address whitespace (incl. NBSP) collapsed, 1–200 chars; postal code strict Canadian format normalized to `A1A 1A1` | `fulfillment-center-rules.spec.ts`, service spec, E2E "creates, validates…" (duplicate against an inactive row) |
| 2 Print address | `CODE, address`; postal code appended only when the address does not already end with a postal code | rules spec, E2E `printAddress` |
| 3 Delete / deactivate | delete of a referenced row is rejected by the database (AMZ-POD-05 FKs use `ON DELETE RESTRICT`) and returned as `FC_IN_USE`; inactive rows are excluded by `status=active` but stay readable by id | service spec (P2003), E2E with a scratch `ON DELETE RESTRICT` table on real PostgreSQL |
| 4 Snapshots | no POD table yet; AMZ-POD-05 stores code/address snapshots on the revision | — (AMZ-POD-05) |
| 5 RBAC | ADMIN/OFFICE read + manage, WAREHOUSE_MANAGER read; WAREHOUSE/HR_MANAGER 403; unauthenticated 401 | `default-rbac.spec.ts`, E2E RBAC case (roles loaded from the real migrated DB) |
| 6 Audit | `CREATED`/`UPDATED`/`DEACTIVATED`/`ACTIVATED`/`DELETED` with actor, time, before/after; no-op edits and repeated (de)activation write nothing | service spec, E2E audit-events endpoint and DB rows |
| 7 No seed data | migration and seed insert 0 Fulfillment Centers | `scripts/verify-amz-pod-04-migration.sh` |
| 8 Import | `.xlsx` only, ZIP magic bytes, macro packages rejected (API byte check + worker package check); original bytes stored under `storage/fulfillment-center-imports/<sha256>.xlsx`; `Warehouse List` sheet with `Warehouse#` + `Address` headers else `FC_IMPORT_SHEET_INVALID`; formula columns ignored; postal code read only from the end of the address, never guessed; preview NEW / SAME / CONFLICT / INVALID with stable codes; confirm inserts every NEW row in one transaction with a row lock on the batch; re-confirm replays; re-upload of the same SHA-256 previews all rows as SAME and creates nothing; batch (SHA, actor, time, counts) and every created row are audited; confirm results carry codes and counts only | worker `test_fc_warehouse_list.py`, classifier spec, E2E import and rejection cases |

## Real template preview (counts only)

`samples/templates/POD 模版.xlsx`, sheet `Warehouse List`, previewed on the local stack (not confirmed, batch deleted
by the test cleanup):

- rows 28; new 27; same 0; conflict 0; invalid 1 (`FC_POSTAL_CODE_INVALID` 1).
- Difference from the planning note (26 with a postal code, 2 without): one of the two rows separates its postal code
  with non-breaking spaces. The rules treat NBSP as whitespace (no guessing involved), so it parses. The remaining
  invalid row ends with a token that is not a Canadian postal code; the office adds it by hand after the import.

## Tests actually run (Docker)

- Worker: `uv run pytest tests/unit/test_fc_warehouse_list.py` 5 passed; full `uv run pytest` 384 passed.
- API: `pnpm --filter api typecheck` clean; `pnpm --filter api lint` (with `--fix`, results copied back) exit 0;
  `test --runInBand` 57 suites / 465 passed; `test:e2e --runInBand` 23 suites / 139 passed, including
  `test/fulfillment-centers.e2e-spec.ts` (6 cases, real PostgreSQL; cleanup verified: 0 leftover rows/users/tables).
- Web: `pnpm --filter web lint` clean; `typecheck` clean; `test` 305 passed (catalog parity, zh no-fallback, AST
  unmanaged-string gate, new `warehouse-list-flow.test.ts`).
- Migration: `scripts/verify-amz-pod-04-migration.sh` PASS (output `test-results/amz-pod-04/migration-verification.txt`):
  - empty DB: all migrations apply; 3 tables; 0 rows; `migrate diff --exit-code` = 2 with the same 11 pre-existing drift
    statements recorded by AMZ-POD-03, 0 statements touching Warehouse List objects;
  - copy of the local DB rolled back to the pre-AMZ-POD-04 shape: migration applied; every existing table snapshot
    identical; grants exactly ADMIN/OFFICE read+manage and WAREHOUSE_MANAGER read.
  - On an empty DB only `WAREHOUSE_MANAGER` exists before seeding; `prisma db seed` (fresh-host runbook) grants
    ADMIN/OFFICE from `default-rbac.ts`.
- `scripts/healthcheck.sh` passed after rebuilding api, worker-python and web.
- Playwright `e2e/pod-warehouse-list.spec.ts` 3 passed and `e2e/locale-switch.spec.ts` 1 passed (see below).

## Playwright

Run on the local Docker stack with a local-only E2E admin created through `prisma db seed`
(`SEED_ADMIN_EMAIL`/`SEED_ADMIN_PASSWORD`; owner-approved, local only, credentials not stored in the repo):

- `e2e/pod-warehouse-list.spec.ts` — 3 passed:
  - 1366 px OFFICE: `/pod` → `/pod/warehouses`, create (with `FC_POSTAL_CODE_INVALID`, then fixed),
    `FC_CODE_DUPLICATE`, deactivate with confirmation, status filter, reactivate, import
    preview (1 new / 1 conflict / 1 invalid) → confirm → imported row, delete with confirmation.
  - 390 px: zh-CN then en; only one language visible; no horizontal page overflow; create in zh-CN.
  - WAREHOUSE_MANAGER: list visible, no add/import/row actions.
  - Cleanup by prefix: 0 Fulfillment Centers, imports, audit events and stored files left.
- `e2e/locale-switch.spec.ts` regression — 1 passed.

## Operator step (new production host, after the code update)

1. Sign in as ADMIN or OFFICE → `POD` → `Warehouse List` → `Import Warehouse List`.
2. Upload the office POD workbook, check the preview counts, confirm.
3. Add the row reported as `FC_POSTAL_CODE_INVALID` by hand with its correct postal code.

## Limitations

- Rule 4 (POD snapshot) is implemented in AMZ-POD-05; the delete guard relies on its foreign keys being
  `ON DELETE RESTRICT`.
- Import never updates CONFLICT rows; the office edits them by hand.
- No export, no address validation (non-goals).

# AMZ-POD-03 Shipment Line Persistence and Backfill — Verification

Date: 2026-12-10. Terminal state: `DONE`. External: production backfill
(operator, `docs/runbooks/shipment-fields-backfill.md`).

This report contains counts, codes and hashes only. No FBA ID, Ref#, weight,
container number or file name from real data appears here.

## Scope delivered

- Migration `20261210120000_container_line_shipment_fields`: nullable
  `fba_shipment_id` (indexed), `reference_no`, `weight_kg` Decimal(12,3),
  `shipment_warnings` jsonb on `container_lines`.
- One shared mapping (`apps/api/src/imports/shipment-line-fields.ts`) for the
  built-in import, parser-profile auto-commit and reviewed/corrected profile
  results. Re-parse deletes and recreates lines, so it uses the same path.
- `parse-result` line responses include the four fields (raw values and
  stable codes only). Web is unchanged.
- Idempotent backfill CLI `dist/src/imports/backfill-shipment-fields.js`
  (dry-run by default, `--apply` to write).

## Acceptance

| # | Criterion | Evidence | Result |
| --- | --- | --- | --- |
| 1 | Migration on empty and populated DB; no drift | `scripts/verify-amz-pod-03-backfill.sh`: empty DB `migrate deploy` OK, 4 columns + index present; copy of the local DB (1376 lines, 206 containers, 533 destinations, 1004 pallets, 3788 pallet events, 63 imports) rolled back to the pre-migration shape and migrated, every non-shipment column hash unchanged | Migration: PASS. `migrate diff --exit-code` = 2, see "Pre-existing drift" |
| 2 | New imports equal parsed JSON | `test/imports.e2e-spec.ts` (EGSU0078026 sample, 17 lines, 16 FBA, 2 `REFERENCE_MISSING`) and `test/shipment-fields-backfill.e2e-spec.ts` (4 real samples incl. Bestar with null fields) compare every line with worker output | PASS |
| 3 | Backfill twice: second run writes 0; other columns identical | Real-PostgreSQL E2E (scoped to its own rows) and the verifier on the local-data copy: snapshot of all non-shipment columns incl. `updated_at` identical before, after apply 1 and after apply 2; apply 2 `linesWritten = 0` | PASS |
| 4 | Missing original reports `BACKFILL_SOURCE_MISSING` | E2E deletes one stored original: counted once, no exception, its lines stay NULL | PASS |
| 5 | API unit and E2E pass | unit 54 suites / 449 tests; E2E 22 suites / 133 tests | PASS |

Additional E2E checks: an altered line is reported as
`BACKFILL_LINE_MISMATCH` and left NULL; a soft-deleted import is not scanned;
the report never contains an FBA-shaped value. Unit specs cover PROFILE
re-execution with the container's own profile version, manual containers,
missing profile version, SHA mismatch, path outside storage, worker failure
and duplicate parsed rows.

## Local-data backfill (verifier)

See `test-results/amz-pod-03/backfill-verification.txt` (git-ignored) for the
run log. Counts:

| Run | Containers scanned / processed / skipped | Lines scanned | Written | Pending | Unchanged | Skipped |
| --- | --- | --- | --- | --- | --- | --- |
| dry-run | 206 / 32 / 174 | 1376 | 0 | 1376 | 0 | 0 |
| apply 1 | 206 / 32 / 174 | 1376 | 1376 | 0 | 0 | 0 |
| apply 2 | 206 / 32 / 174 | 1376 | 0 | 0 | 1376 | 0 |

- Container skip codes: `BACKFILL_SOURCE_MANUAL` 174 (manual containers
  without lines); every other code 0. Line skip `BACKFILL_LINE_MISMATCH` 0.
- After apply: 1376 lines carry `shipment_warnings`, 1248 carry an FBA ID.
- Snapshot hashes of every non-shipment column of `container_lines`,
  `containers`, `container_destinations`, `pallets`, `pallet_events` and
  `import_files` were identical before the migration, after apply 1 and
  after apply 2. Verifier result: PASS.

## Pre-existing drift (not from this Task)

`prisma migrate diff --exit-code` returns 2 on the live local DB and on a
fresh database built only from the committed migrations. The 11 statements
are identical in both and none touches `container_lines`:

- `updated_at DROP DEFAULT` on `async_jobs`, `parser_learning_cases`,
  `parser_profile_evidence`, `parser_profile_families`,
  `parser_profile_reviews`, `parser_profile_versions`.
- 5 index renames caused by PostgreSQL's 63-character identifier truncation
  (`attendance_import_audit_events_…`, `attendance_row_audit_events_…` ×2,
  `generated_file_replacements_…`, `parser_profile_versions_…`).

Fixing them changes column defaults on other tables, so it is left for a
separate corrective Task.

## Tests run (Docker)

- Red: the new `imports.e2e-spec.ts` case failed before implementation
  (`fbaShipmentId` null).
- `pnpm --filter api typecheck`: clean.
- `pnpm --filter api lint` (project gate, `--fix`): exit 0. Plain `eslint`
  reports only pre-existing prettier findings in untouched code.
- `pnpm --filter api test --runInBand`: 449 passed.
- `pnpm --filter api test:e2e --runInBand`: 133 passed.
- `uv run pytest` (worker): 379 passed.
- `scripts/verify-amz-pod-03-backfill.sh`: see above.

## Limitations

- Web does not display the new fields (not in scope).
- A reviewer who fills a missing Ref# during profile review gets the value in
  `reference_no`, but the staged `REFERENCE_MISSING` warning is kept as is.
- Lines whose destination or cartons differ from the source row are not
  backfilled; the POD operator enters those values by hand.

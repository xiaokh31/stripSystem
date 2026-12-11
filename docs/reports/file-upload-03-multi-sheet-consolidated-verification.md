# FILE-UPLOAD-03 Multi-Sheet Shipment Id Layout and Consolidated Marker — Verification

- Task: `prompts/tasks/FILE-UPLOAD-03Multi Sheet Shipment Id Layout via Parser Profile.md`
- Date: 2026-12-11 (America/Edmonton)
- Result: `CODE_COMPLETE_EXTERNAL_VERIFICATION_PENDING`. Every automatable criterion
  passes in Docker. The office still has to run the real learning case and
  approval with its own account, and confirm the bottom-total difference
  described under acceptance 1.
- Only counts are recorded here. No FBA IDs, Ref#, weights or destination codes
  from the samples appear in this report or in the tests.

## What changed

| Layer | Behaviour |
| --- | --- |
| Worker | New shared rule `worker_python/parser/container_identity.py`: finds `[A-Z]{4}\d{7}` plus an optional letter in the sheet text and in the original file name. The system number is the 11 characters without `B`. A `B` in either place sets `consolidated` with `consolidatedSource` = `content` (sheet wins) or `filename`. If the 11 characters differ, the sheet wins and `CONTAINER_NO_FILENAME_MISMATCH` is reported (the file-name marker is then ignored). Any other trailing letter is kept, not consolidated, `CONTAINER_NO_SUFFIX_UNKNOWN`. The built-in CN and Bestar parsers and both profile contracts call it. |
| Worker | `parse-file` and `profile-execute` take `--original-filename`; the API passes `ImportFile.originalFilename` (the FILE-UPLOAD-01 value), never the SHA-named storage file. |
| Worker | `.xls` blank-formatted cells (`XL_CELL_BLANK`) are no longer materialized. Before, the real two-sheet sample read as 256 columns and hit the inspection and mapping column limits. |
| Worker | New mapping contract `parser-profile-mapping-v2`: `sheets: {mode: all_visible \| names}`; every sheet must have the first sheet's mapped headers at the same columns (`MAPPING_SHEET_HEADER_MISMATCH`); the container cell is read on each sheet and must agree (`MAPPING_CONTAINER_CONFLICT`; only cell sources allowed, `MAPPING_CONTAINER_CELL_REQUIRED`); row numbers of later sheets are offset so `lineNo` stays unique; `rawMetadata` records `sourceSheets`, `sheetRowOffsets` and `summaryRows`. v1 profiles are unchanged (immutable versions). |
| Worker | New v2 row rule `skip_unlabeled_total`: a row whose identity columns are blank and that has only total columns is skipped when every total equals the running detail sum of the sheet. If it does not match but is the last non-empty row of the sheet, it is still skipped and `SUMMARY_ROW_TOTAL_MISMATCH` names the sheet and the columns. A numbers-only row anywhere else stays a detail row (so it gets `MISSING_DESTINATION`). Nothing is dropped silently. |
| Worker | Shipment fields: `PO后补`-style placeholders (`后补`) are treated as missing → `REFERENCE_MISSING`; a cell with several references (`,`, `，`, `、`, `;`) is kept as written with `REFERENCE_MULTIPLE_IN_CELL`. The PLT column is not mapped. |
| API | Migration `20261213090000_container_consolidated_flag`: `containers.is_consolidated boolean not null default false`, `consolidated_source text null`, index. Import parse, profile review accept and corrected accept write it from the parse result (`consolidatedFieldsFromParse`); it is never derived from the number. Container list (`consolidated=true\|false`, 400 otherwise) and detail return it. The profile review response shows `consolidated`/`consolidatedSource` in `canonicalResult`. |
| API | `node dist/src/corrections/backfill-consolidated-marker.js [--apply]`: dry-run by default, lists numbers ending in `B` and counts; `--apply` only sets the marker (`legacy_container_no`) and never renames. Runbook `docs/runbooks/consolidated-container-marker.md`. |
| Web | Container list: Consolidated / 拼柜 badge next to the number and a filter (All / Consolidated only / Not consolidated). Container detail: badge with a tooltip that says where the marker came from. New issue codes have en/zh messages. The mapping wizard has "Read every visible sheet" (writes v2, shown only when the workbook has more than one visible sheet; the end row is not used in that mode), "Skip a numbers-only total row" (v2 only), and three optional fields: FBA Shipment ID, Reference (Ref#), Weight (kg). |

No calculation changed: pallets, reports, labels, wage classification and wage
calculation do not read the flag.

## Acceptance criteria

| # | Criterion | Evidence |
| --- | --- | --- |
| 1 | Real sample: learning case → mapping → preview → approve; line count, totals and destinations | API E2E (real PostgreSQL, real worker) `imports the real two-sheet .xls through an approved v2 profile…`: upload → built-in parse `ERROR` → learning case → inspect (2 sheets, no column-limit issue) → v2 draft → preview `totalRows` 183 with `mappingSchemaVersion` v2 → the approved ACTIVE version matches on reparse → review shows 183 lines → accept creates the container. The approval step itself (ADR 0004: completion replay, approver role) is unchanged code and is represented by the ACTIVE version the test creates. Worker `test_multi_sheet_profile.py` derives the expected counts from the workbook: 183 detail lines = EAST + WEST non-empty detail rows; GW and VOL sums equal the two bottom totals; destination distribution equals the source. **Finding for the office:** on both sheets the bottom PCS total differs from the sum of the PCS cells above it, while GW and VOL agree. So "PCS total equals the bottom total" cannot hold for this file; the import reports `SUMMARY_ROW_TOTAL_MISMATCH` (headers `["PCS"]`) once per sheet and keeps every detail row. One numbers-only row inside EAST is kept as a detail row with `MISSING_DESTINATION`. |
| 2 | Report, pallets, labels and POD candidates use this container | Same E2E: report and label generation return the two `GENERATED` files; a synthetic FC with the code of one FBA line first gets `POD_CONTAINER_NOT_UNLOADED`, then after a completed pay container the candidates list returns this container and all of its lines for that FC. |
| 3 | Negative cases with synthetic fixtures | Worker: header mismatch → `MAPPING_SHEET_HEADER_MISMATCH`, container conflict → `MAPPING_CONTAINER_CONFLICT`, total mismatch → `SUMMARY_ROW_TOTAL_MISMATCH`, matched totals skipped, mid-sheet numbers-only row kept. All built in memory and named synthetic. |
| 3a | Container number and consolidated marker | Real: the two-sheet `.xls` → 11-character number, consolidated, source `filename` (worker + API E2E); the ZCSU sample (number only in its file name) → number without `B`, consolidated (worker, API E2E, Playwright); samples without `B` unchanged and not consolidated (worker + API E2E). Synthetic: `B` in the sheet, different numbers in sheet and file name, other letter (worker `test_container_identity.py`, `test_multi_sheet_profile.py`). The worker receives the original name: API E2E spies on the worker call; worker test shows the storage name alone gives no number for ZCSU. Backfill: API E2E dry-run changes nothing, apply writes 1, second apply writes 0. Web: unit tests and Playwright `consolidated-container.spec.ts` in en and zh-CN (badge, filter, detail tooltip). |
| 4 | Old profile contract and built-in parsers pass | Worker full suite, API unit and E2E full suites pass (numbers below). v1 mapping output is unchanged except the two new result keys. |
| 5 | Wizard multi-sheet option, en/zh, locale check | `parser-learning-flow.test.ts` (v2 serialization, restore, v1 never gets the total rule) and single-language copy checks in both locales; catalog parity is part of `pnpm --filter web test`. |

## Rule 9: tests that mention the ZCSU number

None of the existing tests re-parse the ZCSU unloading plan to obtain its
container number, so none needed a change:

- Built from database records or API payloads (unchanged): `apps/api/test/unloading-wage.e2e-spec.ts`,
  `apps/api/src/unloading-wage/unloading-wage.service.spec.ts`,
  `apps/web/tests/{container-unloading-wage-flow,unloading-summary-flow,api-client-wage}.test.ts`.
- Read the number from the wage workbook, not from the unloading list (unchanged):
  `apps/worker-python/tests/unit/test_unloading_wage_settlement.py`,
  `apps/worker-python/tests/integration/test_unload_wage_p0_cli.py`.
- Use the file only as a parser fixture and do not assert the number (unchanged, passing):
  `test_excel_report_writer.py`, `test_shipment_line_fields.py`.
- New tests that assert the new rule: `test_multi_sheet_profile.py`,
  `apps/api/test/consolidated-container.e2e-spec.ts`, `apps/web/e2e/consolidated-container.spec.ts`.

## Tests actually run (Docker; rebuilt `api`, `web`, `worker-python`, `e2e-web`)

- Worker `uv run pytest`: 428 passed. `ruff check src tests` clean; `mypy` on all
  changed worker modules clean (the 14 known errors in `parser/detector.py` are
  from FILE-UPLOAD-02 and that file is not changed here).
- API: lint 0, typecheck 0, unit 62 suites / 531 tests. `test:e2e --runInBand`:
  three full runs; the first had 1 failure in the new consolidated suite that
  did not reproduce (detail not captured), the next two were 27 suites /
  177 tests green. The new suite was then extended with the learning-case
  steps and passes 3/3 alone on the rebuilt image.
- Web: lint 0, typecheck 0, `test` 322/322.
- Playwright chromium: `consolidated-container.spec.ts` 2/2 (en, zh-CN);
  regressions `parser-learning-wizard.spec.ts` 1/1 and `locale-switch.spec.ts` 1/1.
- `prisma migrate status`: up to date (43 migrations).
- Backfill CLI dry-run on the local database: 3 legacy containers with `B`,
  0 written.

## External verification (office)

1. On production after the update: apply the migration (automatic), then follow
   `docs/runbooks/consolidated-container-marker.md` (dry run first; apply only
   after the office confirms the list).
2. Upload the real two-sheet `.xls`, open a learning case, use "Read every
   visible sheet" and "Skip a numbers-only total row", map Shipment Id → FBA
   Shipment ID, Reference Id → Reference, GW → Weight, preview, run the
   completion replay and have an approver approve it (ADR 0004).
3. Confirm with the customer why the bottom PCS totals differ from the rows on
   both sheets.
4. Check the Consolidated / 拼柜 badge and filter on `/containers`.

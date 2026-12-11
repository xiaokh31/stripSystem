# FILE-UPLOAD-02 Legacy XLS Unloading List Import — Verification

- Task: `prompts/tasks/FILE-UPLOAD-02Legacy XLS Unloading List Import.md`
- Date: 2026-12-11 (America/Edmonton)
- Result: `DONE` — all seven acceptance criteria are met by automated tests in Docker.
- Scope: file-format support only. The layout of the real sample `ECMU6316061B.xls`
  is not parsed yet (that is `FILE-UPLOAD-03`).

## What changed

| Layer | Behaviour |
| --- | --- |
| API | `POST /api/imports` decides the format from the bytes: zip → `.xlsx`, OLE2 compound file → `.xls`. The extension must agree. The OLE2 directory and the BIFF8 globals are checked: `FILEPASS` or `EncryptionInfo`/`EncryptedPackage` → `IMPORT_FILE_ENCRYPTED`; a VBA storage or an Excel 4.0 macro / VB module sheet → `IMPORT_FILE_MACRO_NOT_ALLOWED`; anything else that does not match → `IMPORT_FILE_CONTENT_MISMATCH`; zero bytes → `EMPTY_IMPORT_FILE`; other extensions → `INVALID_IMPORT_FILE_TYPE`. Nothing is renamed. The original bytes and SHA-256 are kept as before, so duplicate detection works for `.xls`. |
| API | The filename canonicalization from FILE-UPLOAD-01 now targets the uploaded extension (`.xls` or `.xlsx`). List, detail and learning-case responses project the stored extension. |
| API | New `GET /api/imports/:id/original` (permission `imports.read`): streams the preserved bytes after a SHA re-check, with `application/vnd.ms-excel` for `.xls` and the OOXML type for `.xlsx`. Responses carry no storage path. |
| Worker | New `worker_python/parser/workbook_source.py`. It repeats the content checks, then reads `.xls` with `xlrd` and builds a normalized openpyxl workbook in memory: sheet names, order, visibility, coordinates and merged ranges are kept; text is unchanged; integral numbers become `int` as openpyxl does for `.xlsx`; date-formatted numbers use the workbook datemode; booleans are kept; error cells become `None` with warning `XLS_CELL_ERROR` (sheet and cell). The cell data is cached once per file; each caller gets a fresh workbook. Time (60 s) and cell (2,000,000) bounds raise `XLS_CONVERSION_TIMEOUT` / `XLS_CONVERSION_LIMIT_EXCEEDED`. |
| Worker | The detector, both built-in parsers, profile inspection and profile mapping open workbooks only through this module, so there is one parser code path. `rawMetadata.sourceFormat` records `XLSX` or `XLS`. A file rejected by the content checks reports its stable code instead of `DETECTOR_ERROR`. |
| Worker | Profile inspection of a `.xls` reports `sourceFormat: "XLS"` and keeps `workbookType: "OOXML_XLSX"` (the type of the normalized workbook), so the structural fingerprint is identical for both formats and an approved profile applies to both. Formula and cached views are the same normalized workbook. |
| Web | The upload control accepts `.xlsx,.xls`; every unloading-upload message that said ".xlsx" now says ".xlsx or .xls" in `en.ts` and `zh.ts`; the new stable codes have localized messages; import detail has "Download original file" (下载原始文件) through a web proxy route. |

LibreOffice is used only to build test fixtures (see
`apps/worker-python/tests/fixtures/xls_equivalence/README.md`), never at runtime.

## Acceptance criteria

| # | Criterion | Evidence |
| --- | --- | --- |
| 1 | ≥ 3 real `.xlsx` samples converted to `.xls` parse to identical JSON | `test_xls_source.py::test_xls_conversion_of_real_sample_parses_exactly_like_the_xlsx`: 5 samples (2 standard CN layouts, 1 Bestar receiving report, 1 receiving-dispatch layout, 1 delivery plan). Detection, lines, destination summaries, warnings, errors, shipment fields and pallet plans are equal; only `sourceFile`/`sourceFormat` may differ. Four are strictly equal. For `Unloading Plan SMCU1012780`, LibreOffice drops empty-string and formatted-empty cells, so `raw_json` keys holding `""`/`None` are ignored for that one fixture; the test asserts the artifact is still there. API E2E repeats the comparison end to end (container lines and pallets). |
| 2 | `ECMU6316061B.xls` uploads, is saved, downloads with the same bytes/SHA, reports an unknown layout with a stable code, and can start a learning case | API E2E `uploads the real .xls, preserves and serves the original bytes, rejects a duplicate, and reports the unknown layout`: 201, stored bytes equal, download SHA equal with `application/vnd.ms-excel`, duplicate → `DUPLICATE_IMPORT`, parse → `ERROR` with `UNSUPPORTED_FORMAT` and no container, learning case created. Worker test: 2 visible sheets read, no exception. Playwright downloads it again through the browser in both locales. |
| 3 | Negative cases, marked synthetic | API unit and E2E (9 cases each, `test/synthetic-cfb.ts`), worker (8 cases): zip named `.xls`, compound file named `.xlsx`, HTML and SpreadsheetML XML named `.xls`, `FILEPASS`, encrypted OOXML package, VBA project, Excel 4.0 macro sheet, empty file. Nothing is stored. |
| 4 | Structural fingerprint rule 6 | `test_xls_profile_inspection_reports_source_format_and_shares_the_fingerprint`: same hash, both matched. `test_approved_profile_mapping_gives_the_same_rows_for_xls_and_xlsx`: an approved mapping gives identical rows. |
| 5 | Backfill works for `.xls` | `shipment-fields-backfill.e2e-spec.ts` (real PostgreSQL): a `.xls` import is parsed, its shipment columns are cleared, dry-run reports every line pending, `--apply` writes them back equal to the parser output. |
| 6 | Existing tests pass unchanged | All suites below pass. Two existing tests were updated on purpose because plain text named `.xlsx` is now rejected by content (rule 2): the batch CLI test now expects `IMPORT_FILE_CONTENT_MISMATCH`, and the API "worker parse error" E2E uses a synthetic broken zip so it still reaches the worker. One profile test now checks `.csv` for `WORKBOOK_TYPE_UNSUPPORTED` and fake `.xls` bytes for `IMPORT_FILE_CONTENT_MISMATCH`. |
| 7 | Playwright `.xls` upload in en and zh-CN, no `.xlsx`-only copy, no mixed language | `e2e/file-upload-xls.spec.ts`, 2/2: `accept` contains `.xls`, hint and errors are single-language, a synthetic mismatch shows the localized message and no raw code, the real `.xls` uploads (201), the detail page download returns the same SHA. |

## Tests actually run (Docker, rebuilt `api`, `web`, `worker-python`, `e2e-web`)

- Red first: worker `test_xls_source.py` failed (module missing) and API E2E got
  `INVALID_IMPORT_FILE_TYPE` for every `.xls` case on the old image.
- Worker `uv run pytest`: 402 passed; `ruff check` and `mypy` on changed files clean.
- API `lint` exit 0, `typecheck` exit 0, unit 61 suites / 527 passed, `test:e2e --runInBand` 26 suites / 174 passed.
- Web `lint` exit 0, `typecheck` exit 0, `test` 317/317.
- Playwright chromium: `file-upload-xls.spec.ts` 2/2; regressions `public-tunnel-local` 1, `file-upload-unicode` 1, `locale-switch` 1, `core-pages` 9, `parser-learning-wizard` 1 — all passed (run one spec per minute; a first combined run hit login `429` on 5 cases, not a code failure).
- No schema change, so no migration.

## Fixtures

- Real: `samples/unloading-plans/ECMU6316061B.xls` (142,336 bytes, SHA-256 prefix `a849f052dc974546`).
- Converted (git-ignored, regenerated by `apps/worker-python/tests/fixtures/xls_equivalence/convert-xlsx-to-xls.sh`):
  `samples/xls-equivalence/` — 5 files.
- Synthetic: built in the tests only.

## Limits

- BIFF5/7 (`Book` stream, Excel 95) is rejected as `IMPORT_FILE_CONTENT_MISMATCH`.
- Plain text named `.xlsx` is now rejected at upload instead of failing later at parse.
- The real sample's layout still ends as `UNSUPPORTED_FORMAT`; FILE-UPLOAD-03 adds it.

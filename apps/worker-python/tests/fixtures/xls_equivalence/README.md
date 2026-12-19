# `.xls` equivalence fixtures (FILE-UPLOAD-02)

These fixtures prove that the same unloading list parses to the same JSON
whether it arrives as `.xlsx` or as a legacy Excel 97-2003 `.xls` (BIFF8).

- **What they are:** LibreOffice "MS Excel 97" conversions of real customer
  `.xlsx` samples from `samples/unloading-plans/`. They are written to
  `samples/xls-equivalence/` with the same file stem.
- **What they are not:** customer-supplied `.xls` files. Never present them as
  real `.xls` input. The only real customer `.xls` is
  `samples/unloading-plans/ECMU6316061B.xls`, whose layout is handled by
  FILE-UPLOAD-03.
- **Customer data:** inputs and outputs live under `samples/`, which is
  git-ignored. Tests and reports may name the files and quote counts and
  hashes, never FBA, Ref#, JOB NO. or consignee values.
- **Runtime:** LibreOffice is used only to build these fixtures. The worker
  reads `.xls` with `xlrd` and never calls LibreOffice.

## Regenerate

From the repository root (Docker only):

```bash
docker compose -f infra/docker/compose.local.yml --profile report-visual run --rm -T \
  -v "$PWD/samples:/workspace/samples" \
  -v "$PWD/apps/worker-python/tests/fixtures:/workspace/fixtures:ro" \
  --entrypoint bash report-visual-test \
  /workspace/fixtures/xls_equivalence/convert-xlsx-to-xls.sh
```

The script prints the SHA-256 of each output. Rebuild the `worker-python` and
`api` images afterwards, because they bake `samples/` in.

## Known conversion artifact

LibreOffice's BIFF8 export drops cells that the `.xlsx` stores explicitly but
that hold nothing: an empty-string cell (`""`) and formatted-but-empty cells
after the last header. In `Unloading Plan SMCU1012780` this removes some
`raw_json` keys whose `.xlsx` value is `""` or `None`. The test compares that
fixture with those empty keys ignored, and asserts the artifact is still
present, so the exception disappears if a future LibreOffice keeps the cells.
The reader itself keeps a real `.xls` empty string as `""`
(`test_xls_cell_types_are_normalized_like_xlsx`). The merged-cell sample added
by FILE-UPLOAD-04 (the `UETU` entry of `XLS_EQUIVALENCE_FIXTURES`) has the same
artifact.

A second artifact affects merged cells (FILE-UPLOAD-04). An `.xlsx` may store a
value in a cell that a merge covers (Excel shows only the top-left value; the
real merged-cell sample stores hidden zeros there), while the
normalized `.xls` workbook keeps only the top-left value. The parser ignores
covered cells either way, so for that fixture the test also ignores the
`raw_json` entries of cells listed in `rawMetadata.mergedCells`, and asserts the
artifact is still present. Lines, summaries, warnings and `mergedCells` must
match. The other fixtures must match exactly.

Users of these fixtures:

- `apps/worker-python/tests/unit/test_xls_source.py`
- `apps/api/src/common/workbook-file-format.spec.ts`
- `apps/api/test/imports.e2e-spec.ts`
- `apps/api/test/shipment-fields-backfill.e2e-spec.ts`

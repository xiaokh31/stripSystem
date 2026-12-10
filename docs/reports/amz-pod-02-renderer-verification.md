# AMZ-POD-02 Delivery Order Renderer Verification

## Result

`AMZ-POD-02` is **DONE** (2026-12-10). The worker renders one JSON payload into a US Letter
Delivery Order PDF (the official print) and an editable `.xlsx` from the same validation,
pagination and text-fit plan. The layout contract is
`apps/worker-python/src/worker_python/pod/layout_contract.md`.

This report contains no real business numbers. All golden cases use synthetic values
(`TST1`, `TSTU…`, `FBATEST…`, `REFTEST…` and ISA `100000000001`). The real template and
sample were only read inside Docker for measurement and side-by-side review. Their
rasterized images stay in the git-ignored `test-results/amz-pod-02/`.

## Template and sample findings

| Item | Finding | Contract decision |
| --- | --- | --- |
| Page blocks | `1Page`–`4Page` repeat one 44-row block per page: header rows 1–3, detail rows 4–38, `Total` row 39 and footer rows 40–44. Row breaks fall at 44/88/132. | Same block on every page. Header, Total and footer repeat. |
| Rows per page | Detail rows 4–38 on every page of every sheet. | 35 rows on page 1 and on later pages. |
| Totals | Each block's Total is `SUM` over that block's detail rows. | Per-page totals. The sum of the pages equals the payload totals. |
| Delivery Date | `H4:H39` is merged per block (later pages use `=H4`). | Merged per page, including the Total row. |
| Container grouping | The sample merges container and pallet count per container. The template leaves this to the operator. | A and B are merged per container fragment. A container continuing on the next page repeats its number, and its pallet cell shows `(cont.)`. Pallets are counted once. |
| Fonts | Arial, with sizes 36/14/12/16/20. The sample PDF is printed at 64%. Cells named `Arial Bold` without the bold attribute print as regular in the sample. | Font sizes × 0.64 and row heights × 0.62, both measured from the sample. Font weight comes only from the bold attribute. |
| ISA barcode | `=A42` is printed in a "barcode font". The sample holds 12 Code 39 glyph patterns **without** `*` start/stop characters, so zxing decodes nothing. | **Code 128** (subset C for digits, modulo-103 check). Vector bars in the PDF, a PNG in Excel. Both are decode-verified. |
| Total row D–G | Diagonal "not applicable" strokes. | Reproduced in the PDF (gradient stroke) and inherited by Excel from the layout block. |
| Sample date text | The sample shows an older `MST` label. | The renderer prints `deliveryDateText` verbatim. The API defaults to `MDT` (product Rule 13; Alberta is permanently UTC-6). |

## Sanitized layout workbook

`apps/worker-python/templates/pod/amazon-delivery-order-layout-v1.xlsx`, derived once with
`unloading-worker pod-layout-derive --template "<office template>"`:

- SHA-256 `f2d12ef41b1cadd16856096acfcb44427efb7cdb6521bad394cb660537b44dec`, 9139 bytes. It
  matches `amazon-delivery-order-layout-v1.json`. Re-deriving gives the same bytes.
- Kept: sheet `1Page` → `Delivery Order`, rows 1–44, columns A–H, styles, widths, heights,
  45 static merges and 14 static labels. A trailing space was trimmed from the ISA ID label,
  and the line breaks that padded the ISA box label were removed.
- Removed and checked, item by item:

| Item | Removed from source | Remaining in layout |
| --- | --- | --- |
| Other sheets (`shipments-template`, `Warehouse List`, `2Page`–`4Page`) | 5 | 0 hidden, 1 visible sheet |
| External workbook link (`externalLinks/externalLink1.xml`) | 1 part | 0 |
| Pasted images | 2 anchored (1 media part) | 0 |
| Cross-sheet formulas (`VLOOKUP` to the external Warehouse List, `IF(ISBLANK('shipments-template'!…))`) | 179 | 0 |
| Business values (page label, sample pallet count, date text, FC code, ISA ID) | 5 | 0 |
| Columns outside A–H | 5 | 0 |
| Defined names (including the broken `#REF!` print area) | all | 0 |
| Custom document properties (`docProps/custom.xml`) | 1 part | 0 |
| Core properties (personal author, title, last-printed) | replaced | `Bestar Warehouse System`, fixed timestamps |
| VBA parts | none in source | 0 |
| `barcode font` cell style | converted to Arial | Arial |

The style table still lists the template's unused font faces (for example `Times New Roman`,
`宋体`, `微软雅黑`, `barcode font`). They are style metadata, not business values, and no cell uses them.
The original template is not modified and is not read at runtime.

## Automated verification (Docker)

`docker compose -f infra/docker/compose.local.yml exec -T worker-python uv run pytest tests/unit/test_pod_delivery_order_renderer.py`
gives 48 passed. The cases are:

- Pagination plan: 1 container / 1 line, 4 containers / 30 lines (the sample's structure),
  35 lines, 36 lines, a container spanning pages (30 + 10) and 120 lines. The tests check
  rows per page `[1]`, `[30]`, `[35]`, `[35, 1]`, `[35, 5]`, `[35, 35, 35, 15]`, the `n  OF  N`
  label, fragments, `(cont.)`, per-page totals and the stable codes `POD_RENDER_TOTAL_MISMATCH`
  and `POD_RENDER_PAYLOAD_INVALID` (9 invalid shapes).
- PDF (PyMuPDF text extraction): 612 × 792 pt pages, page count, FBA rows per page, header,
  address, `n OF N`, Total values per page, footer labels, ISA, date, container numbers on every
  fragment, no CJK text. Long text shrinks or wraps and stays inside the table.
- Barcode: zxing-cpp decodes exactly one `Code 128` equal to the ISA on every PDF page, for
  12-, 13- and 20-digit ISAs. Every Excel PNG decodes to the 20-digit ISA.
- Excel (openpyxl reopen):
  - One visible sheet; the cell values for every page and fragment.
  - The A/B fragment merges and `H{top+4}:H{top+39}`.
  - `=SUM` only, on the Total rows.
  - Row breaks at 44k, print area `A1:H{44N}`, paper size 1 (Letter), portrait, fit to width
    1 / height 0.
  - One barcode image per page.
  - Numbers stored as numbers.
- Package: no `externalLink`, no `vbaProject`, no `custom.xml`, no `#REF!`; the system author.
- Determinism: two renders of the 120-line payload are byte-identical for both PDF and Excel.
- Layout workbook: SHA equals the manifest; values equal the manifest's static labels; 44 × 8; no images.
- Atomicity and CLI: `pod-render` writes both files and reports their SHA-256. A totals mismatch
  exits with 65 and `{"code":"POD_RENDER_TOTAL_MISMATCH","field":"totals","status":"ERROR"}`
  and writes nothing. Invalid JSON gives `POD_RENDER_PAYLOAD_INVALID`. An Excel build failure
  gives `POD_RENDER_XLSX_FAILED` and no output.

Full worker suite: `uv run pytest` gives **379 passed**. `ruff check` and `mypy` on
`worker_python/pod` are clean.

## Visual verification (`scripts/render-amz-pod-02-visual.sh`)

The script runs three steps:

1. The worker renders seven synthetic cases.
2. The `report-visual-test` image runs LibreOffice headless: Excel → PDF for every workbook,
   and CSV of an edited copy. Poppler rasterizes the PDFs.
3. The worker compares the results and writes `test-results/amz-pod-02/visual-summary.json`.

Status: **PASS**, no failures.

| Case | Renderer pages | Excel→PDF pages | Excel rows per page | Barcode decodes (renderer / Excel) |
| --- | --- | --- | --- | --- |
| one-line | 1 | 1 | 1 | 1 / 1 |
| sample-structure (4 containers, 30 lines) | 1 | 1 | 30 | 1 / 1 |
| capacity-35 | 1 | 1 | 35 | 1 / 1 |
| capacity-36 | 2 | 2 | 35, 1 | 2 / 2 |
| container-spans-page | 2 | 2 | 35, 5 | 2 / 2 |
| many-120 | 4 | 4 | 35, 35, 35, 15 | 4 / 4 |
| long-text | 1 | 1 | 2 | 1 / 1 |

- Column borders, normalized to the table width:
  - Renderer PDF: `0, .200, .283, .395, .581, .727, .845, 1`.
  - Excel→PDF: `0, .200, .283, .395, .580, .727, .844, 1`.
  - The two agree within 0.2% in every case. Shipment ID spans D:E in both.
- Every Excel page contains `DELIVERY ORDER`, `n OF N`, `Total`, `AMAZON Please stamp and sign:`,
  `Time In:`, `Time Out:` and the ISA.
- LibreOffice recalculation: `C4` in the sample-structure workbook was changed from 2 to 12.
  After headless recalculation the `Total` carton cell is 127, as expected (117 + 10).

Manual side-by-side review of the PNG files:

- `compare-sample-vs-renderer.png`: the approved sample on the left, the synthetic
  sample-structure render on the right. They match in:
  - column order and widths;
  - the title band, the Fulfillment Center row, the `n OF N` and header row;
  - per-container merged container and pallet cells;
  - the empty bordered filler rows;
  - the bold double-ruled `Total` row with the D–G diagonals;
  - the merged bold Delivery Date column, wrapped onto two lines;
  - the footer: FC code, ISA ID, the stamp/sign rows with `Time In` / `Time Out`, and the ISA
    label with the barcode centred in E41:H44.
- Differences, all intentional:
  - The barcode is a scannable Code 128 with plain digits instead of the sample's
    non-decodable font glyphs.
  - The table bottom differs by about 2% of the page height, from rounding of measured row
    heights.
- `compare-sample-structure-renderer-vs-excel.png` and
  `compare-container-spans-page-renderer-vs-excel.png`: the renderer PDF compared with Excel→PDF.
  The layout is the same, including the continuation page (`TSTU0000002`, `(cont.)`). LibreOffice
  scales the sheet to page width, so the Excel page is slightly wider and its barcode image is
  larger. Content, merges and pagination match.

## Limitations and external checks (AMZ-POD-07)

- Microsoft Excel is still unchecked. LibreOffice was used for open, recalculation and print
  conversion. Opening without a repair or external-link prompt, editing and printing in
  Microsoft Excel is an external gate.
- Real US Letter printing on the office printer and scanning the Code 128 ISA barcode with
  the dock or Amazon scanner are external gates.
- Per-page totals follow the template formulas. The office should confirm during `AMZ-POD-07`
  acceptance that multi-page PODs with per-page totals are acceptable.
- Values longer than the fitted minimum (for example 30 wide capitals in `Ref#`) fail with
  `POD_RENDER_TEXT_OVERFLOW` instead of clipping. `AMZ-POD-05` should validate inputs with the
  same limits as `payload.py`.

# Amazon Delivery Order Layout Contract (`amazon-delivery-order-layout-v1`)

Frozen by `AMZ-POD-02` on 2026-12-10 from the office template sheets `1Page` to
`4Page` (`samples/templates/POD 模版.xlsx`) and the approved sample
`samples/pods/YEG2-1.pdf`. Both are git-ignored business files; no value from
them appears here. The machine-readable constants live in `layout.py`; the
sanitized Excel layout and its manifest live in
`apps/worker-python/templates/pod/`.

## 1. Input

One JSON payload, `schemaVersion: 1`, plain data only (`payload.py`):

| Field | Rule |
| --- | --- |
| `fulfillmentCenter.code` | `^[A-Z0-9][A-Z0-9-]{1,15}$` |
| `fulfillmentCenter.address` | 0–160 printable characters |
| `isaId` | 1–20 digits |
| `deliveryDateText` | 1–40 characters, printed as given (default text is built by the API, e.g. `MM/DD/YYYY HH:mm MDT`) |
| `containers[]` | 1–200, in the order they were added |
| `containers[].containerNo` | 1–20 characters |
| `containers[].palletCount` | integer 0–9999 (system value or operator override, decided upstream) |
| `containers[].lines[]` | 1–1000 lines in total, in source order |
| `lines[].shipmentId` | 1–30 characters |
| `lines[].referenceNo` | `null` or 1–30 characters |
| `lines[].cartons` | integer 0–999999 |
| `lines[].weight` | `null` or 1–12 characters, printed as entered (kilograms, no unit) |
| `totals.pallets`, `totals.cartons` | must equal the sums the renderer recomputes |

Unknown keys, wrong types and out-of-range values fail with
`POD_RENDER_PAYLOAD_INVALID` (plus the payload path in `field`). A totals
difference fails with `POD_RENDER_TOTAL_MISMATCH`. Error output carries stable
codes and payload paths only, never business values.

## 2. Page

- US Letter portrait (612 × 792 pt), one Delivery Order page block per sheet page.
- PDF geometry was measured from the sample: the table starts 57.6 pt from the left
  and 54 pt from the top and is 491.4 pt wide. Column widths follow the `1Page`
  character widths proportionally:

  | Column | Content | Width (chars) |
  | --- | --- | --- |
  | A | container number / `n  OF  N` | 30.70 |
  | B | `Pallet Count` | 12.67 |
  | C | `Ctns` | 17.27 |
  | D+E (merged) | `Shipment ID` | 7.33 + 21.05 |
  | F | `Ref#` | 22.50 |
  | G | `WEIGHT` | 18.00 |
  | H | `Delivery Date` | 23.83 |

- Row heights are the template heights × 0.62 (the sample's 619 pt block) and font
  sizes are the template sizes × 0.64 (the sample's 36 pt → 23 pt title).
- Font: Arial in the template and Excel output; the PDF embeds Liberation Sans
  (Arial-metric, `fonts-liberation` in the worker image).

## 3. Page block (44 rows, identical on every page)

| Rows | Content |
| --- | --- |
| 1 | `DELIVERY ORDER`, A:H merged, bold 36 pt (template size) |
| 2 | A `Fulfillment Center:`; B:H merged, bold: `CODE, address` (`CODE` alone when the address is empty) |
| 3 | A `n  OF  N` (two spaces each side, as in the template); B `Pallet` / `Count`; C `Ctns`; D:E `Shipment ID`; F `Ref#`; G `WEIGHT`; H `Delivery Date` |
| 4–38 | 35 detail rows (**capacity is the same on every page**: every block of `1Page`–`4Page` holds rows 4–38) |
| 39 | `Total` row: A `Total`, B page pallet total, C page carton total (bold, double bottom border); D:E, F, G show a diagonal "not applicable" stroke as in the template |
| H4:H39 | `Delivery Date` merged down the detail rows and the Total row; bold 16 pt, wraps |
| 40 | A `Fulfillment Center:`, B code (20 pt, regular); E:H `Shipment Appointment (ISA):` (top-left) |
| 41 | A:C `Inbound Shipment Appointment (ISA) ID:`; E41:H44 merged barcode area |
| 42 | A ISA ID (20 pt, regular) |
| 43 | A:D `AMAZON Please stamp and sign:` / `Time In:` |
| 44 | A:D `Time Out:` |

The header (rows 1–3), the Total row and the footer (rows 40–44) repeat on every
page, exactly as `2Page`–`4Page` repeat the `1Page` block. Page count is
`ceil(lines / 35)`; there is no blank trailing page.

## 4. Grouping and pagination

1. Rows are filled in payload order: containers in the order added, lines in
   source order. Nothing is re-sorted.
2. A container's lines on one page form a **fragment**. Column A (container
   number) and column B (pallet count) are merged vertically over the fragment.
3. A container is not moved to keep it on one page. When it continues on the next
   page, the continuation fragment repeats the container number (no page has an
   empty container cell) and its pallet cell shows `(cont.)`. The pallet count is
   printed, and counted, only on the container's first fragment.
4. **Totals are per page**, as the template's `SUM(B4:B38)` / `SUM(C4:C38)` in every
   block: page pallets = pallet counts of fragments that start on that page; page
   cartons = cartons of the rows on that page. The sum of the page totals equals the
   payload totals.

## 5. Text that does not fit

Measured with the embedded font (Liberation Sans), padding 1.5 pt per side,
96% safety margin:

1. Print on one line at the base size when it fits.
2. Otherwise shrink one line in 0.25 pt steps down to 6 pt (address, container,
   Shipment ID, Ref#, weight, footer code and ISA).
3. Otherwise wrap (spaces first, then characters) at the largest size from the base
   size down to 4.5 pt whose lines fit the cell height (line height 1.0).
4. The Delivery Date cell wraps first (it is tall and narrow), at its base size.
5. If nothing fits, rendering fails with `POD_RENDER_TEXT_OVERFLOW` and the payload
   path. Text is never clipped silently. With the payload limits in section 1 this
   only happens for extreme strings (for example 30 wide capitals in `Ref#`).

The Excel output uses the same decision: the cell font becomes the fitted size
divided by 0.64, and wrapped values keep the same explicit line breaks. The
Delivery Date keeps its original text and Excel wraps it.

## 6. ISA barcode

- Sample finding: the template prints `=A42` in a "barcode font". In the sample PDF
  this is 12 Code 39 glyph patterns (9 elements, 3 wide) **without** the `*`
  start/stop characters, so it is not decodable by standard readers (zxing finds
  nothing). It cannot be reproduced as a scannable symbol.
- Frozen symbology: **Code 128**, automatic subset selection (subset C for digit
  runs) with the modulo-103 check character, generated by `python-barcode`
  (module pattern only). 12 digits → 101 modules; 20 digits → 145 modules.
- PDF: vector SVG bars, module width `min(1.0 pt, 200 pt / (modules + 20))`, bar
  height 34 pt, 10-module quiet zones, human-readable digits underneath, centred
  in E41:H44.
- Excel: a PNG with 3 px per module, 96 px bars, the same quiet zones and digits,
  anchored centred in E41:H44 of every page block.
- Tests decode both outputs with zxing-cpp and require exactly one Code 128 result
  equal to the ISA ID on every page.

## 7. Editable Excel

- Built from `templates/pod/amazon-delivery-order-layout-v1.xlsx` (one sanitized page
  block of `1Page`). Its SHA-256 is checked against
  `amazon-delivery-order-layout-v1.json` before every render
  (`POD_RENDER_LAYOUT_INVALID` on mismatch). The original template is not read at
  runtime.
- One sheet, `Delivery Order`. Page block `k` occupies rows `44(k-1)+1` to `44k`;
  styles, row heights, static labels and static merges are copied from the layout block.
- Values only. The only formulas are `=SUM(Bx:By)` and `=SUM(Cx:Cy)` in each page's
  Total row, over that page's detail rows; `fullCalcOnLoad` is set.
- Cartons and pallet counts are numbers. A weight that is a plain decimal is a
  number with the same number of decimals (`0.00`); other weights stay text.
- Fragments merge A and B like the PDF; H4:H39 merges per page.
- Row breaks after every 44 rows, print area `A1:H{44N}`, US Letter portrait,
  fit to 1 page wide (`fitToHeight = 0`), template margins.
- No external links, macros, custom properties, hidden sheets or defined names
  other than the print area. Author and last-modified-by are
  `Bestar Warehouse System`. Timestamps are fixed, so the same payload gives the same bytes.

## 8. Determinism and atomicity

- The same payload renders to byte-identical PDF and Excel. The PDF pins
  `SOURCE_DATE_EPOCH` while fontTools subsets the embedded fonts. The Excel package
  is re-zipped with fixed entry times and core timestamps.
- `render_delivery_order` builds both documents in memory. `write_delivery_order` /
  `unloading-worker pod-render --input --pdf --xlsx` writes temporary files, then
  replaces both targets. If anything fails, it removes whatever it wrote and
  returns a stable code (`POD_RENDER_PDF_FAILED`, `POD_RENDER_XLSX_FAILED`,
  `POD_RENDER_OUTPUT_FAILED`, ...) with exit code 65.
- The printed document is English whatever the Web locale is. Business values are
  printed as given.

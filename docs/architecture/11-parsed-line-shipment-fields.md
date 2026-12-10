# Parsed Line Shipment Fields (AMZ-POD-01)

Status: implemented 2026-12-10 in the worker. Consumers: `AMZ-POD-03` (persist on
`ContainerLine`), `AMZ-POD-05` (POD candidates).

This is an **additive** extension of the parsed JSON contract in
`docs/architecture/03-worker-contracts.md`. `parserVersion` values are unchanged
(`unloading-plan-cn-v1`, `bestar-receiving-v1`, `parser-profile-engine-v1`), and so
are all existing line fields, destination summaries, top-level warnings and errors.
A regression test pins the pre-change output of every real sample by SHA-256.

## Line fields

Every parsed line (`parsed_result.lines[]`) of every parser now carries:

| Field | Type | Meaning |
| --- | --- | --- |
| `fbaShipmentId` | string or null | FBA Shipment ID, trimmed and upper-cased. Printed as "Shipment ID" on the POD. |
| `referenceNo` | string or null | Ref# on the POD. Source column `PO#`, `PO Number` or `Reference ID`. Placeholders become null. |
| `weightKg` | number or null | Line weight in kilograms (assumption: the source lists are in kg). |
| `shipmentWarnings` | array | Per-line warnings, see below. |

The legacy fields `fbaNo`, `poNumber` and `weight` keep their old meaning and
source columns. In particular `fbaNo` still reads `客户单号` in the layout that has
it, while `fbaShipmentId` reads `扩展单号` there.

Business fact (owner, 2026-12-10): every Amazon Fulfillment Center line has a
PO#, and that PO# is the POD Ref#. A Fulfillment Center line without PO# is a
source-data anomaly and gets `REFERENCE_MISSING`.

## Source columns (from the real samples only)

| Layout | `fbaShipmentId` | `referenceNo` | `weightKg` |
| --- | --- | --- | --- |
| `Sheet1` header row 6, `派送计划 Unloading Plan` header row 2 | `FBA NO.` | `PO#` | `重量` |
| `港后列表-收货派送计划` header row 7 | `FBA` | `Reference ID` | `重量` |
| `Sheet1` header row 1 (运单号 / 客户单号 / 扩展单号) | `扩展单号` | `PO Number` | `实际重量(KG)` |
| Bestar receiving report | none: null | none: null | none: null |

No alias is added without a real sample. `Kgs总毛重`, `FBA ID` and similar headers
do not occur in `samples/unloading-plans` and are not aliases. The per-file
coverage table lives in `apps/worker-python/tests/unit/test_shipment_line_fields.py`.

## Normalization

- FBA: trim, upper-case. Accepted form is `FBA` followed by letters/digits.
  - Placeholder (`""`, `/`, `-`, `无`): null, `FBA_MISSING` (Fulfillment Center rows only).
  - Several FBA IDs in one cell: the text is kept as-is (upper-cased), `FBA_MULTIPLE_IN_CELL`.
    Lines are not split; the office decides in the POD.
  - One FBA ID plus other text: the ID is extracted, `FBA_TEXT_TRIMMED`. The original
    text stays in `raw_json`.
  - Any other value (for example a numeric customer number): null,
    `FBA_FORMAT_INVALID` (Fulfillment Center rows only).
- Ref#: trim; placeholders become null; `REFERENCE_MISSING` on Fulfillment Center rows.
- Weight: numeric; placeholders become null with `WEIGHT_MISSING` (Fulfillment Center
  rows only). A non-numeric value is null with `WEIGHT_INVALID` (any row), never 0.
  The built-in parser additionally keeps its legacy top-level `INVALID_NUMBER`
  warning for `weight`.

A Fulfillment Center row is a line whose `destinationCode` (trimmed, upper-case)
matches `^(CA-)?[A-Z]{3}[0-9]$`, as in every real sample (`YEG2`, `YYC4`, `YHM1`,
`CA-YYC4`). Private address, courier (`UPS`, `PUR`, `PA/DL-1`) and free-text
destinations never get missing-field warnings. The POD itself matches lines against
the Warehouse List (`AMZ-POD-04`/`05`); note that `CA-YYC4` would need that match to
strip the prefix.

## Shipment warnings

```json
{ "code": "REFERENCE_MISSING", "rowNumber": 7, "field": "referenceNo" }
```

- Codes: `FBA_MISSING`, `FBA_MULTIPLE_IN_CELL`, `FBA_TEXT_TRIMMED`,
  `FBA_FORMAT_INVALID`, `REFERENCE_MISSING`, `WEIGHT_MISSING`, `WEIGHT_INVALID`.
- Stable code, source row number and field key only. No sentence, no raw value.
- Owner decision 2026-12-10: they are stored **per line** and are **not** added to the
  top-level `warnings`. An otherwise clean import therefore keeps `PARSED`.
  `AMZ-POD-03` persists `shipmentWarnings` into `ContainerLine.shipment_warnings`.
- Web copy for every code exists in `en.ts` and `zh.ts` (`i18n.parserIssue.*`).

## Parser profiles

`fbaShipmentId`, `referenceNo` and `weightKg` are optional canonical row fields of
`parser-profile-mapping-v1`. A profile version that declares them gets the same
normalization and per-line warnings as the built-in parser. A profile version that
does not declare them outputs null and no shipment warnings, so existing immutable
versions keep their exact output. Header suggestions offer the aliases above as
unapproved suggestions; a human still approves the mapping (ADR 0004). The Web
parser-learning editor does not yet offer these fields.

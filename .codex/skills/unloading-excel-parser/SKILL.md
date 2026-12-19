---
name: unloading-excel-parser
description: Use for Excel parser detection, field mapping, row normalization, warnings, errors, and parsed JSON output.
---

# Unloading Excel Parser Skill

## Supported Formats

### Standard Chinese Unloading Plan

Expected headers may include:
- 运单号
- 客户单号
- 扩展单号
- 转单号
- 服务名称
- 仓库代码
- PO Number
- 收件人国家
- 件数
- 实际重量(KG)
- 材积重
- 体积(m³)
- 内部备注

### Bestar Receiving Report

Expected header area:
- CONTAINER #
- PO#
- CUSTOMER
- CLEAR ORDER #

Expected detail area:
- ITEM#
- DESCRIPTION
- TOTAL # OF CARTONS
- TOTAL SKID COUNT

## Output Contract

Every parser must output:

```json
{
  "containerNo": "string | null",
  "formatType": "UNLOADING_PLAN_CN | BESTAR_RECEIVING | UNKNOWN",
  "confidence": 0.0,
  "lines": [],
  "destinationSummaries": [],
  "warnings": [],
  "errors": [],
  "rawMetadata": {}
}
```

## Rules

- If container number is not found, create error.
- If destination is missing, create warning.
- If cartons is missing or zero, create warning.
- If volume is zero but cartons > 0, create warning.
- Never drop unknown columns.
- Preserve unknown columns in raw_json.
- Prefer extracting container number from internal fields.
- If internal container number is missing, extract from filename.
- Do not hardcode a single row number for headers; detect headers.
- Merged cells (FILE-UPLOAD-04): read merged ranges only through
  `worker_python.parser.workbook_source.read_merged_ranges` (sheet XML for `.xlsx`,
  BIFF8 records for `.xls`; parser profile inspection uses it too) and expand them
  only through `worker_python.parser.merged_cells.plan_merged_cells`. Never open a
  workbook with `read_only=False` to get merges, and never use the hidden values
  stored in covered cells. Only single-column, multi-row merges below the header in
  a mapped column with a detail anchor row are expanded: text fields apply to every
  covered row; quantities (cartons, weight, volume) stay on the anchor row, with
  `MERGED_CELL_VALUE_SHARED` on covered rows and `MERGED_CELL_VALUE_TOTAL` on the
  anchor (placement per field in `MERGED_PLACEMENT`), and are never split.
  `MERGED_CELL_VALUE_CROSSES_DESTINATION` and `MERGED_CELL_LIMIT_EXCEEDED` (more than
  `MAX_MERGED_RANGES_PER_SHEET` merges: nothing expanded) are never silent.
  `raw_json` keeps the stored cell values; `rawMetadata.mergedCells` (always present)
  lists what was expanded. A blank cell that is not merged still warns
  `MISSING_DESTINATION`. The pallet calculation reads `rawMetadata.mergedCells`, so a
  covered volume row does not get the 0.01 CBM zero-volume rule.
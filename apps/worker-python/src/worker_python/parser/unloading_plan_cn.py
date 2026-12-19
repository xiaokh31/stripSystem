from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import date, datetime
from decimal import Decimal, InvalidOperation
from pathlib import Path
from typing import Any


from worker_python.pallets.rules import (
    PACKAGE_CARTON,
    detect_package_type_from_values,
)
from worker_python.parser.detector import FormatType, detect_excel_format
from worker_python.parser.shipment_fields import (
    FIELD_FBA_SHIPMENT_ID,
    FIELD_REFERENCE_NO,
    FIELD_WEIGHT_KG,
    is_placeholder,
    normalize_fba_shipment_id,
    normalize_reference_no,
    ShipmentWarning,
    shipment_field_issues,
    shipment_warnings,
)
from worker_python.parser.container_identity import (
    find_container_token,
    resolve_container_identity,
)
from worker_python.parser.merged_cells import (
    MergedCellPlan,
    MergedIssue,
    Placement,
    plan_merged_cells,
    read_sheet_merges,
    shipment_warning,
)
from worker_python.parser.workbook_source import (
    SheetMergedRanges,
    SourceIssue,
    open_source_workbook,
)
from worker_python.parser.workbook_warnings import ignore_openpyxl_conditional_formatting_warning


PARSER_VERSION = "unloading-plan-cn-v1"
MIN_VOLUME_CBM = 0.01
COURIER_DELIVERY_TERMS = (
    "快递",
    "快遞",
    "快递派送",
    "快遞派送",
    "COURIER",
    "EXPRESS",
    "PARCEL",
)
COURIER_CARRIER_TERMS = (
    "UPS",
    "PUROLATOR",
    "PURO",
    "P/A",
    "FEDEX",
    "CANPAR",
    "DHL",
    "CANADA POST",
    "CANADAPOST",
    "USPS",
    "INTELCOM",
    "UNIUNI",
)


@dataclass(frozen=True)
class ParseIssue:
    code: str
    message: str
    row_number: int | None = None
    field: str | None = None


@dataclass(frozen=True)
class MergedCellParseIssue(ParseIssue):
    """FILE-UPLOAD-04 merged-cell issue: also names the merged rows (data only).

    A subclass, so every other issue keeps its exact JSON shape.
    """

    merged_first_row: int | None = None
    merged_last_row: int | None = None


@dataclass(frozen=True)
class ParsedLine:
    rowNumber: int
    waybillNo: str | None
    fbaNo: str | None
    poNumber: str | None
    cartons: int | None
    weight: float | None
    volumeCbm: float | None
    destinationCode: str | None
    packageType: str | None
    deliveryMethod: str | None
    note: str | None
    raw_json: dict[str, Any]
    fbaShipmentId: str | None = None
    referenceNo: str | None = None
    weightKg: float | None = None
    shipmentWarnings: tuple[ShipmentWarning, ...] = ()


@dataclass(frozen=True)
class DestinationSummary:
    destinationCode: str
    packageType: str | None
    totalCartons: int
    totalVolumeCbm: float
    lineCount: int


@dataclass(frozen=True)
class UnloadingPlanParseResult:
    containerNo: str | None
    formatType: FormatType
    confidence: float
    parserVersion: str
    lines: tuple[ParsedLine, ...]
    destinationSummaries: tuple[DestinationSummary, ...]
    warnings: tuple[ParseIssue, ...]
    errors: tuple[ParseIssue, ...]
    rawMetadata: dict[str, Any]
    # FILE-UPLOAD-03: consolidated-container marker (``B``), see container_identity.
    consolidated: bool = False
    consolidatedSource: str | None = None


FIELD_ALIASES = {
    "waybillNo": ("运单号", "SO"),
    "fbaNo": ("FBA NO.", "FBA", "客户单号"),
    "poNumber": ("PO#", "PO NUMBER", "REFERENCE ID"),
    "cartons": ("箱数/件数", "件数"),
    "weight": ("重量", "实际重量(KG)"),
    "volumeCbm": ("体积", "体积(M³)", "体积(M3)"),
    "destinationCode": ("派送目的地", "仓库代码"),
    "deliveryMethod": ("派送方式", "服务名称"),
    "note": ("备注", "特殊指令/备注", "内部备注"),
    # Shipment fields for Amazon POD. Aliases come only from real samples; see
    # tests/unit/test_shipment_line_fields.py for the per-layout table. 客户单号 is
    # deliberately absent: in the real layout that has it, the FBA is in 扩展单号.
    FIELD_FBA_SHIPMENT_ID: ("FBA NO.", "FBA", "扩展单号"),
    FIELD_REFERENCE_NO: ("PO#", "PO NUMBER", "REFERENCE ID"),
    FIELD_WEIGHT_KG: ("重量", "实际重量(KG)"),
}

SUMMARY_MARKERS = ("汇总", "合计", "总计", "TOTAL")

# FILE-UPLOAD-04: quantity columns keep a merged total on the first row only;
# placement of SHARED / TOTAL per field (see merged_cells).
MERGED_QUANTITY_FIELDS = frozenset({"cartons", "weight", FIELD_WEIGHT_KG, "volumeCbm"})
MERGED_PLACEMENT = {
    "cartons": Placement(top_level=True, line_level=True),
    "volumeCbm": Placement(top_level=True, line_level=False),
    FIELD_WEIGHT_KG: Placement(top_level=False, line_level=True),
}


@dataclass(frozen=True)
class _RowEntry:
    row_number: int
    row: tuple[Any, ...]
    raw_json: dict[str, Any]
    summary: bool
    detail: bool = False
    line: ParsedLine | None = None
    warnings: tuple[ParseIssue, ...] = ()


def parse_unloading_plan_cn(
    path: Path, original_filename: str | None = None
) -> UnloadingPlanParseResult:
    detection = detect_excel_format(path)
    metadata: dict[str, Any] = {
        "sourceFile": str(path),
        "sourceFormat": detection.source_format,
        "detectorReason": detection.reason,
        "matchedSheet": detection.matched_sheet,
        "matchedRow": detection.matched_row,
        # FILE-UPLOAD-04: merges expanded by this parse; always present.
        "mergedCells": [],
    }

    if detection.format_type != FormatType.UNLOADING_PLAN_CN:
        return UnloadingPlanParseResult(
            containerNo=None,
            formatType=detection.format_type,
            confidence=detection.confidence,
            parserVersion=PARSER_VERSION,
            lines=(),
            destinationSummaries=(),
            warnings=tuple(
                ParseIssue(code="DETECTOR_WARNING", message=warning)
                for warning in detection.warnings
            ),
            errors=(
                ParseIssue(
                    code="UNSUPPORTED_FORMAT",
                    message=(
                        "UNLOADING_PLAN_CN parser only accepts files detected as "
                        f"UNLOADING_PLAN_CN; got {detection.format_type}."
                    ),
                ),
            )
            + tuple(ParseIssue(code=detection.error_code or "DETECTOR_ERROR", message=error) for error in detection.errors),
            rawMetadata=metadata,
        )

    if detection.matched_sheet is None or detection.matched_row is None:
        return _empty_error_result(
            path=path,
            detection_format=detection.format_type,
            confidence=detection.confidence,
            metadata=metadata,
            issue=ParseIssue(
                code="HEADER_NOT_FOUND",
                message="Detector did not return a sheet and header row for UNLOADING_PLAN_CN.",
            ),
        )

    try:
        source = open_source_workbook(path, read_only=True, data_only=True)
        workbook = source.workbook
    except Exception as exc:
        return _empty_error_result(
            path=path,
            detection_format=detection.format_type,
            confidence=detection.confidence,
            metadata=metadata,
            issue=ParseIssue(code="WORKBOOK_READ_FAILED", message=str(exc)),
        )

    try:
        with ignore_openpyxl_conditional_formatting_warning():
            worksheet = workbook[detection.matched_sheet]
            header_values = next(
                worksheet.iter_rows(
                    min_row=detection.matched_row,
                    max_row=detection.matched_row,
                    values_only=True,
                )
            )
            raw_headers = _unique_headers(header_values)
            field_columns = _field_columns(raw_headers)
            identity = resolve_container_identity(
                _extract_container_text(workbook),
                original_filename or path.name,
            )
            lines, warnings, merge_plan = _parse_lines(
                worksheet=worksheet,
                header_row=detection.matched_row,
                raw_headers=raw_headers,
                field_columns=field_columns,
                sheet_name=detection.matched_sheet,
                merged=read_sheet_merges(path, detection.matched_sheet),
            )
    finally:
        source.close()

    errors: list[ParseIssue] = []
    if identity.containerNo is None:
        errors.append(
            ParseIssue(
                code="MISSING_CONTAINER_NO",
                message="Container number was not found in workbook content or filename.",
                field="containerNo",
            )
        )
    warnings.extend(
        ParseIssue(code=issue.code, message=issue.code, field="containerNo")
        for issue in identity.issues
    )

    metadata["containerSource"] = identity.containerSource
    metadata["fieldColumns"] = field_columns
    metadata["mergedCells"] = merge_plan.metadata()

    return UnloadingPlanParseResult(
        containerNo=identity.containerNo,
        formatType=FormatType.UNLOADING_PLAN_CN,
        confidence=detection.confidence,
        parserVersion=PARSER_VERSION,
        lines=tuple(lines),
        destinationSummaries=tuple(_destination_summaries(lines)),
        warnings=tuple(warnings) + _source_issue_warnings(source.issues),
        errors=tuple(errors),
        rawMetadata=metadata,
        consolidated=identity.consolidated,
        consolidatedSource=identity.consolidatedSource,
    )


def _parse_lines(
    *,
    worksheet: Any,
    header_row: int,
    raw_headers: tuple[str, ...],
    field_columns: dict[str, int],
    sheet_name: str,
    merged: SheetMergedRanges | None,
) -> tuple[list[ParsedLine], list[ParseIssue], MergedCellPlan]:
    # Pass 1: row types from the raw cells, exactly as before FILE-UPLOAD-04.
    entries: list[_RowEntry] = []
    for row_number, row in enumerate(
        worksheet.iter_rows(min_row=header_row + 1, values_only=True),
        start=header_row + 1,
    ):
        if _is_empty_row(row):
            continue

        raw_json = _raw_json(raw_headers, row)
        if _is_summary_row(raw_json):
            entries.append(_RowEntry(row_number, row, raw_json, summary=True))
            continue

        line, line_warnings = _parse_line(row_number, raw_json, field_columns)
        entries.append(
            _RowEntry(
                row_number,
                row,
                raw_json,
                summary=False,
                detail=_has_detail_signal(line),
                line=line,
                warnings=tuple(line_warnings),
            )
        )

    plan = plan_merged_cells(
        sheet_name,
        merged,
        header_row=header_row,
        field_columns=field_columns,
        quantity_fields=MERGED_QUANTITY_FIELDS,
        detail_rows={entry.row_number for entry in entries if entry.detail},
    )
    rows_by_number = {entry.row_number: entry.row for entry in entries}

    # Pass 2: detail rows inside an expanded merge are parsed from their
    # effective values; every other row keeps its pass-1 result.
    lines: list[ParsedLine] = []
    warnings: list[ParseIssue] = []
    for entry in entries:
        if entry.summary:
            warnings.append(
                ParseIssue(
                    code="NON_DETAIL_ROW_SKIPPED",
                    message="Skipped a summary or total row after the header.",
                    row_number=entry.row_number,
                )
            )
            continue

        assert entry.line is not None
        line, line_warnings = entry.line, list(entry.warnings)
        if entry.detail and plan.affects(entry.row_number):
            effective = _raw_json(
                raw_headers,
                plan.effective_row(entry.row_number, entry.row, rows_by_number),
            )
            line, line_warnings = _parse_line(
                entry.row_number,
                entry.raw_json,
                field_columns,
                values=effective,
                merge_plan=plan,
            )
        warnings.extend(line_warnings)

        if not entry.detail:
            warnings.append(
                ParseIssue(
                    code="UNPARSEABLE_ROW_SKIPPED",
                    message="Skipped a non-empty row without recognizable detail fields.",
                    row_number=entry.row_number,
                )
            )
            continue

        lines.append(line)

    warnings.extend(
        _merged_parse_issue(issue)
        for issue in plan.crosses_destination_issues(
            {line.rowNumber: line.destinationCode for line in lines},
            MERGED_PLACEMENT,
        )
    )
    warnings.extend(_merged_parse_issue(issue) for issue in plan.limit_issues())
    return lines, warnings, plan


def _parse_line(
    row_number: int,
    raw_json: dict[str, Any],
    field_columns: dict[str, int],
    *,
    values: dict[str, Any] | None = None,
    merge_plan: MergedCellPlan | None = None,
) -> tuple[ParsedLine, list[ParseIssue]]:
    """Parse one row. ``values`` are the effective cells (FILE-UPLOAD-04 merges
    expanded); ``raw_json`` is kept on the line unchanged."""

    warnings: list[ParseIssue] = []
    if values is None:
        values = raw_json
    shared = merge_plan.shared_fields(row_number) if merge_plan else frozenset()

    cartons, cartons_warning = _number(values, field_columns, "cartons", row_number)
    if is_placeholder(_raw_field(values, field_columns, "weight")):
        weight, weight_warning = None, None
    else:
        weight, weight_warning = _number(values, field_columns, "weight", row_number)
    volume, volume_warning = _number(values, field_columns, "volumeCbm", row_number)
    warnings.extend(issue for issue in (cartons_warning, weight_warning, volume_warning) if issue)

    cartons_int = int(cartons) if cartons is not None else None
    volume_float = float(volume) if volume is not None else None
    weight_float = float(weight) if weight is not None else None
    waybill_no = _text(values, field_columns, "waybillNo")
    fba_no = _text(values, field_columns, "fbaNo")
    po_number = _text(values, field_columns, "poNumber")
    destination_code = _text(values, field_columns, "destinationCode")
    delivery_method = _text(values, field_columns, "deliveryMethod")
    note = _text(values, field_columns, "note")
    package_type = detect_package_type_from_values(
        (
            waybill_no,
            fba_no,
            po_number,
            destination_code,
            delivery_method,
            note,
            *values.values(),
        )
    )

    if destination_code is None:
        warnings.append(
            ParseIssue(
                code="MISSING_DESTINATION",
                message="Destination code is missing.",
                row_number=row_number,
                field="destinationCode",
            )
        )
    if (cartons_int is None or cartons_int == 0) and "cartons" not in shared:
        warnings.append(
            ParseIssue(
                code="MISSING_CARTONS",
                message="Cartons are missing or zero.",
                row_number=row_number,
                field="cartons",
            )
        )
    if volume_float is None:
        if "volumeCbm" not in shared:
            warnings.append(
                ParseIssue(
                    code="MISSING_VOLUME",
                    message="Volume is missing.",
                    row_number=row_number,
                    field="volumeCbm",
                )
            )
    elif cartons_int is not None and cartons_int > 0 and volume_float == 0:
        warnings.append(
            ParseIssue(
                code="ZERO_VOLUME_WITH_CARTONS",
                message=f"第{row_number}行体积为0，共{cartons_int}箱，已按0.01 CBM参与托盘计算。",
                row_number=row_number,
                field="volumeCbm",
            )
        )
        volume_float = MIN_VOLUME_CBM

    destination_code, destination_warning = _destination_with_waybill(
        destination_code=destination_code,
        waybill_no=waybill_no,
        row_number=row_number,
    )
    if destination_warning is not None:
        warnings.append(destination_warning)
    if (
        destination_code is not None
        and _uses_address_pallet_rule(destination_code)
        and package_type is None
    ):
        package_type = PACKAGE_CARTON
    courier_warning = _courier_delivery_warning(
        delivery_method=delivery_method,
        note=note,
        row_number=row_number,
    )
    if courier_warning is not None:
        warnings.append(courier_warning)

    fba = (
        normalize_fba_shipment_id(
            _raw_field(values, field_columns, FIELD_FBA_SHIPMENT_ID)
        )
        if FIELD_FBA_SHIPMENT_ID in field_columns
        else None
    )
    reference_no = normalize_reference_no(
        _raw_field(values, field_columns, FIELD_REFERENCE_NO)
    )
    field_issues = shipment_field_issues(
        destination_code=destination_code,
        fba=fba,
        reference_no=reference_no,
        reference_declared=FIELD_REFERENCE_NO in field_columns,
        weight_kg=weight_float,
        weight_declared=FIELD_WEIGHT_KG in field_columns,
        weight_invalid=weight_warning is not None,
    )
    if FIELD_WEIGHT_KG in shared:
        # The weight is the anchor row's total, not missing (FILE-UPLOAD-04).
        field_issues = [issue for issue in field_issues if issue.field != FIELD_WEIGHT_KG]
    line_shipment_warnings = shipment_warnings(row_number, field_issues)
    if merge_plan is not None:
        top_level, line_level = merge_plan.row_issues(row_number, MERGED_PLACEMENT)
        warnings.extend(_merged_parse_issue(issue) for issue in top_level)
        line_shipment_warnings = line_shipment_warnings + tuple(
            shipment_warning(issue) for issue in line_level
        )

    return (
        ParsedLine(
            rowNumber=row_number,
            waybillNo=waybill_no,
            fbaNo=fba_no,
            poNumber=po_number,
            cartons=cartons_int,
            weight=weight_float,
            volumeCbm=volume_float,
            destinationCode=destination_code,
            packageType=package_type,
            deliveryMethod=delivery_method,
            note=note,
            raw_json=raw_json,
            fbaShipmentId=fba.value if fba is not None else None,
            referenceNo=reference_no,
            weightKg=weight_float,
            shipmentWarnings=line_shipment_warnings,
        ),
        warnings,
    )


def _destination_summaries(lines: list[ParsedLine]) -> list[DestinationSummary]:
    grouped: dict[tuple[str, str | None], dict[str, Decimal | int]] = {}

    for line in lines:
        destination = line.destinationCode or ""
        package_type = line.packageType or PACKAGE_CARTON
        key = (destination, package_type)
        if key not in grouped:
            grouped[key] = {
                "totalCartons": 0,
                "totalVolumeCbm": Decimal("0"),
                "lineCount": 0,
            }

        grouped[key]["totalCartons"] += line.cartons or 0
        grouped[key]["totalVolumeCbm"] += Decimal(str(line.volumeCbm or 0))
        grouped[key]["lineCount"] += 1

    return [
        DestinationSummary(
            destinationCode=destination,
            packageType=package_type,
            totalCartons=int(values["totalCartons"]),
            totalVolumeCbm=float(values["totalVolumeCbm"]),
            lineCount=int(values["lineCount"]),
        )
        for (destination, package_type), values in sorted(grouped.items())
    ]


def _extract_container_text(workbook: Any) -> str | None:
    """Return the raw text of the first container number next to a container label.

    The number/marker rule itself lives in ``container_identity``.
    """

    for sheet_name in workbook.sheetnames:
        worksheet = workbook[sheet_name]
        for row in worksheet.iter_rows(max_row=20, values_only=True):
            cells = [_cell_text(value) for value in row]
            for index, cell in enumerate(cells):
                if "柜号" not in cell and "CONTAINER" not in cell.upper():
                    continue

                if find_container_token(cell) is not None:
                    return cell

                for neighbor in cells[index + 1 : index + 3]:
                    if find_container_token(neighbor) is not None:
                        return neighbor

    return None


def _field_columns(headers: tuple[str, ...]) -> dict[str, int]:
    normalized_headers = {_normalize_header(header): index for index, header in enumerate(headers)}
    result: dict[str, int] = {}

    for field_name, aliases in FIELD_ALIASES.items():
        for alias in aliases:
            index = normalized_headers.get(_normalize_header(alias))
            if index is not None:
                result[field_name] = index
                break

    return result


def _raw_json(headers: tuple[str, ...], row: tuple[Any, ...]) -> dict[str, Any]:
    width = max(len(headers), len(row))
    result: dict[str, Any] = {}

    for index in range(width):
        header = headers[index] if index < len(headers) else f"column_{index + 1}"
        value = row[index] if index < len(row) else None
        result[header] = _json_value(value)

    return result


def _unique_headers(header_values: tuple[Any, ...]) -> tuple[str, ...]:
    counts: dict[str, int] = {}
    headers: list[str] = []

    for index, value in enumerate(header_values, start=1):
        header = _cell_text(value) or f"column_{index}"
        count = counts.get(header, 0) + 1
        counts[header] = count
        headers.append(header if count == 1 else f"{header}__{count}")

    return tuple(headers)


def _number(
    raw_json: dict[str, Any],
    field_columns: dict[str, int],
    field_name: str,
    row_number: int,
) -> tuple[Decimal | None, ParseIssue | None]:
    value = _raw_field(raw_json, field_columns, field_name)
    if value in (None, ""):
        return None, None

    try:
        return Decimal(str(value).replace(",", "").strip()), None
    except (InvalidOperation, ValueError):
        return (
            None,
            ParseIssue(
                code="INVALID_NUMBER",
                message=f"Could not parse numeric field {field_name}: {value}",
                row_number=row_number,
                field=field_name,
            ),
        )


def _destination_with_waybill(
    *,
    destination_code: str | None,
    waybill_no: str | None,
    row_number: int,
) -> tuple[str | None, ParseIssue | None]:
    if destination_code is None or not _needs_waybill_destination_suffix(
        destination_code
    ):
        return destination_code, None

    if waybill_no is None:
        return (
            destination_code,
            ParseIssue(
                code="MISSING_WAYBILL_FOR_ADDRESS_DESTINATION",
                message="Commercial or private address destination requires a waybill number.",
                row_number=row_number,
                field="waybillNo",
            ),
        )

    if waybill_no in destination_code:
        return destination_code, None

    return f"{destination_code} / {waybill_no}", None


def _is_address_destination(destination_code: str) -> bool:
    return _needs_waybill_destination_suffix(destination_code)


def _needs_waybill_destination_suffix(destination_code: str) -> bool:
    normalized = _normalize_address_destination(destination_code)
    return any(
        term in normalized
        for term in (
            "PRIVATE",
            "PRIVATEADDRESS",
            "COMMERCIAL",
            "COMMERCIALADDRESS",
            "BUSINESSADDRESS",
            "私人",
            "私人地址",
            "商业",
            "商业地址",
            "商業",
            "商業地址",
        )
    )


def _uses_address_pallet_rule(destination_code: str) -> bool:
    normalized = _normalize_address_destination(destination_code)
    return _needs_waybill_destination_suffix(destination_code) or any(
        _normalize_address_destination(term) in normalized
        for term in COURIER_CARRIER_TERMS
    )


def _courier_delivery_warning(
    *,
    delivery_method: str | None,
    note: str | None,
    row_number: int,
) -> ParseIssue | None:
    text = " ".join(value for value in (delivery_method, note) if value).upper()
    normalized = re.sub(r"[\s/_-]+", "", text)
    if not text:
        return None

    is_courier_delivery = any(
        term in text or term in normalized for term in COURIER_DELIVERY_TERMS
    )
    has_carrier = any(
        term in text or term in normalized for term in COURIER_CARRIER_TERMS
    )
    if not is_courier_delivery or has_carrier:
        return None

    return ParseIssue(
        code="COURIER_DELIVERY_METHOD_MISSING_CARRIER",
        message=(
            "Courier delivery is requested, but the delivery method or note does "
            "not specify a carrier such as UPS, Purolator, FedEx, Canpar, DHL, "
            "or Canada Post."
        ),
        row_number=row_number,
        field="deliveryMethod",
    )


def _text(raw_json: dict[str, Any], field_columns: dict[str, int], field_name: str) -> str | None:
    value = _raw_field(raw_json, field_columns, field_name)
    text = _cell_text(value)
    if text in {"", "/"}:
        return None
    return text


def _raw_field(raw_json: dict[str, Any], field_columns: dict[str, int], field_name: str) -> Any:
    index = field_columns.get(field_name)
    if index is None:
        return None

    key = tuple(raw_json.keys())[index]
    return raw_json[key]


def _has_detail_signal(line: ParsedLine) -> bool:
    return any(
        value is not None
        for value in (
            line.waybillNo,
            line.fbaNo,
            line.poNumber,
            line.destinationCode,
            line.deliveryMethod,
            line.note,
            line.cartons,
            line.volumeCbm,
        )
    )


def _is_summary_row(raw_json: dict[str, Any]) -> bool:
    values = [_cell_text(value).upper() for value in raw_json.values()]
    if any(value in SUMMARY_MARKERS for value in values):
        return True

    text_values = [value for value in values if value and not _looks_numeric(value)]
    numeric_values = [value for value in values if _looks_numeric(value)]
    return not text_values and len(numeric_values) >= 2


def _is_empty_row(row: tuple[Any, ...]) -> bool:
    return all(_cell_text(value) == "" for value in row)


def _cell_text(value: Any) -> str:
    if value is None:
        return ""
    return str(value).strip()


def _json_value(value: Any) -> Any:
    if isinstance(value, datetime | date):
        return value.isoformat()
    if isinstance(value, Decimal):
        return float(value)
    return value


def _normalize_header(value: str) -> str:
    text = value.replace("＃", "#").replace("：", ":")
    text = text.replace("³", "3")
    return re.sub(r"\s+", "", text).upper()


def _normalize_address_destination(value: str) -> str:
    return re.sub(r"[\s/_-]+", "", value.upper())


def _looks_numeric(value: str) -> bool:
    try:
        Decimal(value.replace(",", ""))
    except InvalidOperation:
        return False
    return True


def _empty_error_result(
    *,
    path: Path,
    detection_format: FormatType,
    confidence: float,
    metadata: dict[str, Any],
    issue: ParseIssue,
) -> UnloadingPlanParseResult:
    metadata["sourceFile"] = str(path)
    return UnloadingPlanParseResult(
        containerNo=None,
        formatType=detection_format,
        confidence=confidence,
        parserVersion=PARSER_VERSION,
        lines=(),
        destinationSummaries=(),
        warnings=(),
        errors=(issue,),
        rawMetadata=metadata,
    )


def _merged_parse_issue(issue: MergedIssue) -> MergedCellParseIssue:
    return MergedCellParseIssue(
        code=issue.code,
        message=issue.message,
        row_number=issue.row_number,
        field=issue.field,
        merged_first_row=issue.first_row,
        merged_last_row=issue.last_row,
    )


def _source_issue_warnings(issues: tuple[SourceIssue, ...]) -> tuple[ParseIssue, ...]:
    return tuple(
        ParseIssue(
            code=issue.code,
            message=f"{issue.sheet}!{issue.cell}",
            row_number=issue.row,
            field=issue.cell,
        )
        for issue in issues
    )

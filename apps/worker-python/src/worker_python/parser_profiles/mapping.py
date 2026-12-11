from __future__ import annotations

import re
import time
from collections import OrderedDict
from dataclasses import dataclass
from decimal import Decimal, InvalidOperation
from pathlib import Path
from typing import Any

import regex as bounded_regex  # type: ignore[import-untyped]
from openpyxl.utils import get_column_letter  # type: ignore[import-untyped]

from worker_python.imports import compute_sha256
from worker_python.pallets.rules import detect_package_type_from_values
from worker_python.parser.container_identity import (
    ContainerIdentity,
    find_container_token,
    resolve_container_identity,
)
from worker_python.parser.shipment_fields import (
    FIELD_FBA_SHIPMENT_ID,
    FIELD_REFERENCE_NO,
    FIELD_WEIGHT_KG,
    is_placeholder,
    normalize_fba_shipment_id,
    normalize_reference_no,
    shipment_field_issues,
)
from worker_python.parser.workbook_source import open_source_workbook
from worker_python.parser_profiles.contracts import (
    FINGERPRINT_ALGORITHM_VERSION,
    BlankOperation,
    CaseOperation,
    CoalesceOperation,
    ColumnSource,
    ConcatenateOperation,
    ConstantSource,
    ContractIssue,
    DivideOperation,
    FieldMapping,
    FieldProvenance,
    IncludePredicate,
    InspectionLimits,
    LookupOperation,
    MappingDefinition,
    MultiplyOperation,
    ParseDecimalOperation,
    ParseIntegerOperation,
    ProfileDestinationSummary,
    ProfileParseResult,
    ProfileParsedLine,
    ShipmentWarning,
    RegexExtractOperation,
    SkipBlankPredicate,
    SourceReference,
    StopPredicate,
    TrimOperation,
    UnitConversionOperation,
    SkipSummaryPredicate,
    SkipUnlabeledTotalPredicate,
    AnyMappingDefinition,
    MappingDefinitionV2,
    WorkbookInspectionError,
    validate_mapping_definition,
    json_value,
)
from worker_python.parser_profiles.inspection import inspect_workbook
from worker_python.parser_profiles.normalization import normalize_header as _normalize


MIN_VOLUME_CBM = 0.01
MAX_REGEX_INPUT_LENGTH = 10_000
MAX_REGEX_OPERATIONS = 1_000
MAX_REGEX_TOTAL_SECONDS = 2.0


class RegexBudgetExceeded(RuntimeError):
    pass


class RegexInputLimitExceeded(RuntimeError):
    pass


@dataclass
class RegexExecutionBudget:
    remaining_operations: int
    deadline: float

    def next_timeout(self) -> float:
        remaining_seconds = self.deadline - time.monotonic()
        if self.remaining_operations <= 0 or remaining_seconds <= 0:
            raise RegexBudgetExceeded
        self.remaining_operations -= 1
        return min(0.05, remaining_seconds)


def execute_mapping(
    path: Path,
    definition: AnyMappingDefinition | dict[str, Any],
    *,
    replay_input_hash: str,
    limits: InspectionLimits | None = None,
    original_filename: str | None = None,
) -> ProfileParseResult:
    """Run a validated mapping. ``original_filename`` is the user's upload name;
    the container rule reads it instead of the storage name (FILE-UPLOAD-03)."""

    resolved_definition = (
        definition
        if isinstance(definition, MappingDefinition | MappingDefinitionV2)
        else validate_mapping_definition(definition)
    )
    path = Path(path)
    limits = limits or InspectionLimits()
    filename = original_filename or path.name
    if isinstance(resolved_definition, MappingDefinitionV2):
        return _execute_mapping_v2(
            path,
            resolved_definition,
            replay_input_hash=replay_input_hash,
            limits=limits,
            filename=filename,
        )
    parsed_definition = resolved_definition
    errors: list[ContractIssue] = []
    warnings: list[ContractIssue] = []
    regex_budget = RegexExecutionBudget(
        remaining_operations=MAX_REGEX_OPERATIONS,
        deadline=time.monotonic() + MAX_REGEX_TOTAL_SECONDS,
    )

    try:
        inspection = inspect_workbook(path, limits=limits)
    except WorkbookInspectionError as exc:
        return _empty_result(
            parsed_definition,
            replay_input_hash,
            path,
            exc.issues[0],
        )

    try:
        # .xls (FILE-UPLOAD-02) has one normalized workbook for both views.
        workbook = open_source_workbook(
            path, read_only=True, data_only=True, keep_links=False
        ).workbook
        formula_workbook = open_source_workbook(
            path, read_only=True, data_only=False, keep_links=False
        ).workbook
    except Exception:
        return _empty_result(
            parsed_definition,
            replay_input_hash,
            path,
            ContractIssue(code="MAPPING_WORKBOOK_READ_FAILED", path="workbook"),
        )

    try:
        sheet_name = _sheet_name(workbook.sheetnames, parsed_definition)
        if sheet_name is None:
            return _empty_result(
                parsed_definition,
                replay_input_hash,
                path,
                ContractIssue(code="MAPPING_SHEET_NOT_FOUND", path="sheet"),
            )
        worksheet = workbook[sheet_name]
        formula_worksheet = formula_workbook[sheet_name]
        worksheet_max_row = int(worksheet.max_row or 0)
        worksheet_max_column = int(worksheet.max_column or 0)
        inspected_sheet = next(
            (sheet for sheet in inspection.sheets if sheet.name == sheet_name),
            None,
        )
        if inspected_sheet is None:
            return _empty_result(
                parsed_definition,
                replay_input_hash,
                path,
                ContractIssue(code="MAPPING_SHEET_LIMIT_EXCEEDED", path="sheet"),
            )
        if worksheet_max_column > limits.maxColumnsPerSheet:
            return _empty_result(
                parsed_definition,
                replay_input_hash,
                path,
                ContractIssue(
                    code="MAPPING_COLUMN_LIMIT_EXCEEDED",
                    path="limits.maxColumnsPerSheet",
                    params={
                        "observed": worksheet_max_column,
                        "limit": limits.maxColumnsPerSheet,
                    },
                ),
            )
        if worksheet_max_row and parsed_definition.header.row > worksheet_max_row:
            return _empty_result(
                parsed_definition,
                replay_input_hash,
                path,
                ContractIssue(code="MAPPING_HEADER_NOT_FOUND", path="header.row"),
            )

        headers, columns = _headers(
            worksheet,
            start_row=parsed_definition.header.row,
            row_count=parsed_definition.header.rowCount,
        )
        required_headers = _required_column_headers(parsed_definition)
        missing_headers = sorted(
            header for header in required_headers if _normalize(header) not in columns
        )
        if missing_headers:
            errors.extend(
                ContractIssue(
                    code="MAPPING_SOURCE_COLUMN_NOT_FOUND",
                    path="fields",
                    rawValue=header,
                )
                for header in missing_headers
            )

        container_no: str | None = None
        metadata_values: dict[str, str | None] = {
            "company": None,
            "poNumber": None,
            "customer": None,
            "clearOrderNo": None,
        }
        workbook_provenance: dict[str, FieldProvenance] = {}
        if parsed_definition.container is not None:
            container_no, provenance, field_issues = _map_field(
                "containerNo",
                parsed_definition.container,
                worksheet=worksheet,
                formula_worksheet=formula_worksheet,
                row_number=None,
                columns=columns,
                sheet_name=sheet_name,
                row_values=None,
                formula_cells=None,
                regex_budget=regex_budget,
            )
            errors.extend(field_issues)
            workbook_provenance["containerNo"] = provenance
            container_no = _optional_text(container_no)

        for field_name, field_mapping in parsed_definition.metadataFields.items():
            value, provenance, field_issues = _map_field(
                field_name,
                field_mapping,
                worksheet=worksheet,
                formula_worksheet=formula_worksheet,
                row_number=None,
                columns=columns,
                sheet_name=sheet_name,
                row_values=None,
                formula_cells=None,
                regex_budget=regex_budget,
            )
            errors.extend(field_issues)
            workbook_provenance[field_name] = provenance
            metadata_values[field_name] = _optional_text(value)

        identity = _container_identity(
            container_no, filename, workbook_provenance, warnings
        )
        container_no = identity.containerNo

        if container_no is None:
            errors.append(
                ContractIssue(
                    code="MISSING_CONTAINER_NO",
                    path="container",
                    field="containerNo",
                )
            )

        lines: list[ProfileParsedLine] = []
        max_end = (
            parsed_definition.dataRange.startRow
            + parsed_definition.dataRange.maxRows
            - 1
        )
        if parsed_definition.dataRange.endRow is not None:
            max_end = min(max_end, parsed_definition.dataRange.endRow)
        observed_max_row = worksheet_max_row
        if observed_max_row > max_end and parsed_definition.dataRange.endRow is None:
            warnings.append(
                ContractIssue(
                    code="MAPPING_ROW_LIMIT_EXCEEDED",
                    path="dataRange.maxRows",
                    params={"observed": observed_max_row, "limitEndRow": max_end},
                )
            )

        iteration_end = min(max_end, observed_max_row) if observed_max_row else max_end
        iteration_count = max(
            iteration_end - parsed_definition.dataRange.startRow + 1, 0
        )
        if iteration_count > limits.maxRowsPerSheet:
            return _empty_result(
                parsed_definition,
                replay_input_hash,
                path,
                ContractIssue(
                    code="MAPPING_ROW_BUDGET_EXCEEDED",
                    path="limits.maxRowsPerSheet",
                    params={
                        "observed": iteration_count,
                        "limit": limits.maxRowsPerSheet,
                    },
                ),
            )
        required_cells = iteration_count * worksheet_max_column
        if required_cells > limits.maxCells:
            return _empty_result(
                parsed_definition,
                replay_input_hash,
                path,
                ContractIssue(
                    code="MAPPING_CELL_LIMIT_EXCEEDED",
                    path="limits.maxCells",
                    params={"observed": required_cells, "limit": limits.maxCells},
                ),
            )
        lines = _map_rows(
            parsed_definition,
            worksheet=worksheet,
            formula_worksheet=formula_worksheet,
            sheet_name=sheet_name,
            headers=headers,
            columns=columns,
            required_headers=required_headers,
            start_row=parsed_definition.dataRange.startRow,
            end_row=iteration_end,
            regex_budget=regex_budget,
            errors=errors,
            warnings=warnings,
        )
    finally:
        workbook.close()
        formula_workbook.close()

    if parsed_definition.formatType == "BESTAR_RECEIVING":
        warnings.append(
            ContractIssue(
                code="NEED_MANUAL_DESTINATION",
                path="destinationSummaries",
                field="destinationCode",
            )
        )

    return ProfileParseResult(
        containerNo=container_no,
        consolidated=identity.consolidated,
        consolidatedSource=identity.consolidatedSource,
        company=metadata_values["company"],
        poNumber=metadata_values["poNumber"],
        customer=metadata_values["customer"],
        clearOrderNo=metadata_values["clearOrderNo"],
        formatType=parsed_definition.formatType,
        confidence=1.0 if not errors else 0.0,
        lines=tuple(lines),
        destinationSummaries=_destination_summaries(
            lines, parsed_definition.groupBy, parsed_definition.formatType
        ),
        warnings=tuple(_deduplicate_issues(warnings)),
        errors=tuple(_deduplicate_issues(errors)),
        rawMetadata=_metadata(
            parsed_definition, path, replay_input_hash, sheet_name, limits
        ),
        provenance=workbook_provenance,
    )


def _container_identity(
    mapped_value: str | None,
    filename: str,
    provenance: dict[str, FieldProvenance],
    warnings: list[ContractIssue],
) -> ContainerIdentity:
    """Apply the shared container rule to a mapped value and the upload name."""

    if mapped_value is not None and find_container_token(mapped_value) is None:
        # A mapped value that is not a container number stays as mapped (v1
        # behaviour); the file name is not consulted for it.
        return ContainerIdentity(
            containerNo=mapped_value,
            containerSource="content",
            consolidated=False,
            consolidatedSource=None,
            issues=(),
        )
    identity = resolve_container_identity(mapped_value, filename)
    if identity.containerSource == "filename":
        provenance["containerNo"] = FieldProvenance(
            field="containerNo",
            sourceRefs=(
                SourceReference(
                    sheet="<filename>",
                    row=None,
                    column=None,
                    cell=None,
                    rawValue=filename,
                ),
            ),
            transformChain=("filename_container_fallback",),
        )
    warnings.extend(
        ContractIssue(code=issue.code, path="container", field="containerNo")
        for issue in identity.issues
    )
    return identity


def _selected_sheet_names(workbook: Any, definition: MappingDefinitionV2) -> list[str] | None:
    if definition.sheets.mode == "all_visible":
        return [
            name
            for name in workbook.sheetnames
            if getattr(workbook[name], "sheet_state", "visible") == "visible"
        ]
    if any(name not in workbook.sheetnames for name in definition.sheets.names):
        return None
    # Workbook order, so the concatenation does not depend on how names were listed.
    return [name for name in workbook.sheetnames if name in definition.sheets.names]


def _execute_mapping_v2(
    path: Path,
    definition: MappingDefinitionV2,
    *,
    replay_input_hash: str,
    limits: InspectionLimits,
    filename: str,
) -> ProfileParseResult:
    errors: list[ContractIssue] = []
    warnings: list[ContractIssue] = []
    regex_budget = RegexExecutionBudget(
        remaining_operations=MAX_REGEX_OPERATIONS,
        deadline=time.monotonic() + MAX_REGEX_TOTAL_SECONDS,
    )

    def fail(issue: ContractIssue) -> ProfileParseResult:
        return _empty_result(definition, replay_input_hash, path, issue)

    try:
        inspect_workbook(path, limits=limits)
    except WorkbookInspectionError as exc:
        return fail(exc.issues[0])
    try:
        workbook = open_source_workbook(
            path, read_only=True, data_only=True, keep_links=False
        ).workbook
        formula_workbook = open_source_workbook(
            path, read_only=True, data_only=False, keep_links=False
        ).workbook
    except Exception:
        return fail(ContractIssue(code="MAPPING_WORKBOOK_READ_FAILED", path="workbook"))

    lines: list[ProfileParsedLine] = []
    summary_records: list[dict[str, Any]] = []
    sheet_row_offsets: dict[str, int] = {}
    container_values: list[tuple[str, str]] = []
    metadata_values: dict[str, str | None] = {
        "company": None,
        "poNumber": None,
        "customer": None,
        "clearOrderNo": None,
    }
    workbook_provenance: dict[str, FieldProvenance] = {}
    required_headers = _required_column_headers(definition)
    try:
        sheet_names = _selected_sheet_names(workbook, definition)
        if not sheet_names:
            return fail(ContractIssue(code="MAPPING_SHEET_NOT_FOUND", path="sheets"))
        if len(sheet_names) > limits.maxSheets:
            return fail(ContractIssue(code="MAPPING_SHEET_LIMIT_EXCEEDED", path="sheets"))

        reference_columns: dict[str, int] | None = None
        row_offset = 0
        for sheet_index, sheet_name in enumerate(sheet_names):
            worksheet = workbook[sheet_name]
            formula_worksheet = formula_workbook[sheet_name]
            max_row = int(worksheet.max_row or 0)
            max_column = int(worksheet.max_column or 0)
            if max_column > limits.maxColumnsPerSheet:
                return fail(
                    ContractIssue(
                        code="MAPPING_COLUMN_LIMIT_EXCEEDED",
                        path="limits.maxColumnsPerSheet",
                        params={
                            "sheet": sheet_name,
                            "observed": max_column,
                            "limit": limits.maxColumnsPerSheet,
                        },
                    )
                )
            if max_row and definition.header.row > max_row:
                return fail(
                    ContractIssue(
                        code="MAPPING_SHEET_HEADER_MISMATCH",
                        path=f"sheets.{sheet_index}",
                        params={"sheet": sheet_name, "headers": []},
                    )
                )
            headers, columns = _headers(
                worksheet,
                start_row=definition.header.row,
                row_count=definition.header.rowCount,
            )
            sheet_columns = {
                header: columns.get(_normalize(header)) for header in required_headers
            }
            if reference_columns is None:
                missing = sorted(
                    header for header, column in sheet_columns.items() if column is None
                )
                if missing:
                    errors.extend(
                        ContractIssue(
                            code="MAPPING_SOURCE_COLUMN_NOT_FOUND",
                            path="fields",
                            rawValue=header,
                        )
                        for header in missing
                    )
                reference_columns = {
                    header: column
                    for header, column in sheet_columns.items()
                    if column is not None
                }
            else:
                differing = sorted(
                    header
                    for header, column in sheet_columns.items()
                    if column != reference_columns.get(header)
                )
                if differing:
                    # Every sheet must share the mapped header; never skip a sheet.
                    return fail(
                        ContractIssue(
                            code="MAPPING_SHEET_HEADER_MISMATCH",
                            path=f"sheets.{sheet_index}",
                            params={"sheet": sheet_name, "headers": differing},
                        )
                    )

            if definition.container is not None:
                value, provenance, field_issues = _map_field(
                    "containerNo",
                    definition.container,
                    worksheet=worksheet,
                    formula_worksheet=formula_worksheet,
                    row_number=None,
                    columns=columns,
                    sheet_name=sheet_name,
                    row_values=None,
                    formula_cells=None,
                    regex_budget=regex_budget,
                )
                errors.extend(field_issues)
                text = _optional_text(value)
                if text is not None:
                    container_values.append((sheet_name, text))
                    workbook_provenance.setdefault("containerNo", provenance)
            if sheet_index == 0:
                for field_name, field_mapping in definition.metadataFields.items():
                    value, provenance, field_issues = _map_field(
                        field_name,
                        field_mapping,
                        worksheet=worksheet,
                        formula_worksheet=formula_worksheet,
                        row_number=None,
                        columns=columns,
                        sheet_name=sheet_name,
                        row_values=None,
                        formula_cells=None,
                        regex_budget=regex_budget,
                    )
                    errors.extend(field_issues)
                    workbook_provenance[field_name] = provenance
                    metadata_values[field_name] = _optional_text(value)

            max_end = definition.dataRange.startRow + definition.dataRange.maxRows - 1
            if definition.dataRange.endRow is not None:
                max_end = min(max_end, definition.dataRange.endRow)
            if max_row > max_end and definition.dataRange.endRow is None:
                warnings.append(
                    ContractIssue(
                        code="MAPPING_ROW_LIMIT_EXCEEDED",
                        path="dataRange.maxRows",
                        params={
                            "sheet": sheet_name,
                            "observed": max_row,
                            "limitEndRow": max_end,
                        },
                    )
                )
            iteration_end = min(max_end, max_row) if max_row else max_end
            iteration_count = max(iteration_end - definition.dataRange.startRow + 1, 0)
            if iteration_count > limits.maxRowsPerSheet:
                return fail(
                    ContractIssue(
                        code="MAPPING_ROW_BUDGET_EXCEEDED",
                        path="limits.maxRowsPerSheet",
                        params={
                            "sheet": sheet_name,
                            "observed": iteration_count,
                            "limit": limits.maxRowsPerSheet,
                        },
                    )
                )
            if iteration_count * max_column > limits.maxCells:
                return fail(
                    ContractIssue(
                        code="MAPPING_CELL_LIMIT_EXCEEDED",
                        path="limits.maxCells",
                        params={
                            "sheet": sheet_name,
                            "observed": iteration_count * max_column,
                            "limit": limits.maxCells,
                        },
                    )
                )

            sheet_row_offsets[sheet_name] = row_offset
            lines.extend(
                _map_rows(
                    definition,
                    worksheet=worksheet,
                    formula_worksheet=formula_worksheet,
                    sheet_name=sheet_name,
                    headers=headers,
                    columns=columns,
                    required_headers=required_headers,
                    start_row=definition.dataRange.startRow,
                    end_row=iteration_end,
                    regex_budget=regex_budget,
                    errors=errors,
                    warnings=warnings,
                    row_offset=row_offset,
                    summary_records=summary_records,
                )
            )
            row_offset += max(max_row, iteration_end)
    finally:
        workbook.close()
        formula_workbook.close()

    container_text: str | None = container_values[0][1] if container_values else None
    distinct_numbers = {
        token.system_number if token is not None else text
        for _, text in container_values
        for token in (find_container_token(text),)
    }
    if len(distinct_numbers) > 1:
        errors.append(
            ContractIssue(
                code="MAPPING_CONTAINER_CONFLICT",
                path="container",
                field="containerNo",
                params={"sheets": [sheet for sheet, _ in container_values]},
            )
        )
        container_text = None
        identity = ContainerIdentity(
            containerNo=None,
            containerSource=None,
            consolidated=False,
            consolidatedSource=None,
            issues=(),
        )
    else:
        # A B on any sheet counts as a content marker for the shared rule.
        marked = next(
            (
                text
                for _, text in container_values
                if (token := find_container_token(text)) is not None
                and token.consolidated
            ),
            container_text,
        )
        identity = _container_identity(
            marked, filename, workbook_provenance, warnings
        )
    if identity.containerNo is None:
        errors.append(
            ContractIssue(code="MISSING_CONTAINER_NO", path="container", field="containerNo")
        )
    if definition.formatType == "BESTAR_RECEIVING":
        warnings.append(
            ContractIssue(
                code="NEED_MANUAL_DESTINATION",
                path="destinationSummaries",
                field="destinationCode",
            )
        )

    raw_metadata = _metadata(
        definition, path, replay_input_hash, sheet_names[0], limits
    )
    raw_metadata.update(
        {
            "sourceSheets": list(sheet_names),
            "sheetRowOffsets": sheet_row_offsets,
            "summaryRows": summary_records,
        }
    )
    return ProfileParseResult(
        containerNo=identity.containerNo,
        consolidated=identity.consolidated,
        consolidatedSource=identity.consolidatedSource,
        company=metadata_values["company"],
        poNumber=metadata_values["poNumber"],
        customer=metadata_values["customer"],
        clearOrderNo=metadata_values["clearOrderNo"],
        formatType=definition.formatType,
        confidence=1.0 if not errors else 0.0,
        lines=tuple(lines),
        destinationSummaries=_destination_summaries(
            lines, definition.groupBy, definition.formatType
        ),
        warnings=tuple(_deduplicate_issues(warnings)),
        errors=tuple(_deduplicate_issues(errors)),
        rawMetadata=raw_metadata,
        provenance=workbook_provenance,
    )


def _map_rows(
    definition: AnyMappingDefinition,
    *,
    worksheet: Any,
    formula_worksheet: Any,
    sheet_name: str,
    headers: tuple[str, ...],
    columns: dict[str, int],
    required_headers: set[str],
    start_row: int,
    end_row: int,
    regex_budget: RegexExecutionBudget,
    errors: list[ContractIssue],
    warnings: list[ContractIssue],
    row_offset: int = 0,
    summary_records: list[dict[str, Any]] | None = None,
) -> list[ProfileParsedLine]:
    """Map the data rows of one sheet.

    ``row_offset`` keeps line numbers unique when several sheets are
    concatenated (v2); the real sheet row stays in the field provenance.
    """

    lines: list[ProfileParsedLine] = []
    total_predicate = next(
        (
            predicate
            for predicate in definition.rowPredicates
            if isinstance(predicate, SkipUnlabeledTotalPredicate)
        ),
        None,
    )
    rows = list(
        zip(
            worksheet.iter_rows(min_row=start_row, max_row=end_row, values_only=True),
            formula_worksheet.iter_rows(
                min_row=start_row, max_row=end_row, values_only=False
            ),
            strict=True,
        )
    )
    last_non_empty_row = max(
        (
            row_number
            for row_number, (row, _) in enumerate(rows, start=start_row)
            if any(value not in (None, "") for value in row)
        ),
        default=None,
    )
    detail_totals: dict[str, Decimal] = {}
    for row_number, (row, formula_row) in enumerate(rows, start=start_row):
        raw_json = _raw_json(headers, row)
        errors.extend(
            _row_formula_issues(
                required_headers,
                row_number=row_number,
                columns=columns,
                row_values=row,
                formula_cells=formula_row,
                sheet_name=sheet_name,
            )
        )
        if all(value in (None, "") for value in raw_json.values()):
            continue
        if total_predicate is not None and _is_unlabeled_total(
            total_predicate,
            raw_json,
            columns=columns,
            row_number=row_number,
            sheet_name=sheet_name,
            detail_totals=detail_totals,
            is_last_row=row_number == last_non_empty_row,
            warnings=warnings,
            summary_records=summary_records,
        ):
            continue
        action, predicate_issues = _predicate_action(
            definition,
            raw_json,
            row_number=row_number,
            columns=columns,
            worksheet=worksheet,
            formula_worksheet=formula_worksheet,
            sheet_name=sheet_name,
            row_values=row,
            formula_cells=formula_row,
            regex_budget=regex_budget,
        )
        errors.extend(predicate_issues)
        if action == "stop":
            break
        if action == "skip":
            continue

        values: dict[str, Any] = {}
        provenance_by_field: dict[str, FieldProvenance] = {}
        row_errors: list[ContractIssue] = []
        for field_name, field_mapping in definition.fields.items():
            value, provenance, field_issues = _map_field(
                field_name,
                field_mapping,
                worksheet=worksheet,
                formula_worksheet=formula_worksheet,
                row_number=row_number,
                columns=columns,
                sheet_name=sheet_name,
                row_values=row,
                formula_cells=formula_row,
                regex_budget=regex_budget,
            )
            values[field_name] = value
            provenance_by_field[field_name] = provenance
            row_errors.extend(field_issues)
        errors.extend(row_errors)

        line_number = row_number + row_offset
        values = _canonicalize_values(values, raw_json)
        row_warnings = _canonical_warnings(values, line_number, definition.formatType)
        warnings.extend(row_warnings)
        if values.get("volumeCbm") == 0 and _as_int(values.get("cartons")) not in (
            None,
            0,
        ):
            values["volumeCbm"] = MIN_VOLUME_CBM

        if not _has_detail_signal(values):
            continue
        if total_predicate is not None:
            _add_detail_totals(total_predicate, raw_json, columns, detail_totals)
        shipment_values = _shipment_values(
            values,
            declared=set(definition.fields),
            row_number=line_number,
        )
        lines.append(
            ProfileParsedLine(
                rowNumber=line_number,
                waybillNo=_optional_text(values.get("waybillNo")),
                fbaNo=_optional_text(values.get("fbaNo")),
                poNumber=_optional_text(values.get("poNumber")),
                itemNo=_optional_text(values.get("itemNo")),
                description=_optional_text(values.get("description")),
                cartons=_as_int(values.get("cartons")),
                weight=_as_float(values.get("weight")),
                volumeCbm=_as_float(values.get("volumeCbm")),
                destinationCode=_optional_text(values.get("destinationCode")),
                packageType=_optional_text(values.get("packageType")),
                deliveryMethod=_optional_text(values.get("deliveryMethod")),
                note=_optional_text(values.get("note")),
                totalSkidCount=_as_int(values.get("totalSkidCount")),
                fbaShipmentId=shipment_values["fbaShipmentId"],
                referenceNo=shipment_values["referenceNo"],
                weightKg=shipment_values["weightKg"],
                shipmentWarnings=shipment_values["shipmentWarnings"],
                raw_json=raw_json,
                provenance=provenance_by_field,
            )
        )
    return lines


def _numeric_cell(value: Any) -> Decimal | None:
    if value in (None, "") or isinstance(value, bool):
        return None
    try:
        return Decimal(str(value).replace(",", "").strip())
    except InvalidOperation:
        return None


def _is_unlabeled_total(
    predicate: SkipUnlabeledTotalPredicate,
    raw_json: dict[str, Any],
    *,
    columns: dict[str, int],
    row_number: int,
    sheet_name: str,
    detail_totals: dict[str, Decimal],
    is_last_row: bool,
    warnings: list[ContractIssue],
    summary_records: list[dict[str, Any]] | None,
) -> bool:
    """Decide whether a numbers-only row is a sheet total and record the check."""

    identity_values = [
        raw_json.get(_raw_key(raw_json, columns, header))
        for header in predicate.identityHeaders
    ]
    if any(value not in (None, "") for value in identity_values):
        return False
    total_keys = {
        _raw_key(raw_json, columns, header) for header in predicate.totalHeaders
    }
    if any(
        value not in (None, "")
        for key, value in raw_json.items()
        if key not in total_keys
    ):
        return False
    row_totals = {
        header: _numeric_cell(raw_json.get(_raw_key(raw_json, columns, header)))
        for header in predicate.totalHeaders
    }
    if any(value is None for value in row_totals.values()):
        return False

    comparisons = [
        {
            "header": header,
            "rowValue": float(row_value),
            "detailSum": float(detail_totals.get(header, Decimal(0))),
            "matched": abs(row_value - detail_totals.get(header, Decimal(0)))
            <= predicate.tolerance,
        }
        for header, row_value in row_totals.items()
        if row_value is not None
    ]
    matched = all(item["matched"] for item in comparisons)
    if not matched and not is_last_row:
        # Not a total of the rows above: keep it as a detail row.
        return False
    if summary_records is not None:
        summary_records.append(
            {
                "sheet": sheet_name,
                "row": row_number,
                "matched": matched,
                "totals": comparisons,
            }
        )
    if not matched:
        warnings.append(
            ContractIssue(
                code="SUMMARY_ROW_TOTAL_MISMATCH",
                path=f"sheets.{sheet_name}",
                row=row_number,
                params={
                    "sheet": sheet_name,
                    "headers": [
                        item["header"] for item in comparisons if not item["matched"]
                    ],
                },
            )
        )
    return True


def _add_detail_totals(
    predicate: SkipUnlabeledTotalPredicate,
    raw_json: dict[str, Any],
    columns: dict[str, int],
    detail_totals: dict[str, Decimal],
) -> None:
    for header in predicate.totalHeaders:
        value = _numeric_cell(raw_json.get(_raw_key(raw_json, columns, header)))
        if value is not None:
            detail_totals[header] = detail_totals.get(header, Decimal(0)) + value


def _sheet_name(sheet_names: list[str], definition: MappingDefinition) -> str | None:
    if definition.sheet.name is not None:
        return definition.sheet.name if definition.sheet.name in sheet_names else None
    assert definition.sheet.index is not None
    return (
        sheet_names[definition.sheet.index]
        if definition.sheet.index < len(sheet_names)
        else None
    )


def _headers(
    worksheet: Any, *, start_row: int, row_count: int
) -> tuple[tuple[str, ...], dict[str, int]]:
    rows = list(
        worksheet.iter_rows(
            min_row=start_row,
            max_row=start_row + row_count - 1,
            values_only=True,
        )
    )
    width = max((len(row) for row in rows), default=0)
    counts: dict[str, int] = {}
    headers: list[str] = []
    aliases: dict[str, int] = {}
    for column in range(width):
        parts = [
            str(row[column]).strip()
            for row in rows
            if column < len(row) and row[column] not in (None, "")
        ]
        header = " / ".join(parts) if parts else f"column_{column + 1}"
        count = counts.get(header, 0) + 1
        counts[header] = count
        unique = header if count == 1 else f"{header}__{count}"
        headers.append(unique)
        aliases.setdefault(_normalize(header), column)
        aliases.setdefault(_normalize(unique), column)
        for part in parts:
            aliases.setdefault(_normalize(part), column)
    return tuple(headers), aliases


def _required_column_headers(definition: AnyMappingDefinition) -> set[str]:
    headers: set[str] = set()
    mappings = list(definition.fields.values()) + list(
        definition.metadataFields.values()
    )
    if definition.container is not None:
        mappings.append(definition.container)
    for mapping in mappings:
        for source in mapping.sources:
            if isinstance(source, ColumnSource):
                headers.add(source.header)
    for predicate in definition.rowPredicates:
        if isinstance(predicate, SkipBlankPredicate):
            headers.update(predicate.headers)
        elif isinstance(predicate, SkipSummaryPredicate):
            headers.update(predicate.whenBlank)
            headers.update(predicate.whenPresent)
        elif isinstance(predicate, SkipUnlabeledTotalPredicate):
            headers.update(predicate.identityHeaders)
            headers.update(predicate.totalHeaders)
        elif isinstance(predicate.source, ColumnSource):
            headers.add(predicate.source.header)
    return headers


def _map_field(
    field_name: str,
    mapping: FieldMapping,
    *,
    worksheet: Any,
    formula_worksheet: Any,
    row_number: int | None,
    columns: dict[str, int],
    sheet_name: str,
    row_values: tuple[Any, ...] | None,
    formula_cells: tuple[Any, ...] | None,
    regex_budget: RegexExecutionBudget,
) -> tuple[Any, FieldProvenance, list[ContractIssue]]:
    values: list[Any] = []
    refs: list[SourceReference] = []
    issues: list[ContractIssue] = []
    for source in mapping.sources:
        value, ref, source_issue = _source_value(
            source,
            worksheet=worksheet,
            formula_worksheet=formula_worksheet,
            row_number=row_number,
            columns=columns,
            sheet_name=sheet_name,
            row_values=row_values,
            formula_cells=formula_cells,
        )
        values.append(value)
        refs.append(ref)
        if source_issue is not None:
            issues.append(source_issue)

    current: Any = values[0] if values else None
    for operation in mapping.transforms:
        try:
            current = _apply_operation(operation, current, values, regex_budget)
        except RegexInputLimitExceeded:
            issues.append(
                ContractIssue(
                    code="MAPPING_REGEX_INPUT_LIMIT_EXCEEDED",
                    path=f"fields.{field_name}",
                    row=row_number,
                    field=field_name,
                    params={"limit": MAX_REGEX_INPUT_LENGTH},
                )
            )
            current = None
            break
        except RegexBudgetExceeded:
            issues.append(
                ContractIssue(
                    code="MAPPING_REGEX_BUDGET_EXCEEDED",
                    path=f"fields.{field_name}",
                    row=row_number,
                    field=field_name,
                    params={"operation": operation.op},
                )
            )
            current = None
            break
        except TimeoutError:
            issues.append(
                ContractIssue(
                    code="MAPPING_REGEX_TIMEOUT",
                    path=f"fields.{field_name}",
                    row=row_number,
                    field=field_name,
                    params={"operation": operation.op},
                )
            )
            current = None
            break
        except (InvalidOperation, ValueError, TypeError, re.error, IndexError):
            issues.append(
                ContractIssue(
                    code="MAPPING_TRANSFORM_FAILED",
                    path=f"fields.{field_name}",
                    row=row_number,
                    field=field_name,
                    rawValue=json_value(current),
                    params={"operation": operation.op},
                )
            )
            current = None
            break

    return (
        current,
        FieldProvenance(
            field=field_name,
            sourceRefs=tuple(refs),
            transformChain=tuple(operation.op for operation in mapping.transforms),
        ),
        issues,
    )


def _source_value(
    source: Any,
    *,
    worksheet: Any,
    formula_worksheet: Any,
    row_number: int | None,
    columns: dict[str, int],
    sheet_name: str,
    row_values: tuple[Any, ...] | None,
    formula_cells: tuple[Any, ...] | None,
) -> tuple[Any, SourceReference, ContractIssue | None]:
    if isinstance(source, ConstantSource):
        return (
            source.value,
            SourceReference(
                sheet=sheet_name,
                row=None,
                column=None,
                cell=None,
                rawValue=source.value,
            ),
            None,
        )

    if isinstance(source, ColumnSource):
        column_index = columns.get(_normalize(source.header))
        if (
            column_index is None
            or row_number is None
            or row_values is None
            or formula_cells is None
        ):
            return (
                None,
                SourceReference(
                    sheet=sheet_name,
                    row=row_number,
                    column=None,
                    cell=None,
                    rawValue=None,
                ),
                ContractIssue(
                    code="MAPPING_SOURCE_COLUMN_NOT_FOUND",
                    path=source.header,
                    row=row_number,
                ),
            )
        column = column_index + 1
        value = row_values[column_index] if column_index < len(row_values) else None
        formula_cell = (
            formula_cells[column_index]
            if column_index < len(formula_cells)
            else formula_worksheet.cell(row=row_number, column=column)
        )
        issue = _formula_issue(formula_cell, value, sheet_name)
        return (
            value,
            SourceReference(
                sheet=sheet_name,
                row=row_number,
                column=column,
                cell=f"{get_column_letter(column)}{row_number}",
                rawValue=json_value(value),
            ),
            issue,
        )

    cell = source.cell
    value = worksheet[cell].value
    formula_cell = formula_worksheet[cell]
    issue = _formula_issue(formula_cell, value, sheet_name)
    return (
        value,
        SourceReference(
            sheet=sheet_name,
            row=formula_cell.row,
            column=formula_cell.column,
            cell=cell,
            rawValue=json_value(value),
        ),
        issue,
    )


def _formula_issue(
    formula_cell: Any, cached_value: Any, sheet_name: str
) -> ContractIssue | None:
    if formula_cell.data_type != "f" or cached_value is not None:
        return None
    return ContractIssue(
        code="MAPPING_FORMULA_CACHE_MISSING",
        path=formula_cell.coordinate,
        row=formula_cell.row,
        rawValue=formula_cell.value,
        params={"sheet": sheet_name, "cell": formula_cell.coordinate},
    )


def _apply_operation(
    operation: Any,
    current: Any,
    source_values: list[Any],
    regex_budget: RegexExecutionBudget,
) -> Any:
    if isinstance(operation, TrimOperation):
        return current.strip() if isinstance(current, str) else current
    if isinstance(operation, CaseOperation):
        text = str(current) if current is not None else None
        if text is None:
            return None
        return text.upper() if operation.mode == "upper" else text.lower()
    if isinstance(operation, BlankOperation):
        return None if current in operation.values else current
    if isinstance(operation, CoalesceOperation):
        return next((value for value in source_values if value not in (None, "")), None)
    if isinstance(operation, ConcatenateOperation):
        return operation.separator.join(
            str(value) for value in source_values if value not in (None, "")
        )
    if isinstance(operation, ParseDecimalOperation):
        return (
            float(
                _decimal(current, operation.groupSeparator, operation.decimalSeparator)
            )
            if current not in (None, "")
            else None
        )
    if isinstance(operation, ParseIntegerOperation):
        if current in (None, ""):
            return None
        number = _decimal(current, operation.groupSeparator, operation.decimalSeparator)
        if number != number.to_integral_value():
            raise ValueError("not integer")
        return int(number)
    if isinstance(operation, LookupOperation):
        if current is None:
            return None
        key = str(current)
        if operation.caseSensitive:
            return operation.dictionary.get(key, current)
        lookup = {
            candidate.casefold(): value
            for candidate, value in operation.dictionary.items()
        }
        return lookup.get(key.casefold(), current)
    if isinstance(operation, RegexExtractOperation):
        text = str(current or "")
        if len(text) > MAX_REGEX_INPUT_LENGTH:
            raise RegexInputLimitExceeded
        match = bounded_regex.search(
            operation.pattern,
            text,
            timeout=regex_budget.next_timeout(),
        )
        return match.group(operation.group) if match else None
    if isinstance(operation, MultiplyOperation):
        return (
            float(Decimal(str(current)) * operation.factor)
            if current not in (None, "")
            else None
        )
    if isinstance(operation, DivideOperation):
        return (
            float(Decimal(str(current)) / operation.divisor)
            if current not in (None, "")
            else None
        )
    if isinstance(operation, UnitConversionOperation):
        if current in (None, ""):
            return None
        factor = {
            "CBM": Decimal("1"),
            "CUBIC_METRES": Decimal("1"),
            "CUBIC_FEET": Decimal("0.0283168"),
            "CUBIC_INCHES": Decimal("0.000016387064"),
        }[operation.fromUnit]
        return float(Decimal(str(current)) * factor)
    raise ValueError("unknown operation")


def _decimal(value: Any, group_separator: str, decimal_separator: str) -> Decimal:
    text = str(value).strip()
    if group_separator:
        text = text.replace(group_separator, "")
    if decimal_separator != ".":
        text = text.replace(decimal_separator, ".")
    return Decimal(text)


def _predicate_action(
    definition: AnyMappingDefinition,
    raw_json: dict[str, Any],
    *,
    row_number: int,
    columns: dict[str, int],
    worksheet: Any,
    formula_worksheet: Any,
    sheet_name: str,
    row_values: tuple[Any, ...],
    formula_cells: tuple[Any, ...],
    regex_budget: RegexExecutionBudget,
) -> tuple[str, list[ContractIssue]]:
    issues: list[ContractIssue] = []
    for predicate_index, predicate in enumerate(definition.rowPredicates):
        if isinstance(predicate, SkipUnlabeledTotalPredicate):
            continue  # evaluated in _map_rows before the other predicates
        if isinstance(predicate, SkipBlankPredicate):
            values = [
                raw_json.get(_raw_key(raw_json, columns, header))
                for header in predicate.headers
            ]
            if all(value in (None, "") for value in values):
                return "skip", issues
            continue
        if isinstance(predicate, SkipSummaryPredicate):
            blank_values = [
                raw_json.get(_raw_key(raw_json, columns, header))
                for header in predicate.whenBlank
            ]
            present_values = [
                raw_json.get(_raw_key(raw_json, columns, header))
                for header in predicate.whenPresent
            ]
            if all(value in (None, "") for value in blank_values) and any(
                value not in (None, "") for value in present_values
            ):
                return "skip", issues
            continue
        value, _, source_issue = _source_value(
            predicate.source,
            worksheet=worksheet,
            formula_worksheet=formula_worksheet,
            row_number=row_number,
            columns=columns,
            sheet_name=sheet_name,
            row_values=row_values,
            formula_cells=formula_cells,
        )
        if source_issue is not None:
            issues.append(source_issue)
        try:
            matches = _predicate_matches(predicate, value, regex_budget)
        except RegexInputLimitExceeded:
            issues.append(
                ContractIssue(
                    code="MAPPING_REGEX_INPUT_LIMIT_EXCEEDED",
                    path=f"rowPredicates.{predicate_index}",
                    row=row_number,
                    params={"limit": MAX_REGEX_INPUT_LENGTH},
                )
            )
            return "skip", issues
        except RegexBudgetExceeded:
            issues.append(
                ContractIssue(
                    code="MAPPING_REGEX_BUDGET_EXCEEDED",
                    path=f"rowPredicates.{predicate_index}",
                    row=row_number,
                )
            )
            return "skip", issues
        except TimeoutError:
            issues.append(
                ContractIssue(
                    code="MAPPING_REGEX_TIMEOUT",
                    path=f"rowPredicates.{predicate_index}",
                    row=row_number,
                )
            )
            return "skip", issues
        if isinstance(predicate, StopPredicate) and matches:
            return "stop", issues
        if predicate.op == "exclude" and matches:
            return "skip", issues
        if isinstance(predicate, IncludePredicate) and not matches:
            return "skip", issues
    return "include", issues


def _row_formula_issues(
    required_headers: set[str],
    *,
    row_number: int,
    columns: dict[str, int],
    row_values: tuple[Any, ...],
    formula_cells: tuple[Any, ...],
    sheet_name: str,
) -> list[ContractIssue]:
    issues: list[ContractIssue] = []
    checked_columns: set[int] = set()
    for header in sorted(required_headers, key=_normalize):
        column_index = columns.get(_normalize(header))
        if column_index is None or column_index in checked_columns:
            continue
        checked_columns.add(column_index)
        cached_value = (
            row_values[column_index] if column_index < len(row_values) else None
        )
        if column_index >= len(formula_cells):
            continue
        issue = _formula_issue(formula_cells[column_index], cached_value, sheet_name)
        if issue is not None:
            issues.append(issue)
    return issues


def _predicate_matches(
    predicate: Any,
    value: Any,
    regex_budget: RegexExecutionBudget,
) -> bool:
    if predicate.operator == "is_blank":
        return value in (None, "")
    if predicate.operator == "equals":
        return _normalize_value(value) == _normalize_value(predicate.value)
    if predicate.operator == "not_equals":
        return _normalize_value(value) != _normalize_value(predicate.value)
    if predicate.operator == "contains":
        return _normalize_value(predicate.value) in _normalize_value(value)
    if predicate.operator == "in":
        return _normalize_value(value) in {
            _normalize_value(item) for item in predicate.values
        }
    if predicate.operator == "regex":
        text = str(value or "")
        if len(text) > MAX_REGEX_INPUT_LENGTH:
            raise RegexInputLimitExceeded
        return (
            bounded_regex.search(
                predicate.pattern or "",
                text,
                timeout=regex_budget.next_timeout(),
            )
            is not None
        )
    return False


def _raw_key(raw_json: dict[str, Any], columns: dict[str, int], header: str) -> str:
    column = columns.get(_normalize(header))
    return (
        tuple(raw_json)[column] if column is not None and column < len(raw_json) else ""
    )


def _raw_json(headers: tuple[str, ...], row: tuple[Any, ...]) -> dict[str, Any]:
    width = max(len(headers), len(row))
    return {
        headers[index] if index < len(headers) else f"column_{index + 1}": json_value(
            row[index] if index < len(row) else None
        )
        for index in range(width)
    }


def _canonicalize_values(
    values: dict[str, Any], raw_json: dict[str, Any]
) -> dict[str, Any]:
    result = dict(values)
    destination = _optional_text(result.get("destinationCode"))
    waybill = _optional_text(result.get("waybillNo"))
    if (
        destination
        and _normalize(destination) in {"PRIVATEADDRESS", "PRIVATE", "PRIVATEADDRESS/"}
        and waybill
    ):
        result["destinationCode"] = f"{destination.rstrip(' /')} / {waybill}"
    if not _optional_text(result.get("packageType")):
        result["packageType"] = detect_package_type_from_values(
            (*result.values(), *raw_json.values())
        )
    return result


def _canonical_warnings(
    values: dict[str, Any],
    row_number: int,
    format_type: str,
) -> list[ContractIssue]:
    warnings: list[ContractIssue] = []
    destination = _optional_text(values.get("destinationCode"))
    cartons = _as_int(values.get("cartons"))
    volume = _as_float(values.get("volumeCbm"))
    if destination is None and format_type != "BESTAR_RECEIVING":
        warnings.append(
            ContractIssue(
                code="MISSING_DESTINATION", row=row_number, field="destinationCode"
            )
        )
    if cartons in (None, 0):
        warnings.append(
            ContractIssue(code="MISSING_CARTONS", row=row_number, field="cartons")
        )
    if volume is None:
        warnings.append(
            ContractIssue(code="MISSING_VOLUME", row=row_number, field="volumeCbm")
        )
    elif volume == 0 and cartons not in (None, 0):
        warnings.append(
            ContractIssue(
                code="ZERO_VOLUME_WITH_CARTONS", row=row_number, field="volumeCbm"
            )
        )
    return warnings


def _shipment_values(
    values: dict[str, Any],
    *,
    declared: set[str],
    row_number: int,
) -> dict[str, Any]:
    """Normalize the optional shipment fields with the built-in parser rules.

    Undeclared fields stay null and produce no warning, so profile versions that
    predate these fields keep their exact output. Warnings stay on the line.
    """
    fba = (
        normalize_fba_shipment_id(values.get(FIELD_FBA_SHIPMENT_ID))
        if FIELD_FBA_SHIPMENT_ID in declared
        else None
    )
    reference_no = (
        normalize_reference_no(values.get(FIELD_REFERENCE_NO))
        if FIELD_REFERENCE_NO in declared
        else None
    )
    weight_kg: float | None = None
    weight_invalid = False
    raw_weight = values.get(FIELD_WEIGHT_KG)
    if FIELD_WEIGHT_KG in declared and not is_placeholder(raw_weight):
        try:
            weight_kg = float(str(raw_weight).replace(",", "").strip())
        except ValueError:
            weight_invalid = True
    issues = shipment_field_issues(
            destination_code=_optional_text(values.get("destinationCode")),
            fba=fba,
            reference_no=reference_no,
            reference_declared=FIELD_REFERENCE_NO in declared,
            weight_kg=weight_kg,
            weight_declared=FIELD_WEIGHT_KG in declared,
            weight_invalid=weight_invalid,
    )
    return {
        FIELD_FBA_SHIPMENT_ID: fba.value if fba is not None else None,
        FIELD_REFERENCE_NO: reference_no,
        FIELD_WEIGHT_KG: weight_kg,
        "shipmentWarnings": tuple(
            ShipmentWarning(code=issue.code, rowNumber=row_number, field=issue.field)
            for issue in issues
        ),
    }


def _has_detail_signal(values: dict[str, Any]) -> bool:
    return any(value not in (None, "") for value in values.values())


def _destination_summaries(
    lines: list[ProfileParsedLine],
    group_fields: tuple[str, ...],
    format_type: str,
) -> tuple[ProfileDestinationSummary, ...]:
    grouped: OrderedDict[tuple[Any, ...], list[ProfileParsedLine]] = OrderedDict()
    for line in lines:
        key = tuple(getattr(line, field) for field in group_fields)
        grouped.setdefault(key, []).append(line)
    summaries: list[ProfileDestinationSummary] = []
    for group_lines in grouped.values():
        skid_values = [
            line.totalSkidCount
            for line in group_lines
            if line.totalSkidCount is not None
        ]
        summaries.append(
            ProfileDestinationSummary(
                destinationCode=group_lines[0].destinationCode,
                packageType=group_lines[0].packageType,
                totalCartons=sum(line.cartons or 0 for line in group_lines),
                totalVolumeCbm=round(
                    sum(line.volumeCbm or 0 for line in group_lines), 6
                ),
                totalSkidCount=sum(skid_values) if skid_values else None,
                lineCount=len(group_lines),
                status=(
                    "NEED_MANUAL_DESTINATION"
                    if format_type == "BESTAR_RECEIVING"
                    and group_lines[0].destinationCode is None
                    else None
                ),
            )
        )
    return tuple(summaries)


def _metadata(
    definition: AnyMappingDefinition,
    path: Path,
    replay_input_hash: str,
    sheet_name: str,
    limits: InspectionLimits,
) -> dict[str, Any]:
    return {
        "profileVersion": definition.profileVersion,
        "mappingSchemaVersion": definition.schemaVersion,
        "fingerprintVersion": FINGERPRINT_ALGORITHM_VERSION,
        "replayInputHash": replay_input_hash,
        "inputSha256": compute_sha256(path),
        "sourceSheet": sheet_name,
        "header": definition.header.model_dump(mode="json"),
        "dataRange": definition.dataRange.model_dump(mode="json"),
        "executionLimits": limits.model_dump(mode="json"),
    }


def _empty_result(
    definition: AnyMappingDefinition,
    replay_input_hash: str,
    path: Path,
    issue: ContractIssue,
) -> ProfileParseResult:
    return ProfileParseResult(
        containerNo=None,
        company=None,
        poNumber=None,
        customer=None,
        clearOrderNo=None,
        formatType=definition.formatType,
        confidence=0.0,
        lines=(),
        destinationSummaries=(),
        warnings=(),
        errors=(issue,),
        rawMetadata={
            "profileVersion": definition.profileVersion,
            "mappingSchemaVersion": definition.schemaVersion,
            "fingerprintVersion": FINGERPRINT_ALGORITHM_VERSION,
            "replayInputHash": replay_input_hash,
            "inputSha256": compute_sha256(path) if path.is_file() else None,
        },
        provenance={},
    )


def _normalize_value(value: Any) -> str:
    return str(value or "").strip().casefold()


def _optional_text(value: Any) -> str | None:
    if value in (None, "", "/"):
        return None
    return str(value).strip()


def _as_int(value: Any) -> int | None:
    if value in (None, ""):
        return None
    return int(value)


def _as_float(value: Any) -> float | None:
    if value in (None, ""):
        return None
    return float(value)


def _deduplicate_issues(issues: list[ContractIssue]) -> list[ContractIssue]:
    seen: set[tuple[str, int | None, str | None, str | None]] = set()
    result: list[ContractIssue] = []
    for issue in issues:
        key = (issue.code, issue.row, issue.field, issue.path)
        if key in seen:
            continue
        seen.add(key)
        result.append(issue)
    return result

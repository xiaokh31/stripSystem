"""Shipment line fields (AMZ-POD-01): FBA Shipment ID, Ref# and weight.

Alias table, taken from the real files in ``samples/unloading-plans`` (header row
detected by ``detect_excel_format``). No alias is added without a real sample.

| Layout (sheet / header row)              | fbaShipmentId | referenceNo    | weightKg       | Files |
| ---------------------------------------- | ------------- | -------------- | -------------- | ----- |
| ``Sheet1`` r6 / ``派送计划 …`` r2           | ``FBA NO.``   | ``PO#``        | ``重量``         | CAAU8011090, CSNU7156192, DRYU9800413, EGSU0078026, GCXU5438477, MATU2613753, MATU2777886, MATU4645066, OOCU8917173, SMCU1257519, TEMU7148593, TEMU8049804, TIIU5743831, TXGU5580229, UETU7421343, BEAU5601716, CAIU4555930, CSNU8877228, ZCSU9025988B, SMCU1225466 |
| ``港后列表-收货派送计划`` r7                   | ``FBA``       | ``Reference ID`` | ``重量``       | EGSU1196743 (x2), EGSU9226633, TXGU8484260, CSNU8404122 (x2) |
| ``Sheet1`` r1 (运单号/客户单号/扩展单号)       | ``扩展单号``    | ``PO Number``  | ``实际重量(KG)`` | SMCU1012780 |
| Bestar receiving report                  | none          | none           | none           | 137675 JXJU3246131 |

Notes from the real files:

- In the SMCU1012780 layout ``客户单号`` is a customer order number (mostly digits);
  the FBA Shipment ID is in ``扩展单号``. ``客户单号`` stays the legacy ``fbaNo``
  source for compatibility but never feeds ``fbaShipmentId``.
- ``Kgs总毛重``, ``FBA ID`` and similar headers do not occur in any real sample and
  are therefore not aliases.
- Weight is assumed to be kilograms (``重量`` / ``实际重量(KG)``).

Tests and reports only contain row numbers, counts and hashes, never real FBA IDs.
"""

from __future__ import annotations

import re
from pathlib import Path

import pytest
from openpyxl import Workbook

from worker_python.parser import (
    parse_bestar_receiving,
    parse_unloading_plan_cn,
)
from worker_python.parser.shipment_fields import is_fulfillment_center_code


REPO_ROOT = Path(__file__).resolve().parents[4]
FIXTURE_DIR = REPO_ROOT / "samples" / "unloading-plans"
FBA_PATTERN = re.compile(r"^FBA[0-9A-Z]+$")

LAYOUT_FBA_NO = FIXTURE_DIR / "CAAU8011090 UNLOADING PLAN.xlsx"
LAYOUT_REFERENCE_ID = FIXTURE_DIR / "EGSU9226633 UNLOADING PLAN.xlsx"
LAYOUT_EXTENDED_NO = FIXTURE_DIR / "Unloading Plan SMCU1012780.xlsx"
MULTI_FBA_FIXTURE = FIXTURE_DIR / "ZCSU9025988B unloading plan.xlsx"
NON_FBA_VALUE_FIXTURE = FIXTURE_DIR / "MATU4645066 unloading plan.xlsx"
BESTAR_FIXTURE = FIXTURE_DIR / "137675 JXJU3246131  PO#3404  BESTAR.xlsx"

# Per real file: (Fulfillment Center rows, FC rows whose source cell holds one FBA ID).
# Counted independently from the cells (FBA column + destination column, a
# vertically merged cell read from its first row): see
# test_fc_fba_coverage_table_matches_an_independent_merge_aware_cell_count.
FC_FBA_COVERAGE = {
    "BEAU5601716 UNLOADING PLAN.xlsx": (47, 47),
    "CAAU8011090 UNLOADING PLAN.xlsx": (39, 39),
    "CSNU7156192 UNLOADING PLAN.xlsx": (72, 72),
    "CSNU8404122 UNLOADING PLAN(1).xlsx": (0, 0),
    "DRYU9800413 - Unloading Plan.xlsx": (76, 76),
    "EGSU0078026 UNLOADING PLAN.xlsx": (16, 16),
    "EGSU1196743 UNLOADING PLAN.xlsx": (19, 19),
    "EGSU1196743-收货派送计划.xlsx": (19, 19),
    "EGSU9226633 UNLOADING PLAN.xlsx": (26, 26),
    "GCXU5438477 UNLOADING PLAN.xlsx": (27, 27),
    "MATU2613753 UNLOADING PLAN.xlsx": (287, 287),
    "MATU2777886 UNLOADING PLAN.xlsx": (103, 103),
    "MATU4645066 unloading plan.xlsx": (78, 74),
    "OOCU8917173 UNLOADING PLAN.xlsx": (42, 42),
    "SMCU1257519 UNLOADING PLAN.xlsx": (21, 21),
    "TEMU7148593 UNLOADING PLAN.xlsx": (22, 22),
    "TEMU8049804 UNLOADING PLAN.xlsx": (90, 90),
    "TIIU5743831 UNLOADING PLAN.xlsx": (25, 25),
    "TXGU5580229 UNLOADING PLAN.xlsx": (32, 32),
    "TXGU8484260 UNLOADING PLAN.xlsx": (54, 54),
    # FILE-UPLOAD-04: 22 rows sit under merged destination cells; (4, 4) before.
    "UETU7421343 UNLOADING PLAN.xlsx": (26, 26),
    "Unloading Plan CAIU4555930.xlsx": (62, 62),
    "Unloading Plan CSNU8404122.xlsx": (0, 0),
    "Unloading Plan CSNU8877228.xlsx": (14, 14),
    "Unloading Plan SMCU1012780.xlsx": (57, 57),
    "ZCSU9025988B unloading plan.xlsx": (106, 106),
    "unloading plan SMCU1225466.xlsx": (66, 66),
}


def _fc_lines(result):
    return [
        line
        for line in result.lines
        if line.destinationCode and is_fulfillment_center_code(line.destinationCode)
    ]


def _shipment_warnings(result):
    return [warning for line in result.lines for warning in line.shipmentWarnings]


def _codes(result, code: str) -> list[int]:
    return [warning.rowNumber for warning in _shipment_warnings(result) if warning.code == code]


def _assert_no_top_level_shipment_warnings(result) -> None:
    # Owner decision 2026-12-10: shipment warnings live on the line only, so an
    # import's parse status is not changed by them.
    from worker_python.parser.shipment_fields import SHIPMENT_WARNING_CODES

    codes = {issue.code for issue in result.warnings}
    assert not codes & SHIPMENT_WARNING_CODES


def _assert_fc_lines_match_source(result, *, fba_header: str, ref_header: str, weight_header: str) -> None:
    fc_lines = _fc_lines(result)
    assert fc_lines
    for line in fc_lines:
        assert line.fbaShipmentId is not None
        assert FBA_PATTERN.fullmatch(line.fbaShipmentId)
        assert line.fbaShipmentId == str(line.raw_json[fba_header]).strip().upper()
        raw_ref = line.raw_json[ref_header]
        if raw_ref not in (None, "", "/"):
            assert line.referenceNo == str(raw_ref).strip()
        assert line.weightKg == pytest.approx(float(line.raw_json[weight_header]))


def test_fba_no_layout_outputs_shipment_fields_for_fc_rows() -> None:
    result = parse_unloading_plan_cn(LAYOUT_FBA_NO)

    _assert_fc_lines_match_source(
        result, fba_header="FBA NO.", ref_header="PO#", weight_header="重量"
    )
    assert len(_fc_lines(result)) == 39
    # Legacy fields keep their meaning.
    assert all(line.weight == line.weightKg for line in result.lines)


def test_reference_id_layout_outputs_shipment_fields_for_fc_rows() -> None:
    result = parse_unloading_plan_cn(LAYOUT_REFERENCE_ID)

    _assert_fc_lines_match_source(
        result, fba_header="FBA", ref_header="Reference ID", weight_header="重量"
    )
    assert len(_fc_lines(result)) == 26
    assert sum(1 for line in _fc_lines(result) if line.referenceNo) == 26


def test_extended_no_layout_reads_fba_from_extended_number_not_customer_number() -> None:
    result = parse_unloading_plan_cn(LAYOUT_EXTENDED_NO)

    _assert_fc_lines_match_source(
        result,
        fba_header="扩展单号",
        ref_header="PO Number",
        weight_header="实际重量(KG)",
    )
    assert len(_fc_lines(result)) == 57
    # The legacy fbaNo still comes from 客户单号 and is not the FBA Shipment ID.
    assert any(line.fbaNo != line.fbaShipmentId for line in _fc_lines(result))


@pytest.mark.parametrize("filename", sorted(FC_FBA_COVERAGE))
def test_fc_fba_coverage_matches_source_rows_for_every_real_sample(filename: str) -> None:
    path = FIXTURE_DIR / filename
    expected_fc_rows, expected_with_fba = FC_FBA_COVERAGE[filename]

    result = parse_unloading_plan_cn(path)
    fc_lines = _fc_lines(result)
    with_fba = [line for line in fc_lines if line.fbaShipmentId is not None]
    fba_problem_rows = set(_codes(result, "FBA_MISSING")) | set(
        _codes(result, "FBA_FORMAT_INVALID")
    )

    assert len(fc_lines) == expected_fc_rows
    assert len(with_fba) == expected_with_fba
    assert fba_problem_rows == {
        line.rowNumber for line in fc_lines if line.fbaShipmentId is None
    }
    _assert_no_top_level_shipment_warnings(result)


_DESTINATION_HEADERS = ("派送目的地", "仓库代码")
_FBA_HEADERS = ("FBA NO.", "FBA", "扩展单号")
_FBA_TOKEN = re.compile(r"(?<![0-9A-Z])FBA[0-9A-Z]+")


def _header_key(value: object) -> str:
    return re.sub(r"\s+", "", str(value or "")).upper()


def _column_of(headers: list[str], aliases: tuple[str, ...]) -> int:
    for alias in aliases:
        if _header_key(alias) in headers:
            return headers.index(_header_key(alias)) + 1
    raise AssertionError(f"no column for {aliases}")


@pytest.mark.parametrize("filename", sorted(FC_FBA_COVERAGE))
def test_fc_fba_coverage_table_matches_an_independent_merge_aware_cell_count(
    filename: str,
) -> None:
    """Counts FC rows from the cells with openpyxl normal mode, not the parser.

    FILE-UPLOAD-04: a vertical single-column merge below the header row gives its
    first row's value to every row it covers.
    """
    from openpyxl import load_workbook

    from worker_python.parser import detect_excel_format
    from worker_python.parser.workbook_warnings import (
        ignore_openpyxl_conditional_formatting_warning,
    )

    path = FIXTURE_DIR / filename
    detection = detect_excel_format(path)
    with ignore_openpyxl_conditional_formatting_warning():
        workbook = load_workbook(path, read_only=False, data_only=True)
    try:
        worksheet = workbook[detection.matched_sheet]
        header_row = detection.matched_row
        headers = [_header_key(cell.value) for cell in worksheet[header_row]]
        destination_column = _column_of(headers, _DESTINATION_HEADERS)
        fba_column = _column_of(headers, _FBA_HEADERS)
        merges = [
            cell_range
            for cell_range in worksheet.merged_cells.ranges
            if cell_range.min_col == cell_range.max_col
            and cell_range.min_row > header_row
        ]

        def value(row: int, column: int) -> object:
            for cell_range in merges:
                if cell_range.min_col == column and cell_range.min_row <= row <= cell_range.max_row:
                    return worksheet.cell(row=cell_range.min_row, column=column).value
            return worksheet.cell(row=row, column=column).value

        fc_rows = with_fba = 0
        for row in range(header_row + 1, worksheet.max_row + 1):
            destination = value(row, destination_column)
            if destination is None or not is_fulfillment_center_code(str(destination)):
                continue
            fc_rows += 1
            fba = value(row, fba_column)
            if fba is not None and _FBA_TOKEN.search(str(fba).strip().upper()):
                with_fba += 1
    finally:
        workbook.close()

    assert (fc_rows, with_fba) == FC_FBA_COVERAGE[filename]


def test_all_real_samples_are_covered_by_the_coverage_table() -> None:
    from worker_python.parser import FormatType, detect_excel_format

    cn_files = {
        path.name
        for path in FIXTURE_DIR.glob("*.xlsx")
        if detect_excel_format(path).format_type == FormatType.UNLOADING_PLAN_CN
    }
    assert cn_files == set(FC_FBA_COVERAGE)


def test_real_multi_fba_cell_is_kept_verbatim_with_warning() -> None:
    result = parse_unloading_plan_cn(MULTI_FBA_FIXTURE)

    rows = _codes(result, "FBA_MULTIPLE_IN_CELL")
    assert len(rows) == 1
    line = next(line for line in result.lines if line.rowNumber == rows[0])
    assert line.fbaShipmentId == str(line.raw_json["FBA NO."]).strip().upper()
    assert len(re.findall(r"FBA[0-9A-Z]+", line.fbaShipmentId)) > 1
    assert [(warning.code, warning.field) for warning in line.shipmentWarnings] == [
        ("FBA_MULTIPLE_IN_CELL", "fbaShipmentId")
    ]


def test_real_non_fba_value_on_fc_row_is_not_accepted() -> None:
    result = parse_unloading_plan_cn(NON_FBA_VALUE_FIXTURE)

    rows = _codes(result, "FBA_FORMAT_INVALID")
    assert len(rows) == 4
    for row in rows:
        line = next(line for line in result.lines if line.rowNumber == row)
        assert line.fbaShipmentId is None
        assert line.raw_json["FBA NO."] not in (None, "")


def test_real_placeholders_on_non_fc_rows_do_not_warn() -> None:
    result = parse_unloading_plan_cn(LAYOUT_FBA_NO)

    non_fc_rows = {
        line.rowNumber for line in result.lines if line not in _fc_lines(result)
    }
    assert non_fc_rows
    for code in ("FBA_MISSING", "REFERENCE_MISSING", "WEIGHT_MISSING", "FBA_FORMAT_INVALID"):
        assert not set(_codes(result, code)) & non_fc_rows
    assert all(
        line.fbaShipmentId is None
        for line in result.lines
        if line.rowNumber in non_fc_rows and line.raw_json["FBA NO."] == "/"
    )


def test_real_fc_rows_without_reference_warn_reference_missing() -> None:
    result = parse_unloading_plan_cn(FIXTURE_DIR / "TEMU8049804 UNLOADING PLAN.xlsx")

    missing = set(_codes(result, "REFERENCE_MISSING"))
    expected = {line.rowNumber for line in _fc_lines(result) if line.referenceNo is None}
    assert missing == expected
    assert missing  # the real file has FC rows without PO#


def _boundary_workbook(path: Path, rows: list[list[object]]) -> Path:
    """Constructed workbook for boundary logic only (not a real business input)."""
    workbook = Workbook()
    worksheet = workbook.active
    worksheet.title = "Plan"
    worksheet.append(["柜号", "CAAU8011090"])
    worksheet.append([])
    worksheet.append(
        ["运单号", "FBA NO.", "PO#", "箱数/件数", "重量", "体积", "派送目的地", "派送方式"]
    )
    for row in rows:
        worksheet.append(row)
    workbook.save(path)
    return path


def test_boundary_placeholders_trimmed_text_and_invalid_weight(tmp_path: Path) -> None:
    path = _boundary_workbook(
        tmp_path / "CAAU8011090 shipment boundaries.xlsx",
        [
            ["WB-1", "/", "/", 5, "/", 0.5, "YYC4", "卡车派送"],
            ["WB-2", "-", "", 5, None, 0.5, "YEG2", "卡车派送"],
            ["WB-3", "", "PO-3", 5, 12.5, 0.5, "YVR4", "卡车派送"],
            ["WB-4", " fbatest00001 预约后送仓", "PO-4", 5, "abc", 0.5, "YYC4", "卡车派送"],
            ["WB-5", "FBATEST00002, FBATEST00003", "PO-5", 5, 10, 0.5, "YYC4", "卡车派送"],
            ["WB-6", "/", "/", 5, None, 0.5, "UPS", "快递派送"],
        ],
    )

    result = parse_unloading_plan_cn(path)
    lines = {line.rowNumber: line for line in result.lines}

    assert set(_codes(result, "FBA_MISSING")) == {4, 5, 6}
    assert set(_codes(result, "REFERENCE_MISSING")) == {4, 5}
    # "/" in the weight cell is a placeholder: missing, not an invalid number.
    assert set(_codes(result, "WEIGHT_MISSING")) == {4, 5}
    assert not any(
        issue.code == "INVALID_NUMBER" and issue.row_number == 4 for issue in result.warnings
    )
    assert _codes(result, "FBA_TEXT_TRIMMED") == [7]
    assert _codes(result, "FBA_MULTIPLE_IN_CELL") == [8]
    assert lines[7].fbaShipmentId == "FBATEST00001"
    assert lines[7].raw_json["FBA NO."] == " fbatest00001 预约后送仓"
    assert lines[8].fbaShipmentId == "FBATEST00002, FBATEST00003"
    assert lines[4].fbaShipmentId is None and lines[4].referenceNo is None
    # Non-numeric weight is a warning and never becomes 0.
    assert lines[4].weightKg is None
    assert lines[7].weightKg is None
    assert _codes(result, "WEIGHT_INVALID") == [7]
    # The legacy top-level INVALID_NUMBER warning for `weight` is unchanged.
    assert any(
        issue.code == "INVALID_NUMBER" and issue.row_number == 7 and issue.field == "weight"
        for issue in result.warnings
    )
    assert lines[6].weightKg == pytest.approx(12.5)
    # Courier row (UPS) is not a Fulfillment Center: no shipment warnings.
    assert 9 not in set(_codes(result, "FBA_MISSING")) | set(_codes(result, "WEIGHT_MISSING"))
    assert all(
        warning.rowNumber == line.rowNumber and warning.field
        for line in result.lines
        for warning in line.shipmentWarnings
    )
    _assert_no_top_level_shipment_warnings(result)


def test_bestar_receiving_outputs_null_shipment_fields_without_noise() -> None:
    result = parse_bestar_receiving(BESTAR_FIXTURE)

    assert result.lines
    assert all(
        line.fbaShipmentId is None
        and line.referenceNo is None
        and line.weightKg is None
        and line.shipmentWarnings == ()
        for line in result.lines
    )
    _assert_no_top_level_shipment_warnings(result)


@pytest.mark.parametrize(
    ("value", "expected"),
    [
        ("YEG2", True),
        ("yyc4", True),
        (" YVR4 ", True),
        ("CA-YYC4", True),
        ("UPS", False),
        ("PUR", False),
        ("PA/DL-1", False),
        ("Private Address / WB-1", False),
        ("私人地址", False),
        ("UPS派送", False),
    ],
)
def test_fulfillment_center_code_predicate(value: str, expected: bool) -> None:
    assert is_fulfillment_center_code(value) is expected


PROFILE_FIXTURE = (
    REPO_ROOT
    / "apps"
    / "worker-python"
    / "tests"
    / "fixtures"
    / "parser_profiles"
    / "unloading-plan-sheet1-v1.json"
)


def _profile_definition(**extra_fields: dict) -> dict:
    import json

    definition = json.loads(PROFILE_FIXTURE.read_text(encoding="utf-8"))
    definition["fields"].update(extra_fields)
    return definition


def test_existing_profile_version_without_shipment_fields_outputs_null() -> None:
    from worker_python.imports import compute_sha256
    from worker_python.parser_profiles import execute_mapping

    result = execute_mapping(
        LAYOUT_FBA_NO,
        _profile_definition(),
        replay_input_hash=compute_sha256(LAYOUT_FBA_NO),
    )

    assert result.lines
    assert all(
        line.fbaShipmentId is None
        and line.referenceNo is None
        and line.weightKg is None
        and line.shipmentWarnings == ()
        for line in result.lines
    )
    _assert_no_top_level_shipment_warnings(result)


def test_profile_declaring_shipment_fields_matches_builtin_parser() -> None:
    from worker_python.imports import compute_sha256
    from worker_python.parser_profiles import MappingDefinition, execute_mapping

    definition = _profile_definition(
        fbaShipmentId={"sources": [{"kind": "column", "header": "FBA NO."}]},
        referenceNo={"sources": [{"kind": "column", "header": "PO#"}]},
        weightKg={
            "sources": [{"kind": "column", "header": "重量"}],
            "transforms": [{"op": "parse_decimal", "groupSeparator": ","}],
        },
    )
    MappingDefinition.validate_definition(definition)

    profile = execute_mapping(
        LAYOUT_FBA_NO, definition, replay_input_hash=compute_sha256(LAYOUT_FBA_NO)
    )
    built_in = parse_unloading_plan_cn(LAYOUT_FBA_NO)

    assert [line.fbaShipmentId for line in profile.lines] == [
        line.fbaShipmentId for line in built_in.lines
    ]
    assert [line.referenceNo for line in profile.lines] == [
        line.referenceNo for line in built_in.lines
    ]
    assert [line.weightKg for line in profile.lines] == pytest.approx(
        [line.weightKg for line in built_in.lines]
    )
    assert [
        (warning.code, warning.rowNumber, warning.field)
        for warning in _shipment_warnings(profile)
    ] == [
        (warning.code, warning.rowNumber, warning.field)
        for warning in _shipment_warnings(built_in)
    ]
    assert _shipment_warnings(profile)
    _assert_no_top_level_shipment_warnings(profile)
    payload = profile.model_dump(mode="json")
    assert "'message'" not in str(payload)


def test_profile_shipment_field_boundaries(tmp_path: Path) -> None:
    from worker_python.imports import compute_sha256
    from worker_python.parser_profiles import execute_mapping

    path = tmp_path / "CAAU8011090 profile boundaries.xlsx"
    workbook = Workbook()
    worksheet = workbook.active
    worksheet.title = "Sheet1"
    for _ in range(2):
        worksheet.append([])
    worksheet.append(["柜号", "CAAU8011090"])
    worksheet.append([])
    worksheet.append([])
    worksheet.append(
        ["运单号", "FBA NO.", "PO#", "箱数/件数", "重量", "体积", "派送目的地", "派送方式", "特殊指令/备注"]
    )
    worksheet.append(["WB-1", "/", "/", 5, "abc", 0.5, "YYC4", "卡车派送", None])
    worksheet.append(["WB-2", "x FBATEST00009", "PO-2", 5, "/", 0.5, "YEG2", "卡车派送", None])
    workbook.save(path)

    definition = _profile_definition(
        fbaShipmentId={"sources": [{"kind": "column", "header": "FBA NO."}]},
        referenceNo={"sources": [{"kind": "column", "header": "PO#"}]},
        weightKg={"sources": [{"kind": "column", "header": "重量"}]},
    )
    result = execute_mapping(path, definition, replay_input_hash=compute_sha256(path))
    codes = {
        (warning.code, warning.rowNumber, warning.field)
        for warning in _shipment_warnings(result)
    }

    assert ("FBA_MISSING", 7, "fbaShipmentId") in codes
    assert ("REFERENCE_MISSING", 7, "referenceNo") in codes
    assert ("WEIGHT_INVALID", 7, "weightKg") in codes
    assert ("WEIGHT_MISSING", 7, "weightKg") not in codes
    assert ("FBA_TEXT_TRIMMED", 8, "fbaShipmentId") in codes
    assert ("WEIGHT_MISSING", 8, "weightKg") in codes
    lines = {line.rowNumber: line for line in result.lines}
    assert lines[7].weightKg is None
    assert lines[8].fbaShipmentId == "FBATEST00009"
    _assert_no_top_level_shipment_warnings(result)


# Golden digests of the legacy output (lines: row, destination, package type,
# cartons, volume, weight, fbaNo, poNumber; destination summaries; non-shipment
# warnings and errors) computed with the parser as it was before AMZ-POD-01.
# Shipment fields are additive: these must never change because of them.
# FILE-UPLOAD-04 changed exactly one digest (UETU7421343, the only real sample
# with merged cells in mapped data columns); it was
# 9e098d8b811bd424964f7ef80bbbec777a25739e226658034bc86a0db951a4d6.
LEGACY_OUTPUT_SHA256 = {
    "BEAU5601716 UNLOADING PLAN.xlsx": "7bca6b46cd82b1b564d04d80dfeaa1cdeb74327c9b9707d443b25058bd69a7a5",
    "CAAU8011090 UNLOADING PLAN.xlsx": "aa7e4a95ae9949d7c79eb1abf35cdf9b25280a0524fe4bb79005bbfaf2b62699",
    "CSNU7156192 UNLOADING PLAN.xlsx": "e8b99a513267edd67c7de1a5cba42936d0d61d34c63e19b45b769b7ae21dba61",
    "CSNU8404122 UNLOADING PLAN(1).xlsx": "a60f58b90ed8a8714249cffe7a9bbf36a9b246c97b36ddf329cbcfadf958c7c6",
    "DRYU9800413 - Unloading Plan.xlsx": "01f07809dbdfe5d43164042fcd27adaf450289944cfd44d090e4cc85658f7f96",
    "EGSU0078026 UNLOADING PLAN.xlsx": "30e188d5ca688c0a5cb74bad3a32a0a0f0d58070f421337bc840b3f7c9842e6c",
    "EGSU1196743 UNLOADING PLAN.xlsx": "2a128025695c02f5fdba4d11d426de925f3b8ac56776c896a5b80bc620a062a2",
    "EGSU1196743-收货派送计划.xlsx": "2a128025695c02f5fdba4d11d426de925f3b8ac56776c896a5b80bc620a062a2",
    "EGSU9226633 UNLOADING PLAN.xlsx": "a55f477ce768a4ecc0a89fe7b1f857c506a283a77876b117d15020b323c69b41",
    "GCXU5438477 UNLOADING PLAN.xlsx": "06f3523956b2c8ad930de3cebbb095a2e5ddef2a6af993e368bc82ece1cf9613",
    "MATU2613753 UNLOADING PLAN.xlsx": "87ca8d886b06ef707d77b039a11d15c1c720e996ba64e531644d46df31de61d7",
    "MATU2777886 UNLOADING PLAN.xlsx": "0aeb5f104c8d5e75e88fb01d4fe3b67216ce78d572dc9828cff18b81b8b57260",
    "MATU4645066 unloading plan.xlsx": "c82ad021e15e688af69615d036b044997918966d3b5f025af7b51331302e891e",
    "OOCU8917173 UNLOADING PLAN.xlsx": "50bbeb51d37f6695dd1bd72f70c2d153ece7d93d5e1b47fd14b78855bba754bc",
    "SMCU1257519 UNLOADING PLAN.xlsx": "81601bc0e524318c10ede56351e12bb812371f06681e85047261084938de3154",
    "TEMU7148593 UNLOADING PLAN.xlsx": "f039688e256b0fda8fd8660cba34d1748a0045ef4322bde6694a96fffb5b770f",
    "TEMU8049804 UNLOADING PLAN.xlsx": "0c59a695215fdc09dc1b3b39c0b3d57c7e58a230cd19aa803fde6a25f96f5ac6",
    "TIIU5743831 UNLOADING PLAN.xlsx": "617a6a85f466aabbe34f14d54bdb2ddf6a205f6792f6e5ba195ac7860c01cf83",
    "TXGU5580229 UNLOADING PLAN.xlsx": "661589514314abd1d714d221e901a8877d6b6d734367f6370800df9c7fd92673",
    "TXGU8484260 UNLOADING PLAN.xlsx": "3663b919e4899df229bdcc40928ffac80517c59ec96a7227e95a7cf2baf66e51",
    "UETU7421343 UNLOADING PLAN.xlsx": "0e7a785dd4de718b93649b5570dbb0c81e8c4b848d1e5369608a9238aa88f021",
    "Unloading Plan CAIU4555930.xlsx": "43e57124d503b14ac3880a8fe60bcce0865bbc35969574d366dfd898888cc777",
    "Unloading Plan CSNU8404122.xlsx": "a60f58b90ed8a8714249cffe7a9bbf36a9b246c97b36ddf329cbcfadf958c7c6",
    "Unloading Plan CSNU8877228.xlsx": "1f11fd5cc002134939fe3cf333a17f472a78db93ce248963653a769f8e0dee15",
    "Unloading Plan SMCU1012780.xlsx": "138836690a402d2abcbfcec65020db893b5bf4684e761fdb6f6b956c15d537fb",
    "ZCSU9025988B unloading plan.xlsx": "47da685589a16a489c119e36dbe0fd147f80a536de2ee476cbc6fbd672d572de",
    "unloading plan SMCU1225466.xlsx": "da8943bee817947eede646ec54ea0ddbf51eea6c8ba3cda1ddc59f7bd7bf8e26",
}


def _legacy_digest(result) -> str:
    import hashlib
    import json

    from worker_python.parser.shipment_fields import SHIPMENT_WARNING_CODES

    payload = {
        "lines": [
            [
                line.rowNumber,
                line.destinationCode,
                line.packageType,
                line.cartons,
                line.volumeCbm,
                line.weight,
                line.fbaNo,
                line.poNumber,
            ]
            for line in result.lines
        ],
        "summaries": [
            [
                summary.destinationCode,
                summary.packageType,
                summary.totalCartons,
                round(summary.totalVolumeCbm, 6),
                summary.lineCount,
            ]
            for summary in result.destinationSummaries
        ],
        "warnings": [
            [issue.code, issue.row_number, issue.field]
            for issue in result.warnings
            if issue.code not in SHIPMENT_WARNING_CODES
        ],
        "errors": [[issue.code, issue.row_number, issue.field] for issue in result.errors],
    }
    return hashlib.sha256(
        json.dumps(payload, ensure_ascii=False, sort_keys=True).encode()
    ).hexdigest()


@pytest.mark.parametrize("filename", sorted(LEGACY_OUTPUT_SHA256))
def test_legacy_destination_cartons_volume_output_is_unchanged(filename: str) -> None:
    result = parse_unloading_plan_cn(FIXTURE_DIR / filename)

    assert _legacy_digest(result) == LEGACY_OUTPUT_SHA256[filename]

"""FILE-UPLOAD-04: vertically merged cells across FBA rows.

Real sample: ``samples/unloading-plans/UETU7421343 UNLOADING PLAN.xlsx`` is the
only real list whose data area has single-column vertical merges in mapped
columns (destination x4, waybill x3, weight x1, volume x1). Every other workbook
in this file is SYNTHETIC, built in ``tmp_path`` for boundary logic only.

Owner decisions 2026-12-18:
1. a merged text value applies to every row the merge covers;
2. a blank destination that is not merged still warns ``MISSING_DESTINATION``;
3. a merged quantity stays on the first row only; covered rows are marked
   ``MERGED_CELL_VALUE_SHARED`` and the first row ``MERGED_CELL_VALUE_TOTAL``.

Tests and reports quote counts and row numbers only, never FC codes, FBA IDs,
Ref#, waybill numbers or addresses.
"""

from __future__ import annotations

import hashlib
import json
from decimal import Decimal
from pathlib import Path

import pytest
from openpyxl import Workbook, load_workbook

from worker_python.pallets import calculate_pallets, inputs_from_parsed_result
from worker_python.parser import parse_bestar_receiving, parse_unloading_plan_cn
from worker_python.parser.shipment_fields import is_fulfillment_center_code
from worker_python.parser.workbook_source import open_source_workbook, read_merged_ranges

REPO_ROOT = Path(__file__).resolve().parents[4]
FIXTURE_DIR = REPO_ROOT / "samples" / "unloading-plans"
MERGED_SAMPLE = FIXTURE_DIR / "UETU7421343 UNLOADING PLAN.xlsx"
MERGED_SHEET = "派送计划 Unloading Plan"

# raw_json of every line of the real sample before FILE-UPLOAD-04 (rule 8: the
# expansion never writes into raw_json).
RAW_JSON_SHA256 = "d3f27495b85f332e67940195c58cd554abc31145ffbf571e1859130f5d05d858"


def _issues(result, code: str):
    return [issue for issue in result.warnings if issue.code == code]


def _line_warnings(result, code: str):
    return [
        warning
        for line in result.lines
        for warning in line.shipmentWarnings
        if warning.code == code
    ]


def _raw_json_digest(result) -> str:
    payload = [[line.rowNumber, line.raw_json] for line in result.lines]
    return hashlib.sha256(
        json.dumps(payload, ensure_ascii=False, sort_keys=True).encode()
    ).hexdigest()


# --- red light 2: read-only workbooks expose no merges ------------------------------


def test_read_only_xlsx_exposes_no_merges_so_the_shared_reader_is_needed() -> None:
    source = open_source_workbook(MERGED_SAMPLE, read_only=True)
    try:
        worksheet = source.workbook[MERGED_SHEET]
        assert not getattr(worksheet, "merged_cells", None)
    finally:
        source.close()

    merged = read_merged_ranges(MERGED_SAMPLE)
    sheet = merged[MERGED_SHEET]
    assert sheet.observed == 17
    assert len(sheet.ranges) == 17
    assert not sheet.exceeded
    assert {item.ref for item in sheet.ranges} >= {"G6:G16", "E24:E26", "F24:F26"}
    header = next(item for item in sheet.ranges if item.ref == "A1:G1")
    assert (header.min_row, header.max_row, header.min_col, header.max_col) == (1, 1, 1, 7)


# --- red light 1 / acceptance 1: the real sample ------------------------------------


def test_real_sample_merged_destinations_and_quantities_follow_the_owner_rules() -> None:
    result = parse_unloading_plan_cn(MERGED_SAMPLE)

    assert len(result.lines) == 31
    assert all(line.destinationCode for line in result.lines)
    assert not _issues(result, "MISSING_DESTINATION")
    assert all(summary.destinationCode for summary in result.destinationSummaries)
    assert len(result.destinationSummaries) == 9

    fc_lines = [
        line for line in result.lines if is_fulfillment_center_code(line.destinationCode)
    ]
    fc_counts: dict[str, int] = {}
    for line in fc_lines:
        fc_counts[line.destinationCode] = fc_counts.get(line.destinationCode, 0) + 1
    assert sorted(fc_counts.values()) == [2, 6, 7, 11]
    assert sum(1 for line in fc_lines if line.fbaShipmentId) == 26

    # Cartons unchanged; volume is the visible Excel sum (0.02 CBM less than the
    # two hidden zeros counted as 0.01 each before).
    assert sum(line.cartons or 0 for line in result.lines) == 481
    assert sum(line.volumeCbm or 0 for line in result.lines) == pytest.approx(73.368)
    assert sum(s.totalVolumeCbm for s in result.destinationSummaries) == pytest.approx(73.368)
    assert not _issues(result, "ZERO_VOLUME_WITH_CARTONS")

    lines = {line.rowNumber: line for line in result.lines}
    for row in (25, 26):
        assert lines[row].volumeCbm is None
        assert lines[row].weightKg is None
    assert lines[24].volumeCbm == pytest.approx(4.705)
    assert lines[24].weightKg == pytest.approx(864.31)

    shared_volume = [
        (issue.row_number, issue.field, issue.merged_first_row, issue.merged_last_row)
        for issue in _issues(result, "MERGED_CELL_VALUE_SHARED")
    ]
    assert shared_volume == [(25, "volumeCbm", 24, 26), (26, "volumeCbm", 24, 26)]
    assert [
        (w.rowNumber, w.field, w.mergedFirstRow, w.mergedLastRow)
        for w in _line_warnings(result, "MERGED_CELL_VALUE_SHARED")
    ] == [(25, "weightKg", 24, 26), (26, "weightKg", 24, 26)]
    assert [
        (w.rowNumber, w.field, w.mergedFirstRow, w.mergedLastRow)
        for w in _line_warnings(result, "MERGED_CELL_VALUE_TOTAL")
    ] == [(24, "weightKg", 24, 26)]
    # The shared weight is not "missing" and needs no other line warning.
    assert not _line_warnings(result, "WEIGHT_MISSING")
    assert not _issues(result, "MERGED_CELL_VALUE_CROSSES_DESTINATION")
    assert not _issues(result, "MERGED_CELL_LIMIT_EXCEEDED")

    # Waybill merges cover 8 rows; each of them now has the waybill.
    assert all(lines[row].waybillNo for row in (8, 18, 19, 20, 21, 22, 25, 26))
    assert all(line.waybillNo for line in result.lines if line.rowNumber <= 31)

    merged = result.rawMetadata["mergedCells"]
    assert sorted((item["range"], item["field"], item["kind"]) for item in merged) == [
        ("A17:A22", "waybillNo", "TEXT"),
        ("A24:A26", "waybillNo", "TEXT"),
        ("A7:A8", "waybillNo", "TEXT"),
        ("E24:E26", "weight", "QUANTITY"),
        ("F24:F26", "volumeCbm", "QUANTITY"),
        ("G17:G23", "destinationCode", "TEXT"),
        ("G24:G29", "destinationCode", "TEXT"),
        ("G4:G5", "destinationCode", "TEXT"),
        ("G6:G16", "destinationCode", "TEXT"),
    ]
    assert all(item["sheet"] == MERGED_SHEET for item in merged)
    weight_entry = next(item for item in merged if item["range"] == "E24:E26")
    assert weight_entry["fields"] == ["weight", "weightKg"]
    assert (weight_entry["firstRow"], weight_entry["lastRow"]) == (24, 26)

    assert _raw_json_digest(result) == RAW_JSON_SHA256


def test_merged_warnings_serialize_as_data_and_other_issues_keep_their_shape() -> None:
    from typer.testing import CliRunner

    from worker_python.cli import app

    output = CliRunner().invoke(app, ["parse-file", "--input-file", str(MERGED_SAMPLE)])
    assert output.exit_code == 0, output.output
    payload = json.loads(output.output)

    top_level = payload["warnings"]
    shared = [issue for issue in top_level if issue["code"] == "MERGED_CELL_VALUE_SHARED"]
    assert [
        (issue["rowNumber"], issue["field"], issue["mergedFirstRow"], issue["mergedLastRow"])
        for issue in shared
    ] == [(25, "volumeCbm", 24, 26), (26, "volumeCbm", 24, 26)]
    others = [issue for issue in top_level if not issue["code"].startswith("MERGED_CELL")]
    assert others
    assert all(set(issue) == {"code", "message", "rowNumber", "field"} for issue in others)

    parsed = payload["parsed_result"]
    raw_shared = [
        issue for issue in parsed["warnings"] if issue["code"] == "MERGED_CELL_VALUE_SHARED"
    ]
    assert {(issue["merged_first_row"], issue["merged_last_row"]) for issue in raw_shared} == {
        (24, 26)
    }
    line_warnings = [w for line in parsed["lines"] for w in line["shipmentWarnings"]]
    assert {
        (w["code"], w["rowNumber"], w["field"], w["mergedFirstRow"], w["mergedLastRow"])
        for w in line_warnings
    } == {
        ("MERGED_CELL_VALUE_TOTAL", 24, "weightKg", 24, 26),
        ("MERGED_CELL_VALUE_SHARED", 25, "weightKg", 24, 26),
        ("MERGED_CELL_VALUE_SHARED", 26, "weightKg", 24, 26),
    }
    # The pallet calculation sees no blank destination either.
    plans = payload["pallet_result"]["plans"]
    assert plans and all(plan["destinationCode"] for plan in plans)
    assert "MISSING_DESTINATION" not in json.dumps(payload["pallet_result"])
    # Rule 5: the covered volume rows are part of the anchor's total, so the
    # 0.01 CBM zero-volume rule does not fire for them; the total equals the
    # sum of the values Excel shows (0.02 CBM less than before).
    assert "ZERO_VOLUME_WITH_CARTONS" not in json.dumps(payload["pallet_result"])
    assert sum(Decimal(plan["totalVolumeCbm"]) for plan in plans) == Decimal("73.368")


def test_merged_cells_is_always_present_in_raw_metadata() -> None:
    plain = parse_unloading_plan_cn(FIXTURE_DIR / "CAAU8011090 UNLOADING PLAN.xlsx")
    assert plain.rawMetadata["mergedCells"] == []
    bestar = parse_bestar_receiving(FIXTURE_DIR / "137675 JXJU3246131  PO#3404  BESTAR.xlsx")
    assert bestar.rawMetadata["mergedCells"] == []


# --- synthetic boundaries (acceptance 4, 5) -----------------------------------------

HEADERS = ["运单号", "FBA NO.", "PO#", "箱数/件数", "重量", "体积", "派送目的地", "派送方式"]


def _inject_merges(path: Path, merges: list[str]) -> None:
    """Add <mergeCells> to the saved sheet XML, keeping every stored cell value.

    Excel keeps the values of covered cells in the file (the real sample's hidden
    zeros); openpyxl would drop them on ``merge_cells``, so the merge is written
    into the XML directly.
    """
    import zipfile

    if not merges:
        return
    with zipfile.ZipFile(path) as archive:
        entries = {info.filename: archive.read(info.filename) for info in archive.infolist()}
    xml = entries["xl/worksheets/sheet1.xml"].decode("utf-8")
    block = f'<mergeCells count="{len(merges)}">' + "".join(
        f'<mergeCell ref="{ref}"/>' for ref in merges
    ) + "</mergeCells>"
    assert xml.count("</sheetData>") == 1
    entries["xl/worksheets/sheet1.xml"] = xml.replace(
        "</sheetData>", "</sheetData>" + block
    ).encode("utf-8")
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as archive:
        for name, data in entries.items():
            archive.writestr(name, data)


def _synthetic_plan(
    path: Path,
    rows: list[list[object]],
    merges: list[str],
    *,
    headers: list[str] = HEADERS,
) -> Path:
    """SYNTHETIC unloading plan: header on row 3, data from row 4."""
    workbook = Workbook()
    worksheet = workbook.active
    worksheet.title = "Plan"
    worksheet.append(["柜号", "CAAU8011090"])
    worksheet.append(["SYNTHETIC FILE-UPLOAD-04"])
    worksheet.append(headers)
    for row in rows:
        worksheet.append(row)
    workbook.save(path)
    workbook.close()
    _inject_merges(path, merges)
    return path


def test_synthetic_blank_destination_that_is_not_merged_still_warns(tmp_path: Path) -> None:
    path = _synthetic_plan(
        tmp_path / "CAAU8011090 synthetic blank.xlsx",
        [
            ["WB-1", "FBATEST00001", "PO-1", 5, 10, 0.5, "YYC4", "卡车派送"],
            ["WB-2", "FBATEST00002", "PO-2", 5, 10, 0.5, None, "卡车派送"],
        ],
        [],
    )
    result = parse_unloading_plan_cn(path)

    assert [issue.row_number for issue in _issues(result, "MISSING_DESTINATION")] == [5]
    assert result.rawMetadata["mergedCells"] == []


def test_synthetic_header_horizontal_and_unmapped_merges_are_not_expanded(
    tmp_path: Path,
) -> None:
    path = _synthetic_plan(
        tmp_path / "CAAU8011090 synthetic ignored merges.xlsx",
        [
            ["WB-1", "FBATEST00001", "PO-1", 5, 10, 0.5, "YYC4", "卡车派送", "note-a"],
            # Section title merged across cartons..volume, like a real upload.
            [None, None, None, "SECTION", None, None, None, None, None],
            ["WB-3", "FBATEST00003", "PO-3", 5, 10, 0.5, "YEG2", "卡车派送", "note-b"],
            ["WB-4", "FBATEST00004", "PO-4", 5, 10, 0.5, None, "卡车派送", None],
        ],
        [
            "A1:A2",  # header area
            "G3:G4",  # starts on the header row
            "D5:F5",  # horizontal section title
            "I6:I7",  # unmapped column
        ],
        headers=[*HEADERS, "unmapped"],
    )
    result = parse_unloading_plan_cn(path)
    lines = {line.rowNumber: line for line in result.lines}

    assert result.rawMetadata["mergedCells"] == []
    assert [issue.row_number for issue in _issues(result, "UNPARSEABLE_ROW_SKIPPED")] == [5]
    assert lines[4].destinationCode == "YYC4"
    assert lines[7].destinationCode is None
    # Row 5 (the section title) keeps its own warnings as before.
    assert [issue.row_number for issue in _issues(result, "MISSING_DESTINATION")] == [5, 7]
    assert lines[7].raw_json["unmapped"] is None
    assert not [issue for issue in result.warnings if issue.code.startswith("MERGED_CELL")]


def test_synthetic_anchor_that_is_not_a_detail_row_is_not_expanded(tmp_path: Path) -> None:
    path = _synthetic_plan(
        tmp_path / "CAAU8011090 synthetic anchors.xlsx",
        [
            ["WB-1", "FBATEST00001", "PO-1", 5, 10, 0.5, "YYC4", "卡车派送"],
            # Summary row is the anchor of a destination merge.
            ["合计", None, None, 10, 20, 1.0, "TOTAL-DEST", None],
            ["WB-3", "FBATEST00003", "PO-3", 5, 10, 0.5, None, "卡车派送"],
            # Empty anchor row (the merge starts on a blank row).
            [None, None, None, None, None, None, None, None],
            ["WB-5", "FBATEST00005", "PO-5", 5, 10, 0.5, None, "卡车派送"],
        ],
        ["G5:G6", "G7:G8"],
    )
    result = parse_unloading_plan_cn(path)
    lines = {line.rowNumber: line for line in result.lines}

    assert result.rawMetadata["mergedCells"] == []
    assert [issue.row_number for issue in _issues(result, "NON_DETAIL_ROW_SKIPPED")] == [5]
    assert lines[6].destinationCode is None
    assert lines[8].destinationCode is None
    assert [issue.row_number for issue in _issues(result, "MISSING_DESTINATION")] == [6, 8]


def test_synthetic_hidden_values_in_covered_cells_are_ignored(tmp_path: Path) -> None:
    path = _synthetic_plan(
        tmp_path / "CAAU8011090 synthetic hidden.xlsx",
        [
            ["WB-1", "FBATEST00001", "PO-1", 5, 30, 1.5, "YYC4", "卡车派送"],
            # Covered cells hold values Excel does not show.
            ["WB-2", "FBATEST00002", "PO-2", 5, None, 0, "YEG2", "卡车派送"],
            ["WB-3", "FBATEST00003", "PO-3", 5, 99, 7, None, "卡车派送"],
        ],
        ["G4:G6", "E4:E6", "F4:F6"],
    )
    hidden = load_workbook(path, read_only=True, data_only=True)["Plan"]
    assert [cell.value for cell in hidden[5]][5:7] == [0, "YEG2"]
    result = parse_unloading_plan_cn(path)
    lines = {line.rowNumber: line for line in result.lines}

    assert {lines[row].destinationCode for row in (4, 5, 6)} == {"YYC4"}
    assert [lines[row].volumeCbm for row in (4, 5, 6)] == [1.5, None, None]
    assert [lines[row].weightKg for row in (4, 5, 6)] == [30, None, None]
    assert not _issues(result, "ZERO_VOLUME_WITH_CARTONS")
    assert not _issues(result, "MISSING_VOLUME")
    assert result.destinationSummaries[0].totalVolumeCbm == pytest.approx(1.5)
    pallets = calculate_pallets(inputs_from_parsed_result(result))
    assert not [w for plan in pallets.plans for w in plan.warnings]
    assert [plan.totalVolumeCbm for plan in pallets.plans] == [Decimal("1.500")]
    # raw_json keeps the hidden values exactly as stored in the file.
    assert lines[5].raw_json["派送目的地"] == "YEG2"
    assert lines[5].raw_json["体积"] == 0
    assert lines[6].raw_json["重量"] == 99


def test_synthetic_merged_cartons_codes_and_pod_fields(tmp_path: Path) -> None:
    path = _synthetic_plan(
        tmp_path / "CAAU8011090 synthetic cartons.xlsx",
        [
            ["WB-1", "FBATEST00001", "PO-1", 12, 10, 0.5, "YYC4", "卡车派送"],
            ["WB-1", "FBATEST00002", "PO-2", None, 11, 0.6, "YYC4", "卡车派送"],
            ["WB-1", "FBATEST00003", "PO-3", None, 12, 0.7, "YYC4", "卡车派送"],
        ],
        ["D4:D6"],
    )
    result = parse_unloading_plan_cn(path)
    lines = {line.rowNumber: line for line in result.lines}

    assert [lines[row].cartons for row in (4, 5, 6)] == [12, None, None]
    assert not _issues(result, "MISSING_CARTONS")
    assert [
        (issue.row_number, issue.field, issue.merged_first_row, issue.merged_last_row)
        for issue in _issues(result, "MERGED_CELL_VALUE_SHARED")
    ] == [(5, "cartons", 4, 6), (6, "cartons", 4, 6)]
    assert [
        (w.rowNumber, w.field) for w in _line_warnings(result, "MERGED_CELL_VALUE_TOTAL")
    ] == [(4, "cartons")]
    assert [
        (w.rowNumber, w.field) for w in _line_warnings(result, "MERGED_CELL_VALUE_SHARED")
    ] == [(5, "cartons"), (6, "cartons")]
    # Top-level TOTAL is not part of the placement table.
    assert not _issues(result, "MERGED_CELL_VALUE_TOTAL")
    assert result.destinationSummaries[0].totalCartons == 12
    # Every POD shipment field of the anchor row is unchanged.
    assert (lines[4].fbaShipmentId, lines[4].weightKg) == ("FBATEST00001", 10)


def test_synthetic_quantity_merge_across_destinations_counts_once(tmp_path: Path) -> None:
    path = _synthetic_plan(
        tmp_path / "CAAU8011090 synthetic crosses.xlsx",
        [
            ["WB-1", "FBATEST00001", "PO-1", 5, 10, 2.0, "YYC4", "卡车派送"],
            ["WB-2", "FBATEST00002", "PO-2", 5, 10, None, "YEG2", "卡车派送"],
        ],
        ["F4:F5"],
    )
    result = parse_unloading_plan_cn(path)
    summaries = {s.destinationCode: s for s in result.destinationSummaries}

    assert summaries["YYC4"].totalVolumeCbm == pytest.approx(2.0)
    assert summaries["YEG2"].totalVolumeCbm == pytest.approx(0)
    crosses = _issues(result, "MERGED_CELL_VALUE_CROSSES_DESTINATION")
    assert [
        (issue.row_number, issue.field, issue.merged_first_row, issue.merged_last_row)
        for issue in crosses
    ] == [(4, "volumeCbm", 4, 5)]
    # Counted once, for the anchor's destination; the other destination keeps
    # its cartons, so it still gets a pallet (never silently 0), and no 0.01 CBM.
    pallets = {
        plan.destinationCode: plan
        for plan in calculate_pallets(inputs_from_parsed_result(result)).plans
    }
    assert pallets["YYC4"].totalVolumeCbm == Decimal("2.000")
    assert pallets["YEG2"].totalVolumeCbm == Decimal("0.000")
    assert pallets["YEG2"].calculatedPallets == 1
    assert not pallets["YEG2"].warnings


def test_synthetic_merge_limit_is_reported_and_nothing_is_expanded(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from worker_python.parser import merged_cells

    path = _synthetic_plan(
        tmp_path / "CAAU8011090 synthetic limit.xlsx",
        [
            ["WB-1", "FBATEST00001", "PO-1", 5, 10, 0.5, "YYC4", "卡车派送"],
            ["WB-2", "FBATEST00002", "PO-2", 5, 10, 0.5, None, "卡车派送"],
            ["WB-3", "FBATEST00003", "PO-3", 5, 10, 0.5, "YEG2", "卡车派送"],
            ["WB-4", "FBATEST00004", "PO-4", 5, 10, 0.5, None, "卡车派送"],
        ],
        ["G4:G5", "G6:G7", "H4:H5"],
    )
    monkeypatch.setattr(merged_cells, "MAX_MERGED_RANGES_PER_SHEET", 2)
    result = parse_unloading_plan_cn(path)

    assert [issue.code for issue in _issues(result, "MERGED_CELL_LIMIT_EXCEEDED")] == [
        "MERGED_CELL_LIMIT_EXCEEDED"
    ]
    assert result.rawMetadata["mergedCells"] == []
    assert [issue.row_number for issue in _issues(result, "MISSING_DESTINATION")] == [5, 7]


def test_synthetic_bestar_merged_cartons_use_the_shared_rule(tmp_path: Path) -> None:
    path = tmp_path / "TSTU0000004 synthetic bestar.xlsx"
    workbook = Workbook()
    worksheet = workbook.active
    worksheet.title = "Receiving"
    worksheet.append(["CONTAINER #", "TSTU0000004"])
    worksheet.append(["PO#", "P-1"])
    worksheet.append(["CUSTOMER", "SYNTHETIC"])
    worksheet.append(["CLEAR ORDER #", "C-1"])
    worksheet.append(["ITEM#", "DESCRIPTION", "TOTAL # OF CARTONS", "TOTAL SKID COUNT"])
    worksheet.append(["I-1", "desk", 30, 2])
    worksheet.append(["I-2", "desk", None, None])
    worksheet.append(["TOTAL", None, 30, 2])
    worksheet.merge_cells("C6:C7")
    worksheet.merge_cells("D6:D7")
    workbook.save(path)
    workbook.close()

    result = parse_bestar_receiving(path)
    assert result.formatType == "BESTAR_RECEIVING"
    lines = {line.rowNumber: line for line in result.lines}

    assert [lines[row].totalCartons for row in (6, 7)] == [30, None]
    assert result.destinationSummaries[0].totalCartons == 30
    assert [
        (issue.row_number, issue.field, issue.merged_first_row, issue.merged_last_row)
        for issue in _issues(result, "MERGED_CELL_VALUE_SHARED")
    ] == [(7, "totalCartons", 6, 7)]
    assert [(w.rowNumber, w.field) for w in lines[6].shipmentWarnings] == [
        (6, "totalCartons")
    ]
    assert sorted(
        (item["range"], item["field"], item["kind"]) for item in result.rawMetadata["mergedCells"]
    ) == [("C6:C7", "totalCartons", "QUANTITY"), ("D6:D7", "totalSkidCount", "QUANTITY")]


# --- one shared reader (acceptance 5, 6) --------------------------------------------

BESTAR_SAMPLE = FIXTURE_DIR / "137675 JXJU3246131  PO#3404  BESTAR.xlsx"
# Computed with the parser before FILE-UPLOAD-04; the real Bestar sample has no
# merges in its item rows, so the shared rule must leave it unchanged.
BESTAR_OUTPUT_SHA256 = "f176881e33865ea6d364b51ee90a98ea81a586c1b6052447f2e4fb25be7d1b8c"


def _bestar_digest(result) -> str:
    payload = {
        "lines": [
            [
                line.rowNumber,
                line.itemNo,
                line.description,
                line.totalCartons,
                line.totalSkidCount,
                line.raw_json,
                list(line.shipmentWarnings),
            ]
            for line in result.lines
        ],
        "summaries": [
            [s.destinationCode, s.status, s.totalCartons, s.totalSkidCount, s.lineCount]
            for s in result.destinationSummaries
        ],
        "warnings": [[i.code, i.row_number, i.field] for i in result.warnings],
        "errors": [[i.code, i.row_number, i.field] for i in result.errors],
        "header": [result.containerNo, result.poNumber, result.customer, result.clearOrderNo],
    }
    return hashlib.sha256(
        json.dumps(payload, ensure_ascii=False, sort_keys=True, default=str).encode()
    ).hexdigest()


def test_real_bestar_sample_is_unchanged_by_the_shared_rule() -> None:
    assert _bestar_digest(parse_bestar_receiving(BESTAR_SAMPLE)) == BESTAR_OUTPUT_SHA256


def test_parsers_and_inspection_read_merges_through_the_one_shared_reader(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from worker_python.parser import merged_cells, workbook_source
    from worker_python.parser_profiles import inspection
    from worker_python.parser_profiles.contracts import InspectionLimits

    assert InspectionLimits().maxMergedRangesPerSheet == workbook_source.MAX_MERGED_RANGES_PER_SHEET
    calls: list[str] = []
    real = workbook_source.read_merged_ranges

    def counting(path, **kwargs):
        calls.append(Path(path).suffix)
        return real(path, **kwargs)

    monkeypatch.setattr(merged_cells, "read_merged_ranges", counting)
    monkeypatch.setattr(inspection, "read_merged_ranges", counting)

    parse_unloading_plan_cn(MERGED_SAMPLE)
    parse_bestar_receiving(BESTAR_SAMPLE)
    sheet = inspection.inspect_workbook(MERGED_SAMPLE).sheets[0]
    assert len(sheet.mergedRanges) == 17
    xls = REPO_ROOT / "samples" / "xls-equivalence" / "UETU7421343 UNLOADING PLAN.xls"
    inspection.inspect_workbook(xls)
    assert calls == [".xlsx", ".xlsx", ".xlsx", ".xls"]

    # No other worker module parses <mergeCell> itself.
    source_root = REPO_ROOT / "apps" / "worker-python" / "src" / "worker_python"
    readers = sorted(
        path.relative_to(source_root).as_posix()
        for path in source_root.rglob("*.py")
        if "<mergeCell" in path.read_text(encoding="utf-8")
        and "re.compile" in path.read_text(encoding="utf-8")
    )
    assert readers == ["parser/workbook_source.py"]

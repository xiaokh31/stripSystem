"""FILE-UPLOAD-02: legacy .xls (BIFF8) unloading lists read through the same parsers.

Fixture provenance:
- ``samples/xls-equivalence/*.xls`` are LibreOffice "MS Excel 97" conversions of real
  customer ``.xlsx`` samples (see ``tests/fixtures/xls_equivalence/``). They prove the
  same content parses identically in both formats; they are not customer-supplied .xls.
- ``samples/unloading-plans/ECMU6316061B.xls`` is the real customer .xls. Its layout is
  not supported yet (FILE-UPLOAD-03); only file-format handling is asserted here.
- Every negative fixture in this file is SYNTHETIC and built in ``tmp_path``.

Never assert on real FBA / Ref# / JOB NO. / consignee values in this file.
"""

from __future__ import annotations

import json
import shutil
import struct
from pathlib import Path
from typing import Any

import pytest
from typer.testing import CliRunner

from worker_python.cli import app
from worker_python.parser import FormatType, detect_excel_format
from worker_python.parser.workbook_source import (
    SourceFormat,
    WorkbookSourceError,
    open_source_workbook,
    sniff_source_format,
)
from worker_python.parser_profiles import (
    FingerprintDefinition,
    WorkbookInspectionError,
    build_structural_fingerprint,
    execute_mapping,
    inspect_workbook,
)

REPO_ROOT = Path(__file__).resolve().parents[4]
SAMPLE_DIR = REPO_ROOT / "samples" / "unloading-plans"
EQUIVALENCE_DIR = REPO_ROOT / "samples" / "xls-equivalence"
PROFILE_FIXTURE_DIR = REPO_ROOT / "apps" / "worker-python" / "tests" / "fixtures" / "parser_profiles"
REAL_XLS = SAMPLE_DIR / "ECMU6316061B.xls"

# Keep in sync with tests/fixtures/xls_equivalence/convert-xlsx-to-xls.sh.
XLS_EQUIVALENCE_FIXTURES = (
    "CAAU8011090 UNLOADING PLAN",
    "Unloading Plan SMCU1012780",
    "137675 JXJU3246131  PO#3404  BESTAR",
    "EGSU1196743-收货派送计划",
    "DRYU9800413 - Unloading Plan",
    # FILE-UPLOAD-04: vertically merged destination / waybill / weight / volume cells.
    "UETU7421343 UNLOADING PLAN",
)

# LibreOffice's BIFF8 export drops empty cells that the .xlsx stores explicitly:
# an empty-string cell ("") becomes blank, and formatted-but-empty cells past the
# last header disappear. In these conversions raw_json therefore lacks some keys
# whose .xlsx value is "" or None. This is a property of the fixture generator,
# not of the reader: a real .xls empty string stays "" (see
# test_xls_cell_types_are_normalized_like_xlsx). Every other field, including
# every non-empty raw_json value, must still be identical.
LIBREOFFICE_EMPTY_CELL_FIXTURES = frozenset(
    {"Unloading Plan SMCU1012780", "UETU7421343 UNLOADING PLAN"}
)
# FILE-UPLOAD-04: a cell covered by a merge has no value in the normalized .xls
# workbook (openpyxl keeps only the top-left value), while the .xlsx may store a
# value Excel does not show (the real sample's hidden zeros). The parser ignores
# covered cells either way, so only their raw_json entries may differ.
MERGED_COVERED_CELL_FIXTURES = frozenset({"UETU7421343 UNLOADING PLAN"})

CFB_MAGIC = bytes.fromhex("D0CF11E0A1B11AE1")
FORMAT_METADATA_KEYS = {"sourceFile", "sourceFormat", "source_format"}


def _parse_payload(path: Path) -> dict[str, Any]:
    result = CliRunner().invoke(app, ["parse-file", "--input-file", str(path)])
    assert result.exit_code == 0, result.output
    return json.loads(result.output)


def _without_format_metadata(value: Any) -> Any:
    if isinstance(value, dict):
        return {
            key: _without_format_metadata(item)
            for key, item in value.items()
            if key not in FORMAT_METADATA_KEYS
            # FILE-UPLOAD-03: formatted empty .xls cells are no longer materialized,
            # so trailing headerless empty columns ("column_N": None) that openpyxl
            # keeps for a styled .xlsx carry no data and are not compared.
            and not (
                isinstance(key, str) and key.startswith("column_") and item is None
            )
        }
    if isinstance(value, list):
        return [_without_format_metadata(item) for item in value]
    return value


def _without_empty_raw_cells(parsed_result: dict[str, Any]) -> dict[str, Any]:
    lines = [
        {
            **line,
            "raw_json": {
                key: value
                for key, value in (line.get("raw_json") or {}).items()
                if value not in (None, "")
            },
        }
        for line in parsed_result["lines"]
    ]
    return {**parsed_result, "lines": lines}


def _without_covered_raw_cells(parsed_result: dict[str, Any], xlsx: Path) -> dict[str, Any]:
    from openpyxl import load_workbook

    from worker_python.parser.unloading_plan_cn import _unique_headers

    metadata = parsed_result["rawMetadata"]
    workbook = load_workbook(xlsx, read_only=True, data_only=True)
    try:
        header_values = next(
            workbook[metadata["matchedSheet"]].iter_rows(
                min_row=metadata["matchedRow"], max_row=metadata["matchedRow"], values_only=True
            )
        )
    finally:
        workbook.close()
    headers = _unique_headers(header_values)
    covered: dict[int, set[str]] = {}
    for merge in metadata["mergedCells"]:
        header = headers[metadata["fieldColumns"][merge["field"]]]
        for row in range(merge["firstRow"] + 1, merge["lastRow"] + 1):
            covered.setdefault(row, set()).add(header)
    lines = [
        {
            **line,
            "raw_json": {
                key: value
                for key, value in (line.get("raw_json") or {}).items()
                if key not in covered.get(line["rowNumber"], set())
            },
        }
        for line in parsed_result["lines"]
    ]
    return {**parsed_result, "lines": lines}


def _pallet_plans(payload: dict[str, Any]) -> Any:
    pallet_result = payload["pallet_result"] or {}
    return [
        {key: item for key, item in plan.items() if key not in {"pallets", "palletIds"}}
        for plan in pallet_result.get("plans", [])
    ]


@pytest.mark.parametrize("stem", XLS_EQUIVALENCE_FIXTURES)
def test_xls_conversion_of_real_sample_parses_exactly_like_the_xlsx(
    tmp_path: Path, stem: str
) -> None:
    xlsx = tmp_path / "xlsx" / f"{stem}.xlsx"
    xls = tmp_path / "xls" / f"{stem}.xls"
    xlsx.parent.mkdir()
    xls.parent.mkdir()
    shutil.copyfile(SAMPLE_DIR / f"{stem}.xlsx", xlsx)
    shutil.copyfile(EQUIVALENCE_DIR / f"{stem}.xls", xls)

    expected = _parse_payload(xlsx)
    actual = _parse_payload(xls)

    assert expected["parsed_result"] is not None
    assert expected["parsed_result"]["lines"], "fixture must exercise real lines"
    assert _without_format_metadata(actual["detection"]) == _without_format_metadata(
        expected["detection"]
    )
    expected_result = _without_format_metadata(expected["parsed_result"])
    actual_result = _without_format_metadata(actual["parsed_result"])
    if stem in MERGED_COVERED_CELL_FIXTURES:
        assert expected_result["rawMetadata"]["mergedCells"], "fixture must expand merges"
        assert actual_result != expected_result, "artifact gone: make this fixture strict"
        expected_result = _without_covered_raw_cells(expected_result, xlsx)
        actual_result = _without_covered_raw_cells(actual_result, xlsx)
    if stem in LIBREOFFICE_EMPTY_CELL_FIXTURES:
        assert actual_result != expected_result, "artifact gone: make this fixture strict"
        expected_result = _without_empty_raw_cells(expected_result)
        actual_result = _without_empty_raw_cells(actual_result)
    assert actual_result == expected_result
    assert actual["task_status"] == expected["task_status"]
    assert actual["warnings"] == expected["warnings"]
    assert actual["errors"] == expected["errors"]
    assert _pallet_plans(actual) == _pallet_plans(expected)
    assert expected["parsed_result"]["rawMetadata"]["sourceFormat"] == "XLSX"
    assert actual["parsed_result"]["rawMetadata"]["sourceFormat"] == "XLS"


def test_real_customer_xls_is_read_and_reported_as_an_unrecognised_layout(
    tmp_path: Path,
) -> None:
    source = tmp_path / REAL_XLS.name
    shutil.copyfile(REAL_XLS, source)

    assert sniff_source_format(source) == SourceFormat.XLS
    loaded = open_source_workbook(source)
    assert loaded.source_format == SourceFormat.XLS
    assert len(loaded.workbook.sheetnames) == 2
    assert all(
        loaded.workbook[name].sheet_state == "visible" for name in loaded.workbook.sheetnames
    )

    payload = _parse_payload(source)
    assert payload["exception"] is None
    assert payload["detection"]["format_type"] == FormatType.UNKNOWN
    assert payload["task_status"] == "ERROR"
    assert [issue["code"] for issue in payload["errors"]] == ["UNSUPPORTED_FORMAT"]


def test_xls_profile_inspection_reports_source_format_and_shares_the_fingerprint() -> None:
    xlsx = SAMPLE_DIR / "CAAU8011090 UNLOADING PLAN.xlsx"
    xls = EQUIVALENCE_DIR / "CAAU8011090 UNLOADING PLAN.xls"
    definition = FingerprintDefinition.model_validate(
        {
            "profileId": "profile-a",
            "algorithmVersion": "workbook-fingerprint-v1",
            "workbookType": "OOXML_XLSX",
            "sheet": {"name": "Sheet1"},
            "anchors": [
                {"value": "运单号", "required": True, "row": 6, "column": 1,
                 "rowTolerance": 0, "columnTolerance": 0},
                {"value": "箱数/件数", "required": True, "row": 6, "column": 4,
                 "rowTolerance": 0, "columnTolerance": 0},
                {"value": "体积", "required": True, "row": 6, "column": 6,
                 "rowTolerance": 0, "columnTolerance": 0},
            ],
            "requiredRelativeColumns": [
                {"anchor": "运单号", "header": "箱数/件数", "offset": 3,
                 "expectedValueTypes": ["number"]},
                {"anchor": "运单号", "header": "体积", "offset": 5,
                 "expectedValueTypes": ["number"]},
            ],
            "dataStart": {"rowOffsetFromHeader": 1},
        }
    )

    xlsx_inspection = inspect_workbook(xlsx)
    xls_inspection = inspect_workbook(xls)

    assert xlsx_inspection.sourceFormat == "XLSX"
    assert xls_inspection.sourceFormat == "XLS"
    assert xls_inspection.workbookType == xlsx_inspection.workbookType == "OOXML_XLSX"
    xlsx_fingerprint = build_structural_fingerprint(xlsx_inspection, definition)
    xls_fingerprint = build_structural_fingerprint(xls_inspection, definition)
    assert xlsx_fingerprint.matched is True
    assert xls_fingerprint.matched is True
    assert xls_fingerprint.hash == xlsx_fingerprint.hash


def test_approved_profile_mapping_gives_the_same_rows_for_xls_and_xlsx() -> None:
    definition = json.loads(
        (PROFILE_FIXTURE_DIR / "unloading-plan-sheet1-v1.json").read_text(encoding="utf-8")
    )
    xlsx = execute_mapping(
        SAMPLE_DIR / "CAAU8011090 UNLOADING PLAN.xlsx", definition, replay_input_hash="a" * 64
    )
    xls = execute_mapping(
        EQUIVALENCE_DIR / "CAAU8011090 UNLOADING PLAN.xls", definition, replay_input_hash="a" * 64
    )

    assert xlsx.errors == ()
    assert xlsx.lines
    assert xls.model_dump(mode="json")["lines"] == xlsx.model_dump(mode="json")["lines"]
    assert xls.warnings == xlsx.warnings
    assert xls.errors == xlsx.errors
    assert xls.containerNo == xlsx.containerNo


# --- synthetic negative fixtures -------------------------------------------------


def _synthetic_cfb(streams: dict[str, bytes]) -> bytes:
    """Build a minimal, valid compound file (SYNTHETIC; 512-byte sectors, no mini stream).

    Every stream is padded to >= 4096 bytes so it lives in the regular FAT.
    """
    sector = 512
    entries: list[tuple[str, bytes]] = []
    for name, data in streams.items():
        padded = data + b"\x00" * max(0, 4096 - len(data))
        padded += b"\x00" * (-len(padded) % sector)
        entries.append((name, padded))

    stream_sectors: list[tuple[int, int]] = []
    next_sector = 0
    for _, data in entries:
        count = len(data) // sector
        stream_sectors.append((next_sector, count))
        next_sector += count
    dir_entry_count = 1 + len(entries)
    dir_sectors = (dir_entry_count * 128 + sector - 1) // sector
    dir_start = next_sector
    fat_start = dir_start + dir_sectors
    total_without_fat = fat_start
    fat_sectors = 1
    while (total_without_fat + fat_sectors) > fat_sectors * (sector // 4):
        fat_sectors += 1

    fat: list[int] = []
    for start, count in stream_sectors:
        for offset in range(count):
            fat.append(start + offset + 1 if offset < count - 1 else 0xFFFFFFFE)
    for offset in range(dir_sectors):
        fat.append(dir_start + offset + 1 if offset < dir_sectors - 1 else 0xFFFFFFFE)
    fat.extend([0xFFFFFFFD] * fat_sectors)
    fat.extend([0xFFFFFFFF] * (fat_sectors * (sector // 4) - len(fat)))

    def dir_entry(name: str, kind: int, start: int, size: int, child: int, right: int) -> bytes:
        encoded = (name + "\x00").encode("utf-16-le")
        return (
            encoded.ljust(64, b"\x00")
            + struct.pack("<HBB", len(encoded), kind, 1)
            + struct.pack("<iii", -1, right, child)
            + b"\x00" * 16
            + b"\x00" * 4
            + b"\x00" * 16
            + struct.pack("<iI", start, size)
            + b"\x00" * 4
        )

    directory = dir_entry("Root Entry", 5, -2, 0, 1 if entries else -1, -1)
    for index, ((name, data), (start, _)) in enumerate(zip(entries, stream_sectors), start=1):
        right = index + 1 if index < len(entries) else -1
        directory += dir_entry(name, 2, start, len(data), -1, right)
    directory = directory.ljust(dir_sectors * sector, b"\x00")

    header = bytearray(512)
    header[0:8] = CFB_MAGIC
    struct.pack_into("<HHHHH", header, 24, 0x3E, 3, 0xFFFE, 9, 6)
    struct.pack_into("<I", header, 44, fat_sectors)
    struct.pack_into("<i", header, 48, dir_start)
    struct.pack_into("<I", header, 56, 4096)
    struct.pack_into("<i", header, 60, -2)
    struct.pack_into("<i", header, 68, -2)
    difat = [fat_start + offset for offset in range(fat_sectors)]
    difat += [0xFFFFFFFF] * (109 - len(difat))
    struct.pack_into("<109I", header, 76, *difat)

    body = b"".join(data for _, data in entries) + directory
    body += struct.pack(f"<{len(fat)}I", *fat)
    return bytes(header) + body


def _biff_record(record_type: int, payload: bytes = b"") -> bytes:
    return struct.pack("<HH", record_type, len(payload)) + payload


def _synthetic_globals(*, encrypted: bool = False, macro_sheet: bool = False) -> bytes:
    bof = _biff_record(0x0809, struct.pack("<HHHHII", 0x0600, 0x0005, 0, 0, 0, 0))
    records = [bof]
    if encrypted:
        records.append(_biff_record(0x002F, b"\x01\x00" + b"\x00" * 52))
    sheet_type = 0x01 if macro_sheet else 0x00
    records.append(_biff_record(0x0085, struct.pack("<IBB", 0, 0, sheet_type) + b"\x01\x00A"))
    records.append(_biff_record(0x000A))
    return b"".join(records)


@pytest.mark.parametrize(
    ("filename", "content", "code"),
    [
        ("zip-named.xls", (SAMPLE_DIR / "CAAU8011090 UNLOADING PLAN.xlsx").read_bytes(),
         "IMPORT_FILE_CONTENT_MISMATCH"),
        ("cfb-named.xlsx", _synthetic_cfb({"Workbook": _synthetic_globals()}),
         "IMPORT_FILE_CONTENT_MISMATCH"),
        ("html-disguised.xls",
         b"<html><body><table><tr><td>1</td></tr></table></body></html>",
         "IMPORT_FILE_CONTENT_MISMATCH"),
        ("xml-disguised.xls",
         b'<?xml version="1.0"?><Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"/>',
         "IMPORT_FILE_CONTENT_MISMATCH"),
        ("empty.xls", b"", "IMPORT_FILE_EMPTY"),
        ("encrypted.xls", _synthetic_cfb({"Workbook": _synthetic_globals(encrypted=True)}),
         "IMPORT_FILE_ENCRYPTED"),
        ("vba.xls",
         _synthetic_cfb({"Workbook": _synthetic_globals(), "_VBA_PROJECT_CUR": b"vba"}),
         "IMPORT_FILE_MACRO_NOT_ALLOWED"),
        ("xl4-macro.xls", _synthetic_cfb({"Workbook": _synthetic_globals(macro_sheet=True)}),
         "IMPORT_FILE_MACRO_NOT_ALLOWED"),
    ],
)
def test_synthetic_invalid_sources_fail_closed_with_stable_codes(
    tmp_path: Path, filename: str, content: bytes, code: str
) -> None:
    path = tmp_path / filename
    path.write_bytes(content)

    with pytest.raises(WorkbookSourceError) as exc_info:
        open_source_workbook(path)
    assert exc_info.value.code == code

    detection = detect_excel_format(path)
    assert detection.format_type == FormatType.UNKNOWN
    assert detection.error_code == code

    payload = _parse_payload(path)
    assert payload["exception"] is None
    assert [issue["code"] for issue in payload["errors"]] == [code]

    with pytest.raises(WorkbookInspectionError) as inspection_error:
        inspect_workbook(path)
    assert [issue.code for issue in inspection_error.value.issues] == [code]


def test_xls_cell_types_are_normalized_like_xlsx(tmp_path: Path) -> None:
    import xlwt  # type: ignore[import-untyped]

    synthetic = xlwt.Workbook()
    sheet = synthetic.add_sheet("Data")
    sheet.write(0, 0, "text")
    sheet.write(0, 1, 4.0)
    sheet.write(0, 2, True)
    sheet.write(0, 3, 4.25)
    # xlwt's write("") emits a BLANK record; force a real empty-string LABELSST.
    sheet.row(0).set_cell_text(4, "", xlwt.Style.default_style)
    sheet.row(1).set_cell_error(1, "#DIV/0!")
    sheet.write_merge(2, 2, 0, 2, "merged")
    date_style = xlwt.easyxf(num_format_str="YYYY-MM-DD")
    sheet.write(3, 0, 46000.0, date_style)
    path = tmp_path / "synthetic-errors.xls"
    synthetic.save(str(path))

    loaded = open_source_workbook(path, read_only=False)
    worksheet = loaded.workbook["Data"]

    assert worksheet["A1"].value == "text"
    assert worksheet["B1"].value == 4
    assert isinstance(worksheet["B1"].value, int)
    assert worksheet["C1"].value is True
    assert worksheet["D1"].value == 4.25
    assert worksheet["E1"].value == ""
    assert worksheet["A3"].value == "merged"
    assert [str(cell_range) for cell_range in worksheet.merged_cells.ranges] == ["A3:C3"]
    assert worksheet["A4"].value.isoformat().startswith("2025-12-09")
    assert worksheet["B2"].value is None
    assert [(issue.code, issue.sheet, issue.cell) for issue in loaded.issues] == [
        ("XLS_CELL_ERROR", "Data", "B2")
    ]


def test_xls_conversion_is_bounded_by_time_and_cell_budget(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from worker_python.parser import workbook_source

    slow = tmp_path / "slow.xls"
    shutil.copyfile(EQUIVALENCE_DIR / "CAAU8011090 UNLOADING PLAN.xls", slow)
    with pytest.raises(WorkbookSourceError) as timeout:
        open_source_workbook(slow, deadline_seconds=-1)
    assert timeout.value.code == "XLS_CONVERSION_TIMEOUT"

    large = tmp_path / "large.xls"
    shutil.copyfile(EQUIVALENCE_DIR / "CAAU8011090 UNLOADING PLAN.xls", large)
    monkeypatch.setattr(workbook_source, "MAX_XLS_CELLS", 10)
    with pytest.raises(WorkbookSourceError) as limit:
        open_source_workbook(large)
    assert limit.value.code == "XLS_CONVERSION_LIMIT_EXCEEDED"
    payload = _parse_payload(large)
    assert payload["exception"] is None
    assert [issue["code"] for issue in payload["errors"]] == ["XLS_CONVERSION_LIMIT_EXCEEDED"]

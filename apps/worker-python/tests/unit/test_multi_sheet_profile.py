"""FILE-UPLOAD-03: multi-sheet parser-profile contract v2 and the consolidated rule.

Real samples:
- ``samples/unloading-plans/ECMU6316061B.xls``: one container split over the sheets
  ``EAST`` and ``WEST``; header on row 2, an unlabeled total as the last row.
- ``samples/unloading-plans/ZCSU9025988B unloading plan.xlsx``: built-in layout whose
  file name carries the consolidated marker.

Expected values are derived from the workbook itself, and only counts are asserted,
so no business values are copied into the repository. The SYNTHETIC workbooks built
in ``tmp_path`` only exercise the negative boundaries (header mismatch, container
conflict, total mismatch, suffix rules); they are never used as business evidence.
"""

from __future__ import annotations

import json
from collections import Counter
from decimal import Decimal
from pathlib import Path
from typing import Any

import pytest
from openpyxl import Workbook  # type: ignore[import-untyped]
from typer.testing import CliRunner

from worker_python.cli import app

from worker_python.imports import compute_sha256
from worker_python.parser import parse_bestar_receiving, parse_unloading_plan_cn
from worker_python.parser.workbook_source import open_source_workbook
from worker_python.parser_profiles import (
    MappingDefinitionV2,
    ProfileDefinitionError,
    execute_mapping,
    validate_mapping_definition,
)

REPO_ROOT = Path(__file__).resolve().parents[4]
SAMPLE_DIR = REPO_ROOT / "samples" / "unloading-plans"
EAST_WEST_SAMPLE = SAMPLE_DIR / "ECMU6316061B.xls"
ZCSU_SAMPLE = SAMPLE_DIR / "ZCSU9025988B unloading plan.xlsx"
PROFILE_FIXTURE = (
    REPO_ROOT
    / "apps"
    / "worker-python"
    / "tests"
    / "fixtures"
    / "parser_profiles"
    / "east-west-multi-sheet-v2.json"
)
IDENTITY_COLUMNS = range(0, 5)  # JOB NO., METHOD, Address, Shipment Id, Reference Id
PCS, GW, VOL, ADDRESS = 5, 6, 7, 2


def _definition() -> dict[str, Any]:
    return json.loads(PROFILE_FIXTURE.read_text(encoding="utf-8"))


def _run(path: Path, definition: dict[str, Any], filename: str | None = None) -> Any:
    return execute_mapping(
        path,
        definition,
        replay_input_hash=compute_sha256(path),
        original_filename=filename,
    )


def _sheet_rows(path: Path) -> dict[str, list[tuple[Any, ...]]]:
    source = open_source_workbook(path, read_only=True, data_only=True)
    try:
        return {
            sheet.title: [
                row
                for row in sheet.iter_rows(min_row=3, max_col=10, values_only=True)
                if any(value not in (None, "") for value in row)
            ]
            for sheet in source.workbook.worksheets
        }
    finally:
        source.close()


def test_v2_definition_validates_and_v1_stays_v1() -> None:
    definition = validate_mapping_definition(_definition())
    assert isinstance(definition, MappingDefinitionV2)
    with pytest.raises(ProfileDefinitionError) as exc:
        validate_mapping_definition(
            {**_definition(), "sheets": {"mode": "names", "names": []}}
        )
    assert "MAPPING_SHEET_SELECTOR_INVALID" in {issue.code for issue in exc.value.issues}
    with pytest.raises(ProfileDefinitionError) as exc:
        validate_mapping_definition(
            {
                **_definition(),
                "container": {
                    "scope": "workbook",
                    "sources": [{"kind": "column", "header": "Address"}],
                },
            }
        )
    assert "MAPPING_CONTAINER_CELL_REQUIRED" in {issue.code for issue in exc.value.issues}
    # The new predicate is not part of the immutable v1 contract.
    with pytest.raises(ProfileDefinitionError):
        validate_mapping_definition(
            {
                **{key: value for key, value in _definition().items() if key != "sheets"},
                "schemaVersion": "parser-profile-mapping-v1",
                "sheet": {"index": 0},
            }
        )


def test_real_two_sheet_workbook_concatenates_every_detail_row() -> None:
    rows = _sheet_rows(EAST_WEST_SAMPLE)
    assert list(rows) == ["EAST", "WEST"]
    # The last non-empty row of each sheet is its unlabeled total.
    details = {name: sheet_rows[:-1] for name, sheet_rows in rows.items()}
    totals = {name: sheet_rows[-1] for name, sheet_rows in rows.items()}
    for total in totals.values():
        assert all(total[column] in (None, "") for column in IDENTITY_COLUMNS)

    result = _run(EAST_WEST_SAMPLE, _definition(), "ECMU6316061B.xls")

    assert result.errors == ()
    assert len(result.lines) == sum(len(sheet_rows) for sheet_rows in details.values())
    assert len({line.rowNumber for line in result.lines}) == len(result.lines)
    assert result.rawMetadata["sourceSheets"] == ["EAST", "WEST"]
    assert result.rawMetadata["mappingSchemaVersion"] == "parser-profile-mapping-v2"

    # Weight and volume reconcile with the bottom totals of both sheets.
    for column, field in ((GW, "weight"), (VOL, "volumeCbm")):
        expected = sum(Decimal(str(total[column])) for total in totals.values())
        observed = sum(Decimal(str(getattr(line, field))) for line in result.lines)
        assert abs(expected - observed) < Decimal("0.01")
    assert sum(line.cartons or 0 for line in result.lines) == sum(
        row[PCS] for sheet_rows in details.values() for row in sheet_rows
    )

    # Destination distribution equals the source column.
    source_destinations = Counter(
        str(row[ADDRESS]).strip()
        for sheet_rows in details.values()
        for row in sheet_rows
        if row[ADDRESS] not in (None, "")
    )
    parsed_destinations = Counter(
        line.destinationCode for line in result.lines if line.destinationCode
    )
    assert parsed_destinations == source_destinations

    # The real file's bottom carton totals differ from the detail sums (weight and
    # volume agree). That difference is reported per sheet, never dropped silently.
    summary_rows = result.rawMetadata["summaryRows"]
    assert [(item["sheet"], item["matched"]) for item in summary_rows] == [
        ("EAST", False),
        ("WEST", False),
    ]
    for item in summary_rows:
        assert {total["header"]: total["matched"] for total in item["totals"]} == {
            "PCS": False,
            "GW": True,
            "VOL": True,
        }
    mismatches = [w for w in result.warnings if w.code == "SUMMARY_ROW_TOTAL_MISMATCH"]
    assert [w.params["sheet"] for w in mismatches] == ["EAST", "WEST"]
    assert all(w.params["headers"] == ["PCS"] for w in mismatches)


def test_real_sample_container_number_drops_b_and_marks_consolidated() -> None:
    result = _run(EAST_WEST_SAMPLE, _definition(), "ECMU6316061B.xls")
    assert result.containerNo == "ECMU6316061"
    assert result.consolidated is True
    assert result.consolidatedSource == "filename"
    assert not {w.code for w in result.warnings} & {
        "CONTAINER_NO_FILENAME_MISMATCH",
        "CONTAINER_NO_SUFFIX_UNKNOWN",
    }


def test_real_sample_storage_name_alone_does_not_mark_consolidated(tmp_path: Path) -> None:
    stored = tmp_path / "upload-0123456789ab.xls"
    stored.write_bytes(EAST_WEST_SAMPLE.read_bytes())
    result = _run(stored, _definition())
    assert result.containerNo == "ECMU6316061"
    assert result.consolidated is False


def test_real_sample_shipment_fields_and_placeholders() -> None:
    result = _run(EAST_WEST_SAMPLE, _definition(), "ECMU6316061B.xls")
    lines_with_fba = [line for line in result.lines if line.fbaShipmentId]
    assert lines_with_fba
    assert all(line.weightKg is not None for line in result.lines)
    codes = Counter(w.code for line in result.lines for w in line.shipmentWarnings)
    # "PO后补" is treated as missing; "1,2" stays as written with a warning.
    assert codes["REFERENCE_MULTIPLE_IN_CELL"] >= 1
    assert all("后补" not in (line.referenceNo or "") for line in result.lines)
    multi = [
        line
        for line in result.lines
        if any(w.code == "REFERENCE_MULTIPLE_IN_CELL" for w in line.shipmentWarnings)
    ]
    assert all(line.referenceNo and "," in line.referenceNo for line in multi)


# ---- SYNTHETIC boundary fixtures -------------------------------------------------

HEADER = ["JOB NO.", "METHOD", "Address", "Shipment Id", "Reference Id", "PCS", "GW", "VOL"]


def _synthetic_workbook(
    path: Path,
    sheets: dict[str, dict[str, Any]],
) -> Path:
    """SYNTHETIC: two-sheet layout with made-up values (TEST container numbers)."""

    workbook = Workbook()
    workbook.remove(workbook.active)
    for name, spec in sheets.items():
        sheet = workbook.create_sheet(name)
        sheet.append(["CONTAINERS", spec.get("container", "TEST1234567")])
        sheet.append(spec.get("header", HEADER))
        for row in spec["rows"]:
            sheet.append(row)
    workbook.save(path)
    return path


def _rows(total: tuple[int, float, float] | None = (3, 30.0, 0.6)) -> list[list[Any]]:
    rows: list[list[Any]] = [
        ["J1", "TRUCK", "TST1", "FBATEST00001", "REF1", 1, 10.0, 0.2],
        [None] * 8,
        ["J2", "TRUCK", "TST2", "FBATEST00002", "REF2", 2, 20.0, 0.4],
    ]
    if total is not None:
        rows.append([None, None, None, None, None, *total])
    return rows


def test_synthetic_matching_totals_are_skipped_and_recorded(tmp_path: Path) -> None:
    path = _synthetic_workbook(
        tmp_path / "TEST1234567.xlsx",
        {"EAST": {"rows": _rows()}, "WEST": {"rows": _rows()}},
    )
    result = _run(path, _definition(), "TEST1234567.xlsx")
    assert result.errors == ()
    assert len(result.lines) == 4
    assert [item["matched"] for item in result.rawMetadata["summaryRows"]] == [True, True]
    assert "SUMMARY_ROW_TOTAL_MISMATCH" not in {w.code for w in result.warnings}
    assert result.consolidated is False


def test_synthetic_total_mismatch_warns_and_never_drops_silently(tmp_path: Path) -> None:
    path = _synthetic_workbook(
        tmp_path / "TEST1234567.xlsx",
        {"EAST": {"rows": _rows((99, 30.0, 0.6))}, "WEST": {"rows": _rows()}},
    )
    result = _run(path, _definition(), "TEST1234567.xlsx")
    mismatches = [w for w in result.warnings if w.code == "SUMMARY_ROW_TOTAL_MISMATCH"]
    assert len(mismatches) == 1
    assert mismatches[0].params == {"sheet": "EAST", "headers": ["PCS"]}
    assert len(result.lines) == 4


def test_synthetic_numbers_only_row_inside_data_stays_a_detail_row(
    tmp_path: Path,
) -> None:
    rows = _rows()
    rows.insert(1, [None, None, None, None, None, 5, 50.0, 1.0])
    path = _synthetic_workbook(
        tmp_path / "TEST1234567.xlsx",
        {"EAST": {"rows": rows[:-1] + [[None] * 5 + [8, 80.0, 1.6]]}, "WEST": {"rows": _rows()}},
    )
    result = _run(path, _definition(), "TEST1234567.xlsx")
    assert len(result.lines) == 5
    assert "MISSING_DESTINATION" in {w.code for w in result.warnings}
    assert [item["matched"] for item in result.rawMetadata["summaryRows"]] == [True, True]


def test_synthetic_header_mismatch_fails_the_whole_mapping(tmp_path: Path) -> None:
    moved = ["JOB NO.", "METHOD", "Shipment Id", "Address", "Reference Id", "PCS", "GW", "VOL"]
    path = _synthetic_workbook(
        tmp_path / "TEST1234567.xlsx",
        {"EAST": {"rows": _rows()}, "WEST": {"rows": _rows(), "header": moved}},
    )
    result = _run(path, _definition(), "TEST1234567.xlsx")
    assert [issue.code for issue in result.errors] == ["MAPPING_SHEET_HEADER_MISMATCH"]
    assert result.errors[0].params["sheet"] == "WEST"
    assert result.lines == ()


def test_synthetic_container_conflict_between_sheets(tmp_path: Path) -> None:
    path = _synthetic_workbook(
        tmp_path / "plan.xlsx",
        {
            "EAST": {"rows": _rows(), "container": "TEST1234567"},
            "WEST": {"rows": _rows(), "container": "TEST7654321"},
        },
    )
    result = _run(path, _definition(), "plan.xlsx")
    codes = [issue.code for issue in result.errors]
    assert "MAPPING_CONTAINER_CONFLICT" in codes
    assert result.containerNo is None


def test_synthetic_b_on_one_sheet_is_the_same_container(tmp_path: Path) -> None:
    path = _synthetic_workbook(
        tmp_path / "plan.xlsx",
        {
            "EAST": {"rows": _rows(), "container": "TEST1234567B"},
            "WEST": {"rows": _rows(), "container": "TEST1234567"},
        },
    )
    result = _run(path, _definition(), "plan.xlsx")
    assert result.errors == ()
    assert result.containerNo == "TEST1234567"
    assert result.consolidated is True
    assert result.consolidatedSource == "content"


def test_synthetic_filename_mismatch_and_unknown_suffix(tmp_path: Path) -> None:
    path = _synthetic_workbook(
        tmp_path / "plan.xlsx",
        {"EAST": {"rows": _rows()}, "WEST": {"rows": _rows()}},
    )
    mismatch = _run(path, _definition(), "TEST7654321B.xlsx")
    assert mismatch.containerNo == "TEST1234567"
    assert mismatch.consolidated is False
    assert "CONTAINER_NO_FILENAME_MISMATCH" in {w.code for w in mismatch.warnings}

    suffix_path = _synthetic_workbook(
        tmp_path / "suffix.xlsx",
        {
            "EAST": {"rows": _rows(), "container": "TEST1234567C"},
            "WEST": {"rows": _rows(), "container": "TEST1234567C"},
        },
    )
    unknown = _run(suffix_path, _definition(), "suffix.xlsx")
    assert unknown.containerNo == "TEST1234567C"
    assert unknown.consolidated is False
    assert "CONTAINER_NO_SUFFIX_UNKNOWN" in {w.code for w in unknown.warnings}


# ---- built-in parsers --------------------------------------------------------------


def test_builtin_real_sample_with_b_in_filename_is_consolidated() -> None:
    result = parse_unloading_plan_cn(ZCSU_SAMPLE)
    assert result.errors == ()
    assert result.containerNo == "ZCSU9025988"
    assert result.consolidated is True
    assert result.consolidatedSource in {"filename", "content"}


@pytest.mark.parametrize(
    "name",
    [
        "CAAU8011090 UNLOADING PLAN.xlsx",
        "Unloading Plan SMCU1012780.xlsx",
        "TXGU5580229 UNLOADING PLAN.xlsx",
    ],
)
def test_builtin_real_samples_without_b_are_unchanged(name: str) -> None:
    result = parse_unloading_plan_cn(SAMPLE_DIR / name)
    assert result.containerNo is not None
    assert result.containerNo in name.upper()
    assert result.consolidated is False
    assert result.consolidatedSource is None


def test_builtin_bestar_receiving_uses_the_shared_rule() -> None:
    result = parse_bestar_receiving(SAMPLE_DIR / "137675 JXJU3246131  PO#3404  BESTAR.xlsx")
    assert result.containerNo == "JXJU3246131"
    assert result.consolidated is False


def test_builtin_original_filename_overrides_the_storage_name(tmp_path: Path) -> None:
    stored = tmp_path / "upload-0123456789ab.xlsx"
    stored.write_bytes(ZCSU_SAMPLE.read_bytes())
    without = parse_unloading_plan_cn(stored)
    with_name = parse_unloading_plan_cn(stored, ZCSU_SAMPLE.name)
    # This sample names the container only in its file name, so the storage name
    # alone loses it: the worker must receive the original upload name.
    assert without.containerNo is None
    assert with_name.containerNo == "ZCSU9025988"
    assert with_name.consolidated is True
    assert with_name.consolidatedSource == "filename"


def test_parse_file_cli_reports_the_original_filename(tmp_path: Path) -> None:
    stored = tmp_path / "upload-0123456789ab.xlsx"
    stored.write_bytes(ZCSU_SAMPLE.read_bytes())
    result = CliRunner().invoke(
        app,
        [
            "parse-file",
            "--input-file",
            str(stored),
            "--original-filename",
            ZCSU_SAMPLE.name,
        ],
    )
    assert result.exit_code == 0
    payload = json.loads(result.stdout)
    assert payload["original_filename"] == ZCSU_SAMPLE.name
    assert payload["parsed_result"]["containerNo"] == "ZCSU9025988"
    assert payload["parsed_result"]["consolidated"] is True

"""AMZ-POD-04 Warehouse List reader tests.

Workbooks built here are SYNTHETIC boundary fixtures (codes ``TST*``, invented
addresses). The real office template is only checked for row counts and is
skipped when the git-ignored sample is not present.
"""

from __future__ import annotations

import json
import zipfile
from pathlib import Path

import openpyxl
import pytest
from typer.testing import CliRunner

from worker_python.cli import FC_WAREHOUSE_LIST_EXIT_CODE, app
from worker_python.pod.warehouse_list import (
    FC_IMPORT_FILE_INVALID,
    FC_IMPORT_MACRO_REJECTED,
    FC_IMPORT_SHEET_INVALID,
    WarehouseListError,
    read_warehouse_list,
)

REAL_TEMPLATE = Path(__file__).resolve().parents[4] / "samples" / "templates" / "POD 模版.xlsx"


def _workbook(path: Path, *, sheet: str = "Warehouse List", header=None, rows=()) -> Path:
    workbook = openpyxl.Workbook()
    workbook.active.title = "shipments-template"
    target = workbook.create_sheet(sheet)
    target.append(header or ["Warehouse#", "POD Address", "Address", "Postal Code"])
    for index, row in enumerate(rows, start=2):
        code, address = row
        target.append([code, f'=A{index}&", "&C{index}', address, f"=RIGHT(C{index},7)"])
    workbook.save(path)
    return path


def test_reads_raw_code_and_address_and_ignores_formula_columns(tmp_path: Path) -> None:
    path = _workbook(
        tmp_path / "list.xlsx",
        rows=[
            (" tst1 ", "100 Synthetic Way, Testville, AB T0T 0T0"),
            (None, None),
            ("TST2", "200 Synthetic Rd, Testville, AB"),
            (12345, "300 Numeric Code Ave, Testville, AB T1T 1T1"),
        ],
    )
    rows = read_warehouse_list(path)
    assert [row.to_dict() for row in rows] == [
        {"rowNo": 2, "code": "tst1", "address": "100 Synthetic Way, Testville, AB T0T 0T0"},
        {"rowNo": 4, "code": "TST2", "address": "200 Synthetic Rd, Testville, AB"},
        {"rowNo": 5, "code": "12345", "address": "300 Numeric Code Ave, Testville, AB T1T 1T1"},
    ]


def test_missing_sheet_or_header_is_sheet_invalid(tmp_path: Path) -> None:
    with pytest.raises(WarehouseListError) as missing_sheet:
        read_warehouse_list(_workbook(tmp_path / "a.xlsx", sheet="Other", rows=[("TST1", "x")]))
    assert missing_sheet.value.code == FC_IMPORT_SHEET_INVALID

    with pytest.raises(WarehouseListError) as missing_header:
        read_warehouse_list(
            _workbook(tmp_path / "b.xlsx", header=["Warehouse#", "POD Address"], rows=[])
        )
    assert missing_header.value.code == FC_IMPORT_SHEET_INVALID


def test_non_zip_and_macro_packages_are_rejected(tmp_path: Path) -> None:
    fake = tmp_path / "fake.xlsx"
    fake.write_bytes(b"not a workbook")
    with pytest.raises(WarehouseListError) as invalid:
        read_warehouse_list(fake)
    assert invalid.value.code == FC_IMPORT_FILE_INVALID

    plain = _workbook(tmp_path / "plain.xlsx", rows=[("TST1", "x")])
    macro = tmp_path / "macro.xlsx"
    with zipfile.ZipFile(plain) as source, zipfile.ZipFile(macro, "w") as target:
        for item in source.infolist():
            target.writestr(item, source.read(item.filename))
        target.writestr("xl/vbaProject.bin", b"\x00")
    with pytest.raises(WarehouseListError) as rejected:
        read_warehouse_list(macro)
    assert rejected.value.code == FC_IMPORT_MACRO_REJECTED


def test_cli_emits_json_and_stable_error_codes(tmp_path: Path) -> None:
    runner = CliRunner()
    ok = runner.invoke(
        app,
        ["fc-warehouse-list-read", "--file", str(_workbook(tmp_path / "ok.xlsx", rows=[("TST1", "A")]))],
    )
    assert ok.exit_code == 0
    assert json.loads(ok.stdout) == {
        "rows": [{"address": "A", "code": "TST1", "rowNo": 2}],
        "sheet": "Warehouse List",
        "status": "OK",
    }

    bad = runner.invoke(
        app,
        ["fc-warehouse-list-read", "--file", str(_workbook(tmp_path / "bad.xlsx", sheet="X"))],
    )
    assert bad.exit_code == FC_WAREHOUSE_LIST_EXIT_CODE
    assert json.loads(bad.stdout) == {"code": FC_IMPORT_SHEET_INVALID, "field": "sheet", "status": "ERROR"}


@pytest.mark.skipif(not REAL_TEMPLATE.exists(), reason="real POD template is a git-ignored sample")
def test_real_template_row_count() -> None:
    rows = read_warehouse_list(REAL_TEMPLATE)
    assert len(rows) == 28
    assert all(row.code and row.address for row in rows)

"""AMZ-POD-04: read the ``Warehouse List`` sheet of an office POD workbook.

The worker only extracts raw cell text: ``Warehouse#`` and ``Address`` per row.
Normalization (code, postal code), classification against the database and
every business decision stay in the API, so one place owns the rules.

The ``POD Address`` and ``Postal Code`` columns are formulas in the template
(``=A2&", "&C2`` and ``=RIGHT(C2,7)``) and are ignored on purpose. Errors carry
stable codes only, never cell values.
"""

from __future__ import annotations

import zipfile
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import openpyxl

WAREHOUSE_LIST_SHEET = "Warehouse List"
CODE_HEADER = "warehouse#"
ADDRESS_HEADER = "address"
HEADER_SCAN_ROWS = 10
MAX_DATA_ROWS = 1000

FC_IMPORT_FILE_INVALID = "FC_IMPORT_FILE_INVALID"
FC_IMPORT_MACRO_REJECTED = "FC_IMPORT_MACRO_REJECTED"
FC_IMPORT_SHEET_INVALID = "FC_IMPORT_SHEET_INVALID"
FC_IMPORT_TOO_MANY_ROWS = "FC_IMPORT_TOO_MANY_ROWS"


class WarehouseListError(Exception):
    def __init__(self, code: str, *, field: str | None = None) -> None:
        super().__init__(code if field is None else f"{code}:{field}")
        self.code = code
        self.field = field

    def to_dict(self) -> dict[str, str]:
        payload = {"status": "ERROR", "code": self.code}
        if self.field is not None:
            payload["field"] = self.field
        return payload


@dataclass(frozen=True)
class WarehouseListRow:
    row_no: int
    code: str
    address: str

    def to_dict(self) -> dict[str, Any]:
        return {"rowNo": self.row_no, "code": self.code, "address": self.address}


def _assert_plain_xlsx(path: Path) -> None:
    try:
        with zipfile.ZipFile(path) as archive:
            names = {name.lower() for name in archive.namelist()}
            content_types = (
                archive.read("[Content_Types].xml").decode("utf-8", "replace")
                if "[content_types].xml" in names
                else ""
            )
    except (OSError, zipfile.BadZipFile):
        raise WarehouseListError(FC_IMPORT_FILE_INVALID) from None
    if "[content_types].xml" not in names or "xl/workbook.xml" not in names:
        raise WarehouseListError(FC_IMPORT_FILE_INVALID)
    if any(name.endswith("vbaproject.bin") for name in names) or "macroenabled" in content_types.lower():
        raise WarehouseListError(FC_IMPORT_MACRO_REJECTED)


def _cell_text(value: Any) -> str:
    if value is None:
        return ""
    if isinstance(value, float) and value.is_integer():
        value = int(value)
    return str(value).strip()


def read_warehouse_list(path: Path) -> list[WarehouseListRow]:
    """Return the non-blank data rows of the ``Warehouse List`` sheet."""
    _assert_plain_xlsx(path)
    try:
        workbook = openpyxl.load_workbook(path, read_only=True, data_only=False)
    except Exception:  # openpyxl raises many types for corrupt packages
        raise WarehouseListError(FC_IMPORT_FILE_INVALID) from None
    try:
        if WAREHOUSE_LIST_SHEET not in workbook.sheetnames:
            raise WarehouseListError(FC_IMPORT_SHEET_INVALID, field="sheet")
        sheet = workbook[WAREHOUSE_LIST_SHEET]
        rows = sheet.iter_rows(values_only=True)

        header_row_no = 0
        code_index = address_index = -1
        for row_no, values in enumerate(rows, start=1):
            headers = [_cell_text(value).lower() for value in values]
            if CODE_HEADER in headers and ADDRESS_HEADER in headers:
                header_row_no = row_no
                code_index = headers.index(CODE_HEADER)
                address_index = headers.index(ADDRESS_HEADER)
                break
            if row_no >= HEADER_SCAN_ROWS:
                break
        if header_row_no == 0:
            raise WarehouseListError(FC_IMPORT_SHEET_INVALID, field="header")

        result: list[WarehouseListRow] = []
        for row_no, values in enumerate(rows, start=header_row_no + 1):
            code = _cell_text(values[code_index]) if code_index < len(values) else ""
            address = _cell_text(values[address_index]) if address_index < len(values) else ""
            if not code and not address:
                continue
            if len(result) >= MAX_DATA_ROWS:
                raise WarehouseListError(FC_IMPORT_TOO_MANY_ROWS)
            result.append(WarehouseListRow(row_no=row_no, code=code, address=address))
        return result
    finally:
        workbook.close()

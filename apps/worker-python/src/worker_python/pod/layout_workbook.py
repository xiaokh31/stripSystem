"""Sanitized Delivery Order layout workbook: one-time derivation and preflight.

The office template (``samples/templates/POD 模版.xlsx``) is read once, by a
human-run command, to derive ``templates/pod/amazon-delivery-order-layout-v1.xlsx``.
The derivation keeps one page block of sheet ``1Page`` (styles, column widths,
row heights, merges and static labels) and drops everything else. The original
template is never modified and never read at runtime.
"""

from __future__ import annotations

import hashlib
import io
import json
import re
import zipfile
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Any

import openpyxl
from openpyxl.packaging.core import DocumentProperties
from openpyxl.packaging.custom import CustomPropertyList
from openpyxl.styles import Font
from openpyxl.workbook.defined_name import DefinedNameDict
from openpyxl.worksheet.pagebreak import Break
from openpyxl.worksheet.properties import PageSetupProperties

from worker_python.pod.errors import POD_RENDER_LAYOUT_INVALID, PodRenderError
from worker_python.pod.layout import BLOCK_ROWS, FIRST_DETAIL_ROW, FOOTER_FIRST_ROW, LAST_DETAIL_ROW, TOTAL_ROW

LAYOUT_VERSION = "amazon-delivery-order-layout-v1"
SYSTEM_AUTHOR = "Bestar Warehouse System"
FIXED_TIMESTAMP = datetime(2026, 12, 10, 0, 0, 0)
FIXED_TIMESTAMP_TEXT = b"2026-12-10T00:00:00Z"
SOURCE_SHEET = "1Page"
LAYOUT_SHEET = "Delivery Order"
LAYOUT_COLUMNS = 8

WORKER_ROOT = Path(__file__).resolve().parents[3]
LAYOUT_WORKBOOK_PATH = WORKER_ROOT / "templates" / "pod" / f"{LAYOUT_VERSION}.xlsx"
LAYOUT_WORKBOOK_MANIFEST_PATH = WORKER_ROOT / "templates" / "pod" / f"{LAYOUT_VERSION}.json"

#: Static labels of one page block, normalized (trailing spaces and the blank
#: lines that pushed the ISA label to the top are removed).
STATIC_LABELS: dict[str, str] = {
    "A1": "DELIVERY ORDER",
    "A2": "Fulfillment Center:",
    "B3": "Pallet\nCount",
    "C3": "Ctns",
    "D3": "Shipment ID",
    "F3": "Ref#",
    "G3": "WEIGHT",
    "H3": "Delivery Date",
    "A39": "Total",
    "A40": "Fulfillment Center:",
    "E40": "Shipment Appointment (ISA):",
    "A41": "Inbound Shipment Appointment (ISA) ID:",
    "A43": "AMAZON Please stamp and sign:\nTime In:",
    "A44": "Time Out:",
}

#: Value cells the renderer writes in every page block.
VALUE_CELLS: dict[str, str] = {
    "pageLabel": "A3",
    "address": "B2",
    "deliveryDate": "H4",
    "totalPallets": "B39",
    "totalCartons": "C39",
    "fulfillmentCenterCode": "B40",
    "isaId": "A42",
    "barcodeArea": "E41:H44",
    "detailContainer": "A",
    "detailPallets": "B",
    "detailCartons": "C",
    "detailShipmentId": "D",
    "detailReference": "F",
    "detailWeight": "G",
}


@dataclass(frozen=True)
class LayoutWorkbookAudit:
    manifest: dict[str, Any]
    output_path: Path


def normalize_xlsx_package(data: bytes) -> bytes:
    """Re-zip an xlsx with fixed entry times and fixed core timestamps."""
    source = zipfile.ZipFile(io.BytesIO(data))
    output = io.BytesIO()
    with zipfile.ZipFile(output, "w", compression=zipfile.ZIP_DEFLATED) as target:
        for info in source.infolist():
            content = source.read(info.filename)
            if info.filename == "docProps/core.xml":
                content = re.sub(
                    rb"(<dcterms:(?:created|modified)[^>]*>)[^<]*",
                    rb"\g<1>" + FIXED_TIMESTAMP_TEXT,
                    content,
                )
            entry = zipfile.ZipInfo(info.filename, date_time=(1980, 1, 1, 0, 0, 0))
            entry.compress_type = zipfile.ZIP_DEFLATED
            entry.external_attr = 0o644 << 16
            target.writestr(entry, content, compresslevel=9)
    return output.getvalue()


def system_properties() -> DocumentProperties:
    return DocumentProperties(
        creator=SYSTEM_AUTHOR,
        lastModifiedBy=SYSTEM_AUTHOR,
        title="Delivery Order",
        created=FIXED_TIMESTAMP,
        modified=FIXED_TIMESTAMP,
    )


def apply_print_setup(sheet: Any, *, pages: int) -> None:
    sheet.page_setup.paperSize = sheet.PAPERSIZE_LETTER
    sheet.page_setup.orientation = sheet.ORIENTATION_PORTRAIT
    sheet.page_setup.fitToWidth = 1
    sheet.page_setup.fitToHeight = 0
    sheet.page_setup.scale = None
    sheet.sheet_properties.pageSetUpPr = PageSetupProperties(fitToPage=True)
    sheet.row_breaks.brk = []
    for page in range(1, pages):
        sheet.row_breaks.append(Break(id=page * BLOCK_ROWS))


def _package_counts(data: bytes) -> dict[str, int]:
    with zipfile.ZipFile(io.BytesIO(data)) as package:
        names = package.namelist()
        workbook_xml = package.read("xl/workbook.xml").decode("utf-8")
    return {
        "external_links": sum(1 for name in names if "externalLink" in name)
        + workbook_xml.count("<externalReference"),
        "images": sum(1 for name in names if name.startswith("xl/media/")),
        "vba_parts": sum(1 for name in names if "vbaProject" in name),
        "custom_properties": int("docProps/custom.xml" in names),
        "defined_names": len(re.findall(r"<definedName[\s>]", workbook_xml)),
    }


def derive_layout_workbook(*, template_path: Path, output_path: Path, manifest_path: Path) -> LayoutWorkbookAudit:
    source_bytes = template_path.read_bytes()
    workbook = openpyxl.load_workbook(io.BytesIO(source_bytes), keep_links=False)
    removed_sheets = [name for name in workbook.sheetnames if name != SOURCE_SHEET]
    removed = {
        "sheets": len(removed_sheets),
        "images": 0,
        "formulas": 0,
        "business_values": 0,
        "rows_outside_block": 0,
        "columns_outside_block": 0,
    }
    for name in removed_sheets:
        del workbook[name]
    sheet = workbook[SOURCE_SHEET]
    sheet.title = LAYOUT_SHEET
    removed["images"] = len(sheet._images)
    sheet._images = []
    sheet._charts = []
    sheet.conditional_formatting._cf_rules.clear()
    sheet.data_validations.dataValidation = []
    if sheet.max_row > BLOCK_ROWS:
        removed["rows_outside_block"] = sheet.max_row - BLOCK_ROWS
        sheet.delete_rows(BLOCK_ROWS + 1, sheet.max_row - BLOCK_ROWS)
    if sheet.max_column > LAYOUT_COLUMNS:
        removed["columns_outside_block"] = sheet.max_column - LAYOUT_COLUMNS
        sheet.delete_cols(LAYOUT_COLUMNS + 1, sheet.max_column - LAYOUT_COLUMNS)
    for key in [key for key in sheet.column_dimensions if openpyxl.utils.column_index_from_string(key) > LAYOUT_COLUMNS]:
        del sheet.column_dimensions[key]
    for key in [key for key in sheet.row_dimensions if key > BLOCK_ROWS]:
        del sheet.row_dimensions[key]

    for row in sheet.iter_rows(min_row=1, max_row=BLOCK_ROWS, max_col=LAYOUT_COLUMNS):
        for cell in row:
            if cell.coordinate in STATIC_LABELS:
                cell.value = STATIC_LABELS[cell.coordinate]
            elif cell.value is not None:
                if isinstance(cell.value, str) and cell.value.startswith("="):
                    removed["formulas"] += 1
                else:
                    removed["business_values"] += 1
                cell.value = None
            if cell.has_style and cell.font is not None and cell.font.name not in (None, "Arial"):
                # The template's "Arial Bold" face name prints as regular Arial in the
                # approved sample, so only the bold attribute decides weight. The
                # barcode font cell becomes plain Arial: the barcode is an image.
                is_barcode_font = cell.font.name == "barcode font"
                cell.font = Font(
                    name="Arial",
                    sz=14 if is_barcode_font else cell.font.sz,
                    b=bool(cell.font.b),
                    i=cell.font.i,
                    color=cell.font.color,
                )
    top = sheet["E40"]
    top.alignment = top.alignment.copy(vertical="top")

    workbook.defined_names = DefinedNameDict()
    sheet.defined_names.clear()
    sheet.print_area = None
    sheet.print_title_rows = None
    apply_print_setup(sheet, pages=1)
    sheet.oddHeader.center.text = None
    sheet.oddFooter.center.text = None
    workbook.properties = system_properties()
    workbook.custom_doc_props = CustomPropertyList()
    workbook.calculation.fullCalcOnLoad = True
    workbook.active = 0

    buffer = io.BytesIO()
    workbook.save(buffer)
    layout_bytes = normalize_xlsx_package(buffer.getvalue())
    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_bytes(layout_bytes)

    check = openpyxl.load_workbook(io.BytesIO(layout_bytes))
    check_sheet = check[LAYOUT_SHEET]
    values = {
        cell.coordinate: cell.value
        for row in check_sheet.iter_rows()
        for cell in row
        if cell.value is not None
    }
    counts = _package_counts(layout_bytes)
    sanitization = {
        "business_values": sum(1 for key, value in values.items() if STATIC_LABELS.get(key) != value),
        "custom_properties": counts["custom_properties"],
        "defined_names": counts["defined_names"],
        "external_links": counts["external_links"],
        "formulas": sum(1 for value in values.values() if isinstance(value, str) and value.startswith("=")),
        "hidden_sheets": sum(1 for ws in check.worksheets if ws.sheet_state != "visible"),
        "images": counts["images"] + len(check_sheet._images),
        "vba_parts": counts["vba_parts"],
    }
    manifest: dict[str, Any] = {
        "schema_version": 1,
        "layout_version": LAYOUT_VERSION,
        "layout_sha256": hashlib.sha256(layout_bytes).hexdigest(),
        "layout_size_bytes": len(layout_bytes),
        "source_reference_sha256": hashlib.sha256(source_bytes).hexdigest(),
        "source_sheet": SOURCE_SHEET,
        "sheet": LAYOUT_SHEET,
        "page_block": {
            "rows": BLOCK_ROWS,
            "columns": "A:H",
            "header_rows": [1, FIRST_DETAIL_ROW - 1],
            "detail_rows": [FIRST_DETAIL_ROW, LAST_DETAIL_ROW],
            "total_row": TOTAL_ROW,
            "footer_rows": [FOOTER_FIRST_ROW, BLOCK_ROWS],
        },
        "merges": sorted(str(item) for item in check_sheet.merged_cells.ranges),
        "value_cells": VALUE_CELLS,
        "static_labels": values,
        "removed_from_source": removed,
        "sanitization": sanitization,
        "author": SYSTEM_AUTHOR,
    }
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    return LayoutWorkbookAudit(manifest=manifest, output_path=output_path)


def load_layout_workbook_bytes(
    path: Path = LAYOUT_WORKBOOK_PATH,
    manifest_path: Path = LAYOUT_WORKBOOK_MANIFEST_PATH,
) -> bytes:
    """Return the layout workbook bytes after checking them against the manifest."""
    try:
        data = path.read_bytes()
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        raise PodRenderError(POD_RENDER_LAYOUT_INVALID) from None
    if (
        manifest.get("layout_version") != LAYOUT_VERSION
        or hashlib.sha256(data).hexdigest() != manifest.get("layout_sha256")
    ):
        raise PodRenderError(POD_RENDER_LAYOUT_INVALID)
    return data

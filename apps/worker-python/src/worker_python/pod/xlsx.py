"""Editable Delivery Order workbook built from the sanitized layout workbook."""

from __future__ import annotations

import io
from copy import copy

import openpyxl
from openpyxl.drawing.image import Image as XLImage
from openpyxl.drawing.spreadsheet_drawing import AnchorMarker, OneCellAnchor
from openpyxl.drawing.xdr import XDRPositiveSize2D
from openpyxl.packaging.custom import CustomPropertyList
from openpyxl.utils.units import pixels_to_EMU

from worker_python.pod.barcode import barcode_png, png_size
from worker_python.pod.layout import (
    BLOCK_ROWS,
    FIRST_DETAIL_ROW,
    FONT_SCALE,
    LAST_DETAIL_ROW,
    TOTAL_ROW,
    DeliveryOrderPlan,
    PlannedPage,
    TextFit,
)
from worker_python.pod.layout_workbook import (
    LAYOUT_COLUMNS,
    LAYOUT_SHEET,
    apply_print_setup,
    load_layout_workbook_bytes,
    normalize_xlsx_package,
    system_properties,
)

BARCODE_FIRST_COLUMN = 5  # E
BARCODE_LAST_COLUMN = 8  # H
BARCODE_FIRST_ROW = 41
BARCODE_LAST_ROW = 44


def _column_px(sheet: openpyxl.worksheet.worksheet.Worksheet, column: int) -> int:
    letter = openpyxl.utils.get_column_letter(column)
    width = sheet.column_dimensions[letter].width or 8.43
    return int(width * 7 + 5)


def _row_px(sheet: openpyxl.worksheet.worksheet.Worksheet, row: int) -> int:
    height = sheet.row_dimensions[row].height or 15
    return int(round(height * 96 / 72))


def _write(
    cell: openpyxl.cell.cell.Cell,
    value: object,
    fit: TextFit | None = None,
    *,
    base: float,
    explicit_lines: bool = True,
) -> None:
    """Write ``value`` with the contract font size; wrapped text keeps the PDF line breaks.

    ``explicit_lines=False`` keeps the original text and lets Excel wrap it (used
    for the tall merged Delivery Date cell).
    """
    cell.value = value
    if fit is None:
        return
    if fit.size_pt < base - 1e-6:
        font = copy(cell.font)
        font.sz = round(fit.size_pt / FONT_SCALE, 1)
        cell.font = font
    if len(fit.lines) > 1:
        if explicit_lines:
            cell.value = fit.text
        alignment = copy(cell.alignment)
        alignment.wrap_text = True
        cell.alignment = alignment


def _place_barcode(sheet: openpyxl.worksheet.worksheet.Worksheet, png: bytes, size: tuple[int, int], top: int) -> None:
    width, height = size
    columns = [_column_px(sheet, column) for column in range(BARCODE_FIRST_COLUMN, BARCODE_LAST_COLUMN + 1)]
    rows = [_row_px(sheet, top + row) for row in range(BARCODE_FIRST_ROW, BARCODE_LAST_ROW + 1)]
    x = max(0, (sum(columns) - width) // 2)
    y = max(0, (sum(rows) - height) // 2)
    column = BARCODE_FIRST_COLUMN - 1
    for column_width in columns:
        if x < column_width:
            break
        x -= column_width
        column += 1
    row = top + BARCODE_FIRST_ROW - 1
    for row_height in rows:
        if y < row_height:
            break
        y -= row_height
        row += 1
    image = XLImage(io.BytesIO(png))
    image.width, image.height = width, height
    image.anchor = OneCellAnchor(
        _from=AnchorMarker(col=column, colOff=pixels_to_EMU(x), row=row, rowOff=pixels_to_EMU(y)),
        ext=XDRPositiveSize2D(pixels_to_EMU(width), pixels_to_EMU(height)),
    )
    sheet.add_image(image)


def _fill_page(
    sheet: openpyxl.worksheet.worksheet.Worksheet,
    plan: DeliveryOrderPlan,
    page: PlannedPage,
    top: int,
    base_font: float,
) -> None:
    def cell(coordinate_row: int, column: int) -> openpyxl.cell.cell.Cell:
        return sheet.cell(row=top + coordinate_row, column=column)

    _write(cell(2, 2), plan.address_text, plan.address_fit, base=base_font)
    cell(3, 1).value = page.label
    _write(cell(FIRST_DETAIL_ROW, 8), plan.delivery_date_text, plan.delivery_date_fit, base=16 * FONT_SCALE, explicit_lines=False)
    cell(TOTAL_ROW, 2).value = f"=SUM(B{top + FIRST_DETAIL_ROW}:B{top + LAST_DETAIL_ROW})"
    cell(TOTAL_ROW, 3).value = f"=SUM(C{top + FIRST_DETAIL_ROW}:C{top + LAST_DETAIL_ROW})"
    _write(cell(40, 2), plan.fulfillment_center_code, plan.fulfillment_center_fit, base=20 * FONT_SCALE)
    _write(cell(42, 1), plan.isa_id, plan.isa_fit, base=20 * FONT_SCALE)

    row = FIRST_DETAIL_ROW
    for fragment in page.fragments:
        end = row + len(fragment.rows) - 1
        pallet_value: object = fragment.pallet_count if fragment.pallet_count is not None else fragment.pallet_text
        _write(cell(row, 1), fragment.container_no, fragment.container_fit, base=base_font)
        _write(cell(row, 2), pallet_value, fragment.pallet_fit, base=base_font)
        if end > row:
            sheet.merge_cells(start_row=top + row, start_column=1, end_row=top + end, end_column=1)
            sheet.merge_cells(start_row=top + row, start_column=2, end_row=top + end, end_column=2)
        for offset, line in enumerate(fragment.rows):
            current = row + offset
            _write(cell(current, 3), line.cartons, line.cartons_fit, base=base_font)
            _write(cell(current, 4), line.shipment_id, line.shipment_fit, base=base_font)
            _write(cell(current, 6), line.reference_no, line.reference_fit, base=base_font)
            weight_cell = cell(current, 7)
            if line.weight_decimals is not None and line.weight_text is not None:
                if line.weight_decimals == 0:
                    weight_cell.value = int(line.weight_text)
                    weight_cell.number_format = "0"
                else:
                    weight_cell.value = float(line.weight_text)
                    weight_cell.number_format = "0." + "0" * line.weight_decimals
            else:
                _write(weight_cell, line.weight_text, line.weight_fit, base=base_font)
        row = end + 1


def build_xlsx(plan: DeliveryOrderPlan) -> bytes:
    workbook = openpyxl.load_workbook(io.BytesIO(load_layout_workbook_bytes()))
    sheet = workbook[LAYOUT_SHEET]
    block_merges = [str(item) for item in sheet.merged_cells.ranges]
    styles = {
        (row, column): copy(sheet.cell(row=row, column=column)._style)
        for row in range(1, BLOCK_ROWS + 1)
        for column in range(1, LAYOUT_COLUMNS + 1)
    }
    labels = {
        (row, column): sheet.cell(row=row, column=column).value
        for row in range(1, BLOCK_ROWS + 1)
        for column in range(1, LAYOUT_COLUMNS + 1)
    }
    heights = {row: sheet.row_dimensions[row].height for row in range(1, BLOCK_ROWS + 1)}
    base_font = float(sheet["A4"].font.sz or 14) * FONT_SCALE

    for page_index in range(1, plan.page_count):
        top = page_index * BLOCK_ROWS
        for (row, column), style in styles.items():
            target = sheet.cell(row=top + row, column=column)
            target._style = copy(style)
            if labels[(row, column)] is not None:
                target.value = labels[(row, column)]
        for row, height in heights.items():
            sheet.row_dimensions[top + row].height = height
        for merge in block_merges:
            bounds = openpyxl.utils.range_boundaries(merge)
            sheet.merge_cells(
                start_column=bounds[0],
                start_row=bounds[1] + top,
                end_column=bounds[2],
                end_row=bounds[3] + top,
            )

    png = barcode_png(plan.barcode_modules, plan.isa_id)
    size = png_size(plan.barcode_modules)
    for page in plan.pages:
        top = (page.number - 1) * BLOCK_ROWS
        _fill_page(sheet, plan, page, top, base_font)
        _place_barcode(sheet, png, size, top)

    apply_print_setup(sheet, pages=plan.page_count)
    sheet.print_area = f"A1:H{plan.page_count * BLOCK_ROWS}"
    workbook.properties = system_properties()
    workbook.custom_doc_props = CustomPropertyList()
    workbook.calculation.fullCalcOnLoad = True

    buffer = io.BytesIO()
    workbook.save(buffer)
    return normalize_xlsx_package(buffer.getvalue())

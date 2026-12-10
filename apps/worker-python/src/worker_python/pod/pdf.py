"""Delivery Order PDF (US Letter portrait) rendered with WeasyPrint."""

from __future__ import annotations

import os
from collections.abc import Iterator
from contextlib import contextmanager
from html import escape

from weasyprint import HTML

from worker_python.pod.barcode import QUIET_ZONE_MODULES, barcode_svg
from worker_python.pod.layout import (
    COLUMN_HEADER_FONT_PT,
    COLUMN_WIDTHS_PT,
    DETAIL_ROW_HEIGHT_PT,
    FOOTER_ROW_HEIGHTS_PT,
    GEOMETRY_SCALE,
    HEADER_ROW_HEIGHTS_PT,
    LABEL_FONT_PT,
    PAGE_HEIGHT_PT,
    PAGE_WIDTH_PT,
    ROWS_PER_PAGE,
    TABLE_LEFT_PT,
    TABLE_TOP_PT,
    TABLE_WIDTH_PT,
    TITLE_FONT_PT,
    TOTAL_ROW_HEIGHT_PT,
    DeliveryOrderPlan,
    PlannedPage,
    TextFit,
)

BARCODE_MAX_WIDTH_PT = 200.0
BARCODE_MAX_MODULE_PT = 1.0
BARCODE_BAR_HEIGHT_PT = 34.0
BORDER = "0.6pt solid #000"


def _h(template_pt: float) -> str:
    return f"{template_pt * GEOMETRY_SCALE:.3f}pt"


def _fit(fit: TextFit, *, bold: bool = False) -> str:
    weight = "font-weight:bold;" if bold else ""
    body = "<br>".join(escape(line) for line in fit.lines)
    return f'<span style="font-size:{fit.size_pt:.2f}pt;{weight}">{body}</span>'


def _text(text: str, size: float, *, bold: bool = False) -> str:
    return _fit(TextFit(size, tuple(text.split("\n")), True), bold=bold)


CSS = f"""
@page {{
  size: {PAGE_WIDTH_PT}pt {PAGE_HEIGHT_PT}pt;
  margin: {TABLE_TOP_PT}pt {PAGE_WIDTH_PT - TABLE_LEFT_PT - TABLE_WIDTH_PT:.3f}pt 0 {TABLE_LEFT_PT}pt;
}}
html, body {{ margin: 0; padding: 0; }}
body {{ font-family: "Liberation Sans", Arial, sans-serif; color: #000; }}
table.page {{
  border-collapse: collapse; table-layout: fixed; width: {TABLE_WIDTH_PT}pt;
  break-inside: avoid;
}}
table.page.next {{ break-before: page; }}
td {{
  border: {BORDER}; padding: 0 1.5pt; text-align: center; vertical-align: middle;
  overflow: hidden; white-space: nowrap; line-height: 1.0;
  font-size: 1pt; /* no strut: each span sets the contract font size */
}}
td span {{ line-height: 1.0; }}
td.pre {{ white-space: pre; }}
td.total {{ border-bottom: 2pt double #000; }}
td.na {{
  background: linear-gradient(to top right, transparent calc(50% - 0.4pt), #000 50%, transparent calc(50% + 0.4pt));
}}
td.f {{ text-align: left; border-top: none; border-bottom: none; border-right: none; }}
td.f.inner {{ border-left: none; }}
td.f.line {{ border-bottom: {BORDER}; }}
td.isa-label {{ text-align: left; vertical-align: top; border-bottom: none; }}
td.barcode {{ border-top: none; }}
div.hri {{ font-size: {LABEL_FONT_PT:.2f}pt; margin-top: 2pt; }}
"""


def _page_html(plan: DeliveryOrderPlan, page: PlannedPage) -> str:
    rows: list[str] = []
    detail_h = _h(DETAIL_ROW_HEIGHT_PT)
    rows.append(
        f'<tr style="height:{_h(HEADER_ROW_HEIGHTS_PT[0])}"><td colspan="8">'
        f"{_text('DELIVERY ORDER', TITLE_FONT_PT, bold=True)}</td></tr>"
    )
    rows.append(
        f'<tr style="height:{_h(HEADER_ROW_HEIGHTS_PT[1])}">'
        f"<td>{_text('Fulfillment Center:', LABEL_FONT_PT)}</td>"
        f'<td colspan="7">{_fit(plan.address_fit, bold=True)}</td></tr>'
    )
    header = COLUMN_HEADER_FONT_PT
    rows.append(
        f'<tr style="height:{_h(HEADER_ROW_HEIGHTS_PT[2])}">'
        f'<td class="pre">{_text(page.label, LABEL_FONT_PT)}</td>'
        f"<td>{_text('Pallet' + chr(10) + 'Count', header)}</td>"
        f"<td>{_text('Ctns', header)}</td>"
        f"<td colspan=\"2\">{_text('Shipment ID', header)}</td>"
        f"<td>{_text('Ref#', header)}</td>"
        f"<td>{_text('WEIGHT', header)}</td>"
        f"<td>{_text('Delivery Date', header)}</td></tr>"
    )

    date_cell = (
        f'<td rowspan="{ROWS_PER_PAGE + 1}" style="white-space:normal">'
        f"{_fit(plan.delivery_date_fit, bold=True)}</td>"
    )
    slot = 0
    for fragment in page.fragments:
        span = len(fragment.rows)
        for index, line in enumerate(fragment.rows):
            cells = []
            if index == 0:
                cells.append(f'<td rowspan="{span}">{_fit(fragment.container_fit)}</td>')
                cells.append(f'<td rowspan="{span}">{_fit(fragment.pallet_fit)}</td>')
            cells.append(f"<td>{_fit(line.cartons_fit)}</td>")
            cells.append(f'<td colspan="2">{_fit(line.shipment_fit)}</td>')
            cells.append(f"<td>{_fit(line.reference_fit)}</td>")
            cells.append(f"<td>{_fit(line.weight_fit)}</td>")
            if slot == 0:
                cells.append(date_cell)
            rows.append(f'<tr style="height:{detail_h}">{"".join(cells)}</tr>')
            slot += 1
    while slot < ROWS_PER_PAGE:
        cells = ["<td></td>", "<td></td>", "<td></td>", '<td colspan="2"></td>', "<td></td>", "<td></td>"]
        if slot == 0:
            cells.append(date_cell)
        rows.append(f'<tr style="height:{detail_h}">{"".join(cells)}</tr>')
        slot += 1

    rows.append(
        f'<tr style="height:{_h(TOTAL_ROW_HEIGHT_PT)}">'
        f"<td class=\"total\">{_text('Total', LABEL_FONT_PT, bold=True)}</td>"
        f'<td class="total">{_text(str(page.pallet_total), LABEL_FONT_PT, bold=True)}</td>'
        f'<td class="total">{_text(str(page.carton_total), LABEL_FONT_PT, bold=True)}</td>'
        '<td class="na" colspan="2"></td><td class="na"></td><td class="na"></td></tr>'
    )

    modules = plan.barcode_modules
    total_modules = len(modules) + 2 * QUIET_ZONE_MODULES
    module_pt = min(BARCODE_MAX_MODULE_PT, BARCODE_MAX_WIDTH_PT / total_modules)
    barcode = barcode_svg(modules, module_pt=module_pt, bar_height_pt=BARCODE_BAR_HEIGHT_PT)
    footer = FOOTER_ROW_HEIGHTS_PT
    rows.append(
        f'<tr style="height:{_h(footer[0])}">'
        f"<td class=\"f\">{_text('Fulfillment Center:', LABEL_FONT_PT)}</td>"
        f'<td class="f inner" colspan="3">{_fit(plan.fulfillment_center_fit)}</td>'
        f"<td class=\"isa-label\" colspan=\"4\">{_text('Shipment Appointment (ISA):', LABEL_FONT_PT)}</td>"
        "</tr>"
    )
    rows.append(
        f'<tr style="height:{_h(footer[1])}">'
        f"<td class=\"f\" colspan=\"4\">{_text('Inbound Shipment Appointment (ISA) ID:', LABEL_FONT_PT)}</td>"
        f'<td class="barcode" colspan="4" rowspan="4">{barcode}'
        f'<div class="hri">{escape(plan.isa_id)}</div></td></tr>'
    )
    rows.append(
        f'<tr style="height:{_h(footer[2])}">'
        f'<td class="f line" colspan="4">{_fit(plan.isa_fit)}</td></tr>'
    )
    rows.append(
        f'<tr style="height:{_h(footer[3])}">'
        f"<td class=\"f line\" colspan=\"4\">"
        f"{_text('AMAZON Please stamp and sign:' + chr(10) + 'Time In:', LABEL_FONT_PT)}</td></tr>"
    )
    rows.append(
        f'<tr style="height:{_h(footer[4])}">'
        f"<td class=\"f line\" colspan=\"4\">{_text('Time Out:', LABEL_FONT_PT)}</td></tr>"
    )

    cols = "".join(f'<col style="width:{width:.3f}pt">' for width in COLUMN_WIDTHS_PT)
    css_class = "page next" if page.number > 1 else "page"
    return f'<table class="{css_class}"><colgroup>{cols}</colgroup>{"".join(rows)}</table>'


def build_delivery_order_html(plan: DeliveryOrderPlan) -> str:
    pages = "".join(_page_html(plan, page) for page in plan.pages)
    return (
        '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">'
        "<title>Delivery Order</title>"
        f"<style>{CSS}</style></head><body>{pages}</body></html>"
    )


#: fontTools stamps embedded font subsets with "now" unless SOURCE_DATE_EPOCH is
#: set; pin it so the same payload always renders to the same bytes.
FIXED_SOURCE_DATE_EPOCH = "1796860800"  # 2026-12-10T00:00:00Z


@contextmanager
def _fixed_source_date_epoch() -> Iterator[None]:
    previous = os.environ.get("SOURCE_DATE_EPOCH")
    os.environ["SOURCE_DATE_EPOCH"] = FIXED_SOURCE_DATE_EPOCH
    try:
        yield
    finally:
        if previous is None:
            os.environ.pop("SOURCE_DATE_EPOCH", None)
        else:
            os.environ["SOURCE_DATE_EPOCH"] = previous


def build_pdf(plan: DeliveryOrderPlan) -> bytes:
    html = build_delivery_order_html(plan)
    with _fixed_source_date_epoch():
        pdf = HTML(string=html).write_pdf()
    if not pdf:
        raise RuntimeError("empty pdf")
    return pdf

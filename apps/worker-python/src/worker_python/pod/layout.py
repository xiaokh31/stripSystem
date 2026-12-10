"""Frozen Delivery Order layout and the shared pagination plan.

The numbers here are the machine-readable half of ``layout_contract.md``. Both
the PDF and the Excel renderer consume :class:`DeliveryOrderPlan`, so pages,
fragments, totals and text fitting are decided once.
"""

from __future__ import annotations

import math
import re
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
from typing import Any

from PIL import ImageFont

from worker_python.pod.barcode import code128_modules
from worker_python.pod.errors import (
    POD_RENDER_FONT_UNAVAILABLE,
    POD_RENDER_TEXT_OVERFLOW,
    POD_RENDER_TOTAL_MISMATCH,
    PodRenderError,
)
from worker_python.pod.payload import DeliveryOrderPayload, parse_delivery_order_payload

# --- Template measurements (sheet ``1Page``, rows 1..44) --------------------

#: Column widths A..H in Excel character units (``1Page``).
COLUMN_WIDTHS_CHARS: tuple[float, ...] = (
    30.7037037037037,
    12.6666666666667,
    17.2685185185185,
    7.33333333333333,
    21.0462962962963,
    22.5,
    18.0,
    23.8333333333333,
)
HEADER_ROW_HEIGHTS_PT: tuple[float, float, float] = (62.0, 25.15, 35.1)
DETAIL_ROW_HEIGHT_PT = 19.15
TOTAL_ROW_HEIGHT_PT = 19.15
FOOTER_ROW_HEIGHTS_PT: tuple[float, ...] = (24.0, 20.1, 27.0, 57.0, 57.0)

BLOCK_ROWS = 44
FIRST_DETAIL_ROW = 4
LAST_DETAIL_ROW = 38
TOTAL_ROW = 39
FOOTER_FIRST_ROW = 40
#: Detail rows per page. Every page block of ``1Page``..``4Page`` holds rows 4..38.
ROWS_PER_PAGE = LAST_DETAIL_ROW - FIRST_DETAIL_ROW + 1

# --- PDF geometry (measured from the approved sample at its print scale) -----

PAGE_WIDTH_PT = 612.0
PAGE_HEIGHT_PT = 792.0
TABLE_LEFT_PT = 57.6
TABLE_TOP_PT = 54.0
TABLE_WIDTH_PT = 491.4
#: Row heights are the template heights times this factor (sample: 619pt block).
GEOMETRY_SCALE = 0.62
#: Font sizes are the template sizes times this factor (sample: 36pt -> 23pt).
FONT_SCALE = 0.64

TITLE_FONT_PT = 36 * FONT_SCALE
LABEL_FONT_PT = 14 * FONT_SCALE
COLUMN_HEADER_FONT_PT = 12 * FONT_SCALE
DATE_FONT_PT = 16 * FONT_SCALE
FOOTER_VALUE_FONT_PT = 20 * FONT_SCALE
MIN_SINGLE_LINE_FONT_PT = 6.0
MIN_FONT_PT = 4.5
CELL_PADDING_PT = 1.5
WIDTH_SAFETY = 0.96
LINE_HEIGHT = 1.0
PALLET_CONTINUED_TEXT = "(cont.)"

_TOTAL_CHARS = sum(COLUMN_WIDTHS_CHARS)
COLUMN_WIDTHS_PT: tuple[float, ...] = tuple(
    round(TABLE_WIDTH_PT * width / _TOTAL_CHARS, 3) for width in COLUMN_WIDTHS_CHARS
)
DETAIL_ROW_PT = round(DETAIL_ROW_HEIGHT_PT * GEOMETRY_SCALE, 3)

FONT_DIR = Path("/usr/share/fonts/truetype/liberation")
FONT_REGULAR = FONT_DIR / "LiberationSans-Regular.ttf"
FONT_BOLD = FONT_DIR / "LiberationSans-Bold.ttf"
_MEASURE_SIZE = 1000


def _span_pt(first: int, last: int) -> float:
    return sum(COLUMN_WIDTHS_PT[first : last + 1])


# Widths of the printed cells (0-based column index ranges, inclusive).
ADDRESS_WIDTH_PT = _span_pt(1, 7)
CONTAINER_WIDTH_PT = _span_pt(0, 0)
PALLET_WIDTH_PT = _span_pt(1, 1)
CARTONS_WIDTH_PT = _span_pt(2, 2)
SHIPMENT_WIDTH_PT = _span_pt(3, 4)
REFERENCE_WIDTH_PT = _span_pt(5, 5)
WEIGHT_WIDTH_PT = _span_pt(6, 6)
DATE_WIDTH_PT = _span_pt(7, 7)
FOOTER_CODE_WIDTH_PT = _span_pt(1, 3)
FOOTER_ISA_WIDTH_PT = _span_pt(0, 3)
ADDRESS_HEIGHT_PT = HEADER_ROW_HEIGHTS_PT[1] * GEOMETRY_SCALE
DATE_HEIGHT_PT = (ROWS_PER_PAGE * DETAIL_ROW_HEIGHT_PT + TOTAL_ROW_HEIGHT_PT) * GEOMETRY_SCALE
FOOTER_CODE_HEIGHT_PT = FOOTER_ROW_HEIGHTS_PT[0] * GEOMETRY_SCALE
FOOTER_ISA_HEIGHT_PT = FOOTER_ROW_HEIGHTS_PT[2] * GEOMETRY_SCALE

_DECIMAL = re.compile(r"^[0-9]+(?:\.([0-9]+))?$")


# --- Text fitting -----------------------------------------------------------


@dataclass(frozen=True)
class TextFit:
    size_pt: float
    lines: tuple[str, ...]
    fits: bool

    @property
    def text(self) -> str:
        return "\n".join(self.lines)


@lru_cache(maxsize=2)
def _font(bold: bool) -> ImageFont.FreeTypeFont:
    path = FONT_BOLD if bold else FONT_REGULAR
    try:
        return ImageFont.truetype(str(path), _MEASURE_SIZE)
    except OSError:
        raise PodRenderError(POD_RENDER_FONT_UNAVAILABLE) from None


def text_width_pt(text: str, size_pt: float, *, bold: bool = False) -> float:
    return _font(bold).getlength(text) * size_pt / _MEASURE_SIZE


def _wrap(text: str, width: float, size: float, bold: bool) -> tuple[str, ...]:
    lines: list[str] = []
    current = ""
    for word in text.split():
        candidate = word if not current else f"{current} {word}"
        if text_width_pt(candidate, size, bold=bold) <= width:
            current = candidate
            continue
        if current:
            lines.append(current)
            current = ""
        while text_width_pt(word, size, bold=bold) > width:
            cut = len(word)
            while cut > 1 and text_width_pt(word[:cut], size, bold=bold) > width:
                cut -= 1
            lines.append(word[:cut])
            word = word[cut:]
        current = word
    if current:
        lines.append(current)
    return tuple(lines) or ("",)


def fit_text(
    text: str,
    *,
    width_pt: float,
    height_pt: float,
    base_pt: float,
    bold: bool = False,
    wrap_first: bool = False,
) -> TextFit:
    """Choose a font size (and line breaks) so ``text`` stays inside its cell.

    Contract order: keep one line at the base size; otherwise (unless
    ``wrap_first``) shrink one line down to ``MIN_SINGLE_LINE_FONT_PT``; otherwise
    wrap at the largest size, from the base down to ``MIN_FONT_PT``, whose lines
    fit the cell height. ``fits`` is false only when nothing fits.
    """
    width = (width_pt - 2 * CELL_PADDING_PT) * WIDTH_SAFETY
    height = height_pt - 1.0
    text = " ".join(text.split())
    if not text:
        return TextFit(base_pt, ("",), True)

    def steps(start: float, stop: float) -> list[float]:
        values = []
        size = start
        while size >= stop - 1e-9:
            values.append(round(size, 2))
            size -= 0.25
        return values

    single_stop = base_pt if wrap_first else min(base_pt, MIN_SINGLE_LINE_FONT_PT)
    for size in steps(base_pt, single_stop):
        if text_width_pt(text, size, bold=bold) <= width and size * LINE_HEIGHT <= height:
            return TextFit(size, (text,), True)
    for size in steps(base_pt, MIN_FONT_PT):
        lines = _wrap(text, width, size, bold)
        if len(lines) * size * LINE_HEIGHT <= height:
            return TextFit(size, lines, True)
    return TextFit(MIN_FONT_PT, _wrap(text, width, MIN_FONT_PT, bold), False)


def _require_fit(fit: TextFit, field: str) -> TextFit:
    if not fit.fits:
        raise PodRenderError(POD_RENDER_TEXT_OVERFLOW, field=field)
    return fit


# --- Plan -------------------------------------------------------------------


@dataclass(frozen=True)
class PlannedLine:
    shipment_id: str
    reference_no: str | None
    cartons: int
    weight_text: str | None
    weight_decimals: int | None
    shipment_fit: TextFit
    reference_fit: TextFit
    weight_fit: TextFit
    cartons_fit: TextFit


@dataclass(frozen=True)
class PageFragment:
    container_no: str
    pallet_count: int | None
    continued: bool
    rows: tuple[PlannedLine, ...]
    container_fit: TextFit
    pallet_fit: TextFit

    @property
    def pallet_text(self) -> str:
        return PALLET_CONTINUED_TEXT if self.pallet_count is None else str(self.pallet_count)


@dataclass(frozen=True)
class PlannedPage:
    number: int
    total_pages: int
    fragments: tuple[PageFragment, ...]
    pallet_total: int
    carton_total: int

    @property
    def row_count(self) -> int:
        return sum(len(fragment.rows) for fragment in self.fragments)

    @property
    def label(self) -> str:
        return f"{self.number}  OF  {self.total_pages}"


@dataclass(frozen=True)
class DeliveryOrderPlan:
    fulfillment_center_code: str
    address_text: str
    address_fit: TextFit
    isa_id: str
    isa_fit: TextFit
    fulfillment_center_fit: TextFit
    delivery_date_text: str
    delivery_date_fit: TextFit
    pages: tuple[PlannedPage, ...]
    total_pallets: int
    total_cartons: int
    barcode_modules: str

    @property
    def page_count(self) -> int:
        return len(self.pages)


def _weight_decimals(weight: str | None) -> int | None:
    if weight is None:
        return None
    match = _DECIMAL.match(weight)
    if match is None:
        return None
    return len(match.group(1) or "")


def _plan_line(line: Any, field: str) -> PlannedLine:
    def cell(text: str, width: float, name: str) -> TextFit:
        return _require_fit(
            fit_text(text, width_pt=width, height_pt=DETAIL_ROW_PT, base_pt=LABEL_FONT_PT),
            f"{field}.{name}",
        )

    return PlannedLine(
        shipment_id=line.shipmentId,
        reference_no=line.referenceNo,
        cartons=line.cartons,
        weight_text=line.weight,
        weight_decimals=_weight_decimals(line.weight),
        shipment_fit=cell(line.shipmentId, SHIPMENT_WIDTH_PT, "shipmentId"),
        reference_fit=cell(line.referenceNo or "", REFERENCE_WIDTH_PT, "referenceNo"),
        weight_fit=cell(line.weight or "", WEIGHT_WIDTH_PT, "weight"),
        cartons_fit=cell(str(line.cartons), CARTONS_WIDTH_PT, "cartons"),
    )


def plan_delivery_order(payload: Any) -> DeliveryOrderPlan:
    """Validate ``payload`` and decide pages, fragments, totals and text fits."""
    data: DeliveryOrderPayload = parse_delivery_order_payload(payload)

    expected_pallets = sum(container.palletCount for container in data.containers)
    expected_cartons = sum(line.cartons for container in data.containers for line in container.lines)
    if (data.totals.pallets, data.totals.cartons) != (expected_pallets, expected_cartons):
        raise PodRenderError(POD_RENDER_TOTAL_MISMATCH, field="totals")

    flat: list[tuple[int, PlannedLine]] = []
    for container_index, container in enumerate(data.containers):
        for line_index, line in enumerate(container.lines):
            flat.append(
                (container_index, _plan_line(line, f"containers.{container_index}.lines.{line_index}"))
            )

    total_pages = max(1, math.ceil(len(flat) / ROWS_PER_PAGE))
    pages: list[PlannedPage] = []
    started: set[int] = set()
    for page_index in range(total_pages):
        chunk = flat[page_index * ROWS_PER_PAGE : (page_index + 1) * ROWS_PER_PAGE]
        groups: list[tuple[int, list[PlannedLine]]] = []
        for container_index, planned in chunk:
            if groups and groups[-1][0] == container_index:
                groups[-1][1].append(planned)
            else:
                groups.append((container_index, [planned]))
        fragments: list[PageFragment] = []
        for container_index, rows in groups:
            container = data.containers[container_index]
            continued = container_index in started
            started.add(container_index)
            fragments.append(
                _fragment(
                    container_no=container.containerNo,
                    pallet_count=None if continued else container.palletCount,
                    continued=continued,
                    rows=tuple(rows),
                    field=f"containers.{container_index}",
                )
            )
        pages.append(
            PlannedPage(
                number=page_index + 1,
                total_pages=total_pages,
                fragments=tuple(fragments),
                pallet_total=sum(f.pallet_count or 0 for f in fragments),
                carton_total=sum(line.cartons for f in fragments for line in f.rows),
            )
        )

    code = data.fulfillmentCenter.code
    address = " ".join(data.fulfillmentCenter.address.split())
    address_text = f"{code}, {address}" if address else code
    return DeliveryOrderPlan(
        fulfillment_center_code=code,
        address_text=address_text,
        address_fit=_require_fit(
            fit_text(
                address_text,
                width_pt=ADDRESS_WIDTH_PT,
                height_pt=ADDRESS_HEIGHT_PT,
                base_pt=LABEL_FONT_PT,
                bold=True,
            ),
            "fulfillmentCenter.address",
        ),
        isa_id=data.isaId,
        isa_fit=_require_fit(
            fit_text(
                data.isaId,
                width_pt=FOOTER_ISA_WIDTH_PT,
                height_pt=FOOTER_ISA_HEIGHT_PT,
                base_pt=FOOTER_VALUE_FONT_PT,
            ),
            "isaId",
        ),
        fulfillment_center_fit=_require_fit(
            fit_text(
                code,
                width_pt=FOOTER_CODE_WIDTH_PT,
                height_pt=FOOTER_CODE_HEIGHT_PT,
                base_pt=FOOTER_VALUE_FONT_PT,
            ),
            "fulfillmentCenter.code",
        ),
        delivery_date_text=data.deliveryDateText,
        delivery_date_fit=_require_fit(
            fit_text(
                data.deliveryDateText,
                width_pt=DATE_WIDTH_PT,
                height_pt=DATE_HEIGHT_PT,
                base_pt=DATE_FONT_PT,
                bold=True,
                wrap_first=True,
            ),
            "deliveryDateText",
        ),
        pages=tuple(pages),
        total_pallets=expected_pallets,
        total_cartons=expected_cartons,
        barcode_modules=code128_modules(data.isaId),
    )


def _fragment(
    *,
    container_no: str,
    pallet_count: int | None,
    continued: bool,
    rows: tuple[PlannedLine, ...],
    field: str,
) -> PageFragment:
    height = DETAIL_ROW_PT * len(rows)
    pallet_text = PALLET_CONTINUED_TEXT if pallet_count is None else str(pallet_count)
    return PageFragment(
        container_no=container_no,
        pallet_count=pallet_count,
        continued=continued,
        rows=rows,
        container_fit=_require_fit(
            fit_text(container_no, width_pt=CONTAINER_WIDTH_PT, height_pt=height, base_pt=LABEL_FONT_PT),
            f"{field}.containerNo",
        ),
        pallet_fit=_require_fit(
            fit_text(pallet_text, width_pt=PALLET_WIDTH_PT, height_pt=height, base_pt=LABEL_FONT_PT),
            f"{field}.palletCount",
        ),
    )

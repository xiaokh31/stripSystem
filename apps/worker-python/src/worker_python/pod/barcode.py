"""ISA barcode: Code 128 module pattern, vector SVG for the PDF, PNG for Excel.

``python-barcode`` only supplies the deterministic Code 128 module pattern
(automatic subset selection, subset C for digit runs, modulo-103 check
character). Drawing is done here so the PDF stays vector and the PNG has exact
integer module widths.
"""

from __future__ import annotations

import io
from functools import lru_cache

from barcode import Code128
from PIL import Image, ImageDraw, ImageFont

from worker_python.pod.errors import POD_RENDER_BARCODE_FAILED, PodRenderError

QUIET_ZONE_MODULES = 10
PNG_MODULE_PX = 3
PNG_BAR_HEIGHT_PX = 96
PNG_TEXT_PX = 26
PNG_TEXT_GAP_PX = 4
PNG_FONT_PATH = "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf"


@lru_cache(maxsize=64)
def code128_modules(value: str) -> str:
    """Return the Code 128 module string (``1`` = bar) for ``value``."""
    try:
        modules = Code128(value).build()[0]
    except Exception:  # noqa: BLE001 - library failures map to one stable code
        raise PodRenderError(POD_RENDER_BARCODE_FAILED) from None
    if not modules or set(modules) - {"0", "1"}:
        raise PodRenderError(POD_RENDER_BARCODE_FAILED)
    return modules


def _bar_runs(modules: str) -> list[tuple[int, int]]:
    runs: list[tuple[int, int]] = []
    start = None
    for index, module in enumerate(modules + "0"):
        if module == "1" and start is None:
            start = index
        elif module == "0" and start is not None:
            runs.append((start, index - start))
            start = None
    return runs


def barcode_svg(modules: str, *, module_pt: float, bar_height_pt: float) -> str:
    """Inline SVG of the bars including quiet zones, sized in points."""
    total = len(modules) + 2 * QUIET_ZONE_MODULES
    rects = "".join(
        f'<rect x="{start + QUIET_ZONE_MODULES}" y="0" width="{width}" height="1"/>'
        for start, width in _bar_runs(modules)
    )
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{total * module_pt:.3f}pt" '
        f'height="{bar_height_pt:.3f}pt" viewBox="0 0 {total} 1" preserveAspectRatio="none" '
        f'shape-rendering="crispEdges"><g fill="#000">{rects}</g></svg>'
    )


def barcode_png(modules: str, human_readable: str) -> bytes:
    """Deterministic 1-bit-looking PNG with quiet zones and the text below."""
    total = len(modules) + 2 * QUIET_ZONE_MODULES
    width = total * PNG_MODULE_PX
    height = PNG_BAR_HEIGHT_PX + PNG_TEXT_GAP_PX + PNG_TEXT_PX + 4
    image = Image.new("L", (width, height), 255)
    draw = ImageDraw.Draw(image)
    for start, run in _bar_runs(modules):
        x0 = (start + QUIET_ZONE_MODULES) * PNG_MODULE_PX
        draw.rectangle((x0, 0, x0 + run * PNG_MODULE_PX - 1, PNG_BAR_HEIGHT_PX - 1), fill=0)
    try:
        font = ImageFont.truetype(PNG_FONT_PATH, PNG_TEXT_PX)
    except OSError:
        raise PodRenderError(POD_RENDER_BARCODE_FAILED) from None
    text_width = draw.textlength(human_readable, font=font)
    draw.text(
        ((width - text_width) / 2, PNG_BAR_HEIGHT_PX + PNG_TEXT_GAP_PX),
        human_readable,
        fill=0,
        font=font,
    )
    buffer = io.BytesIO()
    image.save(buffer, format="PNG", optimize=False)
    return buffer.getvalue()


def png_size(modules: str) -> tuple[int, int]:
    total = len(modules) + 2 * QUIET_ZONE_MODULES
    return total * PNG_MODULE_PX, PNG_BAR_HEIGHT_PX + PNG_TEXT_GAP_PX + PNG_TEXT_PX + 4

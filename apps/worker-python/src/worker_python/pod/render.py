"""Atomic Delivery Order rendering: one payload -> PDF + editable Excel."""

from __future__ import annotations

import hashlib
import os
import tempfile
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from worker_python.pod.errors import (
    POD_RENDER_OUTPUT_FAILED,
    POD_RENDER_PDF_FAILED,
    POD_RENDER_XLSX_FAILED,
    PodRenderError,
)
from worker_python.pod.layout import DeliveryOrderPlan, plan_delivery_order
from worker_python.pod.layout_workbook import LAYOUT_VERSION
from worker_python.pod.pdf import build_pdf
from worker_python.pod.xlsx import build_xlsx


@dataclass(frozen=True)
class RenderedDeliveryOrder:
    pdf: bytes
    xlsx: bytes
    page_count: int
    layout_version: str

    @property
    def pdf_sha256(self) -> str:
        return hashlib.sha256(self.pdf).hexdigest()

    @property
    def xlsx_sha256(self) -> str:
        return hashlib.sha256(self.xlsx).hexdigest()


def _guarded(builder: Any, plan: DeliveryOrderPlan, code: str) -> bytes:
    try:
        return builder(plan)
    except PodRenderError:
        raise
    except Exception:  # noqa: BLE001 - every renderer failure maps to a stable code
        raise PodRenderError(code) from None


def render_delivery_order_pdf(payload: Any) -> bytes:
    return _guarded(build_pdf, plan_delivery_order(payload), POD_RENDER_PDF_FAILED)


def render_delivery_order_xlsx(payload: Any) -> bytes:
    return _guarded(build_xlsx, plan_delivery_order(payload), POD_RENDER_XLSX_FAILED)


def render_delivery_order(payload: Any) -> RenderedDeliveryOrder:
    """Render both documents in memory; either both succeed or an error is raised."""
    plan = plan_delivery_order(payload)
    pdf = _guarded(build_pdf, plan, POD_RENDER_PDF_FAILED)
    xlsx = _guarded(build_xlsx, plan, POD_RENDER_XLSX_FAILED)
    return RenderedDeliveryOrder(pdf=pdf, xlsx=xlsx, page_count=plan.page_count, layout_version=LAYOUT_VERSION)


def write_delivery_order(payload: Any, *, pdf_path: Path, xlsx_path: Path) -> RenderedDeliveryOrder:
    """Render, then publish both files; on any failure neither file is left behind."""
    if pdf_path.resolve() == xlsx_path.resolve():
        raise PodRenderError(POD_RENDER_OUTPUT_FAILED)
    rendered = render_delivery_order(payload)
    temporaries: list[Path] = []
    published: list[Path] = []
    try:
        staged: list[tuple[Path, Path]] = []
        for target, content in ((pdf_path, rendered.pdf), (xlsx_path, rendered.xlsx)):
            target.parent.mkdir(parents=True, exist_ok=True)
            handle, name = tempfile.mkstemp(dir=target.parent, prefix=f".{target.name}.", suffix=".tmp")
            temporary = Path(name)
            temporaries.append(temporary)
            with os.fdopen(handle, "wb") as stream:
                stream.write(content)
                stream.flush()
                os.fsync(stream.fileno())
            staged.append((temporary, target))
        for temporary, target in staged:
            os.replace(temporary, target)
            published.append(target)
    except OSError:
        for path in temporaries + published:
            path.unlink(missing_ok=True)
        raise PodRenderError(POD_RENDER_OUTPUT_FAILED) from None
    return rendered

from __future__ import annotations

POD_RENDER_PAYLOAD_INVALID = "POD_RENDER_PAYLOAD_INVALID"
POD_RENDER_TOTAL_MISMATCH = "POD_RENDER_TOTAL_MISMATCH"
POD_RENDER_TEXT_OVERFLOW = "POD_RENDER_TEXT_OVERFLOW"
POD_RENDER_FONT_UNAVAILABLE = "POD_RENDER_FONT_UNAVAILABLE"
POD_RENDER_BARCODE_FAILED = "POD_RENDER_BARCODE_FAILED"
POD_RENDER_LAYOUT_INVALID = "POD_RENDER_LAYOUT_INVALID"
POD_RENDER_PDF_FAILED = "POD_RENDER_PDF_FAILED"
POD_RENDER_XLSX_FAILED = "POD_RENDER_XLSX_FAILED"
POD_RENDER_OUTPUT_FAILED = "POD_RENDER_OUTPUT_FAILED"


class PodRenderError(Exception):
    """A Delivery Order render failure identified only by a stable code.

    ``field`` names the payload location (for example ``containers.0.lines.2``)
    when the failure is tied to one value. It never carries business values.
    """

    def __init__(self, code: str, *, field: str | None = None) -> None:
        super().__init__(code if field is None else f"{code}:{field}")
        self.code = code
        self.field = field

    def to_dict(self) -> dict[str, str]:
        payload = {"code": self.code, "status": "ERROR"}
        if self.field is not None:
            payload["field"] = self.field
        return payload

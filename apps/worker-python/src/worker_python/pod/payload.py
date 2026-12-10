"""Delivery Order render payload (``schemaVersion`` 1).

The payload is plain data produced by the API from a saved POD revision
(``AMZ-POD-05``). The renderer never reads the database, the import or the
original Excel files.
"""

from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, ValidationError

from worker_python.pod.errors import POD_RENDER_PAYLOAD_INVALID, PodRenderError

_PRINTABLE = r"^[^\x00-\x1f\x7f]*$"
_TRIMMED_PRINTABLE = r"^(?:[^\s\x00-\x1f\x7f](?:[^\x00-\x1f\x7f]*[^\s\x00-\x1f\x7f])?)$"

MAX_CONTAINERS = 200
MAX_LINES = 1000


class _Model(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, frozen=True)


class FulfillmentCenterPayload(_Model):
    code: str = Field(pattern=r"^[A-Z0-9][A-Z0-9-]{1,15}$")
    address: str = Field(default="", max_length=160, pattern=_PRINTABLE)


class LinePayload(_Model):
    shipmentId: str = Field(min_length=1, max_length=30, pattern=_TRIMMED_PRINTABLE)
    referenceNo: str | None = Field(default=None, min_length=1, max_length=30, pattern=_TRIMMED_PRINTABLE)
    cartons: int = Field(ge=0, le=999_999)
    weight: str | None = Field(default=None, min_length=1, max_length=12, pattern=_TRIMMED_PRINTABLE)


class ContainerPayload(_Model):
    containerNo: str = Field(min_length=1, max_length=20, pattern=_TRIMMED_PRINTABLE)
    palletCount: int = Field(ge=0, le=9_999)
    lines: list[LinePayload] = Field(min_length=1, max_length=MAX_LINES)


class TotalsPayload(_Model):
    pallets: int = Field(ge=0)
    cartons: int = Field(ge=0)


class DeliveryOrderPayload(_Model):
    schemaVersion: Literal[1]
    fulfillmentCenter: FulfillmentCenterPayload
    isaId: str = Field(pattern=r"^[0-9]{1,20}$")
    deliveryDateText: str = Field(min_length=1, max_length=40, pattern=_TRIMMED_PRINTABLE)
    containers: list[ContainerPayload] = Field(min_length=1, max_length=MAX_CONTAINERS)
    totals: TotalsPayload


def parse_delivery_order_payload(payload: Any) -> DeliveryOrderPayload:
    if isinstance(payload, DeliveryOrderPayload):
        return payload
    try:
        parsed = DeliveryOrderPayload.model_validate(payload)
    except ValidationError as exc:
        location = exc.errors()[0].get("loc", ()) if exc.errors() else ()
        field = ".".join(str(part) for part in location) or None
        raise PodRenderError(POD_RENDER_PAYLOAD_INVALID, field=field) from None
    if sum(len(container.lines) for container in parsed.containers) > MAX_LINES:
        raise PodRenderError(POD_RENDER_PAYLOAD_INVALID, field="containers")
    return parsed

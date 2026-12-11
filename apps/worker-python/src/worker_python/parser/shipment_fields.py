"""Shipment line fields for Amazon POD: FBA Shipment ID, Ref# and weight (kg).

Shared by the built-in parsers and the parser-profile engine so that every layout
normalizes these fields and emits the same stable warning codes. Warnings carry
only a stable code, the row number and the field key; the original cell text stays
in the line ``raw_json``.

Owner decision 2026-12-10: shipment warnings are stored per line
(``shipmentWarnings``), not in the top-level parse ``warnings``. They matter for
the POD only, so they must not turn an otherwise clean import into ``WARNING``.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Any


FIELD_FBA_SHIPMENT_ID = "fbaShipmentId"
FIELD_REFERENCE_NO = "referenceNo"
FIELD_WEIGHT_KG = "weightKg"
SHIPMENT_FIELDS = (FIELD_FBA_SHIPMENT_ID, FIELD_REFERENCE_NO, FIELD_WEIGHT_KG)

FBA_MISSING = "FBA_MISSING"
FBA_MULTIPLE_IN_CELL = "FBA_MULTIPLE_IN_CELL"
FBA_TEXT_TRIMMED = "FBA_TEXT_TRIMMED"
FBA_FORMAT_INVALID = "FBA_FORMAT_INVALID"
REFERENCE_MISSING = "REFERENCE_MISSING"
REFERENCE_MULTIPLE_IN_CELL = "REFERENCE_MULTIPLE_IN_CELL"
WEIGHT_MISSING = "WEIGHT_MISSING"
WEIGHT_INVALID = "WEIGHT_INVALID"
SHIPMENT_WARNING_CODES = frozenset(
    {
        FBA_MISSING,
        FBA_MULTIPLE_IN_CELL,
        FBA_TEXT_TRIMMED,
        FBA_FORMAT_INVALID,
        REFERENCE_MISSING,
        REFERENCE_MULTIPLE_IN_CELL,
        WEIGHT_MISSING,
        WEIGHT_INVALID,
    }
)

# Cell values that mean "no value" in the real unloading lists.
PLACEHOLDER_VALUES = frozenset({"", "/", "-", "无"})

# Amazon Fulfillment Center codes in the real lists: three letters and one digit
# (YEG2, YYC4, YVR4, YHM1 ...), sometimes with a country prefix (CA-YYC4).
# Private address, courier (UPS, PUR, PA/DL-1) and free-text rows never match.
_FULFILLMENT_CENTER_PATTERN = re.compile(r"^(?:CA-)?[A-Z]{3}[0-9]$")
# FILE-UPLOAD-03 (real .xls sample): a Ref# "to be supplied later" (PO后补) is a
# placeholder, so the reference is missing. Several values in one cell ("1,2")
# are kept as written and flagged for the office.
_REFERENCE_PENDING_PATTERN = re.compile(r"后补")
_REFERENCE_SEPARATOR_PATTERN = re.compile(r"[,，、;；]")
_FBA_TOKEN_PATTERN = re.compile(r"(?<![0-9A-Z])FBA[0-9A-Z]+")
_FBA_EXACT_PATTERN = re.compile(r"FBA[0-9A-Z]+")


@dataclass(frozen=True)
class ShipmentFieldIssue:
    code: str
    field: str


@dataclass(frozen=True)
class ShipmentWarning:
    """Per-line shipment warning: stable code, source row number and field key."""

    code: str
    rowNumber: int
    field: str


@dataclass(frozen=True)
class FbaNormalization:
    """Normalized FBA cell. ``issue_code`` is applied by ``shipment_field_issues``."""

    value: str | None
    issue_code: str | None


def is_fulfillment_center_code(destination_code: str | None) -> bool:
    if destination_code is None:
        return False
    return bool(_FULFILLMENT_CENTER_PATTERN.fullmatch(destination_code.strip().upper()))


def is_placeholder(value: Any) -> bool:
    return value is None or str(value).strip() in PLACEHOLDER_VALUES


def normalize_fba_shipment_id(value: Any) -> FbaNormalization:
    if is_placeholder(value):
        return FbaNormalization(value=None, issue_code=FBA_MISSING)

    text = str(value).strip().upper()
    tokens = _FBA_TOKEN_PATTERN.findall(text)
    if len(tokens) > 1:
        return FbaNormalization(value=text, issue_code=FBA_MULTIPLE_IN_CELL)
    if _FBA_EXACT_PATTERN.fullmatch(text):
        return FbaNormalization(value=text, issue_code=None)
    if len(tokens) == 1:
        return FbaNormalization(value=tokens[0], issue_code=FBA_TEXT_TRIMMED)
    return FbaNormalization(value=None, issue_code=FBA_FORMAT_INVALID)


def normalize_reference_no(value: Any) -> str | None:
    if is_placeholder(value):
        return None
    text = str(value).strip()
    if _REFERENCE_PENDING_PATTERN.search(text):
        return None
    return text


def is_multiple_reference(reference_no: str | None) -> bool:
    if reference_no is None:
        return False
    parts = [part for part in _REFERENCE_SEPARATOR_PATTERN.split(reference_no) if part.strip()]
    return len(parts) > 1


def shipment_field_issues(
    *,
    destination_code: str | None,
    fba: FbaNormalization | None,
    reference_no: str | None,
    reference_declared: bool,
    weight_kg: float | None,
    weight_declared: bool,
    weight_invalid: bool,
) -> list[ShipmentFieldIssue]:
    """Return the shipment warnings of one line.

    ``fba`` is ``None`` when the layout has no FBA column; undeclared fields never
    produce warnings. Multi-ID, trimmed-text and invalid-weight warnings apply to
    every row; the missing and invalid-FBA warnings apply only to Fulfillment
    Center rows (private address and courier rows have no FBA by design).
    """
    issues: list[ShipmentFieldIssue] = []
    is_fc_row = is_fulfillment_center_code(destination_code)

    if fba is not None and fba.issue_code is not None:
        if fba.issue_code in (FBA_MULTIPLE_IN_CELL, FBA_TEXT_TRIMMED) or is_fc_row:
            issues.append(ShipmentFieldIssue(fba.issue_code, FIELD_FBA_SHIPMENT_ID))
    if is_fc_row and reference_declared and reference_no is None:
        issues.append(ShipmentFieldIssue(REFERENCE_MISSING, FIELD_REFERENCE_NO))
    if reference_declared and is_multiple_reference(reference_no):
        issues.append(ShipmentFieldIssue(REFERENCE_MULTIPLE_IN_CELL, FIELD_REFERENCE_NO))
    if weight_declared and weight_invalid:
        issues.append(ShipmentFieldIssue(WEIGHT_INVALID, FIELD_WEIGHT_KG))
    elif is_fc_row and weight_declared and weight_kg is None:
        issues.append(ShipmentFieldIssue(WEIGHT_MISSING, FIELD_WEIGHT_KG))
    return issues


def shipment_warnings(
    row_number: int, issues: list[ShipmentFieldIssue]
) -> tuple[ShipmentWarning, ...]:
    return tuple(
        ShipmentWarning(code=issue.code, rowNumber=row_number, field=issue.field)
        for issue in issues
    )

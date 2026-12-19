"""Vertically merged cells in the data area of a built-in parser (FILE-UPLOAD-04).

Owner decisions 2026-12-18, shared by ``unloading_plan_cn`` and
``bestar_receiving`` (both call ``plan_merged_cells``):

1. Only a merge that starts below the header row, spans one column, covers more
   than one row and sits in a column mapped to a parser field is expanded.
   Horizontal merges (section titles), merges in or across the header and merges
   in unmapped columns keep the old behaviour (only the top-left cell has a value).
2. Row types (empty, summary, unparseable, detail) are decided from the raw cells
   as before. A merge is expanded only when its first row (the anchor) is a
   detail row, and only into covered rows that are detail rows themselves.
3. Covered cells may store values Excel does not show; they are always ignored.
4. Text fields: the anchor value applies to every covered row. No warning: that
   is what the sheet says.
5. Quantity fields: the total stays on the anchor row; covered rows get no value
   and no "missing" warning. ``MERGED_CELL_VALUE_SHARED`` (covered rows) and
   ``MERGED_CELL_VALUE_TOTAL`` (anchor row) name the field and the merged rows;
   the parser's placement table decides top-level and/or line-level.
6. A quantity merge whose rows end up in different destinations is still counted
   once, on the anchor row, with ``MERGED_CELL_VALUE_CROSSES_DESTINATION``.
7. More than ``MAX_MERGED_RANGES_PER_SHEET`` merges on the sheet: nothing is
   expanded and ``MERGED_CELL_LIMIT_EXCEEDED`` is reported.
8. ``raw_json`` keeps the raw cells; expanded values only reach the normalized
   fields and ``rawMetadata.mergedCells``.

A blank destination that is not merged is not filled from the row above: it may
be a customer omission, so ``MISSING_DESTINATION`` stays (owner decision 2).
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from worker_python.parser.shipment_fields import ShipmentWarning
from worker_python.parser.workbook_source import (
    MAX_MERGED_RANGES_PER_SHEET,
    SheetMergedRanges,
    read_merged_ranges,
)

MERGED_CELL_VALUE_SHARED = "MERGED_CELL_VALUE_SHARED"
MERGED_CELL_VALUE_TOTAL = "MERGED_CELL_VALUE_TOTAL"
MERGED_CELL_VALUE_CROSSES_DESTINATION = "MERGED_CELL_VALUE_CROSSES_DESTINATION"
MERGED_CELL_LIMIT_EXCEEDED = "MERGED_CELL_LIMIT_EXCEEDED"
MERGED_CELL_CODES = frozenset(
    {
        MERGED_CELL_VALUE_SHARED,
        MERGED_CELL_VALUE_TOTAL,
        MERGED_CELL_VALUE_CROSSES_DESTINATION,
        MERGED_CELL_LIMIT_EXCEEDED,
    }
)

KIND_TEXT = "TEXT"
KIND_QUANTITY = "QUANTITY"


@dataclass(frozen=True)
class Placement:
    """Where the merged-quantity codes of one field go."""

    top_level: bool
    line_level: bool


@dataclass(frozen=True)
class MergedShipmentWarning(ShipmentWarning):
    """Line-level warning of a merged quantity: also names the merged rows."""

    mergedFirstRow: int
    mergedLastRow: int


@dataclass(frozen=True)
class MergedField:
    sheet: str
    ref: str
    # 0-based index into the row tuple / header list.
    column: int
    fields: tuple[str, ...]
    kind: str
    first_row: int
    last_row: int

    @property
    def field(self) -> str:
        return self.fields[0]

    def covers(self, row_number: int) -> bool:
        return self.first_row < row_number <= self.last_row

    def to_metadata(self) -> dict[str, Any]:
        return {
            "sheet": self.sheet,
            "range": self.ref,
            "field": self.field,
            "fields": list(self.fields),
            "kind": self.kind,
            "firstRow": self.first_row,
            "lastRow": self.last_row,
        }


@dataclass(frozen=True)
class MergedIssue:
    """Parser-neutral merged-cell issue; each parser turns it into its own type."""

    code: str
    message: str
    row_number: int | None
    field: str | None
    first_row: int | None
    last_row: int | None


@dataclass(frozen=True)
class MergedCellPlan:
    sheet: str
    merges: tuple[MergedField, ...]
    # Observed merge count when the sheet is over the limit, else None.
    limit_observed: int | None = None

    @property
    def limit_exceeded(self) -> bool:
        return self.limit_observed is not None

    def affects(self, row_number: int) -> bool:
        return any(
            merge.first_row <= row_number <= merge.last_row for merge in self.merges
        )

    def effective_row(
        self,
        row_number: int,
        row: tuple[Any, ...],
        rows_by_number: Mapping[int, tuple[Any, ...]],
    ) -> tuple[Any, ...]:
        """Row values with covered cells replaced (text: anchor value, quantity: None)."""

        values = list(row)
        for merge in self.merges:
            if not merge.covers(row_number):
                continue
            while len(values) <= merge.column:
                values.append(None)
            if merge.kind == KIND_TEXT:
                anchor = rows_by_number.get(merge.first_row, ())
                values[merge.column] = (
                    anchor[merge.column] if merge.column < len(anchor) else None
                )
            else:
                values[merge.column] = None
        return tuple(values)

    def shared_fields(self, row_number: int) -> frozenset[str]:
        """Quantity fields whose value is the anchor row's total (covered rows only)."""

        return frozenset(
            name
            for merge in self.merges
            if merge.kind == KIND_QUANTITY and merge.covers(row_number)
            for name in merge.fields
        )

    def row_issues(
        self, row_number: int, placement: Mapping[str, Placement]
    ) -> tuple[list[MergedIssue], list[MergedIssue]]:
        """Top-level and line-level SHARED / TOTAL issues of one detail row."""

        top_level: list[MergedIssue] = []
        line_level: list[MergedIssue] = []
        for merge in self.merges:
            if merge.kind != KIND_QUANTITY:
                continue
            if merge.covers(row_number):
                code = MERGED_CELL_VALUE_SHARED
            elif merge.first_row == row_number:
                code = MERGED_CELL_VALUE_TOTAL
            else:
                continue
            for name in merge.fields:
                where = placement.get(name)
                if where is None:
                    continue
                issue = MergedIssue(
                    code=code,
                    message=_message(code, merge, name),
                    row_number=row_number,
                    field=name,
                    first_row=merge.first_row,
                    last_row=merge.last_row,
                )
                # Top-level TOTAL is not part of the contract: the import detail
                # lists rows that need a look, the anchor row does not.
                if where.top_level and code == MERGED_CELL_VALUE_SHARED:
                    top_level.append(issue)
                if where.line_level:
                    line_level.append(issue)
        return top_level, line_level

    def crosses_destination_issues(
        self,
        destination_by_row: Mapping[int, str | None],
        placement: Mapping[str, Placement],
    ) -> list[MergedIssue]:
        issues: list[MergedIssue] = []
        for merge in self.merges:
            if merge.kind != KIND_QUANTITY:
                continue
            destinations = {
                destination_by_row[row]
                for row in range(merge.first_row, merge.last_row + 1)
                if row in destination_by_row
            }
            if len(destinations) < 2:
                continue
            name = next((item for item in merge.fields if item in placement), merge.field)
            issues.append(
                MergedIssue(
                    code=MERGED_CELL_VALUE_CROSSES_DESTINATION,
                    message=_message(MERGED_CELL_VALUE_CROSSES_DESTINATION, merge, name),
                    row_number=merge.first_row,
                    field=name,
                    first_row=merge.first_row,
                    last_row=merge.last_row,
                )
            )
        return issues

    def limit_issues(self) -> list[MergedIssue]:
        if self.limit_observed is None:
            return []
        return [
            MergedIssue(
                code=MERGED_CELL_LIMIT_EXCEEDED,
                message=(
                    f"Sheet has {self.limit_observed} merged ranges, more than "
                    f"{MAX_MERGED_RANGES_PER_SHEET}; merged cells were not expanded."
                ),
                row_number=None,
                field=None,
                first_row=None,
                last_row=None,
            )
        ]

    def metadata(self) -> list[dict[str, Any]]:
        return [merge.to_metadata() for merge in self.merges]


def quantity_shared_rows(raw_metadata: Any, field: str) -> frozenset[int]:
    """Rows whose ``field`` is part of the total a merged cell keeps on an earlier row.

    Reads the ``rawMetadata.mergedCells`` list a parser wrote, so consumers such
    as the pallet calculation follow rule 5 without re-reading the workbook.
    """
    merged = raw_metadata.get("mergedCells") if isinstance(raw_metadata, dict) else None
    rows: set[int] = set()
    for entry in merged or ():
        if not isinstance(entry, dict) or entry.get("kind") != KIND_QUANTITY:
            continue
        if field not in (entry.get("fields") or ()):
            continue
        first, last = entry.get("firstRow"), entry.get("lastRow")
        if isinstance(first, int) and isinstance(last, int):
            rows.update(range(first + 1, last + 1))
    return frozenset(rows)


def read_sheet_merges(path: Path, sheet_name: str) -> SheetMergedRanges | None:
    """Merged ranges of the parsed sheet through the one shared reader."""

    return read_merged_ranges(
        path, max_per_sheet=MAX_MERGED_RANGES_PER_SHEET, sheet_name=sheet_name
    ).get(sheet_name)


def plan_merged_cells(
    sheet_name: str,
    merged: SheetMergedRanges | None,
    *,
    header_row: int,
    field_columns: Mapping[str, int],
    quantity_fields: frozenset[str],
    detail_rows: set[int],
) -> MergedCellPlan:
    """Select the merges that rules 1 and 2 expand."""

    if merged is None:
        return MergedCellPlan(sheet=sheet_name, merges=())
    if merged.exceeded or merged.observed > MAX_MERGED_RANGES_PER_SHEET:
        return MergedCellPlan(sheet=sheet_name, merges=(), limit_observed=merged.observed)

    fields_by_column: dict[int, list[str]] = {}
    for name, column in field_columns.items():
        fields_by_column.setdefault(column, []).append(name)

    merges: list[MergedField] = []
    for item in merged.ranges:
        if item.min_col != item.max_col or item.max_row <= item.min_row:
            continue
        if item.min_row <= header_row:
            continue
        column = item.min_col - 1
        names = fields_by_column.get(column)
        if not names:
            continue
        if item.min_row not in detail_rows:
            continue
        if not any(row in detail_rows for row in range(item.min_row + 1, item.max_row + 1)):
            continue
        kind = KIND_QUANTITY if any(name in quantity_fields for name in names) else KIND_TEXT
        merges.append(
            MergedField(
                sheet=sheet_name,
                ref=item.ref,
                column=column,
                fields=tuple(names),
                kind=kind,
                first_row=item.min_row,
                last_row=item.max_row,
            )
        )
    # Row, then column order: the same list for the .xlsx and the .xls of a sheet.
    merges.sort(key=lambda merge: (merge.first_row, merge.column))
    return MergedCellPlan(sheet=sheet_name, merges=tuple(merges))


def shipment_warning(issue: MergedIssue) -> MergedShipmentWarning:
    assert issue.row_number is not None and issue.field is not None
    assert issue.first_row is not None and issue.last_row is not None
    return MergedShipmentWarning(
        code=issue.code,
        rowNumber=issue.row_number,
        field=issue.field,
        mergedFirstRow=issue.first_row,
        mergedLastRow=issue.last_row,
    )


def _message(code: str, merge: MergedField, field: str) -> str:
    rows = f"rows {merge.first_row}-{merge.last_row}"
    if code == MERGED_CELL_VALUE_SHARED:
        return f"{field} shares merged cell {merge.ref} ({rows}); the value is on row {merge.first_row}."
    if code == MERGED_CELL_VALUE_TOTAL:
        return f"{field} is the total of merged cell {merge.ref} ({rows})."
    return (
        f"Merged {field} {merge.ref} ({rows}) covers different destinations; "
        f"it is counted on row {merge.first_row} only."
    )

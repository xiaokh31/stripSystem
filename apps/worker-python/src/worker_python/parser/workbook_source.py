"""Open an unloading-list workbook whatever its file format (FILE-UPLOAD-02).

The format is decided by the file *content* (magic bytes), and the file
extension must agree with it. ``.xlsx`` is opened with openpyxl as before.
``.xls`` (BIFF8) is read with xlrd and copied, in memory, into a normalized
openpyxl workbook, so every parser, the detector and the parser-profile engine
keep a single code path. No runtime conversion tool (LibreOffice) is used.

Fail-closed rules, each with a stable code:

- ``IMPORT_FILE_EMPTY``: zero bytes.
- ``IMPORT_FILE_CONTENT_MISMATCH``: the bytes are not the format the extension
  names (a zip named ``.xls``, a compound file named ``.xlsx``, HTML/XML saved
  as ``.xls``, a compound file that is not a BIFF8 workbook).
- ``IMPORT_FILE_ENCRYPTED``: BIFF ``FILEPASS`` record, or an encrypted OOXML
  package (``EncryptionInfo`` / ``EncryptedPackage`` streams).
- ``IMPORT_FILE_MACRO_NOT_ALLOWED``: a VBA project storage or an Excel 4.0
  macro / VB module sheet.
- ``XLS_CONVERSION_LIMIT_EXCEEDED`` / ``XLS_CONVERSION_TIMEOUT``: bounded work.
"""

from __future__ import annotations

import io
import re
import struct
import threading
import time
import zipfile
from collections.abc import Iterator
from dataclasses import dataclass, field
from enum import StrEnum
from pathlib import Path, PurePosixPath
from typing import Any
from xml.etree import ElementTree

import xlrd  # type: ignore[import-untyped]
from openpyxl import Workbook, load_workbook  # type: ignore[import-untyped]
from openpyxl.utils import get_column_letter, range_boundaries  # type: ignore[import-untyped]
from openpyxl.worksheet.cell_range import CellRange, MultiCellRange  # type: ignore[import-untyped]
from openpyxl.utils.datetime import (  # type: ignore[import-untyped]
    MAC_EPOCH,
    WINDOWS_EPOCH,
    from_excel,
)
from xlrd.compdoc import CompDoc  # type: ignore[import-untyped]

from worker_python.parser.workbook_warnings import ignore_openpyxl_conditional_formatting_warning

ZIP_MAGIC = b"PK\x03\x04"
CFB_MAGIC = bytes.fromhex("D0CF11E0A1B11AE1")

# Same 50 MB ceiling as the API upload limit.
MAX_SOURCE_BYTES = 50 * 1024 * 1024
# BIFF8 itself caps a sheet at 65,536 x 256; the cell budget bounds memory.
MAX_XLS_CELLS = 2_000_000
XLS_CONVERSION_SECONDS = 60.0

VBA_STORAGE_NAMES = frozenset({"_VBA_PROJECT_CUR", "_VBA_PROJECT", "VBA", "MACROS"})
ENCRYPTED_OOXML_STREAMS = frozenset({"ENCRYPTIONINFO", "ENCRYPTEDPACKAGE"})

BIFF_BOF = 0x0809
BIFF_EOF = 0x000A
BIFF_FILEPASS = 0x002F
BIFF_BOUNDSHEET = 0x0085
BIFF8_VERSION = 0x0600
BOUNDSHEET_MACRO_TYPES = frozenset({0x01, 0x06})

# FILE-UPLOAD-04: one sheet may declare at most this many merged ranges before
# they are reported instead of used (parser-profile inspection uses the same
# default, ``InspectionLimits.maxMergedRangesPerSheet``).
MAX_MERGED_RANGES_PER_SHEET = 5_000

_SHEET_STATES = {0: "visible", 1: "hidden", 2: "veryHidden"}
_MERGE_CELL_PATTERN = re.compile(rb"<mergeCell\s+ref=\"([^\"]+)\"")
_RELATIONSHIP_ID = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id"


class SourceFormat(StrEnum):
    XLSX = "XLSX"
    XLS = "XLS"


class WorkbookSourceError(ValueError):
    def __init__(self, code: str, detail: str | None = None):
        self.code = code
        self.detail = detail
        super().__init__(code if detail is None else f"{code}: {detail}")


@dataclass(frozen=True)
class SourceIssue:
    code: str
    sheet: str
    cell: str
    row: int
    column: int


@dataclass
class SourceWorkbook:
    workbook: Any
    source_format: SourceFormat
    issues: tuple[SourceIssue, ...] = field(default_factory=tuple)

    def close(self) -> None:
        self.workbook.close()


@dataclass(frozen=True)
class _NormalizedXls:
    sheets: tuple[_NormalizedSheet, ...]
    issues: tuple[SourceIssue, ...]


def sniff_source_format(path: Path) -> SourceFormat:
    """Return the format named by the content; raise if the extension disagrees."""

    path = Path(path)
    size = path.stat().st_size
    if size == 0:
        raise WorkbookSourceError("IMPORT_FILE_EMPTY")
    if size > MAX_SOURCE_BYTES:
        raise WorkbookSourceError("XLS_CONVERSION_LIMIT_EXCEEDED", "file size")
    with path.open("rb") as stream:
        head = stream.read(8)

    content: SourceFormat | None
    if head.startswith(ZIP_MAGIC):
        content = SourceFormat.XLSX
    elif head == CFB_MAGIC:
        content = SourceFormat.XLS
    else:
        content = None

    suffix = path.suffix.lower()
    if suffix == ".xls":
        expected: SourceFormat | None = SourceFormat.XLS
    elif suffix in {".xlsx", ".xlsm"}:
        expected = SourceFormat.XLSX
    else:
        expected = None

    if content == SourceFormat.XLS:
        # Classify compound files before the extension check: an encrypted
        # .xlsx is a compound file and must report "encrypted", not "mismatch".
        _check_compound_file(path.read_bytes(), expect_workbook=expected != SourceFormat.XLSX)
    if content is None or (expected is not None and content != expected):
        raise WorkbookSourceError("IMPORT_FILE_CONTENT_MISMATCH")
    return content


def open_source_workbook(
    path: Path,
    *,
    read_only: bool = True,
    data_only: bool = True,
    keep_links: bool = True,
    deadline_seconds: float = XLS_CONVERSION_SECONDS,
) -> SourceWorkbook:
    path = Path(path)
    source_format = sniff_source_format(path)
    if source_format == SourceFormat.XLSX:
        with ignore_openpyxl_conditional_formatting_warning():
            workbook = load_workbook(
                path, read_only=read_only, data_only=data_only, keep_links=keep_links
            )
        return SourceWorkbook(workbook=workbook, source_format=SourceFormat.XLSX)
    # .xls keeps only cached formula results, so the data-only and formula views
    # are the same normalized workbook. Each call builds a fresh workbook from the
    # cached cell data, so no caller can mutate a workbook another one is reading.
    normalized = _normalized_xls(path, deadline_seconds)
    return SourceWorkbook(
        workbook=_build_workbook(normalized),
        source_format=SourceFormat.XLS,
        issues=normalized.issues,
    )


# --- merged ranges (FILE-UPLOAD-04) ------------------------------------------------


@dataclass(frozen=True)
class MergedRange:
    """One merged range with 1-based, inclusive bounds."""

    ref: str
    min_row: int
    max_row: int
    min_col: int
    max_col: int


@dataclass(frozen=True)
class SheetMergedRanges:
    """Merged ranges of one sheet: at most the requested maximum, plus the count seen.

    ``refs`` are the range strings as the file stores them; ``ranges`` are those of
    them with complete cell bounds (a whole-row or whole-column ref has none).
    """

    refs: tuple[str, ...]
    ranges: tuple[MergedRange, ...]
    observed: int

    @property
    def exceeded(self) -> bool:
        return self.observed > len(self.refs)


def read_merged_ranges(
    path: Path,
    *,
    max_per_sheet: int = MAX_MERGED_RANGES_PER_SHEET,
    max_sheets: int | None = None,
    sheet_name: str | None = None,
    deadline_seconds: float = XLS_CONVERSION_SECONDS,
) -> dict[str, SheetMergedRanges]:
    """Return the merged ranges of every sheet, by sheet name.

    This is the only merged-range reader of the worker. Read-only openpyxl
    workbooks expose no merges, so ``.xlsx`` merges come from each sheet's
    ``<mergeCell>`` XML; ``.xls`` merges come from the BIFF8 MERGEDCELLS records
    of the normalized workbook, in the order its ``merged_cells.ranges`` lists
    them. A sheet with more than ``max_per_sheet`` ranges keeps the first
    ``max_per_sheet`` and reports the observed count (``exceeded``).
    ``sheet_name`` reads that one sheet only.
    """

    path = Path(path)
    if sniff_source_format(path) == SourceFormat.XLSX:
        return _xlsx_merged_ranges(path, max_per_sheet, max_sheets, sheet_name)
    normalized = _normalized_xls(path, deadline_seconds)
    result: dict[str, SheetMergedRanges] = {}
    sheets = normalized.sheets if max_sheets is None else normalized.sheets[:max_sheets]
    for sheet in sheets:
        if sheet_name is not None and sheet.name != sheet_name:
            continue
        # Same insertion order as ``_build_workbook``'s ``merge_cells`` calls, so
        # the order equals ``workbook[sheet].merged_cells.ranges``.
        ordered = MultiCellRange()
        for start_row, end_row, start_column, end_column in sheet.merges:
            ordered.add(
                CellRange(
                    min_col=start_column,
                    min_row=start_row,
                    max_col=end_column,
                    max_row=end_row,
                )
            )
        refs = [str(cell_range) for cell_range in ordered.ranges]
        result[sheet.name] = _sheet_merged_ranges(refs, max_per_sheet)
    return result


def _xlsx_merged_ranges(
    path: Path, max_per_sheet: int, max_sheets: int | None, only_sheet: str | None
) -> dict[str, SheetMergedRanges]:
    with zipfile.ZipFile(path) as archive:
        names = set(archive.namelist())
        workbook_root = ElementTree.fromstring(archive.read("xl/workbook.xml"))
        rel_root = ElementTree.fromstring(archive.read("xl/_rels/workbook.xml.rels"))
        relationship_targets = {
            relation.attrib["Id"]: relation.attrib["Target"]
            for relation in rel_root
            if relation.attrib.get("Id") and relation.attrib.get("Target")
        }
        result: dict[str, SheetMergedRanges] = {}
        sheets = workbook_root.findall(".//{*}sheet")
        for sheet in sheets if max_sheets is None else sheets[:max_sheets]:
            sheet_name = sheet.attrib.get("name")
            relationship_id = sheet.attrib.get(_RELATIONSHIP_ID)
            if not sheet_name or not relationship_id:
                continue
            if only_sheet is not None and sheet_name != only_sheet:
                continue
            target = relationship_targets.get(relationship_id)
            if not target:
                continue
            entry = _relationship_entry(target)
            if entry not in names:
                continue
            refs = [
                ref.decode("utf-8")
                for ref in _MERGE_CELL_PATTERN.findall(archive.read(entry))
            ]
            result[sheet_name] = _sheet_merged_ranges(refs, max_per_sheet)
        return result


def _sheet_merged_ranges(refs: list[str], max_per_sheet: int) -> SheetMergedRanges:
    kept = tuple(refs[:max_per_sheet])
    ranges = []
    for ref in kept:
        try:
            min_col, min_row, max_col, max_row = range_boundaries(ref)
        except (TypeError, ValueError):
            continue
        if None in (min_col, min_row, max_col, max_row):
            continue
        ranges.append(
            MergedRange(
                ref=ref,
                min_row=min_row,
                max_row=max_row,
                min_col=min_col,
                max_col=max_col,
            )
        )
    return SheetMergedRanges(refs=kept, ranges=tuple(ranges), observed=len(refs))


def _relationship_entry(target: str) -> str:
    if target.startswith("/"):
        return target.lstrip("/")
    return str(PurePosixPath("xl") / target)


# --- compound file checks ---------------------------------------------------------


def _check_compound_file(data: bytes, *, expect_workbook: bool) -> None:
    try:
        compound = CompDoc(data, logfile=io.StringIO())
    except Exception as exc:
        raise WorkbookSourceError("IMPORT_FILE_CONTENT_MISMATCH", "compound file") from exc

    names = {str(entry.name).upper() for entry in compound.dirlist}
    if names & ENCRYPTED_OOXML_STREAMS:
        raise WorkbookSourceError("IMPORT_FILE_ENCRYPTED")
    if names & VBA_STORAGE_NAMES:
        raise WorkbookSourceError("IMPORT_FILE_MACRO_NOT_ALLOWED")
    if not expect_workbook:
        return

    stream = compound.get_named_stream("Workbook")
    if not stream:
        # "Book" is BIFF5/7, which this importer does not accept.
        raise WorkbookSourceError("IMPORT_FILE_CONTENT_MISMATCH", "no BIFF8 Workbook stream")
    _check_workbook_globals(bytes(stream))


def _check_workbook_globals(stream: bytes) -> None:
    records = _biff_records(stream)
    first = next(records, None)
    if first is None or first[0] != BIFF_BOF or len(first[1]) < 2:
        raise WorkbookSourceError("IMPORT_FILE_CONTENT_MISMATCH", "BOF")
    if struct.unpack_from("<H", first[1])[0] != BIFF8_VERSION:
        raise WorkbookSourceError("IMPORT_FILE_CONTENT_MISMATCH", "BIFF version")
    for record_type, payload in records:
        if record_type == BIFF_EOF:
            return
        if record_type == BIFF_FILEPASS:
            raise WorkbookSourceError("IMPORT_FILE_ENCRYPTED")
        if record_type == BIFF_BOUNDSHEET and len(payload) >= 6:
            if payload[5] in BOUNDSHEET_MACRO_TYPES:
                raise WorkbookSourceError("IMPORT_FILE_MACRO_NOT_ALLOWED")
    raise WorkbookSourceError("IMPORT_FILE_CONTENT_MISMATCH", "globals EOF")


def _biff_records(stream: bytes) -> Iterator[tuple[int, bytes]]:
    offset = 0
    while offset + 4 <= len(stream):
        record_type, length = struct.unpack_from("<HH", stream, offset)
        offset += 4
        yield record_type, stream[offset : offset + length]
        offset += length


# --- BIFF8 -> normalized openpyxl workbook ---------------------------------------


@dataclass(frozen=True)
class _NormalizedSheet:
    name: str
    state: str
    # (row, column, value) with 1-based coordinates; value None marks a
    # formatted-but-empty cell, kept inside the sheet dimension like openpyxl does
    # for styled empty .xlsx cells.
    cells: tuple[tuple[int, int, Any], ...]
    merges: tuple[tuple[int, int, int, int], ...]


_cache_lock = threading.Lock()
_cache: dict[tuple[str, int, int], _NormalizedXls] = {}


def _normalized_xls(path: Path, deadline_seconds: float) -> _NormalizedXls:
    stat = path.stat()
    key = (str(path.resolve()), stat.st_size, stat.st_mtime_ns)
    with _cache_lock:
        cached = _cache.get(key)
        if cached is not None:
            return cached
    converted = _read_xls(path, time.monotonic() + deadline_seconds)
    with _cache_lock:
        # One entry is enough: detection and parsing open the same file back to back.
        _cache.clear()
        _cache[key] = converted
    return converted


def _build_workbook(normalized: _NormalizedXls) -> Any:
    workbook = Workbook()
    workbook.remove(workbook.active)
    for sheet in normalized.sheets:
        target = workbook.create_sheet(title=sheet.name)
        target.sheet_state = sheet.state
        for row, column, value in sheet.cells:
            target.cell(row=row, column=column, value=value)
        for start_row, end_row, start_column, end_column in sheet.merges:
            target.merge_cells(
                start_row=start_row,
                end_row=end_row,
                start_column=start_column,
                end_column=end_column,
            )
    return workbook


def _read_xls(path: Path, deadline: float) -> _NormalizedXls:
    try:
        book = xlrd.open_workbook(
            str(path), formatting_info=True, on_demand=True, logfile=io.StringIO()
        )
    except xlrd.biffh.XLRDError as exc:
        if "encrypted" in str(exc).lower():
            raise WorkbookSourceError("IMPORT_FILE_ENCRYPTED") from exc
        raise WorkbookSourceError("WORKBOOK_READ_FAILED", str(exc)) from exc
    except Exception as exc:  # corrupt BIFF stream
        raise WorkbookSourceError("WORKBOOK_READ_FAILED", str(exc)) from exc

    epoch = MAC_EPOCH if book.datemode == 1 else WINDOWS_EPOCH
    sheets: list[_NormalizedSheet] = []
    issues: list[SourceIssue] = []
    cell_budget = MAX_XLS_CELLS
    try:
        for sheet_index in range(book.nsheets):
            source = book.sheet_by_index(sheet_index)
            cells: list[tuple[int, int, Any]] = []
            for row_index in range(source.nrows):
                if row_index % 256 == 0 and time.monotonic() > deadline:
                    raise WorkbookSourceError("XLS_CONVERSION_TIMEOUT")
                row_length = source.row_len(row_index)
                cell_budget -= row_length
                if cell_budget < 0:
                    raise WorkbookSourceError("XLS_CONVERSION_LIMIT_EXCEEDED", "cells")
                for column_index in range(row_length):
                    cell = source.cell(row_index, column_index)
                    ctype = cell.ctype
                    # FILE-UPLOAD-03: a formatted empty cell (XL_CELL_BLANK) has no
                    # value. Materializing it stretched real sheets to 256 columns
                    # and pushed inspection/mapping over their column limits.
                    if ctype in (xlrd.XL_CELL_EMPTY, xlrd.XL_CELL_BLANK):
                        continue
                    row, column = row_index + 1, column_index + 1
                    cells.append((row, column, _cell_value(cell, ctype, epoch)))
                    if ctype == xlrd.XL_CELL_ERROR:
                        issues.append(
                            SourceIssue(
                                code="XLS_CELL_ERROR",
                                sheet=source.name,
                                cell=f"{get_column_letter(column)}{row}",
                                row=row,
                                column=column,
                            )
                        )
            merges = tuple(
                (row_low + 1, row_high, column_low + 1, column_high)
                for row_low, row_high, column_low, column_high in source.merged_cells
                if row_high - row_low > 1 or column_high - column_low > 1
            )
            sheets.append(
                _NormalizedSheet(
                    name=source.name,
                    state=_SHEET_STATES.get(source.visibility, "visible"),
                    cells=tuple(cells),
                    merges=merges,
                )
            )
            book.unload_sheet(sheet_index)
    finally:
        book.release_resources()

    return _NormalizedXls(sheets=tuple(sheets), issues=tuple(issues))


def _cell_value(cell: Any, ctype: int, epoch: Any) -> Any:
    value = cell.value
    if ctype == xlrd.XL_CELL_TEXT:
        return value
    if ctype == xlrd.XL_CELL_NUMBER:
        # openpyxl reads an integral .xlsx number ("4") as int; match it.
        return int(value) if float(value).is_integer() else float(value)
    if ctype == xlrd.XL_CELL_DATE:
        return from_excel(value, epoch)
    if ctype == xlrd.XL_CELL_BOOLEAN:
        return bool(value)
    # XL_CELL_BLANK (formatted, empty) and XL_CELL_ERROR both become None.
    return None

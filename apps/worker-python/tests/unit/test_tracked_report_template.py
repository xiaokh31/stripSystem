"""The Git-tracked unloading report template used by clean checkouts (PUBLIC-DEPLOY-06).

samples/templates/ is local-only, so the cloud VM and the ARM64 parity gate use
templates/report/unloading-report-en-v1.xlsx: a byte-for-byte copy of the
business template except that the personal author fields in docProps/core.xml
are blank.
"""

from __future__ import annotations

import hashlib
from datetime import datetime
from pathlib import Path
from types import SimpleNamespace
from zipfile import ZipFile

import pytest

from worker_python.reports.excel_report_writer import DEFAULT_TEMPLATE_PATH, write_excel_report


WORKER_ROOT = Path(__file__).resolve().parents[2]
TRACKED_TEMPLATE = WORKER_ROOT / "templates" / "report" / "unloading-report-en-v1.xlsx"
TRACKED_TEMPLATE_SHA256 = "aefa330989799480dc568145344b010b3bd5e1e4960c1f4f9456890982101643"


def test_tracked_report_template_is_pinned() -> None:
    assert hashlib.sha256(TRACKED_TEMPLATE.read_bytes()).hexdigest() == TRACKED_TEMPLATE_SHA256


def test_tracked_report_template_has_no_personal_author_metadata() -> None:
    with ZipFile(TRACKED_TEMPLATE) as archive:
        core = archive.read("docProps/core.xml").decode("utf-8")
    assert "<dc:creator></dc:creator>" in core
    assert "<cp:lastModifiedBy></cp:lastModifiedBy>" in core


@pytest.mark.skipif(not DEFAULT_TEMPLATE_PATH.is_file(), reason="local business template not present")
def test_tracked_report_template_matches_business_template_except_author_metadata() -> None:
    with ZipFile(DEFAULT_TEMPLATE_PATH) as business, ZipFile(TRACKED_TEMPLATE) as tracked:
        assert business.namelist() == tracked.namelist()
        changed = [
            name for name in business.namelist() if business.read(name) != tracked.read(name)
        ]
    assert changed in ([], ["docProps/core.xml"])


def test_tracked_report_template_generates_a_report(tmp_path: Path) -> None:
    result = write_excel_report(
        parsed_result=SimpleNamespace(containerNo="PRTY1234560"),
        pallet_result=SimpleNamespace(
            plans=(SimpleNamespace(destinationCode="YYC4", finalPallets=2, totalCartons=20),)
        ),
        output_dir=tmp_path,
        template_path=TRACKED_TEMPLATE,
        report_datetime=datetime(2026, 12, 4, 9, 30),
    )

    assert not result.errors
    assert result.writtenDestinationCount == 1
    assert result.outputPath.is_file()

"""AMZ-POD-02 Delivery Order renderer golden tests.

Every payload in this module is SYNTHETIC: the Fulfillment Center ``TST1``, the
container numbers ``TSTU…``, the FBA Shipment IDs ``FBATEST…``, the Ref# values
``REFTEST…`` and the ISA IDs are invented, format-valid placeholders. Real POD
samples are only used for the manual layout comparison recorded in
``docs/reports/amz-pod-02-renderer-verification.md``.
"""

from __future__ import annotations

import hashlib
import io
import json
import re
import zipfile
from pathlib import Path
from typing import Any

import pymupdf
import openpyxl
import pytest
import zxingcpp
from PIL import Image
from typer.testing import CliRunner

from worker_python.cli import app
from worker_python.pod import (
    LAYOUT_WORKBOOK_MANIFEST_PATH,
    LAYOUT_WORKBOOK_PATH,
    ROWS_PER_PAGE,
    PodRenderError,
    plan_delivery_order,
    render_delivery_order,
    render_delivery_order_pdf,
    render_delivery_order_xlsx,
)

SYNTHETIC_ISA = "100000000001"
SYNTHETIC_FC = {"code": "TST1", "address": "100 Synthetic Way NW, Testville, AB T0T 0T0"}


def synthetic_payload(
    line_counts: list[int],
    pallets: list[int] | None = None,
    *,
    isa_id: str = SYNTHETIC_ISA,
) -> dict[str, Any]:
    pallets = pallets or [index + 2 for index in range(len(line_counts))]
    containers = []
    serial = 0
    total_cartons = 0
    for index, count in enumerate(line_counts):
        lines = []
        for _ in range(count):
            serial += 1
            cartons = serial % 7 + 1
            total_cartons += cartons
            lines.append(
                {
                    "shipmentId": f"FBATEST{serial:05d}",
                    "referenceNo": f"REFTEST{serial:03d}",
                    "cartons": cartons,
                    "weight": f"{serial * 1.5:.2f}",
                }
            )
        containers.append(
            {
                "containerNo": f"TSTU{index + 1:07d}",
                "palletCount": pallets[index],
                "lines": lines,
            }
        )
    return {
        "schemaVersion": 1,
        "fulfillmentCenter": dict(SYNTHETIC_FC),
        "isaId": isa_id,
        "deliveryDateText": "01/15/2027 10:00 MDT",
        "containers": containers,
        "totals": {"pallets": sum(pallets), "cartons": total_cartons},
    }


def _pdf_pages_text(pdf: bytes) -> list[str]:
    with pymupdf.open(stream=pdf, filetype="pdf") as document:
        return [page.get_text("text") for page in document]


def _pdf_page_count(pdf: bytes) -> int:
    with pymupdf.open(stream=pdf, filetype="pdf") as document:
        return document.page_count


def _decode_pdf_barcodes(pdf: bytes) -> list[list[tuple[str, str]]]:
    results = []
    with pymupdf.open(stream=pdf, filetype="pdf") as document:
        for page in document:
            pixmap = page.get_pixmap(dpi=300)
            image = Image.open(io.BytesIO(pixmap.tobytes("png")))
            results.append(
                [(str(item.format), item.text) for item in zxingcpp.read_barcodes(image)]
            )
    return results


def _shipment_ids(text: str) -> list[str]:
    return re.findall(r"FBATEST\d{5}", text)


# --- Pagination plan --------------------------------------------------------


def test_rows_per_page_is_measured_from_template() -> None:
    # 1Page..4Page each hold detail rows 4..38 of a 44-row page block.
    assert ROWS_PER_PAGE == 35


@pytest.mark.parametrize(
    ("line_counts", "expected_rows"),
    [
        ([1], [1]),
        ([8, 3, 15, 4], [30]),
        ([35], [35]),
        ([36], [35, 1]),
        ([30, 10], [35, 5]),
        ([20] * 6, [35, 35, 35, 15]),
    ],
)
def test_plan_paginates_rows(line_counts: list[int], expected_rows: list[int]) -> None:
    plan = plan_delivery_order(synthetic_payload(line_counts))
    assert [page.row_count for page in plan.pages] == expected_rows
    assert [page.label for page in plan.pages] == [
        f"{index}  OF  {len(expected_rows)}" for index in range(1, len(expected_rows) + 1)
    ]


def test_plan_container_spanning_pages_repeats_container_and_counts_pallets_once() -> None:
    payload = synthetic_payload([30, 10], pallets=[9, 4])
    plan = plan_delivery_order(payload)

    first, second = plan.pages
    assert [(f.container_no, f.pallet_count, f.continued) for f in first.fragments] == [
        ("TSTU0000001", 9, False),
        ("TSTU0000002", 4, False),
    ]
    assert [(f.container_no, f.pallet_count, f.continued) for f in second.fragments] == [
        ("TSTU0000002", None, True),
    ]
    assert second.fragments[0].pallet_text == "(cont.)"
    assert first.pallet_total == 13
    assert second.pallet_total == 0
    assert plan.total_pallets == 13
    assert first.carton_total + second.carton_total == plan.total_cartons


def test_plan_rejects_total_mismatch() -> None:
    payload = synthetic_payload([3])
    payload["totals"]["cartons"] += 1
    with pytest.raises(PodRenderError) as error:
        plan_delivery_order(payload)
    assert error.value.code == "POD_RENDER_TOTAL_MISMATCH"


@pytest.mark.parametrize(
    "mutate",
    [
        lambda p: p.update(isaId="12AB"),
        lambda p: p.update(isaId="1" * 21),
        lambda p: p.update(containers=[]),
        lambda p: p["containers"][0].update(lines=[]),
        lambda p: p["containers"][0]["lines"][0].update(shipmentId=""),
        lambda p: p["containers"][0]["lines"][0].update(cartons=-1),
        lambda p: p.update(deliveryDateText="x" * 41),
        lambda p: p["fulfillmentCenter"].update(code=""),
        lambda p: p.update(unexpected=True),
    ],
)
def test_plan_rejects_invalid_payload(mutate: Any) -> None:
    payload = synthetic_payload([2])
    mutate(payload)
    with pytest.raises(PodRenderError) as error:
        plan_delivery_order(payload)
    assert error.value.code == "POD_RENDER_PAYLOAD_INVALID"


def test_plan_shrinks_or_wraps_long_text_instead_of_overflowing() -> None:
    payload = synthetic_payload([2])
    payload["fulfillmentCenter"]["address"] = "Synthetic Industrial Park " * 5
    payload["containers"][0]["lines"][0]["referenceNo"] = "REFTEST-" + "9" * 22
    plan = plan_delivery_order(payload)

    assert plan.address_fit.size_pt < 8.96
    assert plan.address_fit.fits
    ref_fit = plan.pages[0].fragments[0].rows[0].reference_fit
    assert ref_fit.size_pt < 8.96
    assert ref_fit.fits


# --- PDF --------------------------------------------------------------------


@pytest.mark.parametrize(
    ("line_counts", "expected_rows"),
    [
        ([1], [1]),
        ([8, 3, 15, 4], [30]),
        ([35], [35]),
        ([36], [35, 1]),
        ([30, 10], [35, 5]),
        ([20] * 6, [35, 35, 35, 15]),
    ],
)
def test_pdf_structure(line_counts: list[int], expected_rows: list[int]) -> None:
    payload = synthetic_payload(line_counts)
    plan = plan_delivery_order(payload)
    pdf = render_delivery_order_pdf(payload)

    assert pdf.startswith(b"%PDF-")
    pages = _pdf_pages_text(pdf)
    assert len(pages) == len(expected_rows)
    with pymupdf.open(stream=pdf, filetype="pdf") as document:
        for page in document:
            assert (round(page.rect.width), round(page.rect.height)) == (612, 792)

    for index, text in enumerate(pages):
        page_plan = plan.pages[index]
        assert len(_shipment_ids(text)) == expected_rows[index]
        assert "DELIVERY ORDER" in text
        assert re.search(rf"\b{index + 1}\s+OF\s+{len(pages)}\b", text)
        assert "TST1, 100 Synthetic Way NW" in text
        assert "Total" in text
        assert "AMAZON Please stamp and sign:" in text
        assert "Time In:" in text and "Time Out:" in text
        assert "Inbound Shipment Appointment (ISA) ID:" in text
        assert text.count(SYNTHETIC_ISA) >= 2  # ISA text + human-readable barcode text
        assert "01/15/2027" in text
        totals = re.search(r"Total\s+(\d+)\s+(\d+)", text)
        assert totals is not None
        assert (int(totals.group(1)), int(totals.group(2))) == (
            page_plan.pallet_total,
            page_plan.carton_total,
        )
        for fragment in page_plan.fragments:
            assert fragment.container_no in text


def test_pdf_four_containers_like_sample_structure() -> None:
    payload = synthetic_payload([8, 3, 15, 4], pallets=[5, 7, 17, 1])
    text = _pdf_pages_text(render_delivery_order_pdf(payload))[0]
    assert re.search(r"Total\s+30\s+" + str(payload["totals"]["cartons"]), text)
    for index in range(1, 5):
        assert text.count(f"TSTU{index:07d}") == 1


def test_pdf_container_spanning_pages_shows_container_on_each_page() -> None:
    payload = synthetic_payload([30, 10], pallets=[9, 4])
    first, second = _pdf_pages_text(render_delivery_order_pdf(payload))
    assert "TSTU0000002" in first and "TSTU0000002" in second
    assert "(cont.)" in second


def test_pdf_barcode_decodes_to_isa_on_every_page() -> None:
    for isa in (SYNTHETIC_ISA, "1234567890123", "98765432109876543210"):
        payload = synthetic_payload([36], isa_id=isa)
        decoded = _decode_pdf_barcodes(render_delivery_order_pdf(payload))
        assert decoded == [[("Code 128", isa)], [("Code 128", isa)]]


def test_pdf_long_text_stays_inside_table() -> None:
    payload = synthetic_payload([2])
    payload["fulfillmentCenter"]["address"] = "Synthetic Industrial Park " * 5
    payload["containers"][0]["lines"][0]["referenceNo"] = "REFTEST-" + "9" * 22
    pdf = render_delivery_order_pdf(payload)
    assert _pdf_page_count(pdf) == 1
    with pymupdf.open(stream=pdf, filetype="pdf") as document:
        page = document[0]
        drawings = page.get_drawings()
        left = min(item["rect"].x0 for item in drawings)
        right = max(item["rect"].x1 for item in drawings)
        for block in page.get_text("dict")["blocks"]:
            for line in block.get("lines", []):
                for span in line["spans"]:
                    if span["text"].strip():
                        assert left - 0.5 <= span["bbox"][0]
                        assert span["bbox"][2] <= right + 0.5


def test_pdf_is_byte_deterministic() -> None:
    payload = synthetic_payload([20] * 6)
    assert render_delivery_order_pdf(payload) == render_delivery_order_pdf(payload)


def test_pdf_has_no_cjk_text() -> None:
    text = "".join(_pdf_pages_text(render_delivery_order_pdf(synthetic_payload([3]))))
    assert not re.search(r"[㐀-鿿]", text)


# --- Excel ------------------------------------------------------------------


def _load_xlsx(xlsx: bytes) -> openpyxl.Workbook:
    return openpyxl.load_workbook(io.BytesIO(xlsx))


@pytest.mark.parametrize(
    ("line_counts", "expected_pages"),
    [([1], 1), ([8, 3, 15, 4], 1), ([35], 1), ([36], 2), ([30, 10], 2), ([20] * 6, 4)],
)
def test_xlsx_structure(line_counts: list[int], expected_pages: int) -> None:
    payload = synthetic_payload(line_counts)
    plan = plan_delivery_order(payload)
    xlsx = render_delivery_order_xlsx(payload)
    workbook = _load_xlsx(xlsx)

    assert workbook.sheetnames == ["Delivery Order"]
    sheet = workbook["Delivery Order"]
    assert sheet.sheet_state == "visible"
    assert sheet.page_setup.paperSize == 1
    assert sheet.page_setup.orientation == "portrait"
    assert sheet.page_setup.fitToWidth == 1
    assert sheet.page_setup.fitToHeight == 0
    assert sheet.sheet_properties.pageSetUpPr.fitToPage is True
    assert sheet.print_area == f"'Delivery Order'!$A$1:$H${44 * expected_pages}"
    assert [brk.id for brk in sheet.row_breaks.brk] == [
        44 * page for page in range(1, expected_pages)
    ]
    merges = {str(item) for item in sheet.merged_cells.ranges}

    for page_index, page_plan in enumerate(plan.pages):
        top = page_index * 44
        assert sheet.cell(top + 1, 1).value == "DELIVERY ORDER"
        assert sheet.cell(top + 2, 2).value == "TST1, 100 Synthetic Way NW, Testville, AB T0T 0T0"
        assert sheet.cell(top + 3, 1).value == page_plan.label
        assert sheet.cell(top + 4, 8).value == "01/15/2027 10:00 MDT"
        assert f"H{top + 4}:H{top + 39}" in merges
        assert sheet.cell(top + 39, 1).value == "Total"
        assert sheet.cell(top + 39, 2).value == f"=SUM(B{top + 4}:B{top + 38})"
        assert sheet.cell(top + 39, 3).value == f"=SUM(C{top + 4}:C{top + 38})"
        assert sheet.cell(top + 40, 2).value == "TST1"
        assert sheet.cell(top + 42, 1).value == SYNTHETIC_ISA

        row = top + 4
        for fragment in page_plan.fragments:
            end = row + len(fragment.rows) - 1
            assert sheet.cell(row, 1).value == fragment.container_no
            expected_pallet = fragment.pallet_count if not fragment.continued else "(cont.)"
            assert sheet.cell(row, 2).value == expected_pallet
            if end > row:
                assert f"A{row}:A{end}" in merges
                assert f"B{row}:B{end}" in merges
            for offset, line in enumerate(fragment.rows):
                assert sheet.cell(row + offset, 3).value == line.cartons
                assert sheet.cell(row + offset, 4).value == line.shipment_id
                assert sheet.cell(row + offset, 6).value == line.reference_no
            row = end + 1
        for empty in range(row, top + 39):
            assert sheet.cell(empty, 1).value is None
            assert sheet.cell(empty, 4).value is None

    assert len(sheet._images) == expected_pages


def test_xlsx_values_are_numbers_and_formulas_are_in_sheet_only() -> None:
    xlsx = render_delivery_order_xlsx(synthetic_payload([3]))
    sheet = _load_xlsx(xlsx)["Delivery Order"]
    assert isinstance(sheet["C4"].value, int)
    assert isinstance(sheet["G4"].value, float)
    formulas = [
        cell.value
        for row in sheet.iter_rows()
        for cell in row
        if isinstance(cell.value, str) and cell.value.startswith("=")
    ]
    assert formulas and all(re.fullmatch(r"=SUM\([BC]\d+:[BC]\d+\)", f) for f in formulas)


def test_xlsx_package_is_clean() -> None:
    xlsx = render_delivery_order_xlsx(synthetic_payload([36]))
    with zipfile.ZipFile(io.BytesIO(xlsx)) as package:
        names = package.namelist()
        core = package.read("docProps/core.xml").decode()
        assert not any("externalLink" in name for name in names)
        assert not any("vbaProject" in name for name in names)
        assert "docProps/custom.xml" not in names
        assert "<dc:creator>Bestar Warehouse System</dc:creator>" in core
        assert "<cp:lastModifiedBy>Bestar Warehouse System</cp:lastModifiedBy>" in core
        assert "lastPrinted" not in core
        workbook_xml = package.read("xl/workbook.xml").decode()
        assert "externalReference" not in workbook_xml
        assert "#REF!" not in workbook_xml


def test_xlsx_barcode_images_decode_to_isa() -> None:
    isa = "98765432109876543210"
    xlsx = render_delivery_order_xlsx(synthetic_payload([36], isa_id=isa))
    with zipfile.ZipFile(io.BytesIO(xlsx)) as package:
        media = [name for name in package.namelist() if name.startswith("xl/media/")]
        assert media
        for name in media:
            image = Image.open(io.BytesIO(package.read(name)))
            decoded = [(str(r.format), r.text) for r in zxingcpp.read_barcodes(image)]
            assert decoded == [("Code 128", isa)]


def test_xlsx_is_byte_deterministic() -> None:
    payload = synthetic_payload([20] * 6)
    assert render_delivery_order_xlsx(payload) == render_delivery_order_xlsx(payload)


# --- Layout workbook --------------------------------------------------------


def test_layout_workbook_matches_manifest_and_is_sanitized() -> None:
    manifest = json.loads(LAYOUT_WORKBOOK_MANIFEST_PATH.read_text(encoding="utf-8"))
    digest = hashlib.sha256(LAYOUT_WORKBOOK_PATH.read_bytes()).hexdigest()
    assert manifest["layout_sha256"] == digest
    assert manifest["layout_version"] == "amazon-delivery-order-layout-v1"
    assert manifest["page_block"]["rows"] == 44
    assert manifest["page_block"]["detail_rows"] == [4, 38]
    assert manifest["page_block"]["total_row"] == 39
    assert manifest["sanitization"] == {
        "business_values": 0,
        "custom_properties": 0,
        "defined_names": 0,
        "external_links": 0,
        "formulas": 0,
        "hidden_sheets": 0,
        "images": 0,
        "vba_parts": 0,
    }

    workbook = openpyxl.load_workbook(LAYOUT_WORKBOOK_PATH)
    assert workbook.sheetnames == ["Delivery Order"]
    sheet = workbook["Delivery Order"]
    values = {
        cell.coordinate: cell.value
        for row in sheet.iter_rows()
        for cell in row
        if cell.value is not None
    }
    assert values == manifest["static_labels"]
    assert sheet.max_row == 44
    assert sheet.max_column == 8
    assert not sheet._images


def test_layout_workbook_is_tracked_path() -> None:
    assert LAYOUT_WORKBOOK_PATH.as_posix().endswith(
        "apps/worker-python/templates/pod/amazon-delivery-order-layout-v1.xlsx"
    )


# --- Atomic output and CLI --------------------------------------------------


def test_render_delivery_order_returns_both_documents() -> None:
    result = render_delivery_order(synthetic_payload([36]))
    assert result.page_count == 2
    assert result.pdf.startswith(b"%PDF-")
    assert result.xlsx.startswith(b"PK")
    assert result.pdf_sha256 == hashlib.sha256(result.pdf).hexdigest()
    assert result.xlsx_sha256 == hashlib.sha256(result.xlsx).hexdigest()


def test_render_fails_atomically_when_xlsx_fails(monkeypatch: pytest.MonkeyPatch) -> None:
    import worker_python.pod.render as render_module

    def broken(*_args: Any, **_kwargs: Any) -> bytes:
        raise RuntimeError("boom")

    monkeypatch.setattr(render_module, "build_xlsx", broken)
    with pytest.raises(PodRenderError) as error:
        render_delivery_order(synthetic_payload([2]))
    assert error.value.code == "POD_RENDER_XLSX_FAILED"


def test_cli_pod_render_writes_both_files(tmp_path: Path) -> None:
    payload_path = tmp_path / "payload.json"
    payload_path.write_text(json.dumps(synthetic_payload([8, 3, 15, 4])), encoding="utf-8")
    pdf_path = tmp_path / "out" / "pod.pdf"
    xlsx_path = tmp_path / "out" / "pod.xlsx"

    result = CliRunner().invoke(
        app,
        ["pod-render", "--input", str(payload_path), "--pdf", str(pdf_path), "--xlsx", str(xlsx_path)],
    )

    assert result.exit_code == 0, result.output
    summary = json.loads(result.output)
    assert summary["status"] == "OK"
    assert summary["pageCount"] == 1
    assert summary["pdf"]["sha256"] == hashlib.sha256(pdf_path.read_bytes()).hexdigest()
    assert summary["xlsx"]["sha256"] == hashlib.sha256(xlsx_path.read_bytes()).hexdigest()
    assert sorted(p.name for p in pdf_path.parent.iterdir()) == ["pod.pdf", "pod.xlsx"]


def test_cli_pod_render_failure_writes_nothing(tmp_path: Path) -> None:
    payload = synthetic_payload([2])
    payload["totals"]["pallets"] += 5
    payload_path = tmp_path / "payload.json"
    payload_path.write_text(json.dumps(payload), encoding="utf-8")
    out = tmp_path / "out"

    result = CliRunner().invoke(
        app,
        [
            "pod-render",
            "--input",
            str(payload_path),
            "--pdf",
            str(out / "pod.pdf"),
            "--xlsx",
            str(out / "pod.xlsx"),
        ],
    )

    assert result.exit_code == 65
    assert json.loads(result.output) == {
        "code": "POD_RENDER_TOTAL_MISMATCH",
        "field": "totals",
        "status": "ERROR",
    }
    assert not out.exists() or list(out.iterdir()) == []


def test_cli_pod_render_rejects_unreadable_json(tmp_path: Path) -> None:
    payload_path = tmp_path / "payload.json"
    payload_path.write_text("{not json", encoding="utf-8")
    result = CliRunner().invoke(
        app,
        ["pod-render", "--input", str(payload_path), "--pdf", str(tmp_path / "a.pdf"), "--xlsx", str(tmp_path / "a.xlsx")],
    )
    assert result.exit_code == 65
    assert json.loads(result.output)["code"] == "POD_RENDER_PAYLOAD_INVALID"

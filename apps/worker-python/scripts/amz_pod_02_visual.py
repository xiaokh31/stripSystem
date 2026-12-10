"""AMZ-POD-02 visual evidence: render synthetic Delivery Orders and verify them.

``prepare`` (worker container): render every golden case to PDF + Excel, rasterize
the PDFs, rasterize the approved sample for side-by-side review, and write an
edited copy of one workbook (one carton count changed) for recalculation.

``verify`` (worker container, after LibreOffice converted the workbooks in the
report-visual container): compare page counts, text, barcodes and grid
geometry of Excel -> PDF against the renderer's PDF, and check the recalculated
Total of the edited workbook.

All payloads are SYNTHETIC. The rasterized sample stays in the git-ignored
``test-results`` directory and is never quoted in tracked files.
"""

from __future__ import annotations

import csv
import io
import json
import re
import sys
from pathlib import Path
from typing import Any

import openpyxl
import pymupdf
import zxingcpp
from PIL import Image

from worker_python.pod import plan_delivery_order, render_delivery_order

SAMPLE_PDF = Path("/workspace/samples/pods/YEG2-1.pdf")
ISA = "100000000001"

CASES: dict[str, dict[str, Any]] = {
    "one-line": {"counts": [1]},
    "sample-structure": {"counts": [8, 3, 15, 4], "pallets": [5, 7, 17, 1]},
    "capacity-35": {"counts": [35]},
    "capacity-36": {"counts": [36]},
    "container-spans-page": {"counts": [30, 10], "pallets": [9, 4]},
    "many-120": {"counts": [20] * 6},
    "long-text": {"counts": [2], "long": True},
}


def synthetic_payload(counts: list[int], pallets: list[int] | None = None, *, long: bool = False) -> dict[str, Any]:
    pallets = pallets or [index + 2 for index in range(len(counts))]
    containers, serial, cartons_total = [], 0, 0
    for index, count in enumerate(counts):
        lines = []
        for _ in range(count):
            serial += 1
            cartons = serial % 7 + 1
            cartons_total += cartons
            lines.append(
                {
                    "shipmentId": f"FBATEST{serial:05d}",
                    "referenceNo": f"REFTEST{serial:03d}",
                    "cartons": cartons,
                    "weight": f"{serial * 1.5:.2f}",
                }
            )
        containers.append({"containerNo": f"TSTU{index + 1:07d}", "palletCount": pallets[index], "lines": lines})
    payload: dict[str, Any] = {
        "schemaVersion": 1,
        "fulfillmentCenter": {"code": "TST1", "address": "100 Synthetic Way NW, Testville, AB T0T 0T0"},
        "isaId": ISA,
        "deliveryDateText": "01/15/2027 10:00 MDT",
        "containers": containers,
        "totals": {"pallets": sum(pallets), "cartons": cartons_total},
    }
    if long:
        payload["fulfillmentCenter"]["address"] = "Synthetic Industrial Park " * 5
        payload["containers"][0]["lines"][0]["referenceNo"] = "REFTEST-" + "9" * 22
    return payload


def _rasterize(pdf: Path, prefix: Path, dpi: int = 100) -> list[Path]:
    paths = []
    with pymupdf.open(pdf) as document:
        for index, page in enumerate(document):
            path = prefix.parent / f"{prefix.name}-{index + 1}.png"
            page.get_pixmap(dpi=dpi).save(path)
            paths.append(path)
    return paths


def _side_by_side(left: Path, right: Path, output: Path) -> None:
    a, b = Image.open(left).convert("RGB"), Image.open(right).convert("RGB")
    height = max(a.height, b.height)
    canvas = Image.new("RGB", (a.width + b.width + 20, height), "white")
    canvas.paste(a, (0, 0))
    canvas.paste(b, (a.width + 20, 0))
    canvas.save(output)


def prepare(out: Path) -> None:
    out.mkdir(parents=True, exist_ok=True)
    (out / "png").mkdir(exist_ok=True)
    expectations: dict[str, Any] = {}
    for name, case in CASES.items():
        payload = synthetic_payload(case["counts"], case.get("pallets"), long=case.get("long", False))
        plan = plan_delivery_order(payload)
        rendered = render_delivery_order(payload)
        (out / f"{name}.json").write_text(json.dumps(payload, indent=2), encoding="utf-8")
        (out / f"{name}.pdf").write_bytes(rendered.pdf)
        (out / f"{name}.xlsx").write_bytes(rendered.xlsx)
        _rasterize(out / f"{name}.pdf", out / "png" / f"{name}-renderer")
        expectations[name] = {
            "pages": plan.page_count,
            "rowsPerPage": [page.row_count for page in plan.pages],
            "pageTotals": [[page.pallet_total, page.carton_total] for page in plan.pages],
        }

    workbook = openpyxl.load_workbook(out / "sample-structure.xlsx")
    sheet = workbook.active
    before = sheet["C4"].value
    sheet["C4"].value = before + 10
    workbook.save(out / "edited.xlsx")
    expectations["edited"] = {
        "cell": "C4",
        "before": before,
        "after": before + 10,
        "expectedTotalCartons": expectations["sample-structure"]["pageTotals"][0][1] + 10,
    }

    if SAMPLE_PDF.exists():
        sample = _rasterize(SAMPLE_PDF, out / "png" / "sample-YEG2-1")
        _side_by_side(sample[0], out / "png" / "sample-structure-renderer-1.png", out / "png" / "compare-sample-vs-renderer.png")
    (out / "expectations.json").write_text(json.dumps(expectations, indent=2), encoding="utf-8")
    print(json.dumps({"status": "PREPARED", "cases": sorted(CASES)}))


def _vertical_lines(page: pymupdf.Page) -> list[float]:
    """Normalized x of long vertical strokes (column borders) inside the table."""
    xs: list[float] = []
    # Header + detail + Total rows only; the footer holds the barcode bars.
    body_bottom = page.rect.height * 0.62
    for drawing in page.get_drawings():
        for item in drawing["items"]:
            if item[0] == "l":
                p1, p2 = item[1], item[2]
                if abs(p1.x - p2.x) < 0.5 and abs(p1.y - p2.y) > 5 and min(p1.y, p2.y) < body_bottom:
                    xs.append(round(p1.x, 1))
            elif item[0] == "re":
                rect = item[1]
                if rect.width < 2.5 and rect.height > 5 and rect.y0 < body_bottom:
                    xs.append(round(rect.x0 + rect.width / 2, 1))
    if not xs:
        return []
    left, right = min(xs), max(xs)
    unique: list[float] = []
    for x in sorted(xs):
        value = (x - left) / (right - left)
        if not unique or value - unique[-1] > 0.01:
            unique.append(round(value, 3))
    return unique


def _page_texts(pdf: Path) -> list[str]:
    with pymupdf.open(pdf) as document:
        return [page.get_text("text") for page in document]


def _barcodes(pdf: Path) -> list[list[str]]:
    result = []
    with pymupdf.open(pdf) as document:
        for page in document:
            image = Image.open(io.BytesIO(page.get_pixmap(dpi=300).tobytes("png")))
            result.append([f"{r.format}:{r.text}" for r in zxingcpp.read_barcodes(image)])
    return result


def verify(out: Path) -> int:
    expectations = json.loads((out / "expectations.json").read_text(encoding="utf-8"))
    lo = out / "lo"
    summary: dict[str, Any] = {"cases": {}, "failures": []}
    for name in CASES:
        ours, excel = out / f"{name}.pdf", lo / f"{name}.pdf"
        expected = expectations[name]
        case: dict[str, Any] = {}
        if not excel.exists():
            summary["failures"].append(f"{name}: LibreOffice PDF missing")
            continue
        ours_text, excel_text = _page_texts(ours), _page_texts(excel)
        case["pages"] = {"renderer": len(ours_text), "excel": len(excel_text), "expected": expected["pages"]}
        if not len(ours_text) == len(excel_text) == expected["pages"]:
            summary["failures"].append(f"{name}: page count mismatch {case['pages']}")
        rows = [len(re.findall(r"FBATEST\d{5}", text)) for text in excel_text]
        case["excelRowsPerPage"] = rows
        if rows != expected["rowsPerPage"]:
            summary["failures"].append(f"{name}: Excel rows per page {rows} != {expected['rowsPerPage']}")
        for index, text in enumerate(excel_text):
            label = f"{index + 1}  OF  {expected['pages']}"
            if not re.search(rf"\b{index + 1}\s+OF\s+{expected['pages']}\b", text):
                summary["failures"].append(f"{name}: Excel page {index + 1} missing '{label}'")
            for needle in ("DELIVERY ORDER", "Total", "Time In:", "Time Out:", "AMAZON Please stamp and sign:", ISA):
                if needle not in text:
                    summary["failures"].append(f"{name}: Excel page {index + 1} missing {needle!r}")
        barcodes = {"renderer": _barcodes(ours), "excel": _barcodes(excel)}
        case["barcodes"] = barcodes
        for source, pages in barcodes.items():
            if pages != [[f"Code 128:{ISA}"]] * expected["pages"]:
                summary["failures"].append(f"{name}: {source} barcode decode {pages}")
        with pymupdf.open(ours) as a, pymupdf.open(excel) as b:
            ours_lines, excel_lines = _vertical_lines(a[0]), _vertical_lines(b[0])
        case["columnBorders"] = {"renderer": ours_lines, "excel": excel_lines}
        if len(ours_lines) != len(excel_lines) or any(
            abs(x - y) > 0.015 for x, y in zip(ours_lines, excel_lines)
        ):
            summary["failures"].append(f"{name}: column borders differ {ours_lines} vs {excel_lines}")
        summary["cases"][name] = case

    edited_csv = lo / "edited.csv"
    edited = expectations["edited"]
    total = None
    if edited_csv.exists():
        with edited_csv.open(encoding="utf-8", newline="") as stream:
            for row in csv.reader(stream):
                if row and row[0].strip() == "Total":
                    total = row[2].strip()
                    break
    summary["recalculation"] = {"expected": edited["expectedTotalCartons"], "libreOffice": total}
    if total is None or int(float(total)) != edited["expectedTotalCartons"]:
        summary["failures"].append(f"edited: recalculated Total {total} != {edited['expectedTotalCartons']}")

    for name in ("sample-structure", "container-spans-page"):
        renderer_png = out / "png" / f"{name}-renderer-1.png"
        excel_png = lo / f"{name}-1.png"
        if renderer_png.exists() and excel_png.exists():
            _side_by_side(renderer_png, excel_png, out / "png" / f"compare-{name}-renderer-vs-excel.png")

    summary["status"] = "PASS" if not summary["failures"] else "FAIL"
    (out / "visual-summary.json").write_text(json.dumps(summary, indent=2), encoding="utf-8")
    print(json.dumps({"status": summary["status"], "failures": summary["failures"]}, indent=2))
    return 0 if summary["status"] == "PASS" else 1


def main(argv: list[str]) -> int:
    if len(argv) != 3 or argv[1] not in {"prepare", "verify"}:
        print("usage: amz_pod_02_visual.py prepare|verify <dir>", file=sys.stderr)
        return 2
    out = Path(argv[2])
    if argv[1] == "prepare":
        prepare(out)
        return 0
    return verify(out)


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))

"""Generate the PUBLIC-DEPLOY-06 parity artifacts inside one application image.

Runs with the image's own worker virtual environment, for example:

    /workspace/apps/worker-python/.venv/bin/python -I generate_artifacts.py \
        inputs --output /parity/input
    /workspace/apps/worker-python/.venv/bin/python -I generate_artifacts.py \
        generate --input /parity/input --output /parity/out

Every input is synthetic and produced by Git-tracked code: the unloading list
below, the de-identified wage attendance generator under
apps/worker-python/tests/fixtures and the tracked report/wage templates. No
file under samples/ is read, so a clean checkout on the cloud VM runs the same
comparison. Inputs are generated once and the same bytes are given to every
architecture, because the input SHA-256 seeds the pallet IDs.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import platform
import resource
import shutil
import subprocess
import sys
import time
from datetime import date, datetime
from pathlib import Path
from typing import Any

WORKER_ROOT = Path("/workspace/apps/worker-python")
REPORT_TEMPLATE = WORKER_ROOT / "templates" / "report" / "unloading-report-en-v1.xlsx"
REPORT_TEMPLATE_SHA256 = "aefa330989799480dc568145344b010b3bd5e1e4960c1f4f9456890982101643"
WAGE_FIXTURE_DIR = WORKER_ROOT / "tests" / "fixtures"
INPUT_WORKBOOK = "PRTY1234560 parity unloading list.xlsx"
CONTAINER_NO = "PRTY1234560"
# Fixed business instants (America/Edmonton). generated_at drives the report
# DATE/Time cells, the label date and the HTML/parsed JSON timestamps, so a
# fixed value makes those fields comparable instead of excluded.
GENERATED_AT_LOCAL = datetime(2026, 12, 4, 9, 30, 0)
WAGE_GENERATED_AT = datetime(2026, 12, 1, 9, 0, 0)
WAGE_PERIOD = (date(2026, 11, 1), date(2026, 11, 30))

# Synthetic unloading list (UNLOADING_PLAN_CN layout). It covers the pallet
# rules (single/mixed SKU destinations, couriers, private and commercial
# addresses, wooden crates, oversize), a zero-volume row (0.01 CBM rule and
# warning) and CJK plus long English destinations for font fallback on labels.
UNLOADING_ROWS: tuple[tuple[Any, ...], ...] = (
    ("WB-YYC4", "FBA-P001", "PO-P001", 10, 100, 3.41, "YYC4", "LTL", ""),
    ("WB-YYC6", "FBA-P002", "PO-P002", 10, 100, 1.70, "YYC6", "LTL", ""),
    ("WB-YEG2", "FBA-P003", "PO-P003", 10, 100, 13.236, "YEG2", "LTL", ""),
    ("WB-YVR2", "FBA-P004", "PO-P004", 10, 100, 4.39, "YVR2", "LTL", ""),
    ("WB-YEG1", "FBA-P005", "PO-P005", 10, 100, 3.40, "YEG1", "LTL", ""),
    ("WB-UPS-57", "", "", 57, 100, 5.40, "UPS", "快递派送", ""),
    ("ADDR-CARTON", "", "", 12, 100, 3.61, "Private Address", "LTL", "carton 纸箱"),
    ("ADDR-WOOD", "", "", 7, 100, 9.00, "Commercial Address", "LTL", "wooden crate 木箱"),
    ("OVERSIZE-TWO", "", "", 2, 100, 5.60, "Other Oversize", "LTL", ""),
    ("WB-CJK-1", "", "", 18, 90, 2.75, "卡尔加里东区仓库", "卡车派送", "中文目的仓"),
    ("WB-LONG-EN", "", "", 9, 60, 1.25, "Calgary Receiving Door A North Annex", "LTL", ""),
    ("WB-ZERO-VOL", "", "", 5, 20, 0, "YYC4", "LTL", "体积为 0"),
)


def main() -> None:
    parser = argparse.ArgumentParser()
    commands = parser.add_subparsers(dest="command", required=True)
    inputs = commands.add_parser("inputs")
    inputs.add_argument("--output", required=True, type=Path)
    generate = commands.add_parser("generate")
    generate.add_argument("--input", required=True, type=Path)
    generate.add_argument("--output", required=True, type=Path)
    generate.add_argument(
        "--tamper-qr-image",
        action="store_true",
        help="Negative self-test only: encode a different payload in the QR image.",
    )
    args = parser.parse_args()
    if args.command == "inputs":
        write_inputs(args.output)
    else:
        generate_artifacts(args.input, args.output, tamper_qr_image=args.tamper_qr_image)


def write_inputs(output_dir: Path) -> None:
    from openpyxl import Workbook

    output_dir.mkdir(parents=True, exist_ok=True)
    workbook = Workbook()
    fixed = datetime(2026, 12, 1, 0, 0, 0)
    workbook.properties.creator = "bestar-arm64-parity"
    workbook.properties.created = fixed
    workbook.properties.modified = fixed
    worksheet = workbook.active
    worksheet.title = "Plan"
    worksheet.append(["柜号", CONTAINER_NO])
    worksheet.append([])
    worksheet.append(
        ["运单号", "FBA NO.", "PO#", "箱数/件数", "重量", "体积", "派送目的地", "派送方式", "特殊指令/备注"]
    )
    for row in UNLOADING_ROWS:
        worksheet.append(list(row))
    target = output_dir / INPUT_WORKBOOK
    workbook.save(target)
    print(json.dumps({"input": target.name, "sha256": _sha256(target)}))


def generate_artifacts(input_dir: Path, output_dir: Path, *, tamper_qr_image: bool) -> None:
    from worker_python.batch import run_batch
    from worker_python.labels import pdf_label_generator
    from worker_python.labels.pdf_label_generator import generate_print_calibration_pdf
    from worker_python.time_utils import operational_timezone
    from worker_python.wage import generate_wage_record

    sys.path.insert(0, str(WAGE_FIXTURE_DIR))
    from generate_wage_hours_08_visual_workbooks import attendance_result

    if _sha256(REPORT_TEMPLATE) != REPORT_TEMPLATE_SHA256:
        raise SystemExit("PARITY_REPORT_TEMPLATE_SHA_MISMATCH")
    if tamper_qr_image:
        original = pdf_label_generator._qr_data_uri
        pdf_label_generator._qr_data_uri = lambda payload: original(payload + "|TAMPERED")

    # The output directory is usually a bind mount: empty it, never remove it.
    output_dir.mkdir(parents=True, exist_ok=True)
    for child in output_dir.iterdir():
        shutil.rmtree(child) if child.is_dir() else child.unlink()
    started = time.monotonic()

    generated_at = GENERATED_AT_LOCAL.replace(tzinfo=operational_timezone())
    batch = run_batch(
        input_dir=input_dir,
        template_path=REPORT_TEMPLATE,
        output_dir=output_dir / "batch",
        generated_at=generated_at,
    )
    if batch.failedCount or batch.processedCount != 1:
        raise SystemExit("PARITY_BATCH_FAILED")
    batch_file = batch.files[0]
    if batch_file.reportPath is None or batch_file.labelPath is None:
        raise SystemExit("PARITY_BATCH_ARTIFACT_MISSING")

    wage = generate_wage_record(
        attendance_result=attendance_result(*WAGE_PERIOD),
        template_path=WORKER_ROOT / "templates" / "wage" / "bestar-wage-template-v1.xls",
        output_dir=output_dir / "wage",
        generated_at=WAGE_GENERATED_AT,
    )
    if wage.errors or not wage.validated:
        raise SystemExit("PARITY_WAGE_FAILED")

    calibration = generate_print_calibration_pdf(output_dir=output_dir / "calibration")
    elapsed = time.monotonic() - started

    parsed_payload = json.loads(Path(batch_file.parsedJsonPath).read_text(encoding="utf-8"))
    expected_payloads = list(parsed_payload["label_result"]["qrPayloads"])
    artifacts = {
        "parsedJson": _relative(batch_file.parsedJsonPath, output_dir),
        "reportXlsx": _relative(batch_file.reportPath, output_dir),
        "labelPdf": _relative(batch_file.labelPath, output_dir),
        "labelManifest": _relative(batch_file.labelPath.parent / "label_manifest.json", output_dir),
        "taskReportHtml": _relative(batch.taskReport.htmlPath, output_dir),
        "wageXls": _relative(wage.outputPath, output_dir),
        "calibrationPdf": _relative(calibration.outputPath, output_dir),
    }
    manifest = {
        "schemaVersion": 1,
        "inputs": {path.name: _sha256(path) for path in sorted(input_dir.glob("*.xlsx"))},
        "reportTemplateSha256": REPORT_TEMPLATE_SHA256,
        "generatedAt": generated_at.isoformat(),
        "artifacts": artifacts,
        "artifactSha256": {key: _sha256(output_dir / value) for key, value in artifacts.items()},
        "expectedQrPayloads": expected_payloads,
        "tamperedQrImage": tamper_qr_image,
    }
    (output_dir / "manifest.json").write_text(_json(manifest), encoding="utf-8")
    (output_dir / "environment.json").write_text(_json(_environment()), encoding="utf-8")
    usage_self = resource.getrusage(resource.RUSAGE_SELF)
    usage_children = resource.getrusage(resource.RUSAGE_CHILDREN)
    metrics = {
        "generationSeconds": round(elapsed, 3),
        "peakRssKiB": max(usage_self.ru_maxrss, usage_children.ru_maxrss),
    }
    (output_dir / "metrics.json").write_text(_json(metrics), encoding="utf-8")
    print(_json({"machine": platform.machine(), **metrics}), end="")


def _environment() -> dict[str, Any]:
    from importlib import metadata

    packages = {}
    for name in ("openpyxl", "pandas", "numpy", "weasyprint", "pydyf", "qrcode", "pillow",
                 "xlrd", "xlwt", "xlutils", "fonttools", "cffi", "tinycss2", "jinja2"):
        try:
            packages[name] = metadata.version(name)
        except metadata.PackageNotFoundError:
            packages[name] = None
    # Debian package versions of the native text stack WeasyPrint loads.
    pango_version = subprocess.run(
        ["dpkg-query", "-W", "-f", "${Package}=${Version}\\n",
         "libpango-1.0-0", "libharfbuzz0b", "libfontconfig1", "libfreetype6",
         "fonts-noto-cjk", "fonts-dejavu-core", "libcairo2"],
        capture_output=True, text=True, check=True,
    ).stdout.split()
    fonts = {}
    for pattern in ("Noto Sans CJK SC", "sans-serif", "DejaVu Sans", "serif"):
        path = subprocess.run(
            ["fc-match", "-f", "%{file}", pattern], capture_output=True, text=True, check=True
        ).stdout.strip()
        fonts[pattern] = {"file": path, "sha256": _sha256(Path(path))}
    return {
        "machine": platform.machine(),
        "unameMachine": os.uname().machine,
        "python": platform.python_version(),
        "packages": packages,
        "pango": pango_version,
        "fonts": fonts,
        "operationalTimeZone": os.environ.get("OPERATIONAL_TIME_ZONE", "America/Edmonton"),
    }


def _relative(path: Path | None, root: Path) -> str:
    if path is None:
        raise SystemExit("PARITY_BATCH_ARTIFACT_MISSING")
    return str(Path(path).resolve().relative_to(root.resolve()))


def _sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def _json(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, indent=2, sort_keys=True, default=str) + "\n"


if __name__ == "__main__":
    main()

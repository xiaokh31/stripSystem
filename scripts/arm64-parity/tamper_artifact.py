"""Negative self-test helper for verify-arm64-artifact-parity.sh.

Runs in the parity inspector and corrupts one artifact of a copied output
directory in place, so the comparison must fail with a specific code:

    cell       -> PARITY_REPORT_XLSX_MISMATCH  (one report cell value changed)
    page-size  -> PARITY_LABEL_PAGE_SIZE_INVALID (label MediaBox no longer 150 x 100 mm)

The QR payload case is produced by the generator itself
(generate_artifacts.py --tamper-qr-image), because the payload lives inside the
rendered PNG.
"""

from __future__ import annotations

import json
import sys
import zipfile
from pathlib import Path

MEDIA_BOX = b"/MediaBox [0 0 425.19685 283.464567]"
# Same byte length, so the PDF cross-reference offsets stay valid.
TAMPERED_MEDIA_BOX = b"/MediaBox [0 0 436.19685 283.464567]"


def main() -> None:
    mode, root = sys.argv[1], Path(sys.argv[2])
    artifacts = json.loads((root / "manifest.json").read_text(encoding="utf-8"))["artifacts"]
    if mode == "cell":
        _tamper_cell(root / artifacts["reportXlsx"])
    elif mode == "page-size":
        _tamper_page_size(root / artifacts["labelPdf"])
    else:
        raise SystemExit(f"unknown tamper mode: {mode}")


def _tamper_cell(path: Path) -> None:
    # Edit the sheet XML directly so nothing but one cell value changes.
    with zipfile.ZipFile(path) as source:
        entries = [(info, source.read(info.filename)) for info in source.infolist()]
    replaced = False
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as target:
        for info, data in entries:
            # The writer stores the container number as an inline string (K1).
            if info.filename == "xl/worksheets/sheet1.xml" and b"<t>PRTY1234560</t>" in data:
                data = data.replace(b"<t>PRTY1234560</t>", b"<t>PRTY9999999</t>", 1)
                replaced = True
            target.writestr(info, data)
    if not replaced:
        raise SystemExit("PARITY_SELF_TEST_SETUP_FAILED: container number cell not found")


def _tamper_page_size(path: Path) -> None:
    data = path.read_bytes()
    if MEDIA_BOX not in data:
        raise SystemExit("PARITY_SELF_TEST_SETUP_FAILED: MediaBox not found")
    path.write_bytes(data.replace(MEDIA_BOX, TAMPERED_MEDIA_BOX, 1))


if __name__ == "__main__":
    main()

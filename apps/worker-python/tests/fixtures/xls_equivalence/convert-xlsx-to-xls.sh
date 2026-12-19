#!/usr/bin/env bash
# Regenerate the FILE-UPLOAD-02 ".xls equivalence" fixtures.
#
# Each fixture is a LibreOffice "MS Excel 97" (BIFF8) conversion of one real
# customer .xlsx sample. They prove that the same content in two file formats
# parses to the same JSON. They are NOT customer-supplied .xls files and must
# never be presented as such.
#
# Customer data stays git-ignored: input and output both live under samples/.
# LibreOffice is used only here, never at runtime.
#
# Run from the repository root (Docker only):
#   docker compose -f infra/docker/compose.local.yml --profile report-visual run --rm -T \
#     -v "$PWD/samples:/workspace/samples" -v "$PWD/apps/worker-python/tests/fixtures:/workspace/fixtures:ro" \
#     --entrypoint bash report-visual-test /workspace/fixtures/xls_equivalence/convert-xlsx-to-xls.sh
set -euo pipefail

SOURCE_DIR="${SOURCE_DIR:-/workspace/samples/unloading-plans}"
OUTPUT_DIR="${OUTPUT_DIR:-/workspace/samples/xls-equivalence}"

# Keep this list in sync with XLS_EQUIVALENCE_FIXTURES in
# apps/worker-python/tests/unit/test_xls_source.py.
SOURCES=(
  "CAAU8011090 UNLOADING PLAN.xlsx"
  "Unloading Plan SMCU1012780.xlsx"
  "137675 JXJU3246131  PO#3404  BESTAR.xlsx"
  "EGSU1196743-收货派送计划.xlsx"
  "DRYU9800413 - Unloading Plan.xlsx"
  # FILE-UPLOAD-04: vertically merged destination / waybill / weight / volume cells.
  "UETU7421343 UNLOADING PLAN.xlsx"
)

mkdir -p "$OUTPUT_DIR"
profile_dir="$(mktemp -d)"
trap 'rm -rf "$profile_dir"' EXIT

for name in "${SOURCES[@]}"; do
  source_path="$SOURCE_DIR/$name"
  if [[ ! -f "$source_path" ]]; then
    echo "XLS_EQUIVALENCE_SOURCE_MISSING: $name" >&2
    exit 2
  fi
  soffice --headless --norestore "-env:UserInstallation=file://$profile_dir" \
    --convert-to 'xls:MS Excel 97' --outdir "$OUTPUT_DIR" "$source_path" >/dev/null
  target="$OUTPUT_DIR/${name%.xlsx}.xls"
  if [[ ! -s "$target" ]]; then
    echo "XLS_EQUIVALENCE_CONVERSION_FAILED: $name" >&2
    exit 3
  fi
  sha256sum "$target" | sed "s#$OUTPUT_DIR/##"
done

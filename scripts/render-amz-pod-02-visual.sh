#!/bin/sh
# AMZ-POD-02 Delivery Order visual evidence (Docker only).
#
# 1. worker-python: render synthetic golden cases to PDF + Excel, rasterize.
# 2. report-visual-test: LibreOffice headless converts each workbook to PDF
#    (Excel -> PDF) and the edited workbook to CSV (recalculated Total);
#    poppler rasterizes the Excel PDFs.
# 3. worker-python: compare pages, text, barcodes, column borders and the
#    recalculated Total; write test-results/amz-pod-02/visual-summary.json.
#
# Output stays in the git-ignored test-results/amz-pod-02 directory.
set -eu

repo_root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
cd "$repo_root"
compose="docker compose -f infra/docker/compose.local.yml"
artifact=/workspace/test-results/amz-pod-02
mkdir -p test-results/amz-pod-02

$compose run --rm -T -v "$repo_root/test-results:/workspace/test-results" worker-python \
  python scripts/amz_pod_02_visual.py prepare "$artifact"

$compose --profile report-visual run --rm -T --entrypoint sh report-visual-test -c "
  set -eu
  cd $artifact
  rm -rf lo && mkdir -p lo
  profile=/tmp/libreoffice-amz-pod-02
  for workbook in *.xlsx; do
    libreoffice -env:UserInstallation=file://\$profile --headless --convert-to pdf --outdir lo \"\$workbook\" > /dev/null 2>&1
  done
  libreoffice -env:UserInstallation=file://\$profile --headless --convert-to csv --outdir lo edited.xlsx > /dev/null 2>&1
  for pdf in lo/*.pdf; do
    pdftoppm -r 100 -png \"\$pdf\" \"\${pdf%.pdf}\"
  done
  ls lo
"

$compose run --rm -T -v "$repo_root/test-results:/workspace/test-results" worker-python \
  python scripts/amz_pod_02_visual.py verify "$artifact"

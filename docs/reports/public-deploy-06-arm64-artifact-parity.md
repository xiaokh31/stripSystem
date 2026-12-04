# PUBLIC-DEPLOY-06 ARM64 Image and Document Artifact Parity — Verification

- Task: `prompts/tasks/PUBLIC-DEPLOY-06ARM64 Image and Document Artifact Parity.md`
- Date: 2026-12-04 (America/Edmonton)
- Host: Intel Mac (`x86_64`), Docker Desktop 29.10.1, buildx `desktop-linux` builder, BuildKit v0.35.1,
  QEMU user-mode emulation for `linux/arm64`.
- Scope: repository images and synthetic, Git-tracked inputs only. No cloud resource, real business file,
  employee data, token, domain or IP was used. Native A1 execution belongs to `PUBLIC-DEPLOY-10`.
- Result: `ARM64_PARITY_GATE=PASS` (`scripts/verify-arm64-artifact-parity.sh`, full run, 941 s).

## 1. What was delivered

| File | Purpose |
| --- | --- |
| `scripts/verify-arm64-artifact-parity.sh` | The gate. The same script runs on the Mac (arm64 through QEMU) and on the VM (arm64 native, amd64 through binfmt). |
| `scripts/arm64-parity/generate_artifacts.py` | Runs inside an application image with its own worker venv: writes the synthetic input once, then generates the parsed JSON, pallet plan, report, labels, HTML task report, wage workbook and print calibration PDF. |
| `scripts/arm64-parity/compare_artifacts.py` | Machine-readable comparison with stable codes, explicit exclusions and thresholds. |
| `scripts/arm64-parity/elf_arch_scan.py` | Reads `docker export` of an image and fails on any ELF file of another architecture. |
| `scripts/arm64-parity/tamper_artifact.py` | Negative self-tests (report cell, label page size). |
| `infra/docker/artifact-parity-inspector.Dockerfile` | Test-only inspector (`debian:bookworm-slim` + poppler-utils, zbar-tools, python3-openpyxl/xlrd/PIL). Never part of the app stack. |
| `infra/docker/compose.arm64-smoke.yml` | Test-only overlay: the whole local stack from `linux/arm64` images, no host ports, tmpfs data, own project `bestar-arm64-smoke`. |
| `apps/worker-python/templates/report/unloading-report-en-v1.xlsx` | Git-tracked unloading report template (see §2). |
| `apps/worker-python/tests/unit/test_tracked_report_template.py` | Pins the tracked template's SHA-256, proves the author metadata is blank, that it equals the business template except `docProps/core.xml`, and that it generates a report. |

No Dockerfile was changed: `api.Dockerfile`, `web.Dockerfile` and `worker-python.Dockerfile` build both platforms
unchanged with `docker buildx build --platform linux/<arch>`. The frozen pnpm/uv lockfiles and the DOCKER-CACHE-01
layer order are untouched (`scripts/verify-docker-cache-contract.sh` PASS). No business dependency was upgraded.

## 2. Product decision: tracked report template

`samples/templates/卸柜报告-En.xlsx` is not tracked (`samples/*` is ignored), so a clean checkout has no report
template. The project owner decided (2026-12-04) to track a de-identified copy:

- `apps/worker-python/templates/report/unloading-report-en-v1.xlsx`, SHA-256
  `aefa330989799480dc568145344b010b3bd5e1e4960c1f4f9456890982101643`.
- Identical zip entries; only `docProps/core.xml` differs (`dc:creator` and `cp:lastModifiedBy` blanked).
  Cells, styles, merges, print setup and the template's own timestamps are unchanged.
- The production `REPORT_TEMPLATE_PATH` (`/workspace/samples/templates/卸柜报告-En.xlsx`) is **not** changed by
  this Task. How the cloud host obtains the template is an open item for `PUBLIC-DEPLOY-07`/`10`: a clean VM
  checkout has no `samples/templates/`, so report generation there fails with `MISSING_TEMPLATE` until either the
  template is copied to the host or `REPORT_TEMPLATE_PATH` points to the tracked copy.

## 3. Multi-platform images and architecture evidence

### Third-party and base images (all provide `linux/amd64` and `linux/arm64`)

| Image | Index digest |
| --- | --- |
| `node:22.23.5-bookworm-slim` | `sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb` |
| `ghcr.io/astral-sh/uv:python3.12-bookworm-slim` | `sha256:e5b65587bce7de595f299855d7385fe7fca39b8a74baa261ba1b7147afa78e58` |
| `postgres:17-alpine` | `sha256:742f40ea20b9ff2ff31db5458d127452988a2164df9e17441e191f3b72252193` |
| `redis:7-alpine` | `sha256:6ab0b6e7381779332f97b8ca76193e45b0756f38d4c0dcda72dbb3c32061ab99` |
| `nginx:1.27-alpine` | `sha256:65645c7bb6a0661892a8b03b89d0743208a18dd2f3f17a54ef4b76fb8e2f2a10` |
| `debian:bookworm-slim` (inspector only) | `sha256:e67eeead736ff7bbe258ef088bff683635c561b1fcfefad0806c1df4ab49ce0e` |
| `cloudflare/cloudflared:2026.7.2` (already pinned) | `sha256:4f6655284ab3d252b7f28fedb19fe6c8fc82ee5b1295c20ac74d475e5398a52d` (multi-platform index) |

The gate verifies each with `docker image inspect --platform <p>`; the digests are index digests, so the existing
cloudflared pin is already a multi-platform pin. Dockerfiles pin the Node tag, not a digest (unchanged).

Docker Hub was unreachable from this Mac (TLS interception on `auth.docker.io`). The arm64 content was pulled
**by the same index digest** from `mirror.gcr.io` (`PARITY_REGISTRY_MIRROR=mirror.gcr.io`); the digests above
match the Docker Hub tags already present locally, so the content is identical. On the VM the variable is not needed.

`api.Dockerfile` copies Python from the uv image with `COPY --from=`; under buildx this resolves the target platform,
proven by `/usr/local/bin/python3.12` reporting `aarch64` and by the ELF scan below.

### Application images

| Service | Platform | Image ID | `uname -m` | ELF scan |
| --- | --- | --- | --- | --- |
| api | linux/amd64 | `sha256:bbe72e9df260…` | x86_64 | 1276 × x86_64, 0 foreign |
| worker-python | linux/amd64 | `sha256:1eca12595099…` | x86_64 | 1214 × x86_64, 0 foreign |
| web | linux/amd64 | `sha256:24ce922bb86b…` | x86_64 | 700 × x86_64, 0 foreign |
| api | linux/arm64 | `sha256:476d85b6ea0a…` | aarch64 | 1272 × aarch64, 0 foreign |
| worker-python | linux/arm64 | `sha256:4a2a7d1115be…` | aarch64 | 1212 × aarch64, 0 foreign |
| web | linux/arm64 | `sha256:bb72a3795cd6…` | aarch64 | 699 × aarch64, 0 foreign |

Image IDs are local build results (the source tree is uncommitted), recorded to tie this evidence to one build.
The arm64 api image runs Node tz data `2026e`, matching the permanent-MDT rule.

### arm64 start and health (`compose.arm64-smoke.yml`)

All six services (`postgres`, `redis`, `api`, `web`, `worker-python`, `nginx`) started from arm64 images, reported
`healthy` and `uname -m=aarch64`. `nginx → /api/health` returned `database: up`, `queue: up`; `nginx → /` returned 200.

Platform finding: Redis 7 runs a kernel probe for the arm64 copy-on-write bug and exits
(`Redis will now exit to prevent data corruption ... ignore-warnings ARM64-COW-BUG`). Under QEMU user-mode this
probe is a false positive. The gate therefore adds `--ignore-warnings ARM64-COW-BUG` **only** when the Docker host
is not native arm64. On the OCI VM nothing is added and the real kernel is checked by `PUBLIC-DEPLOY-10`.
The flag is not, and must not be, in `compose.cloud.yml`.

## 4. Artifact parity

Inputs (Git-tracked code only, so the VM clean checkout runs the same thing):

- `PRTY1234560 parity unloading list.xlsx`, written once by `generate_artifacts.py inputs` and handed to every
  architecture (its SHA-256 seeds the pallet IDs). It covers single/mixed SKU destinations, a courier, private and
  commercial addresses, wooden crates, oversize, a zero-volume row (0.01 CBM rule + `ZERO_VOLUME_WITH_CARTONS`),
  a CJK destination `卡尔加里东区仓库` and a long English destination. 12 rows → 11 destinations → 35 pallet labels.
- Tracked report template (§2) and the tracked, de-identified wage template
  `bestar-wage-template-v1.xls` with the synthetic attendance generator
  `tests/fixtures/generate_wage_hours_08_visual_workbooks.py` (16 synthetic employees, November 2026).
- Fixed business instants: `generated_at` 2026-12-04 09:30 America/Edmonton; wage `generated_at` 2026-12-01 09:00.
  `TZ` and `OPERATIONAL_TIME_ZONE` are `America/Edmonton`. `SOURCE_DATE_EPOCH=1796342400` makes WeasyPrint/fontTools
  PDF output byte-reproducible (without it, embedded font subsets carry the wall-clock time in their `head` table).

Generation runs in the **api image** (production: the API invokes `unloading-worker` there) and in the worker image.
Both comparisons pass with zero differences:

| Check (stable failure code) | api amd64↔arm64 | worker amd64↔arm64 |
| --- | --- | --- |
| Generator architecture (`PARITY_ARCH_MISMATCH`) | PASS | PASS |
| Identical inputs (`PARITY_INPUT_MISMATCH`) | PASS | PASS |
| Fonts (`fc-match` file SHA-256), Python packages, native text-stack packages (`PARITY_RUNTIME_MISMATCH`) | PASS | PASS |
| Parsed JSON (`PARITY_PARSED_JSON_MISMATCH`) | PASS | PASS |
| Pallet calculation: plans, counts, destination allocation (`PARITY_PALLET_RESULT_MISMATCH`) | PASS | PASS |
| HTML task report (`PARITY_TASK_REPORT_MISMATCH`) | PASS | PASS |
| Label manifest / original-file registry | PASS | PASS |
| Report XLSX: every zip part by content + model of cell values, styles, merges, row heights, column widths, print area/titles, page setup, margins, breaks (`PARITY_REPORT_XLSX_MISMATCH`) | PASS | PASS |
| Label + calibration PDF page size exactly 150 × 100 mm, page count (`PARITY_LABEL_PAGE_SIZE_INVALID`) | PASS | PASS |
| PDF text (`PARITY_LABEL_TEXT_MISMATCH`), embedded fonts (`PARITY_LABEL_FONT_MISMATCH`) | PASS | PASS |
| Raster at 150 dpi, changed-pixel ratio (`PARITY_LABEL_PIXEL_DIFF_EXCEEDED`) | 0.0 | 0.0 |
| PDF bytes (`PARITY_PDF_BYTES_MISMATCH`) | identical | identical |
| QR image 25 × 25 mm, one per page (`PARITY_LABEL_QR_SIZE_INVALID`) | PASS (35/35) | PASS (35/35) |
| QR decoded payload = expected payload, incl. CJK (`PARITY_LABEL_QR_PAYLOAD_MISMATCH`) | PASS (35/35) | PASS (35/35) |
| CJK glyphs: Noto Sans CJK embedded and CJK destination in rendered text (`PARITY_LABEL_CJK_MISSING`) | PASS | PASS |
| Wage workbook BIFF: `audit-wage-workbooks.py` structure/value/style/print-record audit + bytes (`PARITY_WAGE_WORKBOOK_MISMATCH`) | PASS, bytes identical | PASS, bytes identical |

Runtime recorded identically on both architectures (Debian bookworm packages): `libpango-1.0-0=1.50.12+ds-1`,
`libharfbuzz0b=6.0.0+dfsg-3`, `libfontconfig1=2.14.1-4`, `libfreetype6=2.12.1+dfsg-5+deb12u4`, `libcairo2=1.16.0-7`,
`fonts-noto-cjk=1:20220127+repack1-1`, `fonts-dejavu-core=2.37-6`; Python packages weasyprint 69.0, pydyf 0.12.1,
fonttools 4.63.0, openpyxl 3.1.5, pandas 3.0.3, numpy 2.5.0, qrcode 8.2, pillow 12.2.0, xlrd 2.0.2, xlwt 1.3.0.
These were captured by a second `--skip-build --skip-smoke` run (763 s, PASS) after the generator switched to
`dpkg-query`; the first full run had recorded the Pango version as unavailable.

Explicit exclusions (constants in `compare_artifacts.py`; nothing else may differ):

- `batch/original_files/import_manifest.json`: `attempts[].attempted_at`, `records[].first_imported_at` (copy time).
- `label_manifest.json`: `records[].generated_at` (wall-clock write time).
- Report XLSX: `docProps/core.xml` `dcterms:created` / `dcterms:modified` (openpyxl save time) and zip entry
  timestamps (parts are compared by content).
- Run bookkeeping: `metrics.json`.

Thresholds: page size ±0.05 pt; QR 25 ± 0.1 mm (pdfimages rounds ppi); raster: ≤ 0.1 % of a page may change by
≥ 48 grey levels. Both sides are rasterised by the same inspector, so only PDF drawing instructions can move pixels;
0.1 % is far below one changed 50 pt destination glyph (≈ 1.4 % of a page). Measured: 0.0, and the PDF bytes match.

### Negative self-tests (all fail as required)

| Tamper | Expected code | Codes produced |
| --- | --- | --- |
| Report cell K1 container number changed | `PARITY_REPORT_XLSX_MISMATCH` | `PARITY_REPORT_XLSX_MISMATCH` |
| Label MediaBox width changed (no longer 150 mm) | `PARITY_LABEL_PAGE_SIZE_INVALID` | + `PARITY_LABEL_PIXEL_DIFF_EXCEEDED`, `PARITY_PDF_BYTES_MISMATCH` |
| QR image encodes a different payload | `PARITY_LABEL_QR_PAYLOAD_MISMATCH` | + `PARITY_LABEL_PIXEL_DIFF_EXCEEDED`, `PARITY_PDF_BYTES_MISMATCH` |
| amd64 output presented as arm64 | `PARITY_ARCH_MISMATCH` | `PARITY_ARCH_MISMATCH` |

## 5. QEMU timings and memory (anomaly detection only; real A1 numbers come from PUBLIC-DEPLOY-10)

| Measurement | amd64 (native) | arm64 (QEMU) |
| --- | --- | --- |
| Cold build api / worker-python / web (s) | 329 / 70 / 262 | 1006 / 691 / 1176 |
| Rebuild after a source-only change, api / worker / web (s) | — | 637 / 132 / 182 |
| Full arm64 stack start to all healthy (s) | — | 105–116 |
| One full generation in api image: wall / generation (s) | 9 / 6.2 | 99 / 82.4 |
| One full generation in worker image: wall / generation (s) | 9 / 5.9 | 92 / 76.8 |
| Peak RSS of one generation (MiB, `ru_maxrss`) | 222–230 | 314–318 (includes QEMU overhead) |
| Idle memory after start, arm64 stack (MiB) | — | api 544, web 253, postgres 157, redis 61, nginx 24, worker 9 |

No anomaly: QEMU is ~10–15× slower than native, as expected, and memory stays far below the 05 cloud limits.

## 6. amd64 regression (Docker-only)

`docker compose -f infra/docker/compose.local.yml up -d --build --wait api web worker-python`, then in containers:
worker `uv run pytest` 254 passed (250 + 4 new); api `test --runInBand` 52 suites / 441 tests passed;
web `test` 290 passed; `scripts/verify-docker-cache-contract.sh` PASS; `scripts/healthcheck.sh` PASS;
`ruff check` clean for the new Python files.

## 7. How to run

```bash
# Mac (Docker Hub blocked): add PARITY_REGISTRY_MIRROR=mirror.gcr.io
scripts/verify-arm64-artifact-parity.sh            # full gate, evidence in test-results/public-deploy-06/
scripts/verify-arm64-artifact-parity.sh --skip-build --skip-smoke   # parity + self-tests on existing images
```

On the OCI VM (PUBLIC-DEPLOY-10): install binfmt for amd64 once (the gate fails with
`PARITY_PLATFORM_UNAVAILABLE` otherwise), then run the same command from a clean checkout. Evidence stays in the
gitignored `test-results/public-deploy-06/`.

## 8. Open items handed on

- `PUBLIC-DEPLOY-07`/`10`: supply the report template on the cloud host (§2).
- `PUBLIC-DEPLOY-10`: run this gate natively on A1, confirm Redis starts without `ARM64-COW-BUG` override, and
  measure real build/start/generation times and memory.

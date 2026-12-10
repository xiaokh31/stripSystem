# Bestar Agent Handoff

> 新会话必须先读 `AGENTS.md` 和本文件，再核对当前 Task、任务索引、完成度报告与 `git status`。本文件用于交接，不替代验收证据。

## 交接元数据

- Generated at: `2026-12-10T19:44:28Z`
- Source: `claude-code /bestar-task AMZ-POD-02`
- Active route: **Route A** (new Windows production host, unchanged). Operators are still following
  `docs/runbooks/fresh-windows-production-host.md`; after that come the `PUBLIC-DEPLOY-04` and `PUBLIC-DEPLOY-02` field gates.
- **Task `AMZ-POD-02`: `DONE`.** **Next development Task: `AMZ-POD-03`** (fresh session, `/bestar-task AMZ-POD-03`).
  `AMZ-POD-01` DONE (the owner committed it in `96739a7`). `POD-00`…`05` are ARCHIVED. OCI line unchanged
  (`PUBLIC-DEPLOY-10` `ON_HOLD`).
- Session: `not supervised`.
- Git HEAD: `96739a7`. This session's changes are **uncommitted**.

## 现在在做什么

`AMZ-POD-02` Delivery Order layout contract and PDF + Excel renderer are done. There is a completion record at the
end of the Task file.

- Contract: `apps/worker-python/src/worker_python/pod/layout_contract.md`.
- Evidence: `docs/reports/amz-pod-02-renderer-verification.md`.

### Contract decisions frozen from the template and sample (flag them in AMZ-POD-07 acceptance)

1. Every page is one 44-row block: header rows 1–3, **35 detail rows**, a `Total` row and a footer. All of them
   repeat on every page.
2. `Total` is the **per-page** total. This follows the template's per-block `SUM`.
3. When a container spans two pages, the next page repeats the container number and its pallet cell shows
   `(cont.)`. Pallets are counted only on the container's first fragment.
4. The ISA barcode is **Code 128**. The sample's barcode-font glyphs are Code 39 without start/stop characters and
   cannot be decoded. Both the PDF and the Excel barcode are decode-verified against the ISA.

### What was implemented

The new package `apps/worker-python/src/worker_python/pod/` contains:

- `payload`: strict schemaVersion 1. The limits are Shipment ID and Ref# ≤ 30, weight ≤ 12, address ≤ 160 and
  date text ≤ 40.
- `layout`: pagination, fragments, totals, and text shrink/wrap measured with Liberation Sans.
- `barcode`, `pdf` (WeasyPrint) and `xlsx`.
- `layout_workbook`: the one-time derivation and the SHA preflight.
- `render`: atomically writes both files.

CLI:

- `unloading-worker pod-render --input --pdf --xlsx`: on failure it exits 65 with a stable `POD_RENDER_*` code.
- `pod-layout-derive`: the one-time derivation, run by a human.

Sanitized layout workbook: `apps/worker-python/templates/pod/amazon-delivery-order-layout-v1.xlsx`, with its
manifest `.json`. Re-deriving produces the same bytes.

Both outputs are byte-deterministic. The PDF pins `SOURCE_DATE_EPOCH` while fontTools subsets the fonts; the xlsx
is re-zipped with fixed timestamps.

### Changed files (uncommitted)

- Worker:
  - `apps/worker-python/src/worker_python/pod/*` (new)
  - `apps/worker-python/src/worker_python/cli.py`
  - `apps/worker-python/pyproject.toml` and `uv.lock`: added `python-barcode`; dev group added `pymupdf<2` and
    `zxing-cpp`
  - `apps/worker-python/templates/pod/*` (new)
  - `apps/worker-python/tests/unit/test_pod_delivery_order_renderer.py` (new)
  - `apps/worker-python/scripts/amz_pod_02_visual.py` (new)
- Infra and scripts:
  - `infra/docker/worker-python.Dockerfile`: added `fonts-liberation`
  - `scripts/render-amz-pod-02-visual.sh` (new)
- Docs, Task, index and report:
  - `docs/reports/amz-pod-02-renderer-verification.md` (new, whitelisted in `.gitignore`)
  - `prompts/tasks/AMZ-POD-02…` (DONE)
  - `prompts/tasks/OPEN-FUNCTIONS-20260707Task Index.md`
  - `docs/reports/project-completion-status.html`
- `HANDOFF.md`

### Tests actually run (Docker)

- Red state: the new test module failed at collection because `worker_python.pod` did not exist yet.
- Worker:
  - `uv run pytest tests/unit/test_pod_delivery_order_renderer.py` → 48 passed.
  - `uv run pytest` → 379 passed.
  - `ruff check` on the changed and new Python files → clean.
  - `mypy --ignore-missing-imports src/worker_python/pod` → clean.
- `scripts/render-amz-pod-02-visual.sh` → PASS. It uses LibreOffice in `report-visual-test` for Excel→PDF and the
  recalculated `Total` (127), plus barcodes, column lines and page and row counts across 7 synthetic cases.
- The side-by-side PNGs in `test-results/amz-pod-02/png/` were reviewed by eye.
- API and Web: not run. No API or Web code changed.
- `git diff --check` was clean.

## 卡在哪里

- Remaining implementation: `AMZ-POD-03`…`07` (all `OPEN`, in order).
- External verification for this line, closed in `AMZ-POD-07`:
  1. Microsoft Excel open, edit and print (no repair or link prompt).
  2. Real US Letter printing.
  3. Scanning the Code 128 ISA with a dock or Amazon scanner.
  4. The office accepting per-page totals.
- External, in order (operators, new Windows host):
  1. Follow `fresh-windows-production-host.md`.
  2. Close the `PUBLIC-DEPLOY-04` field gates.
  3. Close the `PUBLIC-DEPLOY-02` field gates.
- Blockers: none.

## 下一步

- Development: run `/bestar-task AMZ-POD-03` in a fresh session (shipment-field persistence, migration and backfill).
  - Prerequisite: the worker image is rebuilt with this diff. The owner may commit first.
- Deferred (owner, 2026-12-10): AI-assisted parsing, after the AMZ-POD line is done.
  - Build a provider-agnostic interface with an on/off switch that defaults to off.
  - It must follow ADR 0004: the AI only proposes a parser-profile draft, and a human approves it.

## 不要再踩的坑

- After changing `worker_python/pod/layout_workbook.py`, re-run `pod-layout-derive` (in Docker, with
  `templates/pod` bind-mounted) and rebuild the worker. Otherwise the manifest SHA check fails with
  `POD_RENDER_LAYOUT_INVALID`. Never hand-edit the layout xlsx.
- Do not upgrade `pymupdf` to 2.x. It pulls in onnxruntime and other heavy dependencies.
- WeasyPrint `td` must keep its small base `font-size`. Otherwise the default 12pt strut makes rows taller than the
  contract.
- `AMZ-POD-05` must validate inputs with the same limits as `pod/payload.py`. It must also send `totals` equal to the
  sums, or rendering fails.
- `AMZ-POD-05`: `客户单号` is not an FBA source, and FC matching must handle the `CA-YYC4` prefix (see AMZ-POD-01).
- Never commit `samples/pods/*` or the template, or copy real FBA, Ref#, ISA or container numbers into tracked files.
  Rendered images of the real sample stay in the git-ignored `test-results/amz-pod-02/`.
- POD pallet override must never change `ContainerDestination.finalPallets`, inventory or pallet status.
- On the production host, the first `up` must include `--env-file .env` (otherwise `P1000`). Never `down -v`.
  Do not "fix" UTC-6 back to MST.

## 新会话启动清单

1. Read `AGENTS.md` and `.codex/skills/bestar-handoff/SKILL.md` (Claude Code: `/bestar-start`).
2. Check `git status`. Preserve the uncommitted AMZ-POD-02 changes unless the owner has committed them.
3. For development, start `AMZ-POD-03`. For operations, ask how far the operator got in the new-host runbook.

## 权威参考

- `docs/product/08-amazon-pod-delivery-order.md`, `prompts/tasks/AMZ-POD-0*.md`
- `apps/worker-python/src/worker_python/pod/layout_contract.md`, `docs/reports/amz-pod-02-renderer-verification.md`
- `docs/architecture/11-parsed-line-shipment-fields.md`
- `prompts/tasks/OPEN-FUNCTIONS-20260707Task Index.md`, `docs/reports/project-completion-status.html`
- `docs/runbooks/fresh-windows-production-host.md`, `docs/runbooks/production-startup-troubleshooting.md`

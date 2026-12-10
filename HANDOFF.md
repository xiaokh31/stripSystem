# Bestar Agent Handoff

> 新会话必须先读 `AGENTS.md` 和本文件，再核对当前 Task、任务索引、完成度报告与 `git status`。本文件用于交接，不替代验收证据。

## 交接元数据

- Generated at: `2026-12-10T21:30:00Z`
- Source: `claude-code /bestar-task AMZ-POD-01`
- Active route: **Route A** (new Windows production host, unchanged). Operators are still following
  `docs/runbooks/fresh-windows-production-host.md`; after that come the `PUBLIC-DEPLOY-04` and `PUBLIC-DEPLOY-02` field gates.
- **Task `AMZ-POD-01`: `DONE`.** **Next development Task: `AMZ-POD-02`** (fresh session, `/bestar-task AMZ-POD-02`).
  `POD-00`…`05` are ARCHIVED. OCI line unchanged (`PUBLIC-DEPLOY-10` `ON_HOLD`).
- Session: `not supervised`.
- Git HEAD: `6f3f197` (the 2026-12-10 planning edits are committed there). This session's changes are **uncommitted**.

## 现在在做什么

`AMZ-POD-01` Shipment Line Fields Parser Contract is done. The authoritative contract is
`docs/architecture/11-parsed-line-shipment-fields.md`, and there is a completion record at the end of the Task file.

### Owner decisions made in this session (2026-12-10)

1. Shipment warnings are stored **per line** in `lines[].shipmentWarnings` (`{code,rowNumber,field}`), **not** in the
   top-level `warnings`. A missing Ref# must not turn an otherwise clean import into `WARNING`. `AMZ-POD-03` persists
   them into `ContainerLine.shipment_warnings` (that Task file now says so).
2. Every Amazon FC line has a PO#, and the POD Ref# is that PO# (headers `PO#` / `PO Number` / `Reference ID`).

### What was implemented

- New `worker_python/parser/shipment_fields.py` holds the shared rules: FBA normalization, placeholders `""`, `/`, `-`,
  `无`, the FC-row predicate `^(CA-)?[A-Z]{3}[0-9]$` and the warning codes.
- New line fields `fbaShipmentId`, `referenceNo`, `weightKg` and `shipmentWarnings`:
  - `unloading_plan_cn.py` fills them for all three real layouts. The FBA comes from `扩展单号` in the SMCU1012780
    layout, never from `客户单号`.
  - `bestar_receiving.py` always outputs null, with no warnings.
  - Parser profiles accept them as optional canonical fields. Undeclared means null, so old versions are unchanged.
  - Header suggestions offer the aliases.
- Codes: `FBA_MISSING`, `FBA_MULTIPLE_IN_CELL`, `FBA_TEXT_TRIMMED`, `FBA_FORMAT_INVALID`, `REFERENCE_MISSING`,
  `WEIGHT_MISSING` and `WEIGHT_INVALID`. Their en/zh copy is under `i18n.parserIssue.*`, mapped in import detail,
  container detail and parser review.
- The legacy fields (`fbaNo`, `poNumber`, `weight`), destinations, summaries, top-level warnings and `parserVersion`
  are unchanged. This is pinned by pre-change SHA-256 digests of all 27 real CN samples.

### Changed files (uncommitted)

- Worker:
  - `apps/worker-python/src/worker_python/parser/{shipment_fields.py (new),unloading_plan_cn.py,bestar_receiving.py}`
  - `apps/worker-python/src/worker_python/parser_profiles/{contracts,mapping,suggestions}.py`
  - `apps/worker-python/tests/unit/test_shipment_line_fields.py` (new)
- Web:
  - `apps/web/src/lib/i18n/locales/{en,zh}.ts`
  - `apps/web/src/components/{imports/import-detail-flow,containers/container-detail-flow,parser-profiles/parser-profile-review-labels}.ts`
  - `apps/web/tests/import-detail-flow.test.ts`
- Docs:
  - `docs/architecture/11-parsed-line-shipment-fields.md` (new, whitelisted in `.gitignore`)
  - `docs/architecture/03-worker-contracts.md` (local-only file, pointer added)
- Task, index and report:
  - `prompts/tasks/AMZ-POD-01…` (DONE)
  - `prompts/tasks/AMZ-POD-03…` (shipment warnings source note)
  - `prompts/tasks/OPEN-FUNCTIONS-20260707Task Index.md`
  - `docs/reports/project-completion-status.html`
- `HANDOFF.md`

### Tests actually run (Docker)

- Worker:
  - `uv run pytest` → 331 passed.
  - `ruff check` on the changed files → clean.
  - `mypy --ignore-missing-imports` on `shipment_fields.py`, `mapping.py` and `contracts.py` → clean.
- Web: `pnpm --filter web lint`, `typecheck` and `test` → 300 passed, including i18n catalog parity and the new code test.
- API tests: not run. No API code changed, and the parsed JSON change is additive (new keys per line).
- Red state was confirmed before implementing: the new test module failed on import.
- `git diff --check` was clean.

## 卡在哪里

- Remaining implementation: `AMZ-POD-02`…`07` (all `OPEN`, in order).
- External, in order (operators, new Windows host):
  1. Follow `fresh-windows-production-host.md` through step 11.
  2. Close the `PUBLIC-DEPLOY-04` field gates (report `docs/reports/public-deploy-04-dual-origin-login-verification.md`).
  3. Close the remaining `PUBLIC-DEPLOY-02` gates.
- Blockers: none.

## 下一步

- Development: run `/bestar-task AMZ-POD-02` in a fresh session (Delivery Order layout contract, plus the PDF and Excel
  renderer).
- Deferred (owner, 2026-12-10): AI-assisted parsing, after the AMZ-POD line is done.
  - Build a provider-agnostic interface with an on/off switch that defaults to off.
  - A local Qwen model may be used later.
  - It must follow ADR 0004: the AI only proposes a parser-profile draft, and a human approves it. The AI never writes
    business data directly.
  - Secrets stay in `.env`.
- Operations: the operator runs the new-host runbook. Agent sessions only help troubleshoot.

## 不要再踩的坑

- Never put shipment warnings back into the top-level `warnings`; that flips import status (owner decision).
- `客户单号` is not an FBA source. `fbaNo` keeps its legacy meaning; POD code must use `fbaShipmentId`.
- One real sample uses destination `CA-YYC4`. `AMZ-POD-05` FC matching against the Warehouse List must handle the prefix.
- Never commit `samples/pods/*` or `samples/templates/POD 模版.xlsx`, or copy real FBA, Ref#, ISA or container numbers into
  tracked files. Tests use counts, row numbers and hashes; boundary fixtures use synthetic `FBATEST…` values.
- POD pallet override must never change `ContainerDestination.finalPallets`, inventory or pallet status.
- On the new production host, the first `up` must include `--env-file .env` (otherwise `P1000`). Never fix that with
  `down -v`.
- Do not execute `PUBLIC-DEPLOY-10` (`ON_HOLD`), `03` or archived `POD-00`…`05`. Do not "fix" UTC-6 back to MST.
- Never print `.env`, tokens, the real domain or IPs.

## 新会话启动清单

1. Read `AGENTS.md` and `.codex/skills/bestar-handoff/SKILL.md` (Claude Code: `/bestar-start`).
2. Check `git status`. Preserve the uncommitted AMZ-POD-01 changes unless the owner has committed them.
3. For development, start `AMZ-POD-02`. For operations, ask how far the operator got in the new-host runbook.

## 权威参考

- `docs/product/08-amazon-pod-delivery-order.md`, `prompts/tasks/AMZ-POD-0*.md`
- `docs/architecture/11-parsed-line-shipment-fields.md`
- `docs/runbooks/fresh-windows-production-host.md`, `docs/runbooks/production-deployment-beginner-guide.md`
- `prompts/tasks/OPEN-FUNCTIONS-20260707Task Index.md`, `docs/reports/project-completion-status.html`
- `prompts/tasks/PUBLIC-DEPLOY-04…`, `prompts/tasks/PUBLIC-DEPLOY-02…`,
  `docs/runbooks/production-startup-troubleshooting.md`

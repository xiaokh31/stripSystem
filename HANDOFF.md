# Bestar Agent Handoff

> 新会话必须先读 `AGENTS.md` 和本文件，再核对当前 Task、任务索引、完成度报告与 `git status`。本文件用于交接，不替代验收证据。

## 交接元数据

- Generated at: `2026-12-10T20:27:47Z`
- Source: `claude-code /bestar-task AMZ-POD-03`
- Active route: **Route A** (new Windows production host, unchanged). Operators are still following
  `docs/runbooks/fresh-windows-production-host.md`; after that come the `PUBLIC-DEPLOY-04` and `PUBLIC-DEPLOY-02` field gates.
- **Task `AMZ-POD-03`: `DONE`.** **Next development Task: `AMZ-POD-04`** (fresh session, `/bestar-task AMZ-POD-04`).
  `AMZ-POD-01` and `AMZ-POD-02` are DONE and committed (`574a922`). `POD-00`…`05` are ARCHIVED. OCI line unchanged
  (`PUBLIC-DEPLOY-10` `ON_HOLD`).
- Session: `not supervised`.
- Git HEAD: `574a922`. This session's changes are **uncommitted**.

## 现在在做什么

`AMZ-POD-03` shipment-field persistence and historical backfill are done. The Task file ends with a completion record.

- Report: `docs/reports/amz-pod-03-shipment-fields-verification.md`.
- Runbook (production backfill): `docs/runbooks/shipment-fields-backfill.md`.

### What was implemented

- Migration `20261210120000_container_line_shipment_fields`: nullable `fba_shipment_id` (indexed), `reference_no`,
  `weight_kg` Decimal(12,3), `shipment_warnings` jsonb on `container_lines`.
- One shared mapping `apps/api/src/imports/shipment-line-fields.ts`, used by the built-in import, the parser-profile
  auto-commit and the reviewed/corrected profile path. `parse-result` lines return the four fields.
- Backfill core `apps/api/src/imports/shipment-fields-backfill.ts` and CLI
  `node /workspace/apps/api/dist/src/imports/backfill-shipment-fields.js [--apply]` (dry-run by default).
  - It re-parses the SHA-verified original with the current parser (or the container's own profile version).
  - It aligns by `lineNo` and writes only when destination and cartons still match the source row.
  - It writes only the four columns and keeps `updated_at`.
  - Stable skip codes start with `BACKFILL_` (see the runbook).

### Changed files (uncommitted)

- API:
  - `apps/api/prisma/schema.prisma` and the new migration directory
  - `apps/api/src/imports/{shipment-line-fields,shipment-fields-backfill,backfill-shipment-fields}.ts` (new) plus two
    new specs
  - `apps/api/src/imports/imports.service.ts`, `apps/api/src/imports/dto/import-file-response.dto.ts`
  - `apps/api/src/parser-profiles/parser-profile-reviews.service.ts` and its spec
  - `apps/api/package.json` (`backfill:shipment-fields` script)
  - `apps/api/test/imports.e2e-spec.ts`, `apps/api/test/shipment-fields-backfill.e2e-spec.ts` (new)
- Scripts: `scripts/verify-amz-pod-03-backfill.sh` (new)
- Docs, Task, index and report: the runbook and report above (whitelisted in `.gitignore`), the Task file (DONE),
  `prompts/tasks/OPEN-FUNCTIONS-20260707Task Index.md`, `docs/reports/project-completion-status.html`
- `HANDOFF.md`

### Tests actually run (Docker)

- Red: the new `imports.e2e-spec.ts` case failed before implementation (`fbaShipmentId` null).
- API:
  - `typecheck` → clean.
  - `pnpm --filter api lint` (`--fix`) → exit 0.
  - `test --runInBand` → 449 passed.
  - `test:e2e --runInBand` → 22 suites, 133 passed, including the real-PostgreSQL backfill E2E.
- Worker: `uv run pytest` → 379 passed.
- `scripts/verify-amz-pod-03-backfill.sh` → PASS, on disposable databases:
  - The empty-DB migration works.
  - On a copy of local data rolled back to the pre-migration shape, the migration applied.
  - Backfill dry-run, then apply (1376 lines written), then apply again (0 written).
  - All non-shipment snapshots are identical.
- Web: not run, because no Web code changed.
- `git diff --check` → clean.

## 卡在哪里

- Remaining implementation: `AMZ-POD-04`…`07` (all `OPEN`, in order).
- External verification:
  1. Production backfill (operator, new host) per `docs/runbooks/shipment-fields-backfill.md`, after the code update
     that contains this migration.
  2. The AMZ-POD-07 items listed in the AMZ-POD-02 report (Microsoft Excel, US Letter printing, ISA scanning,
     acceptance of per-page totals).
  3. Operators, in order: `fresh-windows-production-host.md`, then the `PUBLIC-DEPLOY-04` field gates, then the
     `PUBLIC-DEPLOY-02` field gates.
- Blockers: none.
- Known, not fixed: `prisma migrate diff --exit-code` returns 2 because of 11 drift statements left by earlier
  migrations. They are 6 `updated_at DROP DEFAULT` and 5 index names truncated at 63 characters. A fresh database shows
  the same drift, and none of it touches `container_lines`. A separate corrective Task is recommended (owner decision).

## 下一步

- Development: run `/bestar-task AMZ-POD-04` in a fresh session (Fulfillment Center Warehouse List).
  - Prerequisite: the api image is rebuilt with this diff. The owner may commit first.

## 不要再踩的坑

- In zsh, `C="docker compose -f …"; $C …` does not word-split. Use a shell function or write the full command.
- Real-PostgreSQL E2E tests share the local DB. `containerNo` and file SHA-256 are unique there, and
  `Unloading Plan CSNU8877228.xlsx` is already imported, so pick real samples that are not yet imported.
- Plain `eslint` (without `--fix`) reports pre-existing prettier findings across the repo. The gate is
  `pnpm --filter api lint`. Copy `--fix` results back only for files you own.
- AMZ-POD-05 must read FBA, Ref# and weight from the `ContainerLine` columns and never re-parse Excel. Lines the
  backfill could not align stay NULL, and the operator fills them by hand.
- The backfill must keep `updated_at` (it uses `updatedAt` as its concurrency guard). Do not "simplify" it into a
  plain `update`.
- Never commit `samples/*`, or copy real FBA, Ref#, ISA or container numbers into tracked files.
- On the production host, the first `up` must include `--env-file .env` (otherwise `P1000`). Never `down -v`.
  Do not "fix" UTC-6 back to MST.

## 新会话启动清单

1. Read `AGENTS.md` and `.codex/skills/bestar-handoff/SKILL.md` (Claude Code: `/bestar-start`).
2. Check `git status`. Preserve the uncommitted AMZ-POD-03 changes unless the owner has committed them.
3. For development, start `AMZ-POD-04`. For operations, ask how far the operator got in the new-host runbook, then
   do the shipment backfill after the code update.

## 权威参考

- `docs/product/08-amazon-pod-delivery-order.md`, `prompts/tasks/AMZ-POD-0*.md`
- `docs/architecture/11-parsed-line-shipment-fields.md`, `docs/runbooks/shipment-fields-backfill.md`
- `docs/reports/amz-pod-03-shipment-fields-verification.md`, `docs/reports/amz-pod-02-renderer-verification.md`
- `prompts/tasks/OPEN-FUNCTIONS-20260707Task Index.md`, `docs/reports/project-completion-status.html`
- `docs/runbooks/fresh-windows-production-host.md`, `docs/runbooks/production-startup-troubleshooting.md`

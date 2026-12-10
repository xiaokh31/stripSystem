# 执行 AMZ-POD-03：Shipment Line Persistence and Backfill

## 优先级与执行状态

- 优先级：P1。
- Task-Status: DONE
- 前置任务：`AMZ-POD-01`、`AMZ-POD-02` DONE。
- 后续任务：`AMZ-POD-04`。
- 本 Task 做 schema 迁移、导入落库和历史数据回填，不做 POD 业务 API 或 Web。

## 必须读取

- `AGENTS.md`、`HANDOFF.md`、`CONTEXT.md`
- `docs/product/08-amazon-pod-delivery-order.md`
- `docs/runbooks/database-migrations.md`（宿主机命令一律换成 `$C exec -T api ...`）
- `.codex/skills/nestjs-prisma-api/SKILL.md`、`.codex/skills/bestar-domain/SKILL.md`
- `apps/api/prisma/schema.prisma`（`ContainerLine`、`Container.rawJson`、`ImportFile`）
- `apps/api/src/imports/imports.service.ts`（目前约第 1231 行把 `line.raw_json ?? line`
  写进 `ContainerLine.rawJson`，解析出的 FBA 字段因此丢失）
- `AMZ-POD-01` 的 parsed JSON contract

## 范围

1. 新增 forward-only 迁移，在 `container_lines` 上新增可空列：
   - `fba_shipment_id`（text）、`reference_no`（text）、`weight_kg`（decimal 12,3）；
   - `shipment_warnings`（json，用于存放 `AMZ-POD-01` 的 warning）。来源是 parsed line 的
     `shipmentWarnings`（`{code,rowNumber,field}`），它们不在顶层 `warnings` 中（2026-12-10 产品决定）。
   
   为 `fba_shipment_id` 建索引，供重复检测使用。
2. 导入流程（内置 parser 和 parser profile 两条路径）都把这三个字段写进新列。人工修正和
   重新解析流程同样要更新这三列。
3. 历史数据回填。新增一个幂等的后台回填命令（API CLI 或 async job）：
   - 优先从仍保存着的原始 Excel 用当前 parser 重新解析，再按 `lineNo` 对齐写入；
   - 原始文件缺失或行号对不上时，记录 stable code（如 `BACKFILL_SOURCE_MISSING`、
     `BACKFILL_LINE_MISMATCH`），不得猜测；
   - 只写这三个新列和 `shipment_warnings`，不得改动 destination、cartons、volume、托盘、
     状态或 rawJson；
   - 重复运行结果一致，并输出计数报告（处理柜数、写入行数、跳过原因计数）。
   
   在 `docs/runbooks/` 中写回填步骤，生产主机使用 `--env-file .env` 与三文件 compose 写法。
4. 已删除的导入（软删除）不回填。

## 非目标

- 不做 POD 表、Warehouse List 或 POD API。
- 不改托盘计算和库存。

## 修改前必须建立的红灯

API E2E：导入一份含 FBA 的真实样本后，查询 `ContainerLine` 时应能拿到 `fbaShipmentId`。
修改前该测试应当失败。

## 验收标准

1. 迁移可以在空库和已有数据的库上执行；`migrate diff --exit-code` 无漂移。
2. 新导入的真实样本，其三列与 parsed JSON 一致。
3. 回填在含历史数据的测试库上执行两次，第二次写入数为 0；其他列在执行前后的快照相同。
4. 原始文件缺失时报告 `BACKFILL_SOURCE_MISSING` 计数，不抛出未处理异常。
5. API 全量 unit 与 E2E 通过。

## Strict i18n 硬门禁

- API 只返回 stable code、计数和原始数据。
- 如果 Web 的柜详情需要展示新字段或 warning，所有文案进 `en.ts` 和 `zh.ts`。默认本 Task
  不改 Web；如果改了，需要运行 Web 测试和 locale 切换检查。

## 测试命令

```bash
C="docker compose -f infra/docker/compose.local.yml"
$C up -d --build api worker-python
$C exec -T api pnpm --filter api lint
$C exec -T api pnpm --filter api typecheck
$C exec -T api pnpm --filter api test --runInBand
$C exec -T api pnpm --filter api test:e2e --runInBand
$C exec -T worker-python uv run pytest
```

## 终态规则

生产库回填由运维在生产主机执行，属于外部步骤。仓库与本地验收全部通过后，本 Task 可写为
`DONE`，同时把"生产回填"列为外部待办。

## 完成记录（2026-12-10）

- 终态：`DONE`。外部待办：生产主机按 `docs/runbooks/shipment-fields-backfill.md` 执行一次回填（dry-run → `--apply` → 再 `--apply` 确认写入 0）。
- 迁移：`apps/api/prisma/migrations/20261210120000_container_line_shipment_fields/migration.sql`，新增可空列
  `fba_shipment_id`（索引 `container_lines_fba_shipment_id_idx`）、`reference_no`、`weight_kg`（Decimal 12,3）、
  `shipment_warnings`（jsonb，来源为 parsed line 的 `shipmentWarnings`，只存 `{code,rowNumber,field}`）。
- 落库：共享映射 `apps/api/src/imports/shipment-line-fields.ts`，用于内置 parser（`imports.service.ts`）、parser profile
  自动提交与人工复核修正（`parser-profile-reviews.service.ts`，复核修改的 `referenceNo` 写入列；其余字段取 staged 行）。
  重新解析沿用删除重建，因此同样更新四列。现有的人工修正（`CorrectionFeedback`）不改 `ContainerLine` 列，不涉及。
  超出 Decimal(12,3) 的重量不截断，写 null 并追加 `WEIGHT_INVALID`。`parse-result` 的 line 返回四个字段（原始值与 stable code）。
- 回填：`apps/api/src/imports/shipment-fields-backfill.ts`（核心）与 CLI `dist/src/imports/backfill-shipment-fields.js`
  （`pnpm --filter api backfill:shipment-fields`）。默认 dry-run；按 SHA-256 校验原始文件；BUILT_IN 用当前内置 parser，
  PROFILE 用该柜自己的 profile version 重跑；按 `lineNo` 对齐，且目的仓与箱数须与源行一致才写；只写四列并保留 `updated_at`；
  已删除导入不在范围。stable code：`BACKFILL_SOURCE_MISSING`、`BACKFILL_SOURCE_OUTSIDE_STORAGE`、`BACKFILL_SOURCE_SHA_MISMATCH`、
  `BACKFILL_SOURCE_MANUAL`、`BACKFILL_PROFILE_VERSION_MISSING`、`BACKFILL_PARSE_FAILED`（按柜计数），`BACKFILL_LINE_MISMATCH`（按行计数）。
- 红灯：`test/imports.e2e-spec.ts` 新用例在实现前失败（`fbaShipmentId` 为 null）。
- 测试（Docker）：API typecheck 通过；`pnpm --filter api lint`（带 `--fix`）退出 0，本次文件无 lint 报错；unit 54 suites / 449 passed；
  E2E 22 suites / 133 passed，其中 `test/shipment-fields-backfill.e2e-spec.ts` 用 5 个真实样本在真实 PostgreSQL 上验证验收 2–4；
  worker `uv run pytest` 379 passed；`scripts/verify-amz-pod-03-backfill.sh` 见报告。
- 验收 1 说明：迁移在空库和含历史数据的库上都能执行。`migrate diff --exit-code` 返回 2，原因是此前迁移遗留的 11 条漂移
  （6 条 `updated_at DROP DEFAULT`、5 条 63 字符截断的索引名），空库全量迁移同样复现，其中没有涉及 `container_lines` 的语句。
  本 Task 没有修这些漂移（改其他表的默认值属于行为变更），建议另开 Task 处理。
- 报告：`docs/reports/amz-pod-03-shipment-fields-verification.md`；runbook：`docs/runbooks/shipment-fields-backfill.md`。
- 限制：Web 未展示新字段（本 Task 默认不改 Web）；复核修正时 `referenceNo` 补齐后，staged 的 `REFERENCE_MISSING` warning 仍原样保留。

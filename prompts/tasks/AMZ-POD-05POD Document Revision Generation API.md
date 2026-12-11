# 执行 AMZ-POD-05：POD Document, Revision and Generation API

## 优先级与执行状态

- 优先级：P1。
- Task-Status: DONE
- 前置任务：`AMZ-POD-04` DONE。
- 后续任务：`AMZ-POD-06`。
- 本 Task 只做后端：POD 数据模型、候选行查询、保存 revision、PDF 生成、归档查询、打印事件和作废。不做 Web。

## 必须读取

- `AGENTS.md`、`HANDOFF.md`、`CONTEXT.md`
- `docs/product/08-amazon-pod-delivery-order.md`（全部 Business Rules）
- `.codex/skills/{nestjs-prisma-api,auth-rbac,bestar-domain}/SKILL.md`
- `apps/api/src/common/operational-time.ts`（时间只能经由这里处理）
- 现有 generated file、async job（BullMQ）、审计和 storage containment 的实现
- `AMZ-POD-02` 的 renderer CLI 与 payload contract
- Unloading Completion 的现有数据来源：`PayContainer` / `PayContainerContainer`，以及柜详情 API

## 业务规则（摘自产品文档，执行时以产品文档为准）

1. 一份 POD 只对应一个 FC；可以包含多个柜，同一柜不能重复加入。
2. 候选行查询（`GET` 某柜在某 FC 下的候选）：
   - 返回该柜中 destinationCode（trim + 大写）等于 FC code 的全部 `ContainerLine`，
     包括 source 的 FBA、Ref#、cartons、weightKg、warnings；
   - 柜不存在、该柜没有这个 FC 的行、Unloading Completion 未记录时，分别返回
     `POD_CONTAINER_NOT_FOUND`、`POD_CONTAINER_NO_LINES_FOR_FC`、`POD_CONTAINER_NOT_UNLOADED`；
   - 托盘数：`systemPallets` = 该柜、该 FC 的 `ContainerDestination.finalPallets` 之和；
     `usedPallets` = 其他未作废 POD 当前 revision 中该柜、该 FC 的托盘数之和；
     `defaultPallets` = max(0, system − used)；
   - 每个 FBA 若出现在其他未作废 POD 的当前 revision 中，附带 `POD_FBA_ON_OTHER_POD`
     和对方 POD number。
3. 保存（新建或编辑都会生成新 revision）：
   - 请求包含 FC id、ISA、预约时间（ISO instant）、打印时间文本、按柜分组的勾选行及其
     override、托盘 override，以及 idempotency key；
   - 校验：所有行都属于本 FC 和所列的柜；勾选的行必须有 FBA（source 或 override）；
     ISA 只能是数字且不超过 20 位；打印时间文本不超过 40 字符；cartons 为非负整数；
     weight 为非负数；托盘数为非负整数；
   - 打印时间文本为空时，由 API 用 operational-time helper 生成 `MM/DD/YYYY HH:mm MDT`；
   - 服务端重新计算合计与 warning 快照，不信任客户端提交的合计；
   - revision 不可变，保存 source 值与 override 值、FC 快照（code + 地址）、操作人和时间；
   - 同一个 idempotency key 重试不能分配第二个 POD number 或生成重复的 revision；
     并发编辑同一 POD 时用乐观锁（`expectedRevision`），冲突返回 `POD_REVISION_CONFLICT`。
4. 生成：保存后入队，Worker 调用 renderer 同时生成 PDF 和可编辑 Excel，两个文件都按 generated file
   惯例记录（SHA-256、大小、storage key）。两个都成功才算 `GENERATED`。
   - 失败时保留 revision，状态为 `FAILED` 并带 stable code；允许重新生成；
   - 不得把旧 revision 的 PDF 或 Excel 当作当前文件返回。
5. 归档：列表支持按 POD number、FC、柜号、FBA、ISA、日期范围、状态筛选，分页。
   详情返回 revision 历史和审计事件。下载（PDF 或 Excel）与重打（PDF）返回所选 revision 的原始字节；
   Excel 下载也写审计事件。
6. 打印事件：记录"请求打印"（操作人、时间、revision），不声称实际打印成功。
7. 作废：必须填写原因；保留所有 revision 和文件；作废后不再计入 `usedPallets` 和重复 FBA 检测。
8. POD 操作不得改变柜状态、托盘、库存、扫码、装车或工资数据。
9. 权限：`pod.document.read/create/update/print/void`，按产品文档的角色矩阵以增量方式写入种子。
10. API 响应不暴露 storage 绝对路径。

## 修改前必须建立的红灯

用真实 fixture 导入 2 个柜，建立 FC 后编写 E2E：候选行查询、保存、生成 PDF、下载。
实现前该 E2E 应当失败。

## 验收标准

1. 规则 1–10 都有对应的 unit 或 E2E 测试，至少包括：
   - 部分勾选；
   - 托盘默认值随其他 POD 递减；
   - 作废后恢复托盘默认值；
   - 重复 FBA 警告；
   - idempotency 与并发冲突；
   - 生成失败后重新生成；
   - RBAC 403；
   - 不改动库存与状态（前后快照对比）。
2. 迁移在空库和已有数据的库上都能执行，无漂移。
3. API 全量 unit/E2E、Worker 全量测试通过；healthcheck 通过。

## Strict i18n 硬门禁

- API 只返回 stable code、enum 和原始业务数据；状态使用 enum（`DRAFT` 不需要，revision
  生成状态使用 `QUEUED`、`GENERATED`、`FAILED`，POD 状态使用 `ACTIVE`、`VOIDED`）。
- 打印时间文本和 PDF 内容是英文业务单据，属于业务数据，不进入 locale catalog。
- 本 Task 不新增 Web 文案；新增的 error code 在 `AMZ-POD-06` 中映射到 `en.ts` 和 `zh.ts`。

## 测试命令

```bash
C="docker compose -f infra/docker/compose.local.yml"
$C up -d --build api worker-python
$C exec -T api pnpm --filter api lint
$C exec -T api pnpm --filter api typecheck
$C exec -T api pnpm --filter api test --runInBand
$C exec -T api pnpm --filter api test:e2e --runInBand
$C exec -T worker-python uv run pytest
scripts/healthcheck.sh
```

## 终态规则

全部验收标准通过后可写为 `DONE`。E2E 数据使用唯一前缀并精确清理；不得删除 `storage/` 中的真实数据。

## 完成记录（2026-12-10）

- 终态：`DONE`。外部待办：生产主机按常规代码更新流程重建镜像（api 镜像新增 `fonts-liberation`），迁移在 api 启动时自动应用。
- 迁移：`apps/api/prisma/migrations/20261212090000_pod_documents/migration.sql`（6 张表、3 个 enum；`GeneratedFileType` 增加
  `POD_DELIVERY_ORDER_PDF/XLSX`，`AsyncJobType` 增加 `POD_DOCUMENT_GENERATION`；增量授权：ADMIN/OFFICE 五项全部，
  WAREHOUSE_MANAGER read+print）。种子 `default-rbac.ts` 同步。
- API：`apps/api/src/pod-documents/*`。规则集中在 `pod-rules.ts`；保存时在同一事务写入 revision 和 outbox job，提交后入队；
  `POST /pod-documents/:id/revisions/:n/generate` 可同步生成或重新生成；POD 编号 `POD-000001` 在 advisory lock 下连续分配；
  并发编辑以行锁 + `expectedRevision` 返回 `POD_REVISION_CONFLICT`；作废后不再计入已用托盘和重复 FBA。
- Unloading Completion 的判定：柜关联的 pay container 有 `completedAt`。FC 匹配为 trim + 大写后精确相等（`CA-` 前缀不匹配）。
- 测试（Docker）：API lint/typecheck 通过；unit 60 suites / 514 passed；E2E 25 suites / 153 passed（含真实样本的
  `pod-documents.e2e-spec.ts` 13 例和真实 Redis 队列的 `pod-documents-queue.e2e-spec.ts` 1 例）；worker 384 passed；
  `scripts/verify-amz-pod-05-migration.sh` PASS；healthcheck 通过。红灯：实现前该 E2E 失败（模块不存在）。
- `migrate diff --exit-code` 仍为 2，是 AMZ-POD-03 起记录的 11 条旧漂移，无一涉及本 Task 对象。
- 新增 error/warning code 尚无 `en.ts`/`zh.ts` 文案，按 Task 约定在 `AMZ-POD-06` 映射；角色管理页对 `pod.document.*`
  暂显示通用的"无描述"文案，`AMZ-POD-06` 需在 `admin-labels.ts` 增加 `pod.document` 资源和 `print`/`void` 动作。
- 报告：`docs/reports/amz-pod-05-pod-document-api-verification.md`。

# 执行 WEB-OPS-10：Container Search by FBA Shipment Id

Task-Status: DONE

> 2026-12-11 完成：柜子页搜索框同时按柜号和 FBA Shipment ID 检索（联想 + 列表，单查询，库存联想不变）。10 万行 p95
> 联想 102.8 ms / 列表 164.7 ms，未加索引、无 migration。报告：`docs/reports/web-ops-10-container-fba-search-verification.md`。
> 运维待办（不阻塞）：生产历史柜需先执行 AMZ-POD-03 shipment backfill 才能按 FBA 查到。

## 优先级与前置任务

- 优先级：P1 办公室检索效率（已提出需求，2026-12-11）。
- 前置任务：
  - `FILE-UPLOAD-03Multi Sheet Shipment Id Layout via Parser Profile.md` 必须先达到 `DONE` 或
    `CODE_COMPLETE_EXTERNAL_VERIFICATION_PENDING`。03 会修改 `container-index.service.ts`、`ContainerIndexQueryDto`
    和 `/containers` 页面筛选（拼柜筛选），本 Task 在它的基础上改，避免两边同时改同一组文件。
  - `AMZ-POD-03Shipment Line Persistence and Backfill.md`（已 DONE）提供 `container_lines.fba_shipment_id`。
- 后续任务：无。不得自动开始其他 Task。

## 必须读取与使用

- `AGENTS.md`、`CONTEXT.md`（术语 FBA Shipment ID、Consolidated Container）、`prompts/agents/business-logic-agent.md`
- `.codex/skills/nestjs-prisma-api/SKILL.md`
- `.codex/skills/nextjs-pwa-ui/SKILL.md`
- `.codex/skills/bestar-domain/SKILL.md`
- `.codex/skills/auth-rbac/SKILL.md`
- `.codex/skills/qa-regression/SKILL.md`
- `prompts/tasks/WEB-OPS-06Shared Container Fuzzy Search and Suggestion Contract.md`（联想的匹配和排序规则）
- `prompts/tasks/WEB-OPS-07Container Index Created Time and Stable Sorting.md`（柜列表 contract、单查询无 N+1）
- `docs/runbooks/shipment-fields-backfill.md`
- 代码：
  - `apps/api/src/common/container-search.ts`
  - `apps/api/src/container-suggestions/`（service、两个 controller、DTO、spec）
  - `apps/api/src/corrections/container-index.service.ts`、`dto/container-index.dto.ts`
  - `apps/api/src/imports/shipment-line-fields.ts`；worker `parser/shipment_fields.py` 的 `normalize_fba_shipment_id`
  - `apps/api/prisma/schema.prisma` 的 `ContainerLine`（`@@index([fbaShipmentId])`）
  - `apps/web/src/app/containers/page.tsx`
  - `apps/web/src/components/containers/{container-search-controls.tsx,container-combobox.tsx,container-combobox-flow.ts}`
  - `apps/web/src/lib/api-client.ts`、`apps/web/src/lib/i18n/locales/{en,zh}.ts`

## 用户需求与已确认现状

用户需求：办公室拿到一个 FBA 号，要能快速查到它属于哪个柜。

已确认现状（2026-12-11 读代码）：

1. FBA 号存在 `container_lines.fba_shipment_id`。worker 写入前已经 trim 并转大写。单元格里有多个 FBA 时，保存的是
   整段文字（`FBA_MULTIPLE_IN_CELL`）。该列已有 btree 索引。
2. `/containers` 的快速打开框调用 `GET /api/containers/suggestions`（`containers.read`），只匹配柜号子串。选中后跳到柜详情；
   直接提交时用 `?containerNo=` 过滤 `GET /api/containers` 列表，过滤条件同样只看柜号（`container-index.service.ts`）。
3. 同一个 suggestion service 也服务 `GET /api/inventory/container-suggestions`（`inventory.read`）。
4. POD 列表已经能按 FBA 筛选，但只覆盖已做进 POD 的明细，不能替代本需求。
5. 本地数据库 `container_lines` 共 1376 行，`fba_shipment_id` 全部为空（本地没跑 backfill）。生产库要先跑
   AMZ-POD-03 的 backfill 才有数据。

## 范围

做：
- 扩展柜列表页的**同一个搜索框**：输入的内容既按柜号匹配，也按 FBA Shipment ID 匹配。
- 联想下拉和提交后的列表都支持 FBA 匹配，并显示是哪个 FBA 命中的。
- 一个 FBA 对应多个柜时，全部列出。

非目标：
- 不改库存页（`/inventory`）的柜号联想。共享 service 增加的 FBA 匹配只在柜子页 endpoint 打开。
- 不新增独立的 FBA 查询页面，不新增全局搜索。
- 不按 Ref#、Shipment Id 以外的字段检索。
- 不在 POD 的 override FBA（`pod_revision_lines.override_fba_shipment_id`）里检索；以原始清单的
  `container_lines.fba_shipment_id` 为准。
- 不补数据：没有 FBA 的历史明细不在本 Task 中重新解析；生产 backfill 仍按 AMZ-POD-03 runbook 执行。
- 不改 worker 解析、FBA 规范化规则或任何库存、扫码、工资、POD 状态。

## 业务规则

1. **输入规范化：** 去掉首尾空白。FBA 匹配时再去掉内部所有空白并转大写（办公室常从邮件或 PDF 复制，带空格或换行）。
   柜号匹配保持 WEB-OPS-06 现有规则（trim + 不区分大小写的子串匹配），不改。
2. **FBA 匹配方式：** 子串匹配（支持只输入末尾几位）。为避免 1～3 个字符命中大量明细，**规范化后少于 4 个字符时只匹配柜号，
   不匹配 FBA**。阈值写成一个常量并有测试。
3. **一个 FBA 多个柜：** 返回所有命中的柜，每柜一行，不去掉任何一个。同一柜多行命中只算一个柜。
4. **命中信息：** 每个结果带：
   - `matchedBy`：`CONTAINER_NO`、`FBA_SHIPMENT_ID`，柜号和 FBA 都命中时两项都给（数组，stable enum）；
   - `matchedFbaShipmentIds`：该柜命中的 FBA 原值，去重、升序，最多 3 个，再加 `matchedFbaShipmentCount` 表示总数。
   API 只返回原始值和 enum，不返回 UI 句子。
5. **联想排序：**
   - 先保持 WEB-OPS-06 的柜号排序（完整 → 前缀 → 子串）；
   - 只由 FBA 命中的柜排在柜号命中之后，其中 FBA 完整匹配 → 前缀 → 子串；
   - 同级按柜号升序、`containerId` 升序；
   - `limit` 规则不变（默认 10，范围 1..20），按柜计数，不按明细行计数。
6. **列表过滤：** `GET /api/containers?containerNo=...` 的现有参数语义扩展为"柜号或 FBA"，以免破坏 WEB-OPS-07 的 URL 状态。
   不新增第二个参数。与 `lifecycleStatus`、`review`、`consolidated`、排序组合时结果正确。
   如果实现者认为必须改参数名，先停下来报告，不要自行改。
7. **数据库执行：** 匹配在 PostgreSQL 中完成，使用 `EXISTS` 或子查询 + 聚合。保持列表单查询、无 N+1。
   不能把明细行读进 Node 再过滤。LIKE 模式继续用 `escapeSqlLikePattern`，所有值参数化。
8. **权限：**
   - 柜子页 endpoint（`containers.read`）开启 FBA 匹配；
   - 库存页 endpoint（`inventory.read`）行为和 response 完全不变，用 service 参数控制，不复制查询；
   - 不改 permission guard，不扩大任何角色权限。
9. **只读：** 检索不写 audit 或 correction，不改任何状态。
10. **空 FBA：** `fba_shipment_id` 为空的明细不参与 FBA 匹配。查不到时显示正常的"没有匹配的柜"空状态，不报错。
11. **拼柜（FILE-UPLOAD-03）：** 搜索结果照常显示 03 加的拼柜标签。FBA 匹配用不带 `B` 的柜号存储，不受 `B` 影响。

## 性能与索引

- 先用 `EXPLAIN (ANALYZE, BUFFERS)` 测 FBA 子串查询：在本地库造 **≥ 100,000 行** 有 FBA 的测试明细（带唯一前缀，测完删除），
  记录联想和列表两个查询的耗时。
- 如果 p95 ≤ 200 ms，不加索引，在验证报告里记录数字和执行计划摘要。
- 如果超过 200 ms，新增 forward-only migration：
  - `CREATE EXTENSION IF NOT EXISTS pg_trgm`；
  - 在 `container_lines.fba_shipment_id` 上建 GIN `gin_trgm_ops` 索引；
  - 在 `schema.prisma` 中同步表达（`@@index(..., type: Gin, ops: raw("gin_trgm_ops"))` 和 extension 声明，需要的 preview feature 一并说明）；
  - 按 `docs/runbooks/database-migrations.md` 运行 `migrate diff --exit-code`，证明**不新增**漂移语句
    （已有 11 条历史漂移不由本 Task 处理，只需证明数量没增加）；
  - 记录生产 PostgreSQL 镜像是否自带 `pg_trgm`（官方镜像自带 contrib）。
- 不论是否加索引，都要证明输入不足 4 个字符时不会触发 FBA 子查询。

## Web 行为

1. 搜索框 label、placeholder 和 aria 说明改成"柜号或 FBA 号"。现有 key `"Search container index"`（zh：搜索柜号索引）
   改为新 key，并同时更新 `en.ts` 和 `zh.ts`。
2. 联想下拉的每一项：第一行是柜号；如果是 FBA 命中，第二行用较小字号显示命中的 FBA。命中片段加粗，大小写和空格不敏感。
   超过 3 个时显示"另 N 个"。只有柜号命中时不显示第二行。
3. 选中联想项后仍跳到柜详情（`containerId`），行为不变。
4. 直接提交后的列表：FBA 命中的柜，在柜号下方显示命中的 FBA（同样最多 3 个 + "另 N 个"）。
5. 空状态文案区分"没有匹配的柜"（已有）。不新增"本柜没有 FBA 数据"类的猜测提示。
6. 移动宽度（390）、1366、1920 下不溢出；长 FBA 可以换行或截断，截断时有 `title`（本地化）。
7. 键盘操作、`aria-activedescendant` 等 WEB-OPS-06 的可访问性行为不能退化。

## i18n 硬门禁

- API 只返回 stable 数据：`matchedBy` enum、原始 FBA 值和计数。不返回中英文句子。
- 所有新的 Web 可见文案（label、placeholder、aria-label、`title`、"另 N 个"、下拉第二行前缀等）必须同时进入
  `en.ts` 和 `zh.ts`。zh 文案沿用已有译法：FBA 号统一写"FBA 号"，柜号写"柜号"。先在 `zh.ts` 中查现有翻译再定。
- 切换语言后同一时刻只显示一种语言，不允许双语拼接。FBA 原值本身不翻译。

## 修改前必须建立的红灯

在改代码前先写下面这些测试并确认它们失败：

1. API unit：`ContainerSuggestionsService` 用 FBA 末尾 6 位查询，期望返回该柜，并带 `matchedBy` 含 `FBA_SHIPMENT_ID`。
2. API E2E：`GET /api/containers?containerNo=<FBA 片段>` 期望返回该 FBA 所在的两个柜。
3. Web unit：联想项渲染命中的 FBA 第二行。

## 验收标准

1. 输入完整 FBA 号、末尾 ≥ 4 位、带空格或小写的 FBA，联想和列表都能找到所属柜。
2. 一个 FBA 出现在两个柜，两个柜都出现，且各只出现一次；同一柜多行命中只算一次。
3. 输入不足 4 个字符时只按柜号匹配，结果与改动前一致（回归测试固定这一点）。
4. 柜号搜索的排序、`limit`、选中跳转、URL 状态和 WEB-OPS-07 的排序、筛选、拼柜筛选组合全部不变。
5. 柜号和 FBA 都命中时，该柜只出现一次，`matchedBy` 两项都有，排在柜号命中组。
6. `GET /api/inventory/container-suggestions` 的 response 与改动前**逐字段相同**（快照或深比较测试），不包含 FBA 匹配。
7. `fba_shipment_id` 为空的柜不会被 FBA 查询误匹配；LIKE 特殊字符 `%`、`_`、`\` 被转义，不会变成通配符。
8. 没有 `containers.read` 的用户调用柜子页 endpoint 得到 403；只有 `inventory.read` 的用户不能借库存 endpoint 查 FBA。
9. 列表查询仍是一条 SQL（query count 测试），没有把明细行发到 Web。
10. 性能节的测量数字写进验证报告。如果加了索引，要有 migration、schema 同步、drift 数未增加的证据。
11. en / zh 两种语言下，联想和列表的新文案都正确，没有混语；390 / 1366 / 1920 宽度截图无溢出。
12. 用真实样本走一遍完整链路：导入一份含 Shipment Id 列的真实清单（例如 FILE-UPLOAD-03 支持的 `.xls`，或 AMZ-POD 用过的真实
    `.xlsx`），然后用其中一个 FBA 的片段在柜子页找到该柜。报告和 handoff 里**不得写出真实 FBA、柜号或 Ref#**，只写"命中 1 个柜"这类计数。

## 测试命令（Docker）

```bash
C="docker compose -f infra/docker/compose.local.yml"
$C up -d --build api web
$C exec -T api pnpm --filter api lint
$C exec -T api pnpm --filter api typecheck
$C exec -T api pnpm --filter api test --runInBand -- container-suggestions container-index container-search
$C exec -T api pnpm --filter api test:e2e --runInBand -- <container index / suggestions e2e spec>
$C exec -T web pnpm --filter web lint
$C exec -T web pnpm --filter web typecheck
$C exec -T web pnpm --filter web test
$C --profile e2e build e2e-web
$C --profile e2e run --rm -T e2e-web <container-fba-search>.spec.ts --project=chromium
scripts/healthcheck.sh
git diff --check
```

- 先跑 focused tests；源码稳定后跑一次完整的 API unit + E2E 和 Web test。
- Playwright 每分钟最多跑一个 spec（登录限流 10 次 / 60 秒），不要改限流配置。
- 测试夹具使用唯一前缀并在结束时清理；本地 E2E 管理员按已批准的 seed 方式创建，不在生产使用。
- 如果加了 migration：重建 `api` 让迁移自动应用，再按 runbook 运行 `migrate diff --exit-code`。禁止 `prisma migrate reset`、
  `db push`、`down -v`。

## 文档同步

- 新建 `docs/reports/web-ops-10-container-fba-search-verification.md`，并在 `.gitignore` 加白名单。内容：contract、排序证据、
  性能数字、截图清单、真实样本链路（只写计数）。
- `docs/runbooks/warehouse-operator-manual.md`：柜子页搜索可以输入 FBA 号；生产要先跑 shipment backfill，老数据才查得到。
- 更新本 Task 状态、任务索引和完成度报告。

## 终态规则

- `DONE`：全部验收标准通过，测试真实运行。本 Task 没有必须的外部验收。
- 生产库能否查到历史 FBA 取决于 AMZ-POD-03 的生产 backfill，这是运维待办，**不**阻塞本 Task 进入 `DONE`，
  但要在报告和 handoff 中写明。
- `BLOCKED`：只有在 FILE-UPLOAD-03 未达终态，或者第 6 条业务规则需要改参数名而用户还没确认时才可以用，并写清原因。
- 不得自动开始下一个 Task。

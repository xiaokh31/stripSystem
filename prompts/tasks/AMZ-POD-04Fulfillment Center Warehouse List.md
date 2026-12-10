# 执行 AMZ-POD-04：Fulfillment Center Warehouse List

## 优先级与执行状态

- 优先级：P1。
- Task-Status: DONE
- 前置任务：`AMZ-POD-03` DONE。
- 后续任务：`AMZ-POD-05`。
- 本 Task 是一个纵向切片：API、Web、RBAC 与审计，供 POD 选择 Fulfillment Center 使用。

## 必须读取

- `AGENTS.md`、`HANDOFF.md`、`CONTEXT.md`
- `docs/product/08-amazon-pod-delivery-order.md`（Actors、Data Concepts）
- `.codex/skills/{nestjs-prisma-api,nextjs-pwa-ui,auth-rbac}/SKILL.md`
- `apps/api/prisma/schema.prisma`、`apps/api/prisma/seed.ts`（权限种子）
- `apps/web/src/lib/i18n/locales/{en,zh}.ts`
- `samples/templates/POD 模版.xlsx` 的 `Warehouse List` sheet（只读，用来确认字段）

## 业务规则

1. 字段：
   - `code`：必填，去空白后转大写，2–10 位字母数字，在全部记录中唯一（含停用记录），
     重复时返回 `FC_CODE_DUPLICATE`；
   - `address`：必填，1–200 字符；
   - `postalCode`：必填，按加拿大邮编格式 `A1A 1A1` 规范化，格式不对时返回 `FC_POSTAL_CODE_INVALID`；
   - `active`。
   
   模板中用 `RIGHT(C,7)` 从地址截取邮编，系统改为单独录入，不从地址截取。
2. POD 打印地址 = `CODE, address`。如果 address 末尾已经包含邮编，不重复追加。
3. 有 POD 引用的记录不能删除，只能停用；停用后不出现在新 POD 的选择中，但旧 POD 仍能读取。
   没有被引用的记录可以删除，删除需要审计。
4. 修改记录不影响已保存的 POD，因为 POD revision 保存的是快照。
5. 权限：`pod.warehouse.read`、`pod.warehouse.manage`。ADMIN、OFFICE 拥有 manage；
   WAREHOUSE_MANAGER 拥有 read。以增量方式写入种子，不顺带授予其他权限。
6. 新增、修改、停用、删除都写审计（操作人、时间、前后值）。
7. 不要把模板中的 28 条记录做成 seed 或迁移数据。2026-12-10 用户决定：通过"一次性导入"
   功能导入，之后的增删改都手工维护。新的生产主机数据库为空，也用同一个导入功能。
8. 导入（`pod.warehouse.manage`）：
   - 上传 `.xlsx`（大小上限与现有上传一致），系统保存原始字节和 SHA-256，并检查 magic bytes；
     含宏的文件拒绝；
   - 读取名为 `Warehouse List` 的 sheet，表头 `Warehouse#`、`Address` 必须存在，否则返回
     `FC_IMPORT_SHEET_INVALID`；`POD Address`、`Postal Code` 两列是公式，忽略；
   - 邮编从 `Address` 末尾解析为加拿大邮编格式，解析不出时该行标记 `FC_POSTAL_CODE_INVALID`，
     不得猜测；
   - 先预览，再确认：每行显示 新增 / 与现有记录相同（跳过）/ 与现有记录冲突（不覆盖，需手工处理）/
     无效，并给出 stable code；
   - 确认后在一个事务中写入全部"新增"行；同一文件（SHA 相同）重复确认不会产生重复记录；
   - 导入批次（文件 SHA、操作人、时间、各类计数）和每条新增记录都写审计；
   - 导入结果和日志中只出现 FC 代码与计数（仓库地址是亚马逊公开的业务地址，可以显示在页面上）。

## 范围

- Prisma model 与迁移、NestJS module（CRUD、列表筛选：code/地址关键字、active）。
- Web 页面：放在 `POD` 菜单下的 "Warehouse List"，包含列表、搜索、新增、编辑、停用/启用、
  导入（上传 → 预览 → 确认 → 结果），以及空状态和错误状态。
- `POD` 菜单入口此时可以只包含 Warehouse List；在 `AMZ-POD-06` 中再加入 POD 列表与 composer。

## 非目标

- 导入只新增，不覆盖或删除现有记录；不做导出。
- 不做地址校验或地图服务。

## 验收标准

1. 编号 1–8 的业务规则均有 API 测试（unit + E2E），包括 RBAC 403 和审计记录。
   导入测试使用**合成**的 `Warehouse List` 工作簿，包含新增、相同、冲突、无效邮编、缺表头和重复确认等情况。
   另外在本地用真实模板跑一次导入预览，只在报告中记录计数（2026-12-10 规划时实测：28 行，其中 26 行地址末尾有邮编，2 行没有。这 2 行应标记
   `FC_POSTAL_CODE_INVALID`，由办公室导入后手工补录）。
2. Web 在 390、1366 宽度下可用；中英文切换时只显示一种语言。
3. 迁移在空库和已有数据的库上都能执行，无漂移。

## Strict i18n 硬门禁

- API 只返回 stable code（`FC_CODE_DUPLICATE`、`FC_POSTAL_CODE_INVALID`、`FC_IN_USE`、`FC_IMPORT_SHEET_INVALID`、
  `FC_IMPORT_CONFLICT` 等）、enum 和原始数据。
- Web 的所有可见文案（含 placeholder、aria、title、toast、空状态、确认对话框）同时进入
  `en.ts` 和 `zh.ts`；先在 `zh.ts` 查找已有译法。
- `code`、`address`、`postalCode` 是业务数据，不翻译。
- 运行 catalog parity / unmanaged-string 测试，以及本页的 locale-switch Playwright 检查。

## 测试命令

```bash
C="docker compose -f infra/docker/compose.local.yml"
$C up -d --build api web
$C exec -T api pnpm --filter api lint
$C exec -T api pnpm --filter api typecheck
$C exec -T api pnpm --filter api test --runInBand
$C exec -T api pnpm --filter api test:e2e --runInBand
$C exec -T web pnpm --filter web lint
$C exec -T web pnpm --filter web typecheck
$C exec -T web pnpm --filter web test
$C --profile e2e build e2e-web
$C --profile e2e run --rm -T e2e-web <新增的 warehouse-list spec> --project=chromium
```

## 终态规则

全部验收标准通过后可写为 `DONE`。Playwright 用例必须使用唯一前缀并精确清理数据。

## 完成记录（2026-12-10）

- 终态：`DONE`。外部待办：新生产主机代码更新后，办公室按报告"Operator step"在 `POD → Warehouse List` 一次性导入模板，
  并手工补录 1 条 `FC_POSTAL_CODE_INVALID` 记录。
- 迁移：`apps/api/prisma/migrations/20261211090000_fulfillment_center_warehouse_list/migration.sql`（3 张表、3 个 enum，
  增量授予 `pod.warehouse.read/manage`；不含任何仓库数据）。种子 `default-rbac.ts` 同步：ADMIN/OFFICE read+manage，
  WAREHOUSE_MANAGER read。
- API：`apps/api/src/fulfillment-centers/*`。规则集中在 `fulfillment-center-rules.ts`；删除被引用记录由数据库 RESTRICT 拒绝并返回
  `FC_IN_USE`（AMZ-POD-05 的外键必须用 `ON DELETE RESTRICT`）；审计表 `fulfillment_center_audit_events`（操作人、时间、前后值）。
- 导入：worker CLI `fc-warehouse-list-read` 只读取原始 `Warehouse#`/`Address`；API 负责规范化与分类（NEW/SAME/CONFLICT/INVALID），
  确认时在单事务内写入 NEW 行；同一 SHA 重复确认不新增。原始文件存 `storage/fulfillment-center-imports/<sha256>.xlsx`。
- Web：`POD` 菜单 → `/pod/warehouses`（列表、搜索、状态筛选、新增、编辑、停用/启用、删除确认、导入预览/确认/结果）。
- 真实模板预览：28 行，新增 27，`FC_POSTAL_CODE_INVALID` 1（规划记录的另一行用 NBSP 分隔邮编，按空白处理后可解析）。
- 测试（Docker）：worker 384 passed；API unit 57 suites / 465 passed，E2E 23 suites / 139 passed（含真实 PostgreSQL 的
  `fulfillment-centers.e2e-spec.ts`）；Web lint/typecheck 通过，test 305 passed；Playwright `pod-warehouse-list.spec.ts` 3 passed，
  `locale-switch.spec.ts` 1 passed；`scripts/verify-amz-pod-04-migration.sh` PASS。
- `migrate diff --exit-code` 仍为 2，是 AMZ-POD-03 已记录的 11 条旧漂移，无一涉及本 Task 对象。
- 报告：`docs/reports/amz-pod-04-warehouse-list-verification.md`。

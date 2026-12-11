# 执行 AMZ-POD-06：POD Composer, Print and Archive Web

## 优先级与执行状态

- 优先级：P1。
- Task-Status: DONE
- 前置任务：`AMZ-POD-05` DONE。
- 后续任务：`AMZ-POD-07`。
- 本 Task 交付 Web：`POD` 菜单下的 POD 列表（归档）、新建/编辑 composer、详情（revision 历史）、打印和作废。

## 必须读取

- `AGENTS.md`、`HANDOFF.md`、`CONTEXT.md`
- `docs/product/08-amazon-pod-delivery-order.md`（Workflow、User Stories）
- `.codex/skills/nextjs-pwa-ui/SKILL.md`
- `apps/web/src/lib/date-time.ts`（`parseOperationalDateTimeInput`，不得直接 `new Date("YYYY-MM-DDTHH:mm")`）
- `apps/web/src/lib/i18n/locales/{en,zh}.ts`
- `AMZ-POD-04` 的 Warehouse List 页面与 `AMZ-POD-05` 的 API contract

## 范围与交互要求

1. 菜单 `POD`（两种语言都显示 `POD`），子项包括 POD 列表和 Warehouse List。
2. 新建 POD：
   - 选择 FC（只列 active 记录，可按 code 搜索）；加入柜后锁定 FC，清空所有柜后才能更换；
   - 输入柜号后调用候选接口。成功时按柜分组显示所有行（默认全部勾选）；失败时把 stable code
     映射为本地化提示；
   - 每个柜显示 system / used / default 托盘数，托盘数输入框默认填 default，可以修改。
     修改后的值要有明显的"已人工调整"标识；
   - 每行显示 FBA、Ref#、cartons、weight 和勾选框，可编辑 Ref#、cartons、weight
     （FBA 缺失时也可以编辑），显示与 source 值的差异；
   - 行级警告：FBA 缺失、多个 FBA、Ref# 缺失、重量缺失，以及"已在 POD xxx 中"
     （提供跳转链接）；
   - ISA 输入框，预约时间使用 `datetime-local`；打印时间文本默认自动生成，可手动编辑，
     并可"恢复默认"；
   - 实时显示托盘合计、箱数合计和已勾选行数（只用于显示，保存时以服务端结果为准）；
   - 可以移除柜。
3. 保存后进入详情页：显示生成状态（排队、已生成、失败可重试）。已生成时显示"打印"按钮，
   打开 PDF 并在加载完成后调用浏览器打印对话框；同时显示"下载 PDF"和"下载 Excel"两个按钮。
   在 Excel 按钮旁说明：在 Excel 中的修改不会同步回系统。
4. 编辑：从当前 revision 预填，保存后生成新 revision；收到 `POD_REVISION_CONFLICT` 时提示刷新。
5. 列表与归档：按 POD number、FC、柜号、FBA、ISA、日期范围、状态筛选，分页；
   作废记录有明显标识。
6. 详情：显示 revision 历史，可下载任意 revision 的原始 PDF 或 Excel，可重打 PDF；显示审计事件；
   作废（必须填写原因，并二次确认）。
7. 根据权限隐藏或禁用操作；没有权限时直接访问 URL 显示 403 页面。
8. 每个柜最多约 100 行，长列表在 390 宽度下也能滚动和操作，不出现页面级横向溢出。

## 非目标

- 不做静默打印，不做"从装车任务生成 POD"，不做 `YEG2-2` 版式。

## 验收标准

1. Playwright：用真实 fixture 走完新建 → 加 2 个柜 → 取消勾选 1 行 → 修改托盘数 →
   保存 → 生成 → 打印按钮可用 → 编辑生成 revision 2 → 重打 revision 1 → 作废。
   中英文各跑一次。
2. 重复 FBA 警告与托盘默认值递减在 UI 中可见。
3. console error、pageerror、failed request、hydration warning、missing translation 均为 0。
4. 390、1366、1920 宽度，以及 light/dark 主题的截图逐张检查，没有混合语言、重叠或溢出。

## Strict i18n 硬门禁

- 所有可见文案（含 placeholder、aria、title、toast、空状态、确认对话框、error code 映射）
  同时进入 `en.ts` 和 `zh.ts`；先在 `zh.ts` 查找已有译法，例如柜号、目的仓、托盘、箱数。
- 切换语言后同一时刻只显示一种语言，没有双语拼接，也没有闪现另一种语言。
- 业务数据（FC code/地址、FBA、Ref#、柜号、ISA、打印时间文本）不翻译；PDF 保持英文。
- 运行 catalog parity / unmanaged-string 测试。

## 测试命令

```bash
C="docker compose -f infra/docker/compose.local.yml"
$C up -d --build web api
$C exec -T web pnpm --filter web lint
$C exec -T web pnpm --filter web typecheck
$C exec -T web pnpm --filter web test
$C --profile e2e build e2e-web
$C --profile e2e run --rm -T e2e-web <新增的 pod spec> --project=chromium
```

## 终态规则

全部自动化验收通过后可写为 `DONE`。实际打印机打印留到 `AMZ-POD-07`。

## 完成记录（2026-12-11）

- 终态：`DONE`。实际打印机打印按 Task 留到 `AMZ-POD-07`。
- 页面：`/pod`（POD 列表/归档，替代原来的重定向）、`/pod/new`、`/pod/[id]`、`/pod/[id]/edit`，下载 route
  `/pod/[id]/revisions/[n]/pdf|xlsx`；POD 子菜单（POD 列表 / 仓库列表）；无权限访问显示 403 页面。
- 规则集中在 `apps/web/src/components/pod/pod-flow.ts`（覆盖值判定、实时警告、显示用合计、保存 payload、
  idempotency key、校验 path 回映到行）。新增 176 个 `en.ts`/`zh.ts` key；`admin-labels.ts` 增加 `pod.document`
  资源与 `print`/`void` 动作。
- 打印：`POST …/print` 记录事件并返回 PDF，页面放进隐藏的同源 frame，加载后调用浏览器打印对话框；为此 Web CSP
  增加 `frame-src 'self' blob:`（只此一项）。浏览器没有内置 PDF 查看器时改为下载同一份 PDF 并提示。
- 测试（Docker）：web lint/typecheck 通过，web test 316/316；Playwright `pod-documents.spec.ts` 4 例（中英文完整流程、
  RBAC/403、390/1366/1920 × light/dark × en/zh 的 36 张截图矩阵）+ `pod-warehouse-list.spec.ts` 3 例全部通过，
  console/pageerror/failed request/hydration/missing translation 均为 0；回归 core-pages、brand-shell、locale-switch 通过；
  healthcheck 通过。运行后 POD 数据、文件和样本柜全部清理。
- 报告：`docs/reports/amz-pod-06-pod-composer-web-verification.md`。

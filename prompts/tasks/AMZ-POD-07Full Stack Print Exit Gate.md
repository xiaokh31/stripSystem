# 执行 AMZ-POD-07：Full Stack, I18n and Print Exit Gate

## 优先级与执行状态

- 优先级：P1。Amazon POD 线路的收口。
- Task-Status: CODE_COMPLETE_EXTERNAL_VERIFICATION_PENDING
- 前置任务：`AMZ-POD-06` DONE。
- 本 Task 不新增功能，只做全链路回归、安全、性能和视觉门禁，并组织办公室外部验收。
  发现缺陷时只做最小修复，并在报告中记录。

## 必须读取

- `AGENTS.md`、`HANDOFF.md`
- `docs/product/08-amazon-pod-delivery-order.md`
- `AMZ-POD-01` 至 `06` 的 Task 文件与验证报告
- `.codex/skills/qa-regression/SKILL.md`、`prompts/qa/review-current-diff.md`

## 范围

1. 全链路：从真实样本上传开始，经解析、回填（历史柜）、Warehouse List、POD 新建、
   多柜、部分勾选、托盘调整、保存、生成、打印、编辑、重打、作废，最终验证库存、柜状态和
   工资数据前后快照一致。
2. RBAC：五个角色逐一验证菜单、页面、API 的 200 或 403。
3. i18n：en/zh-CN 切换，无闪现、无双语；catalog parity；PDF 始终为英文。
4. 视觉：PDF→PNG（1 页、恰好满页、跨页、多页），与 `YEG2-1.pdf` 版式比对；
   Web 在 390/768/1366/1920 宽度、light/dark、200% 缩放下逐张检查。
5. 安全：storage containment、下载鉴权、不暴露路径、输入长度上限、idempotency 与并发冲突。
6. 性能：一份 POD 含 10 个柜、300 行时，保存与生成在可接受时间内完成，并记录实测时间。
7. 迁移：在空库和已有数据的库上都能执行，无漂移。
8. 写 `docs/reports/amz-pod-07-exit-gate.md`，报告中不出现真实 FBA、ISA 或柜号。
9. 更新 `docs/runbooks/warehouse-operator-manual.md`，加入"制作 Amazon POD"一节。

## 外部验收（只能由办公室完成）

- 用真实业务数据生成 POD，在办公室打印机上以 US Letter 实际打印，核对版式、条码可扫、
  内容与原来手工制作的 POD 一致。
- 用 Microsoft Excel 打开导出的 Excel：没有修复或外部链接提示；修改箱数后合计更新；
  从 Excel 打印的版式可以接受。
- 在生产主机用模板执行一次 Warehouse List 导入并抽查。
- 生产主机执行 `AMZ-POD-03` 的历史回填并抽查。
- 业务负责人签字确认。

## 测试命令

```bash
C="docker compose -f infra/docker/compose.local.yml"
$C up -d --build api web worker-python
$C exec -T api pnpm --filter api lint
$C exec -T api pnpm --filter api typecheck
$C exec -T api pnpm --filter api test --runInBand
$C exec -T api pnpm --filter api test:e2e --runInBand
$C exec -T web pnpm --filter web lint
$C exec -T web pnpm --filter web typecheck
$C exec -T web pnpm --filter web test
$C exec -T worker-python uv run pytest
$C --profile e2e build e2e-web
$C --profile e2e run --rm -T e2e-web <pod 相关 spec> --project=chromium
scripts/healthcheck.sh
```

## Strict i18n 硬门禁

同 `AMZ-POD-04`、`AMZ-POD-06`。本 Task 如需新增文案，必须同时进入 `en.ts` 和 `zh.ts`。

## 终态规则

自动化门禁全部通过、外部验收未完成时，状态最多为 `CODE_COMPLETE_EXTERNAL_VERIFICATION_PENDING`；
办公室实际打印并签字后才能写为 `DONE`。

## 完成记录（2026-12-11）

- 终态：`CODE_COMPLETE_EXTERNAL_VERIFICATION_PENDING`。自动化门禁全部通过；办公室 US Letter 实际打印与扫码、
  Microsoft Excel、生产主机 Warehouse List 导入与 AMZ-POD-03 回填、业务签字仍为外部验收。
- 新增 `apps/api/test/pod-exit-gate.e2e-spec.ts`（9 例）：10 份真实样本衍生柜（只换柜号）→ 历史柜回填 →
  1 份 10 柜 / 300 行 POD（部分勾选、托盘覆盖）→ 生成 → 打印 → revision 2 → 重打 → 作废；前后快照一致；
  五角色 × 14 个路由矩阵；storage containment（外部路径、相对逃逸、符号链接替换）、无路径泄露、长度上限、
  并发 idempotency 与并发编辑冲突；性能计时。
- 扩展 `apps/web/e2e/pod-documents.spec.ts`：五角色菜单/页面/操作、无 JS 首屏单语言（无闪现）、200% 缩放、
  布局矩阵增加 768 px（共 60 张截图逐张检查）。
- 最小修复：`/pod/warehouses` 无权限时改为统一的 POD 403 页面（原为页内提示，无数据泄露）。
- 实测（本地 Docker）：保存 10 柜 / 300 行 0.49–0.55 s，同步生成 PDF+Excel 7.7–8.2 s，候选每柜 23–72 ms。
- 测试：API lint/typecheck 通过，unit 514，E2E 26 suites / 162；web lint/typecheck 通过，test 316；worker 384；
  Playwright POD 9/9；`render-amz-pod-02-visual.sh` PASS；`verify-amz-pod-05-migration.sh` PASS；healthcheck 通过。
  `migrate diff` 仍为 11 条旧漂移，0 条涉及 POD。
- 手册：`docs/runbooks/warehouse-operator-manual.md` 新增 "Making An Amazon POD (制作 Amazon POD)"。
- 报告：`docs/reports/amz-pod-07-exit-gate.md`。

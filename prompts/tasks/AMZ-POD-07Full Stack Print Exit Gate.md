# 执行 AMZ-POD-07：Full Stack, I18n and Print Exit Gate

## 优先级与执行状态

- 优先级：P1。Amazon POD 线路的收口。
- Task-Status: OPEN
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

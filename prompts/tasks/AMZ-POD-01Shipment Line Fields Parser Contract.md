# 执行 AMZ-POD-01：Shipment Line Fields Parser Contract

## 优先级与执行状态

- 优先级：P1。Amazon POD 线路的 Phase 0 第一步。
- Task-Status: OPEN
- 前置任务：无。
- 后续任务：`AMZ-POD-02`（可并行规划，但按编号顺序执行）。
- 本 Task 只改 Worker 解析器与 parsed JSON contract，不做数据库、API 或 Web。

## 背景

Amazon POD 需要每一条明细的 FBA Shipment ID、Ref# 和重量。目前：

- `unloading_plan_cn.py` 已按别名识别 `fbaNo`、`poNumber`、`weight`，但并非所有真实
  版式都覆盖，例如 `Kgs总毛重`、`PO Number`、`FBA ID`。`客户单号` 被当作 FBA，在部分版式中
  可能并不是 FBA。
- `bestar_receiving.py` 和已批准的 parser profile（`parser_profiles/`）没有输出这些字段。
- 真实清单里存在一格多个 FBA（逗号分隔）、`/` 占位、FBA 后附中文备注等情况。

## 必须读取

- `AGENTS.md`、`HANDOFF.md`、`CONTEXT.md`
- `docs/product/08-amazon-pod-delivery-order.md`
- `docs/product/04-adaptive-parser-profiles.md`、`docs/adr/0004-approved-parser-profiles.md`
- `.codex/skills/unloading-excel-parser/SKILL.md`、`.codex/skills/bestar-domain/SKILL.md`
- `.agents/skills/tdd/SKILL.md`
- `apps/worker-python/src/worker_python/parser/{detector,unloading_plan_cn,bestar_receiving}.py`
- `apps/worker-python/src/worker_python/parser_profiles/`
- `samples/unloading-plans/*.xlsx`（真实样本，只读）

## 范围

1. 以真实样本为准，逐个版式列出 FBA、Ref#、重量所在列，形成一张 alias 表，写进 parser
   测试的 fixture 说明。不允许凭猜测添加别名。
2. 在 parsed line 中输出规范字段 `fbaShipmentId`、`referenceNo`、`weightKg`，保留原有
   `fbaNo` / `poNumber` / `weight` 字段的兼容性，或在同一 Task 内同步所有消费方。
3. FBA 规范化：去首尾空白并转大写；只接受 `FBA` + 字母数字的形式。规则如下：
   - 一格中有多个 FBA 时，原样保留文本，并给出 warning `FBA_MULTIPLE_IN_CELL`；
   - 值为 `/`、`-` 或空时视为缺失，给出 warning `FBA_MISSING`；
   - FBA 后附带其他文字时，提取 FBA，并给出 warning `FBA_TEXT_TRIMMED`，原文保留在 raw。
   
   只有目的仓为 Fulfillment Center 代码的行才产生 FBA 缺失 warning，私人地址和快递行不产生。
4. Ref# 与重量缺失时分别给出 warning `REFERENCE_MISSING`、`WEIGHT_MISSING`，限定条件同上。
   重量非数字时给出 warning，不得静默变成 0。
5. `bestar_receiving` 版式如果确实没有这些列，输出 `null` 且不产生噪声 warning；
   在测试中证明这一点。
6. Parser profile 的字段映射可以声明这三个可选字段。未声明时输出 `null`，旧 profile
   版本的行为保持不变（版本不可变）。
7. 每个 warning 用 stable code + row number + field key，不含中文或英文句子。

## 非目标

- 不改 `ContainerLine` schema，不做回填（见 `AMZ-POD-03`）。
- 不改托盘计算、拆柜报告和面单。
- 不把多个 FBA 拆成多行；是否拆分由办公室在 POD 中处理。

## 修改前必须建立的红灯

用至少 3 种真实版式（含 `Reference ID`/`重量` 版、`FBA NO.`/`PO#` 版、`运单号/客户单号/实际重量(KG)`
版）写 parser 测试，断言 `fbaShipmentId`、`referenceNo`、`weightKg` 的期望值。修改前这些
测试应当失败。测试代码与报告中只写行号、计数和 hash，不写真实 FBA 号。

## 验收标准

1. 全部 `samples/unloading-plans` 真实样本的解析结果中，目的仓为 FC 代码的行的 FBA 覆盖率
   等于样本中实际有 FBA 的行数。测试中给出每个文件的计数。
2. 多 FBA、占位符、附加文字三类异常各有测试，warning code 正确。
3. 原有 destination/cartons/volume 的解析结果和 warning 不变（回归测试全绿）。
4. Parsed JSON 的 schema/contract 文档已更新。

## Strict i18n 硬门禁

- Worker 只输出 stable code、field key、行号和原始值，不输出 UI 句子。
- 本 Task 不新增 Web 文案。如果 Web 已有 parser warning 展示，新 code 必须同时加入
  `en.ts`、`zh.ts` 的映射，并运行 catalog parity 测试。

## 测试命令

```bash
C="docker compose -f infra/docker/compose.local.yml"
$C up -d --build worker-python
$C exec -T worker-python uv run pytest tests/unit -q -k "parser or unloading_plan or receiving or profile"
$C exec -T worker-python uv run pytest
```

## 终态规则

只有全部验收标准都通过时，才能把状态写为 `DONE`。完成后更新本文件状态、任务索引、
完成度报告和 `HANDOFF.md`。

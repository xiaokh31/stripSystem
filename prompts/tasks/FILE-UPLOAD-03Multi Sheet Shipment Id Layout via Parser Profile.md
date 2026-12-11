# 执行 FILE-UPLOAD-03：Multi-Sheet Shipment Id Layout via Parser Profile

## 优先级与执行状态

- 优先级：P1。
- Task-Status: CODE_COMPLETE_EXTERNAL_VERIFICATION_PENDING
- 2026-12-11 代码完成：自动化验收全部通过，见 `docs/reports/file-upload-03-multi-sheet-consolidated-verification.md`。
  外部待办：办公室用真实账号完成 learning case → 批准；向客户确认两个 sheet 底部 PCS 合计与明细不一致；
  生产按 `docs/runbooks/consolidated-container-marker.md` 先 dry-run 再决定是否补标记。
- 前置任务：`FILE-UPLOAD-02` DONE（`.xls` 已经可以上传、检测并进入 learning case）。
- 本 Task 让 `ECMU6316061B.xls` 这一类版式能够正确导入，包括拆柜报告、托盘计算和 Amazon POD 所需字段。

## 真实样本的版式（规划时只读确认，不含业务值）

- 一个柜的数据分在 2 个 sheet 中（`EAST`、`WEST`）。两个 sheet 的表头相同：
  - 第 1 行：`CONTAINERS` + 柜号。文件名带后缀 `B`，表内柜号没有这个后缀。
  - 第 2 行表头：`JOB NO.`、`METHOD`、`Address`（实际是目的仓代码或"私人地址"）、`Shipment Id`（FBA）、
    `Reference Id`、`PCS`（箱数）、`GW`（毛重 kg）、`VOL`（CBM）、`PLT`（几乎为空）、`Label color`。
- 有大量空行（EAST sheet 约 130 行）。最后一行是**没有文字标签**的合计行，只有箱数、重量和体积的数字。
- 有异常值：Ref# 为 `PO后补`、`1,2`，以及长度异常的 Shipment Id。

## 必须读取

- `AGENTS.md`、`HANDOFF.md`、`CONTEXT.md`
- `docs/product/04-adaptive-parser-profiles.md`、`docs/adr/0004-approved-parser-profiles.md`
- `prompts/tasks/PARSER-PROFILE-02…`、`PARSER-PROFILE-04…`（mapping 引擎与办公室 mapping 向导）
- `prompts/tasks/AMZ-POD-01Shipment Line Fields Parser Contract.md`（shipment 字段与 warning code）
- `.codex/skills/unloading-excel-parser/SKILL.md`、`.codex/skills/bestar-domain/SKILL.md`
- `apps/worker-python/src/worker_python/parser/unloading_plan_cn.py`（`_extract_container_no`）、`bestar_receiving.py`
- `apps/api/src/imports/imports.service.ts`（worker 收到的文件名是否为原始文件名）
- `apps/worker-python/src/worker_python/parser_profiles/mapping.py`（当前一个 mapping 只对应一个 sheet，
  见 `MAPPING_SHEET_NOT_FOUND`）

## 方案决定

- 按 ADR 0004 的做法，这个新客户版式通过**已批准的 parser profile** 支持，不在内置 parser 中加入
  `Address`、`PCS`、`GW` 这类通用别名，以免误伤其他版式。
- 当前 profile 合同一次只映射一个 sheet，无法表达"一个柜分在多个 sheet"。本 Task 新增
  profile 合同版本，支持**多个 sheet 使用同一份列映射，按 sheet 顺序拼接**：
  - 可以写明 sheet 名单，也可以用"所有可见 sheet"规则；
  - 每个 sheet 的表头必须与映射一致，否则返回 `MAPPING_SHEET_HEADER_MISMATCH`，不得跳过该 sheet 继续；
  - 柜号可以从固定单元格读取，而且各 sheet 读出的柜号必须相同，否则返回 `MAPPING_CONTAINER_CONFLICT`。
  
  旧合同版本的 profile 行为不变，因为 profile 版本不可变。
- 合计行识别：增加"无标签合计行"规则。如果某行只有箱数、重量、体积等数字列有值，标识列都为空，
  并且这些数字等于上面明细行的合计，就跳过这一行并记录核对结果。合计对不上时报告 warning，不得静默丢弃。
- 空行跳过；`私人地址` 按现有规则处理为非 FC 目的地。
- 柜号和拼柜标记按下面"柜号与拼柜标记规则"处理（2026-12-11 业务已确认）。

## 柜号与拼柜标记规则（2026-12-11 业务确认，适用于全部 parser）

业务说明：文件名中柜号末尾的 `B`（例如 `ECMU6316061B`）只是一个**拼柜标记**。它表示这批货来自美国陆运：
原海柜已在美国卸下一部分，剩余的货装进 53 尺柜运到加拿大，并和其他柜的货拼在一起。
`ECMU6316061B` 和表内写的 `ECMU6316061` 是**同一个柜**，表内只是没有加 `B`。

1. 系统柜号一律存**不带 `B` 的 11 位柜号**（例如 `ECMU6316061`）。`B` 不属于柜号本身。
2. 拼柜判断：文件名或表内柜号在 11 位柜号后面紧跟 `B` 时，该柜标记为**拼柜**（consolidated）。
   - 两处都没有 `B` 时，不是拼柜；
   - 表内与文件名的 11 位柜号不同时，保持表内优先，并给出 warning `CONTAINER_NO_FILENAME_MISMATCH`；
   - 11 位柜号后面跟的是 `B` 以外的字母时，不去掉这个字母，也不判为拼柜，给出 warning `CONTAINER_NO_SUFFIX_UNKNOWN`，
     由办公室处理。不得猜测其他字母的含义。
3. 用一个共享函数实现规则 1–2，内置 parser（`unloading_plan_cn._extract_container_no`、`bestar_receiving`）和
   parser profile（包括本 Task 新增的多 sheet 合同）都调用它，不能每个 parser 各写一份。Parsed JSON 输出
   `containerNo`（不带 `B`）和 `consolidated`（布尔值），以及判断来源 `consolidatedSource`（`filename` 或 `content`）。
4. 文件名指用户上传时的原始文件名（`FILE-UPLOAD-01` 规范化后的值），不是 storage 中按 SHA 命名的文件名。
   要用测试证明 worker 拿到的是原始文件名。
5. 持久化：`Container` 新增拼柜标记字段（例如 `is_consolidated` boolean，默认 false），写 forward-only 迁移。
   导入、重新解析、parser profile 路径都要写入这个字段。
6. 显示：柜列表和柜详情页显示"拼柜"标签，并可以按拼柜筛选。本 Task 不改变任何计算，包括托盘计算、
   工资分类和工资计算；工资分类（Container Pay Classification）仍由办公室人工设置。
7. 重复柜号：如果系统中已有同一个 11 位柜号，按现有的重复柜号处理流程执行，不因为 `B` 而另建一个柜。
8. 历史数据：已经导入、系统柜号带 `B` 的柜（已知有 `ZCSU9025988B`）**不自动改名**，因为柜号关联着已打印的
   托盘 QR、面单、装车和工资记录。本 Task 提供：
   - 一个只读的检查命令，列出系统柜号末尾带 `B` 的柜（只输出柜号和计数）；
   - 对这些柜，在不改柜号的前提下，可以把拼柜标记补成 true。要在 runbook 中写明步骤，并默认 dry-run。
   
   是否把它们改成不带 `B` 的柜号，由办公室另行决定；需要时另开 Task，不在本 Task 中执行。
9. 测试中依赖 `ZCSU9025988B` 柜号的现有 fixture（例如工资结算测试）：
   - 这类测试如果直接构造数据库记录，保持不变；
   - 如果通过重新解析样本得到柜号，按新规则改为期望 `ZCSU9025988` + 拼柜标记，并在报告中逐个列出。

## 业务规则

1. 每条明细都要有目的仓、箱数和体积，缺失时按现有规则给出 warning 或 error。零体积规则不变。
2. Shipment Id → `fbaShipmentId`，Reference Id → `referenceNo`，GW → `weightKg`。
   `PO后补` 这类占位值视为缺失，给出 `REFERENCE_MISSING`；`1,2` 这类值保留原文，并给出 warning。
3. `PLT` 列不作为托盘数来源。托盘数仍按托盘计算规则得出，因为该列在样本中几乎为空。
4. 首次使用这个 profile 必须经过授权人员批准；批准后要累计 3 份不同 SHA 的文件验收通过，
   才能进入 trusted auto-parse，ADR 0004 的流程不变。

## 验收标准

1. 用真实样本完成 learning case → mapping → 预览 → 批准，导入结果如下：
   - 明细行数等于两个 sheet 的非空明细行数之和；
   - 箱数、重量、体积的合计等于两个 sheet 底部合计行之和；
   - 目的仓分布与原文件一致；
   - 测试与报告中只记录计数。
2. 拆柜报告、托盘计算、面单生成，以及 Amazon POD 候选行查询，都能使用这个柜的数据。
3. 多 sheet 表头不一致、柜号冲突、合计对不上，这三类负向用例都有测试，使用标注为合成的 fixture。
3a. 柜号与拼柜标记：
   - 用真实样本证明，`ECMU6316061B.xls` 导入后系统柜号为 `ECMU6316061`，拼柜标记为 true，来源为 `filename`；
   - 现有不带 `B` 的样本柜号不变，拼柜标记为 false；`ZCSU9025988B` 的样本重新解析后为 `ZCSU9025988` + 拼柜；
   - 表内带 `B`、两处 11 位柜号不同、`B` 以外的字母这三种情况，用合成 fixture 测试；
   - 历史检查命令有测试，dry-run 不修改任何数据；
   - 柜列表和详情页的"拼柜"标签与筛选有 Web 测试，中英文各一次。
4. 旧版本 profile 合同和现有内置 parser 的回归测试全部通过。
5. 如果 mapping 向导的 Web 页面需要新增"多个 sheet"的配置项，要同时完成中英文文案并跑 locale 检查。

## 待决问题

- Amazon POD、拆柜报告和面单上印的都是系统柜号（不带 `B`）。如果办公室希望在纸面上也标出"拼柜"，
  另开 Task。
- 已有的 `ZCSU9025988B` 等历史柜是否改成不带 `B` 的柜号，由办公室另行决定（见规则 8）。

## Strict i18n 硬门禁

- Worker/API 只返回 stable code（`CONTAINER_NO_FILENAME_MISMATCH`、`CONTAINER_NO_SUFFIX_UNKNOWN`、
  `MAPPING_SHEET_HEADER_MISMATCH`、`MAPPING_CONTAINER_CONFLICT`、
  `SUMMARY_ROW_TOTAL_MISMATCH` 等）。
- 新增的 Web 文案（包括"拼柜"标签、筛选项、tooltip）同时进入 `en.ts` 和 `zh.ts`；先在 `zh.ts` 中查找"拼柜"
  是否已有译法，英文暂用 `Consolidated`。运行 catalog parity 测试和 locale-switch 检查。

## 测试命令

```bash
C="docker compose -f infra/docker/compose.local.yml"
$C up -d --build api web worker-python
$C exec -T worker-python uv run pytest tests/unit -q -k "profile or mapping or summary"
$C exec -T worker-python uv run pytest
$C exec -T api pnpm --filter api test --runInBand
$C exec -T api pnpm --filter api test:e2e --runInBand
$C exec -T web pnpm --filter web test
```

## 终态规则

仓库实现和自动化验收通过后，如果办公室尚未确认实际导入结果，状态最多写为
`CODE_COMPLETE_EXTERNAL_VERIFICATION_PENDING`。

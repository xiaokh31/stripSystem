---
name: bestar-plan
description: Turn a new business requirement or a batch of field feedback into a product plan and executable Task files under prompts/tasks for the Bestar stripSystem repo, following the product-planning agent standard (i18n hard gate, acceptance criteria, tests). Use when the user describes a new feature, a change request, or several issues found on site (需求 / 新功能 / 现场反馈 / 帮我拆任务). Does not write production code.
argument-hint: "<需求描述，或需求笔记的文件路径>"
---

# 需求 → 策划 → Task 文件

需求：`$ARGUMENTS`

本 skill 只做规划，不写业务代码，不做 migration。

## 1. 读取

- `prompts/agents/product-planning-agent.md`（角色、约束、Planning Output Standard、Task 文件必含项）
- `CONTEXT.md`（使用已有术语；新术语要补进去）
- 相关的 `docs/product/*.md`、`docs/adr/*.md`
- `prompts/tasks/OPEN-FUNCTIONS-20260707Task Index.md`：确认需求是否已有 Task、是否与在途 Task 冲突
- 读取相关代码，确认现状。不要凭 Task 标题判断功能有没有做。

## 2. 澄清

- 把需求拆成：事实、假设、待决问题。
- 只有无法从代码、样本和文档推断的业务决定才问用户，一次最多 4 个问题，用 AskUserQuestion 给出选项和推荐项。
- 涉及文件格式（Excel、PDF、打印）时，先确认有没有真实或脱敏样本。没有样本就把"取得样本"列为第一个 Task 的前置条件，不允许用自造模板开工。
- 现场反馈有多条时，先按根因归组，不要一条问题对应一个 Task。

## 3. 写策划

- 大功能：新建 `docs/product/NN-<slug>.md`，章节按 Planning Output Standard（问题、角色、流程、规则、数据概念、阶段、验收、测试、i18n、待决问题、非目标）。
- 现场回归或小改动：可以直接写进 Task 文件的"用户报告与已确认现象"和"业务规则"两节。
- 架构决策：新增 `docs/adr/NNNN-<slug>.md`。

## 4. 拆 Task

- 每个 Task 单独成一个文件：`prompts/tasks/<前缀>-NN<英文标题>.md`，编号顺序就是执行顺序。
- 必含内容：`# 执行 <Task ID>：<标题>`、优先级与 `Task-Status`、前置 Task、必须读取（文件和 skill）、范围与非目标、业务规则、**i18n 硬门禁**、修改前必须建立的红灯（回归类）、验收标准（编号）、测试命令（Docker 内的写法）、终态规则。
- 格式参照最近的同类 Task，例如 `prompts/tasks/WAGE-HOURS-09*.md`。
- 在 `.gitignore` 为新文件加 `!prompts/tasks/<前缀>*.md` 白名单（已有同前缀白名单时不用加）。新 doc 同样处理。

## 5. 同步与收尾

- 更新任务索引（结论段，加一条带日期的条目）。完成度报告的新增行以项目惯例为准。
- 运行 `/bestar-handoff`：Source 写 `claude-code product planning`，记录新增的 Task 和待决问题。
- 最终回复：策划摘要、新文件列表、待决问题，以及第一个要执行的 Task（只写名称，不执行）。

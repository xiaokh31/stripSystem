---
name: bestar-task
description: Execute exactly one Bestar Task file from prompts/tasks interactively in Claude Code, following the business-logic agent rules, Docker-only verification and truthful terminal states. Use when the user asks to 执行 / 做 / 实现 a specific Task ID or Task file.
argument-hint: "<Task ID 或 prompts/tasks/ 下的文件路径>"
---

# 交互式执行一个 Bestar Task

目标：`$ARGUMENTS`

一次只执行这一个 Task，不自动进入下一个。

## 0. 准入

- 解析出唯一的 Task 文件。匹配到多个或一个都没有时，列出候选并询问用户。
- 文件含 `Task-Status: ARCHIVED` 时拒绝执行，并说明恢复需要产品批准，以及同步更新索引和完成度报告。
- `Task-Status: SUPERSEDED_BY_...` 时不执行，告诉用户应执行哪个后续 Task（以文件开头的说明为准）。
- `Task-Status: ON_HOLD` 时不执行：这是产品挂起，不是待办。说明挂起原因（以文件开头的说明为准），恢复需要产品重新决定，并同步索引和完成度报告。
- `Task-Status: DONE` 时，先问用户是要做回归复跑，还是看错了 Task。
- 按 `/bestar-start` 的步骤核对交接和工作区。已有改动一律保留，并在其基础上继续。

## 1. 读取

- `prompts/agents/business-logic-agent.md`：遵守"职责""工作约束""持续执行标准""终态与输出"四节。
  "启动方式"一节和 supervisor JSON 只适用于 Codex，忽略即可。
- 完整读取 Task 文件，并读完"必须读取"中列出的全部文件。
  skill 路径按 CLAUDE.md 第 4 节对照；`document-skills:xlsx` 使用 `anthropic-skills:xlsx`。
- `CONTEXT.md` 中与本 Task 相关的术语。

## 2. 开工前声明（AGENTS.md 要求）

用简短列表写出三项：可能改动的文件、验收标准（照抄 Task 原文的编号）、计划新增或运行的测试。
声明后直接开始；只有遇到无法从代码、Task 和文档推断的业务决定时，才停下来问用户。

## 3. 实现

- Task 要求先建立红灯时，先写出能复现问题的失败测试，并确认它确实失败。
- 改动只限本 Task 及直接相关的文件。小步修改，保持 diff 可读。
- 只用真实 fixture；构造的数据只覆盖边界逻辑。
- 新增的可见文案同时写入 `apps/web/src/lib/i18n/locales/en.ts` 和 `zh.ts`。
  API 只返回 stable code、enum 或 `labelKey`。
- Schema 变更必须附带 forward-only migration（做法见 CLAUDE.md 第 5 节）。

## 4. 验证

按 `/bestar-check` 的流程：先重建受影响的服务，再在容器内运行 lint、typecheck、test，以及 Task 指定的 E2E 或视觉门禁。
失败时诊断后再修；对同一个技术失败，至少尝试三种实质不同的恢复办法之后，才可以判定 `BLOCKED`。

## 5. 文档同步

按 Task 的要求更新：
- Task 文件的 `Task-Status`
- `prompts/tasks/OPEN-FUNCTIONS-20260707Task Index.md`
- `docs/reports/project-completion-status.html`
- 专项验证报告

新建的 doc 或 Task 文件，要在 `.gitignore` 加 `!路径` 白名单。

## 6. 终态

只能是以下三种之一，并且如实填写：
- `DONE`：实现、自动化验证、验收标准和文档全部完成。
- `CODE_COMPLETE_EXTERNAL_VERIFICATION_PENDING`：只剩真实设备、Microsoft Excel、目标主机、Cloudflare 控制台、业务签字或尚未提供的样本。逐条列出外部步骤。
- `BLOCKED`：缺少不可推断的业务决定或凭据，或者继续下去会触发生产、破坏性或对外发布的操作。

还有可以自动完成的工作时，不要停下来汇报"进行中"。最后运行 `/bestar-handoff`。

## 最终回复

依次给出：Task ID 和终态、实现的行为、改动文件、实际运行过的测试及结果、限制和外部验收步骤、手工验证步骤、`HANDOFF.md` 已更新、下一个 Task 的名称（不执行）。
不要 commit，除非用户明确要求。

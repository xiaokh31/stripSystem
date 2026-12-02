---
name: bestar-handoff
description: Update the repository-root HANDOFF.md for the next agent before any final response, pause or context switch in the Bestar stripSystem repo, including read-only planning, review and diagnosis sessions. Use when wrapping up, when the user says 交接 / 收尾 / handoff, or right before the final answer of a task.
---

# 更新 HANDOFF.md

规范的唯一来源是 `.codex/skills/bestar-handoff/SKILL.md`，先读它。本文件只说明 Claude Code 中怎么落地。

## 步骤

1. 采集：`git rev-parse --short HEAD`、`git status --short`、`date -u +%Y-%m-%dT%H:%M:%SZ`。
2. 判断 active Task：
   - 本会话执行或推进了某个 Task：它就是 active Task，状态写真实终态。
   - 本会话只做了与在途 Task 无关的工作（文档、诊断、规划）：保留原 active Task 的状态、剩余工作、外部验收、下一步和坑，只更新元数据，并在"已完成"中加一个本会话的小节，不要清掉原 Task 的信息。
3. 用 Edit 修改 `HANDOFF.md`，保留现有章节结构：
   交接元数据 / 现在在做什么 / 已完成（Changed files、Tests actually run）/ 卡在哪里（Remaining implementation、External verification、Blockers 分开写）/ 下一步 / 不要再踩的坑 / 新会话启动清单 / 权威参考。
   - 元数据：`Source: claude-code <会话类型>`、`Session: not supervised`、真实的 Git HEAD、工作区状态。
   - "Tests actually run" 只写本会话真正跑过的命令和结果；没跑测试就写"未运行，原因：…"。
   - "下一步" 只写一个动作，并写出前置条件。
   - 没有本会话特有的坑，就明确写"无新增"，不要编造。
4. 运行 `git diff --check`。

## 禁止

- 不写密码、token、Cookie、`.env` 内容、真实域名或私有 IP、员工姓名、打卡明细、客户数据。
- 不声称没跑过的测试，也不声称看过没看过的视觉或设备结果。
- 不另建"最新交接"文件，不粘贴长日志、长 diff 或报告全文，只给路径。
- 不把归档 Task 写成下一步。

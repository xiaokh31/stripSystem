---
name: bestar-start
description: Start or resume a session in the Bestar stripSystem repo. Use at the beginning of every session, and whenever the user says 继续 / 接着做 / resume / 看看现在到哪了. Reconciles HANDOFF.md with git state and the Task index before any edit.
argument-hint: "[可选：Task ID 或 Task 文件路径]"
---

# Bestar 会话开场

只做核对和汇报，不修改文件。目标参数：`$ARGUMENTS`（可能为空）。

## 步骤

1. 采集事实，以下命令并行运行：
   - `git status --short`
   - `git log --oneline -8`
   - `git diff --stat`
2. 拿 `HANDOFF.md`（已经通过 CLAUDE.md 载入）的元数据（Git HEAD、Worktree、Changed files）与上一步结果对照，
   给出判定：
   - **current**：HEAD 和工作区都与交接一致；
   - **stale**：交接中的改动已经提交，或者 HEAD 已前进，但内容没有矛盾；
   - **inconsistent**：工作区中有交接没有记录的改动，或者交接与 Task 状态互相矛盾。
3. 确定目标 Task：
   - 有参数时，用 `ls prompts/tasks | grep -i '<ID>'` 解析出唯一文件；
   - 没有参数时，使用 `HANDOFF.md` 中的 active Task。
   - 读取 Task 文件开头的"优先级与执行状态"段，用 `grep -n 'Task-Status' <file>` 确认状态。
   - 用 `grep -n '<Task ID>' "prompts/tasks/OPEN-FUNCTIONS-20260707Task Index.md"` 查看索引结论。
4. 如果 Task 含 `Task-Status: ARCHIVED`，明确说明它不可执行，然后停止。
5. 列出该 Task"必须读取"一节中的文件，并标出本机缺失的（部分 docs 和 samples 被 gitignore，可能不存在）。

## 输出（不超过 15 行）

- 交接判定，以及一句理由
- 目标 Task / 当前状态
- 未提交改动（文件列表；没有则写"干净"）
- 剩余实现 / 外部验收 / blockers，三类分开写
- 建议的唯一下一步
- 开工前要读的文件（缺失的单独标出）

最后问用户：按建议继续，还是换一个目标。用户已经明确给出要做的事时，不必再问，直接继续。

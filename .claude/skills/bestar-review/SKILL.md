---
name: bestar-review
description: QA review of the current uncommitted diff in the Bestar stripSystem repo against AGENTS.md, the active Task and warehouse domain rules, ending with a Can-commit verdict. Use before the user commits, or when they ask to review / 检查改动 / 能不能提交.
argument-hint: "[可选：Task ID]"
---

# 提交前 QA Review

只读审查。用户没有要求修复时，不改代码。Task 参数：`$ARGUMENTS`（为空时使用 `HANDOFF.md` 中的 active Task）。

## 读取

- `prompts/qa/review-current-diff.md`（审查清单的主来源）
- `.codex/skills/qa-regression/SKILL.md`、`.codex/skills/bestar-domain/SKILL.md`
- 当前 Task 文件的范围、非目标和验收标准
- `git status --short`、`git diff`，以及未跟踪的新文件

## 检查项

先逐条检查 `review-current-diff.md` 中的 10 项，再加上本项目的高频问题：

1. **范围**：有没有超出 Task，或改了无关文件。
2. **i18n**：API 有没有返回 UI 句子；新文案是否在 `en.ts` 和 `zh.ts` 里都有；有没有双语拼接或硬编码文案。
3. **数据安全**：原始上传是否保留；SHA-256 去重；生成物 current slot 替换，失败时不覆盖；pallet event 只插入；重复扫码幂等；库存来自后端。
4. **异常**：parser 或 worker 的错误有没有被静默吞掉；warning 和 error 有没有带上。
5. **Schema**：改了 `schema.prisma` 就必须有新的 migration；不能修改已有的 migration。
6. **Docker-only**：有没有引入宿主机命令、宿主机 `node_modules`，或把测试环境变量写进 `.env`。
7. **敏感信息**：diff、日志、报告和 `HANDOFF.md` 中有没有密钥、真实域名或私有 IP、员工姓名或打卡明细、客户数据。
8. **.gitignore 白名单**：需要跟踪的新 doc 或 Task 有没有加 `!路径`；有没有误把 `storage/`、`samples/` 中的真实数据加进 Git。
9. **测试**：新增的行为有没有测试；测试用的是不是真实 fixture；声称跑过的测试是否确实能运行。
10. **文档同步**：Task 状态、任务索引、完成度报告、验证报告和 `HANDOFF.md` 是否与实际一致。

## 输出

按以下顺序：

- Blockers
- Major issues
- Minor issues
- Required fixes
- Suggested tests
- **Can commit: Yes / No**

每个问题都要写出 `file:line`，并说明会造成什么后果。没有问题的类别写"无"。

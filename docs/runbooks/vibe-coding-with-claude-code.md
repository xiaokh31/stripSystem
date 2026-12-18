# 用 Claude Code 驱动 Bestar 拆柜系统开发（Vibe Coding 指南）

本文写给项目负责人：怎样用自然语言让 Claude Code 在这个仓库里安全、高效地干活。
AI 读取的规则在根目录 `CLAUDE.md`，本文不重复那些规则，只讲人怎么用。

## 1. 三条底线

1. **一次会话，一个目标。** 只做一个 Task、一次诊断、一次需求规划或一次 review。目标混在一起时，AI 最容易越界改文件。
2. **以证据为准。** Task 状态以 Task 文件、任务索引、完成度报告和实际测试为准。`HANDOFF.md` 和聊天记录只是线索。
3. **由你提交。** AI 默认不 commit、不 push。你看过 diff 和 review 结论后，自己提交。

## 2. 工具分工

2026-12-04 起本项目只使用 Claude Code，不再使用 Codex。所有工作都在 Claude Code 中完成：

| 工作 | 命令 | 说明 |
| --- | --- | --- |
| 需求讨论、拆 Task | `/bestar-plan` | 长文档理解和追问澄清 |
| 执行一个 Task | `/bestar-task` | 每个 Task 开一个新会话；开工前它会列出改动范围，你可以随时纠偏 |
| 现场 bug 诊断、生产问题分析 | 直接描述问题 | 交互式排查，随时可以补充现象 |
| 提交前 review | `/bestar-review` | 最好在新会话里做，相当于换一双眼睛审查 |
| 交接、换机器、第二天继续 | `/bestar-start`、`/bestar-handoff` | 都以 `HANDOFF.md` 为准 |

`AGENTS.md` 和旧 runbook 中的 `scripts/run-business-agent.sh`（Codex supervisor）不再使用，保留只为以后可能恢复。
以后如果重新启用 Codex，不要让它和 Claude Code 同时修改同一个 checkout。

## 3. 一次会话的标准流程

```text
/bestar-start            核对交接和工作区，确认目标
      ↓
说清楚要做什么            （或者 /bestar-task <ID>、/bestar-plan <需求>）
      ↓
AI 声明改哪些文件、验收标准、要跑的测试   ← 这里看一眼，方向不对立刻纠正
      ↓
AI 实现 → /bestar-check（Docker 内重建并测试）
      ↓
/bestar-review           能不能提交
      ↓
/bestar-handoff          更新 HANDOFF.md（AI 一般会自动做）
      ↓
你：看 git diff → 自己 commit
```

## 4. 常见场景和提示词

下面的提示词可以直接复制，把尖括号里的内容换掉。

### A. 新需求 → Task 文件

```text
/bestar-plan 仓管经理需要 <做什么>。现在的做法是 <现状>，痛点是 <问题>。
真实样本在 <samples/... 路径，或"还没有">。验收人是 <谁>。
不要做：<明确排除的范围>。
```

要点：
- 一定要说**真实样本在哪**。没有样本，AI 会把"取得样本"列为第一个 Task，这是对的，不要催它自己造模板。
- 一次可以提多条需求，AI 会先按根因归组再拆 Task。
- 拆完后会给出第一个要执行的 Task 名称。执行前你自己再看一遍 Task 文件。

### B. 执行一个已有 Task

```text
/bestar-task <Task ID 或 prompts/tasks/ 下的文件名>
```

AI 开工前会列出：改哪些文件、验收标准、要跑哪些测试。这是最便宜的纠偏点。
Task 很大时，可以让它先完成一部分并更新 `HANDOFF.md`，下次用 `/bestar-start` 接着做。

### C. 现场 bug 或回归

```text
现场问题：<页面/功能> 在 <操作步骤> 后出现 <现象>，期望是 <正确行为>。
复现数据：<柜号 / 文件名 / 截图路径>。影响范围：<谁在用、多紧急>。
请先复现并找根因，再告诉我修复方案；同类问题请一起排查，不要只修这一处。
```

要点：
- 说清"现象 + 期望 + 复现数据"，比只贴报错有用得多。
- 时间偏移、i18n 缺失、权限 403 这类问题，明确要求"全局排查"，不要发现一处修一处。
- 修完让 AI 补一条回归测试；值得记住的根因，记到 `docs/runbooks/error-fix-log.md`。

### D. 提交前 review

```text
/bestar-review
```

看到 `Can commit: No` 时，把 Blockers 和 Major 交给 AI 修完再提交。

### E. 第二天继续，或换一台机器

```text
/bestar-start
```

AI 会告诉你交接是 current、stale 还是 inconsistent，以及唯一的下一步。
在全新的 Windows 机器上，先按 `docs/runbooks/fresh-windows-agent-onboarding.md` 准备环境。
注意：`samples/`、部分 `docs/`、`策划案/`、`.env` 和 `storage/` 不在 Git 里，需要另外拷贝。

### F. 部署或生产问题

```text
生产环境 <公网/局域网> 出现 <现象>，返回 <HTTP 状态码 / 稳定错误码>。
我能提供：<容器状态 / 脱敏日志 / 配置截图>。AI 没有生产权限，请给我诊断步骤和需要我执行的命令。
```

AI 不能访问 Cloudflare 控制台和生产主机。需要你执行的操作，它会列为外部步骤。
贴日志前先删掉 token、Cookie、真实域名和私有 IP。

生产主机启动失败，尤其是 `P1000` 或 `dependency api failed to start` 时，先自己按
[production-startup-troubleshooting.md](production-startup-troubleshooting.md) 排查。
多数情况下是用了开发命令启动。

## 5. 语言约定

`CLAUDE.md` 第 0 节规定：在本项目中，AI 一律用中文回复；代码、命令、文件路径、错误码和日志保持英文原文，不翻译。

- 中英文只影响说明文字。代码和命令按原文编写和执行，不会因为翻译而改变行为。
- 引用英文报错时，AI 先贴原文再解释。觉得中文解释不清楚时，可以直接说"给我看原文"。
- 写需求时，柜号、文件名、按钮文字和错误码直接复制原样给出，不要自己翻译。

## 6. 怎样把需求说清楚

| 不要这样说 | 这样说 |
| --- | --- |
| "报告有问题，修一下" | "柜号 X 生成的报告，第 3 页少了目的仓 YEG1；期望一页放下全部 16 个目的仓" |
| "加个删除功能" | "imports 列表每行加删除；删除后原始文件和生成物怎么处理？审计要保留什么？" |
| "界面改好看点" | "Dock Lane Strip 在英文 1366 宽度下换行错位，截图在 <路径>" |
| "跑一下测试" | "/bestar-check worker"，或者"只跑 wage 相关的单测" |

能给出的信息：真实文件路径、柜号或 SHA、截图、期望的业务规则、谁来验收、明确不做什么。

## 7. 提交前自查清单

- [ ] `git status` 里只有本次目标相关的文件
- [ ] 没有 `.env`、`storage/`、`samples/` 里的真实数据、员工姓名或私有 IP 进入 diff
- [ ] `/bestar-review` 结论是 `Can commit: Yes`
- [ ] AI 报告的测试，确实是在 Docker 里重建镜像后跑的
- [ ] 改了 `schema.prisma` 的，有新的 migration
- [ ] 新增的界面文案，中英文都切换看过
- [ ] Task 状态、任务索引和完成度报告已经同步（Task 类工作）
- [ ] `HANDOFF.md` 已更新，且没有敏感信息

## 8. 省 token、省时间

- 让 AI 先跑**最小相关测试**；全量 E2E 和视觉矩阵留到 Task 收尾时再跑。
- 全量或单个 Playwright E2E 一律用 `scripts/run-web-e2e.sh`（按 `apps/web/e2e/manifest.tsv` 逐个启动并检查残留），
  用法见 `docs/runbooks/web-e2e.md`。
- 很长的测试，可以说"告诉我命令，我自己跑，再把结果贴给你"。
- 同一个会话不要切换多个 Task；换目标前先 `/bestar-handoff`，再开新会话。
- 回答 AI 的追问时直接选选项。它只会问无法从代码和文档推断的业务决定。

## 9. 不要让 AI 做的事

- 绕过 Docker 在宿主机装依赖、跑测试。
- 执行 `prisma migrate reset`、`db push`、`docker compose down -v`，或删除 `storage/`。
- 通过放宽 CORS、关闭 Secure cookie 或削弱 ingress 检查来"修复"登录问题。
- 宣布 Microsoft Excel 打印、PDA、目标主机或业务签字已经验收（这些只能由人完成）。
- 执行带 `Task-Status: ARCHIVED` 的 Task。
- 把密码、token 或员工数据写进任何文件。

## 10. Slash command 速查

| 命令 | 用途 |
| --- | --- |
| `/bestar-start [Task]` | 会话开场：核对交接和工作区，给出下一步 |
| `/bestar-plan <需求>` | 需求 → 策划 → `prompts/tasks/` 下的 Task 文件 |
| `/bestar-task <Task>` | 交互式执行一个 Task，直到真实终态 |
| `/bestar-check [范围]` | 在 Docker 内重建并运行相关的检查 |
| `/bestar-review [Task]` | 提交前 QA review，给出能否提交的结论 |
| `/bestar-handoff` | 更新 `HANDOFF.md` |

这些命令的定义在 `.claude/skills/`。需要调整流程时，改那里的 `SKILL.md`，并同步检查本文和 `CLAUDE.md`。

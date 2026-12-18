# CLAUDE.md

Claude Code 在本仓库的入口。项目规则在 `AGENTS.md`，当前交接在 `HANDOFF.md`，两者由下面的
import 自动载入。本文件只补充三类内容：Claude Code 与 Codex 机制的对应、项目地图和高频坑。
发生冲突时，以 `AGENTS.md`、当前 Task 文件、任务索引和完成度报告为准。

@AGENTS.md
@HANDOFF.md

人类使用指南（怎么用自然语言驱动本项目开发）见
`docs/runbooks/vibe-coding-with-claude-code.md`。

## 0. 回复语言（用户要求，仅适用于本项目）

- 回复用户一律使用简体中文，包括进度说明、提问、最终总结和 review 结论。
- 以下内容**保持原文，不翻译**：代码、标识符、文件路径、命令、配置键、环境变量、API 路由、
  错误码和 stable code（如 `P1000`、`LAN_BROWSER_INGRESS_MISMATCH`）、日志原文和英文专有名词。
  回复语言只影响说明文字；代码和命令按原文编写和执行，不经过翻译。
- 引用英文文档、报错或日志时，先给原文，再给中文解释，不要只给译文。
- 写进仓库的文件沿用该文件原有的语言：`AGENTS.md`、英文 runbook 和代码注释保持英文，
  中文的 Task 文件和中文文档保持中文。不要把已有文档整体翻译成另一种语言。
- 业务术语以 `CONTEXT.md` 为准，第一次出现时附上英文原词，例如"已拆完（Unloading Completion）"。
- Web 的中文文案（`zh.ts`）沿用已有译法。新词先在 `zh.ts` 中查有没有现成的翻译，不要另起译名。
- 对翻译是否准确没有把握时，直接写出英文原文，并说明不确定。

## 1. 会话开场（每次都做）

1. 运行 `git status --short` 和 `git log --oneline -5`，把 `HANDOFF.md` 与工作区核对，
   并明确说出交接是 **current / stale / inconsistent** 中的哪一种。
2. 本会话只有一个目标：一个 Task、一次诊断、一次需求规划或一次 review。不顺带开始下一个 Task。
3. 读完 Task 文件"必须读取"一节列出的全部文件和 skill（skill 对照见第 4 节）。
4. 文件含 `Task-Status: ARCHIVED` 的 Task 一律不执行，也不作为其他 Task 的 blocker。
5. 已有的未提交改动一律保留。禁止 `git reset --hard`、`git restore`、`git clean`、`git checkout --`。

可以用 `/bestar-start` 一次走完上述步骤。

## 2. Claude Code 在本项目中的位置

`AGENTS.md` 和 runbook 中的 supervisor、`scripts/run-business-agent.sh`、`.cmd task/develop`、
`apply_patch`、`CONTINUE` 自动 resume 和终态 JSON schema 都是 **Codex CLI 专用机制**。
Claude Code 不启动也不模拟 supervisor。

Claude Code 会话在 `AGENTS.md` 中属于"其他 Agent"：以交互方式完成需求讨论、规划、诊断、review
和修复。

**2026-12-04 起用户只使用 Claude Code，不再使用 Codex 或其他 Agent。** 因此：

- 执行 Task 的标准方式是 `/bestar-task <Task>`。每个 Task 开一个新会话，一个会话只做一个 Task。
- `AGENTS.md` 中"只能经 `scripts/run-business-agent.sh` 执行"的要求是针对 Codex 的。Claude Code 执行时
  同样遵守终态定义、Docker-only 验证、ARCHIVED 禁令和 `HANDOFF.md` 交接规则。
- 不要建议用户改用 Codex supervisor；Task 文件、索引或 runbook 中的 supervisor 启动命令一律换成
  `/bestar-task`。

| Codex 机制 | Claude Code 做法 |
| --- | --- |
| `apply_patch` | Edit / Write 工具 |
| `.codex/skills/*` 自动触发 | 按第 4 节表格用 Read 主动读取对应 `SKILL.md` |
| supervisor 写 `HANDOFF.md` | 收尾时运行 `/bestar-handoff`，直接编辑 `HANDOFF.md` |
| 终态 `DONE` / `CODE_COMPLETE_EXTERNAL_VERIFICATION_PENDING` / `BLOCKED` | 定义相同，如实写进最终回复和 `HANDOFF.md`；`CONTINUE` 只是恢复快照，不是终态 |
| business-agent profile 不 commit | 同样默认不 commit、不 push；用户明确要求时才 commit |

## 3. 项目地图

| 路径 | 内容 |
| --- | --- |
| `apps/worker-python/src/worker_python/` | Python worker：`parser/`（detector、中文/Bestar 解析器）、`pallets/`、`reports/`、`labels/`（PDF + QR）、`task_reports/`、`wage/`、`unloading_wage/`、`unloading_summary/`、`parser_profiles/`；CLI 为 `unloading-worker batch` |
| `apps/worker-python/src/unloading_worker/` | 空的旧目录，未被跟踪。旧 Task 里的 `unloading_worker` 路径一律按 `worker_python` 理解 |
| `apps/api/src/<module>/` | NestJS 模块：auth、imports、reports、labels、load-jobs、inventory-adjustments、attendance、unloading-wage、parser-profiles、parser-learning-cases、dashboard、async-jobs 等 |
| `apps/api/prisma/` | `schema.prisma`、`migrations/`（按时间戳命名，forward-only）、`seed.ts`。不要手改 `apps/api/src/generated/` |
| `apps/api/test/*.e2e-spec.ts` | API E2E |
| `apps/web/src/app/` | Next.js 16 App Router 页面（imports、containers、load-jobs、mobile、work-hours、unloading-wage、parser-profiles、admin、settings…） |
| `apps/web/src/lib/i18n/locales/{en,zh}.ts` | 全部 Web 可见文案的唯一来源 |
| `apps/web/e2e/*.spec.ts` | Playwright E2E，在 `e2e-web` 容器里运行 |
| `apps/mobile-scan-app/` | React Native 原生扫码 App。当前交付 Android + iOS；Windows 已归档 |
| `infra/docker/compose.local.yml` | 本地全栈：postgres、redis、api、web、worker-python、nginx，另有 `e2e`、`report-visual`、`checks` profile |
| `prompts/tasks/` | Task 文件。索引是 `OPEN-FUNCTIONS-20260707Task Index.md` |
| `prompts/agents/` | 角色定义：business-logic（实现）、product-planning（需求→Task）、parser、orchestrator、general |
| `docs/reports/project-completion-status.html` | 完成度与外部验收证据的权威来源 |
| `CONTEXT.md` | 领域术语表。拆柜状态、装车状态和工资状态是三个不同的概念 |

## 4. Skill 对照表（按需 Read）

| 场景 | 读取 |
| --- | --- |
| 交接 / 收尾 | `.codex/skills/bestar-handoff/SKILL.md` |
| 拆柜、托盘、面单、扫码、库存、修正、审计规则 | `.codex/skills/bestar-domain/SKILL.md` |
| Excel 解析 / detector / parsed JSON | `.codex/skills/unloading-excel-parser/SKILL.md` |
| 拆柜报告 Excel 写入 | `.codex/skills/unloading-report-generator/SKILL.md` |
| 面单 PDF / QR / 打印尺寸 | `.codex/skills/pallet-label-generator/SKILL.md` |
| 装车扫码 / 防重复 / 离线同步 | `.codex/skills/warehouse-scan-flow/SKILL.md` |
| NestJS + Prisma | `.codex/skills/nestjs-prisma-api/SKILL.md` |
| Next.js UI | `.codex/skills/nextjs-pwa-ui/SKILL.md`（新视觉方向另读 `.codex/skills/frontend-design/SKILL.md`） |
| 登录 / RBAC / 审计归属 | `.codex/skills/auth-rbac/SKILL.md` |
| Docker、部署、备份 | `.codex/skills/docker-local-deploy/SKILL.md` |
| 原生扫码 App | `.codex/skills/mobile-native-scan-app/SKILL.md` |
| Review / 回归 | `.codex/skills/qa-regression/SKILL.md` 和 `prompts/qa/review-current-diff.md` |
| 方法论：诊断、TDD、需求追问、PRD、拆 issue | `.agents/skills/{diagnosing-bugs,tdd,grill-with-docs,to-prd,to-issues,domain-modeling}/SKILL.md` |

Task 文件中出现的 `document-skills:xlsx` 对应 Claude Code 的 `anthropic-skills:xlsx`。

## 5. 开发循环：Docker-only，源码烘焙进镜像

镜像在 build 时复制源码并安装依赖，运行时只挂载 `storage/` 和 PostgreSQL 数据卷。
**改完代码不重建镜像，测试跑的仍是旧代码。**

```bash
C="docker compose -f infra/docker/compose.local.yml"

# 1. 改了哪个 app 就重建哪个服务（lockfile 变了也是这条）
$C up -d --build api            # 或 web / worker-python；可一次写多个

# 2. 在容器内检查
$C exec -T api pnpm --filter api lint
$C exec -T api pnpm --filter api typecheck
$C exec -T api pnpm --filter api test --runInBand
$C exec -T api pnpm --filter api test:e2e
$C exec -T web pnpm --filter web lint
$C exec -T web pnpm --filter web typecheck
$C exec -T web pnpm --filter web test
$C exec -T worker-python uv run pytest                  # 可加 tests/unit/test_xxx.py -q 缩小范围

# 3. 浏览器 E2E（凭据由用户在自己的 shell 中 export，不写进文件）
$C --profile e2e build e2e-web
$C --profile e2e run --rm -T e2e-web <spec>.spec.ts --project=chromium
scripts/run-web-e2e.sh [<spec> ...]   # 按 apps/web/e2e/manifest.tsv 逐个跑并检查残留，见 docs/runbooks/web-e2e.md

# 4. 全栈健康检查
scripts/healthcheck.sh
```

- 宿主机禁止直接运行 `pnpm`、`npm`、`npx`、`jest`、`next`、`prisma`、`uv sync`、`uv run pytest`，
  也不要创建宿主机的 `node_modules`。
- `api` 的 lint 带 `--fix`，修改只发生在容器内。需要保留的格式修正必须用 Edit 写回源码。
- Schema 改动：在 `apps/api/prisma/migrations/<时间戳>_<名称>/migration.sql` 新增 forward-only 迁移，
  重建 `api`（启动时会自动应用已提交的迁移），再按 `docs/runbooks/database-migrations.md`
  的 `migrate diff --exit-code` 检查漂移。该 runbook 中的宿主机 `pnpm` 写法一律换成
  `$C exec -T api ...`。禁止 `prisma migrate reset`、`db push` 和 `down -v`。
- 命令太慢或太重（全量 E2E、视觉矩阵）时，先跑与改动直接相关的最小测试，并如实说明哪些没跑。

## 6. 高频坑

- **i18n 硬门禁**：API 只返回 stable code、enum、`labelKey` 或原始数据，不返回中文或英文 UI 句子。
  Web 的所有可见文案（含 placeholder、aria、title、toast、空状态）必须同时进入 `en.ts` 和 `zh.ts`。
  切换语言后同一时刻只显示一种语言，不允许双语拼接。
- **零体积规则**：`cartons > 0` 且体积为 0 时，按 0.01 CBM 参与托盘计算，同时给出
  "体积为 0 的有 N 箱"这类自然语言提示。`AGENTS.md` 第 6 条与 `docs/architecture/README.md`
  的旧表述以此为准（见 `docs/runbooks/error-fix-log.md`）。
- **生成物**：每柜每类型只有一份当前报告和一份当前面单。重新生成成功时替换 current slot，
  失败时不覆盖；历史只保留在审计中。不要修改原始模板。
- **库存与装车状态**：只能由后端扫码事务改变；重复扫码必须幂等；pallet event 只插入不覆盖；
  人工消库存是独立语义，不能伪装成 `LOADED`。
- **生产主机启动命令与开发不同**：在公网生产主机上不能用开发命令
  `docker compose -f infra/docker/compose.local.yml up ...`。只指定这一个文件时，Compose 以
  `infra/docker/` 为项目目录，不会读取根目录 `.env`，于是用默认数据库密码连接已有的数据卷，
  API 报 Prisma `P1000` 后循环重启，下游提示 `dependency api failed to start`；同时
  PostgreSQL/Redis 还会重新暴露主机端口。生产必须使用
  `--env-file .env` 加三个文件（`compose.local.yml`、`compose.public.yml`、`compose.cloudflare-tunnel.yml`）
  再加 `--profile public-tunnel`，代码更新用 `scripts\update-production.cmd`。现场速查见
  `docs/runbooks/production-startup-troubleshooting.md`，完整复盘见
  `docs/runbooks/cloudflare-named-tunnel-deployment.md` 第 13.1 节。禁止通过删除数据卷或重置密码来"修复"。
- **公网与局域网入口**：nginx `8080` 只给 Cloudflare Tunnel（公网），`80` 只给局域网。
  遇到 403 时不要靠放宽 CORS、关闭 Secure cookie 或削弱 ingress 检查来"修复"。
- **.gitignore 是白名单**：`docs/*`、`prompts/tasks/*`、`samples/*` 默认忽略。
  新增需要跟踪的 doc 或 Task，必须在 `.gitignore` 中加一行 `!路径`。部分文档只存在本机
  （例如 `docs/architecture/{README,01,03,05}`、`docs/runbooks/error-fix-log.md`、
  `samples/templates/`、`策划案/`），全新 checkout 中可能没有，引用前先确认存在。
- **敏感数据**：不读取、不打印 `.env`。`策划案/` 中的个人笔记可能含本地账号信息，
  不得复制到任何文件或回复中。`samples/attendance_test/`、`samples/wage/` 是真实员工数据，
  日志、截图、报告和 handoff 中不得出现姓名或打卡明细。`storage/` 是真实运行数据，不得删除。
- **真实样本优先**：测试用真实 fixture；构造的 fixture 只用于边界逻辑，不能冒充真实业务输入。
- **外部验收不能自行宣布通过**：Microsoft Excel 打印、目标 Windows 主机、PDA/打印机、Cloudflare
  控制台和业务签字，只能列为外部待办，状态最多写到 `CODE_COMPLETE_EXTERNAL_VERIFICATION_PENDING`。
- **时间**：业务时区为 America/Edmonton。新出现的时间偏移按全局问题排查，不逐处修补。
  用户已确认（2026-12-04）：从 2026 年 11 月起 Alberta 不再调时钟、没有冬令时，全年使用 MDT（UTC-6）。
  tzdata `2026e` 是正确的；不要把时间"修回" MST（UTC-7），也不要固定旧版 tzdata（如 `2026a`）。
  假设冬季为 MST 的测试预期已过时；风险在于客户端或设备的 tz 数据过旧，服务端和浏览端的渲染不能不一致。
  实现（2026-12-04）：规则在代码里显式应用，不依赖任何运行环境的 tz 数据——API `apps/api/src/common/operational-time.ts`、
  Web `apps/web/src/lib/date-time.ts`（SSR 与浏览器共用）、移动端 `load-job-view-model.ts`、worker `worker_python/time_utils.py`。
  新代码格式化业务时间必须走这些 helper，不要直接 `new Intl.DateTimeFormat({ timeZone })`、`getTimezoneOffset()` 或
  `new Date("YYYY-MM-DDTHH:mm")`；`datetime-local` 输入用 `parseOperationalDateTimeInput`。

## 7. 收尾（每次最终回复前）

1. 列出改动文件，运行 `git diff --check`。
2. 只报告真正运行过的测试及其结果；没跑的说明原因。
3. Task 完成时，同步更新 Task 文件状态、任务索引、完成度报告和专项验证报告（以 Task 要求为准）。
4. 运行 `/bestar-handoff` 更新 `HANDOFF.md`。规划、诊断这类只读会话也要更新。
5. 最终回复给出：状态、改动、测试、限制、手工验证步骤，以及下一个 Task 的名称（不自动执行）。

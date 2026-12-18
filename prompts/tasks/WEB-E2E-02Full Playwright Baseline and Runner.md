# 执行 WEB-E2E-02：Full Playwright Baseline and Runner

Task-Status: DONE

> 2026-12-18 DONE（由 `WEB-OPS-13` 按其"范围"第 8 条关闭，本 Task 其他内容未再改动）：`WEB-OPS-13` 修复运营时钟后，
> `scripts/run-web-e2e.sh --run-id webops13-20261218 web-ops-clock` 通过，`web-ops-clock.spec.ts` 未改，两个 60 秒窗口各渲染 60 次
> （上限 62），`RESIDUE` 0，行数和存储文件数不变。证据：`docs/reports/web-ops-13-clock-and-settings-verification.md`。
>
> 2026-12-17 BLOCKED（产品缺陷，其余全部完成）：manifest、`scripts/run-web-e2e.sh` 及其测试、英文 runbook 已完成；
> 3 个失败和 10 个残留都是测试问题，已修复，全量运行前后业务表和存储文件数一致。唯一阻塞：`web-ops-clock` 证实为产品缺陷
> （运营时钟同一秒渲染两次），需另立 `WEB-OPS-13`；修好后复跑 `scripts/run-web-e2e.sh web-ops-clock` 即可关闭本 Task。
> 报告：`docs/reports/web-e2e-02-full-baseline.md`。

## 优先级与前置任务

- 优先级：P2 回归测试可信度。
- 前置任务：`WEB-E2E-01Stale Playwright Spec Repair.md` 必须是 `DONE`。
- 后续任务：无。发现的产品缺陷另立 Task。
- 执行期间不能有其他会话在同一个工作区重建镜像或运行 Playwright。

## 必须读取与使用

- `AGENTS.md`、`CONTEXT.md`、`prompts/agents/business-logic-agent.md`
- `.codex/skills/qa-regression/SKILL.md`、`.codex/skills/docker-local-deploy/SKILL.md`
- `docs/reports/web-e2e-01-stale-spec-repair-verification.md`
- `apps/web/playwright.config.ts`、`apps/web/playwright.wage-hours-08.config.ts`、`apps/web/e2e/`
- `scripts/` 中启动 Playwright 的脚本（对应关系见下）

## 用户报告与已确认现象

- 仓库没有 CI 运行 Playwright。每个 Task 只跑与自己相关的 spec，其他 spec 过时后没有人发现：`storage_basename` 在 2026-08-01
  变为必填，相关 fixture 到 2026-12-11 才被发现失效。
- 规划时 `apps/web/e2e` 有 41 个 spec。WEB-E2E-01 修 11 个，WEB-OPS-10/11/12 与 FILE-UPLOAD 期间又跑通过一部分，其余当前状态未知。
- 有些 spec 必须由脚本启动（准备账号、隔离环境或清理），但 spec 里没有说明，容易被直接运行：

| 脚本 | spec |
| --- | --- |
| `run-file-upload-01-e2e.sh` | `file-upload-unicode` |
| `run-dashboard-exit-gate-e2e.sh` | dashboard 系列（执行时读脚本确认） |
| `run-web-dashboard-09-e2e.sh` | `dashboard-09-fixture-cleanup`、`dashboard-clock-integrity`、`unloading-wage` |
| `run-unload-wage-14-e2e.sh` | `unloading-wage`、`unloading-wage-fixture-cleanup` |
| `run-wage-hours-08-e2e.sh` | `wage-hours-08` |
| `verify-unload-report-01.sh`、`02.sh` | `unload-report-rich-text` |
| `verify-unload-report-04.sh` | `current-artifact-replacement` |
| `verify-unload-report-05.sh` | `adaptive-report-layout` |
| `run-public-deploy-04-dual-ingress.sh`、`05-cloud-profile.sh`、`09-access-emulator.sh` | `public-deploy-04/05/09` |

## 范围

做：

1. 把 41 个 spec 各运行一次，得到基线：通过、失败、按设计跳过。`mobile-chrome` project 只跑明确为它写的 spec。
2. 修好因过时而失败的 spec，规则与 WEB-E2E-01 的业务规则 1～7 完全相同。
3. 新增 `scripts/run-web-e2e.sh`：按一张清单逐个运行 spec，不再需要记住哪个 spec 用哪个脚本。
4. 新增 `docs/runbooks/web-e2e.md`（英文）：怎么跑、每个 spec 的启动方式、清理规则、常见失败（429、502、409）。

非目标：

- 不搭建 GitHub Actions 或其他 CI。CI 需要真实样本，而样本不在仓库里，是否搭建由用户另行决定。
- 不改产品代码、schema、登录限流。不重启已关闭的业务 Task。
- 不重构能正常通过的 spec。
- OCI 线路已挂起：`public-deploy-05/09` 的环境如果无法在开发机启动，只记录状态，不修环境。

## 业务规则

1. **清单是唯一来源：** 每个 spec 在清单中写明启动方式：直接运行、专用脚本，或不自动运行及原因。`apps/web/e2e` 新增 spec 而没有登记时，
   runner 必须报错退出，并有测试证明。
2. **runner 行为：**
   - 一次一个 spec，自动控制间隔，不触发登录限流；
   - 一个失败后继续跑下一个，最后给出汇总；有失败时退出码非 0；
   - 每个 spec 的结果和失败 trace 保存到各自目录，不被下一个 spec 清空；
   - 支持只跑指定的 spec，以及只跑"直接运行"这一组；
   - 凭据只从环境变量读取，不打印、不写文件；
   - 只允许对本地 compose 运行。检测到 `PUBLIC_DEPLOYMENT_ENABLED=true` 时拒绝执行，避免在生产主机写入测试数据。
3. **清理证明：** 全量运行前后比较主要业务表的行数（`import_files`、`containers`、`pallets`、`load_jobs`、`attendance_imports`、
   `users`）和 `storage/` 文件数，只记录数量。有差异时找出是哪个 spec 留下的并修好。审计表只增不减是正常的，单独列出。
4. **不稳定的 spec：** 时好时坏的要找出原因。不能加 `retries` 掩盖。找不到原因时如实写进报告。
5. 产品缺陷的处理、不得削弱断言、敏感数据规则同 WEB-E2E-01。

## i18n 硬门禁

- 不新增或修改 Web 可见文案。runner 输出和 runbook 用英文，与现有 `scripts/` 一致。
- 修复双语 spec 时保留 en 和 zh-CN 两种断言。`locale-switch` 和 i18n 相关 spec 必须在基线中通过。

## 修改前必须建立的红灯

1. 先跑完整基线并保存结果，再开始修复。报告中保留修复前的数字。
2. runner 的三个测试先失败：未登记的 spec 会报错、有失败时退出码非 0、公网模式拒绝执行。

## 验收标准

1. 报告中有 41 个 spec（或执行时的实际数量）的基线表：启动方式、修复前结果、修复后结果、耗时。
2. 所有直接运行的 spec 和能在开发机运行的脚本类 spec 全部通过。不能运行的逐个写明原因，没有"未知"。
3. `scripts/run-web-e2e.sh` 完整跑一遍，汇总与基线表一致；红灯第 2 条的三项检查通过。
4. 全量运行前后，业务规则 3 列出的行数和文件数一致。
5. `docs/runbooks/web-e2e.md` 中的命令都实际执行过。
6. `apps/web/src`、`apps/api/src`、worker、schema 没有改动。
7. Web lint、typecheck、test 通过；`scripts/healthcheck.sh`、`git diff --check` 通过。

## 测试命令（Docker）

```bash
C() { docker compose -f infra/docker/compose.local.yml "$@"; }
C up -d --build api web worker-python
C restart nginx
C --profile e2e build e2e-web
scripts/run-web-e2e.sh                  # 全量；具体参数以实现为准
scripts/run-web-e2e.sh <name>.spec.ts   # 单个
C exec -T web pnpm --filter web lint
C exec -T web pnpm --filter web typecheck
C exec -T web pnpm --filter web test
scripts/healthcheck.sh
git diff --check
```

- 全量运行时间长，用后台方式执行，分批进行，中断后从未跑的 spec 继续。
- 禁止 `prisma migrate reset`、`db push`、`down -v`，禁止清空 `storage/`。

## 文档同步

- 新建 `docs/reports/web-e2e-02-full-baseline.md` 和 `docs/runbooks/web-e2e.md`，在 `.gitignore` 加白名单。
- `docs/runbooks/vibe-coding-with-claude-code.md` 和 `CLAUDE.md` 第 5 节的 E2E 命令加一行指向新 runner。
- 更新本 Task 状态、任务索引、完成度报告和 `HANDOFF.md`。

## 终态规则

- `DONE`：全部验收标准通过。没有外部验收项。
- 有产品缺陷导致 spec 失败时：修完其余部分，状态写 `BLOCKED`，列出缺陷和建议的新 Task。
- 不得自动开始其他 Task。

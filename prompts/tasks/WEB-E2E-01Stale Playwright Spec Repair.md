# 执行 WEB-E2E-01：Stale Playwright Spec Repair

Task-Status: DONE

> 2026-12-17 DONE：11 个 spec 全为测试过时（无产品缺陷），各按规定方式连续两次通过且无残留；另修复两个过时的报告验证脚本。
> 报告：`docs/reports/web-e2e-01-stale-spec-repair-verification.md`。

## 优先级与前置任务

- 优先级：P2 回归测试可信度（用户需求"修复过时的 E2E"，2026-12-11）。
- 前置任务：无未完成的 Task。`WEB-OPS-10/11/12` 已 DONE 但规划时仍未提交；本 Task 会改其中几个相同的 spec，
  建议项目负责人先提交它们。没有提交也可以开工，但必须保留这些改动。
- 后续任务：`WEB-E2E-02Full Playwright Baseline and Runner.md`。不得自动开始。
- 执行期间不能有其他会话在同一个工作区重建镜像或运行 Playwright。

## 必须读取与使用

- `AGENTS.md`、`CONTEXT.md`、`prompts/agents/business-logic-agent.md`
- `.codex/skills/qa-regression/SKILL.md`、`.codex/skills/nextjs-pwa-ui/SKILL.md`、`.codex/skills/bestar-domain/SKILL.md`
- `docs/reports/web-ops-12-back-navigation-verification.md` 第 6 节
- `apps/web/playwright.config.ts`、`apps/web/e2e/helpers.ts`、`apps/web/e2e/real-workbook-fixture.ts`
- `apps/api/prisma/migrations/20260801010000_unicode_upload_filename_evidence/migration.sql`
- 下表列出的 spec、fixture 和 `scripts/`

## 用户报告与已确认现象

WEB-OPS-12 报告了 4 个按仓库现状运行会失败的 spec。2026-12-11 规划时读代码，按根因归组，发现同类写法还出现在其他文件里。
"已运行"表示有实际失败记录；"读代码"表示只做了静态核对，执行时要先跑出红灯。

| 根因 | 文件 | 依据 |
| --- | --- | --- |
| A. fixture SQL 直接插入 `import_files`，缺少 `storage_basename`（迁移 `20260801010000` 起 `NOT NULL`，无默认值） | `parser-profile-review.spec.ts` | 已运行 |
| | `dashboard.spec.ts`、`fixtures/dashboard-exit-gate-fixture.ts`（`dashboard.spec.ts` 和 `dashboard-drilldown.spec.ts` 使用） | 读代码 |
| B. 读取 API 已经不返回的服务器路径：导入响应的 `storedPath`，柜子报告/面单响应的 `storagePath` | `web-ops-exit-gate.spec.ts` | 已运行 |
| | `web-ops-inventory.spec.ts`、`pallet-policy-full-stack.spec.ts`、`adaptive-report-layout.spec.ts`、`unload-report-rich-text.spec.ts`、`work-hours.spec.ts`（`uploaded.storedPath`） | 读代码 |
| C. 仪表盘选择器 `a[href="/inventory"]` 过时，磁贴链接已带 `?scope=…` 参数 | `web-ops-exit-gate.spec.ts` | 已运行 |
| | `web-ops-inventory.spec.ts` | 读代码 |
| D. 中文标题断言过时："报告和面单"现为"当前报告和面单" | `web-ops-container-detail.spec.ts` | 已运行 |
| E. 直接运行了必须由脚本启动的 spec，并留下残留 | `file-upload-unicode.spec.ts` | 已运行，见下 |

E 的说明，更正 WEB-OPS-12 报告中"不清理上传"的判断：

- 这个 spec 的账号创建、证据核对和清理都在 `scripts/run-file-upload-01-e2e.sh` 里，直接运行 spec 就没有清理。
- 2026-12-11 的一次直接运行在本地库留下了 1 条 `import_files`（由 e2e 账号导入，没有关联柜子）和 1 条已删除的
  `attendance_imports`（同样由 e2e 账号导入）。SHA 去重包括已删除的记录，所以现在直接运行和用脚本运行都可能得到 409。
- spec 本身是否还有过时断言，要清掉残留后用脚本运行才知道。

另外，`web-ops-container-detail.spec.ts` 运行后不清理，本地库已有 7 个 `WEBOPS02…` 柜子。

## 范围

做：

1. 修好上表所有 spec 和 fixture，使它们对当前产品行为做正确断言。
2. 把公用写法收到一处：插入 `import_files` 的 SQL、按柜子或导入 ID 从数据库读取存储路径并清理文件。现有 spec 各写了一份，
   下次加列会再次集体失效。
3. 给 `web-ops-container-detail.spec.ts` 加上清理；`parser-profile-review` 等其他修改过的 spec 也要确认失败时会清理。
4. 精确清理上面列出的本地残留（规则见下）。
5. 在需要脚本启动的 spec 顶部加一行英文注释，写明启动脚本；直接运行 `file-upload-unicode.spec.ts` 时立即跳过或报出明确原因，
   不能再留下数据。可以用脚本已经传入的 `FILE_UPLOAD_01_RUN_ID` 判断。

非目标：

- 不跑全部 spec，也不处理上表以外的失败：那是 `WEB-E2E-02`。
- 不改 `apps/web/src`、`apps/api/src`、worker、schema 和迁移。
- 不恢复 API 的 `storedPath` / `storagePath`。去掉它们是有意的安全改动，API E2E 有反向断言。
- 不重启已关闭的业务 Task（`UNLOAD-REPORT-02/05`、`FILE-UPLOAD-01`、`WEB-DASHBOARD-09` 等），只修它们的 spec 并运行现有脚本。
- 不改登录限流、timeout 上限或 `retries` 来换取通过。

## 业务规则

1. **先判断谁错了：** 每个失败先对照产品代码、相关 Task 和提交记录。产品行为是有意改变的，才改测试。产品真的有缺陷时，
   不改断言去迁就，保留失败，记入报告并告诉用户，由新 Task 处理。
2. **不削弱断言：** 不得用 `test.skip`、`test.fixme`、删除断言、放宽成 `toBeTruthy` 等方式变绿。去掉一条断言必须在报告里写明
   原因和替代断言。
3. **路径类断言的替代：**
   - 先断言响应**不包含** `storedPath` / `storagePath`，再断言 `filename`、`fileSha256`；
   - 需要读取或删除实际文件时，从本地 PostgreSQL 按本次测试自己的 ID 查路径，并确认路径在 `/workspace/storage/` 之内；
   - 考勤的 `WageGeneratedFileResponseDto` 现在仍返回 `storagePath`，`work-hours` 中读取它的部分不会因此失败。新写的断言不要依赖它。
4. **选择器：** 仪表盘磁贴用可访问名称或路径前缀加 `scope` 参数定位，不再写死完整 href。同一页的侧栏和标题链接也指向
   `/inventory`，不能误选。
5. **文案：** 标题断言与 `en.ts` / `zh.ts` 当前值一致。不要为了让断言通过而改产品文案。
6. **清理残留：** 只删除同时满足以下条件的记录：导入人是 `e2e…` 测试账号、没有关联柜子或工资结算、文件 SHA 等于对应测试
   fixture；以及柜号以 `WEBOPS02` 开头且由 e2e 流程创建的 7 个柜子。删除前先只读列出数量，删除后复核。任何一条不满足条件就
   不删，写进报告问用户。不按日期、不按 `%e2e%` 以外的模糊条件批量删除。约 54 个 `TSPU…` 旧柜保持不动。
7. **敏感数据：** `work-hours` 和 `file-upload-unicode` 使用真实考勤文件。报告、日志和截图里不出现姓名或打卡明细。
   真实柜号、FBA、Ref# 同样不写进跟踪文件。

## i18n 硬门禁

- 本 Task 不新增或修改任何 Web 可见文案。如果发现文案本身有错，按业务规则 1 记录，不在这里改。
- 修复后的双语 spec 必须保留 en 和 zh-CN 两种断言，并继续断言同一时刻只显示一种语言。不能只留英文。
- API 仍只返回 stable code 和原始数据；测试不得依赖 API 返回的句子。

## 修改前必须建立的红灯

1. 表中每个 spec 在修改前至少运行一次，保存失败的第一条错误，与表中的根因对照。标"读代码"的如果实际通过，或因其他原因失败，
   以运行结果为准并更正报告。
2. 修好第一个失败点后可能露出后面的过时断言（例如 `web-ops-exit-gate` 在选择器之后还有清理错误）。继续修到整个 spec 通过。

## 验收标准

1. 下面的 spec 用规定的方式运行，全部通过，没有新增 skip：`parser-profile-review`、`dashboard`、`dashboard-drilldown`、
   `web-ops-exit-gate`、`web-ops-inventory`、`web-ops-container-detail`、`pallet-policy-full-stack`、`adaptive-report-layout`、
   `unload-report-rich-text`、`work-hours`、`file-upload-unicode`。因产品缺陷而失败的按业务规则 1 处理，此时 Task 不能写 `DONE`。
2. `apps/web/e2e` 中只有一处写插入 `import_files` 的 SQL，所有 fixture 都通过它。
3. `apps/web/e2e` 不再从导入、报告、面单的 API 响应读取 `storedPath` / `storagePath`，反向断言除外。
4. 没有 `a[href="/inventory"]` 用于定位仪表盘磁贴。侧栏导航里的同名选择器（例如 `locale-switch`）不受影响。
5. 每个修改过的 spec 连续运行两次都通过，证明清理有效。`WEBOPS02…` 柜子和上面两条残留为 0；运行前后本地库中不属于本次测试的
   `import_files`、`containers`、`attendance_imports` 数量不变。
6. 故意让一个修改过的 spec 中途失败，fixture 仍被清理（至少验证 `web-ops-container-detail` 和 `web-ops-exit-gate`，验证后撤回改动）。
7. 直接运行 `file-upload-unicode.spec.ts` 不会上传任何文件，并给出指向脚本的原因。用脚本运行则完整通过。
8. `git diff --stat` 只包含 `apps/web/e2e`、必要的 `scripts/` 和文档。`apps/web/src`、`apps/api`、worker 没有改动。
9. Web lint、typecheck、test 通过；`git diff --check` 通过。
10. 报告中有一张表：spec、原失败、判断（测试过时 / 产品缺陷）、修改、两次运行结果。

## 测试命令（Docker）

```bash
C() { docker compose -f infra/docker/compose.local.yml "$@"; }
C up -d --build api web
C restart nginx                         # 避免 nginx 保留旧 upstream
C --profile e2e build e2e-web           # 每次改 spec 后都要重建
C exec -T web pnpm --filter web lint
C exec -T web pnpm --filter web typecheck
C exec -T web pnpm --filter web test
C --profile e2e run --rm -T e2e-web <name>.spec.ts --project=chromium
scripts/run-file-upload-01-e2e.sh               # file-upload-unicode
scripts/run-dashboard-exit-gate-e2e.sh          # dashboard 系列，先读脚本确认参数
scripts/verify-unload-report-02.sh              # unload-report-rich-text
scripts/verify-unload-report-05.sh              # adaptive-report-layout
scripts/healthcheck.sh
git diff --check
```

- 运行脚本前先读一遍，确认它只操作自己创建的数据。
- 一次只跑一个 spec，每分钟最多一个（登录限流 10 次 / 60 秒；并行还会互相覆盖 `test-results/`）。
- 每次 Playwright 运行都会清空 `test-results/`，需要留存的截图先复制出去。
- 本地 E2E 管理员按已批准的 seed 方式创建，只在本地使用，密码不写进仓库。
- 禁止 `prisma migrate reset`、`db push`、`down -v`，禁止删除 `storage/` 中不属于本次测试的文件。

## 文档同步

- 新建 `docs/reports/web-e2e-01-stale-spec-repair-verification.md`，在 `.gitignore` 加白名单。
- 在 `docs/reports/web-ops-12-back-navigation-verification.md` 第 6 节追加一行，指向新报告并更正 `file-upload-unicode` 的原因。
- 更新本 Task 状态、任务索引、完成度报告和 `HANDOFF.md`（去掉"四个 stale spec"的遗留说明）。

## 终态规则

- `DONE`：全部验收标准通过，测试真实运行。没有外部验收项。
- 发现产品缺陷时：其余 spec 照常修完，最终状态写 `BLOCKED`，列出缺陷、复现步骤和建议的新 Task。
- 不得自动开始 `WEB-E2E-02`。

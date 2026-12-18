# WEB-E2E-02 全量 Playwright 基线与统一 runner 验证报告

- Task：`prompts/tasks/WEB-E2E-02Full Playwright Baseline and Runner.md`
- 终态：`DONE`（2026-12-18 由 WEB-OPS-13 关闭）。原为 `BLOCKED`（一个产品缺陷：`web-ops-clock`，见第 4 节；其余全部完成）
- 执行：2026-12-17（America/Edmonton；运行记录里的时间为 UTC，即 2026-12-18），Claude Code，本地 Docker 全栈
- 范围：只改 `apps/web/e2e`、`scripts/` 中的 E2E 启动脚本和文档。`apps/web/src`、`apps/api/src`、worker、schema、迁移均未改动。
- 运行结果目录（git-ignored）：`web-e2e-results/baseline-20261217/`（修复前基线）、`fixes-20261218/`、`fixes2-20261218/`、
  `settings-restore-20261218/`（修复后复跑）、`final-20261218/`（最终全量运行）。

## 1. 结论

> 2026-12-18 更新：产品缺陷已由 `WEB-OPS-13` 修复（`apps/web/src/lib/operational-clock-scheduler.ts`：提前触发且秒数未变时不渲染，
> 延迟向上取整为整数毫秒）。`scripts/run-web-e2e.sh --run-id webops13-20261218 web-ops-clock` 通过，spec 未改，两个 60 秒窗口
> 各 60 次（上限 62），`RESIDUE` 0。验收第 2 条因此通过，本 Task 改为 `DONE`。详见
> `docs/reports/web-ops-13-clock-and-settings-verification.md`。下面保留 2026-12-17 的原始结论。

`apps/web/e2e` 共有 41 个 spec。修复前的基线（新 runner 一次跑完全部 41 个）：27 个通过（含 2 个由脚本内部运行的 cleanup spec），
4 个失败，10 个测试通过但留下了数据。

- 失败的 4 个里，3 个是测试过时：`brand-identity`、`wage-hours-08`、`public-deploy-09-access-scan`。
  剩下的 `web-ops-clock` 是产品缺陷：同一秒会渲染两次，不能通过改测试解决，因此 Task 终态为 `BLOCKED`，建议另立新 Task。
- 10 个残留全部能追到具体的 spec 和根因，都已修复。另有一处修改了已有数据但行数没变的问题（托盘尺寸设置被改回默认值）也已修复。

修复后，除 `web-ops-clock` 外，所有直接运行的 spec 和能在开发机运行的脚本类 spec 都通过，并且没有残留。
`public-deploy-05`、`public-deploy-09` 都能在开发机上跑起来，没有因环境原因跳过的 spec。
最终全量运行（第 6 节）中，业务规则 3 列出的 6 张表和 `storage/` 文件数在运行前后一致。

| 运行 | run-id | 开始（UTC） | 结束（UTC） | 总耗时 | 结果 |
| --- | --- | --- | --- | --- | --- |
| 修复前基线 | `baseline-20261217` | 2026-12-18 01:12:42 | 2026-12-18 02:49:02 | 4050 s | 27 通过、10 残留、4 失败 |
| 最终全量 | `final-20261218` | 2026-12-18 04:05:52 | 2026-12-18 05:46:21 | 4297 s | 40 通过、1 失败（`web-ops-clock`）、0 残留；退出码 1 |

最终全量运行先用 `--direct-only` 跑完 27 个直接运行的 spec，再用同一个 `--run-id` 续跑其余 14 个（已完成的条目不重复运行）。
两次运行都基于 git `cc5b8ed` 加本 Task 未提交的改动。

## 2. 基线表

启动方式以 `apps/web/e2e/manifest.tsv` 为准。"修复前"来自 `baseline-20261217`，"修复后"来自 `final-20261218`。
"残留"表示测试通过，但运行后有业务表或存储文件数比运行前多（括号内是增量）。耗时包括脚本自身的镜像构建和失败探针。
脚本类耗时差别较大，主要取决于构建时 Docker Hub 元数据请求是否超时（约 120 s）。

| # | spec | 启动方式 | 修复前 | 修复前耗时 (s) | 修复后 | 修复后耗时 (s) |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | `auth-login` | 直接（chromium） | 通过 | 17 | 通过 | 17 |
| 2 | `brand-identity` | 直接（chromium） | 失败 | 35 | 通过 | 45 |
| 3 | `brand-shell` | 直接（chromium） | 通过 | 21 | 通过 | 21 |
| 4 | `consolidated-container` | 直接（chromium） | 残留（correction_feedback:+2, import_files:+2） | 25 | 通过 | 26 |
| 5 | `container-fba-search` | 直接（chromium） | 通过 | 29 | 通过 | 28 |
| 6 | `core-pages` | 直接（chromium） | 通过 | 24 | 通过 | 23 |
| 7 | `detail-back-navigation` | 直接（chromium） | 通过 | 86 | 通过 | 81 |
| 8 | `file-upload-xls` | 直接（chromium） | 残留（correction_feedback:+2, import_files:+2） | 21 | 通过 | 21 |
| 9 | `locale-switch` | 直接（chromium） | 残留（17 项，见第 3 节） | 111 | 通过 | 101 |
| 10 | `office-sidebar-collapse` | 直接（chromium） | 通过 | 49 | 通过 | 48 |
| 11 | `pallet-policy-full-stack` | 直接（chromium） | 通过 | 94 | 通过 | 91 |
| 12 | `parser-learning-wizard` | 直接（chromium） | 通过 | 127 | 通过 | 125 |
| 13 | `parser-profile-review` | 直接（chromium） | 通过 | 28 | 通过 | 27 |
| 14 | `pilot-unloading-scan` | 直接（chromium） | 残留（12 项，见第 3 节） | 31 | 通过 | 31 |
| 15 | `pod-documents` | 直接（chromium） | 残留（correction_feedback:+4, import_files:+4） | 97 | 通过 | 96 |
| 16 | `pod-warehouse-list` | 直接（chromium） | 通过 | 21 | 通过 | 22 |
| 17 | `public-tunnel-local` | 直接（chromium） | 通过 | 16 | 通过 | 17 |
| 18 | `settings` | 直接（chromium） | 通过 | 39 | 通过 | 36 |
| 19 | `web-ops-08-inventory-pagination` | 直接（chromium） | 通过 | 48 | 通过 | 45 |
| 20 | `web-ops-clock` | 直接（chromium） | 失败 | 204 | 失败 | 202 |
| 21 | `web-ops-container-detail` | 直接（chromium） | 通过 | 43 | 通过 | 47 |
| 22 | `web-ops-container-index` | 直接（chromium） | 残留（pallet_events:+1） | 26 | 通过 | 25 |
| 23 | `web-ops-container-search` | 直接（chromium） | 通过 | 100 | 通过 | 100 |
| 24 | `web-ops-exit-gate` | 直接（chromium） | 通过 | 61 | 通过 | 62 |
| 25 | `web-ops-inventory` | 直接（chromium） | 通过 | 44 | 通过 | 44 |
| 26 | `web-ops-layout` | 直接（chromium） | 残留（container_destinations:+1, containers:+1, correction_feedback:+2） | 86 | 通过 | 86 |
| 27 | `work-hours` | 直接（chromium） | 通过 | 94 | 通过 | 90 |
| 28 | `dashboard` | `run-dashboard-exit-gate-e2e.sh` | 通过 | 127 | 通过 | 113 |
| 29 | `dashboard-drilldown` | `run-dashboard-exit-gate-e2e.sh` | 通过 | 163 | 通过 | 148 |
| 30 | `file-upload-unicode` | `run-file-upload-01-e2e.sh` | 通过 | 52 | 通过 | 48 |
| 31 | `unloading-wage` | `run-unload-wage-14-e2e.sh` | 通过 | 54 | 通过 | 51 |
| 32 | `unloading-wage-fixture-cleanup` | 由 `unloading-wage.spec.ts` 的脚本运行 | 通过 | - | 通过 | - |
| 33 | `dashboard-clock-integrity` | `run-web-dashboard-09-e2e.sh` | 通过 | 60 | 通过 | 57 |
| 34 | `dashboard-09-fixture-cleanup` | 由 `dashboard-clock-integrity.spec.ts` 的脚本运行 | 通过 | - | 通过 | - |
| 35 | `unload-report-rich-text` | `verify-unload-report-02.sh` | 通过 | 225 | 通过 | 594 |
| 36 | `current-artifact-replacement` | `verify-unload-report-04.sh` | 残留（async_jobs:+4, correction_feedback:+1, pallet_events:+246, user_roles:+1, users:+1, storage_files:+8） | 410 | 通过 | 224 |
| 37 | `adaptive-report-layout` | `verify-unload-report-05.sh` | 残留（async_jobs:+3, correction_feedback:+13） | 421 | 通过 | 177 |
| 38 | `wage-hours-08` | `run-wage-hours-08-e2e.sh` | 失败 | 531 | 通过 | 623 |
| 39 | `public-deploy-04-dual-ingress` | `run-public-deploy-04-dual-ingress.sh` | 残留（storage_files:+1） | 135 | 通过 | 308 |
| 40 | `public-deploy-09-access-scan` | `run-public-deploy-09-access-emulator.sh` | 失败 | 84 | 通过 | 153 |
| 41 | `public-deploy-05-cloud-profile` | `run-public-deploy-05-cloud-profile.sh` | 通过 | 211 | 通过 | 244 |

- `mobile-chrome` project：只由 `run-unload-wage-14-e2e.sh` 运行（`unloading-wage.spec.ts` 是唯一专门为它写的 spec）。
  其他 spec 只在 `chromium` 下运行。
- 按设计跳过：直接运行的 spec 没有跳过的用例。`auth-login` 的限流用例只在 `E2E_SKIP_RATE_LIMIT=true` 时跳过，runner 不设置这个变量。
  `public-deploy-04/05/09` 由脚本按阶段多次调用同一个 spec，每次只跑当前阶段的用例，输出里的 "N skipped" 是其他阶段的用例；
  每个阶段在脚本中都实际运行过。两个 cleanup spec 只在各自脚本的清理步骤中运行。

## 3. 失败与残留的根因和修复

| spec | 修复前 | 根因 | 修复 |
| --- | --- | --- | --- |
| `brand-identity` | 失败：`[data-shell-brand]:visible img` 匹配到 2 个元素（strict mode） | 测试过时：WEB-OPS-11 在桌面侧栏品牌区增加了只在收起状态显示的图标 | 定位改为 `img:visible`，仍断言 alt、`currentSrc` 不变、不重复请求 |
| `consolidated-container`、`file-upload-xls`、`pod-documents` | 残留 `import_files` +2/+2/+4、`correction_feedback` 同数 | `DELETE /api/imports/:id` 是软删除：保留 tombstone 行和一条删除记录（产品行为，符合审计要求），spec 没有删自己的这两类行 | 新增 `purgeDeletedImports(importIds)`：只处理本次创建、且已经由 API 删除的导入；拒绝处理仍有效的导入；不碰存储（这些 spec 用的是真实柜号，柜子和文件已经由 API 删除） |
| `locale-switch` | 残留 17 张表（3 个柜子、托盘、装车任务、付款柜、1 张结算单含 57 行、1 个工人、6 个工资文件、12 个存储文件等） | 没有任何清理；还修改了已有数据：上传考勤文件得到 409 后，直接拿已有导入重新解析、重新生成工资表；对 2026-06 生成结算单，覆盖了这个月份里所有付款柜（53 个是以前运行留下的）；导入清单也是用 409 复用已有导入 | 考勤文件改用本次派生的副本（只改 Compound File 头部第 52～55 字节，单元格不变，SHA 唯一）；清单改用 `createDerivedRealWorkbook`；结算改用专用历史月份 `2001-02`，开始前断言该月没有任何付款柜和结算单；`afterEach` 按 ID 删除结算单、柜子（含装车任务、付款柜、文件）、工人和考勤导入，最后再断言该月为空。en / zh-CN 断言未改 |
| `pallet-policy-full-stack` | 通过，行数不变 | 修改了已有数据但行数没变：收尾时把三个设置恢复成写死的默认值，而不是运行前的值。本地 `palletWidthM` 在 12-08～12-12 是 `1.0`，被 E2E 改成了 `1.2` | 开始时记下三个设置的原值，测试仍从默认值开始，收尾时恢复原值并断言相等。验证：先把宽度临时设为 `1.1`，跑完 spec 后读回仍为 `1.1`，再恢复为 `1.2`（`settings-restore-20261218`） |
| `pilot-unloading-scan` | 残留 12 张表（1 个柜子、43 行、41 托、85 个托盘事件、1 个装车任务、3 个 job、5 个存储文件等） | 没有清理 | `afterEach` 按本次派生的柜号和文件名调用 `cleanupContainerFixtures` |
| `web-ops-container-index` | 残留 `pallet_events` +1 | 本地清理 SQL 先删了装车任务，装车任务的状态事件没有托盘 ID，`load_job_id` 被置空后留了下来 | 删除装车任务前，先按 `load_job_id` 删除事件 |
| `web-ops-layout` | 残留 1 个柜子、1 个目的仓、2 条 correction | 手动建的 `WOPS…` 柜从未清理 | 记录柜号，`afterEach` 清理 |
| `current-artifact-replacement`（`verify-unload-report-04.sh`） | 残留 1 个用户、1 条角色、246 个托盘事件、4 个 job、1 条 correction、8 个存储文件 | 与 WEB-E2E-01 修过的 02 脚本同类：临时管理员邮箱含大写 run id，而 seed 按小写保存，所以按邮箱精确匹配的清理没有删到这个用户；重新生成面单后，旧托盘的 `CREATED`/`LABEL_PRINTED` 事件 `pallet_id` 为空，只能按操作人找到；API 删除导入后，旧的报告/面单尝试文件仍留在柜号目录下 | 脚本把邮箱转小写，删除用户前先删它产生的托盘事件、job 和 correction；spec 的 `finally` 改为 `cleanupContainerFixtures`（同时删除柜号目录下的旧尝试文件） |
| `adaptive-report-layout`（`verify-unload-report-05.sh` 复用 02 的清理） | 残留 3 个 job、13 条 correction | 02 脚本的 fixture 清理先删柜子和导入，correction 和 job 的外键是 SetNull，于是变成没有引用的孤儿行 | 02 脚本先按导入、柜子、明细、目的仓、生成文件删除 correction 和 job，再删柜子；临时管理员产生的托盘事件、job、correction 也一并删除 |
| `wage-hours-08` | 失败：等待 `parse-job` 响应超时（180 s），并残留 2 个 job、4 个工资文件、3 个存储文件 | 测试过时（时序）：上传后页面还没切换到新导入就点了 "Parse"，按钮属于当时选中的另一个导入（Nginx 日志证实 `parse-job` 打到了另一个 ID）。8 月写这个 spec 时库里没有其他考勤导入，所以没有暴露。残留就是那个导入被重新解析的结果。另外，脚本只删 `storage/attendance_imports/<id>/`，没删按 SHA 存放的原始上传文件（存储布局后来改过） | 点击前先等 "Selected" 链接指向刚上传的导入；脚本同时删除原始上传文件，但只在没有其他导入引用同一文件时才删 |
| `public-deploy-04-dual-ingress` | 残留 1 个存储文件（脚本自己报告 PASS） | spec 通过 API 删除导入，API 删掉了报告文件和对应行，但没删旁边的 `report_manifest.json`；脚本只按 `generated_files` 行去找文件 | 脚本启动时放一个标记文件，清理时删除本次运行写入、且输出文件已不存在的 manifest，再删除空目录（柜号目录是真实样本的柜号，只删空的，不整目录删除） |
| `public-deploy-09-access-scan` | 失败：最大目的仓只有 8 托，需要至少 10 托；另残留 1 个面单 manifest | 测试过时（依赖本地设置）：派生用的真实样本在默认托盘尺寸 1.0 m × 1.2 m 下，最大目的仓只有 8 托。12-08 能通过，是因为当时本地宽度设置为 1.0。manifest 残留的原因与 PD04 相同 | 改用另一个真实清单样本（默认尺寸下最大目的仓 15 托，总托数与原来相近）；脚本按生成文件路径删除同目录的 manifest |

`apps/web/e2e/fixtures/db-fixture.ts` 新增或扩展了以下函数：

- `cleanupContainerFixtures` 增加 `importIds` 参数；只有当一个装车任务的所有行都属于目标柜时，才把这种按柜号计划的任务一并删除。
- 新增 `purgeDeletedImports`、`cleanupUnloadingWageSettlements`、`cleanupUnloadingWorkers`。

没有发现时好时坏的 spec。没有新增 `retries`、`skip`、`fixme`，也没有放宽任何断言。

## 4. 产品缺陷：运营时钟同一秒渲染两次（`web-ops-clock`）

- 现象：`web-ops-clock.spec.ts` 的动态窗口要求 60 秒内时钟渲染不超过 62 次，WEB-OPS-04 的要求是每秒一次。
  基线中实测 104 次，修复后复跑 93 次，最终全量运行 85 次。每次都失败，可以稳定复现。
- 诊断：在 `e2e-web` 容器里用一次性 probe 记录 20 秒内每次渲染的 `datetime`：
  - 共 30 次渲染，其中 9 次与上一次是同一秒，例如 `…30.000` 之后又在 `…30.999` 渲染了一次；
  - 页面排了 11 个 0.1～0.5 ms 的定时器。
- 根因：`apps/web/src/lib/operational-clock-scheduler.ts`。
  - WEB-DASHBOARD-09（2026-07-24）把计时基准从 `Date.now()`（整数毫秒）改成了"服务器 epoch + `performance.now()` 差值"，后者带小数。
  - `scheduleNextTick` 的 `delayMs = 1000 - remainder` 因此也带小数。Chromium 会截断小数 delay，所以定时器在秒边界前约 1 ms 就触发了，
    先把当前这一秒再渲染一遍，然后不到 1 ms 内再触发一次。
  - `web-ops-clock.spec.ts` 从 7-15 以来没有改过，WEB-DASHBOARD-09 之后也没有再跑过。
- 影响：显示的时间没有错，但宽度 ≥1280px 的每个页面上，时钟渲染次数大约是应有的 1.5～1.7 倍，不符合 WEB-OPS-04 的性能要求。
- 本 Task 不能修改 `apps/web/src`，所以没有修。建议新 Task：
  - **`WEB-OPS-13` Operational Clock Renders Once per Second**：
    - 调度延迟取整，例如 `Math.ceil`；或者在定时器提前触发、秒数没变时不渲染，直接重新排程。
    - 加 unit 测试：模拟环境返回带小数的单调时钟，`scheduleTimer` 模拟截断后提前触发。
    - 修复后 `web-ops-clock.spec.ts` 应原样通过。

## 5. runner 与 manifest

- `apps/web/e2e/manifest.tsv` 是唯一的登记来源，共 41 个 spec：27 个直接运行、12 个由脚本运行、2 个由其他条目的脚本运行、0 个手动。
- `scripts/run-web-e2e.sh`：
  - 逐个运行，每两个直接运行的 spec 之间间隔 65 秒，避开登录限流（10 次/60 秒）；
  - 某个 spec 失败后继续跑下一个，最后给出汇总；有 `FAIL` 或 `RESIDUE` 时退出码为 1；
  - 每个 spec 的日志、trace 和报告放在 `web-e2e-results/<run-id>/<spec>/`，不会被后面的 spec 清空；
  - 支持只跑指定的 spec、`--direct-only`、`--run-id`（中断后用同一个 id 续跑）、`--check`、`--list`；
  - 凭据只从环境变量读取，不打印、不放进命令行、不写入文件；
  - 只使用 `compose.local.yml`。shell 或运行中的 `api` 容器有 `PUBLIC_DEPLOYMENT_ENABLED=true` 时拒绝运行（退出码 4）；
  - 每个条目运行前后统计所有表的行数和 `storage/` 文件数，有增量就判为 `RESIDUE`。
- `scripts/test-run-web-e2e.sh` 用假的 `docker` 测 runner 的行为，共 16 项：
  - 红灯：runner 还不存在时脚本失败（"3 check(s) failed"，退出码 1）。
  - 绿灯：16 项全部通过，包括 Task 要求的三项：未登记的 spec 报错（退出码 2，并给出文件名）、有失败时退出码非 0、公网模式拒绝运行。

## 6. 清理证明（最终全量运行）

run-id `final-20261218`，`counts-start.txt` 与 `counts-end.txt`：

| 统计项 | 运行前 | 运行后 | 差值 |
| --- | ---: | ---: | ---: |
| `import_files` | 86 | 86 | 0 |
| `containers` | 218 | 218 | 0 |
| `pallets` | 1025 | 1025 | 0 |
| `load_jobs` | 112 | 112 | 0 |
| `attendance_imports` | 12 | 12 | 0 |
| `users` | 58 | 58 | 0 |
| `storage/` 文件数 | 593 | 593 | 0 |

runner 统计的其余业务表在运行前后也全部相等，其中包括：
- `generated_files` 210、`correction_feedback` 1538、`async_jobs` 110；
- 托盘事件、结算、工资文件、角色等表。

单独列出的审计和会话表：`auth_audit_events` +112、`native_auth_sessions` +184、`native_refresh_tokens` +185，
这是 41 个 spec 的登录和受审计操作产生的。

`storage_dirs` +20：
- 其中 13 个在 `original_files`，6 个在 `unloading_wage_settlements`，1 个在 `parser-profile-replays`，都是本次运行中新建、
  删除文件后留下的空目录。
- 已用 `rmdir` 逐个删除，只删空目录。删除前按创建时间确认它们都是本次运行中新建的。
- 删除后为 382 个目录、593 个文件，与运行前一致。

每个 spec 前后的计数保存在 `web-e2e-results/final-20261218/<spec>/counts-{before,after}.txt`，没有一个条目被判为 `RESIDUE`。

审计和会话表（`*_audit_events`、`native_auth_sessions`、`native_refresh_tokens`）按设计只增不减，单独列出，不算残留。
`storage_dirs` 只作参考：API 删除文件后会留下空的按 SHA 命名的目录（产品行为），runner 把它记为 `info`。

## 7. 本地数据处理

- **基线运行和两次诊断运行留下的数据已清理。** 这些是本会话运行产生的，不是原有数据：
  - 5 个柜子（含托盘、事件、装车任务、付款柜、文件）、1 张 2026-06 结算单、1 个工人、8 个 tombstone 导入、1 个诊断用的考勤导入；
  - report-04 的临时用户及其 246 个事件、job、correction 和 8 个存储文件；
  - report-05 的 13 条孤儿 correction 和 3 个孤儿 job、1 个 detached 事件、两个 manifest；
  - 本会话新建的空目录。

  清理时用的就是第 3 节新增的 fixture 函数。清理后业务表和存储文件数回到基线开始时的数量。
  2026-06 结算单覆盖的 53 个旧付款柜，在旧结算里就已经是 `SETTLED`，状态没有被改变。
- **已有的 June 考勤导入（12-08 创建，导入人账号已删除）**：从 12-08 起，每次 `locale-switch` 都会重新解析它、重新生成工资表；
  基线中 `wage-hours-08` 也误点到了它。本会话删除了今天新建的 10 个工资文件行、文件和 3 个 job，并把今天被标成 `SUPERSEDED` 的
  12-12 那组文件改回 `GENERATED`，恢复到运行前的当前文件状态。重新解析生成的 390 行内容与原来相同，但行 ID 和 `updated_at` 变了，无法还原。
- **本地托盘宽度：** `palletWidthM` 在 12-08～12-12 为 `1.0`，被 `pallet-policy-full-stack` 改回默认值 `1.2`。
  owner 于 2026-12-18 确认后，已通过设置 API 改回 `1.0`（长度 `1.0`、QR `25` 不变）。
- **历史 E2E 残留（owner 于 2026-12-18 批准删除，已删除）：**
  - 删除内容：
    - 150 个 `LQ?U…` 柜、33 个 7 月的 `TSPU…` 柜及其 20 个导入；
    - 这些柜子的托盘 994 个、托盘事件 2211 条、装车任务 111 个、付款柜 150 个、生成文件 183 个、库存调整 1 条；
    - 53 张 2026-06 结算单（全部 `NEEDS_REVIEW`）及其行和 146 个工资文件；
    - 49 个 `LSW-…` 工人；
    - 12-08 的 June 考勤导入（含 390 行）；
    - 相关的 correction 1332 条和 job 58 个。
  - 存储共删 385 个文件：339 个有数据库记录的文件，加上被删目录中的 manifest 等。用的都是字面路径。
  - 删除在一个事务中完成，先 dry-run（ROLLBACK）核对过每张表的行数。删除后仍被数据库引用的 56 个文件都在，`healthcheck` 和
    `core-pages`、`dashboard-drilldown` 冒烟测试通过。
  - 新的本地基线：`import_files` 66、`containers` 35、`pallets` 31、`load_jobs` 1、`attendance_imports` 11、`users` 58、存储文件 208。
- **为不越出批准范围而保留的：**
  - 9 个 `TSPU…` 柜：被 7 月的 9 个解析学习案例（`parser_learning_cases`，restrict 外键）引用；
  - 1 个 `LSW-…` 工人：被分配在范围外的一个付款柜上；
  - 另外 11 个同名的 June 考勤导入：7 月由其他账号导入；
  - 与 7 月导入共用的 June 原始文件；
  - 3 个范围外的付款柜：仍为 `SETTLED`，但已没有结算单。API 生成结算时，`SETTLED` 与 `COMPLETED` 按同样方式选入，所以没有功能影响；
  - `storage/unloading_wage_settlements/` 下 3 个已没有记录引用的旧月份目录。

## 8. 验收标准核对

| # | 验收标准 | 结果 |
| --- | --- | --- |
| 1 | 41 个 spec 的基线表：启动方式、修复前结果、修复后结果、耗时 | 通过（第 2 节） |
| 2 | 直接运行的 spec 和能在开发机运行的脚本类 spec 全部通过；不能运行的逐个写明原因 | 通过（2026-12-18）：其余 40 个在 `final-20261218` 中通过；`web-ops-clock` 在 WEB-OPS-13 修复产品缺陷后于 `webops13-20261218` 通过（spec 未改）。没有不能运行的 spec |
| 3 | `scripts/run-web-e2e.sh` 完整跑一遍，汇总与基线表一致；红灯第 2 条三项检查通过 | 通过：`final-20261218` 的汇总就是第 2 节"修复后"一列；`scripts/test-run-web-e2e.sh` 16/16 |
| 4 | 全量运行前后，业务规则 3 的行数和文件数一致 | 通过（第 6 节） |
| 5 | `docs/runbooks/web-e2e.md` 中的命令都实际执行过 | 通过（第 10 节） |
| 6 | `apps/web/src`、`apps/api/src`、worker、schema 没有改动 | 通过：`git status` 中没有这些路径 |
| 7 | Web lint、typecheck、test；`scripts/healthcheck.sh`、`git diff --check` | 通过：lint 0、typecheck 0、test 338/338；`e2e/` 在 `e2e-web` 镜像中 eslint 0、tsc 0；healthcheck 通过；`git diff --check` 无输出 |

## 9. 观察（未立 Task）

- 工时页在选中的导入改变后，上一个导入的操作状态提示（例如 "Parsed 390 employee-day row(s)."）仍然显示在新导入下面。
- `DELETE /api/imports/:id` 删除存储文件后会留下空目录（见第 6 节）。
- `scripts/verify-unload-report-01.sh` 按设计保留 fixture（UNLOAD-REPORT-01 证据）。manifest 改用同样覆盖该 spec 并会清理的 02 脚本。
- 考勤、卸柜工资、卸柜汇总的 DTO 仍返回 `storagePath`（WEB-E2E-01 已记录）。

## 10. runbook 命令的实际执行记录

`docs/runbooks/web-e2e.md` 中的命令都在本机 Docker 栈上执行过。凭据通过 `read -rs` 从会话临时目录读入，没有写进仓库，也没有出现在日志中。

| runbook 命令 | 执行情况 |
| --- | --- |
| `C up -d --build api web worker-python`、`C restart nginx`、`C --profile e2e build e2e-web`、`scripts/healthcheck.sh` | 最终全量运行前按原文执行，全部退出码 0，healthcheck 通过 |
| seed：`export E2E_ADMIN_EMAIL=…`、`read -rs E2E_ADMIN_PASSWORD`、`… C exec -T -e SEED_ADMIN_EMAIL -e SEED_ADMIN_PASSWORD api pnpm --filter api prisma db seed` | 按原文执行，退出码 0；用户数不变（同一邮箱 upsert）；日志里没有出现密码 |
| `scripts/run-web-e2e.sh`（全量） | `final-20261218` 续跑阶段，退出码 1（`web-ops-clock`） |
| `scripts/run-web-e2e.sh locale-switch` | 通过，行数和文件数不变 |
| `scripts/run-web-e2e.sh core-pages settings` | 2 个都通过，行数和文件数不变 |
| `scripts/run-web-e2e.sh --direct-only` | `final-20261218` 第一阶段，26 通过 / 1 失败 |
| `scripts/run-web-e2e.sh --run-id …`（两次同一 id，续跑） | `final-20261218`：第二次跳过已完成的 27 个，只跑剩下的 14 个 |
| `scripts/run-web-e2e.sh --check` | "Manifest OK: 41 specs (27 direct, 12 script, 2 via another entry, 0 manual)."，退出码 0 |
| `scripts/run-web-e2e.sh --list` | 列出 41 个条目及其启动方式 |
| `scripts/test-run-web-e2e.sh` | 16/16，"All run-web-e2e.sh checks passed." |
| trace 查看命令 | 打开最终运行中 `web-ops-clock` 失败的 trace，`http://127.0.0.1:9323/` 返回 "Playwright Trace Viewer"，随后停止 |

执行过程中按实际情况改正了 runbook：
- trace 命令改为使用镜像自带的 `playwright` 可执行文件，原来的入口点写法不对；
- seed 改为通过环境变量透传，密码不再出现在命令行上；
- 删掉了"脚本类 spec 直接运行时都会立刻失败"这句不准确的说法；
- 补充了三条清理规则：不复用已有记录、按月数据使用专用月份、设置恢复到运行前的值。

## 11. 限制

- ~~`web-ops-clock` 仍然失败~~：2026-12-18 已由 `WEB-OPS-13` 修复并复跑通过，本 Task 已改为 `DONE`。
- 只覆盖 `playwright.config.ts` 中的两个 project：`chromium` 和 `mobile-chrome`，没有 Firefox / WebKit project。
- 脚本类 spec 的耗时受 Docker Hub 元数据请求影响：本机访问 Docker Hub 时 TLS 被阻断，每次构建要等约 120 s 才回退到缓存。
  完整运行一次约 70 分钟。
- 跨两个 spec 的设置残留，runner 的行数检查发现不了（`pallet-policy-full-stack` 就是这种情况）。现在靠 spec 自己断言"恢复为原值"。
- 第 7 节"保留的"几项没有处理，是否删除需要 owner 另行决定。

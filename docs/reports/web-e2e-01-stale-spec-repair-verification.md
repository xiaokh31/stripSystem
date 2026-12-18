# WEB-E2E-01 过时 Playwright spec 修复验证报告

- Task：`prompts/tasks/WEB-E2E-01Stale Playwright Spec Repair.md`
- 终态：`DONE`（无外部验收项）
- 执行：2026-12-11（红灯与修改）、2026-12-17（绿灯、两次复跑、失败探针、收尾），Claude Code，本地 Docker 全栈
- 范围：只改 `apps/web/e2e` 和两个报告验证脚本。`apps/web/src`、`apps/api`、worker、schema、迁移均未改动。

## 1. 结论

验收清单里的 11 个 spec 全部失败，原因都是测试过时，没有发现产品缺陷。修复后，每个 spec 都按规定方式连续通过两次，
运行前后不属于测试的业务数据行数不变。`detail-back-navigation` 也用到共用的插入函数，所以一并做了验证。

修改中另外发现，`scripts/` 下两个验证脚本也已过时（见第 4 节）。它们是 `unload-report-rich-text` 和
`adaptive-report-layout` 的规定运行方式，不修就无法完成验收，所以在本 Task 内修复。

## 2. 结果表

| spec | 原失败（第一条错误） | 判断 | 修改 | 第 1 次 | 第 2 次 |
| --- | --- | --- | --- | --- | --- |
| `parser-profile-review` | `storage_basename` NOT NULL 违约 | 测试过时（根因 A） | 改用共用的 `insertImportFilesSql`；失败时也会清理 | 1/1 | 1/1 |
| `dashboard`（脚本） | 4 个失败，`storage_basename` | 测试过时（A）；另有 fixture 用了 `TASK_REPORT_HTML`，而柜详情只列当前报告和面单（UNLOAD-REPORT-04） | 共用插入函数；fixture 改用当前文件类型 | 8/8 | 8/8 |
| `dashboard-drilldown`（脚本） | 2 个失败，`storage_basename` | 同上 | 同上（共用 `dashboard-exit-gate-fixture.ts`） | 3/3 | 3/3 |
| `web-ops-exit-gate` | 等待 `a[href="/inventory"]` 1800 s 超时；之后清理时读取 `storagePath` 得到 `undefined` | 测试过时（B、C） | 磁贴用 `dashboardRemainingTile`（`data-drilldown-code` + 路径前缀 + `scope=REMAINING`）；先断言响应不含 `storagePath`，再按 ID 从数据库取路径；清理改用共用函数 | 1/1 | 1/1 |
| `web-ops-inventory` | 900 s 超时（磁贴选择器）；之后 `path` 为 `undefined` | 测试过时（B、C） | 同上 | 1/1 | 1/1 |
| `web-ops-container-detail` | 找不到中文标题"报告和面单" | 测试过时（D），现行文案为"当前报告和面单" | 断言改为 `zh.ts` 现值；新增 `afterEach` 清理柜子、工人、临时用户和角色，并断言残留为 0 | 1/1 | 1/1 |
| `pallet-policy-full-stack` | 找不到旧中文提示"文件历史已刷新" | 测试过时（UNLOAD-REPORT-04 改为"当前报告/面单已替换"） | 中英文提示断言改为现值；`storagePath` 换成反向断言 + `filename` + 数据库路径；`finally` 清理两个柜子和导入 | 1/1 | 1/1 |
| `unload-report-rich-text`（`verify-unload-report-02.sh`） | `storedPath` 为 `undefined` | 测试过时（B） | 反向断言 + `originalFilename`；路径按导入 ID 查数据库 | 脚本通过 | 脚本通过 |
| `adaptive-report-layout`（`verify-unload-report-05.sh`） | **假通过**：把 `undefined` 写成存储路径 | 测试过时（B） | 同上 | 脚本通过 | 脚本通过 |
| `work-hours` | 4 个失败，`storedPath` 为 `undefined`；manifest 和 `Superseded` 的失败由它连带产生 | 测试过时（B） | 导入响应加反向断言，路径查数据库；考勤 `WageGeneratedFileResponseDto` 仍返回 `storagePath`，原有读取保留，新断言不依赖它 | 6/6 | 6/6 |
| `file-upload-unicode`（`run-file-upload-01-e2e.sh`） | 断言失败（`toBe`），由上次直接运行的残留导致 409 | 运行方式错误（E）；残留清除后，侧栏 180 ms 过渡期间测量溢出会偶发失败 | 顶部注释写明启动脚本；没有 `FILE_UPLOAD_01_RUN_ID` 时在上传前报错；溢出判断改为轮询，等布局稳定后再判断 | 通过（含脚本自带的失败探针） | 通过 |
| `detail-back-navigation`（附加） | 不适用 | 不适用 | 改用共用插入函数 | 6/6 | 6/6 |

每次运行前后都记录了 `import_files`、`containers`、`attendance_imports`、`generated_files`、`load_jobs`、`users`、`roles`、
`unloading_workers` 的行数和 `storage/` 的文件数。上表所有运行前后完全一致：112 / 230 / 12 / 232 / 112 / 99 / 25 / 56，存储文件 735。
例外是第 4 节修复前的两次脚本运行，各留下 1 个账号，已删除。

## 3. 验收标准核对

1. 11 个 spec 都按规定方式运行并通过，没有新增 `skip`、`fixme` 或 `toBeTruthy`（已用 `git diff` 中的新增行 grep 确认）。
2. `apps/web/e2e` 中只有 `fixtures/db-fixture.ts` 的 `insertImportFilesSql` 写入 `import_files`。`dashboard.spec.ts`、
   `dashboard-exit-gate-fixture.ts`、`parser-profile-review.spec.ts`、`detail-back-navigation.spec.ts` 都调用它。
   `attendance_imports` 也通过同一文件的 `insertAttendanceImportsSql` 写入。
3. 导入、报告、面单的 API 响应中，`storedPath` / `storagePath` 只出现在 `not.toHaveProperty` 反向断言里。其余出现位置是：
   fixture 的输入字段、从数据库查到的路径、考勤工资文件 DTO（规则 3 允许），以及本 Task 之外的 `pod-warehouse-list`、
   `parser-learning-wizard`（它们本来就从数据库读取）。
4. 仪表盘磁贴不再用 `a[href="/inventory"]` 定位。剩下的一处是 `locale-switch.spec.ts` 的侧栏导航，不受影响。
5. 两次运行都通过；`WEBOPS02…` 柜子数为 0；两条指定残留（导入、考勤导入）已在 2026-12-11 删除；行数不变（见第 2 节）。
6. 中途失败探针：用临时副本覆盖挂载进 `e2e-web`，没有改仓库文件。`web-ops-container-detail` 在建好 fixture 后失败，
   `web-ops-exit-gate` 在第一个业务步骤后失败。两次都在测试内完成清理，前后计数一致。
7. 直接运行 `file-upload-unicode.spec.ts`：0 ms 失败，报错为 "FILE_UPLOAD_01_RUN_ID is missing: run scripts/run-file-upload-01-e2e.sh
   instead of this spec. Nothing was uploaded."，前后计数一致。用脚本运行则完整通过。
8. `git diff --stat` 只包含 `apps/web/e2e`、`scripts/render-unload-report-02-visual.sh`、`scripts/verify-unload-report-02.sh` 和文档。
9. Web lint 0、typecheck 0、test 338/338；在 `e2e-web` 容器中对 `e2e` 目录运行 eslint 0；`scripts/healthcheck.sh` 通过；`git diff --check` 通过。
10. 见第 2 节的表。

## 4. 修复的两个过时脚本

- `scripts/render-unload-report-02-visual.sh`：`height-overflow` 用例要求 PDF 多于 1 页（"content-aware early pagination"）。
  2026-07-28 的产品决定（UNLOAD-REPORT-02 的 supersede 说明，以及 UNLOAD-REPORT-05 分页规则第 1、4 条）是 0–16 个目的仓
  固定为一张 A4，不得按估算行高提前分页。当前产品输出 1 页、16 个目的仓，是正确行为。原断言替换为更严格的两条：
  恰好 1 页，且 `HEIGHT-01` 到 `HEIGHT-16` 全部出现在渲染文本中（原来只检查首尾两条）。
- `scripts/verify-unload-report-02.sh`（`verify-unload-report-05.sh` 也调用它）：临时管理员邮箱含大写的 run ID，seed 存储时
  会转成小写，而清理和残留复核都按原样精确匹配。结果是每次运行留下 1 个账号，复核却报告 0。现在生成邮箱时就转成小写。
  修复后两个脚本各运行两次，`users` 行数不变。

## 5. 本地数据处理

- 2026-12-11，项目负责人批准"柜和结算单都删"，据此删除：8 个 `WEBOPS02-…` 柜子及其面单、托盘、工资行；本地 2026-07
  拆柜工资结算单及其 2 个文件；Task 列出的 2 条残留和对应文件；红灯运行留下的数据。
- 2026-12-17 删除本会话修复前两次脚本运行留下的 4 个临时账号（今天创建，邮箱精确匹配）。
- 2026-12-17，负责人批准清理"账号和孤立目录"。删除前逐项核对了外键引用和数据库中的路径引用，已删除：
  - 17 个账号：14 个 `e2e-web-ops-02-*`、3 个 `unload-report-02-*`。它们只有会话、角色和登录审计记录。
    同时删除只被这些账号使用的 12 个 `E2E_WEB_OPS_02_*` 角色。
  - 40 个孤立目录（数据库中没有对应的柜子或考勤导入，也没有任何存储路径引用它们）：`labels/WEBOPS02-…` 3 个、
    `labels/WEBOPS09-…` 4 个、`TSPU…` 31 个（labels 22，reports 9），以及 2 个空的 `attendance_imports/…`。
    共 59 个文件；`storage` 文件数从 735 降到 676。复核后，这几类孤立目录为 0。删除后 `users` 82、`roles` 13，健康检查通过。
- 2026-12-17，负责人确认这些也是测试数据，在一个事务中删除：
  - `unload-report-01-e2e` 名下的 12 个 `TSPU` 测试柜（2026-07-13/14 创建），以及它们的 12 个导入、108 个目的仓、
    明细行和 12 个生成文件；存储中对应的 24 个文件（原始文件、报告）。
  - 15 个 `unload-report-03/05-*` 账号，以及它们名下的 86 条修正记录和 23 个失败的 `UNLOADING_REPORT` 异步任务。
    这些修正记录都指向目的仓，不关联任何现存柜子；也没有别的表引用它们。
  - 删除后：import_files 100、containers 218、generated_files 220、users 67、roles 13，storage 文件 652。
    attendance_imports 12、load_jobs 112 不变。健康检查通过。
- 2026-12-17，负责人第三次确认（"也是测试数据"），在一个事务中删除 `unload-report-01-e2e` 账号，以及它剩下的 14 个导入。
  这 14 个导入是 14 个解析学习案例的源文件（案例由 `e2e-parser-learning-office` 于 2026-07-19/20 创建），因此一并删除：
  这些学习案例、由它们产生的 10 个未批准 `DRAFT` 模板版本、只含这些版本的 10 个模板族、10 个重放生成文件、
  10 个异步任务，以及相关的模板审计记录，还有存储中的 24 个文件（14 个原始文件、10 个重放文件）。
  该账号曾给 3 个 `e2e…` 测试账号分配过角色；这 3 个账号和角色都保留，只把 `assigned_by_id` 置空（该列允许为空）。
  删除后：import_files 86、containers 218、generated_files 210、users 66、roles 13、parser_learning_cases 13、
  parser_profile_versions 7、parser_profile_families 7，storage 文件 628。attendance_imports 12、load_jobs 112 不变。健康检查通过。
- 2026-12-17，负责人第四次确认，删除：
  - 8 个 `unload-report-…@example.invalid` 账号（2026-07-29），以及它们名下的 1222 条托盘事件、5 条修正记录和 20 个
    已成功的报告/面单任务。这些托盘事件只有 `CREATED` / `LABEL_PRINTED` 两种，`pallet_id`、`load_job_id`、
    `inventory_adjustment_id` 都为空，不影响任何柜子的库存或装车状态。修正记录和任务也不关联任何现存数据。
  - 剩下的 4 个孤立目录：`labels/WEBOPS03-…`（空）、`reports/CSNU…`（7 个文件）、2 个 2026-07 的考勤目录（各 14 个文件）。
    数据库中都没有对应记录或路径引用。考勤目录的内容没有打开查看，也没有复制。
  - 删除后：import_files 86、containers 218、attendance_imports 12、generated_files 210、load_jobs 112、users 58、
    roles 13，storage 文件 593。健康检查通过。本节列出的残留已全部清理。
- 更正第一次盘点：`LQ?U…` 目录在数据库中都有对应记录，不是孤立目录。

## 6. 观察（未立 Task）

- 考勤、拆柜工资和拆柜汇总的响应 DTO 仍声明服务器 `storagePath`；导入、报告、面单已经去掉。是否统一去掉，需要产品决定。
- `docker compose exec web pnpm --filter web lint` 不检查 `e2e/` 目录，所以本 Task 另外在 `e2e-web` 镜像中对它运行了 eslint。

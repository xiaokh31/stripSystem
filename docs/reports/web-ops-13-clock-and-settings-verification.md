# WEB-OPS-13 运营时钟渲染频率与只保留生效的设置项：验证报告

- Task：`prompts/tasks/WEB-OPS-13Operational Clock Render Rate and Effective Settings Only.md`
- 日期：2026-12-18（Claude Code 会话，`/bestar-task WEB-OPS-13`）
- 终态：`DONE`（见第 7 节）
- 改动范围：Web（时钟调度、设置页、文案）、API（设置服务与 DTO）、测试、文档。
  没有改 worker、移动端 App、Prisma schema 或 migration，没有新增 npm 依赖。

## 1. 运营时钟（Operational Clock）同一秒渲染两次

### 根因

WEB-DASHBOARD-09 起，时钟时间 = 服务器 epoch + `performance.now()` 差值，带小数。旧的
`scheduleNextTick` 用 `delayMs = 1000 - remainder`，延迟也带小数；Chromium 把小数延迟截断成整数毫秒，
定时器在秒边界前不到 1 ms 触发，把当前这一秒再渲染一遍，随后又以 0 ms 延迟连续触发。
显示的时间没有错，但渲染次数约为要求（每秒一次，WEB-OPS-04）的 1.5～1.7 倍
（WEB-E2E-02 实测 60 秒 104、93、85 次，上限 62）。

### 修复（`apps/web/src/lib/operational-clock-scheduler.ts`）

1. 记住最近一次渲染的显示秒（`Math.floor(epochMs / 1000)`）。定时器触发时如果秒数没有变化（提前触发），
   **不调用 `onTick`**，只做漂移检查，然后为剩余时间重新排程。
2. 延迟向上取整为整数毫秒，至少 1 ms（`Math.max(1, Math.ceil(1000 - remainder))`），避免 0 ms 空转。
3. 挂载、恢复可见、恢复宽度和服务器校时后的第一次渲染保持原有行为（立即渲染），同时更新"最近渲染的秒"。
4. 任何时刻最多一个待执行的定时器（`runTick` 先清空句柄再排程，原有不变）。
5. 漂移检查（`DEVICE_CLOCK_DRIFT_THRESHOLD_MS`）抽成 `checkDrift`，跳过渲染时也执行。

只靠 `Math.ceil` 不够：定时器提前或延后取决于浏览器，跳过同一秒的检查才是可靠保证（Task "不要踩的坑"）。

### 渲染次数

| 测量 | 修复前 | 修复后 |
| --- | --- | --- |
| Web unit 红灯 1（假环境：单调时钟从 1234.5678 开始，延迟被截断，0.3 ms 派发延迟，60 秒窗口） | 151 次（同一秒多次） | ≤ 61 次，没有两次在同一秒 |
| Web unit（定时器提前 0.6 ms） | 同一秒渲染 2 次 | 不渲染，重新排程整数延迟 ≥ 1 ms |
| `web-ops-clock`（Chromium，1366 宽，两个 60 秒窗口，上限 62） | 104 / 93 / 85（WEB-E2E-02） | 窗口 1：60 次，窗口 2：60 次；定时器 1 个、listener 2 个，窗口前后不变；非时钟页眉变化 0；隐藏 60 秒 0 次，恢复后立即校时 |

`web-ops-clock.spec.ts` 一行未改。

## 2. 设置项：只有后端真正读取的设置可以编辑

用户报告"后台修改区域时间保存后并没有真正修改"。规划时读代码确认：17 个设置项里只有 4 个在运行时被读取；
运营时区（Operational Time Zone）由部署配置决定，设置页保存的值没有任何代码读取。

### 17 个设置项的最终状态

| 设置项 | 状态 | API 返回的值 | `readOnlyReason` | 读取方 / 来源 |
| --- | --- | --- | --- | --- |
| `palletLengthM` | 可编辑 | 数据库值，默认 `1.0` | `null` | `PalletPolicyResolver` |
| `palletWidthM` | 可编辑 | 数据库值，默认 `1.2` | `null` | `PalletPolicyResolver` |
| `unloadingWageOceanContainerRateCad` | 可编辑 | 数据库值，默认 `300` | `null` | `UnloadingWageService.rateForClassification` |
| `unloadingWageUsToCanadaTransferRateCad` | 可编辑 | 数据库值，默认 `360` | `null` | `UnloadingWageService.rateForClassification` |
| `operationalTimeZone` | 只读 | `operationalTimeZone()`（`OPERATIONAL_TIME_ZONE` → `TZ` → `America/Edmonton`） | `DEPLOYMENT_CONFIG` | API 部署配置 |
| `qrTargetSizeMm` | 只读 | `25` | `SYSTEM_FIXED` | worker 面单固定 `qrBoxMm=25`（业务规则 15） |
| `duplicateImportPolicy` | 只读 | `block` | `SYSTEM_FIXED` | 导入一律以 `DUPLICATE_IMPORT` 拒绝 |
| `manualCorrectionPolicy` | 只读 | `audit_required` | `SYSTEM_FIXED` | 修正一律记录审计，没有审批流程 |
| `inventorySource` | 只读 | `backend_state` | `SYSTEM_FIXED` | 剩余库存只由后端计算 |
| `runtimeMode` | 只读 | `docker_compose` | `SYSTEM_FIXED` | Docker Compose 全栈 |
| `reportTemplateName` | 只读 | `Company Excel template` | `SYSTEM_FIXED` | 仅说明 |
| `backupPolicy` | 只读 | `Daily PostgreSQL backup before schema migrations.` | `SYSTEM_FIXED` | 仅说明 |
| `storagePolicy` | 只读 | `Persistent upload, report, and label file storage.` | `SYSTEM_FIXED` | 仅说明 |
| `siteName` | 只读 | `Bestar Warehouse Office` | `SYSTEM_FIXED` | 仅说明，没有页面显示 |
| `deliveryPhase` | 只读 | `Production`（默认值由 `P5 Pilot Ready` 改为 `Production`，待决问题 1） | `SYSTEM_FIXED` | 仅说明，仪表盘不显示 |
| `labelWidthMm` | 只读（不变） | `150` | `SYSTEM_FIXED` | 业务规则 14 |
| `labelHeightMm` | 只读（不变） | `100` | `SYSTEM_FIXED` | 业务规则 14 |

API 行为（`apps/api/src/settings/settings.service.ts`）：

- `GET /api/settings/operational`：只读项的 `value` 是系统实际使用的值，**不读数据库**（查询只取 4 个可编辑键）；
  `updatedAt`/`updatedById` 为 `null`；只读下拉的 `options` 只有这一个值；新增稳定字段 `readOnlyReason`。
  现有英文 `label`/`description` 字段保留（Web 不用它们显示）。
- `PATCH /api/settings/operational`（Task 中写作 `PUT /api/settings`，实际路由是这个）：先检查所有键，
  任何只读键 → 400 `SETTING_NOT_EDITABLE`（`details.key` 为第一个，`details.keys` 为全部只读键），
  在验证任何值和写库之前整体失败；只含可编辑键的请求照常保存，审计与 `settingsRevision` 不变。
- 数据库 `operational_settings` 中只读键的旧行保留不动，没有 migration，没有删除。

Web 行为（`/settings`）：

- 只读项禁用；下面显示本地化原因：`SYSTEM_FIXED` → "由系统固定，不能在这里修改。" /
  "Fixed by the system. It cannot be changed here."；`DEPLOYMENT_CONFIG` → "由部署配置决定。要修改，需要修改部署配置并重启服务。" /
  "Set by the deployment configuration. To change it, change the deployment configuration and restart the services."。
  只读项不再显示"默认值：{value}"。
- 只读值按目录显示并随语言切换（复用已有译文："公司 Excel 模板"、"Bestar 仓库办公室"、"数据库结构迁移前执行每日 PostgreSQL 备份。"、
  "持久化上传、报告和面单文件存储。"、"生产环境"、"阻止重复上传"、"必须审计"、"后端/数据库状态"、"Docker Compose 全栈"、
  "卡尔加里 / 埃德蒙顿"）。没有目录项的值（例如部署配置成未列出的 IANA 时区）原样显示，不拼接另一种语言。
- 时区不一致警告：页面比较 API 返回的 `operationalTimeZone` 和 Web 自己的 `OPERATIONAL_TIME_ZONE`，不同时在该项下显示本地化警告并列出两个值；
  只在 hydration 之后渲染（浏览器端的值只有在浏览器里才知道），一致时不显示任何内容。
- "载入默认值"只暂存可编辑项；保存只提交可编辑项（原有 `editableValuesFromDraft`，移到
  `components/settings/operational-settings-flow.ts`）。

### 修改的字段说明（en + zh）

| 设置项 | 原说明 | 新说明 |
| --- | --- | --- |
| `siteName` | Name shown to office and warehouse users. / 显示给办公室和仓库用户的名称。 | Name of this warehouse site, for reference. Other pages do not show it. / 本仓库站点的名称，仅供参考，其他页面不显示。 |
| `deliveryPhase` | Current rollout stage shown on the dashboard. / 仪表盘显示的当前上线阶段。 | Current rollout stage of this system, for reference. / 本系统当前的上线阶段，仅供参考。 |
| `operationalTimeZone` | IANA time zone used for local warehouse timestamps. / 本地仓库时间戳使用的 IANA 时区。 | IANA time zone in which business times are shown and grouped into work days and pay months. / 显示业务时间、划分工作日和工资月份所用的 IANA 时区。（与 `CONTEXT.md` "Operational Time Zone" 一致） |

其余 14 项说明逐项核对后与事实相符，未改。API 定义里的英文 `description` 同步改成上面的新英文。

### Web 构建不带 `NEXT_PUBLIC_OPERATIONAL_TIME_ZONE`（现状，本 Task 不改）

`infra/docker/web.Dockerfile` 构建时没有传入 `NEXT_PUBLIC_OPERATIONAL_TIME_ZONE`，所以浏览器端 bundle 始终使用默认值
`America/Edmonton`；`compose.local.yml` 只在 web 运行时环境里设置它（只影响服务端渲染）。API 和 worker 读
`OPERATIONAL_TIME_ZONE`，移动端写死 `America/Edmonton`，永久 MDT 规则只对 `America/Edmonton` 实现。
因此部署时区实际上只能是 `America/Edmonton`；如果有人只改了 API 的环境变量，设置页会出现时区不一致警告。

### 后续约束

**以后新增可编辑设置，必须同时有在运行时读取它的后端代码和覆盖该读取的测试。** 没有读取方的设置只能是只读
（`SYSTEM_FIXED` 或 `DEPLOYMENT_CONFIG`），值来自代码或部署配置，不能来自 `operational_settings` 中的旧行。

## 3. 改写的测试及原因

| 测试 | 改动 | 原因 |
| --- | --- | --- |
| `apps/web/tests/operational-clock.test.ts` | 新增 2 个测试；假环境增加可选的 `initialMonotonicMs`、`truncateDelays`、`dispatchLatencyMs`、`earlyFireMs` | 红灯 1。原有 4 个测试一行断言未改，默认行为与原假环境相同 |
| `apps/web/tests/operational-settings-read-only.test.ts`（新） | 只读值本地化、未知值原样显示、原因文案、时区不一致判断与文案、只提交可编辑项 | 红灯 3 与验收 6 |
| `apps/api/src/settings/settings.service.spec.ts` | 新增"部署时区""4 个可编辑 + 13 个只读""只读键不写库""混合请求整体失败"；`deliveryPhase` 默认值改为只读 `Production`；保存用例从 `deliveryPhase`/`qrTargetSizeMm` 改为两个工资单价；非法数字用例从 `qrTargetSizeMm` 改为海柜单价 | 红灯 2；这些键已不可编辑 |
| `apps/api/test/settings.e2e-spec.ts` | 读取用例断言 17 项的状态、值和原因，并预置旧数据库值（`deliveryPhase = P2 Office` 等）；保存用例只发可编辑键；新增"逐个只读键 400、混合请求 400 且没有写库、只含可编辑键成功"；`deliveryPhase: Unsupported` 改为海柜单价 `-1` → `SETTING_VALUE_TOO_SMALL` | 验收 4、5；已没有可编辑的下拉项 |
| `apps/web/tests/admin-localization.test.ts` | `siteName` 说明改为新文案，新增 `deliveryPhase` 说明不提仪表盘 | 验收 9 |
| `apps/web/tests/api-client-admin.test.ts` | 示例字段从 `deliveryPhase` 改为海柜单价，补 `readOnlyReason` | `deliveryPhase` 已不可编辑 |
| `apps/web/e2e/settings.spec.ts` | 第一个用例改为：4 个可编辑项启用并有默认值行，13 个只读项禁用、显示对应原因、没有默认值行；改海柜单价和托盘尺寸、保存、刷新仍在；切换中文后只读文本随语言切换、没有英文残留；结束时经 API 恢复为开始时读到的 4 个值。OFFICE 用例补两项禁用断言 | 原用例修改 `siteName`/`deliveryPhase`/`qrTargetSizeMm`，这些已只读 |
| `apps/web/e2e/pallet-policy-full-stack.spec.ts` | `DEFAULT_SETTINGS` 和恢复只含托盘长宽，不再提交 `qrTargetSizeMm`；仍断言 QR 为 25 并新增 `editable: false` | 验收 8 |

## 4. 测试结果（Docker）

所有命令都在容器内运行（`api`、`web` 已用本 Task 的源码重建，`restart nginx`，`e2e-web` 已重建）。

| 检查 | 结果 |
| --- | --- |
| 红灯 1（Web unit，旧调度代码） | 失败：`expected at most 61 renders, got 151`；提前 0.6 ms 用例同一秒渲染 2 次。原有 4 个时钟测试通过 |
| 红灯 2（API unit，旧设置服务） | 7 个用例失败（部署时区、17 项状态、只读键不写库、3 个混合请求、`deliveryPhase` 默认值） |
| 红灯 3（Web unit） | 编译失败：本地化只读值、原因文案、时区比较的函数都不存在（旧设置页直接显示原始英文值） |
| 时钟 unit（修复后） | 6/6 通过（原 4 个断言未改 + 新 2 个） |
| API lint / typecheck | 0 / 0（lint `--fix` 对两个测试文件的换行调整已写回源码） |
| API unit `test --runInBand` | 62 个 suite、545 个测试全部通过 |
| API E2E `test:e2e --runInBand` | 28 个 suite、185 个测试全部通过（`settings.e2e-spec.ts` 4/4） |
| Web lint / typecheck / test | 0 / 0 / 346/346 |
| `e2e/` 在 `e2e-web` 镜像中 eslint、`tsc --noEmit` | 都通过 |
| `scripts/run-web-e2e.sh --check` | `Manifest OK: 41 specs` |
| `scripts/run-web-e2e.sh --run-id webops13-20261218 web-ops-clock settings pallet-policy-full-stack brand-identity locale-switch core-pages dashboard-clock-integrity` | 7/7 PASS（另有 `dashboard-09-fixture-cleanup` 随脚本 PASS），`RESIDUE` 0，runner exit 0；耗时：`web-ops-clock` 388 s、`settings` 42 s、`pallet-policy-full-stack` 108 s、`brand-identity` 44 s、`locale-switch` 99 s、`core-pages` 25 s、`dashboard-clock-integrity` 62 s |
| `scripts/healthcheck.sh` | 通过 |
| `git diff --check` | 无输出 |

没有运行：全量 runner（约 70 分钟，Task 不要求）、worker 测试（没有改 worker）。

## 5. 数据与部署前后对比

- `operational_settings`：部署前（重建 `api` 前）15 行，跑完全部 spec 后 15 行；15 个值全部相同。
  `updated_at` 只有 4 个可编辑键变化（`palletLengthM`、`palletWidthM` 和两个工资单价：设置页保存与 spec 结束时的恢复），
  11 个只读键的行没有被改动。没有 migration，没有删除。
- runner 的行数和存储文件数：运行前后一致（`Rows and storage files, run start -> now: unchanged`）；
  只增长的审计/会话表：`auth_audit_events` +30、`native_auth_sessions` +44、`native_refresh_tokens` +44（设计如此）。
- `storage_dirs` 242 → 244：`dashboard-clock-integrity` 脚本（本 Task 未改）在专用测试月份
  `storage/unloading_wage_settlements/2001-01/` 下留下 2 个空目录（与 WEB-E2E-02 记录的现象相同）。
  已按字面路径 `rmdir` 删除，回到 242。
- 本地 E2E 管理员 `e2e-admin@example.invalid` 用 seed 重设了密码（仅本地，密码只在会话 scratchpad）。

## 6. 截图

`settings.spec.ts` 第三个用例按 en / zh-CN × 浅色 / 深色 × 390 / 768 / 1366 / 1920 截图（runner 结果目录
`web-e2e-results/webops13-20261218/settings/playwright/unload-pallet-08-settings-*.png`，git 忽略）。人工查看了
en / zh-CN 浅色 1366×768 与 zh-CN 390×844：中文页面除专有名词和单位（Settings API、SHA-256、PostgreSQL、Docker Compose、QR、mm、CAD）外
全部是中文，英文页面全部是英文，没有混语；13 个只读项为灰色禁用并显示对应原因，只有 4 个可编辑项显示"默认值"行；
没有时区不一致警告（本地 API 与 Web 都是 `America/Edmonton`）。

## 7. 结论

**`DONE`**。验收 1～13 逐条：

1. 红灯 1 通过，原 4 个时钟测试断言未改。
2. `web-ops-clock` 经 runner 通过，spec 未改，两个 60 秒窗口各 60 次（≤ 62），`RESIDUE` 为 0。
3. `brand-identity`、`dashboard-clock-integrity`（经脚本）通过。
4. `GET`：可编辑项正好 4 个，13 个只读项的值和原因符合业务规则 3，只读下拉只有一个选项；预置的旧库值（`deliveryPhase = P2 Office` 等）不影响返回（unit + API E2E）。
5. `PATCH`：每个只读键 400 `SETTING_NOT_EDITABLE`；混合请求整体失败且没有写库；只含可编辑键成功（API E2E）。
6. API 返回 `operationalTimeZone()`（unit 用 `OPERATIONAL_TIME_ZONE=America/Vancouver` 验证）；一致不警告、不一致显示本地化警告（Web unit）。
7. `settings.spec.ts`（en + zh-CN）通过：只读项禁用、显示原因、没有默认值行，文本只读值随语言切换，海柜单价保存后刷新仍在，结束时恢复为开始时读到的值。
8. `pallet-policy-full-stack` 通过，不再提交只读键，结束后恢复为开始时读到的值。
9. `siteName`、`deliveryPhase` 说明已改（en + zh），`operationalTimeZone` 说明一并改为与 `CONTEXT.md` 一致，见第 2 节表格。
10. 行数和值不变，页面保存后只有可编辑项的 `updated_at` 改变（第 5 节）。
11. `locale-switch`、`core-pages` 通过；截图无混语（第 6 节）。
12. `WEB-E2E-02` 已改为 `DONE`（Task 文件、任务索引、完成度报告和其报告结论一致）。
13. 没有新增依赖；没有改 worker、移动端、schema 或 migration。

本 Task 没有外部验收项。生产主机随下一次代码更新获得此改动：部署后设置页显示系统实际值，生产库中这些键的旧值保留但不再显示。

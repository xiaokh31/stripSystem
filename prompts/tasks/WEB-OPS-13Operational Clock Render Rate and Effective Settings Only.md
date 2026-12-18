# 执行 WEB-OPS-13：Operational Clock Render Rate and Effective Settings Only

Task-Status: DONE

> 2026-12-18 DONE（Claude Code `/bestar-task`）：时钟提前触发且秒数未变时不渲染、延迟向上取整，`web-ops-clock` 原样通过
> （两个 60 秒窗口各 60 次）；设置页只有托盘长宽和两个拆柜工资单价可编辑，其余 13 项只读并显示系统实际值和本地化原因，
> `PATCH` 含只读键整体 400 `SETTING_NOT_EDITABLE`；`WEB-E2E-02` 已改为 DONE。报告：
> `docs/reports/web-ops-13-clock-and-settings-verification.md`。

> 2026-12-18 规划（claude-code product planning）。两个问题合在一个 Task（用户要求）：
> 1. 运营时钟（Operational Clock）同一秒渲染两次，导致 `web-ops-clock` 失败、`WEB-E2E-02` 为 `BLOCKED`；
> 2. 用户报告"后台修改区域时间保存后并没有真正修改"。读代码确认：运营时区和另外 10 个设置项保存后没有任何代码读取。
> 用户决定（2026-12-18）：时区改为只读并显示实际生效的值；另外 10 个不生效的设置也在本 Task 一并改为只读；时钟只修重复渲染。

## 优先级与前置任务

- 优先级：P2 办公室界面正确性（用户报告 + WEB-E2E-02 阻塞项）。
- 前置任务：`WEB-E2E-02Full Playwright Baseline and Runner.md` 的改动已经完成（状态 `BLOCKED`，唯一原因是本 Task 要修的缺陷）。
  规划时这些改动还没有提交，其中包括本 Task 也要改的 `apps/web/e2e/pallet-policy-full-stack.spec.ts`。
  建议业主先提交 WEB-E2E-02；没有提交时，必须在其基础上修改并保留它的全部改动。
- 后续任务：无。不得自动开始其他 Task。本 Task 通过后按"范围"第 8 条关闭 `WEB-E2E-02`。
- 执行期间不能有其他会话在同一个工作区重建镜像或运行 Playwright。

## 必须读取与使用

- `AGENTS.md`、`CONTEXT.md`（"Operational Time Zone"、"Operational Clock"）、`prompts/agents/business-logic-agent.md`
- `.codex/skills/nextjs-pwa-ui/SKILL.md`、`.codex/skills/nestjs-prisma-api/SKILL.md`、`.codex/skills/qa-regression/SKILL.md`
- `prompts/tasks/WEB-OPS-04Efficient Live Operational Clock.md`（每秒一次的性能要求）
- `docs/reports/web-e2e-02-full-baseline.md` 第 4 节（时钟根因与实测数据）、`docs/runbooks/web-e2e.md`、`apps/web/e2e/manifest.tsv`
- 代码（时钟）：`apps/web/src/lib/operational-clock-scheduler.ts`、`apps/web/src/components/layout/operational-clock.tsx`、
  `apps/web/tests/operational-clock.test.ts`、`apps/web/e2e/web-ops-clock.spec.ts`
- 代码（设置）：
  - `apps/api/src/settings/{settings.service.ts,settings.service.spec.ts,pallet-policy.resolver.ts,dto/operational-settings-response.dto.ts}`、
    `apps/api/test/settings.e2e-spec.ts`
  - `apps/api/src/common/operational-time.ts`（`operationalTimeZone()`）、`apps/web/src/lib/date-time.ts`（`OPERATIONAL_TIME_ZONE`）
  - `apps/web/src/app/settings/page.tsx`、`apps/web/src/components/settings/operational-settings-form.tsx`、
    `apps/web/src/lib/i18n/operational-settings-labels.ts`、`apps/web/src/lib/api-client.ts`（设置相关类型）
  - `apps/web/tests/{api-client-admin,admin-localization}.test.ts`、`apps/web/e2e/{settings,pallet-policy-full-stack}.spec.ts`
- `apps/web/src/lib/i18n/locales/{en,zh}.ts`：设置页已有的译法（如"运营时区""公司 Excel 模板""默认值：{value}"）。

## 用户报告与已确认现象

### A. 运营时钟同一秒渲染两次

- `web-ops-clock.spec.ts` 要求 60 秒内渲染不超过 62 次（WEB-OPS-04：每秒一次）。WEB-E2E-02 实测 104、93、85 次，每次都失败。
  一次 20 秒 probe：30 次渲染里有 9 次与上一次是同一秒（例如 `…30.000` 之后又在 `…30.999` 渲染）。
- 根因（WEB-E2E-02 报告第 4 节）：WEB-DASHBOARD-09 起时间基准是"服务器 epoch + `performance.now()` 差值"，带小数；
  `scheduleNextTick` 的 `delayMs = 1000 - remainder` 也带小数，Chromium 截断小数延迟，定时器在秒边界前约 1 ms 触发，
  先把当前这一秒再渲染一遍，不到 1 ms 后再触发一次。显示的时间是对的，用户看不出来，但渲染次数是要求的 1.5～1.7 倍。
- 同类扫描（2026-12-18）：`apps/web/src` 和 `apps/mobile-scan-app/src` 中只有这一个"对齐到秒边界"的定时器，其他
  `setTimeout`/`setInterval` 都是固定整数延迟，不受影响。

### B. 后台设置保存后不生效

`/settings` 的"运营设置"共 17 项，其中 15 项可编辑，保存时写入 `operational_settings` 表。2026-12-18 读代码确认，只有 4 项在运行时被读取：

| 设置项 | 读取方 | 结论 |
| --- | --- | --- |
| `palletLengthM`、`palletWidthM` | `PalletPolicyResolver` | 生效，保持可编辑 |
| `unloadingWageOceanContainerRateCad`、`unloadingWageUsToCanadaTransferRateCad` | `unloading-wage.service.ts` | 生效，保持可编辑 |
| `labelWidthMm`、`labelHeightMm` | 已经是只读 | 不变 |
| `operationalTimeZone` | 无。API 用环境变量 `OPERATIONAL_TIME_ZONE` → `TZ` → 默认值；Web 用 `NEXT_PUBLIC_OPERATIONAL_TIME_ZONE`（`web.Dockerfile` 构建时没有传入，浏览器端始终是默认值）；worker 用环境变量；移动端写死 `America/Edmonton`；永久 MDT 规则只对 `America/Edmonton` 实现 | **不生效**（用户报告的问题） |
| `siteName`、`deliveryPhase`、`qrTargetSizeMm`、`duplicateImportPolicy`、`manualCorrectionPolicy`、`reportTemplateName`、`inventorySource`、`runtimeMode`、`backupPolicy`、`storagePolicy` | 无 | **不生效**（同类问题） |

另外：

- 有两项说明文字与事实不符：`siteName`"显示给办公室和仓库用户的名称"（没有任何页面显示）、`deliveryPhase`"仪表盘显示的当前上线阶段"（仪表盘不显示）。
- 几个下拉选项是系统根本没有的行为：`duplicateImportPolicy = warn`（实际一律以 `DUPLICATE_IMPORT` 拒绝）、
  `manualCorrectionPolicy = admin_approval`（没有审批流程）、时区 Vancouver/Toronto/UTC。
- `qrTargetSizeMm` 可在 20～40 之间修改，但 worker 面单固定 `qrBoxMm=25`（业务规则 15）。
- 文本类设置（如备份策略）在中文界面直接显示英文句子；改为只读后它们成为系统文案，必须本地化。
- 本地库 `operational_settings` 中 15 个可编辑项各有一行（例如 `deliveryPhase = Production`）。生产库的值未知。

## 范围

做：

1. **时钟：** 修 `operational-clock-scheduler.ts`，使运行中的时钟每个显示秒只渲染一次（见业务规则 1）。不改显示格式、
   服务器同步、漂移阈值和可见性逻辑。
2. **设置 API：** 除上表 4 个生效项外，其余 13 项全部 `editable: false`（新增 11 项，加上原有的 2 项标签尺寸），
   `value` 是系统实际使用的值（业务规则 3），新增稳定字段 `readOnlyReason`。
3. **设置页：** 只读项禁用并说明原因；文本类只读值本地化显示；下拉只显示实际值；时区不一致时警告（业务规则 4～6）。
4. **说明文字：** 修正与事实不符的字段说明（en + zh）。
5. **测试：** 改写把"不生效的设置"当作可编辑来测的用例（`settings.service.spec.ts`、`settings.e2e-spec.ts`、
   `settings.spec.ts`、`pallet-policy-full-stack.spec.ts`，以及其他被它影响的 web unit），说明每处改动的原因。
6. **术语：** `CONTEXT.md` 已在规划时加入 "Operational Time Zone"、"Operational Clock"，实现与之不符时先停下来报告。
7. **文档：** 报告、操作手册（见"文档同步"）。
8. **关闭 WEB-E2E-02：** 验收 2 通过后，只把 `WEB-E2E-02` 的状态改为 `DONE` 并记录证据（Task 文件、任务索引、完成度报告、
   其报告 `docs/reports/web-e2e-02-full-baseline.md` 的结论），不做该 Task 的其他工作。

非目标：

- 不让时区在后台可切换，不支持多站点，不改部署时区。不把 `NEXT_PUBLIC_OPERATIONAL_TIME_ZONE` 改成 Web 构建参数
  （只在报告和手册中写明现状）。
- 不为这些只读设置实现新行为（仪表盘显示阶段、页面显示站点名、重复导入警告模式、修正审批、可调 QR 尺寸等）。
- 不删除 `operational_settings` 中已有的行，不加 migration，不改 schema。
- 不改 worker、移动端 App、`operational-time.ts` / `date-time.ts` 的时区规则。不把 UTC-6 改回 MST。
- 不改 WEB-OPS-04 的性能指标，也不改 `web-ops-clock.spec.ts` 的断言。

## 业务与交互规则

1. **时钟每秒一次：** 时钟运行时，每个显示秒（`Math.floor(epochMs / 1000)`）最多调用一次 `onTick`，即使定时器
   提前或延后触发、即使单调时钟带小数。定时器提前触发、秒数没有变化时，不渲染，直接为剩余时间重新排程。
   任何时刻最多一个待执行的定时器。挂载、恢复可见、恢复宽度和服务器校时后的第一次渲染保持现有行为。
   漂移检查（`DEVICE_CLOCK_DRIFT_THRESHOLD_MS`）不能因为跳过渲染而停止。
2. **只有生效的设置可编辑：** 一个设置项只有在后端运行时真的读取它时才能编辑。本 Task 后可编辑的只有
   `palletLengthM`、`palletWidthM`、`unloadingWageOceanContainerRateCad`、`unloadingWageUsToCanadaTransferRateCad`。
   以后新增可编辑设置，必须同时有读取它的代码和测试（写进报告的"后续约束"）。
3. **只读项的值是系统实际使用的值，不是数据库里的旧值：**

   | 设置项 | 只读值 | `readOnlyReason` |
   | --- | --- | --- |
   | `operationalTimeZone` | API 的 `operationalTimeZone()`（实际生效的部署配置） | `DEPLOYMENT_CONFIG` |
   | `qrTargetSizeMm` | `25`（与 worker 面单一致） | `SYSTEM_FIXED` |
   | `duplicateImportPolicy` | `block` | `SYSTEM_FIXED` |
   | `manualCorrectionPolicy` | `audit_required` | `SYSTEM_FIXED` |
   | `inventorySource` | `backend_state` | `SYSTEM_FIXED` |
   | `runtimeMode` | `docker_compose` | `SYSTEM_FIXED` |
   | `reportTemplateName`、`backupPolicy`、`storagePolicy`、`siteName` | 现有默认值 | `SYSTEM_FIXED` |
   | `deliveryPhase` | `Production`（生产主机已于 2026-12-10 上线；默认值由 `P5 Pilot Ready` 改为 `Production`，见待决问题 1） | `SYSTEM_FIXED` |
   | `labelWidthMm`、`labelHeightMm` | `150`、`100`（不变） | `SYSTEM_FIXED` |
   | 4 个可编辑项 | 数据库值或默认值（不变） | `null` |

   - 只读的下拉项，response 中的 `options` 只包含这一个实际值。
   - 数据库中这些键的旧行保留不动，API 读取时忽略。`updatedAt` / `updatedById` 对只读项为 `null`（现有行为）。
   - `PUT /api/settings` 带任何只读键：整体返回 400 `SETTING_NOT_EDITABLE`，不写入任何一项（包括同一请求里的可编辑项）。
4. **只读原因：** 设置页在每个只读项下显示一句本地化说明，按 `readOnlyReason` 取文案：
   `SYSTEM_FIXED` →"由系统固定，不能在这里修改"；`DEPLOYMENT_CONFIG` →"由部署配置决定。要修改，需要修改部署配置并重启服务"。
   最终译法以 `zh.ts` 已有风格为准。只读项不再显示"默认值：{value}"。
5. **只读值本地化：** 文本或下拉类只读值按目录 key 显示（复用已有译文，例如"公司 Excel 模板"、"Bestar 仓库办公室"），
   切换语言时跟着切换；没有对应 key 的值（例如部署配置成未列出的 IANA 时区）原样显示该值，不拼接另一种语言。
6. **时区不一致警告：** 设置页比较 API 返回的 `operationalTimeZone` 与 Web 自己的 `OPERATIONAL_TIME_ZONE`。不相同时，
   在该项下显示本地化警告，列出两个值，提示修改部署配置。相同时不显示任何额外内容。
7. **保存行为：** 保存按钮只提交可编辑项（现有 `editableValuesFromDraft` 行为），保存成功后只有可编辑项的
   `updated_at` 改变。托盘尺寸和工资单价的保存效果、审计和 `settingsRevision` 不变。
8. **说明文字如实：** 字段说明不能声称系统没有的效果。至少修正 `siteName`、`deliveryPhase` 两项；逐项检查其余说明，
   修改的在报告中列出。

## i18n 硬门禁

- API 只返回稳定值：`editable`、`readOnlyReason` 枚举、设置键和原始值，不返回界面句子。现有 `label`/`description`
  英文字段保持原样（Web 不用它们显示）。
- Web 新增文案（两种只读原因、时区不一致警告等）同时进入 `en.ts` 和 `zh.ts`。修改的字段说明同时修改 en / zh。
  新词先在 `zh.ts` 查已有译法（"运营时区""部署""系统"等），不要另起译名。
- 切换语言后同一时刻只显示一种语言；只读文本值不能在中文界面显示英文句子。
- `apps/web/tests/i18n.test.ts`、`admin-localization.test.ts` 等目录完整性测试必须通过。

## 修改前必须建立的红灯

1. Web unit（`operational-clock.test.ts`）：假环境的单调时钟从带小数的值开始（例如 `1234.5678`），`scheduleTimer`
   模拟 Chromium 把小数延迟截断后触发。运行 60 秒，断言 `onTick` 次数不超过 61，且任何两次 `onTick` 不在同一个显示秒。
   在当前代码上必须失败。
2. API unit（`settings.service.spec.ts`）：在测试进程内设置 `OPERATIONAL_TIME_ZONE=America/Vancouver`，数据库假数据存
   `operationalTimeZone = America/Edmonton`，断言字段 `editable: false`、`value = America/Vancouver`、
   `readOnlyReason = DEPLOYMENT_CONFIG`；`PUT` 含 `siteName` 返回 `SETTING_NOT_EDITABLE` 且没有写库。当前代码上必须失败。
3. Web unit：只读文本值在 `zh-CN` 下显示中文译文（例如 `reportTemplateName`），在当前代码上必须失败。

## 验收标准

1. 时钟 unit：红灯 1 通过；原有 4 个时钟测试不改断言仍通过（需要调整的写明原因）。
2. `scripts/run-web-e2e.sh web-ops-clock` 通过，`web-ops-clock.spec.ts` 一行未改，60 秒窗口渲染次数 ≤ 62，`RESIDUE` 为 0。
   报告记录实测次数。
3. 时钟相关回归通过：`brand-identity`、`dashboard-clock-integrity`（经 runner 调用其脚本）。
4. `GET /api/settings`：可编辑项正好是业务规则 2 的 4 项；其余 13 项 `editable: false`，`value` 和 `readOnlyReason`
   符合业务规则 3 的表；只读下拉的 `options` 只有一个值。数据库中的旧值（例如 `deliveryPhase = P2 Office`）不影响返回值。
5. `PUT /api/settings`：任何只读键返回 400 `SETTING_NOT_EDITABLE`；混合请求（一个可编辑 + 一个只读）整体失败，可编辑项没有写入；
   只含可编辑项的请求照常成功。API E2E 覆盖这三种情况。
6. 时区：API 返回的值等于 `operationalTimeZone()`（unit 用环境变量覆盖验证）；设置页在两边一致时不显示警告，
   不一致时显示本地化警告（web unit 覆盖）。
7. 设置页（Playwright `settings.spec.ts`，en + zh-CN）：只读项禁用、显示对应原因、不显示默认值行；文本只读值随语言切换；
   修改一个可编辑项（例如海柜拆柜单价）保存后刷新仍在，测试结束恢复为测试开始时读到的值。
8. 托盘尺寸仍可编辑并生效：`pallet-policy-full-stack` 通过，且不再提交任何只读键；结束后设置值恢复为开始时读到的值。
9. 字段说明：`siteName`、`deliveryPhase` 的 en / zh 说明不再声称会显示在某处；其他修改的说明在报告中列出。
10. 部署前后 `operational_settings` 的行数和值不变（没有 migration，没有删除）；通过页面保存一次后，只有可编辑项的 `updated_at` 改变。
11. i18n：`locale-switch`、`core-pages` 通过；en / zh 截图（设置页 1366、390）中没有混语。
12. `WEB-E2E-02` 已按"范围"第 8 条改为 `DONE`，三处状态一致。
13. 没有新增 npm 依赖；没有改 worker、移动端、schema 或 migration。

## 测试命令（Docker）

```bash
C="docker compose -f infra/docker/compose.local.yml"
$C up -d --build api web
$C restart nginx
$C exec -T api pnpm --filter api lint        # --fix 只在容器内生效，需要保留的格式修正写回源码
$C exec -T api pnpm --filter api typecheck
$C exec -T api pnpm --filter api test --runInBand
$C exec -T api pnpm --filter api test:e2e --runInBand
$C exec -T web pnpm --filter web lint
$C exec -T web pnpm --filter web typecheck
$C exec -T web pnpm --filter web test
$C --profile e2e build e2e-web
scripts/run-web-e2e.sh --check
scripts/run-web-e2e.sh web-ops-clock settings pallet-policy-full-stack brand-identity locale-switch core-pages dashboard-clock-integrity
scripts/healthcheck.sh
git diff --check
```

- Playwright 只经 `scripts/run-web-e2e.sh` 运行（凭据由用户在自己的 shell 中 export，不写进文件）。在 zsh 中用
  `bash -c` 或函数包装 `$C`。
- 改了 `e2e/` 下的文件，在 `e2e-web` 镜像中跑 eslint 和 tsc（`pnpm --filter web lint` 不覆盖 `e2e/`）。
- 不要求全量 runner（约 70 分钟）；如有时间可以跑，如实记录。

## 文档同步

- 新建 `docs/reports/web-ops-13-clock-and-settings-verification.md`，并在 `.gitignore` 加 `!` 白名单。内容：时钟根因与修复、
  修复前后渲染次数；17 个设置项的最终状态表（可编辑 / 只读、实际值、原因）；改写的测试及原因；
  "以后新增可编辑设置必须有读取代码和测试"的约束；Web 构建不带 `NEXT_PUBLIC_OPERATIONAL_TIME_ZONE` 的现状说明。
- `docs/runbooks/warehouse-operator-manual.md`：加一小节"运营设置"，说明哪些可以改、只读项的含义、时区不一致警告怎么处理。
- 更新本 Task 状态、任务索引和完成度报告；按"范围"第 8 条更新 `WEB-E2E-02`。

## 待决问题（不阻塞执行，按默认值做）

1. `deliveryPhase` 只读值：默认 `Production`。如果业主希望显示别的阶段，或者希望把站点名称、上线阶段这类不影响系统的项目
   直接从设置页移除，另立 Task。
2. 生产库中这些键的旧值未知；本 Task 不读取、不修改它们，部署后页面统一显示系统实际值。

## 不要踩的坑

- 不要通过放宽 `web-ops-clock.spec.ts` 的 62 次上限或加 `retries` 来"修复"。
- 不要只用 `Math.ceil` 而不处理提前触发：定时器的提前/延后取决于浏览器，跳过同一秒的检查才是可靠的保证。
- spec 改了设置时，恢复为它开始时读到的值，不要恢复成写死的默认值（WEB-E2E-02 的教训，行数检查发现不了）。
- `api` 的 lint 带 `--fix`，只改容器内文件；格式修正要写回源码。
- `up -d --build api web` 后先 `restart nginx` 再跑 Playwright，否则可能 502。

## 终态规则

- `DONE`：全部验收标准通过，测试真实运行。本 Task 没有外部验收项。
- `BLOCKED`：只有出现无法在本 Task 范围内解决的产品缺陷或环境问题时才可以用，写清原因和建议的新 Task。
- 不得自动开始下一个 Task。

## 完成证据（2026-12-18）

- 时钟：`operational-clock-scheduler.ts` 记住最近渲染的显示秒，提前触发时只做漂移检查并重新排程；延迟 `Math.max(1, Math.ceil(1000 - remainder))`。
  红灯 1 在旧代码上 151 次、修复后 ≤ 61 次且没有同秒重复；原 4 个时钟测试断言未改。
- 设置：API 只读项值来自代码或 `operationalTimeZone()`，不读数据库旧行（查询只取 4 个可编辑键）；新增 `readOnlyReason`；
  `PATCH /api/settings/operational`（Task 正文写作 `PUT /api/settings`）先检查键，任何只读键整体 400，不写库。
  Web 只读项禁用、显示本地化原因和本地化值，不显示默认值行；时区不一致警告只在 hydration 后渲染。
  `siteName`、`deliveryPhase`、`operationalTimeZone` 的 en/zh 说明已改。
- 测试（Docker）：API lint 0、typecheck 0、unit 62/545、`test:e2e` 28/185；Web lint 0、typecheck 0、test 346/346；
  `e2e/` eslint、tsc 通过；runner `webops13-20261218`：`web-ops-clock`、`settings`、`pallet-policy-full-stack`、`brand-identity`、
  `locale-switch`、`core-pages`、`dashboard-clock-integrity` 全部 PASS，`RESIDUE` 0；healthcheck 通过；`git diff --check` 无输出。
- 数据：`operational_settings` 15 行与值部署前后不变，只有 4 个可编辑键的 `updated_at` 改变。没有 migration、schema、worker、移动端或依赖改动。

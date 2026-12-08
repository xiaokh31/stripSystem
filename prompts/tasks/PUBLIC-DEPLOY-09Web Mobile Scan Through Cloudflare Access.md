# 执行 PUBLIC-DEPLOY-09：Web Mobile Scan Through Cloudflare Access

## 优先级与执行状态

- 优先级：P1。切换到云端后，这是仓库扫码的唯一生产入口。
- Task-Status: DONE（2026-12-08；证据 `docs/reports/public-deploy-09-web-mobile-access-verification.md`。
  Access 模拟 runner `scripts/run-public-deploy-09-access-emulator.sh` Chromium 8/8 通过，每个托盘最多一个 `LOADED`；
  修复过程中发现并修正公网 listener/middleware 的 `Permissions-Policy: camera=()` 会禁用摄像头。
  真机、真实 Access 应用和真实网络的扫码验证属于 PUBLIC-DEPLOY-10。）
- 前置任务：`PUBLIC-DEPLOY-05` 已 `DONE`（用于在云端 profile 下验证）。本 Task 与 06–08 没有代码依赖，
  但按编号顺序执行。
- 只执行本 Task。达到终态后更新本文件、任务索引、完成度报告、专项验证报告和 `HANDOFF.md`。

## 背景与产品决定

- 2026-12-04 产品决定（`docs/product/07-free-cloud-deployment-plan.md` 第 5 节决定 2）：
  **扫码先用网页扫码页**。设备用浏览器打开公网域名的 `/mobile`，先通过 Cloudflare Access 登录，
  再用 Bestar 账号登录。每个扫码人员都要加入 Access 允许名单。
- 原生扫码 App 按局域网设计，Cloudflare runbook 禁止把 Access 凭据写进 App。切换后原生 App 不再用于
  生产扫码；以 WARP 让原生 App 连云端（方案 B）以后另立 Task。service token 方案（方案 C）不采用。
- 现有 Web `/mobile` 已具备：
  - 摄像头扫码：`BarcodeDetector`，不支持时回退到 `jsqr`（`mobile-scan-panel.tsx`）；
  - 扫码枪/手工输入；
  - 离线队列：浏览器本地保存，`shouldQueueOfflineScan` 只在 `API_NETWORK_ERROR` 时入队
    （`offline-scan-queue.ts`）；
  - Bestar 会话过期时提示"重新登录后再同步"，队列保留在本地。
- Cloudflare Access 是 Bestar 之外的另一层身份门禁，它的会话（`CF_Authorization` cookie）会按 Access
  应用设置的时长过期。过期后，同源 API 请求会被 Access 重定向到跨域的登录页。浏览器 `fetch` 跟随跨域
  重定向时通常抛出 `TypeError`，`api-client.ts` 会把它当成 `API_NETWORK_ERROR`。

## 待验证的风险（修改前必须建立红灯或证明不存在）

在本地模拟 Access 行为（见"必须新增/更新的测试"），先记录当前真实表现：

1. Access 会话过期后扫码：扫码是否进入离线队列、界面是否只显示"无法连接 API"，而没有提示用户重新通过
   Access 登录。如果是这样，用户会以为是网络故障，队列会一直同步失败。
2. 重新通过 Access 登录（整页跳转）后回到 `/mobile`：离线队列是否完整保留并能同步，是否有重复扣减库存。
3. 同步过程中 Access 过期：已同步和未同步的条目是否正确区分，重放时是否保持幂等。
4. 公网 HTTPS 下摄像头权限、`BarcodeDetector`/`jsqr` 回退和扫码枪输入是否都正常。
5. Bestar 会话过期与 Access 会话过期同时或先后发生时，提示是否清楚、是否只显示一种语言。

## 必须读取与使用

- `AGENTS.md`、`HANDOFF.md`、`CONTEXT.md`
- `prompts/agents/business-logic-agent.md`
- `.codex/skills/bestar-handoff/SKILL.md`
- `.codex/skills/warehouse-scan-flow/SKILL.md`
- `.codex/skills/nextjs-pwa-ui/SKILL.md`
- `.codex/skills/auth-rbac/SKILL.md`
- `.codex/skills/qa-regression/SKILL.md`
- `prompts/tasks/PUBLIC-DEPLOY-03OCI Always Free ARM64 Cloud Canonical Profile.md`
- `prompts/tasks/PUBLIC-DEPLOY-05Cloud Single-Host Compose Profile.md` 及其专项报告
- `docs/product/07-free-cloud-deployment-plan.md`
- `docs/runbooks/cloudflare-named-tunnel-deployment.md`（Access 相关章节）
- `docs/runbooks/warehouse-operator-manual.md`
- `apps/web/src/components/mobile/`（`mobile-scan-panel.tsx`、`offline-scan-queue.ts`、`load-job-flow.ts`）
- `apps/web/src/app/mobile/`
- `apps/web/src/lib/api-client.ts`
- `apps/web/src/lib/i18n/locales/en.ts`、`zh.ts`、`apps/web/src/lib/i18n/status-labels.ts`
- `apps/web/e2e/pilot-unloading-scan.spec.ts`、`public-tunnel-local.spec.ts`、`locale-switch.spec.ts`

## 实现要求

### 1. 区分"Access 身份过期"和"网络不可用"

- 在 Web API client 层识别 Access 身份过期（例如对 API 请求使用 `redirect: "manual"` 并识别
  `opaqueredirect`，或根据 Access 实际返回的状态码识别；以本地模拟和 Cloudflare 官方文档为准，
  不要依赖未经验证的假设）。识别结果映射为新的 stable code（建议 `PUBLIC_EDGE_AUTH_REQUIRED`），
  不再混同为 `API_NETWORK_ERROR`。
- 扫码遇到 Access 身份过期时：扫码进入离线队列，**不改变库存**；界面提示"需要重新登录身份验证"，
  并提供按钮整页跳转（reload 当前页），让 Access 完成登录后回到 `/mobile`。
- 回到 `/mobile` 后，离线队列完整保留并可同步；同步继续使用现有的幂等扫码事务，不得重复扣减库存。
- 真正的网络不可用仍按 `API_NETWORK_ERROR` 处理，行为不变。
- 不在前端保存或伪造任何 Access token，不读取 `CF_Authorization` 的值。

### 2. 其他 Web 页面

- 办公室页面（导入、报告、下载等）遇到 Access 身份过期时，也应提示重新登录，而不是显示泛化的网络错误。
  只改 API client 的公共分类和全局提示，不逐页打补丁；改动范围和受影响页面写进报告。

### 3. 公网 HTTPS 下的扫码能力

- 在 HTTPS 公网 profile 下验证摄像头扫码（`BarcodeDetector` 和 `jsqr` 两条路径）、扫码枪输入和手工输入。
- 设备摄像头权限被拒绝时，界面给出本地化提示，并能继续用扫码枪或手工输入。

### 4. 运维说明

- 在仓库操作员手册（`docs/runbooks/warehouse-operator-manual.md`）增加"用浏览器扫码"的步骤：
  打开公网域名的 `/mobile`、Access 登录、添加到主屏幕（如适用）、Access 过期时如何重新登录、离线队列的含义。
- 在 Cloudflare runbook 中说明 Access 应用会话时长的建议（覆盖一个完整班次，避免扫码中途过期），以及
  扫码人员加入允许名单的流程。真实名单和邮箱不写入仓库。

## Strict i18n 硬门禁

1. 新增的提示（Access 身份过期、重新登录按钮、摄像头权限被拒绝等）全部同时写入 `en.ts` 和 `zh.ts`，
   沿用 `zh.ts` 已有的译法；API 和 client 分类只产生 stable code。
2. 中文界面只显示中文，英文界面只显示英文；SSR 首帧、hydration、刷新、语言切换、离线队列同步和重新登录
   往返后都不得出现另一种语言、raw code 或英文闪现。
3. 界面不得显示 Cloudflare 团队域名、Access 应用 ID、cookie 名称、IP 或其他基础设施信息。
4. 测试必须覆盖新增状态在 en 和 zh-CN 下的显示。

## 必须新增/更新的测试

- Web unit：API client 对"Access 身份过期"的分类；`shouldQueueOfflineScan` 和错误提示在新 code 下的行为；
  真正的网络错误行为不变。
- 本地 Access 模拟：新增仅用于测试的 overlay（参照 `compose.public-dual-ingress-test.yml` 的做法），
  在 nginx public listener 前模拟"Access 会话有效 / 已过期"两种状态。过期时 API 请求被重定向到另一个
  origin 的登录页，整页访问可以完成"登录"后返回。
- Chromium E2E（390 宽度移动视口，en 和 zh-CN）：
  1. 正常扫码成功，库存只扣减一次；
  2. Access 过期后扫码 → 进入离线队列、库存不变、显示重新登录提示；
  3. 重新登录后同步 → 库存只扣减一次，队列清空；
  4. 同步中途过期 → 已同步条目不重复、未同步条目保留；
  5. 断网 → 仍按原有离线逻辑处理；
  6. 摄像头权限被拒绝 → 本地化提示，扫码枪/手工输入可用。
  摄像头路径可以用 Chromium 的 fake media stream 加一段二维码视频验证，无法自动化的部分写明并列入 10 的
  真机门禁。
- 回归：`pilot-unloading-scan.spec.ts`、`locale-switch.spec.ts`、`public-tunnel-local.spec.ts`。

## Docker-only 验证

```bash
C="docker compose -f infra/docker/compose.local.yml"

$C up -d --build web api
$C exec -T web pnpm --filter web lint
$C exec -T web pnpm --filter web typecheck
$C exec -T web pnpm --filter web test
$C exec -T api pnpm --filter api test --runInBand

$C --profile e2e build e2e-web
$C --profile e2e run --rm -T e2e-web pilot-unloading-scan.spec.ts --project=chromium
$C --profile e2e run --rm -T e2e-web locale-switch.spec.ts --project=chromium
# 新增的 Access 模拟 spec 和 overlay 启动命令按实现写进报告
scripts/test-cloud-compose-contract.sh
scripts/healthcheck.sh
```

测试账号和密码由用户在自己的 shell 中 export，不写进文件。E2E 产生的测试数据必须清理，不得污染业务数据。

## 验收标准

1. Access 身份过期被识别为独立的 stable code，不再显示为"无法连接 API"。
2. 过期时扫码进入离线队列、不改变库存，并提示重新登录；重新登录后同步成功，库存只扣减一次。
3. 同步中途过期不会造成重复扣减或丢失。
4. 真正的网络不可用、Bestar 会话过期的原有行为不变。
5. 公网 HTTPS 下摄像头扫码、扫码枪和手工输入都可用；摄像头被拒绝时有本地化提示。
6. 新增文案全部进入 `en.ts` 和 `zh.ts`，en / zh-CN 各自只显示一种语言，没有基础设施信息泄露。
7. 操作员手册和 Cloudflare runbook 已补充浏览器扫码和 Access 会话时长说明，不含真实名单或邮箱。
8. 专项报告 `docs/reports/public-deploy-09-web-mobile-access-verification.md`（加入 `.gitignore` 白名单）
   记录红灯结果、修复后结果、测试数量，不含 secret 或真实数据。

## 非目标

- 不修改原生扫码 App，不实现 WARP/方案 B，不使用 service token。
- 不修改扫码业务规则、库存计算或幂等规则。
- 不配置真实 Cloudflare Access 应用或名单（10 负责外部配置）。

## 终态规则

- 仓库实现和全部自动化通过后返回 `DONE`。真实设备、真实 Access 和真实网络下的扫码验证属于 10 的外部门禁。
- 下一个 Task：`PUBLIC-DEPLOY-10OCI Provisioning Rehearsal and Cutover Exit Gate.md`（不在本 Session 启动）。

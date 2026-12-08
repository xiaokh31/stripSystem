# PUBLIC-DEPLOY-09 Web Mobile Scan Through Cloudflare Access — 验证报告

- Task：`prompts/tasks/PUBLIC-DEPLOY-09Web Mobile Scan Through Cloudflare Access.md`
- 日期：2026-12-08（America/Edmonton）
- 终态：`DONE`（仓库实现与全部自动化通过；真机、真实 Access 与真实网络属于 `PUBLIC-DEPLOY-10`）
- 本报告不含 secret、真实账号、邮箱、团队域名或真实业务数据。测试账号由 runner 随机生成并在结束时删除。

## 1. Cloudflare Access 行为依据

来源：Cloudflare 官方文档（2026-12-08 读取）。

- `developers.cloudflare.com/cloudflare-one/identity/users/session-management/`（AJAX 一节）：
  "You can configure Access to provide a 401 response on sub-requests with an expired session token."
  需要给 AJAX 请求加 `X-Requested-With: XMLHttpRequest`。文档只对**过期**会话说明 401。
- 同页：Application session "range from immediate timeout to one month. The default value is 24 hours."；
  global session "between 15 minutes and one month. The default value is 24 hours."
- 文档没有写明缺少会话时的状态码。实际观察和 runbook 第 9.1 节的现场记录（匿名 HEAD 得到 Access 302
  跳到团队域名）一致：缺少会话时是跨域 302。
- `.../authorization-cookie/cors/`：未登录的跨域简单请求表现为 CORS 错误，所以 `fetch` 跟随这个 302
  时会抛 `TypeError`。旧代码把它当成 `API_NETWORK_ERROR`。

据此确定的分类规则（`apps/web/src/lib/public-edge-auth.ts`）只作用于**浏览器内的同源 API 请求**：

| 边缘响应 | 浏览器看到的结果 | 分类 |
| --- | --- | --- |
| 会话过期 + `X-Requested-With: XMLHttpRequest` | `401`，且不是 Bestar JSON 错误体（没有字符串 `code`） | `PUBLIC_EDGE_AUTH_REQUIRED` |
| 会话缺失或过期、未带 AJAX 头 | 跨域 `302`；`redirect: "manual"` 下为 `opaqueredirect` | `PUBLIC_EDGE_AUTH_REQUIRED` |
| Bestar API 的 `401`（JSON `{code: "UNAUTHENTICATED", ...}`） | 不变，仍走 Bestar refresh | `UNAUTHENTICATED` 等（不变） |
| `fetch` 抛错（断网、DNS、连接重置） | 不变 | `API_NETWORK_ERROR`（不变） |

服务端渲染（SSR）请求和跨域 API base（仅开发环境）不加 AJAX 头，也不改 `redirect`。前端不读取、
不保存、不伪造任何 Access cookie 或 token。

## 2. 本地 Access 模拟

- `infra/nginx/public-access-emulator.conf`（仅测试用）：TLS nginx，放在 `nginx:8080` 公网 listener 前面。
  有效 cookie 时转发；过期 cookie 加 AJAX 头时返回 `401`；其他情况 `302` 到另一个 origin
  （`access-login-emulator`）的登录页。登录页立即经 `/cdn-cgi/access/authorized` 设置会话并回到原路径。
- `infra/docker/compose.public-access-emulator-test.yml`：叠加在 `compose.local.yml` +
  `compose.public.yml` + `compose.cloudflare-tunnel.yml` 之上，profile `public-deploy-09-test`，不发布主机端口。
- `scripts/run-public-deploy-09-access-emulator.sh`：生成一次性 TLS 证书和临时管理员，先验证模拟器自身的
  合同（200 / 401 / 302 / 302 / 登录往返），再依次跑 `prepare`、`scan`、`camera` 三个阶段，最后断言"每个托盘最多
  一个 `LOADED` 事件"，并清理全部导入、托盘、装车任务、托盘事件、生成文件、存储文件和账号。
  `PUBLIC_DEPLOY_09_PHASES` 可以只跑部分阶段；`PUBLIC_DEPLOY_09_BUILD=0` 复用已有镜像（用于红灯基线）。

## 3. 红灯（修改前）

先用已提交代码（`9ed8cbc`）构建的 web 镜像跑 `PUBLIC_DEPLOY_09_BUILD=0 PUBLIC_DEPLOY_09_PHASES="prepare scan"`，
新 Web unit 测试在旧代码下无法编译（模块不存在）。证据：`test-results/public-deploy-09/red/`（git-ignored）。

| 风险 | 旧行为（实测） |
| --- | --- |
| 1. Access 过期后扫码 | 正常扫码成功；Access 过期后再扫，界面显示 "Scan queued offline" / `OFFLINE_SCAN_QUEUED`，与断网完全相同，没有任何重新登录提示（en、zh-CN 两个语言都是这样）。 |
| 2/3. 重新登录、同步中途过期 | 没有重新登录入口，因风险 1 失败而无法继续；同步循环会把过期请求标为 failed 并继续请求后续条目。 |
| 4. 公网 HTTPS 摄像头 | 公网 listener 和 Web middleware 都发送 `Permissions-Policy: camera=()`，**公网 HTTPS 下摄像头被禁用**；即使授予权限也只显示 "Camera permission was denied or unavailable."（修复前的 camera 阶段同样失败）。 |
| 5. 提示语言 | 办公室页面遇到 Access 过期只有各自的通用失败文案，没有全局提示。 |

红灯结果：`prepare` 1 passed；`scan` 阶段 6 个用例全部失败（en/zh-CN × 扫码过期、摄像头拒绝、办公室上传），
失败点分别是缺少 "Scan saved: identity check required"、缺少新的摄像头拒绝文案、缺少 "Identity check expired" 横幅。

## 4. 实现

1. **API client 公共分类**（`apps/web/src/lib/api-client.ts`、`public-edge-auth.ts`）：同源浏览器请求加
   `X-Requested-With: XMLHttpRequest` 并使用 `redirect: "manual"`；`request()`、Bestar refresh 请求和 XHR 上传
   都在 Bestar 401 refresh **之前**识别边缘响应，抛出 `PUBLIC_EDGE_AUTH_REQUIRED`，同时派发
   `bestar:public-edge-auth-required` 事件。
2. **全局提示**（`apps/web/src/components/layout/public-edge-auth-banner.tsx`，挂在根 `layout.tsx`）：任何页面收到
   该事件时显示"身份验证已过期"和"重新登录"按钮，按钮整页 reload，由 Access 完成登录后回到原页面。
   办公室页面因此不再逐页修改：所有经 `api-client` 的浏览器请求（`fetch` 和 XHR 上传）都覆盖到，包括导入、
   报告/面单生成、柜子详情操作、装车任务、库存、管理页等客户端调用。SSR 数据加载不经过边缘，不受影响。
   页面原有的局部错误文案（各页 `API_NETWORK_ERROR` 映射表）保持不变，横幅是唯一新增的全局提示。
3. **移动扫码**（`mobile-scan-panel.tsx`、`offline-scan-queue.ts`、`load-job-flow.ts`）：
   - `shouldQueueOfflineScan` 对 `PUBLIC_EDGE_AUTH_REQUIRED` 也返回 true：扫码进入本地队列、不改库存，提示
     "扫码已保存，需重新登录身份验证"，并带"重新登录"按钮；不显示 raw code。
   - 同步中遇到边缘过期：当前条目保持 `pending`（`lastError = PUBLIC_EDGE_AUTH_REQUIRED`），停止同步循环，提示
     "同步已暂停，需重新登录身份验证"，并且**不调用** `router.refresh()`（否则 RSC 请求被 302，整页跳走，提示消失）。
   - 重新登录后点"同步队列"，沿用原有幂等扫码事务。
   - `isOfflineScanAuthError` 排除边缘 code，Bestar 会话过期的原有提示不变。
4. **摄像头**：`Permissions-Policy` 改为 `camera=(self), geolocation=(), microphone=()`（`nginx.public.conf`、
   `shared/public-listener.conf`、`apps/web/src/middleware.ts`）。只允许同源使用摄像头，麦克风和定位仍然禁用；
   API 响应头保持 `camera=()`（API 不渲染文档）。拒绝摄像头时显示"摄像头权限被拒绝或不可用。请使用扫码枪或手工输入。"，
   并把焦点放回扫码输入框。
5. **i18n**：新增 10 条文案，同时写入 `en.ts` 和 `zh.ts`，沿用已有译法（"重新登录""同步队列""扫码枪""手工输入"）。
   界面不显示 cookie 名、团队域名、`cdn-cgi`、IP 或 `PUBLIC_EDGE_AUTH_REQUIRED`。

## 5. 修复后结果（实际运行）

| 检查 | 结果 |
| --- | --- |
| `scripts/run-public-deploy-09-access-emulator.sh`（prepare + scan + camera） | 模拟器合同 PASS；Chromium 8/8 passed；`LOADED events: 18; pallets with more than one: 0`；清理完成 |
| Web `typecheck` / `lint` / `test` | 通过；unit 299/299（新增 `tests/public-edge-auth.test.ts` 9 个用例） |
| API `test --runInBand` | 52 suites，441/441 |
| 回归 `pilot-unloading-scan.spec.ts`、`locale-switch.spec.ts`、`public-tunnel-local.spec.ts`（Chromium，临时账号，运行后删除） | 3/3 passed |
| `scripts/test-cloud-compose-contract.sh` | PASS（正向 + 负向 mutation） |
| `scripts/healthcheck.sh` | passed |
| shellcheck（`mirror.gcr.io/koalaman/shellcheck:stable`）对新 runner | 无告警 |
| `git diff --check` | 通过 |

Chromium E2E（390×844 视口，en 和 zh-CN 各跑一遍）覆盖 Task 要求的 6 个场景：

1. 正常扫码成功，`loaded-pallets` 和进度只增加一次。
2. Access 过期（AJAX 401）以及 Access 会话缺失（跨域 302）后扫码：进入队列、库存不变、出现重新登录提示，
   没有"无法连接 API"，没有另一种语言，也没有基础设施信息。
3. 点"重新登录"：整页经模拟登录页往返，回到同一扫码页，队列完整保留；同步后该托盘只扣减一次，队列清空。
4. 同步中途过期（第 1 条同步响应返回后立刻让会话过期）：第 1 条只同步一次，其余 2 条保留为 pending；重新登录后
   再同步，全部只扣减一次。
5. 真实网络失败（`internetdisconnected`）仍然走原有离线队列，不出现边缘提示；恢复后同步只扣减一次。
6. 摄像头权限被拒绝：显示本地化提示，手工输入扫码成功。
   摄像头成功路径：Chromium fake camera 播放 runner 用 worker 的 `qrcode` 生成的真实托盘 QR 视频，en 走 `jsQR`
   （Linux Chromium 没有 `BarcodeDetector`）；zh-CN 注入测试用 `BarcodeDetector` 验证 native 分支的接线；
   两者都确认 `isSecureContext`、文档头 `camera=(self)`，并且库存只扣减一次。

另外，办公室上传（XHR）在 Access 过期时显示全局横幅，点"重新登录"往返后横幅消失（en、zh-CN）。

## 6. 限制与外部门禁（属于 PUBLIC-DEPLOY-10）

- 真实 Cloudflare Access：在真实应用上用 `curl -I` / 浏览器确认过期会话的 AJAX 请求返回 401、缺少会话返回
  302，并在真实手机上验证"重新登录"往返（IdP + MFA 需要人工操作）。
- 真机：Android Chrome / iOS Safari 上的 native `BarcodeDetector` 解码、摄像头权限弹窗、扫码枪输入、
  "添加到主屏幕"、真实网络断开与恢复。
- Access 应用 session 设置（建议至少覆盖一个班次，默认 24 小时）以及扫码人员允许名单的配置。
- 仍未覆盖：XHR 上传遇到**缺少** Access 会话（跨域 302）时，XHR 只能报 `onerror`，会显示为网络错误；过期会话
  （带 AJAX 头的 401）已覆盖。`operational-clock` 直接 `fetch("/api/health")`，不经过 `api-client`，过期时只是
  时钟停止刷新。
- 页面局部错误文案仍是各页原有的通用失败文案（与全局横幅同时显示）；按 Task 要求只改公共分类和全局提示。

## 7. 复跑命令

```bash
scripts/run-public-deploy-09-access-emulator.sh
# 只跑部分阶段：PUBLIC_DEPLOY_09_PHASES="prepare scan" scripts/run-public-deploy-09-access-emulator.sh
docker compose -f infra/docker/compose.local.yml exec -T web pnpm --filter web test
```

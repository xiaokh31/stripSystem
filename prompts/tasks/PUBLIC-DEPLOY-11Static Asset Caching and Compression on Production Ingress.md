# 执行 PUBLIC-DEPLOY-11：Static Asset Caching and Compression on Production Ingress

Task-Status: CODE_COMPLETE_EXTERNAL_VERIFICATION_PENDING

> 2026-12-19 代码完成（Claude Code，`/bestar-task PUBLIC-DEPLOY-11`）：本地验收第 1–12 条通过，证据见
> `docs/reports/public-deploy-11-ingress-performance-verification.md`。只剩第 13 条：业主在生产主机上按"外部验证"一节做更新前后
> 对比和局域网 / 外网回归，脱敏记录填进报告第 8 节后改为 `DONE`。

> 2026-12-19 规划（claude-code product planning）。用户报告"通过 cloudflare 通道外网访问，速度很慢"。只读诊断确认：生产 nginx 的
> 两个入口给所有响应都加了 `Cache-Control: no-store`，带内容哈希的 `/_next/static/` 文件也被禁止缓存，浏览器每次完整打开页面都要
> 重新下载全部 JS/CSS；API 返回的 JSON 没有压缩；`cloudflared` 只能用半个 CPU。
> 用户决定（2026-12-19）：三项合成一个 Task；生产的局域网入口（80）和公网入口（8080）一起改；`cloudflared` 的 CPU 上限固定提高到 1；
> 业务页面、`/api`、下载文件继续 `no-store`，Cloudflare 的缓存规则和 Access 不变；完成需要生产更新前后的现场对比。

## 优先级与前置任务

- 优先级：P2 生产可用性（外网用户体验）。
- 前置任务：无。规划时 HEAD `93e8b72`，工作区干净。
- 后续任务：无。不得自动开始其他 Task。如果现场数据显示主要原因是线路（节点距离、QUIC/HTTP2）或办公室上传带宽，另行规划，不在本 Task 内处理。
- 本 Task 的 runner 会把本地 `api`、`web`、`nginx` 重建成 public 模式再恢复。执行期间不能有其他会话在同一个工作区重建镜像、运行
  Playwright 或 public 模式脚本。

## 必须读取与使用

- `AGENTS.md`、`prompts/agents/business-logic-agent.md`
- `.codex/skills/docker-local-deploy/SKILL.md`、`.codex/skills/qa-regression/SKILL.md`、`.codex/skills/auth-rbac/SKILL.md`（入口与 CSRF 边界）
- `docs/adr/0005-single-writer-public-access-and-cloud-hosting.md`
- `prompts/tasks/PUBLIC-DEPLOY-02Cloudflare Tunnel Local Canonical Pilot.md`（禁止缓存的范围：authenticated HTML、API、Excel/PDF/label/wage
  下载、private error body）、`PUBLIC-DEPLOY-04…`（双入口登录）、`PUBLIC-DEPLOY-09…`（Access 模拟器和浏览器扫码）
- `docs/runbooks/cloudflare-named-tunnel-deployment.md` 第 2、10、11、13.2、16 节（中英文两部分）
- `docs/runbooks/public-access-and-free-cloud-deployment.md`（"private responses carry `Cache-Control: no-store`"和"Disable cache for the
  entire authenticated hostname"两段）
- `docs/runbooks/web-e2e.md`、`apps/web/e2e/manifest.tsv`
- 配置：
  - `infra/nginx/nginx.public.conf`（生产：局域网 80 inline + include 公网 8080）、`infra/nginx/shared/{public-listener,upstreams}.conf`
  - `infra/nginx/nginx.cloud.conf`（cloud profile，`ON_HOLD`，同样 include `public-listener.conf`）
  - `infra/nginx/nginx.conf`（本地开发，不改）、`infra/nginx/{public-access-emulator,public-edge-emulator}.conf`（测试替身）
  - `infra/docker/{compose.public.yml,compose.cloudflare-tunnel.yml,compose.public-access-emulator-test.yml,compose.public-dual-ingress-test.yml}`
- 脚本：`scripts/verify-cloudflare-tunnel-contract.sh`、`scripts/verify-cloudflare-tunnel-local-integration.sh`、
  `scripts/test-cloud-compose-contract.sh`、`scripts/run-public-deploy-04-dual-ingress.sh`、`scripts/run-public-deploy-09-access-emulator.sh`、
  `scripts/update-production.ps1`（只读，确认上线流程）
- 代码（只读）：`apps/web/src/middleware.ts`（matcher）、`apps/web/e2e/{public-deploy-09-access-scan,public-deploy-05-cloud-profile}.spec.ts`

## 用户报告与已确认现象

用户报告："通过 cloudflare 通道外网访问，速度很慢。"现场数据（用户在哪、哪些页面慢、首次打开还是刷新也慢）还没有收集。

规划时只读确认（本地开发栈，局域网入口，未接触生产主机和 Cloudflare）：

1. `infra/nginx/nginx.public.conf` 的局域网 server（80）和 `shared/public-listener.conf`（8080）都有
   `add_header Cache-Control "no-store" always;`，作用于所有响应。
2. Next.js（`next start`）给存在的 `/_next/static/` 文件返回 `Cache-Control: public, max-age=31536000, immutable`，给不存在的返回
   404 和 `private, no-cache, no-store, max-age=0, must-revalidate`。nginx 的 `add_header` 不替换上游的头，所以生产响应里有两个
   `Cache-Control`，`no-store` 生效，浏览器每次完整加载页面都重新下载全部 JS/CSS。
3. `/login` 一个页面引用 12 个静态文件，原始 980 KB，gzip 后约 280 KB；`.next/static/chunks` 共 2.3 MB。登录后的页面没有测量。
4. Next 已经压缩 HTML、RSC 和静态文件。API 没有压缩中间件，nginx 没有 `gzip`，`/api` 的 JSON 以原始大小经过隧道（主机上传带宽）。
5. `apps/web/src/middleware.ts` 的 matcher 是 `/((?!.*\\..*).*)`，带点号的路径（静态文件）不经过中间件。
6. `compose.cloudflare-tunnel.yml` 中 `cloudflared` 为 `cpus: "0.50"`、`mem_limit: 256m`；`verify-cloudflare-tunnel-contract.sh` 断言
   `$c.cpus == 0.5`。协议未指定（默认 QUIC，失败时回退）。
7. Cloudflare 上有一条对整个 hostname 的 Bypass cache 规则（runbook 第 10 节），保持不变。
8. `update-production.ps1` 先 `stop cloudflared nginx web api`，再 `up -d --no-build --wait`；`cloudflared` 配置变化时会被重建。
9. `test-cloud-compose-contract.sh` 把 `nginx.cloud.conf` 和 `shared/*.conf` 拼在一起检查：只允许 `listen 8080;`，出现
   `X-Bestar-Browser-Ingress lan` 即失败。`public-deploy-05-cloud-profile.spec.ts` 断言公网 `/api/health` 的 `cache-control` 恰好是 `no-store`。

## 范围

1. 生产 nginx 两个入口（`nginx.public.conf` 的 80 和 `shared/public-listener.conf` 的 8080）：`/_next/static/` 不再加 `no-store`，透传
   Next 的缓存头。cloud profile 因为共用 `public-listener.conf` 会随之改变，这是预期的。
2. 同两个入口：nginx 对 JSON 响应做 gzip。
3. `compose.cloudflare-tunnel.yml`：`cloudflared` `cpus` 改为 `"1.00"`，同步改合同测试。
4. 测试：新增一个 public 模式 runner（建议 `scripts/run-public-deploy-11-ingress-performance.sh`），包含响应头 / 压缩检查和一个 Chromium
   spec（建议 `apps/web/e2e/public-deploy-11-static-cache.spec.ts`，在 `manifest.tsv` 登记为 `script`）；按需扩展
   `verify-cloudflare-tunnel-local-integration.sh`。
5. 文档、报告、Task、索引、完成度报告、`HANDOFF.md`。

## 非目标

- 不改 `apps/api`、`apps/web/src`、`apps/mobile-scan-app` 的源码，不加 `compression` 等依赖，不改 schema。
- 不改本地开发用的 `infra/nginx/nginx.conf`。
- 不改 Cloudflare 后台：不删、不改 Bypass cache 规则，不加 Cache Everything、Worker、APO，不动 Access/MFA，不买 Argo。
- 不改 `cloudflared` 协议、连接数、`mem_limit` 和其他加固项；cloud profile 的 compose 不改。
- 不缓存 `public/` 下没有内容哈希的文件（`/favicon.ico`、`/images/…`），不缓存 HTML、RSC、`/api`、下载文件。
- 不做 Service Worker、预加载、拆包或其他前端性能优化。

## 业务与技术规则

1. **只放开 `/_next/static/`。** 两个生产入口上，只有路径以 `/_next/static/` 开头的响应不再由 nginx 加 `no-store`，缓存头完全来自 Next。
   其余路径（HTML、带 `RSC: 1` 头的请求、`/api/*`、Web 下载路由、`/favicon.ico`、`/images/…`、重定向、错误页、413）保持现状，仍为 `no-store`。
2. **非 2xx 不得被缓存。** `/_next/static/` 下的 404 等响应必须不可缓存（Next 自带 `no-store`，要有测试）。禁止用
   `proxy_hide_header Cache-Control` + `add_header … immutable always` 的写法，那会让 404 也被缓存一年。
3. **其他安全头不能丢。** nginx 规则：一个 `location` 里只要写了任何 `add_header`，server 级的 `add_header` 就全部不再继承。静态文件的响应仍须带
   `X-Content-Type-Options`、`Referrer-Policy`、`X-Frame-Options`、`Permissions-Policy`，8080 还须带 `Strict-Transport-Security`，与改动前相同。
4. **入口语义不变。** 静态文件 location 的 `proxy_set_header`（`X-Bestar-Browser-Ingress`、`X-Forwarded-Proto`、`CF-Connecting-IP` 清空或透传等）
   与同一入口的 `location /` 完全一致。公网 / 局域网 marker、CORS、CSRF、Cookie、trusted proxy、`client_max_body_size 100m` 和 413 合同都不变。
5. **压缩只针对 JSON。**
   - `gzip_types` 只加 JSON（`application/json`，以及代码里实际出现的 `application/*+json`）；`gzip_min_length` 1024；`gzip_vary on`；
     `gzip_proxied any`（经隧道的请求可能带 `Via` 头，默认的 `off` 会让它们不被压缩）。
   - 已经带 `Content-Encoding` 的上游响应（Next 的 HTML/RSC/静态文件）不得被二次压缩。nginx 默认总是包含 `text/html`，要用测试证明没有二次编码。
   - Excel（`.xlsx`/`.xls`）、PDF、图片、zip、`application/octet-stream` 等下载绝不由 nginx 压缩：字节、`Content-Type`、
     `Content-Disposition`、`Content-Encoding` 与改动前相同。
   - 请求不带 `Accept-Encoding: gzip` 的客户端得到未压缩响应。
   - 不为 `/api/auth/` 单独关闭压缩：公网浏览器一侧本来就由 Cloudflare 压缩，局域网是明文 HTTP，origin 压缩不增加暴露面。如果执行中发现某个 JSON 响应
     同时含有密钥和用户可控的回显内容，停下来记入报告和待决问题，不要自行扩大范围。
6. **`cloudflared` CPU。** `cpus` 固定为 `"1.00"`；合同测试断言随之改为 1；其余加固断言不放宽。
7. **上线方式不变。** 生产仍用 `scripts\update-production.cmd`。`nginx.public.conf` 是单文件 bind mount：`git pull` 后，没有重启或重建的 nginx
   仍可能读旧文件。要确认 `update-production.ps1` 的 stop → up 流程能读到新配置，结论写进报告；读不到就在 runbook 写明需要的步骤，不改脚本行为。
8. **不引入新的用户可见文案或 stable code。**

## i18n 硬门禁

- 本 Task 不应新增或修改任何 Web 可见文案、API 文案或 stable code。若确实需要，必须同时进入 `apps/web/src/lib/i18n/locales/{en,zh}.ts`，
  API 只返回 stable code。
- 新 Chromium spec 只断言网络行为，不断言界面文字；如果需要定位元素，用已有的 en/zh 文案或 role，不写死单一语言。
- 回归：`locale-switch` 必须通过（runner 跑），证明压缩和缓存没有影响语言切换（语言 cookie 和 RSC 请求仍不被缓存）。

## 修改前必须建立的红灯

在旧配置上先跑新测试，确认失败，并把失败输出摘要写进报告：

1. 头检查：public 模式下，8080 和 80 上一个存在的 `/_next/static/…js` 带 `no-store`（或两个 `Cache-Control`）→ 断言失败。
2. 压缩检查：已登录的一个 ≥ 1 KB 的 `/api` JSON（例如容器列表），带 `Accept-Encoding: gzip` 和 `Via: 1.1 test` → 没有 `Content-Encoding` → 断言失败。
3. `verify-cloudflare-tunnel-contract.sh` 按新期望（`cpus == 1`）→ 在旧 compose 上失败。
4. Chromium（经 HTTPS Access 模拟器）：同一页面第二次完整加载时，`/_next/static/` 请求仍到达 nginx（用 nginx access log 计数或 CDP
   `fromDiskCache`/`fromMemoryCache` 判断）→ 断言失败。

## 验收标准

1. 两个入口上，存在的 `/_next/static/` 文件返回 200，只有一个 `Cache-Control`，值为 Next 的 `public, max-age=31536000, immutable`，不含 `no-store`；
   安全头与改动前一致（8080 含 HSTS）。
2. 两个入口上，不存在的 `/_next/static/…` 返回 404，`Cache-Control` 含 `no-store`，不含 `immutable`。
3. 两个入口上，以下仍为 `no-store`：`/login`、一个已登录页面、带 `RSC: 1` 的请求、未登录访问受保护页面的重定向、`/api/health`（8080 上恰好为
   `no-store`，`public-deploy-05` 的断言不改）、一个已登录的 `/api` JSON、每一类 Web 下载路由（报告 Excel、面单 PDF、导入原始文件、POD 文件）、
   `/favicon.ico`、一个 `/images/…` 文件、413 响应。
4. 两个入口上，≥ 1 KB 的已登录 `/api` JSON：带 `Accept-Encoding: gzip`（含和不含 `Via` 各一次）→ `Content-Encoding: gzip`、`Vary` 含
   `Accept-Encoding`，解压后与未压缩响应逐字节相同；不带 `Accept-Encoding` → 未压缩。
5. 下载：报告 Excel、面单 PDF、`.xlsx` 和 `.xls` 原始导入文件、POD PDF 经两个入口下载，`Content-Encoding` 与改动前相同（nginx 不新增压缩，
   改动前后各记录一次），解码后 SHA-256 与存储中的文件相同，`Content-Disposition` 不变。
6. HTML 和 RSC：只有一层 `Content-Encoding: gzip`（来自 Next），解压一次即得到合法内容。
7. Chromium 经 HTTPS Access 模拟器（PUBLIC-DEPLOY-09 的测试替身）：首次加载静态文件到达 origin；刷新和再次完整打开同一页面时，已加载过的
   `/_next/static/` 文件 0 次到达 nginx，而 HTML 和 `/api` 请求照常到达。报告记录同一页面首次加载与第二次加载经过 nginx 的字节数。
8. 渲染后的 compose 中 `cloudflared.cpus` 为 1，其余加固项不变；`verify-cloudflare-tunnel-contract.sh` PASS。
9. `scripts/test-cloud-compose-contract.sh` PASS（`shared/` 中没有局域网 marker，只有 `listen 8080;`）。
10. 已有 public 模式回归全部通过：`verify-cloudflare-tunnel-local-integration.sh`、`run-public-deploy-04-dual-ingress.sh`（公网和局域网 IP
    同时可登录）、`run-public-deploy-09-access-emulator.sh`。每次结束后本地栈恢复为开发配置，`scripts/healthcheck.sh` 通过，runner `RESIDUE` 为 0。
11. `infra/nginx/nginx.conf` 和 `apps/*/src` 无改动，没有新依赖，没有 migration；`git diff --check` 干净。
12. 文档已同步（见"文档同步"）。
13. **外部验证（业主，生产主机，必需）**：按"外部验证"一节完成更新前后对比，脱敏记录写进报告。

## 测试命令（Docker）

```bash
C="docker compose -f infra/docker/compose.local.yml"   # zsh 下用 bash -c 或函数，$C 不会分词

# 静态合同
scripts/verify-cloudflare-tunnel-contract.sh
scripts/test-cloud-compose-contract.sh
bash -n scripts/run-public-deploy-11-ingress-performance.sh

# 新 runner（红灯先在旧配置上跑一次）
scripts/run-public-deploy-11-ingress-performance.sh

# 已有 public 模式回归（一个一个跑，中间不并行）
scripts/verify-cloudflare-tunnel-local-integration.sh
scripts/run-web-e2e.sh --check
scripts/run-web-e2e.sh public-deploy-04-dual-ingress public-deploy-09-access-scan public-deploy-11-static-cache locale-switch

# e2e 代码检查（在 e2e-web 镜像里）
$C --profile e2e build e2e-web
# 按 docs/runbooks/web-e2e.md 对 apps/web/e2e 运行 eslint 和 tsc --noEmit

# 收尾
$C restart nginx
scripts/healthcheck.sh
git diff --check
```

- `apps/*/src` 没有改动，所以不要求 API/Web/worker 的 lint、typecheck 和单元测试；如果实际改到了，必须补跑对应套件。
- 凭据只从环境变量传入（`docs/runbooks/web-e2e.md`），不写进文件。登录限流为 10 次 / 60 秒，连续跑 spec 时要等。

## 外部验证（业主在生产主机上做，必需）

更新前、更新后各做一次，用同一台外网电脑、同一个页面、同一个浏览器：

1. 外网电脑打开 `https://www.cloudflare.com/cdn-cgi/trace`，记录 `colo=`（只记三个字母）。
2. 浏览器开发者工具 Network，勾掉 "Disable cache"：打开页面，记录 transferred 总量和 Load 时间；再刷新一次，记录同样两个数，并看
   `/_next/static/` 文件是否显示 `(disk cache)` / `(memory cache)`。
3. 主机 Git Bash：`docker logs bestar_cloudflared_local 2>&1 | grep "Registered tunnel connection"`（记录 `location=` 和 `protocol=`），
   外网打开页面时运行 `docker stats --no-stream bestar_cloudflared_local`（记录 CPU %）。
4. 用 `scripts\update-production.cmd` 更新，期望 `PRODUCTION_UPDATE:PASS`。
5. 更新后确认 nginx 读到新配置：PowerShell `(docker exec bestar_nginx_local nginx -T 2>$null | Select-String -SimpleMatch 'gzip on').Count`
   （Git Bash：`docker exec bestar_nginx_local nginx -T 2>/dev/null | grep -c "gzip on"`）不为 0。
6. 局域网回归：PDA 浏览器打开扫码页面；原生扫码 App 登录并扫一次码；办公室下载一份报告 Excel 和一份面单 PDF，能正常打开。
7. 外网回归：登录、打开柜详情、下载一份文件；未登录的浏览器仍停在 Access。
8. 报告只写数字、colo 代码和 PASS/FAIL，不写 hostname、邮箱、IP 或业务数据。

如果更新后刷新已明显变快但首次打开仍慢，说明剩下的是线路或带宽问题，在报告中写明，另行规划，不在本 Task 内继续改。

## 文档同步

- 新报告 `docs/reports/public-deploy-11-ingress-performance-verification.md`，并在 `.gitignore` 加 `!docs/reports/public-deploy-11-ingress-performance-verification.md`
  （Task 文件已由 `!prompts/tasks/PUBLIC-DEPLOY*.md` 覆盖）。内容：红灯、改动、各项验收结果、首次 / 第二次加载字节数、上线流程结论、外部验证记录表。
- `docs/runbooks/cloudflare-named-tunnel-deployment.md`（中英文两部分）：
  - 第 10 节：Bypass cache 规则不变；源站只允许浏览器缓存带内容哈希的 `/_next/static/`，其余仍 `no-store`。
  - 第 16 节新增"外网访问慢"排查：上面外部验证的第 1–3 步，以及"首次慢、刷新快"与"每次都慢"分别意味着什么。
- `docs/runbooks/public-access-and-free-cloud-deployment.md`：两处 `no-store` 描述补上 `/_next/static/` 的例外。
- `docs/runbooks/web-e2e.md`：如果 runbook 列出了 script 类 spec，补上新的一行。
- Task 文件状态与完成证据、任务索引、完成度报告、`HANDOFF.md`。

## 待决问题（不阻塞执行，按默认值做）

- 局域网开发配置 `nginx.conf` 是否也要压缩：默认不改（只影响开发机）。
- `cloudflared` 是否改用 `--protocol http2`：默认不改，等现场 `protocol=` 和速度数据再决定。

## 不要踩的坑

- `add_header` 继承：`location` 内一旦写了 `add_header`，server 级的全部失效。把安全头放进一个共享片段，在需要的地方 include，比逐处复制更不容易漏。
- `shared/` 下的所有 `.conf` 会被 cloud 合同测试拼接检查：局域网专用内容（`X-Bestar-Browser-Ingress lan`、`listen 80`）只能写在
  `nginx.public.conf` 里，不能放进 `shared/`。
- `gzip_proxied` 默认 `off`：请求带 `Via` 头时不压缩。测试必须带 `Via` 跑一次。
- 不要用 `always` 给静态文件加长缓存头，会把 404 也缓存一年。
- 单文件 bind mount（`nginx.public.conf`）在文件被替换后，运行中的容器可能还读旧内容；本地验证一律 `--force-recreate nginx`，生产按规则 7 确认。
- public 模式 runner 会重建本地 `api`、`web`、`nginx`：结束后确认恢复为开发配置，`restart nginx` 后再跑 `healthcheck.sh`。两个 runner 不能同时跑。
- Docker Desktop 可能没启动（`open -a Docker`）；Docker Hub 拉取超时见 memory（`mirror.gcr.io`）。
- 不要在 tracked 文档里写生产 hostname、Access 邮箱、IP、FC 代码、柜号等真实数据。

## 终态规则

- 本地验收第 1–12 条全部通过、第 13 条（生产前后对比）尚未完成：`CODE_COMPLETE_EXTERNAL_VERIFICATION_PENDING`。
- 业主完成第 13 条并把脱敏记录写进报告后：`DONE`。
- 证明无法在本机完成某项必需验收（例如 public 模式 runner 因环境无法启动且无替代）：`BLOCKED`，写明原因和已完成部分。
- 不得因为"外部步骤未做"而提前停止本地可完成的工作。

## 完成证据（2026-12-19，`CODE_COMPLETE_EXTERNAL_VERIFICATION_PENDING`）

- 实现：新增 `infra/nginx/shared/response-policy.conf`（http 级）：`map "$status:$uri" $bestar_cache_control` 只对
  `/_next/static/` 下 200/304 的响应给空值（nginx 不发 `Cache-Control`，头只来自 Next），其余一律 `no-store`；`gzip` 只加
  `application/json`，`gzip_min_length 1024`、`gzip_vary on`、`gzip_proxied any`。两个入口把 `add_header Cache-Control "no-store"`
  换成 `$bestar_cache_control`，没有新增 `location`（安全头、`proxy_set_header`、413 合同不变）。`nginx.public.conf` 和
  `nginx.cloud.conf` include 该片段。`cloudflared` `cpus: "1.00"`，合同断言 `cpus == 1`。
- 红灯（旧配置）：静态文件两个 `Cache-Control`（spec + 集成脚本 `LAN_STATIC_CACHE_CONTROL_COUNT`）；23,366 字节 JSON 未压缩；
  合同 `CONNECTOR_HARDENING`；Chromium 刷新 / 再次打开各 13 个静态文件到达 nginx。
- 绿灯：新 runner 6/6 + nginx 日志检查 PASS；刷新和再次打开时 `/_next/static/` 到达 nginx 0 次，经 nginx 字节约 336 KB → 65–95 KB；
  JSON 23,366 → 2,481 字节；5 类下载无 `Content-Encoding`、SHA-256 与存储相同；HTML/RSC 只有一层 gzip；点段路径仍 `no-store`。
- 回归：`verify-cloudflare-tunnel-contract.sh`、`test-cloud-compose-contract.sh`、`nginx -t`（public + cloud）、
  `verify-cloudflare-tunnel-local-integration.sh` PASS；`scripts/run-web-e2e.sh` `public-deploy-04-dual-ingress`、
  `public-deploy-09-access-scan`、`public-deploy-11-static-cache`、`locale-switch` 全部 PASS，RESIDUE 0；
  `run-public-deploy-05-cloud-profile.sh --reuse-local-images` PASS（cloud profile 带新 include 正常启动）；e2e eslint + `tsc` 通过；
  `healthcheck.sh` 通过；`git diff --check` 干净。
- 执行中发现并修复：PUBLIC-DEPLOY-04/09 runner 的 public 模式 `up` 没有 `--no-deps`，会把本地 postgres/redis 按 public overlay 重建
  （数据卷不变，但 15432/16379 主机端口消失），收尾不恢复。三个 runner 都改为 `--no-deps`。
- 观察（未改，非目标）：每次加载 `/containers` 有 43 个 `?_rsc=` 预取请求（`no-store`），是改动后刷新字节的主要部分。
- 上线流程结论（规则 7）：更新脚本先 `stop` 再 `up -d`，容器启动时重新挂载单文件 bind mount，能读到新配置；生产用外部验证第 5 步
  确认，runbook 13.2 写明结果为 0 时的 `--force-recreate nginx`。
- 外部验证（必需，未做）：本 Task "外部验证"一节第 1–8 步。

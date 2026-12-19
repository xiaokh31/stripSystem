# PUBLIC-DEPLOY-11 生产入口静态文件缓存与压缩：验证报告

- Task：`prompts/tasks/PUBLIC-DEPLOY-11Static Asset Caching and Compression on Production Ingress.md`
- 日期：2026-12-19（Claude Code 会话，`/bestar-task PUBLIC-DEPLOY-11`）
- 终态：`CODE_COMPLETE_EXTERNAL_VERIFICATION_PENDING`（本地验收第 1–12 条完成；第 13 条是业主在生产主机上做的更新前后对比，见第 8 节）
- 改动范围：生产 nginx 配置、`cloudflared` CPU 上限、合同与回归脚本、新 runner 和新 Chromium spec、文档。
  没有改 `apps/*/src`、本地开发用的 `infra/nginx/nginx.conf`、Prisma schema 或 migration，没有新增依赖，
  没有动 Cloudflare 后台（Bypass cache 规则、Access/MFA 不变）。

## 1. 问题

用户报告"通过 cloudflare 通道外网访问，速度很慢"。规划时的只读诊断确认了三点：

1. 生产 nginx 的局域网入口（80）和公网入口（8080）对**所有**响应都加 `Cache-Control: no-store`。
   Next.js 给带内容哈希的 `/_next/static/` 文件发的是 `public, max-age=31536000, immutable`，nginx 的
   `add_header` 不会替换上游的头，于是响应里有两个 `Cache-Control`，`no-store` 生效。浏览器每次完整打开
   页面都要经隧道重新下载全部 JS/CSS。
2. API 没有压缩，nginx 也没有 `gzip`，`/api` 的 JSON 以原始大小经过隧道（占用办公室主机的上传带宽）。
3. `cloudflared` 的 CPU 上限是 0.5。

## 2. 改动

### nginx（`infra/nginx/shared/response-policy.conf`，新文件）

http 级的共享片段，`nginx.public.conf` 和 `nginx.cloud.conf` 都在 `upstreams.conf` 之后 include 它：

```nginx
map "$status:$uri" $bestar_cache_control {
  default "no-store";
  "~^(?:200|304):/_next/static/" "";
}

gzip on;
gzip_types application/json;
gzip_min_length 1024;
gzip_vary on;
gzip_proxied any;
```

两个入口（`nginx.public.conf` 的 LAN server、`shared/public-listener.conf`）把
`add_header Cache-Control "no-store" always;` 换成 `add_header Cache-Control $bestar_cache_control always;`。

和 Task 规则的对应：

| 规则 | 做法 |
| --- | --- |
| 1 只放开 `/_next/static/` | map 只对 `$uri` 以 `/_next/static/` 开头、状态 200/304 的响应给空值；`add_header` 遇到空值不发这个头，缓存头只来自 Next。`$uri` 是规范化后的路径，`/_next/static/../x` 不会命中。其余路径一律 `no-store`。 |
| 2 非 2xx 不得被缓存 | 404、5xx 等仍由 nginx 加 `no-store`（Next 自己的 404 也带 `no-store`，两层保护）。没有使用 `proxy_hide_header` + `add_header … immutable always`。 |
| 3 安全头不能丢 | **没有新增 `location`**，server 级的 `add_header` 继承关系不变，静态文件仍带 nosniff、Referrer-Policy、X-Frame-Options、Permissions-Policy，8080 带 HSTS（测试逐项断言）。 |
| 4 入口语义不变 | 同上，`proxy_set_header`、ingress marker、`client_max_body_size 100m`、413 合同都没动。 |
| 5 只压缩 JSON | `gzip_types` 只加 `application/json`（代码里没有 `application/*+json`）。nginx 默认总包含 `text/html`，但不会压缩已有 `Content-Encoding` 的响应；测试证明 HTML/RSC 只有一层 gzip。Excel、PDF、`.xls`、图片等下载不在列表内，字节不变。`gzip_proxied any`：经隧道带 `Via` 头的请求也压缩。 |
| 6 `cloudflared` CPU | `infra/docker/compose.cloudflare-tunnel.yml` `cpus: "1.00"`；`verify-cloudflare-tunnel-contract.sh` 断言改为 `$c.cpus == 1`，其余加固断言不变。 |
| 7 上线方式不变 | 见第 6 节。 |
| 8 无新文案 / stable code | 没有任何 Web、API 文案或 stable code 变化。 |

cloud profile（`ON_HOLD`）共用 `public-listener.conf`，所以 `nginx.cloud.conf` 只加了一行 include（缺少它会因
变量未定义而启动失败）。cloud overlay 没有覆盖 `cloudflared` 的 `cpus`，所以 cloud profile 的 `cloudflared`
也变成 1 个 CPU；`test-cloud-compose-contract.sh`（每个服务 0 < cpus ≤ 2）仍然通过。`compose.cloud.yml` 没改。

### 测试与脚本

- 新 runner `scripts/run-public-deploy-11-ingress-performance.sh`：public 模式 + PUBLIC-DEPLOY-09 的 HTTPS Access
  模拟器，临时管理员，spec 分 prepare → check → cleanup 三个阶段，然后读 nginx access log 统计三个浏览器窗口。
  任何一项失败都继续跑完其余检查，最后统一给出结果；退出时恢复开发配置。
- 新 spec `apps/web/e2e/public-deploy-11-static-cache.spec.ts`（`manifest.tsv` 登记为 `script`）：
  - prepare：一份真实 `.xlsx` 拆柜清单（与 `pod-documents.spec.ts` 用的同一份样本）派生柜号 → 导入、解析、生成报告和面单；
    真实两 sheet `.xls`（`file-upload-xls.spec.ts` 用的那份，只改 CFB 头 52–55 字节的事务签名，得到独立 SHA-256）上传；
    `COMPLETED` 计薪柜 + 本地 FC（已有就复用，否则临时创建并在 cleanup 删除）→ 保存 POD
    并等待 `GENERATED`。
  - check：头、压缩、下载检查用 `node:http` 直接访问 `nginx:80`（`Host: nginx`）和 `nginx:8080`（公网 Host +
    `CF-Connecting-IP`，与 `cloudflared` 的访问方式相同），重复的响应头和原始字节都可见；Chromium 检查走
    HTTPS Access 模拟器，用 CDP 区分网络与缓存。
  - Chromium 不缓存证书有错误的响应，所以 runner 计算模拟器自签证书的 SPKI 哈希，以
    `--ignore-certificate-errors-spki-list` 让 Chromium 信任这一把测试密钥（浏览器上下文不开 `ignoreHTTPSErrors`；
    spec 断言文档的 `securityState` 为 `secure`）。真实访问者看到的是 Cloudflare 的可信证书。
  - cleanup：按临时用户 id 和 `public-deploy-11-` 文件名前缀删除 POD、计薪柜、柜子、导入、生成文件、存储文件和
    本次创建的 FC。
- `scripts/verify-cloudflare-tunnel-local-integration.sh`：两个入口（127.0.0.1:80 / 8080）新增静态文件只有一个
  immutable 头和安全头、缺失静态文件 404 + `no-store`、`/api/health` 恰好一个 `no-store` 的检查。

## 3. 红灯（旧配置，修改 nginx / compose 之前）

| # | 检查 | 旧配置上的结果 |
| --- | --- | --- |
| 1 | 头检查（spec + 集成脚本） | 两个入口的 `/_next/static/…js`、`…css` 都返回两个 `Cache-Control`：`public, max-age=31536000, immutable` 和 `no-store`。集成脚本 `CLOUDFLARE_TUNNEL_LOCAL_INTEGRATION_FAILED:LAN_STATIC_CACHE_CONTROL_COUNT`。 |
| 2 | 压缩检查 | 已登录 `/api/pallets?containerId=…`（23,366 字节）带 `Accept-Encoding: gzip` 且含/不含 `Via`：两个入口都没有 `Content-Encoding`，`Vary` 只有 `origin`。 |
| 3 | 合同 `cpus == 1` | 旧 compose 上 `CLOUDFLARE_TUNNEL_CONTRACT_FAILED:CONNECTOR_HARDENING`。 |
| 4 | Chromium 经 HTTPS Access 模拟器 | 刷新和重新打开都重新下载 13 个 `/_next/static/` 文件（CDP：`staticFromCache` 0）；nginx 日志每个窗口 13 次静态请求。 |

同一次红灯运行中另外 3 项通过，作为改动前的基线：其余响应全部 `no-store`；HTML/RSC 只有一层 gzip；
5 类下载在两个入口上都没有 `Content-Encoding`、SHA-256 与存储文件相同（见第 5 节）。

## 4. 验收结果（新配置）

| # | 验收标准 | 结果 |
| --- | --- | --- |
| 1 | 存在的 `/_next/static/` 返回 200，只有一个 `Cache-Control` = `public, max-age=31536000, immutable`；安全头不变（8080 含 HSTS） | 通过，两个入口的 JS 和 CSS 各一份；四个安全头各恰好一个且值不变，8080 有 HSTS，80 没有。 |
| 2 | 不存在的 `/_next/static/…` 返回 404，含 `no-store`、不含 `immutable` | 通过（`private, no-cache, no-store, …` + nginx 的 `no-store`）。 |
| 3 | 其余响应仍为 `no-store` | 通过，两个入口：`/login`、`/containers`（已登录）、`RSC: 1`、未登录重定向（307）、`/api/health`（恰好一个 `no-store`）、已登录 `/api` JSON、报告 Excel、面单 PDF、原始 `.xlsx`、原始 `.xls`、POD PDF、`/favicon.ico`、`/images/logos/compact-mark.png`、413（恰好一个 `no-store`，`PAYLOAD_TOO_LARGE` JSON 不变）。 |
| 4 | ≥ 1 KB 的已登录 JSON 被 gzip；`Vary` 含 `Accept-Encoding`；解压后逐字节相同；不带 `Accept-Encoding` 不压缩 | 通过，两个入口，含/不含 `Via` 各一次：23,366 → 2,481 字节（−89.4%）。 |
| 5 | 下载不被 nginx 压缩，SHA-256 与存储相同，`Content-Disposition` 不变 | 通过，见第 5 节。 |
| 6 | HTML 和 RSC 只有一层 gzip | 通过，两个入口：`/login`、`/containers`、`RSC: 1` 都只有一个 `Content-Encoding: gzip`，解压一次即为 HTML / `text/x-component`。 |
| 7 | Chromium 经 HTTPS Access 模拟器：首次加载到达 origin，刷新和再次打开时已加载的静态文件 0 次到达 nginx，HTML 和 `/api` 照常到达 | 通过，见下表。 |
| 8 | 渲染后 `cloudflared.cpus` 为 1，其余加固不变 | 通过（`verify-cloudflare-tunnel-contract.sh` PASS）。 |
| 9 | `test-cloud-compose-contract.sh` | 通过（正向 + 全部负向变异）。 |
| 10 | 已有 public 模式回归，结束后恢复开发配置，`healthcheck.sh` 通过，runner `RESIDUE` 0 | 见第 7 节。 |
| 11 | `nginx.conf`、`apps/*/src` 无改动，无依赖、无 migration，`git diff --check` 干净 | 通过。 |
| 12 | 文档同步 | 通过（第 9 节）。 |
| 13 | 业主在生产主机上做更新前后对比 | **待外部验证**（第 8 节）。 |

### 同一页面（`/containers`，已登录，1366×900）首次与再次加载

nginx access log，只统计来自 Access 模拟器的请求，窗口由 `/api/health?pd11-window=…` 标记界定；字节数是
nginx 的 `$body_bytes_sent`（经 nginx 的响应体字节）：

改动前为红灯运行；改动后有两次独立运行（A：单独跑 runner；B：`scripts/run-web-e2e.sh` 回归中的同一 runner）：

| 窗口 | 请求数（前 / A / B） | `/_next/static/`（前 / A / B） | HTML 文档 | `/api` | RSC 预取 | 经 nginx 字节：改动前 | 改动后 A | 改动后 B |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 首次打开 | 61 / 61 / 61 | 13 / 13 / 13 | 1 | 1 | 43 | 336,618 | 335,965 | 335,905 |
| 刷新 | 61 / 48 / 47 | 13 / **0** / **0** | 1 | 1 | 43 | 336,596 | 74,908 | 65,290 |
| 再次打开（新标签页） | 61 / 48 / 49 | 13 / **0** / **0** | 1 | 1 | 43 | 336,324 | 85,213 | 95,004 |

浏览器一侧（CDP，运行 B）：首次 13 个静态文件从网络加载（258,643 字节，页面合计 367,375 字节）；刷新和再次打开时
13 个全部来自浏览器缓存，静态文件 0 字节（页面合计 76,589 / 114,745 字节）；三个窗口文档的 `securityState` 都是
`secure`。改动前三个窗口都是 13 个从网络加载（约 259 KB）。

刷新和再次打开时经过 nginx 的字节减少约 72%–81%。剩下的主要是 HTML 和 43 个 RSC 预取请求（第 10 节），
它们的数量和大小随页面状态略有波动，所以两次运行的数字不完全相同。

## 5. 下载（改动前后各记录一次）

两个入口、同样的 `Accept-Encoding: gzip, deflate, br` 和 `Via` 请求头。两次运行各自生成新的派生 fixture，
所以只比较类型、扩展名和是否压缩；文件名中的柜号已脱敏。

| 文件 | 字节 | Content-Type | Content-Encoding 改动前 → 后 | Content-Disposition 改动前 → 后 | SHA-256 = 存储文件 |
| --- | --- | --- | --- | --- | --- |
| 报告 Excel | 10,586 | `application/vnd.openxmlformats-officedocument.spreadsheetml.sheet` | 无 → 无 | `attachment; *.xlsx` → 相同 | 是 / 是 |
| 面单 PDF | 868,164 | `application/pdf` | 无 → 无 | `attachment; *.pdf` → 相同 | 是 / 是 |
| 原始 `.xlsx` | 13,057 | `application/vnd.openxmlformats-officedocument.spreadsheetml.sheet` | 无 → 无 | `attachment; *.xlsx` → 相同 | 是 / 是 |
| 原始 `.xls` | 142,336 | `application/vnd.ms-excel` | 无 → 无 | `attachment; *.xls` → 相同 | 是 / 是 |
| POD PDF | 25,304 | `application/pdf` | 无 → 无 | `attachment; *.pdf` → 相同 | 是 / 是 |

两个入口上同一文件的 `Content-Type` 和 `Content-Disposition` 完全相同。

## 6. 上线流程结论（规则 7）

- `update-production.ps1` 先 `stop cloudflared nginx web api`，再 `up -d --no-build --wait`。nginx 配置的
  compose 定义没变，所以 `up` 启动的是原来那个已停止的容器；`cloudflared` 的 `cpus` 变了，会被重建。
- `nginx.public.conf` 是单文件 bind mount。`git pull` 用新文件（新 inode）替换它。Linux/WSL2 上运行中的容器
  会继续读旧 inode，`nginx -s reload` 不够；Docker 在容器**启动**时按路径重新挂载，所以 stop → up 之后会读到
  新文件。`shared/` 是目录挂载，新文件 `response-policy.conf` 直接可见。
- 本机（Docker Desktop for Mac，virtiofs）上做了替换实验：用 `mv` 换成新 inode 后，运行中的容器立刻看到新内容
  （virtiofs 按路径跟随），`stop` + `start` 之后读到的也是新文件。旧 inode 不更新的情况在本机复现不了，
  所以生产主机上的确认放在外部验证第 5 步（`nginx -T | grep -c "gzip on"` 不为 0）。
- 结论：脚本行为不改。runbook 第 13.2 节（中英文）写明了更新后的确认命令，以及结果为 0 时用与更新脚本相同的
  参数 `up -d --no-deps --force-recreate nginx`。

## 7. 测试结果（Docker）

都在本会话实际运行。

| 检查 | 结果 |
| --- | --- |
| 红灯：新 runner（`PUBLIC_DEPLOY_11_BUILD=0`，旧 nginx 配置） | 3 失败（静态头、JSON gzip、Chromium）、3 通过，exit 1，cleanup 通过 |
| 红灯：`verify-cloudflare-tunnel-local-integration.sh`（新断言，旧配置） | `LAN_STATIC_CACHE_CONTROL_COUNT`，exit 1 |
| 红灯：`verify-cloudflare-tunnel-contract.sh`（新断言，旧 compose） | `CONNECTOR_HARDENING`，exit 1 |
| 一次性 `nginx:1.27-alpine` 容器 `nginx -t`：`nginx.public.conf`、`nginx.cloud.conf` | 两份 syntax ok |
| `verify-cloudflare-tunnel-contract.sh` | PASS |
| `test-cloud-compose-contract.sh` | PASS（正向 + 全部负向变异） |
| `verify-cloudflare-tunnel-local-integration.sh` | PASS（含新的两入口缓存断言和全部故障演练） |
| `scripts/run-public-deploy-11-ingress-performance.sh`（带 build） | check 6/6 + nginx 日志检查 PASS，cleanup PASS，exit 0 |
| `scripts/run-web-e2e.sh --run-id pd11-20261219 public-deploy-04-dual-ingress public-deploy-09-access-scan public-deploy-11-static-cache locale-switch` | 4/4 PASS（124 / 227 / 113 / 117 s），行数和存储文件 unchanged，RESIDUE 0，exit 0；只有 auth 审计 / 会话表增长（预期） |
| 第二次运行中新加的点段路径（`/_next/static/../login`、`/_next/static/%2e%2e/containers`） | 两个入口都 404 且带 nginx 的 `no-store`，没有借用静态规则 |
| `scripts/run-public-deploy-05-cloud-profile.sh --reuse-local-images`（`nginx.cloud.conf` 新增 include；本 Task 不改镜像内容，nginx 配置是 bind mount） | PASS：`CLOUD_TUNNEL_PROBE_PASS`，浏览器 / workload / persistence 各阶段 3 + 1 + 1 passed，worker 46 passed，独立 `bestar-cloud` project 已清理 |
| `scripts/run-web-e2e.sh --check` | Manifest OK，43 specs（28 direct、13 script、2 via） |
| `scripts/test-run-web-e2e.sh` | 全部通过 |
| `e2e-web` 镜像内 `eslint e2e`、`tsc --noEmit` | 通过 |
| `bash -n`：本 Task 改动的 5 个脚本 | 通过 |
| `scripts/healthcheck.sh`（恢复开发配置后） | 通过 |
| `git diff --check` | 干净 |

收尾状态：api `PUBLIC_DEPLOYMENT_ENABLED=false`，nginx 挂载开发 `infra/nginx/nginx.conf`，postgres/redis 发布
15432/16379，所有服务 healthy。

没跑：完整的约 70 分钟 Playwright runner（本 Task 没有改 `apps/*/src`，只影响生产 nginx 入口）；API / Web / worker 的
lint、typecheck、单元测试（对应代码没有改动）。

## 8. 外部验证（业主，生产主机，必需）

按 Task "外部验证"一节：更新前、更新后各做一次，用同一台外网电脑、同一个页面、同一个浏览器。只写数字、
三个字母的 colo 代码和 PASS/FAIL，不写 hostname、邮箱、IP 或业务数据。

| 项目 | 更新前 | 更新后 |
| --- | --- | --- |
| `cdn-cgi/trace` `colo=` |  |  |
| 首次打开：transferred / Load |  |  |
| 刷新：transferred / Load |  |  |
| 刷新时 `/_next/static/` 来自 `(disk cache)` / `(memory cache)`（是/否） |  |  |
| `cloudflared` `location=` / `protocol=` |  |  |
| 外网打开页面时 `cloudflared` CPU % |  |  |
| `scripts\update-production.cmd` → `PRODUCTION_UPDATE:PASS` | — |  |
| `nginx -T \| grep -c "gzip on"` 不为 0 | — |  |
| 局域网：PDA 浏览器扫码页 | — |  |
| 局域网：原生扫码 App 登录并扫一次 | — |  |
| 局域网：下载报告 Excel 和面单 PDF 并打开 | — |  |
| 外网：登录、柜详情、下载一份文件 | — |  |
| 外网：未登录浏览器停在 Access | — |  |

如果更新后刷新明显变快、首次打开仍慢，剩下的是线路或带宽问题（colo、协议、办公室上传带宽），另行规划，
不在本 Task 内继续改。业主填完上表后，本 Task 才能改为 `DONE`。

## 9. 文档

- `docs/runbooks/cloudflare-named-tunnel-deployment.md`（中英文）：第 10 节写明源站只放开 `/_next/static/`，
  Bypass cache 规则不变，nginx 只压缩 JSON；第 13.2 节写明 nginx 单文件 bind mount 的更新确认；新增第 16.1 节
  "外网访问慢"排查（外部验证第 1–3 步，"首次慢、刷新快"与"每次都慢"的判断）。
- `docs/runbooks/public-access-and-free-cloud-deployment.md`：两处 `no-store` 描述补上 `/_next/static/` 的例外。
- `docs/runbooks/web-e2e.md`、`apps/web/e2e/manifest.tsv`：登记新的 script spec。
- Task 文件、任务索引、完成度报告、`HANDOFF.md`；`.gitignore` 白名单本报告。

## 10. 执行中发现的问题与观察

1. **public 模式 runner 让本地 PostgreSQL/Redis 失去主机端口（已修）。** `compose.public.yml` 对 postgres/redis
   使用 `ports: !reset []`。PUBLIC-DEPLOY-04/09 的 runner（以及本 Task runner 的第一版）在 `up` 时没有
   `--no-deps`，Compose 会按 public 配置重建 postgres/redis（数据卷不变，但 15432/16379 不再发布）；收尾只恢复
   api/web/nginx，结束后本地栈就不再是开发配置（验收第 10 条）。三个 runner 的 public 模式 `up` 都加了
   `--no-deps`，只操作 api/web/nginx 和模拟器。本次运行后用 `up -d --no-deps postgres redis` 恢复了端口
   （数据卷 `docker_bestar_postgres_data` 不变）。
2. **每次加载页面有 43 个 RSC 预取请求（未改）。** `/containers` 的侧边栏和页面链接会触发 `?_rsc=` 预取，
   它们是 `no-store`（按规则 1 不缓存），每次加载都经过隧道，占改动后刷新字节的大部分。减少预取属于前端性能
   优化，是 Task 的非目标；如果外部验证显示刷新仍慢，可以作为后续 Task 的线索。
3. cloud profile 的 `cloudflared` 随隧道 overlay 变为 1 个 CPU（见第 2 节），cloud 合同仍通过。

## 11. 结论

本地验收第 1–12 条全部通过。第 13 条需要业主在生产主机上完成更新前后对比和局域网/外网回归，所以终态为
`CODE_COMPLETE_EXTERNAL_VERIFICATION_PENDING`。

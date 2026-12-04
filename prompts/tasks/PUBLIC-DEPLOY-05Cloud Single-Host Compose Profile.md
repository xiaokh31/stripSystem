# 执行 PUBLIC-DEPLOY-05：Cloud Single-Host Compose Profile

## 优先级与执行状态

- 优先级：P1。OCI 云端 canonical 线路的第一个仓库 Task。
- Task-Status: DONE（2026-12-04，证据见 `docs/reports/public-deploy-05-cloud-compose-verification.md`）
- 前置任务：`PUBLIC-DEPLOY-01` 已 `DONE`。`PUBLIC-DEPLOY-03` 已于 2026-12-04 解除归档，
  拆分为 05 至 10；本 Task 是其中第一项。
- 不依赖 `PUBLIC-DEPLOY-04` 的外部门禁，但不得破坏 04 已交付的 Windows 双入口 public profile。
- 只执行本 Task。达到终态后更新本文件、任务索引、完成度报告、专项验证报告和 `HANDOFF.md`。

## 背景与产品决定

- 产品批准把生产从办公室共用的 Windows 电脑迁到 OCI Always Free A1 ARM VM（加拿大多伦多 home region），
  运行与现在相同的 Docker Compose 全栈，继续使用现有的 Cloudflare Named Tunnel 和公网域名。
  详见 `docs/product/07-free-cloud-deployment-plan.md`。
- 云端没有仓库局域网：**不启用 port 80 的 LAN listener**，`LAN_BROWSER_ENABLED=false`，所有用户
  （包括扫码人员）都走公网域名 + Cloudflare Access。
- VM 不开放任何入站端口；cloudflared 由 VM 主动建立出站连接。
- PostgreSQL 数据和 `storage/` 必须放在独立的 durable block volume 上，便于快照、重建 VM 和迁出。
- 现有 `compose.public.yml` 把 `LAN_BROWSER_ENABLED` 固定为 `"true"`，并要求 `LAN_BIND_ADDRESS`、
  `LAN_BROWSER_ORIGINS`；`nginx.public.conf` 同时有 `listen 8080`（public）和 `listen 80`（LAN）。
  这些是 Windows 双入口的正确配置，云端不能直接复用。
- `compose.local.yml` 中 `POSTGRES_PASSWORD` 默认回落到开发密码。生产主机曾因启动命令缺少根目录
  `.env` 而报 Prisma `P1000`（见 `docs/runbooks/production-startup-troubleshooting.md`）。云端 profile
  必须让这类错误在启动前就失败，而不是连上数据卷后循环重启。

## 必须读取与使用

- `AGENTS.md`、`HANDOFF.md`、`CONTEXT.md`
- `prompts/agents/business-logic-agent.md`
- `.codex/skills/bestar-handoff/SKILL.md`
- `.codex/skills/docker-local-deploy/SKILL.md`
- `.codex/skills/auth-rbac/SKILL.md`
- `.codex/skills/qa-regression/SKILL.md`
- `prompts/tasks/PUBLIC-DEPLOY-03OCI Always Free ARM64 Cloud Canonical Profile.md`（整条线路的需求合同）
- `prompts/tasks/PUBLIC-DEPLOY-04Public Domain and LAN IP Login Coexistence Regression.md`
- `docs/product/07-free-cloud-deployment-plan.md`
- `docs/adr/0005-single-writer-public-access-and-cloud-hosting.md`
- `docs/runbooks/public-access-and-free-cloud-deployment.md`
- `docs/runbooks/cloudflare-named-tunnel-deployment.md`（尤其第 13.1 节）
- `docs/runbooks/production-startup-troubleshooting.md`
- `infra/docker/compose.local.yml`、`compose.public.yml`、`compose.cloudflare-tunnel.yml`、
  `compose.public-lan-disabled-test.yml`、`compose.public-dual-ingress-test.yml`
- `infra/nginx/nginx.conf`、`infra/nginx/nginx.public.conf`
- `apps/api/src/config/public-deployment.config.ts` 及其 spec
- `scripts/test-cloudflare-tunnel-contract.sh`、`scripts/verify-public-deployment-contract.sh`、
  `scripts/verify-cloudflare-tunnel-contract.sh`
- `.env.example`（不得读取或打印真实 `.env`）

## 修改前必须确认的现状

先用 `docker compose ... config` 证明以下事实，并记进专项报告：

1. 只叠加 `compose.public.yml` 时，API 环境中 `LAN_BROWSER_ENABLED=true`，nginx 发布 LAN 端口。
2. 缺少 `LAN_BIND_ADDRESS` 或 `LAN_BROWSER_ORIGINS` 时 public profile 拒绝启动。因此云端不能靠
   "把这两个变量留空"来关闭 LAN。
3. 不带 `--env-file` 时 `POSTGRES_PASSWORD` 回落到默认开发密码。

## 实现要求

### 1. 云端 overlay

- 新增云端 overlay（建议 `infra/docker/compose.cloud.yml`），与 `compose.local.yml` 和
  `compose.cloudflare-tunnel.yml` 组合使用。不得复制一份完整的服务定义，以免与本地 Compose 漂移。
- 如果为了复用而重构 `compose.public.yml`（例如把 LAN 部分拆到单独 overlay），Windows 双入口 profile 的
  `docker compose config` 解析结果必须与重构前等价，并用 04 的合同和 E2E 证明。
- 解析后的云端配置必须满足：
  - API：`PUBLIC_DEPLOYMENT_ENABLED=true`、`LAN_BROWSER_ENABLED=false`、没有 `LAN_BROWSER_ORIGINS`、
    `BROWSER_COOKIE_SECURE=true`、`AUTH_RATE_LIMIT_FAIL_CLOSED=true`，trusted proxy 只信任 nginx。
  - nginx：只有 public listener（8080），没有 LAN listener；最多允许发布 `127.0.0.1:<port>:8080`
    供 VM 本机健康检查，不发布任何非 loopback 端口，不发布 80。
  - PostgreSQL、Redis、API、Web、worker 不发布任何主机端口。
  - cloudflared 只能解析到 nginx（沿用 tunnel overlay 的隔离网络）。
- 云端 nginx 配置不能包含 LAN `server` 块，也不能信任客户端提供的 forwarded header。public listener
  的安全头、no-store、上传上限、`X-Forwarded-Proto https` 等行为与 `nginx.public.conf` 的 8080 部分一致。
  优先抽取共享片段，不要复制后各自修改。

### 2. 必填变量与启动即失败

- 云端 profile 中 `POSTGRES_PASSWORD`、`JWT_SECRET`、`PUBLIC_BASE_URL`、`CORS_ORIGINS`、
  trusted proxy 和数据目录变量都必须是 `${VAR:?...}` 形式。缺少根目录 `.env` 或变量为空时，
  `docker compose config` 直接失败，并给出变量名。
- 固定 Compose project name（建议 `bestar-cloud`），并把容器名改为与 Windows/开发栈不同的名字
  （建议 `bestar_<service>_cloud`）。这样做有两个目的：在 VM 上不会和历史命令混淆；在 Mac 上云端
  profile 可以与开发栈同时运行而不冲突（云端不发布主机端口）。
- 新的容器名、project name、卷名和网络名要列在专项报告中，供 07 的运维脚本和 10 的 runbook 使用。

### 3. 持久数据位置

- PostgreSQL 数据目录和 `storage/` 都位于 `${BESTAR_DATA_ROOT}`（VM 上是 block volume 的挂载点）之下，
  例如 `${BESTAR_DATA_ROOT}/postgres`、`${BESTAR_DATA_ROOT}/storage`。容器 writable layer 不得成为权威存储。
- `storage/` 的子目录结构、权限和 `.gitkeep` 约定与现有 `storage/` 一致；API、worker、e2e 等服务看到的
  `STORAGE_ROOT` 不变。
- PostgreSQL 数据目录的属主和权限要能被 `postgres:17-alpine` 正常初始化和重启；不要用 `chmod 777`。

### 4. 资源、重启与日志

- 按 2 OCPU / 8 GB 规格为每个服务设置 `mem_limit`、`cpus`、`pids_limit`，合计留出宿主和 Docker 的余量。
  先在 Mac 上测量 idle 以及一次导入、解析、生成报告、生成面单和工资表时各服务的内存峰值，再定数值，
  并把测量结果写进专项报告。不得为了适配额度删除或关闭任何业务功能。
- 所有服务使用 `json-file` 日志轮转（大小和份数有上限）。
- 所有长驻服务 `restart: unless-stopped`，并保留按健康检查排序的启动依赖，保证 VM 重启后能自动恢复。
- API 启动时的 migration 失败必须让 API 保持 unhealthy，不得接受写入。

### 5. 合同测试

- 新增 `scripts/test-cloud-compose-contract.sh`（风格参照 `scripts/test-cloudflare-tunnel-contract.sh`）：
  - 正向：解析后的配置满足第 1–4 节的全部断言。
  - 负向变异：至少覆盖缺少 `POSTGRES_PASSWORD`、缺少数据目录变量、nginx 出现 LAN listener 或非 loopback 端口、
    PostgreSQL/Redis 发布端口、`LAN_BROWSER_ENABLED=true`、cloudflared 能直接访问 API。每一项都必须让脚本失败，
    并输出稳定的失败 code。
- 现有 `scripts/test-cloudflare-tunnel-contract.sh`、`scripts/verify-public-deployment-contract.sh` 继续通过。

## Strict i18n 硬门禁

1. 本 Task 预计不新增用户可见文案。若出现任何新的 Web 可见状态，必须同时写入
   `apps/web/src/lib/i18n/locales/en.ts` 和 `zh.ts`，API 只返回 stable code。
2. 启动校验和合同脚本的失败输出属于运维 CLI，可以保留英文 stable code，但不得出现在业务 UI 中。
3. 云端 profile 下登录页、Shell 和错误页在 en / zh-CN 下各自只显示一种语言，不得出现
   container、volume、mount path、OCI 或私有地址等基础设施信息。

## 必须新增/更新的测试

- `scripts/test-cloud-compose-contract.sh`（正向 + 负向变异）。
- API config unit：`LAN_BROWSER_ENABLED=false` 且没有 LAN origin 时，public mode 配置有效；任何 LAN
  origin 或 LAN 入口请求在该配置下 fail closed。若已有用例覆盖，在报告中注明用例名。
- 本地起一个云端 profile 实例（Mac 上用临时 `BESTAR_DATA_ROOT`，cloudflared 用
  `public-tunnel-test` 的 probe 代替真实 token），验证：
  - 全部服务 healthy；PostgreSQL 数据和上传文件确实落在 `BESTAR_DATA_ROOT` 下；
  - `docker compose down`（**不带 `-v`**）后再 `up`，数据和文件仍在；
  - 通过 public listener 的 Chromium 登录、刷新、退出（en 和 zh-CN）。
- 开发栈和 Windows public profile 的回归：现有合同脚本 + `public-deploy-04-dual-ingress.spec.ts`。

## Docker-only 验证

```bash
C="docker compose -f infra/docker/compose.local.yml"

scripts/test-cloud-compose-contract.sh
scripts/test-cloudflare-tunnel-contract.sh
scripts/verify-public-deployment-contract.sh

$C up -d --build api web
$C exec -T api pnpm --filter api lint
$C exec -T api pnpm --filter api typecheck
$C exec -T api pnpm --filter api test --runInBand
$C exec -T web pnpm --filter web lint
$C exec -T web pnpm --filter web typecheck
$C exec -T web pnpm --filter web test

$C --profile e2e build e2e-web
scripts/run-public-deploy-04-dual-ingress.sh
scripts/healthcheck.sh
```

云端 profile 的启动命令、临时数据目录和 Chromium 命令按实现写进专项报告。禁止 `down -v`、
`prisma migrate reset`、`db push`，禁止删除开发栈的 `storage/` 或数据卷。

## 验收标准

1. 云端 overlay 解析结果满足第 1 节全部断言：只有 public 入口，没有 LAN listener，没有任何非 loopback
   主机端口，PostgreSQL/Redis/API/worker 不可从主机或 tunnel 网络直接访问。
2. 缺少根目录 `.env` 或任一必填变量时，`docker compose config` 立即失败并指出变量名；不存在
   "用默认开发密码连上已有数据卷"的路径。
3. PostgreSQL 数据和 `storage/` 只位于 `${BESTAR_DATA_ROOT}` 下，重建容器后数据保留。
4. 所有服务有资源上限、日志轮转、重启策略和健康检查依赖；资源上限以实测峰值为依据并写入报告。
5. 合同脚本的正向和全部负向变异都按预期通过或失败。
6. Windows 双入口 profile 和本地开发栈行为不变，04 的合同与双入口 E2E 通过。
7. 云端 profile 下 Chromium 登录、刷新、退出在 en / zh-CN 都正常，且只显示一种语言。
8. 专项报告 `docs/reports/public-deploy-05-cloud-compose-verification.md`（加入 `.gitignore` 白名单）
   记录真实命令、结果、资源测量值、容器/卷/网络名称，不含 secret、真实域名或 IP。

## 非目标

- 不做 ARM64 构建和工件比对（06）、Linux 运维脚本和异地备份（07）、迁移工具（08）、
  Web 扫码经 Access（09）、OCI 开通和切换（10）。
- 不修改原生扫码 App，不修改任何业务规则。
- 不创建任何真实云资源，不写入真实 token、域名、IP 或账号。

## 终态规则

- 仓库实现和上述全部自动化通过后返回 `DONE`。本 Task 不依赖外部环境，不应以外部条件结束为
  `CODE_COMPLETE_EXTERNAL_VERIFICATION_PENDING`。
- 无法证明某项断言时如实写明原因，不得以 `CONTINUE` 之外的状态提前结束。
- 下一个 Task：`PUBLIC-DEPLOY-06ARM64 Image and Document Artifact Parity.md`（不在本 Session 启动）。

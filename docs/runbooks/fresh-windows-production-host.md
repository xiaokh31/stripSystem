# 新 Windows 生产主机从零部署（局域网 + Cloudflare Tunnel 外网访问）

## 适用范围

本手册用于**在一台全新的 Windows 电脑上，从零搭建 Bestar 生产主机**，并同时提供：

- 局域网访问：办公室电脑、仓库手机/PDA 通过 `http://<LAN-IP>/` 使用；
- 外网访问：通过 Cloudflare Named Tunnel + Cloudflare Access（MFA）使用 `https://<PUBLIC-HOST>/`。

前提：**不迁移旧数据**。新主机从空数据库开始。如需从旧主机迁移数据，不要用本手册，
改按 [backup-restore.md](backup-restore.md) 和
[production-deployment-beginner-guide.md](production-deployment-beginner-guide.md) 的
"Fresh Install Or Migration" 处理。

本手册把以下文档中与"新 Windows 主机"相关的步骤按顺序串起来；细节冲突时以它们为准：

- [production-deployment-beginner-guide.md](production-deployment-beginner-guide.md)（安装、`.env`、账号初始化）
- [cloudflare-named-tunnel-deployment.md](cloudflare-named-tunnel-deployment.md)（Tunnel、Token、Access、缓存、外网验收）
- [production-startup-troubleshooting.md](production-startup-troubleshooting.md)（启动失败速查）

## 整体流程

| 阶段 | 步骤 | 结果 |
| --- | --- | --- |
| 准备 | 第 0–3 步 | 软件装好，代码和报告模板就位 |
| 第一阶段：局域网基线 | 第 4–5 步 | 局域网内能登录、导入、生成报告和面单 |
| 第二阶段：开启外网 | 第 6–10 步 | 生产命令运行 7 个容器，外网经 Access 可用 |
| 收尾 | 第 11–13 步 | 验收、备份、日常运维 |

**最重要的一条规则：从第 5 步第一次启动开始，每条 `docker compose` 命令都必须带
`--env-file .env`。** 只写 `-f infra/docker/compose.local.yml` 的开发命令不会读取根目录
`.env`，数据库会用开发默认密码初始化，之后用生产命令启动时 API 报 Prisma `P1000` 并循环重启。

## 安全规则（全程适用）

- 不把 `.env`、Tunnel token、数据库密码、`JWT_SECRET`、管理员密码、真实域名和内网 IP
  写进 Git、截图、聊天、工单或 `HANDOFF.md`。
- 不执行 `docker compose down -v`、`prisma migrate reset`、`prisma db push`。
- 不在路由器上做端口转发，不为 PostgreSQL、Redis 或 API 开放主机入站端口。
- 遇到 403 时，不靠放宽 CORS、关闭 Secure cookie 或削弱 ingress 检查来"修复"。

## 占位符

先在密码管理器或离线运维记录中确定以下值。下文用占位符表示，执行命令时替换为实际值，
**不要把实际值写回仓库**。

| 占位符 | 含义 | 示例格式 |
| --- | --- | --- |
| `<LAN-IP>` | 新主机的固定局域网 IP | `192.168.x.y` |
| `<LAN-CIDR>` | 允许访问系统的仓库/办公室网段 | `192.168.x.0/24` |
| `<PUBLIC-HOST>` | 已批准的公网子域名 | `warehouse.example.com` |
| `<DOCKER-CIDR>` | 第 5.5 步查到的 Docker 内部网段 | `172.18.0.0/16` |
| `<REPO-URL>` | Git 仓库地址 | |

## 第 0 步：开始前准备

- [ ] 能登录 Cloudflare 控制台，并有权限管理 Tunnel、DNS、Access（Zero Trust）。
- [ ] 已确定 `<PUBLIC-HOST>`。如果沿用旧主机的公网域名，第 6 步会把 Tunnel 切到新主机。
- [ ] 准备 U 盘，从开发电脑拷出两份报告模板（它们不在 Git 中）：
  - `samples/templates/卸柜报告-En.xlsx`
  - `samples/templates/卸柜报告-Zh.xlsx`
- [ ] 在路由器上给新主机做 DHCP 保留（或设置静态 IP），得到固定的 `<LAN-IP>`。
      IP 变化会导致局域网访问和 `.env` 中的 LAN 配置失效。
- [ ] 准备密码管理器，用于保存第 4 步生成的密钥和管理员密码。
- [ ] 一部能用蜂窝网络的手机，用于第 11 步外网验收。

## 第 1 步：Windows 基础设置

1. **确认 CPU 虚拟化已开启**：任务管理器 → 性能 → CPU，右下角"虚拟化：已启用"。
   未启用时进 BIOS 打开 Intel VT-x（Intel Virtualization Technology）。
2. **完成 Windows Update**，重启到没有待更新为止。
3. **电源设置**（管理员 PowerShell）：插电时不睡眠、不休眠。

   ```powershell
   powercfg /change standby-timeout-ac 0
   powercfg /change hibernate-timeout-ac 0
   ```

4. **网络配置文件设为"专用"**：设置 → 网络和 Internet → 当前网络 → 网络配置文件类型 → 专用网络。
5. **登录方式**：Docker Desktop 只在 Windows 用户登录后才运行。部署账号需要在开机后保持登录
   （锁屏可以，注销不行）。电脑重启后要有人登录一次，或由 IT 按公司规定配置自动登录。

## 第 2 步：安装软件

### 2.1 WSL 2

管理员 PowerShell：

```powershell
wsl --install
```

完成后**重启电脑**。重启后验证：

```powershell
wsl --status
```

默认版本应为 2。不需要在 WSL 里安装或配置 Ubuntu 也能运行本系统。

可选：限制 WSL 2 内存（16GB 主机一般不需要；默认最多使用一半内存）。新建
`%UserProfile%\.wslconfig`：

```ini
[wsl2]
memory=8GB
processors=4
```

### 2.2 Docker Desktop

1. 从 Docker 官网下载并安装 Docker Desktop for Windows。
2. 安装时勾选 **Use WSL 2 instead of Hyper-V**。（Docker VMM 是 macOS 专用，Windows 上不选。）
3. 安装后打开 Docker Desktop → Settings：
   - General：勾选 **Start Docker Desktop when you sign in to your computer**；
   - General：确认 **Use the WSL 2 based engine** 已勾选；
   - 保持 Linux containers（默认）。
4. 等左下角显示 Engine running。

### 2.3 Git for Windows 和 jq

1. 安装 Git for Windows（默认选项即可，它会同时安装 Git Bash）。
2. 安装 `jq`（Tunnel 预检脚本需要）。PowerShell：

   ```powershell
   winget install jqlang.jq
   ```

### 2.4 验证

关掉并重新打开 PowerShell：

```powershell
docker --version
docker compose version
docker run --rm hello-world
git --version
```

打开 **Git Bash**（开始菜单搜索 "Git Bash"）：

```bash
docker --version
jq --version
```

本手册中所有 `.sh` 脚本都在 **Git Bash** 中执行。不要使用 `C:\Windows\System32\bash.exe`，
它可能指向一个没有配置的 WSL 发行版。

## 第 3 步：下载代码并放好报告模板

### 3.1 克隆代码

使用短路径，不要放在 OneDrive、桌面同步目录或网络盘。PowerShell：

```powershell
cd C:\
git clone <REPO-URL> bestar-unloading
cd C:\bestar-unloading
git status
```

私有仓库会弹出 GitHub 登录窗口，按提示登录。`git status` 应显示 `On branch main` 和
`nothing to commit, working tree clean`。之后的生产更新脚本要求 worktree 保持干净：
**不要在生产主机上修改任何被 Git 跟踪的文件。**

### 3.2 放入报告模板

```powershell
mkdir samples\templates -Force
```

把 U 盘中的两份模板复制到 `C:\bestar-unloading\samples\templates\`，然后确认：

```powershell
Get-ChildItem samples\templates
```

必须看到 `卸柜报告-En.xlsx` 和 `卸柜报告-Zh.xlsx`。

为什么必须在第一次构建前放好：API 镜像在构建时把 `samples/` 复制进镜像，运行时读取
`/workspace/samples/templates/卸柜报告-En.xlsx`。构建之后才放模板，必须重新构建 `api`
才会生效。`samples/` 被 Git 忽略，不会让 worktree 变脏。

### 3.3 运行时目录

```powershell
mkdir storage -Force
mkdir C:\bestar-backups -Force
```

`storage/` 保存原始上传文件、解析结果、报告和面单，是生产数据，永远不要删除。

## 第 4 步：配置 `.env`（第一阶段：局域网）

### 4.1 生成密钥

在 PowerShell 中运行两次，分别得到数据库密码和 `JWT_SECRET`（64 位十六进制，不含特殊字符，
可以安全放进数据库连接串）：

```powershell
$bytes = New-Object byte[] 32
[System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
-join ($bytes | ForEach-Object { $_.ToString('x2') })
```

把两个结果保存进密码管理器，**不要贴进聊天或截图**。

### 4.2 创建 `.env`

```powershell
copy .env.example .env
notepad .env
```

只修改下表中的行，其他行保持 `.env.example` 的默认值：

| 变量 | 第一阶段的值 | 说明 |
| --- | --- | --- |
| `POSTGRES_PASSWORD` | 4.1 生成的第一个值 | **只在数据库第一次初始化时生效**，之后不要再改 |
| `POSTGRES_PORT` | `127.0.0.1:15432` | 只绑定本机回环，避免数据库端口暴露到局域网 |
| `REDIS_PORT` | `127.0.0.1:16379` | 同上 |
| `CORS_ORIGINS` | `http://localhost,http://127.0.0.1,http://<LAN-IP>` | 第二阶段会改 |
| `JWT_SECRET` | 4.1 生成的第二个值 | 至少 32 字符 |

保持不变（确认即可）：

- `HTTP_PORT=80`
- `TZ`、`OPERATIONAL_TIME_ZONE`、`NEXT_PUBLIC_OPERATIONAL_TIME_ZONE` 都是 `America/Edmonton`。
  业务时间由代码按全年 MDT（UTC-6）计算，不受 Windows 系统时区影响。
- `NEXT_PUBLIC_API_BASE_URL=/api`
- `PUBLIC_DEPLOYMENT_ENABLED=false`、`BROWSER_COOKIE_SECURE=false`、`TRUSTED_PROXY_MODE=none`
  （第二阶段再改）
- `REPORT_TEMPLATE_PATH`、`WAGE_TEMPLATE_*` 不要修改。

保存后关闭记事本。`.env` 已被 Git 忽略，可以用 `git status` 确认它没有出现在列表中。

## 第 5 步：第一次启动（局域网基线）

### 5.1 启动

PowerShell，在 `C:\bestar-unloading`：

```powershell
Set-Location C:\bestar-unloading
$lanCompose = @('--env-file', '.env', '-f', 'infra/docker/compose.local.yml')
docker compose @lanCompose config --services
docker compose @lanCompose up -d --build
```

`config --services` 应列出 `postgres`、`redis`、`api`、`web`、`worker-python`、`nginx`。
第一次构建需要较长时间（视网速 10–30 分钟）。

如果 Windows 防火墙弹窗询问 Docker Desktop 的网络访问，**只勾选"专用网络"**，不要勾选"公用网络"。

### 5.2 检查

```powershell
docker compose @lanCompose ps
curl.exe http://localhost/api/health
```

6 个容器都应为 `running`/`healthy`，健康检查应返回：

```json
{"status":"ok","database":{"status":"up"}}
```

API 不健康时看日志：`docker logs --tail 100 bestar_api_local`，再对照
[production-startup-troubleshooting.md](production-startup-troubleshooting.md)。

### 5.3 初始化角色和第一个管理员

```powershell
docker compose @lanCompose exec -T api pnpm --filter api prisma db seed
```

创建管理员。以下写法不会把密码留在 PowerShell 历史中：

```powershell
$adminEmail = Read-Host 'Admin email'
$secure = Read-Host 'Admin password' -AsSecureString
$adminPassword = [Runtime.InteropServices.Marshal]::PtrToStringAuto(
  [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure))
docker compose @lanCompose exec -T `
  -e "SEED_ADMIN_EMAIL=$adminEmail" `
  -e "SEED_ADMIN_PASSWORD=$adminPassword" `
  -e "SEED_ADMIN_NAME=Initial Administrator" `
  api pnpm --filter api prisma db seed
Remove-Variable adminPassword, secure
```

其他账号（办公室、仓库、HR、仓库经理）由管理员登录后在系统的用户管理中创建，见
[pilot-account-assignment.md](pilot-account-assignment.md) 和
[account-role-permission-management.md](account-role-permission-management.md)。

### 5.4 开放局域网端口并验证

管理员 PowerShell，只允许仓库/办公室网段访问 80 端口：

```powershell
New-NetFirewallRule -DisplayName "Bestar approved LAN browser" `
  -Direction Inbound -Action Allow -Protocol TCP `
  -LocalPort 80 -RemoteAddress <LAN-CIDR> -Profile Private
```

在另一台局域网电脑的浏览器打开 `http://<LAN-IP>/`：

- [ ] 管理员能登录；
- [ ] 上传一份不含敏感数据的拆柜 Excel，能解析；
- [ ] 能生成并下载拆柜报告（模板缺失时这里会失败，回到第 3.2 步）；
- [ ] 能生成并下载面单 PDF；
- [ ] 同一 Wi-Fi 下的手机能打开 `http://<LAN-IP>/mobile/load-jobs`。

### 5.5 记录 Docker 内部网段

第二阶段的 `TRUSTED_PROXY_CIDRS` 需要它：

```powershell
docker network inspect docker_default --format "{{range .IPAM.Config}}{{.Subnet}}{{end}}"
```

输出类似 `172.18.0.0/16`，记为 `<DOCKER-CIDR>`。如果提示网络不存在，用
`docker network ls` 找到以 `_default` 结尾、包含 `bestar_nginx_local` 的网络
（`docker network inspect <名称>`）。该网段必须是私有地址（`10.`、`172.16–31.`、`192.168.`）。

### 5.6 第一份备份

Git Bash，在 `C:\bestar-unloading`（Git Bash 路径为 `/c/bestar-unloading`）：

```bash
cd /c/bestar-unloading
BACKUP_DIR=/c/bestar-backups scripts/backup-postgres.sh
BACKUP_DIR=/c/bestar-backups scripts/backup-storage.sh
ls -lh /c/bestar-backups
```

确认生成了非空的 `.sql` 和 `storage-*.tar.gz`。

> 第一阶段到此结束。**从第 9 步起，`$lanCompose` 这套命令不再使用**，只用生产命令。

## 第 6 步：处理旧主机和 Cloudflare Tunnel

系统只允许**一台主机写数据**。如果旧主机的 `cloudflared` 仍用同一个 Tunnel token 运行，
外网请求会被分到两台主机，数据就会分裂。按下面两种情况之一处理。

### 情况 A（推荐）：沿用现有 Tunnel、公网域名和 Access 配置

1. **停掉旧主机的整套服务**。在旧主机的仓库目录打开 PowerShell：

   ```powershell
   $bestarCompose = @(
     '--env-file', '.env',
     '-f', 'infra/docker/compose.local.yml',
     '-f', 'infra/docker/compose.public.yml',
     '-f', 'infra/docker/compose.cloudflare-tunnel.yml'
   )
   docker compose @bestarCompose --profile public-tunnel stop
   ```

   旧数据虽然不再需要，在新主机验收完成前也**不要删除**旧主机的数据卷或 `storage/`。
2. **作废旧 token**：Cloudflare 控制台 → **Networking > Tunnels** → 打开该 Tunnel →
   **Refresh token**。旧主机即使被误启动，也无法再接入。
3. 从新生成的安装命令中**只提取**以 `eyJ` 开头的 token，临时放在私密文本编辑器中，
   **不要执行**控制台给出的 `docker run ... --token ...` 命令。第 7 步会把它写入文件。
4. 在该 Tunnel 的 Connectors 页面确认没有旧主机的活动连接。
5. 打开 **Routes**，确认 Published application route 的 Service URL **正好是**
   `http://nginx:8080`（不是 `http://nginx:80`，也不是任何 IP）。如果不是，在这里改正。

### 情况 B：新建 Tunnel

按 [cloudflare-named-tunnel-deployment.md](cloudflare-named-tunnel-deployment.md)
第 5 节创建 remotely-managed Tunnel、第 6 节添加唯一的 Published route
（Service URL `http://nginx:8080`）。旧 Tunnel 在新主机验收后删除，并同样先停止旧主机。

## 第 7 步：保存 Tunnel token

### 7.1 写入文件（Git Bash）

```bash
cd /c/bestar-unloading
umask 077
mkdir -p .secrets
printf 'Paste Cloudflare tunnel token, then press Enter: '
IFS= read -r -s CLOUDFLARE_TUNNEL_TOKEN
printf '\n'
printf '%s' "$CLOUDFLARE_TUNNEL_TOKEN" > .secrets/cloudflare-tunnel-token
unset CLOUDFLARE_TUNNEL_TOKEN
wc -c < .secrets/cloudflare-tunnel-token
```

粘贴时屏幕不显示内容。`wc -c` 应输出一个大于 80 的数字。不要用 `cat` 查看文件内容。
写完后关闭第 6 步的临时文本编辑器，并清除它的草稿和最近文件记录。

### 7.2 收紧 Windows 文件权限（PowerShell）

Windows 预检要求：关闭继承，只允许当前部署账号、`SYSTEM` 和本机 Administrators 访问。

```powershell
Set-Location C:\bestar-unloading
$tokenPath = (Resolve-Path .secrets\cloudflare-tunnel-token).Path
$currentSid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
icacls.exe $tokenPath /inheritance:r
icacls.exe $tokenPath /grant:r "*${currentSid}:(F)" "*S-1-5-18:(F)" "*S-1-5-32-544:(F)"
powershell.exe -NoProfile -ExecutionPolicy Bypass `
  -File scripts\verify-windows-secret-file-acl.ps1 -TokenPath $tokenPath
```

最后一条应输出 `Windows secret-file ACL: PASS`。

## 第 8 步：配置 `.env`（第二阶段：开启外网）

`notepad .env`，修改下表中的行：

| 变量 | 值 |
| --- | --- |
| `PUBLIC_DEPLOYMENT_ENABLED` | `true` |
| `PUBLIC_BASE_URL` | `https://<PUBLIC-HOST>` |
| `CORS_ORIGINS` | `https://<PUBLIC-HOST>`（必须与 `PUBLIC_BASE_URL` 完全相同，只有这一项） |
| `BROWSER_COOKIE_SECURE` | `true` |
| `LAN_BROWSER_ENABLED` | `true` |
| `LAN_BROWSER_ORIGINS` | `http://<LAN-IP>`（精确 origin，不能写网段） |
| `LAN_BIND_ADDRESS` | `<LAN-IP>` |
| `LAN_HTTP_PORT` | `80` |
| `PUBLIC_HTTP_PORT` | `8080` |
| `TRUSTED_PROXY_MODE` | `cloudflare-tunnel` |
| `TRUSTED_PROXY_CIDRS` | `<DOCKER-CIDR>`（第 5.5 步的结果） |
| `AUTH_RATE_LIMIT_FAIL_CLOSED` | `true` |
| `CLOUDFLARE_TUNNEL_TOKEN_FILE` | 保持 `../../.secrets/cloudflare-tunnel-token` |

不要修改 `POSTGRES_PASSWORD` 和 `JWT_SECRET`。

切换后的访问方式：

- 局域网用户**只能**用 `http://<LAN-IP>/` 访问。`http://localhost/`、主机名或其他地址会被拒绝。
- 外网用户用 `https://<PUBLIC-HOST>/`。
- 主机本机的 `localhost:80` 不再监听；本机浏览器同样用 `http://<LAN-IP>/`。

## 第 9 步：用生产命令启动

### 9.1 预检（Git Bash）

```bash
cd /c/bestar-unloading
scripts/cloudflare-tunnel-local.sh preflight
```

结尾必须是：

```text
Cloudflare named-tunnel startup preflight: PASS
```

失败时按输出的错误码处理：`JQ_REQUIRED` 回到第 2.3 步；`TOKEN_FILE_*` 回到第 7 步；
`PUBLIC_BASE_URL`、`CORS`、`TRUSTED_PROXY_*`、`LAN_*` 相关错误回到第 8 步。

### 9.2 启动和检查（Git Bash）

```bash
scripts/cloudflare-tunnel-local.sh start
scripts/cloudflare-tunnel-local.sh status
scripts/cloudflare-tunnel-local.sh logs
scripts/cloudflare-tunnel-local.sh probe
API_HEALTH_URL=http://<LAN-IP>/api/health WEB_URL=http://<LAN-IP>/ scripts/healthcheck.sh
```

预期：

- `status` 显示 7 个容器：`bestar_postgres_local`、`bestar_redis_local`、`bestar_api_local`、
  `bestar_web_local`、`bestar_worker_python_local`、`bestar_nginx_local`、`bestar_cloudflared_local`，
  最终都是 healthy；
- `logs` 中 `cloudflared` 显示连接成功，没有循环认证失败；
- `probe` 和 `healthcheck.sh` 通过。

PostgreSQL 和 Redis 不应再有主机端口（PowerShell 中两条命令都应没有输出）：

```powershell
docker port bestar_postgres_local
docker port bestar_redis_local
```

### 9.3 以后在 PowerShell 中使用的生产命令

每次打开新的 PowerShell 窗口先定义：

```powershell
Set-Location C:\bestar-unloading
$bestarCompose = @(
  '--env-file', '.env',
  '-f', 'infra/docker/compose.local.yml',
  '-f', 'infra/docker/compose.public.yml',
  '-f', 'infra/docker/compose.cloudflare-tunnel.yml'
)
docker compose @bestarCompose --profile public-tunnel ps
```

**生产主机禁止使用** `docker compose -f infra/docker/compose.local.yml ...`（不带 `--env-file`
和两个 overlay）。它会让 PostgreSQL/Redis 重新暴露端口，并导致 `P1000`。

## 第 10 步：Cloudflare Access 和缓存

- **情况 A（沿用现有配置）**：在 Zero Trust → Access controls → Applications 中确认该
  `<PUBLIC-HOST>` 的 Self-hosted application 仍存在、Allow policy 只包含批准的人员并要求 MFA，
  没有 Bypass policy；在 Cache Rules 中确认该主机名的 Bypass cache 规则仍是 Active。
- **情况 B（新建 Tunnel 或新域名）**：按
  [cloudflare-named-tunnel-deployment.md](cloudflare-named-tunnel-deployment.md)
  第 9 节配置 Access + MFA（含 9.0 扫码会话时长），第 10 节配置 Bypass cache。

## 第 11 步：验收

### 11.1 局域网

用办公室电脑和仓库手机，在 `http://<LAN-IP>/` 上完成
[production-deployment-beginner-guide.md](production-deployment-beginner-guide.md) 的
"Production Acceptance Checklist"，重点：

- [ ] 管理员、办公室、仓库账号都能登录，越权页面被拒绝；
- [ ] 导入、重复导入检测、报告生成下载、面单 PDF 生成下载；
- [ ] 面单在 150mm x 100mm 纸上关闭缩放打印，尺寸正确；
- [ ] 手机/PDA 扫码一次只改变一次托盘状态。

### 11.2 外网

用**手机蜂窝网络**（不要连公司 Wi-Fi），按
[cloudflare-named-tunnel-deployment.md](cloudflare-named-tunnel-deployment.md) 第 12 节：

- [ ] 未授权身份被 Access 拒绝；授权身份需要 MFA；
- [ ] 通过 Access 后仍需要 Bestar 登录；
- [ ] 中英文切换正常；角色权限正确；
- [ ] 上传、报告/面单/工资文件下载正常；响应头没有 `CF-Cache-Status: HIT`；
- [ ] 登出后会话失效；审计记录归属正确的 Bestar 用户。

### 11.3 外部门禁记录

新主机替代了原来的 Windows 主机，`PUBLIC-DEPLOY-04` 和 `PUBLIC-DEPLOY-02` 剩余的现场门禁
（公网/局域网隐私窗口矩阵、断网与局域网阻断演练、防火墙检查、Token 轮换等）都在**新主机**上执行，
脱敏证据记录到对应报告。截图中不得出现真实域名、IP、邮箱、密码、Cookie 或 token。

## 第 12 步：备份

每天下班后和每次更新前，在 Git Bash 中执行：

```bash
cd /c/bestar-unloading
BACKUP_DIR=/c/bestar-backups scripts/backup-postgres.sh
BACKUP_DIR=/c/bestar-backups scripts/backup-storage.sh
ls -lh /c/bestar-backups
```

- 数据库和 `storage/` 必须**一起**备份，只备份数据库不够。
- 这台电脑只有一块硬盘：定期把 `C:\bestar-backups` 复制到移动硬盘或公司批准的其他位置。
- 恢复步骤见 [backup-restore.md](backup-restore.md)。

## 第 13 步：日常运维和代码更新

| 场景 | 做法 |
| --- | --- |
| 电脑重启 | 登录 Windows，等 Docker Desktop 启动，容器会自动恢复。用 9.3 的 `ps` 检查；有服务不健康时执行 `docker compose @bestarCompose --profile public-tunnel up -d` |
| 只关闭外网入口 | Git Bash：`scripts/cloudflare-tunnel-local.sh stop`（局域网不受影响） |
| 停止全部服务（保留数据） | `docker compose @bestarCompose --profile public-tunnel stop` |
| 更新代码 | 见下 |

更新代码（PowerShell）：

```powershell
Set-Location C:\bestar-unloading
git pull --ff-only
scripts\update-production.cmd -ValidateOnly
# 通知办公室和仓库暂停导入、生成和扫码
scripts\update-production.cmd -BusinessPaused
```

成功时最后一行是 `PRODUCTION_UPDATE:PASS`。失败时输出 `PRODUCTION_UPDATE_FAILED:<CODE>`，
保持业务暂停，按 [cloudflare-named-tunnel-deployment.md](cloudflare-named-tunnel-deployment.md)
第 13.2 节和 [production-startup-troubleshooting.md](production-startup-troubleshooting.md)
处理，不要反复重试、删除数据卷或重置密码。

## 常见问题

| 现象 | 原因和处理 |
| --- | --- |
| `docker` 命令报连接错误 | Docker Desktop 没启动或用户未登录。打开 Docker Desktop，等 Engine running |
| API 循环重启，日志有 `P1000` | 第一次启动时没带 `--env-file .env`，或之后改过 `POSTGRES_PASSWORD`。见 [production-startup-troubleshooting.md](production-startup-troubleshooting.md) 第 4 节，不要删除数据卷 |
| `... is required` | `.env` 缺第二阶段变量，回到第 8 步 |
| 报告生成失败 | `samples/templates/卸柜报告-En.xlsx` 不存在，或放入后没重新构建。放好后执行 `docker compose @bestarCompose --profile public-tunnel up -d --build api` |
| 预检报 `JQ_REQUIRED` | Git Bash 找不到 `jq`。安装后重新打开 Git Bash |
| 预检报 `TOKEN_FILE_*` | token 文件缺失、内容不对或 ACL 不合格，回到第 7 步 |
| 外网 403 `LAN_BROWSER_INGRESS_MISMATCH` | Cloudflare Published route 没有指向 `http://nginx:8080`，在控制台改正 |
| 局域网浏览器 403 或登录失败 | 没有用 `http://<LAN-IP>/` 精确访问，或 `LAN_BROWSER_ORIGINS` 与实际地址不一致 |
| 手机打不开局域网地址 | 手机不在同一网段，或第 5.4 步防火墙规则的 `<LAN-CIDR>` 不对 |
| 面单打印尺寸不对 | 使用 150mm x 100mm 纸，打印时关闭缩放 |

## 离线记录（不进 Git）

保存在密码管理器或上锁的运维文档中：

- 主机名、`<LAN-IP>`、`<LAN-CIDR>`、`<DOCKER-CIDR>`、`<PUBLIC-HOST>`；
- `POSTGRES_PASSWORD`、`JWT_SECRET` 及其保管人；
- 管理员账号保管人；
- Cloudflare Tunnel 名称和 Access application 名称（不记录 token）；
- 备份位置和恢复负责人；
- 打印机型号和面单纸设置。

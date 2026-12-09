# OCI 云端部署、演练与切换（运维 runbook）

> **已挂起（2026-12-09）：不要按本文开通或切换。** OCI 个人账号注册失败，项目负责人决定挂起 OCI 线路，
> 生产继续使用办公室 Windows 主机 + Cloudflare Named Tunnel，操作见
> [cloudflare-named-tunnel-deployment.md](cloudflare-named-tunnel-deployment.md) 和
> [production-startup-troubleshooting.md](production-startup-troubleshooting.md)。本文保留，恢复 OCI 线路时再使用。

> 对应 Task：`prompts/tasks/PUBLIC-DEPLOY-10OCI Provisioning Rehearsal and Cutover Exit Gate.md`。
> 产品决定见 `docs/product/07-free-cloud-deployment-plan.md` 第 5 节，架构约束见
> `docs/adr/0005-single-writer-public-access-and-cloud-hosting.md`。
>
> 本文把开通、初始化、演练、切换、回退和日常运维串成一条路线，具体命令尽量引用已有的工具和 runbook：
>
> - 启动、更新、备份、监控：`scripts/cloud-production.sh` 等，见 [cloud-host-operations.md](cloud-host-operations.md)（PUBLIC-DEPLOY-07）；
> - 迁移、双人核对清单、回退：`scripts/cloud-migration.sh` / `scripts\cloud-migration.cmd`，见
>   [cloud-migration-cutover.md](cloud-migration-cutover.md)（PUBLIC-DEPLOY-08）；
> - Cloudflare Tunnel 和 Access：[cloudflare-named-tunnel-deployment.md](cloudflare-named-tunnel-deployment.md)；
> - 网页扫码经 Access：[warehouse-operator-manual.md](warehouse-operator-manual.md) 的 "Browser Scanning Through the Public Address"。
>
> 本文和执行记录都**不得**出现密码、token、私钥、OCID、真实域名、IP、员工姓名或客户数据。
> 外部门禁的执行结果只以脱敏形式写入 `docs/reports/public-deploy-10-cloud-cutover-verification.md`。
> OCI 的免费额度随时可能变化：每次开通或调整资源前，重新核对第 13 节的官方页面。

## 0. 铁律

1. **任何时刻只有一个可写系统。** 切换完成前，办公室 Windows 主机是唯一 writer；切换后是云端 VM。
2. **同一个生产 Tunnel token 永远只在一台主机上运行。** 演练使用**单独的演练 Tunnel 和演练 hostname**（第 5.3 节），
   不得在 VM 上用生产 token 启动 `cloudflared`，直到切换清单第 8 项。
3. 云端只用 `scripts/cloud-production.sh`、`scripts/cloud-migration.sh` 和 07 的配套脚本，**不手敲 Compose 文件列表**。
4. 永远不运行 `docker compose down -v`、`prisma migrate reset`、`prisma db push`，不删除数据盘、`storage/` 或备份。
5. 只用 Always Free 资源，不升级付费，不创建任何不带 Always Free 标签的资源。
6. 隐私书面批准取得之前，云端只允许测试或脱敏数据。
7. 不制造 CPU、内存或网络假负载来规避闲置回收。
8. 备份私钥（age identity）不放到 VM 上。

## 1. 角色、账号持有和交接（不写凭据）

| 角色 | 职责 | 记录方式 |
| --- | --- | --- |
| 账号持有人（项目负责人） | OCI 个人账号、MFA 设备、恢复方式；创建和删除 OCI 资源；Cloudflare 控制台管理员之一 | 只写角色，不写姓名和邮箱 |
| 运维 operator | 执行 VM、Windows 和迁移命令 | 切换清单记录 `operator` |
| 核对人 checker | 逐项复核 operator 的结果、Cloudflare 控制台 connector 状态 | 切换清单记录 `checker` |
| 备份私钥保管人（至少两人，可与上面重叠） | 持有 age identity；每月恢复演练 | 私钥只存在办公室电脑和公司密码管理器 |
| 公司负责人 | 书面批准真实数据进入个人名义的 OCI 账号；批准切换日期 | 报告只写"已批准"和日期 |

账号持有人不在时的交接（开通当天就要准备好，不等出事）：

- **数据永远能取回**：每日加密备份由办公室电脑或 Mac 拉取（第 10.1 节），私钥至少两人持有。即使 OCI 账号完全无法登录，
  也能用最新的异地备份退回 Windows 主机（第 11 节），不需要 OCI 控制台。
- **控制台访问**：OCI 账号的恢复方式（备用 MFA 设备或恢复码）由账号持有人登记在公司密码管理器中，并说明谁有权在紧急情况下取用。
  仓库只记录"恢复方式已登记"和登记日期。
- **SSH**：管理用 SSH 公钥可以有多把（每个运维一把），私钥各自保存；离职时从 VM 的 `~/.ssh/authorized_keys` 删除对应公钥。
- **Cloudflare**：至少两个管理员能登录 Zero Trust 控制台（停止或检查 connector、修改 Access 允许名单）。
- 交接清单每季度核对一次；人员变动时当天更新。

## 2. OCI 开通清单

每一项在报告第二部分第 2 项中记录"时间 / 执行人角色 / 结果 / 证据位置"。证据只保存截图的位置说明或脱敏文字，
截图里的 OCID、IP、邮箱必须打码后才能离开控制台。

### 2.1 账号

- [ ] 用项目负责人已注册的**个人账号**登录；**不升级付费**（不点 Upgrade / Pay As You Go）。
- [ ] 账号已开启 MFA；恢复方式已按第 1 节登记。
- [ ] **home region 是加拿大区域**（多伦多或蒙特利尔）。home region 在注册时确定，不能更改；不是加拿大区域时**停止**，
      继续使用 Windows 主机，并报告产品负责人。
- [ ] 核对 `Governance & Administration > Tenancy Management > Limits, Quotas and Usage`：A1 免费额度（2026-12-08 官方页面为
      2 OCPU / 12 GB，按月 1,500 OCPU 小时 / 9,000 GB 小时）、block volume 合计 200 GB、5 个 volume backup。
      控制台显示的数值与本文不同时，以开通当天的官方页面为准，并在报告中记录实际值。
- [ ] 试用额度（trial credits）期间不创建任何付费资源。官方说明：试用结束后，用试用额度创建的付费资源会被回收；
      超出 Always Free 额度的 A1 实例会被停用并在 30 天后删除。因此从第一天起只按 Always Free 规格创建。
- [ ] 可选：用 compartment quota 把 A1 限制在免费额度内，防止误建。预算告警不是硬上限，只作为补充。

### 2.2 网络

- [ ] 创建一个 VCN 和一个子网（private 或 public 都可以；public 子网时不给实例分配公网 IP 也可以，
      但 `cloudflared` 和 `apt`/`git`/Docker 拉取需要出站，private 子网需要 NAT Gateway——**NAT Gateway 是否免费以开通当天官方页面为准**，
      不免费时使用 public 子网 + 实例公网 IP + 全部入站关闭）。
- [ ] Security List 和 Network Security Group：**入站规则全部删除**（包括默认的 22/tcp 和 ICMP），只保留出站。
- [ ] 不创建 Load Balancer、不开放任何端口。

### 2.3 VM 和磁盘

- [ ] Shape：`VM.Standard.A1.Flex`，**2 OCPU / 8 GB**（第 9 节按实测可调小，例如 6 GB）。创建前确认显示 Always Free 标签。
- [ ] 镜像：Ubuntu 24.04（aarch64）。
- [ ] Boot volume：50 GB。
- [ ] 数据 block volume：约 100 GB（**生产数据盘**，演练期间保持空白，见第 6.1 节）。
- [ ] 演练 block volume：50 GB（只放测试或脱敏数据；切换后删除）。boot 50 + 数据 100 + 演练 50 = 200 GB，正好不超过免费合计。
      预算不够时可以先不建数据盘，用演练盘完成演练后**删除**演练盘，再建数据盘（同样保证生产数据盘从空白开始）。
- [ ] 卷挂载方式选 paravirtualized（不需要 iSCSI 命令）。
- [ ] 全部资源带 Always Free 标签；`Billing & Cost Management` 中没有任何计费项目。
- [ ] 容量不足（`Out of host capacity`）：官方说明这是 home region 暂时缺少 Always Free shape。换一个 availability domain、
      换时段重试（例如当地清晨）；多次失败仍不行时，**继续使用 Windows 主机**并在报告中记录决定和日期，不升级付费。

### 2.4 管理登录（OCI Bastion）

- [ ] 启用 Bastion 服务，目标子网为 VM 所在子网；允许的客户端 CIDR 只填运维当时的出口地址，用完删除会话。
- [ ] 实例启用 Bastion 插件（Oracle Cloud Agent），使用 "Managed SSH session"。
- [ ] 运维 SSH 公钥在创建 VM 时放入，私钥只在运维自己的电脑上。
- [ ] Bastion 会话有最长时长限制（以官方页面为准），适合人工管理，**不适合每天自动拉取备份**。
      自动拉取使用以下二选一，并在报告第 2 项写明选择和理由：
  1. Cloudflare Tunnel 的 SSH 路由 + 单独的 Access 应用（只允许运维身份或拉取用的办公室设备），`~/.ssh/config` 中用
     `cloudflared access ssh` 作为 ProxyCommand；07 方案第 4 节允许这种方式，但要记录理由；
  2. 07 的可选 S3 兼容模式（`CLOUD_BACKUP_OFFSITE_MODE=s3`），目标必须在 Oracle 之外且不产生费用。

## 3. VM 初始化

以下命令在 VM 上以运维用户执行。路径只是示例：数据盘 `/srv/bestar-data`，演练盘 `/srv/bestar-rehearsal`，
仓库 `/opt/bestar`，secret 目录 `/etc/bestar`。

### 3.1 挂载磁盘

```bash
lsblk -f                                   # 找到两块新卷（没有文件系统）
sudo mkfs.ext4 -L bestar-data /dev/<数据盘>         # 只对刚创建、确认为空的卷执行
sudo mkfs.ext4 -L bestar-rehearsal /dev/<演练盘>
sudo mkdir -p /srv/bestar-data /srv/bestar-rehearsal
sudo blkid /dev/<数据盘> /dev/<演练盘>              # 记下 UUID（不写进报告）
# /etc/fstab，按 UUID 挂载，加 nofail（卷没挂上时系统仍能启动，bestar-cloud.service 会拒绝启动）
#   UUID=<数据盘UUID>  /srv/bestar-data       ext4  defaults,nofail  0 2
#   UUID=<演练盘UUID>  /srv/bestar-rehearsal  ext4  defaults,nofail  0 2
sudo mount -a && findmnt /srv/bestar-data /srv/bestar-rehearsal
sudo chown "$USER": /srv/bestar-data /srv/bestar-rehearsal
```

**`mkfs` 只能对新卷执行一次。** 以后任何时候看到挂载点是空的，先查 `findmnt` 和 OCI 控制台的挂载状态，不要重新格式化。

### 3.2 安装 Docker

按 Docker 官方文档 "Install Docker Engine on Ubuntu" 的 apt 仓库方式安装 `docker-ce`、`docker-ce-cli`、`containerd.io`、
`docker-buildx-plugin`、`docker-compose-plugin`（arm64 包）。然后：

```bash
sudo usermod -aG docker "$USER"    # 重新登录后生效
sudo systemctl enable --now docker.service
docker version && docker compose version && docker buildx version
uname -m                            # 必须是 aarch64
```

再安装 `git`。不在宿主机安装 Node、pnpm、Python 依赖；所有构建和检查都在容器里进行。

### 3.3 克隆仓库

```bash
sudo mkdir -p /opt/bestar && sudo chown "$USER": /opt/bestar
git clone <仓库地址> /opt/bestar     # 私有仓库用只读 deploy key；key 不进仓库
cd /opt/bestar && git checkout main && git status --short   # 必须干净
```

### 3.4 `.env` 和 secret 文件

```bash
sudo install -d -m 0750 -o "$USER" -g "$USER" /etc/bestar
cp .env.example .env && chmod 600 .env
```

按 [cloud-host-operations.md](cloud-host-operations.md) 第 1.2 节填写云端必填项。演练阶段：

- `BESTAR_DATA_ROOT=/srv/bestar-rehearsal`；
- `PUBLIC_BASE_URL` 和 `CORS_ORIGINS` 填**演练 hostname**（第 5.3 节），不是生产域名；
- `CLOUDFLARE_TUNNEL_TOKEN_FILE=/etc/bestar/tunnel-token-rehearsal`（演练 Tunnel 的 token，`chmod 400`）；
- `CLOUD_BACKUP_AGE_RECIPIENTS_FILE=/etc/bestar/backup-recipients.txt`（只有公钥，`chmod 400`，见 07 第 1.3 节）；
- `POSTGRES_PASSWORD`、`JWT_SECRET` 用新生成的随机值，记入公司密码管理器；**不要**复用 Windows 主机的值。

secret 文件属于运维用户，权限 `0400` 或 `0600`；`.env` 为 `0600`。`cloud-production.sh` 在权限过宽时会拒绝启动。

### 3.5 首次启动和健康检查

```bash
scripts/cloud-data-root-init.sh /srv/bestar-rehearsal
scripts/cloud-production.sh start        # 期望 CLOUD_START:PASS（首次会构建 arm64 镜像，耗时较长）
scripts/cloud-production.sh status       # 期望 CLOUD_STATUS:HEALTHY
scripts/cloud-production.sh update --validate-only   # 全部容器 healthy 后再跑，不改动任何东西
```

空库需要初始化角色和第一个管理员（只在演练盘上做；正式切换的数据库来自 Windows 导入，不运行 seed）：

```bash
read -r -p 'admin email: ' SEED_ADMIN_EMAIL; read -r -s -p 'admin password: ' SEED_ADMIN_PASSWORD; echo
export SEED_ADMIN_EMAIL SEED_ADMIN_PASSWORD SEED_ADMIN_NAME="Rehearsal Administrator"
docker exec -e SEED_ADMIN_EMAIL -e SEED_ADMIN_PASSWORD -e SEED_ADMIN_NAME bestar_api_cloud pnpm --filter api prisma db seed
unset SEED_ADMIN_EMAIL SEED_ADMIN_PASSWORD SEED_ADMIN_NAME
```

演练账号只用于演练，切换后随演练盘一起删除。

### 3.6 systemd 自启动、备份和监控

按 [cloud-host-operations.md](cloud-host-operations.md) 第 1.4 节运行 `scripts/cloud-install-systemd.sh` 并启用
`bestar-cloud.service`、`bestar-cloud-backup.timer`、`bestar-cloud-monitor.timer`。单元文件里的 `RequiresMountsFor=`
取自当时 `.env` 的 `BESTAR_DATA_ROOT`，**换数据盘后必须重新生成并安装单元文件**（第 8.2 节）。

## 4. 云端启动失败排查

结构与 Windows 的 [production-startup-troubleshooting.md](production-startup-troubleshooting.md) 相同；失败 code 全表见
[cloud-host-operations.md](cloud-host-operations.md) 第 3 节。

### 4.1 唯一启动命令

| 场景 | 命令 |
| --- | --- |
| 启动 | `scripts/cloud-production.sh start` |
| 状态 | `scripts/cloud-production.sh status` |
| 停止（保留数据） | `scripts/cloud-production.sh stop` |
| 重启后 | 一般不用操作，`bestar-cloud.service` 在数据盘挂好后自动启动；先看 `status` 和 `journalctl -u bestar-cloud.service` |
| 更新代码 | `git pull --ff-only` → `update --validate-only` → 业务暂停 → `update --business-paused` |

**禁止**：`docker compose -f infra/docker/compose.local.yml up ...`（开发命令）或任何手写的 `-f` 列表。漏掉
`--env-file .env` 会用开发默认密码连接已有数据库（`P1000`），漏掉 `compose.cloud.yml` 会启用局域网 listener 并暴露端口。

### 4.2 先找第一条真实错误

```bash
scripts/cloud-production.sh status
docker ps -a --format 'table {{.Names}}\t{{.Status}}'
docker logs --tail 100 bestar_api_cloud
docker logs --tail 50 bestar_postgres_cloud
journalctl -u bestar-cloud.service --since '1 hour ago'
```

日志里出现密码或连接串时，转发前先打码。

### 4.3 关键字对照

| 输出或日志关键字 | 原因 | 处理 |
| --- | --- | --- |
| `CLOUD_OPS_FAILED:CLOUD_DATA_ROOT_NOT_MOUNTED` | 数据盘没挂上（挂载点只是 boot 盘上的空目录） | `findmnt`、OCI 控制台检查挂载；挂好后 `sudo systemctl start bestar-cloud.service`。**不要**在空目录上运行 `cloud-data-root-init.sh` 或 `mkfs` |
| `CLOUD_ENV_*`、`CLOUD_*_PERMISSIONS` | `.env` 缺键或 secret 文件权限过宽 | 按 07 第 1.2 节补全，`chmod 600 .env`、`chmod 400 <secret>` |
| `P1000`、`password authentication failed` | 数据库密码与数据目录初始化时的不一致 | 情况 A（启动方式不对）：改用 4.1 的命令。情况 B（`.env` 的 `POSTGRES_PASSWORD` 改过）：按 Windows runbook 第 4.3 节同样的思路把数据库密码改回密码管理器中的值，容器名换成 `bestar_postgres_cloud`。**不要**删除数据目录 |
| `P3009`、`P3018`、`MIGRATION_TARGET_MIGRATE_FAILED` | migration 失败 | 不 reset。先 `scripts/cloud-production.sh backup`，再按 [database-migrations.md](database-migrations.md) 处理 |
| `CLOUD_CONTAINER_<服务>_UNHEALTHY`，PostgreSQL 日志 `automatic recovery in progress` | 非正常关机后数据库在恢复 | 等到 `ready to accept connections`，再 `start` |
| `CLOUD_REPORT_TEMPLATE_MISSING` | 镜像里没有 Git 跟踪的报告模板 | 确认 checkout 完整后重新 `start`（会重新构建） |
| `CLOUD_TUNNEL_TOKEN_FILE_*`、`cloudflared` unhealthy | token 文件缺失、格式或权限不对；或 token 属于另一个 Tunnel | 核对 `.env` 指向的是当前阶段的 token（演练或生产） |
| 公网 `502`/`1033`，控制台 connector 离线 | `cloudflared` 没运行或出站被阻断 | `status`；检查 VCN 出站规则 |
| 公网 403 `LAN_BROWSER_INGRESS_MISMATCH` | Published Route 指向 `http://nginx:80` | 在 Cloudflare 改为 `http://nginx:8080`（云端没有 80 listener） |
| `No space left on device`、`CLOUD_DISK_*` | 磁盘满 | `df -h`；检查 `${BESTAR_DATA_ROOT}/backups` 的保留和 Docker 镜像（`docker image prune`，不要 `volume prune`） |
| 实例 Stopped / 被回收 | Oracle 闲置回收或额度变化 | 第 9 节、第 11 节 |

### 4.4 退出门禁（恢复业务前全部满足）

- `scripts/cloud-production.sh status` 为 `CLOUD_STATUS:HEALTHY`，`bestar_api_cloud` 的 restart count 不再增加；
- `docker logs --since 10m bestar_api_cloud` 没有新的 `P1000`、`P3009`、`P3018`；
- `scripts/cloud-production.sh update --validate-only` 通过（包含 migration 状态、无非 loopback 端口、队列为 0）；
- `scripts/cloud-monitor.sh run` 没有非 ok 行；
- 无痕窗口访问公网 hostname：先出现 Access 登录，再出现 Bestar 登录页；
- Cloudflare 控制台该 Tunnel 只有云端一个 connector。

## 5. Cloudflare Access 配置

### 5.1 生产应用（沿用 PUBLIC-DEPLOY-02 的 Self-hosted 应用）

按 [cloudflare-named-tunnel-deployment.md](cloudflare-named-tunnel-deployment.md) 第 9 节和第 9.0 节：

- Self-hosted application 覆盖整个生产 hostname；Allow policy 只包含批准的身份或用户组；**要求 MFA**；不建 Bypass policy；
  不用 service token。
- **允许名单包含每一个扫码人员**：切换前按 9.0 节的申请流程逐人加入，并让每个人在自己的设备上完成一次
  Access + MFA + Bestar 登录。名单只保存在 Cloudflare 控制台和公司人事记录中。
- **会话时长**：application session 至少覆盖一个完整班次加交接余量。班次不超过 12 小时时保持 24 小时；
  不要设成 1 小时以内。过期时 Web 会把扫码放进离线队列并提示"重新登录"（09 的行为）。
- Published Route：`http://nginx:8080`（PUBLIC-DEPLOY-04 的外部前置）。

### 5.2 离职和换岗

当天从 Access policy 或用户组移除，并在 Bestar 中停用账号；记录只写日期和"已移除"。

### 5.3 演练 Tunnel 和演练 hostname

演练期间 Windows 主机仍在用生产 Tunnel，因此 VM 必须使用**另一个 Tunnel**：

1. 在 Zero Trust 新建 Named Tunnel（例如名称含 `rehearsal`），Published Route 指向 `http://nginx:8080`，
   hostname 使用同一域名下的一个演练子域名（真实名称不写进仓库）。
2. 为演练 hostname 建一个 Self-hosted Access 应用，Allow policy 只包含参与演练的人员，要求 MFA，会话 24 小时。
3. 演练 token 只放在 VM 的 `/etc/bestar/tunnel-token-rehearsal`。
4. 切换完成并通过第 8.4 节后，删除演练 Tunnel、演练 hostname 的 DNS 记录和 Access 应用，删除 VM 上的演练 token。

**注意**：浏览器的离线扫码队列按网址（origin）分开保存。演练 hostname 上留下的待同步记录不会出现在生产域名下；
演练结束时在每台演练设备上同步或清空演练 hostname 的队列，避免混淆。

## 6. 演练（测试或脱敏数据）

### 6.1 原则

- 全部演练在**演练盘**（`BESTAR_DATA_ROOT=/srv/bestar-rehearsal`）和**演练 Tunnel** 上进行。
- 生产数据盘 `/srv/bestar-data` 只运行过 `cloud-data-root-init.sh`，保持空白；正式导入时 `target-preflight` 会拒绝任何非空目标
  （`MIGRATION_TARGET_NOT_EMPTY` / `MIGRATION_TARGET_UNKNOWN_DATA`），演练盘不能直接拿来做切换目标。
- 隐私书面批准之前不得导入真实业务文件；只用 Git 跟踪的样本、测试 fixture 或脱敏文件。

### 6.2 演练矩阵

每一行在报告第二部分第 5 项记录结果。

| # | 演练项 | 做法 | 通过标准 |
| --- | --- | --- | --- |
| R1 | VM 原生工件一致性 | 在 VM 上运行 `scripts/verify-arm64-artifact-parity.sh`（06）。演练栈在跑时，先确认内存余量；必要时在非演练时段运行 | `ARM64_PARITY_GATE=PASS`，证据目录 `test-results/public-deploy-06/` |
| R2 | 资源实测 | `docker stats --no-stream`、`scripts/cloud-monitor.sh run`；分别在 idle 和"导入 + 报告 + 面单 + 工资表"生成高峰时记录 | 记录 CPU、内存（总量和各容器），无 `CLOUD_MEMORY_*` |
| R3 | 完整冒烟 | 经演练 hostname：登录、导入、解析、报告、面单、扫码、库存、工时、拆柜工资；ADMIN / OFFICE / HR_MANAGER / WAREHOUSE_MANAGER 各角色 RBAC | 每项成功；越权操作被拒绝；无基础设施信息出现在界面 |
| R4 | 中英文切换 | 同一页面在 en 和 zh-CN 之间切换，含扫码页 | 同一时刻只显示一种语言，没有 raw code |
| R5 | 实际打印 | 办公室打印一份 VM 生成的拆柜报告和面单 | 面单 150 mm × 100 mm，二维码约 25 mm，可扫读；报告版式与 Windows 生成的一致 |
| R6 | 扫码设备经 Access | 每类扫码设备用浏览器打开演练 hostname 的 `/mobile`，完成 Access + MFA + Bestar 登录后扫码 | 扫码成功，库存只减一次 |
| R7 | 断网 | 扫码设备断网后扫码，再联网 | 记录进入离线队列，联网后同步，库存不重复扣减 |
| R8 | Access 过期 | 在 Access 控制台撤销该设备的会话（或临时把演练应用会话设为很短），然后扫码 | 显示"身份验证已过期"，扫码进入离线队列，库存不变；"重新登录"后同步成功 |
| R9 | 4G/5G 热点 | 办公室电脑和扫码设备改连热点，重复 R3 的登录、导入和一次扫码 | 可用；记录明显变慢的环节 |
| R10 | VM 重启 | `sudo reboot`，等待后 `scripts/cloud-production.sh status` | 无人工操作即恢复 `HEALTHY`；`journalctl -u bestar-cloud.service` 无错误 |
| R11 | 异地备份 | 第 10.1 节的拉取方式真实运行一次；`scripts/check-cloud-backups.sh --dir <办公室目录> --no-offsite` | 首次加密备份到达办公室并校验通过，VM 上出现 `OFFSITE_CONFIRMED` |
| R12 | 恢复演练 | 在办公室持有私钥的机器上 `scripts/cloud-restore-drill.sh --backup <集合> --identity <私钥>`；至少一次以 Windows 主机为目标 | `CLOUD_RESTORE_DRILL:PASS` |
| R13 | 告警送达 | 设置 `ALERT_WEBHOOK_URL` 后，观察到至少一次真实通知（例如短暂停止一个非数据服务再恢复） | 通知到达；内容只有 stable code |
| R14 | Windows dry-run | 真实 Windows 生产主机上：`scripts\cloud-migration.cmd source-preflight` 和 `scripts\cloud-migration.cmd source-freeze --role operator`（**都不加 `--apply`**，不会停任何服务） | dry-run 正常输出，没有 `CLOUD_OPS_FAILED` |
| R15 | 迁移耗时 | 在演练用 Windows 主机或隔离环境，用测试数据完整走一遍 08 runbook 第 4 节（目标是一块新初始化的盘或目录），记录每条命令的 `MIGRATION_ELAPSED_SECONDS` | 得到各步骤耗时，据此确定切换窗口（总耗时 × 2 以上的余量） |

## 7. 观察期

- 演练栈连续运行**至少 72 小时**：`bestar-cloud-monitor.timer` 每 15 分钟一次，没有未处理的告警；每日备份成功并被办公室拉取。
- 切换前要有**至少 7 天**的内存记录：`scripts/cloud-monitor.sh idle-report`。`idle_memory_p95` 接近或低于 20%
  （监控在 25% 时输出 `CLOUD_IDLE_RECLAIM_RISK`）时，先把 VM 内存规格调小（例如 8 GB → 6 GB，OCI 控制台 Edit shape，需要重启），
  调整前后各跑一次 `scripts/cloud-production.sh update --validate-only`，再重新观察。**不制造负载。**
- Oracle 的判定（2026-12-08 官方页面）：7 天内 CPU 95 分位低于 20%、网络低于 20%、A1 内存低于 20% 时视为闲置。

## 8. 正式切换

### 8.1 前置条件（全部满足才能定日期）

- 公司负责人的隐私书面批准（报告第 1 项）。
- 第 6 节 R1–R15 全部通过，第 7 节观察期完成。
- PUBLIC-DEPLOY-04：生产 Published Route 已指向 `http://nginx:8080`。
- 所有扫码人员已加入生产 Access 允许名单并各自登录验证过（第 5.1 节）。
- 切换日期安排在非营业时段，已提前通知仓库和办公室；切换窗口 ≥ R15 实测总耗时的 2 倍。

### 8.2 切换前一天：把 VM 从演练切到生产配置

此时 Windows 仍在服务，**VM 上绝对不能启动 `cloudflared`**。

```bash
cd /opt/bestar
sudo systemctl disable --now bestar-cloud.service bestar-cloud-backup.timer bestar-cloud-monitor.timer
scripts/cloud-production.sh stop                    # 停演练栈，演练盘数据保留到第 8.4 节
git pull --ff-only && git status --short            # 与 Windows 主机同一个 commit 或更新
```

编辑 `.env`：

- `BESTAR_DATA_ROOT=/srv/bestar-data`（生产数据盘）；
- `PUBLIC_BASE_URL`、`CORS_ORIGINS` 改为生产域名；
- `CLOUDFLARE_TUNNEL_TOKEN_FILE=/etc/bestar/tunnel-token`，生产 token 文件 `chmod 400`。token 从 Cloudflare 控制台复制，
  不经过聊天或邮件。放好 token 后到第 8.3 节第 8 项之前**不运行** `cloud-production.sh start`。

```bash
scripts/cloud-data-root-init.sh /srv/bestar-data    # 首次在生产盘上（幂等）
scripts/cloud-migration.sh target-build --apply
scripts/cloud-migration.sh target-preflight         # dry-run：确认目标为空、镜像 commit 正确、cloudflared 未运行
```

单元文件此时**不要**重新启用；第 8.3 节第 8 项之后再按第 3.6 节重新生成（`RequiresMountsFor=` 改为生产盘）并启用。

### 8.3 切换当天

严格按 [cloud-migration-cutover.md](cloud-migration-cutover.md) 第 4 节的 10 项双人核对清单执行。每一项 `operator` 和
`checker` 各记录一次（`cutover-checklist --record <N> --role <角色> --apply`），按顺序进行：

1. `OFFLINE_QUEUES_EMPTY`：业务暂停，所有扫码设备（含原生 App 和局域网地址下的网页）的离线队列清零；
2. `SOURCE_QUEUE_EMPTY`：`scripts\cloud-migration.cmd source-preflight --apply`；
3. `SOURCE_FROZEN`：`scripts\cloud-migration.cmd source-freeze --role operator --apply`；
4. `WINDOWS_CLOUDFLARED_STOPPED`：**两人都在 Cloudflare 控制台看到该 Tunnel 没有任何在线 connector**；
5. `EXPORT_TRANSFERRED`：VM `target-preflight --apply` → Windows `source-export --recipients <文件> --apply` → 复制到 VM → 两边 `SHA256SUMS` 摘要相同；
6. `TARGET_IMPORTED_VERIFIED`：VM `target-import --set <目录> --apply` → `target-verify --apply`（行数、migration、每个文件哈希一致）；
7. `PUBLISHED_ROUTE_NGINX_8080`：控制台核对；
8. `CLOUD_CONNECTOR_ONLY`：VM `scripts/cloud-production.sh start`；控制台**只**显示云端一个 connector。然后按第 3.6 节重新生成并启用
   `bestar-cloud.service` 和两个 timer；
9. `SMOKE_MATRIX_PASSED`：在生产域名上重复 R3、R4、R6（一次真实扫码设备）的冒烟，通过后才通知恢复业务；
10. `WINDOWS_KEPT_STOPPED`：Windows 栈保持停止，数据保留至少 30 天。

`scripts\cloud-migration.cmd cutover-checklist --require-complete` 返回 0 后，把各步骤开始和结束时间、清单完成状态
（不含姓名）记入报告第 7 项。任何一步出现 `CLOUD_OPS_FAILED:<CODE>`：停下，按 08 runbook 第 7 节处理；还没到第 8 项时，
可以直接按第 9.1 节路径 A 恢复 Windows。

### 8.4 切换后验收

- 真实用户在生产域名完成一轮完整业务（导入 → 报告 → 面单 → 扫码 → 库存 → 工时/工资中当天适用的部分）。
- 第一个夜间备份成功，并被办公室拉取（`OFFSITE_CONFIRMED`）。
- Windows 主机保持停止；控制台只有云端 connector。
- 通过后：删除演练 Tunnel、演练 hostname 和对应 Access 应用（第 5.3 节）；从 OCI 卸载并删除演练盘（只含测试数据）；
  演练账号随演练盘一起消失。

## 9. 回退

### 9.1 判断路径

在 VM 上运行 `scripts/cloud-migration.sh rollback-assess`（只读），按输出走：

- `ROLLBACK_PATH:A_RESTART_WINDOWS`（云端没有新写入）：VM `cloud-freeze --apply` → 控制台确认无 connector → Windows
  `source-start --confirm-cloud-connector-stopped --apply`。
- `ROLLBACK_PATH:B_EXPORT_CLOUD_RECOVERY_POINT`（云端已有写入）：**不得**回到切换前的旧快照。按 08 runbook 第 5 节，
  导出新的云端恢复点，在 Windows 上 `source-rollback-import` 核对后再启动。

### 9.2 30 天回退保留期

- 切换成功后 30 天内，Windows 主机上的 Docker 环境、仓库、数据卷 `docker_bestar_postgres_data`、`storage/` 和迁移工作目录
  （`%USERPROFILE%\bestar-migration`）全部保留，**任何人不得启动 Windows 栈**（包括 `scripts\update-production.cmd`）。
- 建议在 Windows 主机上关闭 Docker Desktop 的开机自启动，并在桌面放一张"切换回退期，禁止启动"的提示。
- 回退期内需要退回时，只能走第 9.1 节；Windows 旧数据只是切换时刻的快照，云端产生写入后它就过时了。
- 到期后 Windows 旧数据如何归档由产品决定，另行记录；在决定之前继续保留，不删除。
- 回退期结束后 Windows 主机仍保留 Docker 和仓库（第 11 节的退路需要它）。

## 10. 日常运维

### 10.1 异地备份

- VM 每天 08:15 UTC（Edmonton 02:15，全年 UTC-6）自动创建加密备份（`bestar-cloud-backup.timer`）。
- 办公室电脑或 Mac 每天拉取（macOS 用 `launchd`，Windows 用任务计划程序），命令见 07 runbook 第 4.2 节：
  `scripts/cloud-backup-pull.sh --source ssh:<ssh-别名>:/srv/bestar-data/backups --dest <办公室目录>`，然后
  `scripts/check-cloud-backups.sh --dir <办公室目录> --no-offsite`。`<ssh-别名>` 的连接方式按第 2.4 节的选择。
- 监控出现 `CLOUD_BACKUP_OFFSITE_STALE`（默认 49 小时没有新的异地副本）时当天处理。

### 10.2 每月恢复演练

- 每月一次 `scripts/cloud-restore-drill.sh`（07 第 6 节），在持有私钥的办公室机器上，不在 VM 上。
- **每季度至少一次以 Windows 主机为目标**：用 `scripts/cloud-backup-decrypt.sh` 解密最新集合，在 Windows 主机上
  用隔离方式验证可以恢复（不得覆盖回退期内保留的 Windows 数据卷）。结果写入运维日志：日期、集合 ID、`PASS`/失败 code。

### 10.3 Oracle 通知

| 收到的通知 | 处理 |
| --- | --- |
| Always Free 额度变更 | 当天核对 Limits 页面和官方 Free Tier 页面；新额度低于当前规格时，先按第 7 节调小规格；无法调小时按第 11 节退回 Windows |
| 闲置回收预警 / 实例已停止 | 看 `scripts/cloud-monitor.sh idle-report`；能启动就启动并确认 `status`；不制造负载；需要时调小内存规格。实例被删除时按第 11 节 |
| 容量或维护通知 | 记录时间；维护窗口内暂停业务写入 |
| 账号安全通知（陌生登录、MFA 变更） | 账号持有人立即核对；必要时轮换 SSH 公钥和 Tunnel token（Cloudflare runbook 第 14 节） |

### 10.4 其他

- 代码更新：第 4.1 节的更新流程（`update --business-paused` 会先做完整加密备份）。
- 监控、磁盘、备份大小：07 runbook 第 7 节。
- Access 允许名单：每月核对一次在职扫码人员名单。
- OCI `Billing & Cost Management`：每月确认没有任何计费项目。

## 11. 退回办公室 Windows 主机（provider exit）

适用于：额度被收回或下调、实例被回收且无法在 home region 重建、个人账号出问题、或长期容量不足。

1. **云端还能启动**：按第 9.1 节路径 B（`cloud-freeze` → `cloud-export` → Windows `source-rollback-import` → `source-start`）。
   这是首选，数据最新。
2. **云端无法启动或无法登录**：用办公室最新的异地备份集合：
   1. 确认最后一次成功备份的时间（`scripts/check-cloud-backups.sh --dir <办公室目录> --no-offsite`），通知业务从该时间点之后的
      操作需要补录（扫码设备上未同步的离线队列在 Windows 启动后可以同步；但离线队列按 origin 保存，Windows 使用局域网地址时，
      生产域名下的待同步记录需要在 Windows 的公网域名恢复后再同步）；
   2. `scripts/cloud-backup-decrypt.sh --backup <集合> --identity <私钥> --output <空目录>`；
   3. 在 Windows 主机上按 [backup-restore.md](backup-restore.md) 用 `restore-postgres.sh` 和 `restore-storage.sh` 恢复，
      用 `manifest.json` 核对行数和文件哈希（恢复前先导出 Windows 当前数据库并保留 `storage/`，不覆盖未备份的数据）；
   4. 用生产命令启动 Windows 栈（`production-startup-troubleshooting.md` 第 1 节），控制台确认只有 Windows connector；冒烟后恢复业务。
3. 在报告和 `HANDOFF.md` 记录：退回日期、使用的恢复点时间、数据缺口说明（不含业务明细）。
4. 之后是否重新上云，由产品决定。

## 12. 记录要求

- 外部门禁记录表：`docs/reports/public-deploy-10-cloud-cutover-verification.md`，每项写时间、执行人角色、结果、证据位置。
- 证据可以是：脚本输出的 stable code 和摘要值、打码后的截图存放位置、清单文件的完成状态。不得粘贴 `.env`、token、
  OCID、IP、真实域名、员工姓名、客户数据或业务明细。
- Agent 不得替运维宣布任何外部门禁通过；只有运维提供的脱敏结果才能写入。

## 13. 官方参考（每次开通或调整前重新核对）

- [OCI Always Free resources](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm)
  （2026-12-08 读取：A1 合计 2 OCPU / 12 GB；boot + block 合计 200 GB；5 个 volume backup；资源必须在 home region；
  闲置判定为 7 天内 CPU 95 分位、网络、A1 内存均低于 20%）
- [OCI Free Tier](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier.htm)（试用结束后的资源处理、`Out of host capacity`）
- [OCI home region](https://docs.oracle.com/en-us/iaas/Content/Identity/Tasks/managingregions.htm)
- [OCI Bastion](https://docs.oracle.com/en-us/iaas/Content/Bastion/home.htm)
- [Docker Engine on Ubuntu](https://docs.docker.com/engine/install/ubuntu/)
- [Cloudflare Access session management](https://developers.cloudflare.com/cloudflare-one/identity/users/session-management/)

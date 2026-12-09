# 云主机运维（Linux / OCI ARM VM）

> **OCI 线路已于 2026-12-09 挂起**（个人账号注册失败），生产继续使用办公室 Windows 主机。本文保留，恢复 OCI 线路时再使用。
>
> PUBLIC-DEPLOY-07 交付。适用于 `docs/product/07-free-cloud-deployment-plan.md` 中的云端单机部署
> （Ubuntu 24.04 arm64，Docker Compose，Cloudflare Named Tunnel）。办公室 Windows 主机继续使用
> `scripts\update-production.cmd`，见 `production-startup-troubleshooting.md`。
> 本文不含任何真实域名、IP、账号或密钥；真实值只存在于 VM 的 `.env`、secret 文件和运维的密码管理器中。
> OCI 开通、VM 初始化、演练、切换和回退的完整路线见 [cloud-oci-deployment.md](cloud-oci-deployment.md)（PUBLIC-DEPLOY-10）。

## 0. 铁律

1. 云端只用 `scripts/cloud-production.sh`，**不手敲 `docker compose -f ...`**。脚本固定使用根目录 `.env` 和
   `compose.local.yml` + `compose.cloudflare-tunnel.yml` + `compose.cloud.yml` + `--profile public-tunnel`。
   手敲命令漏掉 `--env-file` 就会用开发默认密码连接已有数据，API 报 `P1000` 并循环重启。
2. 永远不要运行 `down -v`，不要删除 `${BESTAR_DATA_ROOT}` 下的 `postgres/`、`storage/`、`backups/`。
   `cloud-production.sh stop` 只停止容器。
3. 备份私钥（age identity）**不得**放到 VM 上。VM 只有公钥（recipients 文件）。
4. 不制造假负载来规避 Oracle 的闲置回收（第 8 节）。
5. 同一个 Tunnel token 只能在一台主机上运行；切换和回退流程见 PUBLIC-DEPLOY-08/10。

## 1. 一次性准备

### 1.1 数据盘

挂载 block volume（例如 `/srv/bestar-data`），写入 `/etc/fstab`（建议 `nofail`，并按 UUID 挂载），然后：

```bash
scripts/cloud-data-root-init.sh /srv/bestar-data
```

脚本创建 `postgres/`、`storage/` 和卷标记文件 `.bestar-data-root`。标记写在数据盘上：数据盘没挂上时，
挂载点只是 boot 盘上的空目录，没有这个标记，`start` 会以 `CLOUD_DATA_ROOT_NOT_MOUNTED` 拒绝启动。
`CLOUD_DATA_ROOT_REQUIRE_MOUNTPOINT=true`（默认）时还会用 `mountpoint -q` 再核对一次。

### 1.2 `.env`

在仓库根目录从 `.env.example` 复制，权限 `0600`（`chmod 600 .env`）。云端必填：`POSTGRES_PASSWORD`、
`JWT_SECRET`（≥ 32 字符）、`PUBLIC_BASE_URL` 与 `CORS_ORIGINS`（相同的 `https://` 源）、
`TRUSTED_PROXY_MODE=cloudflare-tunnel`、`TRUSTED_PROXY_CIDRS=10.250.50.10/32`、`BESTAR_DATA_ROOT`、
`CLOUDFLARE_TUNNEL_TOKEN_FILE`（token 文件权限 `0400`/`0600`），以及 `CLOUD_BACKUP_AGE_RECIPIENTS_FILE`。
其余 `CLOUD_*` 可选，默认值见 `.env.example` 的 "Cloud host operations" 一节。

### 1.2.1 拆柜报告模板

全新 checkout 没有被 Git 忽略的 `samples/templates/`。`compose.cloud.yml` 让 API 使用 Git 跟踪的脱敏模板
`apps/worker-python/templates/report/unloading-report-en-v1.xlsx`（PUBLIC-DEPLOY-06 的产品决定：除作者元数据外
与业务模板相同），云主机不需要另外拷贝模板。`start` 和 `update` 都会确认 API 容器内模板可读，否则
`CLOUD_REPORT_TEMPLATE_MISSING`。

### 1.3 备份密钥对（在办公室电脑或开发 Mac 上生成）

```bash
# 在持有私钥的机器上（不是 VM）：用 tools 镜像生成，不在宿主机装 age
docker build -t bestar_cloud_ops_tools:manual - < infra/docker/cloud-ops-tools.Dockerfile
docker run --rm -v "$HOME/bestar-backup-keys:/k" bestar_cloud_ops_tools:manual \
  sh -c 'age-keygen -o /k/identity && age-keygen -y /k/identity > /k/recipient.txt'
chmod 600 "$HOME/bestar-backup-keys/identity"
```

- `identity`（私钥）保存在办公室电脑和密码管理器中，至少两处，不进 Git、不进 VM、不进 handoff。
- 只把 `recipient.txt` 的内容（`age1...` 公钥）复制到 VM，例如 `/etc/bestar/backup-recipients.txt`，
  并在 `.env` 设置 `CLOUD_BACKUP_AGE_RECIPIENTS_FILE`。可以写多行公钥（多个持有人）。
- 若 recipients 文件或 `.env` 里出现 `AGE-SECRET-KEY-`，备份以 `CLOUD_BACKUP_PRIVATE_KEY_ON_HOST` 拒绝运行。

### 1.4 systemd（重启自动恢复、每日备份、每 15 分钟监控）

运维用户需要在 `docker` 组中。

```bash
scripts/cloud-install-systemd.sh --output-dir /tmp/bestar-units --user "$USER"
sudo install -m 0644 /tmp/bestar-units/bestar-cloud* /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now bestar-cloud.service bestar-cloud-backup.timer bestar-cloud-monitor.timer
sudo systemctl enable docker.service
```

| Unit | 作用 |
| --- | --- |
| `bestar-cloud.service` | 开机后 `cloud-production.sh start`；关机时 `stop`。`RequiresMountsFor=` 数据盘，未挂载时不启动 |
| `bestar-cloud-backup.timer` | 每天 08:15 UTC（= Edmonton 02:15，Alberta 全年 UTC-6）运行 `cloud-backup.sh scheduled` |
| `bestar-cloud-monitor.timer` | 开机 5 分钟后及每 15 分钟运行 `cloud-monitor.sh run` |

关机时 `ExecStop` 让容器处于"已停止"状态，Docker 的 `unless-stopped` 不会在开机时抢先拉起它们；
开机由 `bestar-cloud.service` 在数据盘挂好之后启动。即使容器被 Docker 直接拉起，数据目录的 bind mount
使用 `create_host_path: false`，数据盘不在时 PostgreSQL 也无法在 boot 盘上新建空库。

## 2. 日常命令

```bash
scripts/cloud-production.sh status                      # CLOUD_STATUS:HEALTHY / DEGRADED
scripts/cloud-production.sh start                       # CLOUD_START:PASS
scripts/cloud-production.sh stop                        # CLOUD_STOP:PASS（不删除任何数据）
scripts/cloud-production.sh update --validate-only      # 随时可跑，不改动任何东西
scripts/cloud-production.sh update --business-paused    # 业务暂停后才运行
scripts/cloud-production.sh backup                      # 立即做一次 scheduled 备份
scripts/cloud-monitor.sh run                            # 手动跑一次监控
scripts/cloud-monitor.sh idle-report                    # 7 天 p95 内存/CPU
```

### 2.1 更新流程（与 Windows `update-production.ps1` 等价）

1. 通知暂停业务；`git pull --ff-only`（工作区必须干净、在 `main`、与 upstream 同步）。
2. `update --validate-only`：检查 `.env`、数据盘、`docker compose config`、无非 loopback 端口、token 文件、
   全部容器 healthy、BullMQ `active/wait/paused/delayed/prioritized/waiting-children` 全为 0、Docker 根目录剩余空间。
3. `update --business-paused`：再次校验 → **完整加密备份**（s3 模式还会上传并校验）→ 构建 `api web worker-python`
   → 停 `cloudflared nginx web api` → `up -d --no-build --wait` → 断言全部 healthy、API 重启次数 0、无启动错误
   （`P1000`/`P3009`/`P3018` 等）、`prisma migrate status`、Tunnel 网络探针、公网 HTTPS（`CLOUD_PUBLIC_PROBE`）。
4. 输出 `CLOUD_UPDATE:PASS`、commit、本次备份 id。任何一步失败都停止并打印 `CLOUD_OPS_FAILED:<CODE>`，
   保持业务暂停，先看 `status` 和第一个失败的服务。备份失败时不会构建或重启任何东西（`CLOUD_UPDATE_BACKUP_FAILED`）。

## 3. 失败 code 对照

| Code | 含义 / 处理 |
| --- | --- |
| `CLOUD_ENV_FILE_MISSING` / `CLOUD_ENV_FILE_PERMISSIONS` / `CLOUD_ENV_<KEY>_MISSING` | 根目录 `.env` 缺失、权限过宽或缺键 |
| `CLOUD_PUBLIC_ORIGIN_INVALID` / `CLOUD_TRUSTED_PROXY_*` / `CLOUD_JWT_SECRET_TOO_SHORT` | `.env` 值不符合云端合同 |
| `CLOUD_DATA_ROOT_MISSING` / `CLOUD_DATA_ROOT_NOT_MOUNTED` / `CLOUD_DATA_ROOT_NOT_INITIALIZED` | 数据盘不存在、未挂载（无标记或不是挂载点）、未初始化。先挂盘，**不要**在空目录上跑 init |
| `CLOUD_COMPOSE_CONFIG_INVALID` / `CLOUD_COMPOSE_*` / `CLOUD_<SERVICE>_HOST_PORT` / `CLOUD_PUBLISHED_PORT_NOT_LOOPBACK` | 渲染后的配置违反云端合同 |
| `CLOUD_TUNNEL_TOKEN_FILE_MISSING` / `_PERMISSIONS` / `_INVALID` | token 文件问题 |
| `CLOUD_REPORT_TEMPLATE_UNTRACKED` / `CLOUD_REPORT_TEMPLATE_MISSING` | API 没有使用 Git 跟踪的报告模板，或镜像里没有该文件（重新构建镜像） |
| `CLOUD_GIT_WORKTREE_DIRTY` / `CLOUD_GIT_BRANCH_NOT_MAIN` / `CLOUD_GIT_UPSTREAM_MISSING` / `CLOUD_GIT_NOT_SYNCHRONIZED` | 更新前 Git 状态不对 |
| `CLOUD_QUEUE_NOT_EMPTY`（附 `state=` `count=`） | 还有异步任务，等它们结束再更新 |
| `CLOUD_DISK_INSUFFICIENT` | 备份目录或 Docker 根目录空间不足 |
| `CLOUD_CONTAINER_<SERVICE>_UNHEALTHY` / `CLOUD_STACK_START_FAILED` / `CLOUD_API_STARTUP_ERROR_FOUND` | 用 `docker logs <容器名>` 找第一条真实错误；`P1000` 见 `production-startup-troubleshooting.md` 第 4 节（云端容器名为 `bestar_*_cloud`） |
| `CLOUD_UPDATE_BACKUP_FAILED` / `CLOUD_IMAGE_BUILD_FAILED` / `CLOUD_TUNNEL_ORIGIN_PROBE_FAILED` | 更新中止，栈保持原状或按日志处理 |
| `CLOUD_BACKUP_RECIPIENTS_MISSING` / `_INVALID` / `CLOUD_BACKUP_PRIVATE_KEY_ON_HOST` | 公钥文件缺失、格式错误或误放了私钥 |
| `CLOUD_BACKUP_POSTGRES_DUMP_FAILED` / `CLOUD_BACKUP_STORAGE_FAILED` / `CLOUD_BACKUP_ENCRYPT_FAILED` / `CLOUD_BACKUP_QUIESCE_FAILED` | 备份失败；不会留下半成品，写入方会自动恢复 |
| `CLOUD_OPS_LOCKED` | 另一个备份或更新正在运行 |
| `CLOUD_OFFSITE_*` | S3 上传/校验/清理失败 |
| `CLOUD_RESTORE_*` / `CLOUD_BACKUP_CHECKSUM_MISMATCH` | 恢复演练或解密失败，见第 6 节 |

## 4. 备份

### 4.1 一个恢复点包含什么

`cloud-backup.sh create` 先暂停写入方（`api`、`worker-python`，通常几秒），在同一时刻取得
PostgreSQL dump、`storage/` 归档、各表行数和已应用的 migration，然后恢复写入方，再生成 manifest：

```text
${CLOUD_BACKUP_DIR:-$BESTAR_DATA_ROOT/backups}/bestar-backup-<UTC 时间>/
  postgres.sql.age      pg_dump（--no-owner --no-privileges），age 加密
  storage.tar.gz.age    storage/ 归档（顶层目录 storage/），age 加密
  manifest.json.age     UTC 与 America/Edmonton 时间、Git commit、migration 列表、各表行数、
                        storage/ 每个文件的相对路径 + 大小 + SHA-256、dump 与归档的 SHA-256，age 加密
  index.json            明文索引：只有数量、大小和 commit，没有路径、文件名或密钥
  SHA256SUMS            上面 4 个文件的校验和
  COMPLETE              最后写入；没有它的目录不算备份
  OFFSITE_CONFIRMED     异地副本校验通过后写入（绑定该 SHA256SUMS）
```

明文从不落盘：dump 和归档以流的方式在 tools 容器里计算哈希并加密。Edmonton 时间按项目的永久 MDT 规则
（2026-11-01 起全年 UTC-6）显式计算，不依赖镜像的 tz 数据。

### 4.2 异地方式

**默认：办公室拉取（不付费）。** VM 只保留加密集合。办公室电脑或开发 Mac（装有 Docker 和本仓库）每天运行：

```bash
scripts/cloud-backup-pull.sh --source ssh:<ssh-别名>:/srv/bestar-data/backups --dest ~/bestar-offsite
scripts/check-cloud-backups.sh --dir ~/bestar-offsite --no-offsite
```

- VM 不开放入站端口；`<ssh-别名>` 在运维自己的 `~/.ssh/config` 中定义，例如经 `cloudflared access ssh`
  的 ProxyCommand 或 OCI Bastion 会话。仓库不保存任何主机名或密钥。
- 每个集合先校验 `COMPLETE` 和 `SHA256SUMS` 再放进目标目录，然后把 `OFFSITE_CONFIRMED` 写回 VM。
- Windows（Git Bash + Docker Desktop）同样可用；macOS 可用 `launchd`、Windows 用任务计划程序每天运行。

**可选：S3 兼容对象存储。** `.env` 设置 `CLOUD_BACKUP_OFFSITE_MODE=s3`、`CLOUD_BACKUP_S3_ENDPOINT`、
`CLOUD_BACKUP_S3_BUCKET`、`CLOUD_BACKUP_S3_PREFIX`、`CLOUD_BACKUP_S3_CREDENTIALS_FILE`（`0600`，内容为
`AWS_ACCESS_KEY_ID=` 与 `AWS_SECRET_ACCESS_KEY=` 两行）。每次备份后上传、逐字节下载比对，通过后写
`OFFSITE_CONFIRMED`。办公室用 `cloud-backup-pull.sh --source s3 --s3-env-file <file>` 下载（file 中写
`S3_ENDPOINT`、`S3_BUCKET`、`S3_PREFIX` 和上面两行凭据）。

### 4.3 保留策略

| 位置 | 规则 |
| --- | --- |
| VM | 最新 `CLOUD_BACKUP_LOCAL_KEEP`（默认 7）份永远保留；更早的只有在 `OFFSITE_CONFIRMED` 有效时才删除，否则输出 `CLOUD_BACKUP_PRUNE_SKIPPED_UNCONFIRMED` 并保留。可另设 `CLOUD_BACKUP_LOCAL_KEEP_DAYS` |
| S3 | 只有本次上传校验成功后才清理，保留最新 `CLOUD_BACKUP_OFFSITE_KEEP`（≥ 1）份；刚上传的那份不在保留集合中时拒绝清理（`CLOUD_OFFSITE_PRUNE_UNSAFE`） |
| 办公室 | `--keep N`（默认 30，≥ 1），最新一份永远保留 |

因此不会删除唯一的异地副本。删除只针对集合中已知的文件名，不使用递归删除。

### 4.4 检查

`scripts/check-cloud-backups.sh`（VM 上，monitor 也会调用）输出 JSON 行：最新集合的完整性
（`CLOUD_BACKUP_CHECKSUM_MISMATCH`）、最近一次成功备份的时间（`CLOUD_BACKUP_MISSING` / `CLOUD_BACKUP_STALE`，
默认 25 小时）、最近一次有效异地副本的时间（`CLOUD_BACKUP_OFFSITE_MISSING` / `CLOUD_BACKUP_OFFSITE_STALE`，
默认 49 小时）、大小异常下降（`CLOUD_BACKUP_SIZE_DROP`，默认低于上一份的 50%）和文件数下降
（`CLOUD_BACKUP_FILE_COUNT_DROP`）。

## 5. 退回办公室 Windows 主机时如何使用备份

在持有私钥的机器上解密并逐项核对（输出目录必须为空）：

```bash
scripts/cloud-backup-decrypt.sh --backup ~/bestar-offsite/bestar-backup-<UTC> \
  --identity ~/bestar-backup-keys/identity --output /path/to/empty-dir
```

得到 `postgres.sql`（`scripts/restore-postgres.sh` 使用的纯 SQL）、`storage.tar.gz`（顶层 `storage/`，
`scripts/restore-storage.sh` 使用）和 `manifest.json`（恢复后比对行数和文件哈希）。Windows 上的完整回迁流程
（写入冻结、恢复、核对、启用）由 PUBLIC-DEPLOY-08 的迁移工具负责。明文文件用完立即删除。

## 6. 恢复演练（每月一次，至少每季度一次以 Windows 为目标）

在持有私钥、装有 Docker 的机器上运行（不在 VM 上）：

```bash
scripts/cloud-restore-drill.sh --backup ~/bestar-offsite/bestar-backup-<UTC> \
  --identity ~/bestar-backup-keys/identity [--build]
```

演练在独立 project `bestar-cloud-restore-drill` 中进行（容器 `bestar_*_drill`、子网 `10.250.51.0/24`、
临时数据目录），依次：校验 `SHA256SUMS` → 解密 manifest → 解密归档并核对每个文件的 SHA-256 → 解密 dump
并核对哈希 → 恢复到空库 → 比对 migration 列表和各表行数 → 启动栈并做健康检查和只读冒烟
（`/api/health`、首页及静态资源、未登录 `/api/auth/me` = 401）→ 清理。成功输出
`CLOUD_RESTORE_DRILL:PASS backup=... tables=... rows=... migrations=... files=...`，记入运维日志。

- 目标目录不为空（`CLOUD_RESTORE_TARGET_NOT_EMPTY`），或位于生产数据目录/生产容器的挂载之内
  （`CLOUD_RESTORE_TARGET_IS_PRODUCTION`）时拒绝。
- 镜像不存在时加 `--build`（用与备份同一 commit 的仓库，manifest 中有 commit）。

## 7. 监控与告警

`cloud-monitor.sh run` 每 15 分钟执行，每项输出一行 JSON（`event=bestar_cloud_check`），非 ok 的行发送到
`.env` 的 `ALERT_WEBHOOK_URL`。内容只有 stable code、数值和服务名，没有密钥、域名、IP 或路径。

| 检查 | Code（非 ok） | 默认阈值 |
| --- | --- | --- |
| 容器健康 | `CLOUD_CONTAINER_UNHEALTHY`（`subject`=服务名） | 7 个服务均 running + healthy |
| 公网入口（从 Tunnel 网络访问 `nginx:8080`） | `CLOUD_PUBLIC_LISTENER_UNHEALTHY` | — |
| 公网域名（可选） | `CLOUD_PUBLIC_EDGE_UNREACHABLE` | 2xx/3xx/401/403 视为可达（Access 登录跳转） |
| 内存 | `CLOUD_MEMORY_HIGH` / `CLOUD_MEMORY_CRITICAL` | 85% / 95% |
| 数据盘 / boot 盘（分别检查） | `CLOUD_DISK_DATA_*` / `CLOUD_DISK_BOOT_*` / `CLOUD_DATA_ROOT_NOT_MOUNTED` | 80% / 90% |
| PostgreSQL / storage 增长 | `CLOUD_POSTGRES_GROWTH_HIGH` / `CLOUD_STORAGE_GROWTH_HIGH` | 500 / 2048 MiB 每天 |
| 队列积压 | `CLOUD_QUEUE_BACKLOG` | > 20 |
| 24 小时内失败的生成任务（解析/报告/面单/工资） | `CLOUD_GENERATION_FAILURES` | > 0 |
| 备份新鲜度、异地副本、大小下降 | 见 4.4 | 25 h / 49 h / 50% |
| 闲置回收风险 | `CLOUD_IDLE_RECLAIM_RISK` | 7 天内存 p95 < 25% |

每次运行把数值追加到 `${BESTAR_DATA_ROOT}/monitoring/metrics.jsonl`（约 5000 行滚动），作为证据。
`ALERT_WEBHOOK_URL` 是否真正送达，只有在观察到一次真实通知后才能记为已接通。

## 8. 闲置回收：如何判断、如何应对

Oracle 对 Always Free 实例的闲置判定：7 天内 CPU、网络和内存利用率的 95 分位都低于 20%。
本系统 CPU 和网络本来就低，**能否避开回收主要看内存占比**。

- 看 `scripts/cloud-monitor.sh idle-report`：`idle_memory_p95` 是近 7 天的内存 p95，`idle_cpu_p95` 是 CPU p95。
  记录不足 6 天时输出 `CLOUD_IDLE_EVIDENCE_INSUFFICIENT`。
- 内存 p95 低于 25% 时输出 `CLOUD_IDLE_RECLAIM_RISK`。应对顺序：
  1. 按实测把 VM 内存规格调小（例如 8 GB → 6 GB），让真实负载占比上升；调整前后各跑一次 `update --validate-only`；
  2. 关注 Oracle 的通知邮件；收到回收或额度变更通知时，按 PUBLIC-DEPLOY-08 回迁到办公室 Windows 主机。
- **不得**运行任何制造 CPU、内存或网络负载的程序或定时任务。

## 9. 重启与数据盘

- 正常重启：systemd 先挂载数据盘，再运行 `bestar-cloud.service`，日志用 `journalctl -u bestar-cloud.service`。
- 数据盘未挂载：服务以 `CLOUD_DATA_ROOT_NOT_MOUNTED` 失败，容器保持停止。挂好盘后
  `sudo systemctl start bestar-cloud.service`。**不要**在空的挂载点上运行 `cloud-data-root-init.sh`。
- 实例被回收或无法启动：在新 VM 上按第 1 节准备，从最新异地备份恢复（PUBLIC-DEPLOY-08/10 流程），
  或退回办公室 Windows 主机。

## 10. 验证

- 仓库合同：`scripts/test-cloud-compose-contract.sh`、`scripts/test-cloud-operations-contract.sh`
  （在开发机上用临时数据目录和临时 project 跑全部正向与负向用例）。
- 证据：`docs/reports/public-deploy-07-cloud-operations-verification.md`。
- VM 上的首次真实备份、真实异地目标和真实告警送达属于 PUBLIC-DEPLOY-10 的外部门禁。

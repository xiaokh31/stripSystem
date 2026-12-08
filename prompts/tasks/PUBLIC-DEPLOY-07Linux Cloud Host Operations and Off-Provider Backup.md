# 执行 PUBLIC-DEPLOY-07：Linux Cloud Host Operations and Off-Provider Backup

## 优先级与执行状态

- 优先级：P1。
- Task-Status: DONE（2026-12-08，Claude Code 交互执行）
- 完成记录：`scripts/cloud-production.sh`（start/stop/status/update --validate-only/--business-paused/backup）、
  `scripts/cloud-backup.sh`、`cloud-backup-pull.sh`、`cloud-restore-drill.sh`、`cloud-backup-decrypt.sh`、
  `check-cloud-backups.sh`、`cloud-monitor.sh`、`infra/systemd/` 模板与 `cloud-install-systemd.sh`、工具镜像
  `infra/docker/cloud-ops-tools.Dockerfile`。云端 API 改用 Git 跟踪的拆柜报告模板（解决 06 移交的问题）。
  `scripts/test-cloud-operations-contract.sh` 完整模式 PASS（pull 与本地 S3 模拟两条正向链路 + 全部负向用例），
  05 合同与 05 运行时复跑 PASS。证据：`docs/reports/public-deploy-07-cloud-operations-verification.md`。
  真实异地目标、首次真实备份、真实告警送达、VM 原生 systemd 与 Windows 目标演练属于 10。
- 前置任务：`PUBLIC-DEPLOY-05` 已 `DONE`（容器名、project name、数据目录以 05 的报告为准）；
  `PUBLIC-DEPLOY-06` 已 `DONE`。
- 只执行本 Task。达到终态后更新本文件、任务索引、完成度报告、专项验证报告和 `HANDOFF.md`。

## 背景与产品决定

- 云端 VM 是 Linux（Ubuntu 24.04 arm64）。Windows 主机现在用 `scripts\update-production.ps1`
  做"先校验、再备份、最后重建"，云端需要等价的 Linux 脚本，而不是让运维手敲 Compose 命令
  （手敲命令正是 `P1000` 事故的来源）。
- OCI 免费账号没有 SLA，实例可能因低负载被回收，额度也可能被单方面调整。因此**必须有 Oracle 之外的
  加密备份**；OCI 的 volume backup 只是额外一层，不能替代可迁出的 PostgreSQL + `storage/` 备份。
- 异地备份目标由运维在开通时选定，仓库提供两种接入方式：由办公室电脑或开发用的 Mac 定期拉取（**默认**，
  项目负责人决定不支付任何云费用），或上传到 S3 兼容对象存储（可选）。真实目标、密钥和凭据都不进入 Git、
  日志或 handoff。
- 不付费意味着没有付费退路，出问题时要退回办公室 Windows 主机，所以备份必须能在 Windows 主机上恢复。
- 项目规则禁止制造假负载来规避闲置回收；监控只用于发现问题和留证。

## 必须读取与使用

- `AGENTS.md`、`HANDOFF.md`、`CONTEXT.md`
- `prompts/agents/business-logic-agent.md`
- `.codex/skills/bestar-handoff/SKILL.md`
- `.codex/skills/docker-local-deploy/SKILL.md`
- `.codex/skills/qa-regression/SKILL.md`
- `prompts/tasks/PUBLIC-DEPLOY-03OCI Always Free ARM64 Cloud Canonical Profile.md`（"Backup, restore and provider exit"、"Capacity, cost and operations" 两节）
- PUBLIC-DEPLOY-05、06 的 Task 文件和专项报告
- `docs/product/07-free-cloud-deployment-plan.md`
- `docs/runbooks/backup-restore.md`、`deploy-linux.md`、`monitoring-alerting-siem.md`、`database-migrations.md`
- `docs/runbooks/production-startup-troubleshooting.md`
- `scripts/update-production.ps1`、`scripts/update-production.cmd`、`scripts/test-update-production-contract.ps1`
- `scripts/backup-postgres.sh`、`backup-storage.sh`、`restore-postgres.sh`、`restore-storage.sh`、
  `check-backups.sh`、`check-disk-usage.sh`、`healthcheck.sh`、`export-siem-audit.sh`

## 实现要求

### 1. 启动、停止与更新脚本

- 新增 Linux 运维入口（建议 `scripts/cloud-production.sh`），子命令至少包括 `start`、`stop`、`status`、
  `update --validate-only`、`update --business-paused`。行为对齐 `update-production.ps1`：
  - 固定使用根目录 `.env` 和 05 定义的云端 overlay 组合，运维不需要也不能手写 `-f` 列表；
  - 更新前检查 Git 工作区干净、`docker compose config` 有效、没有非 loopback 发布端口；
  - 检查 BullMQ 队列（active / wait / paused / delayed 等）全部为 0，不为 0 时拒绝更新；
  - 更新前先做一次完整备份（第 2 节），备份失败则停止；
  - 构建、按依赖顺序重建，最后断言全部服务 healthy；
  - 失败时输出稳定的失败 code，例如 `CLOUD_ENV_FILE_MISSING`、`CLOUD_QUEUE_NOT_EMPTY`。
- `stop` 只停止服务，绝不执行 `down -v` 或删除数据目录。
- VM 重启后自动恢复：提供 systemd unit（或等价方式）模板，在 Docker 就绪且数据盘已挂载后启动全栈；
  数据盘未挂载时拒绝启动，避免把数据写进 boot volume 上的空目录。

### 2. 一致恢复点与加密异地备份

- 一次备份产生同一恢复点的：PostgreSQL dump、`storage/` 归档、manifest。manifest 至少包含：
  时间戳（UTC 和 America/Edmonton）、Git commit、已应用的 migration 列表、各业务表行数、`storage/`
  每个文件的相对路径 + 大小 + SHA-256、dump 和归档自身的 SHA-256。
- 备份文件用公钥加密后再离开 VM（建议 `age`，也可以用 GPG；以容器方式运行，不在宿主安装工具链）。
  私钥只保存在 VM 之外，VM 上只放加密用的公钥。
- 异地目标通过配置选择：S3 兼容上传（endpoint、bucket、凭据文件路径都来自 `.env` 或 secret 文件），
  或"办公室拉取"模式（VM 只保留加密文件和 manifest，供外部按计划拉取）。
- 保留策略：本地和异地分别设置保留份数或天数；清理只删除超出保留期、且已确认异地存在的旧备份。
- 扩展 `check-backups.sh` 或新增检查，覆盖：最近一次成功备份的时间、异地副本是否存在、大小是否异常下降。

### 3. 恢复演练

- 提供恢复演练脚本：把指定的加密备份解密后恢复到**隔离的临时 project**（不同的 project name、容器名、
  数据目录），按 manifest 核对行数、migration 和文件哈希，再跑健康检查和只读冒烟，最后清理临时环境。
- 演练绝不触碰正在运行的生产 project 和数据目录；目标不为空时拒绝恢复。

### 4. 监控与告警

- 定时检查（cron 或 systemd timer 模板）：容器健康、公网健康（经 nginx public listener）、内存、磁盘
  （数据盘和 boot 盘分别检查）、PostgreSQL 和 `storage/` 增长、队列积压、生成任务失败数、备份新鲜度。
- 告警通过现有的 `ALERT_WEBHOOK_URL` 机制发送，内容只含 stable code 和数值，不含 secret、域名或 IP。
- 在 runbook 中说明如何根据这些记录判断"是否接近闲置回收阈值"，以及接近时的应对（按实测调小内存规格、必要时退回 Windows 主机），
  不提供任何制造负载的手段。

### 5. 合同与负向测试

- 新增 `scripts/test-cloud-operations-contract.sh`，在 Mac 上用 05 的云端 profile 和临时数据目录运行，
  覆盖：缺少 `.env`、工作区不干净、队列非空、备份失败、加密公钥缺失、数据盘未挂载（用不存在的目录模拟）、
  磁盘不足（用小容量临时文件系统或可控阈值模拟）、恢复目标不为空、manifest 哈希不匹配。每一项都必须
  失败并给出对应 code。
- 正向：完整走一遍 备份 → 加密 → 拉取（默认模式）→ 解密 → 隔离恢复 → 核对通过 → 清理；
  S3 兼容模式用本地模拟服务（例如临时 MinIO 容器）再走一遍上传和下载。

## Strict i18n 硬门禁

1. 本 Task 预计不新增用户可见文案。若新增任何 Web 可见的维护、只读或容量状态，必须同时写入
   `en.ts` 和 `zh.ts`，API 只返回 stable code，并补对应 UI 测试。
2. 运维脚本和告警属于 CLI，可以使用英文 stable code，不进入业务 UI。
3. 业务 UI 不得出现备份路径、密钥、容器名、mount path 等基础设施信息。

## Docker-only 验证

```bash
C="docker compose -f infra/docker/compose.local.yml"

scripts/test-cloud-compose-contract.sh
scripts/test-cloud-operations-contract.sh
scripts/check-backups.sh
scripts/healthcheck.sh
```

所有加密、上传和恢复工具都以容器方式运行。测试只使用临时数据目录和临时 project，
禁止 `down -v`，禁止删除开发栈的 `storage/` 或数据卷，禁止在测试中使用真实凭据。

## 验收标准

1. `cloud-production.sh` 的 start / stop / status / update 行为与 Windows `update-production.ps1` 等价，
   运维无需手写 Compose 文件列表；所有失败路径都有 stable code。
2. VM 重启后（用 systemd 模板或等价方式）全栈自动恢复；数据盘未挂载时拒绝启动。
3. 一次备份产生同一恢复点的 dump、归档和 manifest；加密后才离开主机；私钥不在 VM 上。
4. S3 兼容上传和办公室拉取两种模式都有实现和测试；保留策略不会删除唯一的异地副本。
5. 恢复演练在隔离环境中完成并核对通过，不影响运行中的 project。
6. 监控覆盖第 4 节全部项目，告警不泄露 secret、域名或 IP。
7. 合同测试的正向流程和全部负向用例按预期通过或失败。
8. 专项报告 `docs/reports/public-deploy-07-cloud-operations-verification.md`（加入 `.gitignore` 白名单）
   记录真实命令和结果，不含 secret。

## 非目标

- 不开通 OCI、R2 或任何真实云资源，不写入真实凭据。
- 不实现 Windows → 云端的迁移（08）。
- 不修改业务功能，不制造负载规避闲置回收。

## 终态规则

- 仓库实现和全部自动化通过后返回 `DONE`。真实异地目标的配置和首次真实备份属于 10 的外部门禁。
- 下一个 Task：`PUBLIC-DEPLOY-08Single-Writer Migration and Cutover Tooling.md`（不在本 Session 启动）。

# 执行 PUBLIC-DEPLOY-08：Single-Writer Migration and Cutover Tooling

## 优先级与执行状态

- 优先级：P1。
- Task-Status: DONE
- 前置任务：`PUBLIC-DEPLOY-07` 已 `DONE`（备份格式、manifest 和恢复演练以 07 为准）。
- 只执行本 Task。达到终态后更新本文件、任务索引、完成度报告、专项验证报告和 `HANDOFF.md`。

## 背景与产品决定

- 切换是一次**迁移**，不是增加副本。任何时刻只有一个可写系统（ADR 0005）。
- 源：办公室 Windows 主机。容器名为 `bestar_*_local`，Compose project 默认是 `docker`，数据卷是
  `docker_bestar_postgres_data`，`storage/` 在仓库目录下。运维在 Windows 上通过 PowerShell 调用
  Git Bash 运行仓库的 bash 脚本（见 `docs/runbooks/production-startup-troubleshooting.md`）。
- 目标：05 定义的云端 profile，数据在 `${BESTAR_DATA_ROOT}`。
- 最危险的错误是**新旧主机同时运行同一个 Tunnel token**：Cloudflare 会把流量分到两台机器，
  两边各自写入，数据分裂。切换清单必须强制"先停 Windows 上的 `cloudflared` 和整套服务，再启动云端"。
- 扫码设备可能有尚未同步的离线队列：网页 `/mobile` 的队列存在浏览器本地，原生 App 的队列存在设备上。
  冻结写入前必须把它们全部同步到 Windows 主机。切换后原生 App 只能连局域网，无法再同步到云端。
- 切换时间窗口在非营业时段，具体时间由演练实测耗时决定（07 方案第 5 节）。
- 隐私书面批准取得之前，真实业务数据不得进入云端；本 Task 的测试只能使用测试或脱敏数据。

## 必须读取与使用

- `AGENTS.md`、`HANDOFF.md`、`CONTEXT.md`
- `prompts/agents/business-logic-agent.md`
- `.codex/skills/bestar-handoff/SKILL.md`
- `.codex/skills/docker-local-deploy/SKILL.md`
- `.codex/skills/warehouse-scan-flow/SKILL.md`
- `.codex/skills/qa-regression/SKILL.md`
- `prompts/tasks/PUBLIC-DEPLOY-03OCI Always Free ARM64 Cloud Canonical Profile.md`（"Single-writer migration and rollback tooling" 一节）
- PUBLIC-DEPLOY-05、06、07 的 Task 文件和专项报告
- `docs/product/07-free-cloud-deployment-plan.md`（第 6 节阶段 4、第 7 节回退）
- `docs/adr/0005-single-writer-public-access-and-cloud-hosting.md`
- `docs/runbooks/public-access-and-free-cloud-deployment.md`（Route B Required Order 和 Rollback）
- `docs/runbooks/backup-restore.md`、`database-migrations.md`、`production-startup-troubleshooting.md`
- `apps/web/src/components/mobile/offline-scan-queue.ts`
- `apps/mobile-scan-app/src/offline-queue/`

## 实现要求

### 1. 迁移工具

- 新增迁移入口（建议 `scripts/cloud-migration.sh`），**默认 dry-run**，只有显式 `--apply` 才执行有副作用的步骤。
  子命令至少包括：
  - `source-preflight`（在 Windows 主机经 Git Bash 运行）：确认 project、容器和数据卷是预期的生产实例；
    BullMQ 队列为 0；记录已应用的 migration、各表行数、`storage/` 文件清单和最近的业务写入时间。
  - `source-freeze`：记录冻结时间和执行人角色（不记录个人敏感信息），停止 `cloudflared`、nginx、web、api、
    worker，只保留 postgres 运行用于导出。冻结后再次检查行数和最近写入时间没有变化。
  - `source-export`：用 07 的格式产生同一恢复点的 dump、`storage/` 归档、manifest 和加密文件。
  - `target-preflight`（在 VM 上运行）：确认数据目录为空或处于预期的初始状态；磁盘空间足够；
    云端 `cloudflared` **没有**运行；镜像来自预期的 Git commit。
  - `target-import`：解密、恢复数据库和 `storage/`，再由 API 启动应用迁移（与源相同或更新的 migration）。
  - `target-verify`：按 manifest 核对行数、migration 列表和每个文件的 SHA-256；跑健康检查和只读冒烟。
  - `cutover-checklist`：生成并记录双人核对清单（见第 2 节），本身不修改 DNS、Cloudflare 或任何外部系统。
  - `rollback-assess`：判断云端在恢复点之后是否接受过写入（比较最近的业务写入、扫码事件、审计记录时间），
    输出应走哪条回退路径。
- Windows 侧的子命令必须能在 Git Bash 下运行（路径、`docker` 调用、换行符都要验证），并提供与
  `update-production.cmd` 风格一致的 `.cmd` 或 PowerShell 包装，避免运维手敲命令。

### 2. 切换清单（双人核对）

清单至少包含以下检查项，每项记录时间和核对人角色：

1. 已通知暂停业务；所有网页 `/mobile` 和原生 App 的离线队列显示为 0，确认已全部同步到 Windows 主机。
2. Windows 主机 BullMQ 队列为 0。
3. `source-freeze` 完成，冻结后行数和最近写入时间不变。
4. **Windows 主机上的 `cloudflared` 已停止**，并在 Cloudflare 控制台确认该 Tunnel 没有在线 connector。
5. `source-export` 完成，加密文件和 manifest 已传到 VM，校验和一致。
6. `target-import` 和 `target-verify` 通过。
7. Cloudflare Published Route 指向 `http://nginx:8080`（云端没有 port 80 listener，指向旧 LAN 端口会直接失败）。
8. 启动云端 `cloudflared`，控制台显示只有云端一个 connector。
9. 按 10 的验收矩阵冒烟通过后才通知恢复业务。
10. Windows 主机保持停止，旧数据保留至少 30 天；期间任何人不得启动 Windows 栈。

### 3. 回退

- 云端尚无新写入：停止云端 `cloudflared`，在 Windows 主机用原生产命令重新启动，确认控制台只有 Windows 一个 connector。
- 云端已有新写入：先在云端冻结并导出新的一致恢复点，恢复到 Windows 主机并按 manifest 核对，
  再开放写入。**不得直接回到切换前的旧快照。**
- 两条路径都要有脚本支持或明确的分步命令，并在 `rollback-assess` 的输出中给出。

### 4. 失败即停止（fail closed）

以下任何一种情况都必须停止并输出 stable code，不得继续：源未冻结或冻结后有新写入；队列非空；
dump 与归档不属于同一恢复点；manifest 或文件哈希不匹配；归档损坏；目标非空或含未知业务数据；
磁盘不足；目标 migration 失败；云端 `cloudflared` 在导入完成前已在运行。

## Strict i18n 硬门禁

1. 本 Task 预计不新增用户可见文案。若新增维护或只读状态的 Web 提示，必须同时写入 `en.ts` 和 `zh.ts`，
   API 只返回 stable code，并补对应 UI 测试。
2. 迁移脚本和清单属于运维 CLI，可以使用英文 stable code；清单的中文说明写在 runbook 中。
3. 清单和报告不得记录员工姓名、客户数据、token、域名或 IP。

## 必须新增/更新的测试

- 新增 `scripts/test-cloud-migration-contract.sh`：在 Mac 上用两个隔离的 project 模拟源（public profile）和目标
  （云端 profile），使用测试数据或脱敏 fixture，完整走一遍 preflight → freeze → export → import → verify。
- 负向用例至少覆盖第 4 节列出的每一种情况。
- 回退演练：分别模拟"云端无写入"和"云端有写入"，证明后者会导出并恢复新恢复点，且不会回到旧快照。
- Windows 兼容性：在 Docker 中无法运行 Git Bash 时，至少用静态检查（路径、换行符、命令可用性）覆盖，
  并把"在真实 Windows 主机上 dry-run 一次"列为 10 的外部门禁。

## Docker-only 验证

```bash
C="docker compose -f infra/docker/compose.local.yml"

scripts/test-cloud-compose-contract.sh
scripts/test-cloud-operations-contract.sh
scripts/test-cloud-migration-contract.sh
scripts/healthcheck.sh
```

只使用临时 project 和临时数据目录；禁止 `down -v`，禁止触碰开发栈的数据卷和 `storage/`，
禁止使用真实员工或客户数据。

## 验收标准

1. 迁移工具默认 dry-run，全部子命令可用；Windows 侧有包装脚本，运维无需手写命令。
2. 正向迁移后，目标的行数、migration 和文件哈希与源 manifest 完全一致，冒烟通过。
3. 第 4 节每一种异常都会停止并给出对应 stable code。
4. 切换清单包含第 2 节全部项目，尤其是"先停 Windows `cloudflared`、控制台只剩一个 connector"和离线队列清零。
5. 两条回退路径都经过演练；"云端已有写入"时不会回到旧快照。
6. 工具不修改 DNS、Cloudflare 或任何外部系统。
7. 专项报告 `docs/reports/public-deploy-08-migration-verification.md`（加入 `.gitignore` 白名单）
   记录真实命令、正负向结果和演练耗时，不含 secret 或真实业务数据。

## 非目标

- 不执行真实切换，不连接真实 Windows 生产主机或 OCI（10 负责）。
- 不建立双写、复制或 active-active；不自动修改 Cloudflare 配置。
- 不修改原生扫码 App；原生 App 的公网接入（方案 B）以后另立 Task。

## 终态规则

- 仓库实现和全部自动化通过后返回 `DONE`。真实 Windows 主机上的 dry-run 和正式切换属于 10 的外部门禁。
- 下一个 Task：`PUBLIC-DEPLOY-09Web Mobile Scan Through Cloudflare Access.md`（不在本 Session 启动）。

## 执行结果（2026-12-08）

- 终态：`DONE`。真实 Windows 主机上的 dry-run 与正式切换是 `PUBLIC-DEPLOY-10` 的外部门禁。
- 实现：`scripts/cloud-migration.sh`（14 个子命令，默认 dry-run）、`scripts/cloud-migration.cmd`（Windows 包装）、
  容器脚本 `migration-state.sh` / `migration-data.sh`、测试 overlay `compose.migration-source-test.yml`、
  合同 `scripts/test-cloud-migration-contract.sh`、runbook `docs/runbooks/cloud-migration-cutover.md`。
  另：云端镜像带 commit 标签、`*.sh` 强制 LF、Windows 导出不 chown、新数据目录 PostgreSQL 初始化重启竞态修复（07 恢复演练同步修复）。
- 验证：`CLOUD_MIGRATION_CONTRACT:PASS`（108 项，正向迁移、第 4 节全部负向、回退 A/B、Windows 静态与模拟 Git Bash）；
  05/07 合同与 healthcheck 复跑结果见专项报告。
- 证据：`docs/reports/public-deploy-08-migration-verification.md`。

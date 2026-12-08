# PUBLIC-DEPLOY-08 Single-Writer Migration and Cutover Tooling — 验证报告

- 日期：2026-12-08（America/Edmonton，UTC-6）
- Task：`prompts/tasks/PUBLIC-DEPLOY-08Single-Writer Migration and Cutover Tooling.md`
- 终态：`DONE`（仓库实现与全部自动化通过）。在真实 Windows 主机上 dry-run 一次和正式切换属于
  `PUBLIC-DEPLOY-10` 的外部门禁。
- 本报告不含密钥、真实业务数据、员工或客户信息、域名或 IP。测试只用种子数据（角色/权限）、Git 跟踪的
  `samples/contracts/pallet-calculation-v2.json`、本机存在时的一份真实拆柜计划工作簿（仅作为 `storage/` 文件），
  以及带 `contract-` 前缀的构造边界行。

## 1. 交付内容

| 文件 | 作用 |
| --- | --- |
| `scripts/cloud-migration.sh` | 迁移入口，14 个子命令，默认 dry-run，`--apply` 才有副作用；失败输出 `CLOUD_OPS_FAILED:<CODE>` |
| `scripts/cloud-migration.cmd` | Windows 包装（CRLF、ASCII）：查找 Git for Windows bash，只放行 Windows 侧子命令 |
| `scripts/cloud-ops/container/migration-state.sh` | 恢复点状态指纹（每表行数、migration、tuple 写入计数、各表最近 `created_at/updated_at/occurred_at`、`storage/` 清单哈希）的生成、比较、汇总、manifest 核对和回退判断 |
| `scripts/cloud-ops/container/migration-data.sh` | 目标数据盘初始状态检查、`storage/` 安装、按 manifest 核对文件、一次性 age 密钥 |
| `infra/docker/compose.migration-source-test.yml` | 仅测试用：把一份干净 git 副本变成可与开发栈并存的"模拟 Windows 主机" |
| `scripts/test-cloud-migration-contract.sh` | 本 Task 的合同测试 |
| `docs/runbooks/cloud-migration-cutover.md` | 中文 runbook：双人清单、离线队列清零、回退 A/B、失败代码 |
| `scripts/cloud-ops/lib.sh` | `ops_compose` 传入 `BESTAR_BUILD_REVISION`（commit，工作区有改动时加 `-dirty`）；新增 `ops_wait_postgres_tcp` |
| `infra/docker/compose.cloud.yml` | api/web/worker-python 构建时打 `org.opencontainers.image.revision` 标签，`target-preflight` 据此确认镜像来自预期 commit |
| `scripts/cloud-ops/container/backup-finalize.sh` | `HOST_UID` 为空（Windows Git Bash）时不对 Docker Desktop 的 Windows 目录 chown/chmod |
| `scripts/cloud-restore-drill.sh` | 同一个竞态的修复（见第 5 节）：恢复前等待 PostgreSQL 的 TCP 就绪 |
| `.gitattributes` | 新增 `*.sh text eol=lf`（Windows 检出时 bash 脚本不得变成 CRLF） |
| `.env.example`、`.gitignore` | `CLOUD_MIGRATION_*` 设置说明；runbook 与本报告加入白名单 |

设计要点：

- 迁移集合沿用 07 的 `bestar-cloud-backup/v1` 格式和容器脚本（`backup-stream.sh`、`backup-storage.sh`、
  `backup-finalize.sh`、`verify-set.sh`、`restore-verify.sh`），没有第二套格式。
- 07 规定 VM 上永远没有备份私钥。迁移时由 `target-preflight --apply` 在数据盘生成**一次性**接收密钥，源导出同时
  加密给办公室备份公钥和这把一次性公钥；`target-verify --apply` 成功后删除它。回退路径 B 在 Windows 上用
  `source-rollback-prepare --apply` 同样生成一次性密钥。
- 同一恢复点：冻结后隔几秒两次采集状态必须相同；导出前再采集一次（`MIGRATION_*_WRITTEN_AFTER_FREEZE`），
  dump 与归档之后再采集一次并比对归档清单（`MIGRATION_RECOVERY_POINT_MISMATCH`）。
- 目标导入先在 `migration/staging` 解压并逐文件核对，再单事务恢复数据库，核对行数与 migration，安装
  `storage/`，用 `prisma migrate deploy` 应用 migration，最后启动除 `cloudflared` 外的服务。任何失败都不清空数据盘，
  之后的导入因 `MIGRATION_TARGET_NOT_EMPTY` 被拒绝。
- 工具不调用 DNS、Cloudflare API 或任何外部系统（合同测试静态检查）。

## 2. 命令与结果

| 命令 | 结果 |
| --- | --- |
| `scripts/test-cloud-migration-contract.sh` | `CLOUD_MIGRATION_CONTRACT:PASS`，108 个 PASS 项，总耗时 686 s（含镜像构建 130 s） |
| `scripts/test-cloud-compose-contract.sh` | PASS（正向 + 全部负向变异） |
| `scripts/test-cloud-operations-contract.sh`（完整模式） | `CLOUD_OPERATIONS_CONTRACT:PASS`（98 个 PASS 项，含使用新等待逻辑的恢复演练与 update --business-paused） |
| `scripts/healthcheck.sh` | passed（开发栈） |
| shellcheck（`koalaman/shellcheck:stable`，`-S warning -x`） | 只剩已接受的 SC2010（固定格式目录的 `ls \| grep`，与 07 相同） |

证据（不入库）：`test-results/public-deploy-08/{results.txt,contract.log,timings.txt}`。

## 3. 正向迁移

模拟源：干净 git 副本，以 Windows 生产文件列表（`compose.local.yml` + `compose.public.yml` +
`compose.cloudflare-tunnel.yml`，`--profile public-tunnel`）加测试 overlay 启动，种子数据 + 1 条构造扫码事件，
`storage/` 含真实 fixture 与中文/空格文件名。模拟 VM：另一份 clone，云端 profile，临时数据盘。

- `source-preflight` → `source-freeze --apply`（停止 cloudflared、nginx、web、api、worker-python、redis，只留 postgres）
  → `target-preflight --apply` → `source-export --apply` → 复制并核对 `sha256sums_sha256` →
  `target-import --apply` → `target-verify --apply`。
- 导入结果：42 张表、192 行、39 个 migration、12 个文件。合同另行直接比对两边：每表行数、migration 列表、
  每个 `storage/` 文件的 SHA-256 完全一致；导入过程中云端 `cloudflared` 始终未运行；一次性密钥在 verify 后删除。
- dry-run 默认：`source-start`、`source-freeze`、`source-export`、`target-build`、`target-preflight`、`target-import`、
  `target-verify`、`source-rollback-import`、`cutover-checklist` 不加 `--apply` 时不停服务、不写记录、不生成集合。

## 4. 失败即停止（Task 第 4 节）

| 情形 | Stable code |
| --- | --- |
| 源未冻结（冻结前导出；冻结后入口又被启动） | `MIGRATION_SOURCE_NOT_FROZEN` |
| 冻结后有新写入 | `MIGRATION_SOURCE_WRITTEN_AFTER_FREEZE` |
| BullMQ 队列非空（preflight；freeze 不停任何服务） | `MIGRATION_SOURCE_QUEUE_NOT_EMPTY` |
| dump 与归档不属于同一恢复点（dump 后写入文件） | `MIGRATION_RECOVERY_POINT_MISMATCH`，不留部分集合 |
| 集合在传输中被改 | `CLOUD_BACKUP_CHECKSUM_MISMATCH` |
| manifest 文件哈希 / dump 哈希不匹配 | `CLOUD_RESTORE_STORAGE_HASH_MISMATCH` / `CLOUD_RESTORE_DUMP_HASH_MISMATCH` |
| 归档损坏（校验和有效、内容损坏） | `CLOUD_RESTORE_ARCHIVE_HASH_MISMATCH` |
| 目标非空（`storage/` 有文件；导入成功或失败后再导入） | `MIGRATION_TARGET_NOT_EMPTY` |
| 目标含未知数据 | `MIGRATION_TARGET_UNKNOWN_DATA` |
| 磁盘不足（源 / 目标） | `MIGRATION_SOURCE_DISK_INSUFFICIENT` / `MIGRATION_TARGET_DISK_INSUFFICIENT` |
| 目标 migration 失败（源库带失败的 migration 记录，Prisma `P3009`） | `MIGRATION_TARGET_MIGRATE_FAILED`，应用不启动 |
| 云端 `cloudflared` 在导入完成前已运行（preflight 与 import） | `MIGRATION_TARGET_CLOUDFLARED_RUNNING` |
| 其他：错误的检出（storage 不是运行实例挂载的那份）、镜像来自其他 commit、期望 commit 不符、私钥被当作接收公钥、角色填了姓名、清单顺序/重复/未完成、未确认 connector 就启动 Windows | `MIGRATION_SOURCE_STORAGE_MISMATCH`、`MIGRATION_TARGET_IMAGE_COMMIT_MISMATCH`、`MIGRATION_TARGET_CHECKOUT_MISMATCH`、`CLOUD_BACKUP_PRIVATE_KEY_ON_HOST`、`MIGRATION_ROLE_INVALID`、`MIGRATION_CHECKLIST_ORDER` / `_DUPLICATE` / `_INCOMPLETE`、`MIGRATION_CONFIRMATION_REQUIRED` |

## 5. 回退演练与耗时

- **路径 B（云端已有写入）**：切换后在云端写入 1 条扫码事件和 1 个文件。`rollback-assess` 输出
  `ROLLBACK_ASSESS:CLOUD_WRITES_DETECTED`（行数、写入计数、最近扫码时间、`storage/` 均变化）和
  `ROLLBACK_PATH:B_EXPORT_CLOUD_RECOVERY_POINT`。`cloud-freeze` → `source-rollback-prepare` →
  用旧的切换快照回退被 `MIGRATION_ROLLBACK_SET_NOT_NEWER` 拒绝 → `cloud-export` → `source-rollback-import` →
  `source-start`。Windows 上每表行数与云端恢复点一致，云端那条扫码事件和文件都在；原 Windows 数据库 dump 和原
  `storage/` 保留在工作目录 `pre-rollback-<UTC>/`。
- **路径 A（云端无写入）**：第二次完整切换后 `rollback-assess` 输出 `CLOUD_WRITES_NONE` 和
  `ROLLBACK_PATH:A_RESTART_WINDOWS`；`cloud-freeze`（先停云端 cloudflared）→ `source-start`，Windows 数据不变。
- 切换刚完成、没有写入时（包括启动 `cloudflared` 之后）`rollback-assess` 也正确输出 `CLOUD_WRITES_NONE`，说明 API
  空闲时不会产生误判写入。

开发机上的耗时（数据量很小，只用于确认流程；正式窗口以 10 的真实数据量演练为准）：

| 阶段 | 秒 |
| --- | --- |
| source-freeze（含两次状态采集） | 22 |
| source-export | 10 |
| 传输与摘要核对（本机复制） | 1 |
| target-import（含 migrate deploy 与应用启动） | 52 |
| target-verify | 11 |
| 回退路径 B（判断 + 冻结 + 导出 + 恢复 + 启动 Windows） | 79 |
| 第二次切换 + 回退路径 A | 165 |

发现并修复的问题：全新数据目录上，postgres 镜像先用一个只监听 socket 的临时服务器执行初始化并报告 healthy，
随后关闭再启动正式服务器；恢复正好撞上关闭（`the database system is shutting down`）。07 的恢复演练有同样的潜在竞态。
`ops_wait_postgres_tcp` 等到正式服务器在 TCP 上就绪，迁移导入、Windows 回退导入和 07 恢复演练都已使用。

## 6. 回归

| 命令 | 结果 |
| --- | --- |
| `scripts/test-cloud-compose-contract.sh` | PASS（镜像 revision 标签不影响 05 合同） |
| `scripts/test-cloud-operations-contract.sh`（完整模式） | `CLOUD_OPERATIONS_CONTRACT:PASS`，98 个 PASS 项（lib.sh、backup-finalize.sh、恢复演练改动后的 07 回归） |
| `scripts/healthcheck.sh` | passed |

API/Web/worker 单元与 E2E 未运行：没有修改应用代码，也没有新增用户可见文案（i18n 无变化）。

## 7. Windows 兼容性

- 静态（合同第 2 阶段）：`.cmd` 为 CRLF + ASCII，按 `run-business-agent.cmd` 的顺序查找 Git Bash，原样转发参数，
  拒绝 target/cloud 子命令；所有迁移脚本 LF、可解析；`.gitattributes` 对 `*.sh` 强制 LF、对 `*.cmd` 强制 CRLF；
  主机侧不使用 Git for Windows 没有的工具（`jq`、`mountpoint`、`flock`、`realpath` 等），所有 bind mount 和
  compose 文件路径都经 `ops_host_path`（`cygpath -m`），`MSYS_NO_PATHCONV=1`。
- 动态：用伪 `uname`（MINGW64）和伪 `cygpath` 在 Docker 上真实执行 `source-preflight` 与 `source-freeze` dry-run。
- 未覆盖、列为 10 的外部门禁：在真实 Windows 生产主机上经 `scripts\cloud-migration.cmd` dry-run 一次
  （`source-preflight`、`source-freeze --role operator`），以及在 Docker Desktop for Windows 上确认 Windows 目录
  bind mount 的导出与恢复。

## 8. 外部门禁（PUBLIC-DEPLOY-10）

1. 真实 Windows 主机上的 dry-run（见第 7 节）和一次隔离的演练，记录真实数据量下各步骤耗时，确定切换窗口。
2. 隐私书面批准后的正式切换：按 runbook 双人记录 10 项清单，控制台确认 connector，Published Route 指向
   `http://nginx:8080`，冒烟矩阵通过后恢复业务；Windows 保持停止并保留数据至少 30 天。
3. 切换后若需回退，按 `rollback-assess` 的输出执行。

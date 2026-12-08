# 单一写入方迁移与切换（Single-Writer Migration and Cutover）

> 对应 Task：`PUBLIC-DEPLOY-08Single-Writer Migration and Cutover Tooling.md`。真实切换和在真实 Windows 主机上的
> dry-run 属于 `PUBLIC-DEPLOY-10` 的外部门禁。产品决定见 `docs/product/07-free-cloud-deployment-plan.md`
> 第 6 节阶段 4 和第 7 节，架构约束见 `docs/adr/0005-single-writer-public-access-and-cloud-hosting.md`。

## 1. 原则

- 切换是一次**迁移**，不是增加副本：任何时刻只有一个系统接受写入。
- 最危险的错误是**新旧主机同时运行同一个 Tunnel token**：Cloudflare 会把流量分到两台机器，两边各自写入，
  数据分裂。顺序永远是：先停 Windows 上的 `cloudflared` 和整套服务，在 Cloudflare 控制台确认没有在线
  connector，最后才启动云端 `cloudflared`。
- 隐私书面批准取得之前，真实业务数据不得进入云端；演练只用测试或脱敏数据。
- 工具 `scripts/cloud-migration.sh` 的每个子命令**默认 dry-run**，只读状态并说明 `--apply` 会做什么。
  加 `--apply` 才执行有副作用的步骤。工具**不会**修改 DNS、Cloudflare 或任何外部系统，不会运行
  `down -v`，也不会删除业务数据。
- 失败时输出一行 `CLOUD_OPS_FAILED:<CODE>` 并以 1 退出（fail closed），任何一步失败都不要跳过，先按第 7 节处理。
- 记录（`*.rec`、清单）只写角色（`operator` / `checker`）、时间、ID 和摘要值，不写姓名、域名、IP 或密钥。

## 2. 在哪里运行

| 主机 | 入口 | 子命令 |
| --- | --- | --- |
| 办公室 Windows 主机 | PowerShell 或 cmd，在仓库根目录运行 `scripts\cloud-migration.cmd …`（自动找到 Git Bash，运维不需要手写 bash 命令） | `source-preflight`、`source-freeze`、`source-export`、`source-rollback-prepare`、`source-rollback-import`、`source-start`、`cutover-checklist` |
| 云端 VM | `scripts/cloud-migration.sh …` | `target-build`、`target-preflight`、`target-import`、`target-verify`、`rollback-assess`、`cloud-freeze`、`cloud-export`、`cutover-checklist` |

Windows 侧的说明：

- `.gitattributes` 规定 `*.sh` 一律 LF、`*.cmd` 一律 CRLF。如果 Windows 工作区里的 `.sh` 仍是 CRLF
  （Git Bash 报错 `$'\r': command not found`），停止操作并联系维护人员；不要在生产主机上自行重置或清理工作区。
- 工作目录默认 `%USERPROFILE%\bestar-migration`（Git Bash 中为 `$HOME/bestar-migration`），可在根目录 `.env`
  中设 `CLOUD_MIGRATION_WORK_DIR`。它必须在仓库之外，里面保存冻结记录、导出的加密集合和回退前的旧数据。
- 所有加密、哈希和 JSON 处理都在 tools 镜像（`infra/docker/cloud-ops-tools.Dockerfile`）里完成，
  Windows 主机只需要 Docker Desktop 和 Git for Windows。

## 3. 演练（切换日之前，测试或脱敏数据）

1. 在 VM 上：`scripts/cloud-migration.sh target-build --apply`（镜像带当前 commit 标签），
   再 `scripts/cloud-migration.sh target-preflight`。
2. 在一台演练用 Windows 主机或与生产隔离的环境上，按第 4 节完整走一遍，并记录每条命令输出的
   `MIGRATION_ELAPSED_SECONDS`，用来确定切换窗口（07 方案第 5 节）。
3. 在真实 Windows 生产主机上，只运行 dry-run：`scripts\cloud-migration.cmd source-preflight`
   和 `scripts\cloud-migration.cmd source-freeze --role operator`（不加 `--apply`，不会停任何服务）。
   这是 `PUBLIC-DEPLOY-10` 的外部门禁之一。

## 4. 切换当天（双人核对清单）

清单共 10 项，每项必须由 `operator` 和 `checker` 两个角色各记录一次，并且按顺序进行
（前一项两人都记录后，才能记录下一项）。记录命令：

```text
scripts\cloud-migration.cmd cutover-checklist --record <N> --role operator --apply
scripts\cloud-migration.cmd cutover-checklist --record <N> --role checker --apply
scripts\cloud-migration.cmd cutover-checklist                      # 查看进度
scripts\cloud-migration.cmd cutover-checklist --require-complete   # 10/10 才返回 0
```

清单文件默认是工作目录下的 `cutover-checklist.jsonl`，也可以用 `--file` 指定（例如放在 VM 上由同一组人记录）。

| # | 清单项（stable code） | 做法 |
| --- | --- | --- |
| 1 | `OFFLINE_QUEUES_EMPTY` 业务已暂停，所有离线队列为 0 | 通知仓库和办公室暂停业务。每台扫码设备打开网页 `/mobile` 或原生 App，确认"离线扫码队列"里没有"待同步"记录；有就先联网同步到 Windows 主机。**注意**：网页队列存在浏览器本地，并按网址（origin）分开保存——用局域网地址扫的队列只能在同一个局域网地址下同步，切换后换到公网域名就看不到了，所以必须在切换前清零。切换后原生 App 只能连局域网，无法再同步到云端。 |
| 2 | `SOURCE_QUEUE_EMPTY` Windows BullMQ 队列为 0 | `scripts\cloud-migration.cmd source-preflight --apply`，看到 `MIGRATION_SOURCE_PREFLIGHT:PASS`。它同时确认运行中的是生产实例（project `docker`、容器 `bestar_*_local`、数据卷 `docker_bestar_postgres_data`、本仓库的 `storage/`），并记录 migration、行数、文件数和最近写入时间。 |
| 3 | `SOURCE_FROZEN` 冻结完成且冻结后没有新写入 | `scripts\cloud-migration.cmd source-freeze --role operator --apply`。它先停 `cloudflared`，再停 nginx、web、api、worker-python、redis，只保留 postgres；隔几秒两次采集状态，必须完全相同。 |
| 4 | `WINDOWS_CLOUDFLARED_STOPPED` Windows `cloudflared` 已停 | 第 3 步已停止容器。**在 Cloudflare 控制台确认该 Tunnel 没有任何在线 connector**，两人都看到后再记录。 |
| 5 | `EXPORT_TRANSFERRED` 导出并传到 VM，摘要一致 | VM 上先 `scripts/cloud-migration.sh target-preflight --apply`，得到一行 `MIGRATION_TARGET_RECIPIENT age1…`。在 Windows 上建一个 recipients 文件，写两行：办公室备份公钥（07 的 recipient）和这把 VM 一次性公钥。然后 `scripts\cloud-migration.cmd source-export --recipients <文件> --apply`，记下输出的 `sha256sums_sha256=`。把整个 `bestar-backup-<UTC>` 目录复制到 VM，在 VM 上 `sha256sum <目录>/SHA256SUMS`，两边数值必须相同。 |
| 6 | `TARGET_IMPORTED_VERIFIED` 导入并核对通过 | VM：`scripts/cloud-migration.sh target-import --set <目录> --apply`，再 `scripts/cloud-migration.sh target-verify --apply`。导入会核对每个文件的 SHA-256、每张表的行数和 migration 列表，先用 `prisma migrate deploy` 应用（相同或更新的）migration，再启动 postgres、redis、api、web、worker-python、nginx——**不会启动 `cloudflared`**。`target-verify --apply` 记录回退基线，并删除 VM 上的一次性私钥。 |
| 7 | `PUBLISHED_ROUTE_NGINX_8080` Published Route 指向 `http://nginx:8080` | 在 Cloudflare 控制台检查。云端没有 port 80 listener，指向旧的局域网端口会直接失败。工具不会修改这项配置。 |
| 8 | `CLOUD_CONNECTOR_ONLY` 只剩云端一个 connector | VM：`scripts/cloud-production.sh start`（启动包括 `cloudflared` 的整套服务）。控制台必须只显示云端一个 connector。 |
| 9 | `SMOKE_MATRIX_PASSED` 冒烟通过后才恢复业务 | 按 `PUBLIC-DEPLOY-10` 的验收矩阵冒烟（登录、导入、报告、面单、扫码、工资、中英文切换）。通过后才通知恢复业务。 |
| 10 | `WINDOWS_KEPT_STOPPED` Windows 保持停止，旧数据保留至少 30 天 | 期间任何人不得启动 Windows 栈（包括 `scripts\update-production.cmd`）。数据卷、`storage/` 和工作目录里的导出集合都保留。 |

切换窗口内的典型耗时见 `docs/reports/public-deploy-08-migration-verification.md`（开发机上的演练数据量很小，
正式窗口以真实数据量的演练为准）。

## 5. 回退

先在 VM 上判断走哪条路径（只读）：

```bash
scripts/cloud-migration.sh rollback-assess
```

它把当前云端状态与 `target-verify --apply` 记录的基线比较：每张表行数、PostgreSQL 写入计数、
最近业务写入、最近扫码事件（`pallet_events`）、最近审计记录（`*_audit_events`）的时间和 `storage/` 清单。
任何一项变化（或统计被重置、无法证明没有写入）都按"有写入"处理，并直接打印对应路径的分步命令。

### 路径 A：`ROLLBACK_PATH:A_RESTART_WINDOWS`（云端没有新写入）

1. VM：`scripts/cloud-migration.sh cloud-freeze --role operator --apply`（先停云端 `cloudflared`，再停应用）。
2. 控制台：该 Tunnel 没有在线 connector。
3. Windows：`scripts\cloud-migration.cmd source-start --confirm-cloud-connector-stopped --apply`
   （与生产启动相同的三个 compose 文件加 `--profile public-tunnel`，使用现有镜像，数据不变）。
4. 控制台只显示 Windows 一个 connector；冒烟后恢复业务。

### 路径 B：`ROLLBACK_PATH:B_EXPORT_CLOUD_RECOVERY_POINT`（云端已有新写入）

**不得直接回到切换前的旧快照**，否则切换后的库存、扫码、工资和审计记录会丢失。

1. VM：`scripts/cloud-migration.sh cloud-freeze --role operator --apply`。
2. 控制台：没有在线 connector。
3. Windows：`scripts\cloud-migration.cmd source-rollback-prepare --apply`，得到一次性公钥
   `MIGRATION_SOURCE_RECIPIENT age1…`。
4. VM：recipients 文件写入办公室备份公钥和这把 Windows 公钥，
   `scripts/cloud-migration.sh cloud-export --recipients <文件> --apply`。
5. 把集合复制到 Windows，核对 `sha256sums_sha256`。
6. Windows：`scripts\cloud-migration.cmd source-rollback-import --set <目录> --apply`。
   它只接受**比切换导出更新**、并且来自云端 project 的集合（旧快照会被
   `MIGRATION_ROLLBACK_SET_NOT_NEWER` 拒绝）；先把当前 Windows 数据库导出为 `postgres.sql`、把当前
   `storage/` 移到工作目录的 `pre-rollback-<UTC>/` 保留，再在一个事务里恢复云端恢复点，按 manifest 核对行数、
   migration 和每个文件的哈希。Windows 镜像缺少云端已应用的 migration 时会以
   `MIGRATION_SOURCE_MIGRATIONS_BEHIND_CLOUD` 停止：先更新 Windows 仓库并重建镜像。
7. Windows：`scripts\cloud-migration.cmd source-start --confirm-cloud-connector-stopped --apply`。
8. 控制台只显示 Windows 一个 connector；冒烟后恢复业务。

同一套 `cloud-freeze` / `cloud-export` / `source-rollback-import` 也是 07 方案第 8 节"退回 Windows"的工具。

## 6. 文件与记录

| 位置 | 内容 |
| --- | --- |
| Windows 工作目录 `source-preflight.rec`、`source-freeze.rec`、`source-export.rec` | 时间（UTC 与 Edmonton，UTC-6）、角色、project、集合 ID、`SHA256SUMS` 摘要 |
| Windows 工作目录 `source-freeze-state.json` | 冻结时的状态指纹：表名与行数、migration、写入计数、最近写入时间、`storage/` 清单哈希（不含业务数据） |
| Windows 工作目录 `export/bestar-backup-<UTC>/` | 07 格式的加密集合（`postgres.sql.age`、`storage.tar.gz.age`、`manifest.json.age`、`index.json`、`SHA256SUMS`、`COMPLETE`） |
| Windows 工作目录 `pre-rollback-<UTC>/` | 路径 B 恢复前的 Windows 数据库 dump 和原 `storage/`（明文，按敏感数据保管） |
| VM `${BESTAR_DATA_ROOT}/migration/` | `import.rec`、`import-manifest.json`、`baseline-state.json`、`cloud-freeze*`、`cloud-export.rec`、回退导出的集合 |

## 7. 失败代码（fail closed）

| Code | 含义与处理 |
| --- | --- |
| `MIGRATION_SOURCE_NOT_PRODUCTION` / `MIGRATION_SOURCE_VOLUME_MISMATCH` / `MIGRATION_SOURCE_STORAGE_MISMATCH` | 运行中的不是预期的生产实例，或不是从本仓库启动的。停下来核对仓库路径和启动方式。 |
| `MIGRATION_SOURCE_QUEUE_NOT_EMPTY` | BullMQ 还有任务。等待处理完；冻结不会停任何服务。 |
| `MIGRATION_SOURCE_NOT_FROZEN` | 没有冻结记录，或冻结后入口/应用又被启动。重新 `source-freeze --apply`。 |
| `MIGRATION_SOURCE_WRITTEN_AFTER_FREEZE` | 冻结后有写入。查清来源，再重新冻结。 |
| `MIGRATION_RECOVERY_POINT_MISMATCH` | dump 与 `storage/` 归档不属于同一个恢复点（导出过程中有变化）。集合不会生成，重新冻结后再导出。 |
| `MIGRATION_SOURCE_DISK_INSUFFICIENT` / `MIGRATION_TARGET_DISK_INSUFFICIENT` | 磁盘不足（导出至少需 2 倍数据量，导入至少需 6 倍集合大小）。 |
| `CLOUD_BACKUP_CHECKSUM_MISMATCH` | 集合在传输中被改动或不完整。重新复制。 |
| `CLOUD_RESTORE_STORAGE_HASH_MISMATCH` / `CLOUD_RESTORE_STORAGE_FILESET_MISMATCH` / `CLOUD_RESTORE_DUMP_HASH_MISMATCH` / `CLOUD_RESTORE_ROW_COUNT_MISMATCH` / `CLOUD_RESTORE_MIGRATIONS_MISMATCH` | manifest 与内容不符。不得继续，重新导出。 |
| `CLOUD_RESTORE_ARCHIVE_HASH_MISMATCH` / `CLOUD_RESTORE_ARCHIVE_UNSAFE` | 归档损坏或含不安全路径。 |
| `CLOUD_RESTORE_DECRYPT_FAILED` | recipients 文件里没有接收方的一次性公钥。 |
| `MIGRATION_TARGET_NOT_EMPTY` / `MIGRATION_TARGET_UNKNOWN_DATA` | 目标数据盘不是空的初始状态。工具不会清空它；需要换一块新初始化的数据盘（`scripts/cloud-data-root-init.sh`）。导入失败后同样适用。 |
| `MIGRATION_TARGET_CLOUDFLARED_RUNNING` | 导入和核对完成前云端 `cloudflared` 已在运行。立即停止它并检查控制台。 |
| `MIGRATION_TARGET_IMAGES_MISSING` / `MIGRATION_TARGET_IMAGE_COMMIT_MISMATCH` / `MIGRATION_TARGET_CHECKOUT_MISMATCH` | 镜像不是从当前 commit 构建的。运行 `target-build --apply`。 |
| `MIGRATION_TARGET_MIGRATIONS_BEHIND_SOURCE` | 云端代码比源旧。更新 VM 仓库并 `target-build --apply`。 |
| `MIGRATION_TARGET_MIGRATE_FAILED` | `prisma migrate deploy` 失败（括号内为 Prisma 代码，例如 `P3009`）。应用不会启动；按 `docs/runbooks/database-migrations.md` 排查源库，换新数据盘重来。 |
| `MIGRATION_ROLLBACK_SET_NOT_NEWER` / `MIGRATION_ROLLBACK_SET_NOT_FROM_CLOUD` | 回退时拿到的是旧快照或非云端集合。 |
| `MIGRATION_CONFIRMATION_REQUIRED` | `source-start` 需要先在控制台确认云端 connector 已离线。 |
| `MIGRATION_CHECKLIST_ORDER` / `MIGRATION_CHECKLIST_DUPLICATE` / `MIGRATION_CHECKLIST_INCOMPLETE` | 清单顺序错误、重复记录或未完成。 |
| `MIGRATION_ROLE_INVALID` | 只接受 `operator` 或 `checker`，不要填姓名。 |

## 8. 自动化验证

`scripts/test-cloud-migration-contract.sh` 在开发机上用两个隔离的 project 模拟 Windows 源和云端目标，
完整执行正向迁移、第 7 节的失败情形和两条回退路径。证据在 `test-results/public-deploy-08/`
（不入库），结论见 `docs/reports/public-deploy-08-migration-verification.md`。

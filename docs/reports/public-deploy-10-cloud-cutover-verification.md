# PUBLIC-DEPLOY-10 OCI Provisioning, Rehearsal and Cutover — 验证记录

- Task：`prompts/tasks/PUBLIC-DEPLOY-10OCI Provisioning Rehearsal and Cutover Exit Gate.md`
- 运维 runbook：`docs/runbooks/cloud-oci-deployment.md`
- 当前状态：`CODE_COMPLETE_EXTERNAL_VERIFICATION_PENDING`（第一部分仓库工作完成；第二部分外部门禁全部未执行）
- 当前唯一 writer：**办公室 Windows 主机**。云端尚未接受任何业务写入。
- 本记录只写脱敏结果：时间（America/Edmonton，UTC-6）、执行人**角色**、结果（`PASS` / `FAIL` / `N/A` + stable code 或摘要值）、
  证据位置（例如"运维日志 2026-xx-xx 第 n 条"、"打码截图存于公司共享盘 <目录名>"）。
  不得写入 secret、token、OCID、真实域名、IP、员工姓名、客户数据或业务明细。
- Agent 不得替运维填写或宣布任何外部门禁通过。空白表示尚未执行。

## 第一部分：仓库工作（2026-12-08，Agent 完成）

| 项 | 结果 | 证据 |
| --- | --- | --- |
| 运维 runbook `docs/runbooks/cloud-oci-deployment.md` | 完成 | 开通清单、账号交接、VM 初始化、启动失败排查、Access、演练矩阵 R1–R15、观察期、切换、回退、30 天保留期、日常运维、退回 Windows |
| 指向更新 | 完成 | `public-access-and-free-cloud-deployment.md` Route B、`deploy-linux.md`、`production-startup-troubleshooting.md`、`cloud-host-operations.md` |
| 05–09 合同脚本与回归 | 见第 3 节 | 本机（Intel Mac，Docker Desktop）实际运行结果 |

## 第二部分：外部门禁记录表

### 1. 隐私审批

| 检查 | 时间 | 执行人角色 | 结果 | 证据位置 |
| --- | --- | --- | --- | --- |
| 公司负责人书面批准数据存放在个人名义的 OCI 加拿大区域账号（只记"已批准"和日期，不保存文件内容） | | | | |

### 2. 开通（runbook 第 2 节）

> 2026-12-08：项目负责人以个人名义注册 OCI 三次均失败（信用卡三次出现扣款或预授权），账号未开通，本节全部未执行。

| 检查 | 时间 | 执行人角色 | 结果 | 证据位置 |
| --- | --- | --- | --- | --- |
| 个人账号已开启 MFA；恢复方式已登记（runbook 第 1 节） | | | | |
| home region 为加拿大区域 | | | | |
| 开通当日官方额度核对（A1 OCPU/内存、block 合计、volume backup 数，记录实际值） | | | | |
| A1 VM（2 OCPU / 8 GB 或调整后的规格）、boot 50 GB、数据盘约 100 GB、演练盘均带 Always Free 标签 | | | | |
| `Billing & Cost Management` 无任何计费项目 | | | | |
| Security List / NSG 入站规则全部关闭 | | | | |
| OCI Bastion 可登录 | | | | |
| 异地拉取的 SSH 方式选择及理由（Access SSH 或 S3 兼容） | | | | |
| A1 容量不足时的重试记录或"继续使用 Windows"的决定 | | | | |

### 3. VM 原生验证

| 检查 | 时间 | 执行人角色 | 结果 | 证据位置 |
| --- | --- | --- | --- | --- |
| `uname -m` = `aarch64`；Docker / Compose / buildx 版本 | | | | |
| `scripts/verify-arm64-artifact-parity.sh` 在 VM 上 `ARM64_PARITY_GATE=PASS` | | | | |
| idle 时 CPU / 内存（总量与各容器） | | | | |
| 生成高峰（导入 + 报告 + 面单 + 工资表）时 CPU / 内存 | | | | |

### 4. 异地备份

| 检查 | 时间 | 执行人角色 | 结果 | 证据位置 |
| --- | --- | --- | --- | --- |
| 备份公钥已放到 VM，私钥至少两人持有且不在 VM 上 | | | | |
| 首次加密备份成功（集合 ID） | | | | |
| 办公室拉取成功，`check-cloud-backups.sh --no-offsite` 通过，VM 出现 `OFFSITE_CONFIRMED` | | | | |
| 隔离环境恢复演练 `CLOUD_RESTORE_DRILL:PASS`（tables / rows / files 摘要） | | | | |
| 以 Windows 主机为目标的恢复验证 | | | | |
| 告警 webhook 至少一次真实送达 | | | | |

### 5. 演练（测试或脱敏数据，runbook 第 6 节）

| # | 演练项 | 时间 | 执行人角色 | 结果 | 证据位置 |
| --- | --- | --- | --- | --- | --- |
| R1 | VM 原生工件一致性（同第 3 项） | | | | |
| R2 | 资源实测（同第 3 项） | | | | |
| R3 | 完整冒烟：登录、导入、解析、报告、面单、扫码、库存、工时、拆柜工资；ADMIN / OFFICE / HR_MANAGER / WAREHOUSE_MANAGER RBAC | | | | |
| R4 | en / zh-CN 切换，同一时刻只显示一种语言，无基础设施信息 | | | | |
| R5 | 办公室实际打印：面单 150 mm × 100 mm、二维码约 25 mm 可扫读；报告版式 | | | | |
| R6 | 扫码设备浏览器经 Access + MFA 打开 `/mobile` 并完成扫码 | | | | |
| R7 | 断网：扫码进入离线队列，联网后同步，库存不重复扣减 | | | | |
| R8 | Access 过期：提示重新登录，扫码进入离线队列，库存不变；重新登录后同步 | | | | |
| R9 | 4G/5G 热点下办公室和扫码设备可用 | | | | |
| R10 | VM 重启后无人工操作自动恢复 `CLOUD_STATUS:HEALTHY` | | | | |
| R11 | 异地备份真实运行（同第 4 项） | | | | |
| R12 | 恢复演练（同第 4 项） | | | | |
| R13 | 告警送达（同第 4 项） | | | | |
| R14 | 真实 Windows 主机 dry-run：`source-preflight`、`source-freeze --role operator`（均不加 `--apply`） | | | | |
| R15 | 切换各步骤实测耗时（`MIGRATION_ELAPSED_SECONDS`）及据此确定的切换日期和窗口 | | | | |

### 6. 观察期

| 检查 | 时间 | 执行人角色 | 结果 | 证据位置 |
| --- | --- | --- | --- | --- |
| 演练环境连续运行 ≥ 72 小时，监控和告警正常 | | | | |
| 每日备份和办公室拉取连续成功 | | | | |
| ≥ 7 天内存记录：`cloud-monitor.sh idle-report` 的 `idle_memory_p95` / `idle_cpu_p95` | | | | |
| 内存规格调整决定（保持 / 调小到多少），调整前后 `update --validate-only` | | | | |

### 7. 正式切换（08 双人核对清单）

| # | 清单项 | 开始 / 结束时间 | operator | checker | 结果 | 证据位置 |
| --- | --- | --- | --- | --- | --- | --- |
| 前置 | VM 切到生产配置（runbook 第 8.2 节），`target-preflight` dry-run 通过，`cloudflared` 未运行 | | | | | |
| 1 | `OFFLINE_QUEUES_EMPTY` | | | | | |
| 2 | `SOURCE_QUEUE_EMPTY` | | | | | |
| 3 | `SOURCE_FROZEN` | | | | | |
| 4 | `WINDOWS_CLOUDFLARED_STOPPED`（控制台无 Windows connector） | | | | | |
| 5 | `EXPORT_TRANSFERRED`（两边 `SHA256SUMS` 摘要一致） | | | | | |
| 6 | `TARGET_IMPORTED_VERIFIED`（行数、migration、文件哈希一致） | | | | | |
| 7 | `PUBLISHED_ROUTE_NGINX_8080` | | | | | |
| 8 | `CLOUD_CONNECTOR_ONLY`（控制台只有云端 connector） | | | | | |
| 9 | `SMOKE_MATRIX_PASSED` | | | | | |
| 10 | `WINDOWS_KEPT_STOPPED` | | | | | |
| 完成 | `cutover-checklist --require-complete` 返回 0 | | | | | |

### 8. 切换后验收

| 检查 | 时间 | 执行人角色 | 结果 | 证据位置 |
| --- | --- | --- | --- | --- |
| 真实用户在公网完成一轮完整业务 | | | | |
| 切换后行数与文件哈希与 Windows 最终 manifest 一致（`target-verify` 输出摘要） | | | | |
| 首日备份成功并被办公室拉取 | | | | |
| Windows 主机保持停止；控制台只有云端 connector | | | | |
| 演练 Tunnel、演练 hostname、演练 Access 应用和演练盘已删除 | | | | |

### 9. 30 天回退期

| 检查 | 时间 | 执行人角色 | 结果 | 证据位置 |
| --- | --- | --- | --- | --- |
| 回退期开始日期 / 到期日期 | | | | |
| 回退期内 Windows 栈未启动 | | | | |
| 到期后 Windows 旧数据归档方式（产品决定，另行记录；不阻止 `DONE`） | | | | |

## 3. 仓库合同与回归（第一部分第 4 项）

2026-12-08 在开发机（Intel Mac，Docker Desktop）上依次单独运行，工作区包含 PUBLIC-DEPLOY-09 尚未提交的改动。
不使用真实 token、域名、IP 或业务数据；开发栈的数据卷和 `storage/` 未被改动。

| 脚本 | 所属 Task | 结果 | 耗时 |
| --- | --- | --- | --- |
| `scripts/test-cloud-compose-contract.sh` | 05 | PASS | 11 s |
| `scripts/test-cloudflare-tunnel-contract.sh` | 02/05 | PASS | 2 s |
| `scripts/test-cloud-operations-contract.sh`（完整模式） | 07 | PASS（98 项 PASS：pull 与本地 S3 模拟两条正向链路 + 负向用例） | 512 s |
| `scripts/test-cloud-migration-contract.sh` | 08 | PASS（108 项 PASS：正向、fail-closed、回退 A/B、Windows 兼容） | 692 s |
| `scripts/run-public-deploy-05-cloud-profile.sh` | 05 | `PUBLIC-DEPLOY-05 cloud profile runtime verification: PASS` | 228 s |
| `scripts/run-public-deploy-09-access-emulator.sh` | 09 | PASS（Chromium prepare 1 + scan 6 + camera 1；`LOADED events: 18; pallets with more than one: 0`） | 228 s |
| `scripts/verify-arm64-artifact-parity.sh`（QEMU arm64） | 06 | `ARM64_PARITY_GATE=PASS`（含负向自检） | 2378 s |
| `scripts/healthcheck.sh` | — | `Healthcheck passed.` | 1 s |

本 Task 没有修改任何代码，所以没有重跑 API、Web、Worker 的单元测试。VM 上原生 ARM64 的复跑属于第二部分第 3 项。

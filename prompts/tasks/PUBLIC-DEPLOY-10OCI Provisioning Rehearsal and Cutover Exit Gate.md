# 执行 PUBLIC-DEPLOY-10：OCI Provisioning, Rehearsal and Cutover Exit Gate

## 优先级与执行状态

- 优先级：P1。OCI 云端 canonical 线路的最后一个 Task。
- Task-Status: ON_HOLD
- 2026-12-09 挂起：项目负责人的个人 OCI 账号注册三次失败（2026-12-08），产品决定挂起 OCI 线路，生产回到
  办公室 Windows 主机 + Cloudflare Named Tunnel（`PUBLIC-DEPLOY-02`、`04`）。挂起前的状态是
  `CODE_COMPLETE_EXTERNAL_VERIFICATION_PENDING`（第一部分仓库工作已完成）。挂起期间不得执行本 Task，也不得开通、
  演练或切换；恢复需要项目负责人重新决定并取得可用的 OCI 账号，同时同步任务索引、完成度报告、ADR 0005 和 `HANDOFF.md`。
- 2026-12-08（Claude Code `/bestar-task`）：第一部分 1–4 项完成。runbook `docs/runbooks/cloud-oci-deployment.md`，
  外部门禁记录表 `docs/reports/public-deploy-10-cloud-cutover-verification.md`（含 05–09 合同脚本复跑结果）。
  第二部分 1–9 项全部未执行，由授权运维按 runbook 执行后把脱敏结果写入记录表；"状态同步要求"中 02/04/P5-PILOT-01 的
  改动在切换完成并经产品确认后再写。演练必须使用单独的演练 Tunnel 和演练盘（runbook 第 5.3、6.1 节）。
- 前置任务：`PUBLIC-DEPLOY-05`、`06`、`07`、`08`、`09` 全部 `DONE`。
- 外部前置：`PUBLIC-DEPLOY-04` 要求的 Cloudflare Published Route 改为 `http://nginx:8080` 必须已完成。
  云端没有 port 80 listener，路由仍指向旧 LAN 端口时，云端公网访问会直接失败。
- 只执行本 Task。达到终态后更新本文件、PUBLIC-DEPLOY-03 说明、任务索引、完成度报告、ADR 0005、
  相关 runbook、专项验证报告和 `HANDOFF.md`。

## 背景与产品决定

`docs/product/07-free-cloud-deployment-plan.md` 第 5 节（2026-12-04 确认）：

1. 接受仓库作业依赖互联网；准备 4G/5G 热点作为备用网络。
2. 扫码使用网页 `/mobile` 经 Cloudflare Access（09 已实现）；原生 App 切换后不用于生产扫码。
3. OCI 使用项目负责人已注册的**个人账号**，**不升级付费，只使用 Always Free 资源**（2026-12-04 更新）。
   home region 注册时已确定、不可更改，必须是加拿大区域；账号开启 MFA。
   不付费意味着没有付费退路：额度被收回、容量不足或账号出问题时，退回办公室 Windows 主机。
4. 公司负责人书面批准后，才能把真实业务数据放进云端；批准前只能用测试或脱敏数据演练。
5. 切换安排在非营业时段，具体时间由演练实测耗时确定。

## 必须读取与使用

- `AGENTS.md`、`HANDOFF.md`、`CONTEXT.md`
- `prompts/agents/business-logic-agent.md`
- `.codex/skills/bestar-handoff/SKILL.md`
- `.codex/skills/docker-local-deploy/SKILL.md`
- `.codex/skills/qa-regression/SKILL.md`
- `prompts/tasks/PUBLIC-DEPLOY-03OCI Always Free ARM64 Cloud Canonical Profile.md`（整条线路的验收合同）
- PUBLIC-DEPLOY-04 至 09 的 Task 文件和专项报告
- `docs/product/07-free-cloud-deployment-plan.md`
- `docs/adr/0005-single-writer-public-access-and-cloud-hosting.md`
- `docs/runbooks/public-access-and-free-cloud-deployment.md`、`cloudflare-named-tunnel-deployment.md`、
  `production-startup-troubleshooting.md`、`deploy-linux.md`、`backup-restore.md`、`monitoring-alerting-siem.md`、
  `warehouse-operator-manual.md`
- 开通当日的 OCI 官方页面：Always Free 资源、Free Tier、home region、idle reclaim、budget/quota

## 第一部分：仓库工作（必须先全部完成）

1. 新增中文运维 runbook `docs/runbooks/cloud-oci-deployment.md`（加入 `.gitignore` 白名单），至少包括：
   - OCI 开通清单：个人账号 MFA 和恢复方式、home region 核对（加拿大）、Always Free 标签核对、
     试用额度到期后不保留任何付费资源、A1 2 OCPU / 8 GB（按实测内存占比可调小）、Ubuntu 24.04 arm64、
     boot 50 GB + 数据盘约 100 GB、入站规则全部关闭、OCI Bastion 管理登录；
   - 账号持有人和交接方式（不写凭据）：持有人不在时谁能取回异地备份、如何退回 Windows 主机；
   - VM 初始化：挂载数据盘、安装 Docker、克隆仓库、放置 `.env` 和 secret 文件（权限要求）、
     systemd 自启动、首次启动和健康检查（全部使用 05/07 的脚本）；
   - 云端启动失败排查（与 `production-startup-troubleshooting.md` 同样的结构：唯一启动命令、日志关键字、
     `P1000` 等常见错误、退出门禁），并在原 runbook 中加指向；
   - Access 配置：允许名单（含每个扫码人员）、MFA、会话时长建议；
   - 演练矩阵、切换清单（引用 08 的工具和双人核对清单）、回退步骤、30 天回退保留期；
   - 日常运维：异地备份（默认由办公室电脑或 Mac 拉取）、每月恢复演练（至少一次以 Windows 主机为目标）、
     额度变更邮件和闲置回收通知的处理、退回 Windows 主机的步骤。
2. 更新 `docs/runbooks/public-access-and-free-cloud-deployment.md` 的 Route B 和
   `docs/runbooks/deploy-linux.md` 的指向，保持各自原有语言。
3. 在 `docs/reports/public-deploy-10-cloud-cutover-verification.md`（加入 `.gitignore` 白名单）建立外部门禁
   记录表，按第二部分逐项预留"时间 / 执行人角色 / 结果 / 证据位置"，不预填结果。
4. 运行 05–09 的全部合同脚本和相关回归，确认仓库处于可交付状态。

## 第二部分：外部门禁（由授权运维执行，Agent 只记录脱敏结果）

按顺序执行，每一项都要有脱敏证据：

1. **隐私审批**：公司负责人书面批准数据存放在**个人名义**的 OCI 加拿大机房账号（只记录"已批准"和日期，
   不保存文件内容）。
2. **开通**：个人账号已开启 MFA；home region 为加拿大区域；A1 VM 和数据盘带 Always Free 标签，没有任何付费资源；
   入站规则全部关闭；Bastion 可登录。A1 容量不足时按 runbook 换时段重试；仍不行则继续使用 Windows 主机，
   并记录决定。
3. **VM 原生验证**：在 VM 上运行 `scripts/verify-arm64-artifact-parity.sh`（06）并通过；记录 idle 和
   生成高峰时的真实 CPU、内存。
4. **异地备份**：真实异地目标配置完成，首次加密备份上传成功，并在隔离环境完成一次恢复演练（07）。
5. **演练（测试或脱敏数据）**：
   - 完整冒烟：登录、导入、解析、报告、面单、扫码、库存、工时、拆柜工资、中英文切换，各角色 RBAC；
   - 办公室实际打印一份 VM 生成的报告和面单，核对尺寸（150 mm × 100 mm、二维码 25 mm）；
   - 扫码设备用浏览器打开公网域名 `/mobile`，经 Access 登录后完成扫码；断网、Access 过期两种情况下
     离线队列都按 09 的规则工作；
   - 办公室使用 4G/5G 热点时系统可用；
   - VM 重启后自动恢复；
   - 在真实 Windows 主机上 dry-run 一次 08 的 `source-preflight` 和 `source-export`；
   - 记录切换各步骤的实测耗时，据此确定切换日期。
6. **观察期**：演练环境连续运行至少 72 小时，监控、告警和每日备份正常。因为不付费、闲置回收规则完全适用，
   切换前要有至少 7 天的内存占比记录；接近或低于 20% 时先调小内存规格再切换，不制造负载。
7. **正式切换**：在确定的非营业时段，严格按 08 的双人核对清单执行。核心顺序：离线队列清零 →
   Windows 冻结 → **停止 Windows `cloudflared` 并确认控制台无 Windows connector** → 导出 → 导入 → 核对 →
   启动云端 `cloudflared` 并确认控制台只有云端 connector → 冒烟 → 恢复业务。
8. **切换后验收**：真实用户在公网完成一轮完整业务；首日备份成功；Windows 主机保持停止。
9. **30 天回退期**：期间 Windows 主机不得启动；到期后由产品决定 Windows 旧数据的归档方式（另行记录）。

## 状态同步要求

- 切换完成后，把 `PUBLIC-DEPLOY-04` 中只属于 Windows LAN 入口的外部门禁标记为"因云端切换不再适用"
  （公网部分已由本 Task 覆盖），并同步任务索引和完成度报告。这一步需要产品确认后再写。
- `PUBLIC-DEPLOY-02` 中仍有效的 Access/MFA、token 轮换等外部门禁，按云端实际情况关闭或移交给本 Task 的记录。
- ADR 0005 补充"云端成为唯一 writer"的日期和回退期；`P5-PILOT-01` 的目标主机说明改为云端 VM。

## Strict i18n 硬门禁

1. 本 Task 预计不新增用户可见文案。若演练发现 UI 问题，必须另立 Task 修复，不在本 Task 中顺手改代码。
2. 演练冒烟必须覆盖 en / zh-CN 切换，各自只显示一种语言，不出现基础设施信息。
3. runbook 和报告不得包含 secret、token、真实域名、IP、OCID、员工姓名或客户数据。

## Docker-only 验证（仓库部分）

```bash
C="docker compose -f infra/docker/compose.local.yml"

scripts/test-cloud-compose-contract.sh
scripts/test-cloud-operations-contract.sh
scripts/test-cloud-migration-contract.sh
scripts/test-cloudflare-tunnel-contract.sh
scripts/verify-arm64-artifact-parity.sh
scripts/healthcheck.sh
```

VM 上的命令全部通过 05/07/08 的脚本执行，不手写 Compose 文件列表。

## 验收标准

1. 第一部分的 runbook、指向更新和外部门禁记录表全部完成，05–09 的合同脚本通过。
2. 第二部分 1–9 项全部有脱敏证据并记录在专项报告中。
3. 切换后任何时刻只有云端一个可写系统；Cloudflare 控制台只有云端 connector。
4. 切换后的行数和文件哈希与 Windows 最终 manifest 一致，真实用户完成一轮完整业务。
5. 任务索引、完成度报告、ADR 0005、PUBLIC-DEPLOY-02/03/04 说明和 `HANDOFF.md` 已同步。

## 非目标

- 不修改任何业务功能；演练中发现的问题另立 Task。
- 不在仓库中保存任何凭据、OCID、真实域名或 IP。
- 不实现原生 App 的公网接入（方案 B）。

## 终态规则

- 第一部分完成、第二部分尚未全部完成时，返回 `CODE_COMPLETE_EXTERNAL_VERIFICATION_PENDING`，
  并逐项列出未完成的外部门禁和下一步由谁执行。Agent 不得自行宣布任何外部门禁通过。
- 第二部分 1–8 项全部完成并有证据后返回 `DONE`；第 9 项（30 天回退期）的到期处理另行记录，不阻止 `DONE`。
- 完成后整条 OCI 线路（PUBLIC-DEPLOY-03）关闭。

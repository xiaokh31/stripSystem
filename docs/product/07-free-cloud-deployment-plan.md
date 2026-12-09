# 免费云平台部署方案

> **状态：已挂起（2026-12-09）。** OCI 个人账号注册三次失败，项目负责人决定挂起本方案，生产回到并继续使用
> 本地部署 + 外网访问路线：办公室 Windows 主机 + Cloudflare Named Tunnel（`PUBLIC-DEPLOY-02`、`04`）。
> `PUBLIC-DEPLOY-05` 至 `09` 的仓库成果保留；`PUBLIC-DEPLOY-10` 改为 `ON_HOLD`，不得执行外部开通或切换。
> 恢复本方案需要项目负责人重新决定，并先取得可用的 OCI 账号。
>
> 原状态：已批准（2026-12-04）。第 5 节的决定已由项目负责人确认。`PUBLIC-DEPLOY-03` 已解除归档，
> 拆分为 `PUBLIC-DEPLOY-05` 至 `10` 执行（见第 6 节）。
> 编写日期：2026-12-04。免费额度随时可能变化，开通前必须重新核对第 11 节列出的官方页面。

## 1. 结论

- **推荐平台：Oracle Cloud（OCI）Always Free 的 Ampere A1 ARM 虚拟机**，home region 选在加拿大。
  VM 上运行与现在完全相同的 Docker Compose 全栈，继续用现有的 Cloudflare Named Tunnel 对外服务。
  公网域名不变，VM 不开放任何入站端口。
- 能"免费并且整套跑起来"的只有这一个选择。其他免费平台的问题见第 10 节。
- 必须接受三点代价：
  1. 仓库作业依赖办公室的互联网；
  2. 免费额度可能被 Oracle 单方面调整（2026 年年中已无公告地把 A1 额度减半），低负载实例还可能被回收；
  3. 免费账号没有 SLA。

  项目负责人决定不支付任何云费用（2026-12-04），所以退路是回到办公室 Windows 主机（第 8 节）。
- **本地调试不变**：Mac 上继续使用 `docker compose -f infra/docker/compose.local.yml`。生产与开发只通过 overlay 区分。

## 2. 迁移前后对比

| 项目 | 现在 | 迁移后 |
| --- | --- | --- |
| 生产主机 | 办公室 Windows 电脑（多人共用） | OCI 加拿大区 ARM VM（专用） |
| 外网访问 | Cloudflare Tunnel → 本机 `nginx:8080` | 同一个 Tunnel、同一个域名 → VM 上的 `nginx:8080` |
| 局域网访问 | 通过端口 80 直连 | 取消，所有人都走公网域名 |
| 办公室断网 | 外网不可用，局域网仍可用 | 仓库内也无法使用；扫码只能暂存在离线队列 |
| 办公室停电或电脑被占用 | 远程访问中断 | 不受影响 |
| 数据位置 | Windows 主机上的 PostgreSQL 和 `storage/` | VM 的独立数据盘，仍是唯一写入方 |
| 费用 | 0（但占用本地设备） | 额度内为 0；域名照旧 |

## 3. 资源测算与规格

- 数据量很小：2026-07-22 的测量约为 22 MB 数据库加 12 MB 文件；目前本机开发环境的 `storage/` 约 42 MB。
- 常驻内存（**估算，需在 VM 上实测**）：PostgreSQL、Redis、Next.js、NestJS（内含 Python worker）、
  worker-python、nginx、cloudflared 合计约 2–3 GB。构建 Next.js 时会短时升高。
- 推荐规格：**A1 2 OCPU / 8 GB 内存**，boot volume 50 GB，另挂一块约 100 GB 的数据 block volume
  （两者合计不超过 200 GB 的免费额度）。PostgreSQL 数据卷和 `storage/` 放在数据盘上，方便快照和重建 VM。
- 不占满 12 GB 额度的原因有两个：
  - Oracle 如果再次下调额度，实例不容易被强制关机；
  - 内存利用率能够真实地高于闲置判定线。按 Oracle 文档，实例在 7 天内 CPU、网络、内存的 95 分位利用率都低于 20% 时，会被判定为闲置。

  项目规则禁止人为制造假负载来规避回收。
- 账号不升级付费（第 5 节决定 3），闲置回收规则完全适用，而本系统的 CPU 和网络用量确实很低，
  **能否避开回收主要看内存占比**。按 2–3 GB 的估算，8 GB 规格约占 25%–37%，12 GB 只有约 17%–25%。
  `PUBLIC-DEPLOY-05` 先在 Mac 上测量，`PUBLIC-DEPLOY-10` 再在 VM 上实测 7 天的内存占比：
  如果接近或低于 20%，就把 VM 内存规格调小（例如 6 GB），让真实负载占比更高，而不是制造负载。

## 4. 目标架构

```text
浏览器 / 扫码设备
   │ HTTPS（公网域名不变）
   ▼
Cloudflare（Access 身份门禁 + MFA）
   │ Tunnel（由 VM 主动向外建立连接）
   ▼
OCI ARM VM（入站端口全部关闭）
   cloudflared → nginx:8080 → web / api（内含 Python worker） / worker-python
                                  └→ postgres / redis（只在容器内网，不映射主机端口）
```

- VM 管理（SSH）不对公网开放，默认通过 OCI Bastion 登录；如改用 Cloudflare Access SSH，需要在 `PUBLIC-DEPLOY-10` 的开通清单中记录理由。
- 云端没有仓库局域网，所以不启用端口 80 的 LAN listener，设置 `LAN_BROWSER_ENABLED=false`。
  这需要一个新的云端 overlay（第 6 节阶段 1）。

## 5. 决定记录

2026-12-04 项目负责人确认："扫码先用网页扫码页，其他都按照你的建议来。"
同日补充：已用个人名义注册 OCI 账号，不打算支付任何费用，因为用量不高。决定 3 和第 8 节据此更新。

2026-12-08 更正：项目负责人用个人名义和加拿大信用卡注册 OCI 三次，卡上三次出现扣款，但三次都注册失败，
**账号尚未开通**。OCI 线路（PUBLIC-DEPLOY-10 第二部分第 2 项）因此受阻；在找到可用账号之前，生产继续由
办公室 Windows 主机承担（第 8 节退路）。是否继续尝试 OCI 由项目负责人决定。

2026-12-09 项目负责人决定："OCI受阻，先把该方案挂起，切换回本地部署+外网可访问方案。"本方案挂起，
第 6 节阶段 2 至 5 全部暂停。生产路线为办公室 Windows 主机 + Cloudflare Named Tunnel，下一步是关闭
`PUBLIC-DEPLOY-04` 和 `PUBLIC-DEPLOY-02` 的外部门禁。

| # | 决定 | 结论 | 尚待完成的外部事项 |
| --- | --- | --- | --- |
| 1 | 仓库作业依赖互联网 | **接受。** 准备一个 4G/5G 热点作为办公室备用网络 | 热点在演练（阶段 3）时实测可用 |
| 2 | 扫码设备怎么连云端 | **方案 A**：设备用浏览器打开公网域名的 `/mobile`，经 Cloudflare Access 登录。方案 B（WARP + 原生 App）以后另立 Task；方案 C 不采用 | 每个扫码人员加入 Access 允许名单；切换后原生 App 不再用于生产扫码 |
| 3 | OCI 账号和区域 | 2026-12-04 更新：**使用项目负责人已注册的个人账号；不升级付费，只使用 Always Free 资源**（用量不高）。home region 在注册时已确定，不能更改，必须是加拿大区域（多伦多或蒙特利尔） | 确认 home region；账号开启 MFA；创建资源前确认带 Always Free 标签，试用额度到期后不保留任何付费资源 |
| 4 | 隐私审批 | **需要公司负责人书面批准**，批准内容要写明数据存放在个人名义的 OCI 账号 | 未取得书面批准前，云端只允许使用测试数据或脱敏数据，不得导入真实业务数据，也不得切换 |
| 5 | 切换时间窗口 | 安排在**非营业时段**，具体时间等演练实测耗时后确定 | 演练后定日期，并提前通知仓库和办公室 |

以下是批准前的原始选项，保留作为决定依据。

1. **是否接受"仓库作业依赖互联网"。**
   办公室断网时，导入、生成报告和面单、装车扫码都会受影响（扫码可以先进离线队列，联网后同步）。
   建议准备一个 4G/5G 热点作为备用网络。
2. **扫码设备怎么连到云端。** 现有原生扫码 App 是按局域网设计的；Cloudflare runbook 也禁止把 Access 凭据写进 App。

   | 方案 | 做法 | 优点 | 缺点 |
   | --- | --- | --- | --- |
   | A（建议先用） | 设备用浏览器打开公网域名的网页扫码页 `/mobile` | 不用改 App；公网 HTTPS 下浏览器可以用摄像头；扫码枪照常可用 | 需要先通过 Access 登录（邮箱验证码），每个扫码人员都要加入 Access 允许名单；登录有效期可以在 Cloudflare 中设置 |
   | B（长期） | 在设备上安装 Cloudflare One（WARP）客户端，注册到 Zero Trust 组织，原生 App 改连公网域名 | 保留原生 App 的体验，App 里不放凭据 | 每台设备都要注册和管理，需要开发和测试 |
   | C（不建议） | 把 Cloudflare service token 写进 App | 简单 | 凭据可以从安装包中提取，违反现有安全规则 |

3. **OCI 账号和区域。**
   - 账号由谁持有、开通需要的手机和信用卡由谁提供。
   - home region 选多伦多还是蒙特利尔。**开通后不能更改。**
   - 是否升级为 Pay As You Go：额度内不收费，但必须设置预算告警。社区普遍反馈升级后更不容易遇到容量不足和闲置回收，但这不是 Oracle 的官方承诺。
4. **隐私审批。** 员工考勤和工资、客户单据会存放在 Oracle 加拿大机房，需要公司负责人书面批准。
5. **切换时间窗口。** 切换时需要暂停业务写入，估计 1–2 小时，以演练时的实测为准。

## 6. 实施步骤

### 阶段 0：批准与恢复任务（2026-12-04 已完成）

已移除 `PUBLIC-DEPLOY-03` 的归档标记，并把它改为 `SUPERSEDED_BY_PUBLIC_DEPLOY_05_TO_10`。原文件保留，作为整条线路的需求合同，
不直接执行。任务索引、完成度报告、ADR 0005 和公网部署 runbook 已同步。

Task 与阶段的对应关系（每个 Task 使用一个新的 Session，按编号顺序执行）：

| Task | 内容 | 阶段 |
| --- | --- | --- |
| `PUBLIC-DEPLOY-05` | 云端 Compose profile：只保留公网入口，不启用 LAN listener，不映射主机端口，数据放在持久数据盘 | 1 |
| `PUBLIC-DEPLOY-06` | ARM64 镜像，以及报告、面单、二维码、工资表等文档工件的跨架构一致性 | 1 |
| `PUBLIC-DEPLOY-07` | Linux 云主机运维：启动和更新脚本、健康和资源监控、加密异地备份、恢复演练 | 1 |
| `PUBLIC-DEPLOY-08` | 单一 writer 迁移工具：写入冻结、备份清单、恢复核对、切换和回退检查 | 1 |
| `PUBLIC-DEPLOY-09` | 网页扫码页 `/mobile` 经 Cloudflare Access 的公网扫码（决定 2 的方案 A） | 1 |
| `PUBLIC-DEPLOY-10` | 云端运维 runbook、OCI 开通清单、演练和正式切换的外部门禁 | 2–5 |

### 阶段 1：仓库改造（开发在 Mac 上用 Docker 完成）

- **云端 overlay**：
  - 不启用局域网监听，设置 `LAN_BROWSER_ENABLED=false`；
  - PostgreSQL 和 Redis 不映射主机端口；
  - 沿用 `compose.public.yml` 与 `compose.cloudflare-tunnel.yml` 的安全合同。
- **ARM64**：所有镜像都要能在 `linux/arm64` 上构建运行。开发机是 Intel Mac，只能用 QEMU 模拟验证或直接在 VM 上验证。
  切换前必须在 ARM 上实际生成 Excel 报告、PDF 面单和二维码，并与开发机的结果比对；镜像能 build 成功不算通过。
- **Linux 运维脚本**：
  - 启动和更新脚本（对应 Windows 的 `update-production.ps1`）；
  - 健康检查；
  - 内存和磁盘监控；
  - 每日加密备份到 Oracle 之外的位置。因为不付费，默认由办公室电脑或开发用的 Mac 定期拉取加密文件；
    S3 兼容的对象存储上传只作为可选方式。
- **迁移工具**：生成最终备份并记录校验和；恢复后比对数据库各表行数和 `storage/` 文件哈希清单。
- **网页扫码**：`/mobile` 在公网 HTTPS + Cloudflare Access 下能用摄像头扫码；Access 登录过期时扫码进入离线队列而不是丢失，并提示重新登录。
- **文档**：新增云主机运维 runbook（含启动失败排查），更新 ADR 0005。

### 阶段 2：开通 OCI（外部操作）

1. 账号已由项目负责人以个人名义注册（只用 Always Free，不升级付费）。确认 home region 是加拿大区域，开启 MFA。
2. 创建 A1 VM（Ubuntu 24.04 ARM），确认资源带有 Always Free 标签。
3. 挂载数据盘，关闭全部入站规则，安装 Docker，克隆仓库。

### 阶段 3：演练（使用测试或脱敏数据）

1. 在 VM 上启动全栈，跑完整测试和冒烟矩阵（登录、导入、报告、面单、扫码、工资、中英文切换）。
2. 办公室实际打印一份 VM 生成的报告和面单，核对尺寸。
3. 扫码设备用浏览器打开公网域名的 `/mobile`，经 Access 登录后完成一次扫码；再断网，以及让 Access 登录过期，分别测试离线队列。
4. 记录切换所需时间。

### 阶段 4：正式切换

1. 通知暂停业务。确认 Windows 主机的任务队列为 0。
2. 在 Windows 主机上做最终备份（PostgreSQL 和 `storage/`），记录校验和。
3. **停止 Windows 主机上的 `cloudflared` 和整套服务。**
   同一个 Tunnel token 如果在两台机器上同时运行，Cloudflare 会把流量分到两边，结果就是两个写入方、数据分裂。
4. 把备份传到 VM 并恢复，比对行数和文件哈希。
5. 在 VM 上启动全栈（含 `cloudflared`）。公网域名不变，用户无需改书签。
6. 按阶段 3 的清单验收，通过后才恢复业务。
7. Windows 主机保持停止，旧数据保留一段时间（例如 30 天）作为回退，期间不得启动。

### 阶段 5：日常运维

- 每天自动做异地备份，每月做一次恢复演练。
- 关注 Oracle 的额度变更邮件和闲置回收通知。
- 监控内存、磁盘和备份大小。
- 代码更新通过 Linux 更新脚本完成（流程与 Windows 的 `update-production` 相同：先校验，再备份，最后重建）。

## 7. 回退

- **切换后云端还没有接受过写入**：停掉 VM 上的 `cloudflared`，重新启动 Windows 主机上的原栈。
- **云端已经接受过写入**：先从云端导出新的 PostgreSQL + `storage/` 恢复点，恢复到 Windows 主机，再开放写入。
  **不能直接退回到切换前的旧快照**，否则切换后的库存、扫码和工资记录会丢失。

## 8. 退路

项目负责人决定不支付任何云费用（2026-12-04）。免费额度被收回、下调、容量长期不足，或个人账号出现问题时，
**退回办公室 Windows 主机**：用 `PUBLIC-DEPLOY-08` 的迁移工具把云端最新的一致恢复点导回 Windows，
核对后再开放写入，步骤与阶段 4 相反。因此：

- 切换后 Windows 主机上的 Docker 环境、仓库和启动脚本要保留，随时能重新启动；
- 每日异地备份必须能在 Windows 主机上恢复，每月恢复演练至少有一次以 Windows 为目标。

如果以后愿意付费，可以把同一套 Docker Compose 搬到加拿大的低价 VPS。2026-12 查到的一个参考：
OVHcloud 加拿大 Beauharnois 机房的 VPS-1（2 vCore / 4 GB / 40 GB NVMe），官网起价约每月 4.5–6.2
（币种和税费以下单页为准）。目前不在计划内。

## 9. 风险

| 风险 | 影响 | 应对 |
| --- | --- | --- |
| Oracle 再次调整免费额度 | 实例被关机 | 不占满额度；关注 Oracle 邮件；随时能退回 Windows 主机 |
| 低负载被判定为闲置并回收 | 服务中断，实例可能被删除 | 按实测内存占比调整规格并监控；数据在独立数据盘和异地备份中；不制造假负载 |
| 开通时 A1 容量不足 | 无法创建 VM | 换时段重试；仍不行就继续使用 Windows 主机 |
| 个人账号无法登录、被停用或持有人不在 | 无法管理云端，严重时数据无法取回 | 账号开启 MFA 并妥善保存恢复方式；每日异地备份由公司设备拉取；runbook 记录账号持有人和交接方式（不写凭据） |
| 办公室断网 | 仓库无法使用系统 | 离线队列暂存扫码；准备备用热点 |
| ARM 与 Intel 开发机存在差异 | 报告或面单渲染不一致 | 切换前在 VM 上比对工件 |
| 新旧主机同时运行同一个 Tunnel | 数据分裂 | 切换清单强制先停旧主机 |
| 数据放在第三方云的个人账号下 | 隐私和合规风险 | 第 5 节第 4 项的书面审批须明确写明"存放在个人名义的 OCI 账号"；全部加密备份 |

## 10. 为什么不用其他免费平台

| 平台 | 问题 |
| --- | --- |
| Render 免费版 | 空闲后休眠，本地文件不持久，免费 PostgreSQL 30 天后过期 |
| Koyeb 免费版 | 0.1 vCPU / 512 MB，会休眠，不支持持久卷 |
| Vercel Hobby | 仅限个人非商业用途，也不能运行有状态的多容器系统 |
| Google Cloud 免费 VM | e2-micro 只有约 1 GB 内存，且只在美国部分区域 |
| AWS / Azure | 只是限期试用或赠送额度，不是永久免费 |
| Fly.io | 新用户没有免费额度 |
| 拆到多个免费 PaaS | ADR 0005 明确禁止：认证、存储、队列和备份会分散到多个不可控的免费服务上 |

## 11. 参考

- 项目内文档：`docs/adr/0005-single-writer-public-access-and-cloud-hosting.md`、
  `docs/runbooks/public-access-and-free-cloud-deployment.md`（Route B）、
  `prompts/tasks/PUBLIC-DEPLOY-03OCI Always Free ARM64 Cloud Canonical Profile.md`（已归档）、
  `docs/runbooks/cloudflare-named-tunnel-deployment.md`
- [OCI Always Free Resources（官方）](https://docs.oracle.com/en-us/iaas/Content/FreeTier/resourceref.htm)
- [OCI Free Tier（官方）](https://docs.oracle.com/iaas/Content/FreeTier/freetier.htm)
- [InfoQ：Oracle 未公告将 A1 免费额度减半（2026-07）](https://www.infoq.com/news/2026/07/oracle-cloud-free-tier-limits/)
- [OVHcloud VPS（加拿大）](https://www.ovhcloud.com/en-ca/vps/)

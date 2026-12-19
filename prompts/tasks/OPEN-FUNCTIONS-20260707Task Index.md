当前未完成功能任务索引。

生成时间：
- 2026-08-01
- 2026-12-04 更新：OCI 云端 canonical 线路（PUBLIC-DEPLOY-03 解除归档，拆分为 05 至 10）
- 2026-12-09 更新：OCI 线路挂起（个人账号注册失败），生产回到本地部署 + 外网访问（Windows 主机 + Named Tunnel）
- 2026-12-10 更新：Amazon POD 线路 `AMZ-POD-01` 至 `07` 取代并归档 `POD-00` 至 `05`
- 2026-12-10 更新：`AMZ-POD-01` DONE（shipment 字段与按行 warning，见 `docs/architecture/11-parsed-line-shipment-fields.md`）
- 2026-12-10 更新：`AMZ-POD-02` DONE（Delivery Order 版式合同与 PDF/Excel renderer，见 `apps/worker-python/src/worker_python/pod/layout_contract.md` 和 `docs/reports/amz-pod-02-renderer-verification.md`）
- 2026-12-10 更新：`AMZ-POD-04` DONE（Fulfillment Center Warehouse List：API+Web、RBAC `pod.warehouse.read/manage`、审计、上传→预览→确认的一次性导入；见 `docs/reports/amz-pod-04-warehouse-list-verification.md`；生产主机导入为外部步骤）
- 2026-12-11 更新：`AMZ-POD-07` CODE_COMPLETE_EXTERNAL_VERIFICATION_PENDING（全链路、五角色 RBAC、i18n、PDF/Web 视觉、安全、10 柜/300 行性能、迁移门禁全部通过；办公室实际打印、Microsoft Excel、生产导入/回填与业务签字为外部验收；见 `docs/reports/amz-pod-07-exit-gate.md`）
- 2026-12-11 更新：`AMZ-POD-06` DONE（POD 列表/归档、composer、生成状态、打印与重打、revision 历史、作废、RBAC 403，strict en/zh-CN；见 `docs/reports/amz-pod-06-pod-composer-web-verification.md`）
- 2026-12-10 更新：`AMZ-POD-05` DONE（POD 文档/revision/生成/归档/打印事件/作废 API，RBAC `pod.document.*`，保存后经队列生成 PDF+Excel；见 `docs/reports/amz-pod-05-pod-document-api-verification.md`）
- 2026-12-10 更新：`AMZ-POD-03` DONE（`ContainerLine` 新增 FBA/Ref#/重量/shipment warning 列，导入落库与幂等历史回填 CLI，见 `docs/runbooks/shipment-fields-backfill.md` 和 `docs/reports/amz-pod-03-shipment-fields-verification.md`；生产回填为外部步骤）

依据：
- docs/reports/project-completion-status.html
- AGENTS.md
- docs/runbooks/fresh-windows-agent-onboarding.md（全新 Windows 机器或无历史会话的固定恢复入口）
- docs/product/01-cross-platform-mobile-scan-app.md
- docs/product/03-pallet-calculation-rules.md
- docs/adr/0002-printing-strategy.md
- docs/runbooks/native-scan-app-testing.md
- docs/runbooks/native-scan-app-release.md
- docs/reports/business-agent-execution-time-analysis-2026-07-15.html
- docs/product/04-adaptive-parser-profiles.md
- docs/product/05-web-corporate-brand-assets.md
- docs/product/06-pod-template-and-document-management.md（2026-12-10 已被 08 取代，仅作历史）
- docs/product/08-amazon-pod-delivery-order.md
- docs/product/07-free-cloud-deployment-plan.md
- docs/adr/0004-approved-parser-profiles.md
- docs/adr/0005-single-writer-public-access-and-cloud-hosting.md
- docs/runbooks/public-access-and-free-cloud-deployment.md
- HANDOFF.md

状态判定规则：
- 当前是否正在执行以及受监督终态，以 `.codex/business-agent-runs/*/state.json` 为准。
- 功能完成证据和外部验收项，以 `docs/reports/project-completion-status.html` 为准。
- 本文件下方的历史执行记录仅用于追溯；不得因为历史标题或旧“下一步”文字重复执行已经完成的 Task。
- 全新 Windows checkout 不会携带 gitignored supervisor 运行记录、`.env`、数据库、`storage/`、真实样本或签名证书；
  新 Agent 必须先按 `docs/runbooks/fresh-windows-agent-onboarding.md` 做环境和外部资产核对，再选择唯一 Task。

结论：
- P0-P3 Web/API/Worker 核心业务闭环已完成。
- 2026-12-10 产品决定：POD 改为 Amazon Delivery Order 半自动生成，权威需求见
  `docs/product/08-amazon-pod-delivery-order.md`。一份 POD 只对应一个 Fulfillment Center，可以加多个柜；
  加柜后自动带出该柜、该 FC 的 FBA Shipment ID、Ref#、箱数、重量；托盘数按柜取拆柜最终托盘数，扣除其他
  未作废 POD 已用的托盘数，允许人工调整；允许只选部分 FBA，同一 FBA 出现在多份未作废 POD 时给出提示；
  FC 来自人工维护的 Warehouse List；打印时间默认 `MDT`，可以人工修改。首版输出 US Letter PDF，
  不做 `YEG2-2` 承运商版式。`POD-00` 至 `05` 已加 `Task-Status: ARCHIVED`，不得执行。
  新线路 `AMZ-POD-01` 至 `07` 按编号顺序各用一个 fresh Session 执行（`/bestar-task`）。
  `AMZ-POD-01` 至 `AMZ-POD-05` 已于 2026-12-10 DONE，`AMZ-POD-06` 已于 2026-12-11 DONE；`AMZ-POD-07` 已于 2026-12-11 代码完成，只剩办公室外部验收与业务签字（`CODE_COMPLETE_EXTERNAL_VERIFICATION_PENDING`）。AMZ-POD 开发线路的自动化部分已全部完成。
  生产主机需在代码更新后按 `docs/runbooks/shipment-fields-backfill.md` 执行一次历史回填（外部步骤）。
- 2026-12-10 补充决定：每个 POD revision 同时输出 PDF（正式打印件）和可编辑 Excel，Excel 由 Git 跟踪的脱敏版式
  工作簿生成，修改不回写系统（`AMZ-POD-02`、`05`、`06`）；模板中的 Warehouse List 通过有审计的
  上传→预览→确认功能一次性导入，不做 seed（`AMZ-POD-04`）。
- 2026-12-19 `PUBLIC-DEPLOY-11` 已 `CODE_COMPLETE_EXTERNAL_VERIFICATION_PENDING`：新共享片段 `infra/nginx/shared/response-policy.conf`
  （`map "$status:$uri"`：只有 `/_next/static/` 下 200/304 不加 `no-store`；只压缩 JSON，`gzip_proxied any`），两个入口改用该变量，
  没有新增 `location`；`cloudflared` `cpus` 1。Chromium 经 Access 模拟器刷新 / 再次打开时静态文件 0 次到达 nginx（经 nginx 字节约
  336 KB → 65–95 KB），JSON 23,366 → 2,481 字节，下载字节不变。PUBLIC-DEPLOY-04/09/11、`locale-switch`、tunnel 集成与合同、cloud 合同
  全部通过。顺带修复：PUBLIC-DEPLOY-04/09 runner 会让本地 postgres/redis 失去主机端口（改为 `--no-deps`）。只剩业主在生产主机上做
  更新前后对比（报告 `docs/reports/public-deploy-11-ingress-performance-verification.md` 第 8 节）。
- 2026-12-19 新增 `PUBLIC-DEPLOY-11Static Asset Caching and Compression on Production Ingress.md`（规划时 `OPEN`）：用户报告
  "通过 cloudflare 通道外网访问速度很慢"。只读诊断确认：生产 nginx 两个入口给所有响应加 `Cache-Control: no-store`，带内容哈希的
  `/_next/static/` 也不能缓存，每次完整打开页面都重新下载全部 JS/CSS（`/login` 约 280 KB gzip）；`/api` JSON 未压缩；`cloudflared`
  `cpus` 0.50。用户决定：局域网（80）和公网（8080）一起改，只放开 `/_next/static/`（透传 Next 的 immutable 头，404 仍不缓存），
  HTML、RSC、`/api`、下载文件、`public/` 文件继续 `no-store`；nginx 只压缩 JSON；`cloudflared` CPU 固定为 1；Cloudflare 缓存规则和
  Access 不变；不改 `apps/*/src`、不加依赖、无 migration。完成需要业主在生产更新前后各量一次（`CODE_COMPLETE_EXTERNAL_VERIFICATION_PENDING`
  → 现场记录后 `DONE`）。线路或带宽问题不在本 Task 内处理。
- 2026-12-18 `FILE-UPLOAD-04` 已 DONE：纵向合并的目的仓、运单号等文本用于覆盖的每一行；合并的数量（箱数、重量、体积）只记在第一行，
  被覆盖行 `MERGED_CELL_VALUE_SHARED`、第一行 `MERGED_CELL_VALUE_TOTAL`，跨目的仓 `MERGED_CELL_VALUE_CROSSES_DESTINATION`，超过上限
  `MERGED_CELL_LIMIT_EXCEEDED`，从不拆分；没有合并的空白目的仓仍报 `MISSING_DESTINATION`。样本 22 行空目的仓 → 0、9 个分组、
  体积少 0.02 CBM（托盘计算也不再对被覆盖行用 0.01 CBM 规则）；其余 25 份样本 digest 不变；inspection 输出不变。
  API 保留合并行号，POD composer 被覆盖行显示"与第 N 行合并"而不是"缺少重量"。没有 schema/migration。
  报告 `docs/reports/file-upload-04-merged-cells-verification.md`。当前没有 OPEN 的开发 Task；办公室/运维外部事项见完成度报告。
- 2026-12-18 新增 `FILE-UPLOAD-04Merged Cells Across FBA Rows.md`（当日已 DONE，见上）：用户报告"多行 FBA 对应同一个目的仓时解析不正确"。
  规划时只读确认：一份真实样本的目的仓是纵向合并单元格，内置 parser 用 read-only 模式逐行读值、取不到合并区域，22 行报 `MISSING_DESTINATION`
  并被归成空白目的仓；合并的重量/体积覆盖的单元格里存了看不见的 0，被当成零体积多算 0.02 CBM。用户决定：合并单元格的文本值用于覆盖的每一行；
  没有合并、只是留空的仍报缺失，由办公室修正；合并的数量只记在第一行，其余行标注"与第 N 行合并"（`MERGED_CELL_VALUE_SHARED` / `TOTAL`），
  不拆分。两个内置 parser 共用一个合并区域读取函数（与 inspection 共用）；parser profile、schema、`parserVersion` 不改。
- 2026-12-18 `WEB-OPS-13` 已 DONE：运营时钟提前触发且秒数未变时不再渲染（延迟向上取整），`web-ops-clock.spec.ts` 原样通过，
  两个 60 秒窗口各 60 次；设置页只保留后端真正读取的 4 项可编辑（托盘长宽、两个拆柜工资单价），运营时区和另外 12 项只读，显示系统
  实际值和本地化原因（`readOnlyReason`：`SYSTEM_FIXED` / `DEPLOYMENT_CONFIG`），`PATCH` 含只读键整体 400 `SETTING_NOT_EDITABLE`；
  API 与 Web 时区不一致时设置页警告。没有 migration，旧值保留不读。随后按其范围第 8 条把 `WEB-E2E-02` 改为 DONE。
  报告 `docs/reports/web-ops-13-clock-and-settings-verification.md`。
- 2026-12-17 `WEB-E2E-02` 为 BLOCKED（一个产品缺陷，其余全部完成）（2026-12-18 已由 `WEB-OPS-13` 关闭为 DONE）：新增 `apps/web/e2e/manifest.tsv`（41 个 spec 的启动方式，未登记即报错）、
  `scripts/run-web-e2e.sh`（逐个运行、限流间隔、汇总、残留检查、公网模式拒绝）及其测试 `scripts/test-run-web-e2e.sh`、英文 runbook
  `docs/runbooks/web-e2e.md`。修复前基线：27 通过、4 失败、10 个留残留；3 个失败和全部残留是测试问题，已修好并按 runner 复跑通过，
  全量运行前后业务表和存储文件数一致。唯一阻塞：`web-ops-clock` 证实为产品缺陷（WEB-DASHBOARD-09 后调度延迟带小数，同一秒渲染两次），
  建议新 Task `WEB-OPS-13` Operational Clock Renders Once per Second（尚未建文件）。报告 `docs/reports/web-e2e-02-full-baseline.md`。
  下一步：用 `/bestar-plan` 建 `WEB-OPS-13` 并执行；修好后复跑 `scripts/run-web-e2e.sh web-ops-clock`，通过即可把本 Task 改为 DONE。
- 2026-12-18 新增 `WEB-OPS-13Operational Clock Render Rate and Effective Settings Only.md`（当日已 DONE，见上）：
  1. 运营时钟同一秒渲染两次（WEB-E2E-02 的阻塞项）：每个显示秒只渲染一次，`web-ops-clock.spec.ts` 不改即通过；
  2. 用户报告后台改"区域时间"保存后不生效。读代码确认 17 个设置项里只有托盘长宽和两个拆柜工资单价被读取，运营时区和另外 10 项保存后没有任何作用。
  用户决定（2026-12-18）：时区改为只读，显示实际生效的部署配置值；另外 10 项一并改为只读、显示系统实际值，不实现新行为；
  只读原因用稳定枚举 `readOnlyReason`（`SYSTEM_FIXED` / `DEPLOYMENT_CONFIG`），API 与 Web 时区不一致时设置页警告。
  不加 migration，不删旧值。通过后由本 Task 把 `WEB-E2E-02` 改为 DONE。最好先提交 WEB-E2E-02 的改动（两者都改 `pallet-policy-full-stack.spec.ts`）。
- 2026-12-17 `WEB-E2E-01` 已 DONE：11 个过时 spec 全是测试问题，修复后按规定方式各连续通过两次，运行前后业务数据不变；`import_files` 插入只剩共用 fixture 一处；
  另修复 `render-unload-report-02-visual.sh`（16 个目的仓应为 1 页）和 `verify-unload-report-02.sh`（临时账号邮箱大小写导致残留）。
  报告 `docs/reports/web-e2e-01-stale-spec-repair-verification.md`。下一个开发 Task：`WEB-E2E-02`。
- 2026-12-11 `WEB-OPS-12` 已 DONE：导入详情（含加载失败）、上传页、模板详情/审核、柜详情、POD 详情/新建/编辑统一使用
  "← 返回 xxx"链接；导入、柜、POD 列表的筛选、排序和页码经 `returnTo` 恢复，只接受固定上一级路径，其他值退回默认列表。
  不用浏览器后退，只改 Web。报告 `docs/reports/web-ops-12-back-navigation-verification.md`。没有后续开发 Task。
- 2026-12-11 `WEB-OPS-11` 已 DONE：桌面侧栏可在 256px 和 64px 图标栏之间切换，cookie `bestar_sidebar` 按浏览器记住，
  服务端首屏按状态渲染；收起时悬停或聚焦显示本地化菜单名；12 个内联 SVG 图标，无新依赖；窄屏菜单、权限、API 不变。
  报告 `docs/reports/web-ops-11-collapsible-sidebar-verification.md`。下一个开发 Task：`WEB-OPS-12`。
- 2026-12-11 `WEB-OPS-10` 已 DONE：柜子页搜索框（联想和 `?containerNo=` 列表）同时匹配柜号与
  `container_lines.fba_shipment_id`（去空白、转大写、子串；少于 4 个字符只匹配柜号），返回 stable 字段 `matchedBy`、
  `matchedFbaShipmentIds`（最多 3 个）、`matchedFbaShipmentCount`；一个 FBA 多柜全部列出；列表仍为单条 SQL；
  库存页联想 response 不变。10 万行 p95：联想 102.8 ms、列表 164.7 ms，未加 `pg_trgm` 索引。生产历史柜需先跑
  AMZ-POD-03 backfill。报告 `docs/reports/web-ops-10-container-fba-search-verification.md`。下一个开发 Task：`WEB-OPS-11`。
- 2026-12-11 `FILE-UPLOAD-03` 代码完成（`CODE_COMPLETE_EXTERNAL_VERIFICATION_PENDING`）：共享柜号规则（系统柜号不带 `B`，
  `B` 为拼柜标记，来源 filename/content，`CONTAINER_NO_FILENAME_MISMATCH`、`CONTAINER_NO_SUFFIX_UNKNOWN`），worker 收到原始文件名；
  mapping 合同 v2（全部可见 sheet、表头/柜号一致性、无标签合计行核对 `SUMMARY_ROW_TOTAL_MISMATCH`）；`containers.is_consolidated`
  迁移、柜列表/详情拼柜标签与筛选；向导"读取全部可见 sheet"；历史 `…B` 柜只读检查 + 默认 dry-run 的补标记命令。
  真实样本两个 sheet 的 PCS 底部合计与明细不一致（GW/VOL 一致），需办公室向客户确认。报告
  `docs/reports/file-upload-03-multi-sheet-consolidated-verification.md`。下一个开发 Task：`WEB-OPS-10`。
- 2026-12-11 `FILE-UPLOAD-02` 已 DONE：原始清单可上传 `.xls`（BIFF8），按内容判定格式，加密/宏/伪装文件
  fail closed，导入详情可下载原始文件；5 份 LibreOffice 对照 fixture 解析结果与 `.xlsx` 一致；回填对 `.xls` 有效。
  报告 `docs/reports/file-upload-02-xls-import-verification.md`。下一个开发 Task：`FILE-UPLOAD-03`。
- 2026-12-11 新增 `FILE-UPLOAD-02` 与 `03`（规划时均为 `OPEN`）：原始清单导入除 `.xlsx` 外也支持 `.xls`（BIFF8）。
  02 只做文件格式支持：按文件内容判定格式，原始字节保存，`.xls` 在 Worker 内转成规范化 workbook 后交给现有
  detector/parser/profile，并用 LibreOffice 转出的对照 fixture 证明解析结果与 `.xlsx` 相同。03 让真实样本
  `ECMU6316061B.xls` 的新版式（一个柜分在 EAST/WEST 两个 sheet、无标签合计行）通过新的多 sheet parser profile
  合同导入，不往内置 parser 加通用别名。按 02 → 03 的顺序执行。
  业务确认：文件名柜号末尾的 `B` 只是拼柜标记（美国陆运、53 尺柜、与其他货拼柜），与表内不带 `B` 的柜号是同一个柜。
  03 统一所有 parser：系统柜号存不带 `B` 的 11 位柜号，另存拼柜标记并在页面显示"拼柜"标签；不改托盘、工资分类
  或计算；已有带 `B` 的历史柜（如 `ZCSU9025988B`）不自动改名。
- 2026-12-11 新增 `WEB-OPS-10Container Search by FBA Shipment Id.md`（规划时 `OPEN`，已 DONE）：柜子页搜索框同时按柜号和
  FBA Shipment ID 检索（去空白、不区分大小写、子串匹配，少于 4 个字符只匹配柜号），联想和列表显示命中的 FBA，
  一个 FBA 对应多柜时全部列出；库存页联想不变。必须在 `FILE-UPLOAD-03` 达到终态后执行（两者都改柜列表筛选）。
  生产库历史数据要先跑 AMZ-POD-03 的 shipment backfill 才能查到。
- 2026-12-11 新增 `WEB-OPS-11Collapsible Office Sidebar.md`（规划时 `OPEN`，已 DONE）：桌面左侧菜单可收起成图标栏（用户确认），
  状态按浏览器 cookie 记住，服务端首屏即按状态渲染。不改窄屏菜单、权限或 API。等 `FILE-UPLOAD-03` 达到终态后执行，
  与 `WEB-OPS-10` 互不依赖但不要同时执行。
- 2026-12-11 新增 `WEB-OPS-12Consistent Back Navigation from Detail Pages.md`（规划时 `OPEN`，已 DONE）：用户报告导入详情没有返回按钮；
  检查 21 个子页面后，统一给导入详情、上传页、模板审核、柜详情、POD 详情/新建/编辑加"← 返回 xxx"链接，
  从列表进入时用校验过的 `returnTo` 恢复筛选和页码。只改 Web。在 `WEB-OPS-10` 和 `WEB-OPS-11` 都达到终态后执行。
- 2026-12-11 新增 `WEB-E2E-01Stale Playwright Spec Repair.md` 与 `WEB-E2E-02Full Playwright Baseline and Runner.md`
  （均为 `OPEN`）：01 按根因修好过时的 Playwright spec（除已报告的 4 个外，读代码又找到 7 个同类文件），只改测试，
  不恢复 API 已移除的 `storedPath`/`storagePath`；02 跑全部 spec 的基线，修好其余过时项，并新增统一的
  `scripts/run-web-e2e.sh`。按 01 → 02 顺序执行。发现的产品缺陷另立 Task，不改断言迁就。
- 2026-12-10 待办（已推迟，未规划）：AI 辅助解析原始清单。要求做成与模型厂商无关的接口，并提供开关，
  将来可能接入本地部署的千问模型。必须符合 ADR 0004：AI 只提出 parser profile 草稿，由人工批准。
  AMZ-POD 线路完成前不规划、不实现。
- 2026-12-04 产品批准 `docs/product/07-free-cloud-deployment-plan.md`：生产从办公室共用的 Windows 主机迁到
  OCI Always Free A1 ARM VM（项目负责人的个人账号，只用 Always Free、不付费，加拿大 home region；退路是回到
  Windows 主机），继续使用现有 Named Tunnel 和公网域名，VM 不开放入站端口，
  云端不启用 LAN listener；扫码先用网页 `/mobile` 经 Cloudflare Access，原生 App 的公网接入以后另立 Task。
  `PUBLIC-DEPLOY-03` 已移除归档标记，状态改为 `SUPERSEDED_BY_PUBLIC_DEPLOY_05_TO_10`，只作需求合同，不直接执行。
  新增 `PUBLIC-DEPLOY-05` 至 `10`（全部 `OPEN`），按编号顺序各用一个 fresh Session 执行。切换完成前
  Windows 主机仍是唯一 writer；隐私书面批准前云端只能使用测试或脱敏数据。
- 2026-12-04 `PUBLIC-DEPLOY-05` 已 `DONE`：`infra/docker/compose.cloud.yml`（project `bestar-cloud`，容器
  `bestar_<service>_cloud`，无主机端口，只有 nginx 8080，必填变量缺失即失败，数据只在 `${BESTAR_DATA_ROOT}`），
  合同 `scripts/test-cloud-compose-contract.sh`，证据见 `docs/reports/public-deploy-05-cloud-compose-verification.md`。
  下一个开发 Task 是 `PUBLIC-DEPLOY-06`。
- 2026-12-04 `PUBLIC-DEPLOY-06` 已 `DONE`：同一组 Dockerfile 经 buildx 构建 `linux/amd64` 与 `linux/arm64`，
  `scripts/verify-arm64-artifact-parity.sh` 在 QEMU arm64 上对报告、面单、二维码、工资表、HTML 任务报告和托盘结果
  全部零差异，负向自检通过；拆柜报告模板脱敏副本已跟踪（`apps/worker-python/templates/report/`），云主机如何取得模板
  留给 07/10。证据见 `docs/reports/public-deploy-06-arm64-artifact-parity.md`。下一个开发 Task 是 `PUBLIC-DEPLOY-07`。
- 2026-12-08 `PUBLIC-DEPLOY-07` 已 `DONE`：Linux 版 `scripts/cloud-production.sh`（对齐 `update-production.ps1`，
  stable failure code）、systemd 模板（数据盘未挂载拒绝启动）、同一恢复点（暂停写入方）的 age 加密备份、
  办公室拉取（默认）与 S3 两种异地模式、不会删掉唯一异地副本的保留策略、隔离恢复演练、监控与 webhook 告警；
  云端 API 改用 Git 跟踪的拆柜报告模板。`scripts/test-cloud-operations-contract.sh` 完整模式 PASS。
  证据见 `docs/reports/public-deploy-07-cloud-operations-verification.md`。下一个开发 Task 是 `PUBLIC-DEPLOY-08`。
- 2026-12-08 `PUBLIC-DEPLOY-08` 已 `DONE`：`scripts/cloud-migration.sh`（默认 dry-run；源 preflight/freeze/export、
  目标 build/preflight/import/verify、双人切换清单、rollback-assess、云端 freeze/export、Windows 回退导入与启动）和
  Windows 包装 `scripts/cloud-migration.cmd`；同一恢复点校验、一次性接收密钥（VM 上不放备份私钥）、fail-closed
  stable code、两条回退路径（有云端写入时绝不回到旧快照）。`scripts/test-cloud-migration-contract.sh` PASS。
  证据见 `docs/reports/public-deploy-08-migration-verification.md`。下一个开发 Task 是 `PUBLIC-DEPLOY-09`。
- 2026-12-08 `PUBLIC-DEPLOY-09` 已 `DONE`：Web API client 把 Cloudflare Access 身份过期（同源请求带
  `X-Requested-With`、`redirect: "manual"`；非 Bestar 的 401 或跨域 302）归类为 `PUBLIC_EDGE_AUTH_REQUIRED`，
  全局横幅提示"身份验证已过期 / 重新登录"；移动扫码遇到过期时入离线队列、不改库存，同步中途过期则保留未同步条目；
  公网 `Permissions-Policy` 改为 `camera=(self)`（原来会禁用摄像头）。Access 模拟 runner
  `scripts/run-public-deploy-09-access-emulator.sh` Chromium 8/8 PASS。证据见
  `docs/reports/public-deploy-09-web-mobile-access-verification.md`。下一个开发 Task 是 `PUBLIC-DEPLOY-10`。
- 2026-12-08 `PUBLIC-DEPLOY-10` 为 `CODE_COMPLETE_EXTERNAL_VERIFICATION_PENDING`：第一部分仓库工作完成——中文运维 runbook
  `docs/runbooks/cloud-oci-deployment.md`（OCI 开通清单、账号持有与交接、VM 初始化、云端启动失败排查、Access 允许名单与
  会话时长、单独演练 Tunnel 与演练盘、演练矩阵 R1–R15、72 小时与 7 天观察、切换前一日的配置切换、08 双人清单、回退、
  30 天回退期、日常运维、退回 Windows），Route B / `deploy-linux.md` / 启动排查 runbook 指向，外部门禁记录表
  `docs/reports/public-deploy-10-cloud-cutover-verification.md`；05–09 合同脚本复跑结果见该报告。第二部分 1–9 项外部门禁
  全部未执行，由授权运维按 runbook 执行。切换完成前 Windows 主机仍是唯一 writer。
- 2026-12-09 **OCI 线路挂起**：项目负责人的个人 OCI 账号注册三次失败（2026-12-08），产品决定"先把该方案挂起，
  切换回本地部署+外网可访问方案"。生产路线是办公室 Windows 主机 + Cloudflare Named Tunnel（`PUBLIC-DEPLOY-02`、`04`），
  Windows 主机继续是唯一 writer，没有切换计划。05 至 09 保持 `DONE`，成果保留；`PUBLIC-DEPLOY-10` 改为 `ON_HOLD`，
  不得开通、演练或切换。恢复需要产品重新决定并先取得可用的 OCI 账号。下一步是关闭 04、再关闭 02 的外部门禁。
- 2026-07-18 新增并确认 PARSER-PROFILE-01 至 08：失败导入正式关联手工结果，建立 deterministic workbook
  fingerprint/mapping profile；首版必须由授权人员明确批准，批准后仍逐单复核，只有连续 3 个不同 SHA 且无实质
  parser 修正的导入才进入 TRUSTED 自动解析。任何实质修正会清零当前连续证据；可信结果后续被实质修正会降回
  REVIEW_REQUIRED。API/Worker 只返回 stable code/enum/raw evidence，全部 Web 状态严格进入 en/zh-CN catalog。
- PARSER-PROFILE-01/02/03/04/05/06/07 已完成；PARSER-PROFILE-08 仓库实现和当前环境自动化已完成，状态为
  `CODE_COMPLETE_EXTERNAL_VERIFICATION_PENDING`：领域 schema、learning-case 关系、Worker bounded inspection、可解释结构指纹、
  strict declarative mapping、provenance/unknown columns，以及 inspect/draft/preview/queued replay/structured diff/
  replay artifact/DRAFT candidate API、Office mapping wizard、failed-import/manual linkage、latest-write-wins 与双语无障碍
  浏览器门禁均已通过。PARSER-PROFILE-04 post-DONE 审查发现的 stale preview/replay、manual learningCase 查询吞错、
  replay diff、inspection/accessibility/stable-code 与 runtime artifact 缺口已完成首轮 remediation；随后 targeted review
  发现的 empty-sheet 检测、lookup error focus/ARIA 与 replay raw enum 三项残余也已通过 fresh supervised remediation、
  235 项 Web unit 和完整 Docker Chromium/视觉矩阵关闭；终态双轴审查补充发现的 preview package raw enum 与
  stale preview failure action-message race 也已修复并复跑相同门禁；随后 PARSER-PROFILE-05 已交付首次拆柜完成快照、
  durable completion replay outbox、批准资格、ACTIVE + REVIEW_REQUIRED + 0/3、pause/resume/retire/fork、精确 RBAC 及
  双语治理工作区，并通过 29 个空库迁移、API/Web/Worker 全量门禁和真实工作簿 Chromium 视觉验收；随后
  PARSER-PROFILE-06 已交付 staged review boundary、服务端 material classifier、distinct-SHA 连续证据、并发幂等
  `3/3` 精确版本 TRUSTED transaction、RBAC、双语 UI 和真实浏览器 200% zoom 门禁；post-DONE remediation
  已补 exact profile 重锁、parser error 阻断、match/execute 失败审计、staged/final 不可变快照、conditional material
  classifier、完整行修正面与 SSR/hydration timeline 证据；PARSER-PROFILE-07 已交付 trusted 自动提交、built-in
  fallback、collision/drift review、commit-time trust recheck、material correction demotion、selection observability 与
  双语来源 UI，并通过真实工作簿、全 API E2E、Worker 性能和 Chromium 200% zoom 门禁。PARSER-PROFILE-08 已复跑
  full-stack、负向/RBAC/i18n/视觉/性能/清理退出门禁并新增 verification report 与双语操作 runbook；因尚未提供同一
  新客户布局的 4 组不同 SHA source + approved outcome pair 及初次批准/三次连续复核业务签字，不能标记 Done。
  该 parser Task 不再重复启动；其外部数据验收独立保留，不阻塞当前公网开发线路。
- P0 现场回归 `UNLOAD-REPORT-01` 已按业务决定 A 完成当时的仓库实现和自动化；2026-07-25
  的长单元格和底部备注回归由 `UNLOAD-REPORT-02` 完成了首轮仓库修复。但 2026-07-28
  办公室实际打印再次确认左侧白色留边消失，并发现生成报告存在目的仓缺失。02 的
  “只剩外部签字”结论已失效；产品同时明确 `0–16` 条正常报告必须保留全部合法
  目的仓槽位的可用容量并保持一 sheet/一页，不得按估算高度提前分页。
  `UNLOAD-REPORT-03` 已完成报告内容、目的仓守恒、打印几何和当前环境自动化；
  但 2026-07-29 又确认同一柜号重新生成报告会在普通文件区域追加历史文件，且报告
  与面单缺少统一的“每柜每类型唯一当前文件、失败不覆盖”约束。03 原“只等待外部
  打印”终态失效。P0 `UNLOAD-REPORT-04` 已完成当前文件替换：成功重新生成替换
  对应 current slot，文件区域最多一份当前报告和一份当前面单，历史仅保留审计；
  数据库唯一约束、repair、失败/并发守恒和 full-stack/视觉门禁均已通过。
  同日产品进一步澄清“所有单元格可用”是自适应规则，不是始终连续填 `4..19`：
  每页 `1–8` 个目的仓只用深色主行 `4/6/.../18`，`9–16` 才切换为深色+白色的
  `4..19` 纸面连续布局；17+ 按 16 分页并让每页独立选模式。P0
  `UNLOAD-REPORT-05` 已完成仓库实现、当前环境全部自动化和办公室
  Microsoft Excel/实际打印验收，状态为 `DONE`。
- Wage / Unloading Wage 既有线路已完成；2026-07-25 新增 `UNLOAD-WAGE-14`，把美转加
  `trailerNumber` 从必填改为选填，并要求空托车号仍以 persisted association/pay-container identity
  分组、CAD 360 / 组且不同空值组不碰撞。原 01/02/QA 的必填规则已被 14 supersede。
  2026-07-21 新增的 `WAGE-HOURS-01` 至 `05` 已于 2026-07-22 全部
  `DONE`，奇偶打卡计算、全 Sheet 模板格式/自适应尺寸、按员工查看完整月份、工时行可审计软删除与历史，以及
  真实 API/LibreOffice/Chromium exit gate 均已关闭。2026-07-22 后续新增的 `WAGE-HOURS-06` 也已 `DONE`：办公室工时页
  只显示 wage workbook 历史，parsed JSON/task report 保留后台审计但不显示卡片或下载。`WAGE-HOURS-07` 也已
  `DONE`：整次考勤导入采用不可变审计软删除，原始文件与全部历史证据保留，旧 URL/job 被阻断，删除后同 SHA
  可作为独立新 active import 重传。
- 2026-08-01 新增三个 P0 现场回归 Task。`FILE-UPLOAD-01` 已完成卸柜/考勤 multipart
  中文原始文件名 mojibake 修复及保留 raw evidence 的既有记录处理；`WAGE-HOURS-08`
  已创建独立脱敏模板、关闭生产供应缺口，并使用 7 月受控现场样本完成“Parse 成功但
  Generate 失败”的异步工资表闭环，用户已于 2026-08-02 明确验收通过并标记 `DONE`。
  随后单独发现的 A 列周末底色问题由新增 `WAGE-HOURS-09` 修复，当前环境门禁与用户
  专项验收也已通过，状态同为 `DONE`；
  `PUBLIC-DEPLOY-04` 修复同一 Named Tunnel public-mode stack 中公网 HTTPS 可登录但
  局域网 IP 无法登录的问题。旧 WAGE-HOURS-01 至 07 和 PUBLIC-DEPLOY-01/02 的历史
  完成证据保留，但不得用于否定这三项新回归。
- 2026-07-25 新增 POD 大功能及 `POD-00` 至 `05`。菜单固定为 `POD`；办公室人员可维护
  versioned template、选择模板填写、保存 immutable revision、打印 saved PDF 并从 archive 精确重打。
  POD-00 必须先取得一份真实/明确脱敏空白模板和 approved completed/printed example，冻结首版
  format/field/print profile；没有样本不得用自造模板开始 POD-01。全线路 strict en/zh-CN、RBAC、
  original bytes、generated file、audit、storage containment 和 Docker print visual 为硬门禁。
- 2026-07-22 新增公网访问线路 `PUBLIC-DEPLOY-01` 至 `03`；`PUBLIC-DEPLOY-01` 公网安全基线已于
  2026-07-22 MDT 完成。`PUBLIC-DEPLOY-02` 的 Cloudflare named-tunnel local-canonical 仓库实现和当前环境自动化
  也已完成，仅等待真实 domain/account、Access MFA、非公司网络和 token rotate/revoke 外部激活证据；本地 Docker
  继续是唯一 writer。产品短暂选择后又撤回 OCI 路线，`PUBLIC-DEPLOY-03` 已归档且其未完成修改已全部还原。
  （2026-12-04 产品重新批准 OCI 路线，03 解除归档并拆为 05 至 10，见本节首条。）
  任何路线都不得公开 PostgreSQL/Redis，不得 local/cloud active-active，并须保持 strict en/zh-CN。
- WEB-I18N-01 已完成现场反馈后的全量缺口审计和运行时覆盖回归；WEB-I18N-02 已修复柜号 `SMCU1225466` 暴露出的 container detail rule metadata 和 warning message 本地化缺口。
- 新增 P0 托盘规则升级 `UNLOAD-PALLET-08` 至 `10`：旧的 1.7/1.8/2.2 直接 CBM 除数将替换为“可配置托盘长宽 * 固定目的仓限高”的容量模型；默认尺寸为 `1.0m * 1.2m`，YEG1 从 `+5` 改为 `+4`，courier / Goodcang / 私人及商业地址归入 2.2m 其他目的仓，明确木箱和可判定超大件按一件一托。UNLOAD-PALLET-05 至 `07` 的默认纸箱、修正保存和 UPS 非零修复仍须保留。
- Monthly unloading summary 已修复 `2026-07` 空白导出 false-success：本地库存在 18 个已拆完口径柜子，其 recorded completion month 为 `2026-06`；页面无显式月份时会打开最新可用月份，显式空月会提示可用月份并阻止 0-row export。
- P6 standalone native scan app 已按 Android+iOS pilot route 条件通过；Android/iOS 继续作为当前活动交付范围。
- 2026-07-15 产品决定暂不交付 Windows 原生安装包。P6-MOBILE-09 至 13 已统一标记
  `Task-Status: ARCHIVED`，Windows RNW project、camera/Credential Locker、MSIX 打包和 Windows device smoke
  不再属于当前执行队列或 release blocker；既有 source boundary、readiness gate、checklist 和 handoff docs 保留供以后恢复。
- P1 async queue 已完成 API/DB/Web 垂直线；P1-QUEUE-02 已修复 BullMQ/ioredis teardown，并补 Docker concurrency regression。
- P4 print agent 仍是 Deferred / Not Activated，不是当前 pilot 必做。
- Windows 目标机部署验证和包装类型真实样本验证属于上线前验收任务。
- 默认纸箱托盘计算修复已完成；包装类型真实样本验收仍需等待业务提供 pilot workbook。
- UPS/courier destination 托数为 0 的 pilot 阻塞缺陷已在 UNLOAD-PALLET-07 修复。
- IMPORT-DELETE-01 已完成代码实现：删除导入会清理原始上传清单和关联 generated files，保留 load job / operational pallet / pay container blocker 和 deletion audit。
- 新增后台整体风格和 dashboard redesign 任务组：WEB-DASHBOARD-00 到 WEB-DASHBOARD-04。WEB-DASHBOARD-00 已完成 Manifest Control Room 设计 brief；WEB-DASHBOARD-01 已新增真实 `/api/dashboard/operations` 汇总 API，按权限裁剪 sections，API 只返回稳定 code/labelKey/enum/raw source data；WEB-DASHBOARD-02 已完成 Manifest Control Room Shell、宽屏 nav rail、operational topbar、视觉 tokens 和基础 dashboard 组件；WEB-DASHBOARD-03 已用真实 API 重做 `/` 运营中控台首页；WEB-DASHBOARD-04 已完成 dashboard QA、i18n hard gate、Docker full-stack healthcheck 和 ADMIN/OFFICE/WAREHOUSE/HR_MANAGER/WAREHOUSE_MANAGER role smoke。2026-07-23 现场反馈和代码审计确认旧 QA 只证明链接存在/URL 改变，没有证明目标页展示对应统计记录；WEB-DASHBOARD-07 已用共享 count/list predicate、typed URL filters、exact record selection、运营复核页和真实 matching/non-matching Chromium drilldown 关闭该 vertical slice；WEB-DASHBOARD-08 已用 machine-readable inventory、完整真实 PostgreSQL/Chromium 点击矩阵、五角色直接 RBAC、strict i18n/no-flash、11 张逐图视觉证据和零残留关闭最终退出门禁。2026-07-24 又确认 unloading-wage Playwright 把 `2099-06` 合成完成记录留在持久化本地库，Dashboard 自动月份直接采用最大 `completedAt`，且页眉 mount 后仍信任浏览器 wall clock；WEB-DASHBOARD-09 已完成测试隔离/精确清理、未来日期写入门禁、默认月份和 server-authoritative clock，旧 00-08 保持关闭。
- AUTH-SESSION-01 已完成：默认浏览器登录会话改为 400 天，JWT `exp`、登录响应 `expiresIn` 和 Web cookie `Max-Age` 保持一致；保留 `JWT_EXPIRES_IN_SECONDS` 覆盖、logout 清 cookie、禁用用户/权限变化后端实时校验、过期 cookie middleware 跳转和 auth/session i18n。
- 人工消库存任务组已完成：INVENTORY-ADJUST-01 到 03 已交付独立库存调整语义，未将托盘伪装成扫码 `LOADED`；Docker full-stack scan/report/audit/i18n 回归已通过。
- Product Planning Agent 标准已更新：以后每个新增需求和拆分任务都必须包含严格 i18n 管理要求，API 返回 stable code/enum/labelKey/raw data，Web 通过 locale catalog/status-label helpers 显示单语文案。
- WEB-DASHBOARD-05/06 已完成：`LifecycleDockStrip` 使用稳定七轨 responsive grid 和 lane row layout；Docker
  Chromium 已通过 en/zh-CN、light/dark、390/768/1366/1920、真实 125%/200% zoom、几何/字体/交互断言，
  并逐张浏览 44 张最终截图。
- 新增柜子/库存运营优化 WEB-OPS-06 至 09：两个页面共享可访问的柜号模糊联想；柜子索引增加创建时间和
  时间/柜号/状态六种稳定排序；库存页增加 5/10/20/50 服务端分页、同口径排序、global totals 和内容驱动高度；
  最终以不超过 36 张高信号截图完成双语、主题、RBAC、库存事务和视觉关闭门禁。
- 2026-07-20 新增 Web 企业品牌资源线路 WEB-BRAND-01 至 04；WEB-BRAND-01 已完成 canonical artwork、typed
  frozen asset map、共享 BrandLogo、favicon/16/32/Apple metadata identity、starter SVG 清理与 Docker/nginx/
  Chromium 门禁；WEB-BRAND-02 已完成 desktop rail、responsive top Shell、anonymous login、320px compact fallback
  与 Docker/Chromium 门禁；WEB-BRAND-03 已修复 semantic asset map，完成 i18n/theme/a11y/performance/network/
  CLS/visual 关闭门禁；WEB-BRAND-04 已修复 on-dark wordmark 的不透明矩形底色，同时保持原色、geometry 与 compact
  fallback，通过 256 unit、Chromium 3/3 + 5/5、10 张逐图检查、build/healthcheck。不得把
  alternate logo 强塞进业务面板，也不得在没有高分辨率 master 时伪造 192/512 PWA icon。
- 2026-07-21 新增 Work Hours 修正线路 `WAGE-HOURS-01` 至 `05`：01/02/03/04 已完成 odd first/last、even paired intervals、
  fixed lunch only once、`wage-attendance-v2`、auditable method/interval persistence，以及 `.xls` 逐格 XF/formula
  保真、特殊 Sheet/adjustment row 保护和 bounded adaptive dimensions；02 的复审门禁已补齐可靠 employee id/name
  独立匹配、name token 最短长度、BIFF date/full-date slot 验证、正数备注保护及逐 Sheet headers/target/key-style inventory，
  Docker 定向 17、Worker 181 tests 通过；03 已按稳定员工 identity 显示完整 30/31 天、API summary、localized
  method/issues 并移除全局 first-100 truncation，Web 262 tests、focused Chromium 4/4 和 6 张逐图检查通过；04 已交付
  employee-day row 软删除、JWT actor、不可变历史、reparse 不复活和新工资表排除，并通过 API 333 unit / 122 E2E、
  Worker 183、Web 262、Chromium 5/5 及最终修正 1/1；05 已以真实 API 下载、10 Sheet 全单元格 BIFF 审计、
  4 份工作簿各 22 页 Docker LibreOffice 渲染、严格 i18n/RBAC、Chromium 5/5、34 个现有/空库 migration、
  full-stack healthcheck 和精确清理关闭；06 已以 typed default-deny allowlist、Web 265 unit、Chromium 5/5、
  双语/三角色/mobile/desktop/200% zoom、SSR/DOM 零技术工件泄漏及代理下载 SHA 一致关闭，技术工件继续在
  API/数据库/storage 留存。
- 2026-07-22 新增 `WAGE-HOURS-07Attendance Import Audited Deletion.md`：整次 attendance import 采用
  import-level tombstone + immutable deletion event；`attendance.imports.delete` 仅默认授予 ADMIN/HR_MANAGER；
  active-only SHA 唯一约束、活动 job/sync worker race、防旧 URL 继续操作、删除历史和 strict en/zh-CN 均为
  Definition of Done。该 Task 已于 2026-07-23 完成全部当前环境实现、36 migration、API/Web/Worker 与真实
  Chromium 6/6 门禁，状态 `DONE`。
- Business Agent 耗时分析已生成：10 次有终态运行共 11:26:29，最近 6 个 Web 任务中位数 1:05:48；主要成本为
  重复 build/E2E、视觉矩阵/逐图检查和长上下文工具循环，不是依赖安装。完整证据见
  `docs/reports/business-agent-execution-time-analysis-2026-07-15.html`。
- `NATIVE-AUTH-01` repository、Docker 自动化、真实数据库/HTTP 和 iOS 非破坏性已认证矩阵已完成；三次 supervisor
  运行均返回 `CODE_COMPLETE_EXTERNAL_VERIFICATION_PENDING`。既有 9 个活动未关闭 Task 仍依赖真实样本、
  打印/Excel、Android/iOS 人工设备矩阵或目标部署主机；`WAGE-HOURS-07` 已于 2026-07-23 完成，并有
  5 个 Windows 原生/MSIX P6 Task 已归档。
  当前开发机新增 8 个 parser-profile 代码任务，01 至 07 已完成；04 的 post-DONE review 缺口已通过 fresh supervised
  remediation 关闭，05 的 completion snapshot/approval/governance、06 的 review/evidence/trust 与 07 的 trusted
  auto-parse/drift/fallback 门禁已通过。PARSER-PROFILE-08 的仓库与自动化门禁也已完成，只等待 4 组真实/明确脱敏
  golden pair 和业务签字；不得重跑该 parser 开发。WEB-BRAND 是用户另行批准的新线路，可使用独立 fresh Session 执行。
- 新增 Windows PowerShell 入口 `scripts\run-business-agent.cmd`。当前无 Docker 的 Windows 主机必须用 `develop`
  implementation-only 模式，只完成业务实现、不运行任何测试/构建/服务/设备检查，且监督器会拒绝 `DONE`；完整验证
  仍交给具备环境的主机。

历史执行记录（其中多数已经关闭，实际状态以本文件“当前执行队列”和完成度报告为准）：
1. P6-MOBILE-09Native Camera Module Wiring.md
   - 已归档（2026-07-15）。Android/iOS source wiring 完成记录保留；不再执行 Windows native project 验收。
2. P6-MOBILE-10Secure Token Storage.md
   - 已归档（2026-07-15）。Android/iOS secure token 完成记录保留；Windows Credential Locker 路线停止执行。
3. P6-MOBILE-11Windows iOS Native Project Hardening.md
   - 已归档（2026-07-15）。iOS generated project/Pods/workspace 完成记录保留；Windows generated project 不再执行。
4. P6-MOBILE-12Cross Platform Device Smoke Exit Gate.md
   - 已归档（2026-07-15）。Android/iOS pilot smoke 条件通过结论保留；Windows MSIX gate 不再是活动 gate。
5. P6-MOBILE-13Windows MSIX Release Completion.md
   - 已归档（2026-07-15）。`windows:check`、构建机 checklist 和 handoff docs 作为恢复资料保留；监督器会拒绝执行。
6. P1-QUEUE-01BullMQ Async Import Generation Jobs.md
   - API/DB/Web 垂直线已实现；P1-QUEUE-02 已补齐 E2E teardown 和 Docker 并发回归。
7. UNLOAD-PALLET-05Default Carton Package Type + Hide Package Selector.md
   - 已完成。默认纸箱、不显示 package selector、missing/unknown package 不再触发人工确认 warning。
8. UNLOAD-PALLET-06Destination Correction Save Regression.md
   - 已完成。note-only、actual cartons-only、actual CBM-only、manual pallets 清空恢复 calculated final pallets 均有 Web/API 回归测试。
9. UNLOAD-PALLET-07UPS Courier Destination Pallet Count Regression.md
   - 已完成。修复 UPS/PUROLATOR/PURO/P/A 等 courier/private address 导入后有箱数和体积却 calculated/final pallets 为 0 的现场回归；根因为 API summary/plan packageType key mismatch。
10. WEB-I18N-01Full Localization Gap Audit + Runtime Coverage.md
   - 已完成。重新审计 Web 全模块 i18n，补齐漏翻译、动态文案、属性文案和语言切换 E2E。
11. IMPORT-DELETE-01Cascade Storage File Cleanup.md
   - 已完成。API delete 会逐个校验 storage root containment 后删除原始文件和 generated file storage 文件，generated_files 不再作为 blocker；仅 load job、operational pallet/scan history、pay container usage 阻止删除；correction feedback 记录删除人、时间、原因、清理数量、路径和 missing-file warning。Web 确认/成功/错误文案已更新。
12. WEB-I18N-02Container Detail Rule Warning Localization.md
   - 已完成。柜子详情页 rule summary、container warnings、destination warnings/errors 已按 locale 管理，覆盖 `SMCU1225466` 暴露出的 `Rule/Basis/Rounding` 和 warning code 文案。
13. UNLOAD-WAGE-12Monthly Unloading Summary Blank Export Regression.md
   - 已完成。API 返回 available months metadata，0-row export 返回 `UNLOADING_SUMMARY_NO_ROWS_FOR_MONTH` 且不新增 generated_file；Web 默认页回退到最新可用完成月份，显式空月显示可用月份提示并禁用导出；worker 0-row 写出也返回 ERROR 且不生成 xlsx。
14. WEB-DASHBOARD-00Back Office Visual Direction.md
   - 已完成。新增 Manifest Control Room 设计 brief，固化 PC 后台视觉方向、Dock Lane Strip signature、dashboard 信息架构、API contract governance、i18n hard gate 和 WEB-DASHBOARD-01 至 04 任务拆分；本阶段不改运行时业务代码。
15. WEB-DASHBOARD-01Operations Dashboard Data API.md
   - 已完成。新增受登录保护的 `GET /api/dashboard/operations`，从现有 DB 表实时聚合 health、work queue、container lifecycle、inventory、load jobs、exceptions、monthly summary、wage/attendance 和 recent activity；按用户权限裁剪 sections 并返回 `hiddenSections`；API response 不返回本地化 UI 文案。
16. WEB-DASHBOARD-02Shell Visual System Redesign.md
   - 已完成。新增 Manifest Control Room 全局 tokens、desktop 左侧 nav rail、mobile 横向导航、operational topbar、当前用户/角色/语言/登录退出/健康状态区域、当前路由 active state，以及 `DashboardPanel`、`MetricTile`、`StatusPill`、`ProgressBar`、`DockLaneStrip`、`PressureBar`、`ExceptionList` 基础组件；新增 Shell/dashboard i18n 和 focused render/helper tests。
17. WEB-DASHBOARD-03Operations Dashboard UI.md
   - 已完成。`/` 首页改为调用真实 `GET /api/dashboard/operations` 的运营中控台，覆盖 Ops Header、range/month URL filters、Work Queue、lifecycle Dock Lane Strip、Inventory Pressure、Active Load Jobs、Exceptions、Monthly Summary/Wage queues、Role-aware shortcuts 和 Recent Activity；新增 dashboard labelKey/status/i18n helpers、API client test、flow tests 和 component render tests。
18. WEB-DASHBOARD-04Dashboard QA I18n Regression.md
   - 已完成。补 dashboard Playwright smoke，覆盖 ADMIN/OFFICE/WAREHOUSE/HR_MANAGER/WAREHOUSE_MANAGER 权限裁剪、English -> 中文 -> refresh -> English、桌面 1366/1920 和 mobile 390 宽度无页面级横向溢出；更新 core/auth/locale E2E 对新首页的断言；i18n unit gate 新增 API dashboard labelKey catalog 覆盖；Docker full-stack 重建后 `/api/dashboard/operations` 经 nginx 可用。
19. AUTH-SESSION-01Persistent Browser Login Session.md
   - 已完成。默认 `JWT_EXPIRES_IN_SECONDS` 改为 `34560000` 秒（400 天），API JWT `exp`、登录响应 `expiresIn` 和 Web `bestar_auth_token` cookie `Max-Age` 同口径；Web middleware 会对过期/畸形 cookie 清理并跳转登录；API guard 继续每次从数据库加载当前用户、active 状态、角色和权限；登录错误和 session 文案已进入 i18n catalog；runbook 已记录默认值、环境变量覆盖、浏览器 cookie 上限和安全取舍。
20. NATIVE-UX-00Native Warehouse Console Visual Direction.md
   - 已完成。固化 Loading Bay Dispatch Console 视觉方向：登录后以 Bay Board 为首屏主体验，技术配置/设备/权限详情仅进 Settings/Diagnostics；明确 high-visibility token、任务行信息密度、native i18n hard gate、启动性能预算及 NATIVE-UX-01 至 04 实施边界。本阶段未修改运行时代码、扫描交易、离线队列、权限或库存规则。
21. NATIVE-UX-01App Shell Navigation and Native I18n Foundation.md
   - 已完成。native app 新增 session 驱动的 Login/Load Jobs/Scan/Settings 界面状态，恢复有效会话后进入装车任务；服务器地址、连接测试、语言和设备标识已移入 Settings，常用页面不再展示 API/role/permission/QR 技术信息。新增 en/zh-CN catalog、stable API code 映射、locale 持久化、catalog parity 与 navigation 测试；不改变 API、JWT、扫描、离线队列或权限业务规则。
22. NATIVE-UX-02Load Job Bay Board Redesign.md
   - 已完成。登录后首屏改为 Loading Bay Dispatch Console 的 Bay Board；真实 API load jobs 按 in-progress、canScan、scheduled departure、createdAt/id 稳定排序，支持目的仓/装车单/月台/车辆搜索。任务行固定显示目的仓、装车单、月台/车辆、已装/计划、剩余和可扫码状态；使用 `FlatList` windowing 并在刷新失败时保留上次成功数据。新增 100 条任务稳定排序、搜索和原 API route 回归测试。
23. NATIVE-UX-03Scan Workspace Visual Simplification.md
   - 已完成。扫描工作台默认只呈现任务身份、后端进度、托盘标签输入/扫码枪 Enter、原生相机和固定高度结果反馈；最近扫描显示柜号、目的仓、托盘号与后端进度。月台修改、完成装车和主管覆盖改为按需展开的次级操作；离线队列默认只显示待同步数量，手动同步按需展开。保留真实 scan API、offline queue、duplicate/invalid/closed/override 规则和原 loadJobId。
24. NATIVE-UX-04Startup Performance and Cross Platform UX Exit Gate.md
   - 部分完成。已增加只记录 elapsed duration 的 `process-start`、`first-shell`、`session-resolved`、`load-jobs-ready` 开发期性能标记；启动时设置/device ID/locale 并行，session 决定 shell 后才读取离线队列；Android release clean build 已通过，并修复 AsyncStorage Codegen JNI 目录缺失的 CMake 构建阻塞。2026-07-11 Android MI 8 SE 与 iPhone 15 Pro 的 Release 均已安装启动，但尚未诚实记录同机五次冷启动中位数、双语页面与扫码回归；Windows 仍缺 RNW project/MSIX/设备 smoke，任务不得标记完成。
25. NATIVE-UX-05System Adaptive Color Theme.md
   - 部分完成。Native React 内容已改为 light/dark 语义 token 和缓存样式工厂，`useColorScheme` 运行中变化会刷新 UI 与 StatusBar，不读取 storage、不重置 screen/session/loadJobId/输入或队列。Android 改为 DayNight 启动画面与 chrome，并集中配置状态栏/导航栏/Force Dark 防护；新增 resolver 与 token parity unit tests。Android Release build、lint 和 45 个 unit tests 已通过；MI 8 SE Release 深色 Login 已真机验证。该机型对按钮内在宽度的多词文本发生像素裁剪，已让按钮文本占满父按钮宽度并在同机验证 `Sign in`、`Open settings` 完整显示。MIUI 拒绝 shell 浅色模式切换，iOS/Windows 系统切换、scanner chrome 与高对比实机项仍未验证，任务不得标记完整完成。

26. WEB-I18N-04Restore Explicit Localization Runtime Contract.md
   - 已完成。新增唯一的强类型 `createTranslator(locale).t(key)` 契约，并由 `useI18n()` 向 Client Components 暴露相同 `t`；开发/测试会拒绝缺失中文，生产返回本地化通用回退且记录诊断。root metadata、404/error、OfficeShell/nav/language/theme、登录、管理权限错误、Dashboard 和其共享组件均已显式翻译；移除遗留 document walker，未恢复 `MutationObserver`。Web lint/typecheck、186 项 unit tests、Docker production build 和 nginx 中文 SSR smoke 已通过。业务模块全量迁移和完整 SSR/hydration/role/theme gate 已分别由 WEB-I18N-05/06 完成。

27. WEB-I18N-05Migrate All Web Modules to Explicit Localization.md
   - 已完成。Import、Container、Inventory/Reports、Load Jobs、Web mobile scan、Work Hours、Unloading Wage/Summary、Admin/Settings 和全局可见文案均改为显式 Server/Client translator；status/reason/generated file/destination type/permission/settings metadata 由 stable code/key 映射，未知 API 错误只显示本地化通用提示。`i18n.test.ts` 加入全 app/components translator 及 legacy helper 门禁、catalog parity 和中文泄漏扫描，users/roles 强制动态 SSR 避免缓存错误权限或旧 locale。2026-07-11 Web lint、typecheck、186 项 unit tests、`git diff --check`、Docker production build、健康检查及真实 ADMIN 中文 SSR smoke（roles/settings）已通过。完整无 JS/hydration/route/role/theme matrix 已由 WEB-I18N-06 完成；宿主机 build 仍受缺失 `lightningcss.darwin-x64.node` 可选原生依赖阻断，Docker Linux production build 已通过。

28. WEB-I18N-06Full Localization No Flash Regression Gate.md
   - 已完成。移除 source-string 反向翻译和 DOM 后处理路径；AST 门禁直接拒绝原始 `<th>File</th>`、`placeholder="Select reason"`、`setError("Save failed")`，只接受显式 `t(...)`，并对具名 `MessageKey` 组件边界及 `data-i18n-ignore` 技术诊断做窄范围豁免。删除全局 loading boundary，使 no-JS SSR 直接输出完整内容而非用 opacity/body hidden 回避首帧。Docker full-stack Playwright 在 desktop/mobile 覆盖登录和 17 条主业务路由的 en/zh-CN no-JS SSR、中文首帧/hydration、Light/Dark 持久化与 client navigation；无 hydration mismatch、console warning 或 MutationObserver 循环。真实本地 ADMIN/OFFICE/WAREHOUSE/HR_MANAGER/WAREHOUSE_MANAGER role smoke 通过，未创建/重置账号。Web lint/typecheck、186 项 unit tests、`git diff --check`、Docker production build/health 通过；宿主机直接 build 仍仅受缺失 `lightningcss.darwin-x64.node` 可选依赖阻断。

29. AGENT-AUTONOMY-01Business Agent Non Interactive Execution.md
   - 已完成并于 2026-07-12 加强。旧版 `approval_policy = "never"` + `:workspace` 只禁止提问但没有授予 Docker socket 等能力；canonical/installed profile 与 launcher 现固定 `danger-full-access`、`never` approval 和仓库 root。完整 Task 统一使用 `scripts/run-business-agent.sh task '<task-file>'`：结构化 schema 允许内部 `CONTINUE`，监督器会自动 resume 同一 Task，并拒绝错误 Task ID、格式错误、伪终态进度文本和失败进程；只接受 `DONE`、`CODE_COMPLETE_EXTERNAL_VERIFICATION_PENDING` 或有效 `BLOCKED`。新增单仓库互斥锁、20-turn 默认 guardrail、gitignored JSONL/state artifacts 和 fake-Codex 离线回归；直接 prompt、原始 `exec` 与手工 `resume` 已拒绝。profile capability、Docker socket、execpolicy 和监督状态机 smoke 均通过。
30. UNLOAD-INVENTORY-01Unloaded Container Pallet Inventory Synchronization.md
   - 已完成。新增共享 `ContainerPalletInventorySyncService`、container/destination/pallet row lock 与统一 pallet ID/QR builder；办公室 `UNLOADED` 状态更新、container detail 拆柜工资完成和 pay container 完成均在同一事务先按每个目的仓 `finalPallets` 对账 Pallet rows，再写完成状态/审计。安全 PLANNED/LABEL_PRINTED 托盘保留 identity/history，缺少记录补建并写 CREATED event，安全 surplus 写 CANCELLED event；loading/loaded/adjusted/exception surplus 以稳定冲突码整体拒绝。库存保留历史 `totalPallets`，新增 `activeTotalPallets`，Web Dashboard/containers/inventory report 改用 active total。2026-07-12 API typecheck、25 unit suites / 174 tests、15 E2E suites / 92 tests、scoped API ESLint、Web typecheck/186 unit tests、Docker Web lint/production build 和 authenticated nginx API smoke 均通过；Docker smoke 仅读取现有记录，未修改业务数据。

31. DOCKER-DEV-01Cleanup Host Jest Install and Enforce Docker Only Workflow.md
   - 已完成。新增固定 allowlist 的 `scripts/cleanup-host-dev-dependencies.sh`，在 dry-run 中记录 path/realpath/type/size/mtime，`--apply` 只删除 root、API、Web 三个仓库内 host `node_modules`，不会触及 `storage/`、`.git`、样例、数据库备份或 Docker volumes。宿主三路径现均为 absent，`.env`、业务 Agent 文件和 shell startup 中没有持久 `NODE_ENV`、`QUEUE_ENABLED`、`JEST_*` 覆盖，原有 Jest/ts-jest、lockfile 和 E2E setup 保留。为避免 Docker Desktop 重叠 bind mount 把依赖重新写回 host，API/Web/worker 改为在 build 时复制源码，运行时仅 bind-mount真实 `storage/`；当时的依赖 named volumes 已由 DOCKER-CACHE-01 后续替换为镜像内冻结依赖层。2026-07-12 Docker full stack/health、API Jest target unit（4）、Web lint/typecheck/186 unit、worker 112 pytest（232.13s）、Prisma migrate status、execpolicy allow/deny smoke 与 `git diff --check` 均通过。

32. DOCKER-CACHE-01Docker Dependency Layer and Startup Cache Optimization.md
   - 已完成。API/Web/Worker/E2E Dockerfile 先复制依赖清单并用 frozen lockfile 安装，再复制源码；pnpm/uv BuildKit cache mount 与固定 pnpm 版本已加入，Compose 移除会遮蔽 image 的 Node、`.next`、`.venv` dependency volumes。API/Web 运行时直接迁移/启动已构建产物，worker 不再启动时同步依赖，nginx 在 upstream recreate 后自动刷新。新增 `scripts/verify-docker-cache-contract.sh`，静态契约、源码只变缓存复用、manifest/lock 变更失效探针均通过；热构建由基线 147.56 秒降至 5.88 秒。Docker full stack health、API 220、Web 188、Worker 124 tests、Prisma 22 migrations、Playwright CLI、PostgreSQL/storage 持久化均通过；完整证据见 `docs/reports/docker-cache-verification-2026-07-13.md`。

当前执行队列（2026-08-01 MDT 复核）：

### A00. 2026-08-01 新增 P0 现场修复线路

严格按以下顺序执行，每个 Task 使用一个 fresh supervisor Session：

1. `FILE-UPLOAD-01Unicode Original Filename Integrity Regression.md` — `DONE`
   - 卸柜 `.xlsx` 与考勤 `.xls` 共用严格 multipart filename codec；正确 UTF-8 中文名
     在 API/DB/Web 全链路一致，raw transport evidence、canonical display name 和
     storage-safe basename 分离。`samples/attendance_test/` 是用户提供的7月现场真实
     打卡记录样本，必须只读用于原始红灯；不得在日志、截图、报告或 handoff 暴露
     员工姓名/打卡信息。
2. `WAGE-HOURS-08Parsed Attendance Wage Workbook Generation Regression.md` —
   `DONE`
   - 已从结构合同创建独立、确定性、无历史业务值的 tracked legacy BIFF 模板；API/Worker
     默认值、镜像只读供应、build/startup preflight 和 clean tracked context regression
     已关闭 ignored `samples/` 导致的 `WAGE_TEMPLATE_MISSING`。真实 7 月 UI/异步下载、
     BIFF/LibreOffice、隐私、cleanup 和全量 Docker 门禁均通过；用户于 2026-08-02
     明确确认本 Task 验收通过。后续周末底色细节已拆为 09，不重开或重跑 08。
3. `WAGE-HOURS-09Column A Weekend Highlight Regression.md` —
   `DONE`
   - 已按实际日期仅为 `SAT` / `SUN` 选择获批周末 XF，加入保存后 fail-closed validator
     和跨月份语义 BIFF 门禁。Docker Worker/API/Web、真实 Chromium、cleanup/privacy、
     LibreOffice 视觉与全部 Sheet machine audit 已通过；模板/SHA/XF 数不变。用户于
     2026-08-02 明确确认专项验收通过，本 Task 已关闭。
4. `PUBLIC-DEPLOY-04Public Domain and LAN IP Login Coexistence Regression.md` — `CODE COMPLETE / EXTERNAL VERIFICATION PENDING`
   - 同一 single-writer stack 已支持批准公网 HTTPS origin 和显式批准 LAN HTTP origin。
     request-aware Cookie、exact Origin、trusted ingress、独立 listener、spoof protection、
     双入口 Chromium、Tunnel outage/恢复与 LAN host publication 停用时 public 登录自动化
     已通过；API 429 unit/131 E2E、Web 285 unit/build、Worker 247、39 migrations、合同、
     healthcheck 和零残留门禁已关闭。只剩真实公网域名 + 真实仓库 LAN IP 隐私窗口、
     Cookie/RBAC/refresh/logout 与现场故障矩阵。

FILE-UPLOAD-01、WAGE-HOURS-08 和 WAGE-HOURS-09 均已 `DONE`，不得重跑。PUBLIC-DEPLOY-04
仓库工作与当前环境自动化已关闭；不得启动另一开发 Task 代替其真实公网/LAN 外部门禁。
所有活动 Task 都要求 strict `en` / `zh-CN`、稳定 code、SSR/hydration no-flash、Docker-only
验证、失败安全 cleanup 和专项 verification report。

### A0. 2026-07-25 至 2026-07-28 新增开发线路

严格按以下顺序，每个 Task 使用一个 fresh supervisor Session：

1. `UNLOAD-WAGE-14Optional Trailer Number for US-to-Canada Transfer.md` — `DONE`
   - 美转加托车号改为选填；必须同时修改 API、两个 Web flow、月结/汇总 fallback、
     i18n 和隔离 E2E。空托车号不再阻止完成/结算，持久化 paid-unit identity 保证
     不同空托车号组不碰撞；Docker 全量门禁和 desktop/mobile 浏览器退出门禁已关闭。
2. `UNLOAD-REPORT-02Adaptive Cell Height and Printed Notes Regression.md` —
   `SUPERSEDED_BY_UNLOAD_REPORT_03`
   - 02 的自适应行高和 Standards 历史证据继续保留，但 2026-07-28 外部验收发现
     左侧打印留边、目的仓完整性和 height-based early pagination 回归，原终态已
     失效。不得重跑 02 或直接补签字。
3. `UNLOAD-REPORT-03Print Margin and Destination Preservation Regression.md` —
   `SUPERSEDED_BY_UNLOAD_REPORT_04_AND_05`
   - 保存后 `N/O/P` 逐条守恒、16 槽纸面顺序、0–16 单页、17+ 容量分页、
     fail-closed、旧成功文件保护、strict i18n 及 Docker
     full-stack/package/PDF/PNG 已完成。20 张 generated pages 左侧 whitespace
     均为 22.225mm，与模板 delta 0mm；但 2026-07-29 发现成功重生成会追加普通
     文件记录；随后又确认 8 条工件错误占用了白色追加行，不能先补打印签字或
     标记 Done。
4. `UNLOAD-REPORT-04Current Report and Label Replacement Regression.md` — `DONE`
   - 同一柜号每个业务文件类型最多一个 current：成功重生成替换当前拆柜报告或
     当前托盘面单，失败/并发/重试不覆盖旧成功文件；普通文件区域固定两个槽位，
     历史/失败/技术工件不显示但继续审计。必须包含数据库唯一约束、既有重复数据
     repair、storage staging、BullMQ/full-stack、strict i18n/no-flash 已通过。
     04 未修改 Excel row layout；验证报告见
     `docs/reports/unload-report-04-current-artifact-replacement-verification.md`。
     既有生产重复 current 的清理固定使用默认 dry-run 的
     `repair:current-generated-files` 和
     `docs/runbooks/current-generated-artifact-production-repair.md`，不得手工删库或
     删除 storage 文件。
5. `UNLOAD-REPORT-05Adaptive Primary and White Cell Layout.md` —
   `DONE`
   - 每页 1–8 条只填深色主行，白色追加行保持空白；9–16 条才切换扩展布局并按
     `4..19` 纸面顺序填充。17+ 按 16 分页，每页独立选模式。Worker/API/Web、
     `8/9/16/17/24/25/32/33` physical-row/style/守恒/current download、
     package/PDF/PNG、strict i18n、healthcheck 和办公室 Microsoft Excel、
     Print to PDF、实际打印外部门禁均已通过。验证报告见
     `docs/reports/unload-report-05-adaptive-primary-white-layout-verification.md`。
6. `POD-00Real Template Contract and Worker Proof.md` — `ARCHIVED`（2026-12-10 被 `AMZ-POD-01` 至 `07` 取代；下方 POD-01 至 05 同样已归档）
   - 只有业务提供真实/明确脱敏 blank template、matching approved completed/printed
     example、字段和打印规则后才执行。不得用 synthetic template 冒充真实 Phase 0。
7. `POD-01Versioned Template Registry API RBAC and Audit.md` — `BLOCKED BY POD-00`
8. `POD-02Template Management Web Workspace.md` — `BLOCKED BY POD-01`
9. `POD-03Document Revision Generation Archive API.md` — `BLOCKED BY POD-02`
10. `POD-04Composer Print and Archive Web Workflow.md` — `BLOCKED BY POD-03`
11. `POD-05Full Stack I18n Print Archive Exit Gate.md` — `BLOCKED BY POD-04`

（已归档，仅作历史）POD 线路不得跳过 00，也不得把 01-05 合并进同一 Session。所有新增 UI/API 均以
strict `en` / `zh-CN`、stable code/labelKey、权限、审计、original/generated bytes
留存和失败安全 cleanup 为 release gate。

### A. 既有开发机任务终态（不得作为下一任务）

1. `WEB-DASHBOARD-09Future Month Contamination and Clock Integrity Regression.md` — `DONE`
   - 已确认 host/API/Web container 当前时间均为 2026-07-24；2099 直接来自
     `apps/web/e2e/unloading-wage.spec.ts` 的硬编码月份/完成时间及缺失 teardown，遗留
     `PC-TRAILER-TR-E2E-*` pay-container 后又被 Dashboard `defaultMonth()` 作为全库最大
     `completedAt` 采用。
   - 已交付共用 server clock/future-date policy、Edmonton 月份边界、两个完成入口五分钟容差与
     无副作用拒绝、future-date operations review、Dashboard/summary/wage 数据库上限谓词及
     server baseline + monotonic 页眉时钟。
   - 唯一 2099 fixture 经多重 provenance 证明后精确清理，非 fixture 指纹不变；工资 E2E
     改用专用历史月、唯一前缀、Playwright finally + shell trap、故意失败探针和残留审计。
     真实 Chromium 成功组 2/2、六张原分辨率逐图检查及 fixture/账号/storage 零残留均通过。
2. `WEB-DASHBOARD-07Dashboard Drilldown Navigation and Target Filters.md` — `DONE`
   - 已统一 Dashboard aggregate count 与目标列表 predicate，为 imports、containers、inventory、load jobs、
     exceptions、monthly/wage/attendance 和 recent activity 交付 typed drilldown、server-side URL filters、
     exact record selection、RBAC 与 strict en/zh-CN；Docker API/Web/Worker、Chromium 5/5、healthcheck 和精确
     清理均通过。
3. `WEB-DASHBOARD-08Dashboard Drilldown Full Stack I18n Visual Exit Gate.md` — `DONE`
   - Machine-readable click-surface inventory、真实 PostgreSQL aggregate/record/open-all 矩阵、
     ADMIN 与四业务角色直接 RBAC、strict en/zh-CN/no-flash、11 张逐图视觉证据、Docker 全量检查、
     Chromium 11/11、healthcheck 和精确清理均通过；Dashboard 现场导航回归已完全退出。

`WAGE-HOURS-07Attendance Import Audited Deletion.md` 已达到 `DONE`，不得重跑。WAGE-HOURS-08
的工资表生成闭环和 WAGE-HOURS-09 的 A 列周末底色修复均已由用户验收并达到 `DONE`。
外部样本、设备、打印/Excel、目标主机和
PUBLIC-DEPLOY-02/04 项继续按各自新 gate 处理。

公网访问新线路按以下顺序执行：

1. `PUBLIC-DEPLOY-01Public Internet Security Baseline.md` — `DONE`
   - 已交付 public mode fail-closed、可撤销 secure HttpOnly browser session、CSRF/Origin、Redis rate limit、trusted
     proxy、安全 headers/health/error 脱敏、审计、严格 en/zh-CN、provider-neutral Compose/network contract 及迁移。
     Docker API 350 unit/125 E2E、Web 266 unit/build、Worker 183 tests、Chromium 业务/角色/尺寸矩阵、35 个迁移和
     公网运行时/危险配置拒绝门禁均通过；未创建任何云资源。
2. `PUBLIC-DEPLOY-02Cloudflare Tunnel Local Canonical Pilot.md` — `CODE COMPLETE / EXTERNAL ACTIVATION PENDING`
   - 已交付 pinned named-tunnel profile、secret-file/fail-closed/network contract、nginx no-store 与稳定 413、50 MB
     应用上传门禁、双语浏览器错误、start/stop/status/rotate/revoke runbook、备份与三类故障演练。API 351 unit/125
     E2E、Web 267 unit/build、Worker 183 tests、18 项相关 Chromium、35 migrations、健康检查、备份/恢复 dry-run
     和 Cloudflare 正负向契约均通过；named tunnel + Access 只连 nginx，本地 PostgreSQL + `storage/` 继续是唯一 writer。
     公司 Internet/主机故障时远程不可用；旧自动化只证明 LAN health/非 public-mode 基线，
     当前真实 LAN IP 登录回归由 PUBLIC-DEPLOY-04 接管。真实 domain/account、Access deny-by-default + MFA、
     非公司网络、public cache/upload/download 和 token rotate/revoke 脱敏证据仍是外部门禁。
3. `PUBLIC-DEPLOY-03OCI Always Free ARM64 Cloud Canonical Profile.md` — `SUPERSEDED BY PUBLIC-DEPLOY-05 TO 10`
   - 2026-07-22 曾归档，2026-12-04 产品重新批准并移除归档标记。本文件保留为整条 OCI 线路的需求合同，
     不直接执行；由 05 至 10 拆分实现，10 达到 `DONE` 时本线路关闭。2026-12-09 整条线路挂起（见 10）。
4. `PUBLIC-DEPLOY-04Public Domain and LAN IP Login Coexistence Regression.md` — `CODE COMPLETE / EXTERNAL VERIFICATION PENDING`
   - 不重启 01/02；受信双 ingress、request-aware Cookie、exact public/LAN Origin、
     Chromium/outage/恢复、LAN host publication 停用时 public 可用性和 single-writer
     contract 已完成。仅等待真实域名与真实 LAN IP 的现场隐私窗口和故障矩阵。
     Published Route 改为 `http://nginx:8080` 是当前 Windows 生产路线的必要修正（也是 OCI 线路恢复后的切换前置）。
     OCI 线路挂起期间，04 的 Windows LAN 入口门禁全部有效。
5. `PUBLIC-DEPLOY-05Cloud Single-Host Compose Profile.md` — `DONE`（2026-12-04）
   - 云端 overlay：只保留 public listener，`LAN_BROWSER_ENABLED=false`，无非 loopback 主机端口；必填变量缺失即失败
     （杜绝 `P1000` 类事故）；PostgreSQL 和 `storage/` 位于 `${BESTAR_DATA_ROOT}`；资源上限、日志轮转、合同脚本。
6. `PUBLIC-DEPLOY-06ARM64 Image and Document Artifact Parity.md` — `DONE`（2026-12-04；VM 原生复跑属于 10）
   - 同一 Dockerfile 支持 `linux/arm64`；报告、面单（150×100 mm、二维码 25 mm）、工资表、HTML 任务报告、托盘结果的
     amd64/arm64 比对脚本，只依赖 Git 跟踪的输入，可在 VM 上原样复跑。
7. `PUBLIC-DEPLOY-07Linux Cloud Host Operations and Off-Provider Backup.md` — `DONE`（2026-12-08；真实异地目标与首次真实备份属于 10）
   - Linux 版启动/更新脚本（对齐 `update-production.ps1`）、systemd 自启动、同一恢复点的加密异地备份、
     隔离恢复演练、监控告警；不制造负载规避闲置回收。
8. `PUBLIC-DEPLOY-08Single-Writer Migration and Cutover Tooling.md` — `DONE`（2026-12-08；真实 Windows dry-run 与正式切换属于 10）
   - 默认 dry-run 的迁移工具（Windows 侧经 Git Bash）、离线队列清零、先停 Windows `cloudflared` 的双人核对清单、
     fail-closed 负向用例和两条回退路径。
9. `PUBLIC-DEPLOY-09Web Mobile Scan Through Cloudflare Access.md` — `DONE`（2026-12-08；真机与真实 Access 验证属于 10）
   - 区分 Access 身份过期与网络不可用；过期时扫码入离线队列、不改库存、提示重新登录；strict en/zh-CN。
10. `PUBLIC-DEPLOY-10OCI Provisioning Rehearsal and Cutover Exit Gate.md` — `ON HOLD`（2026-12-09 挂起：个人 OCI 账号注册失败；挂起前为 `CODE COMPLETE / EXTERNAL VERIFICATION PENDING`，仓库部分已完成）
   - 挂起期间不得执行，也不得开通 OCI、演练或切换；恢复需要产品重新决定并取得可用的 OCI 账号。
   - 中文云端运维 runbook、OCI 开通、VM 原生工件比对、异地备份、演练、观察期（含 7 天内存占比记录）、正式切换和 30 天回退期；
     外部门禁未全部关闭前只能返回 `CODE_COMPLETE_EXTERNAL_VERIFICATION_PENDING`。

不得在同一 Session 连续执行这些 Task。不得把 02 和 03 部署成两个可写环境；若从 02 迁移到 03，必须冻结写入、
同步 PostgreSQL 与 `storage/` 的同一恢复点、验证 hash/count，并停用或只读旧 local stack。03 本身不直接执行，
由 05 至 10 实现；02 的真实 domain、Cloudflare account/Access 和外网验证保留为 external gate，云端切换后由 10 移交。

WAGE-HOURS-01 至 09 均已达到 `DONE`：

1. `WAGE-HOURS-01Attendance Punch Parity Calculation Contract.md` — `DONE`
2. `WAGE-HOURS-02Multi-Sheet Wage Workbook Formatting.md` — `DONE`
3. `WAGE-HOURS-03Employee Monthly Attendance Review UI.md` — `DONE`
4. `WAGE-HOURS-04Attendance Row Audited Deletion and History.md` — `DONE`
5. `WAGE-HOURS-05Full Stack Workbook Visual Exit Gate.md` — `DONE`
6. `WAGE-HOURS-06Office Wage File Download Visibility.md` — `DONE`
7. `WAGE-HOURS-07Attendance Import Audited Deletion.md` — `DONE`
8. `WAGE-HOURS-08Parsed Attendance Wage Workbook Generation Regression.md` —
   `DONE`
9. `WAGE-HOURS-09Column A Weekend Highlight Regression.md` —
   `DONE`

九项均已分别完成并不得重跑。08 已交付确定性脱敏模板、
只读镜像供应、clean tracked checkout preflight、真实 7 月 full-stack/BIFF/LibreOffice
门禁并通过用户验收；09 已把周末样式改为按实际日期判定，补齐语义 BIFF/视觉门禁，
并于 2026-08-02 通过用户专项验收。
07 保持 strict `en` / `zh-CN`、真实 API 工件审计和
Docker-only 门禁；整次考勤导入删除是留存原始 `.xls` 和审计证据的软删除，不得套用卸柜 import 的物理
storage cleanup。

`WEB-DASHBOARD-06` 已通过并用同一证据关闭 `WEB-DASHBOARD-05`；`WEB-OPS-01` 已完成具名 2048px
workspace、全路由迁移和 Docker Chromium 宽屏/窄屏/200% zoom 门禁；`WEB-OPS-02` 已完成柜子详情
destination-first DOM/视觉顺序与权限/交互/双语视觉回归；`WEB-OPS-03` 已完成 canonical `/inventory`、
指定柜子/目的仓人工消库存、跨标签后端刷新、RBAC 和全宽度视觉回归；`WEB-OPS-04` 已完成隔离动态运营时钟、
单 timer、formatter cache、hidden/narrow pause 与 CDP/heap 评估；`WEB-OPS-05` 已完成 01-04 的最终 i18n、
视觉、RBAC、库存事务与性能关闭门禁；`WEB-OPS-06` 已完成共享 database-backed 柜号联想、独立权限边界、
稳定 identity 与可访问 combobox；`WEB-OPS-07` 已完成独立柜子索引 contract、持久化创建时间、全部柜子口径与
createdAt/containerNo/status 六种稳定排序；`WEB-OPS-08` 已完成库存服务端分页、同口径排序、全局 totals、跨页
selection 与自适应工作区；`WEB-OPS-09` 已完成 06-08 的 i18n、accessibility、RBAC、库存事务和视觉关闭门禁。
`NATIVE-AUTH-01` 的 repository、Docker 自动化、真实 PostgreSQL/HTTP 和 iOS 非破坏性已认证矩阵也已完成；
三次 supervisor 运行均合法停在 `CODE_COMPLETE_EXTERNAL_VERIFICATION_PENDING`。不要第四次启动
`NATIVE-AUTH-01`，也不要重复 WEB-OPS 关闭任务。

WEB-BRAND-01/02/03/04 已全部达到 Done，不得重跑；本企业品牌线路没有剩余开发 Task。01 已规范
`images/logs` typo、共享 semantic logo contract 与 favicon/touch identity；02 已接入 desktop rail、
tablet/mobile top Shell 和 anonymous login；03 以 10 张高信号截图关闭 en/zh-CN、light/dark/system、
320-2560px、125%/200% zoom、a11y、asset request 和无 CLS 门禁；04 去除了左上角 on-dark wordmark 的黑色矩形
底块，并保留 320px 原生透明 compact mark。本线路未修改 API、数据库、Native 或 Excel/PDF/label 模板，也未伪造
192/512 PWA icon。

已完成开发、只剩外部数据验收的 parser-profile 线路如下，不得重跑 01 至 08 的仓库开发：

1. `PARSER-PROFILE-01Learning Case Linkage and Domain Schema.md`
2. `PARSER-PROFILE-02Deterministic Workbook Fingerprint and Mapping Engine.md`
3. `PARSER-PROFILE-03Learning Case Preview Replay and Candidate APIs.md`
4. `PARSER-PROFILE-04Office Mapping Wizard and Failed Import Flow.md`
5. `PARSER-PROFILE-05Completion Snapshot Approval and Profile Governance.md`
6. `PARSER-PROFILE-06Review Mode Evidence and Three Acceptance Trust Gate.md`
7. `PARSER-PROFILE-07Trusted Auto Parse Drift and Fallback Integration.md`
8. `PARSER-PROFILE-08Golden Sample Full Stack I18n Exit Gate.md`

01 至 07 可先使用现有真实 fixtures 完成通用实现和自动化；08 要让一个新客户布局真实进入 TRUSTED，至少需要
4 份不同 SHA 的 source + approved outcome pair（1 份建立/批准，后续 3 份连续无实质修正证据）。
`PARSER-PROFILE-01` 已完成 schema/migration、正式 learning-case/manual-result 关联、RBAC、审计、并发约束和
import deletion blocker；`PARSER-PROFILE-02` 已完成 bounded inspection、结构指纹、strict mapping/provenance、
真实 fixture equivalence、性能与安全门禁；`PARSER-PROFILE-03` 已完成 inspect/draft/preview/replay/diff/artifact/
DRAFT candidate API、revision/idempotency/storage/RBAC/i18n 门禁；`PARSER-PROFILE-04` 已完成 Office wizard、
failed-import/manual linkage、revision/latest-write-wins、业务 replay diff、inspection/accessibility、stable-code/i18n 与
runtime artifact 收口；targeted review 的 empty-sheet、lookup error focus/ARIA 与 replay raw enum 残余已完成 focused
remediation 和 Docker Web/Chromium 门禁；`PARSER-PROFILE-05` 已完成统一 completion snapshot/outbox、固定 completion replay、approval eligibility、
ACTIVE + REVIEW_REQUIRED + 0/3、pause/resume/retire/fork、RBAC、i18n 和 Docker/Chromium 门禁；
`PARSER-PROFILE-06` 已完成 staged review、服务端 material diff、接受/修正/拒绝审计、distinct-SHA `1/3..3/3`、
并发幂等和精确版本 TRUSTED 晋升，并通过真实工作簿 API 与 Chromium 双语/主题/mobile/真实 200% zoom 门禁。
`PARSER-PROFILE-07` 已完成 trusted automatic commit、built-in/no-match fallback、collision/drift review、queued trust
recheck、material correction demotion、bounded selection observability、性能预算与双语来源 UI，并通过完整 Docker
回归和真实浏览器门禁。`PARSER-PROFILE-08` 已完成当前环境 full-stack/i18n/视觉/性能/清理自动化和运维/验证文档，
但缺少 4 组真实/明确脱敏 golden pair 与初次批准、三次连续无实质修正复核签字，保持
`CODE_COMPLETE_EXTERNAL_VERIFICATION_PENDING`；不得再次启动 parser Task，也不得一次把多个 WEB-BRAND Task 放入同一 Session。

### B. 获得真实数据、打印环境或 Android/iOS 设备后

1. `UNLOAD-PALLET-04Packaging Type Pilot Verification + Correction.md`
   - 仅在业务提供真实/脱敏私人、商业或其他目的仓 workbook 后执行，验证默认纸箱、明确木箱、可靠件数、
     超大件和混合货型；不得用 synthetic fixture 冒充 pilot 数据。
2. `UNLOAD-PALLET-10Pallet Policy Full Stack Artifact and I18n Regression.md` 外部关闭项
   - 仓库代码和自动化已经完成，不要重复执行全量开发。复用 04 的真实样本，并在目标打印机/PDA 上完成
     150mm x 100mm、25mm QR 实测和扫码签字后更新为 Done。
3. `NATIVE-AUTH-01Revocable Persistent Native Session.md` Android/iOS 外部证据
   - iOS 只剩人工双语视觉，以及会清除当前 session 的 online/offline logout、管理员 revoke、账号 inactive；
     Android Release 仍需 App/设备重启、到期 refresh、离线、logout、revoke、inactive 和双语矩阵。
   - 这些是设备验收，不是新的代码开发。按 `docs/reports/native-auth-01-revocable-session-verification.md` 记录证据；
     设备、一次性账号或人工点击条件不齐时不要再次启动 supervisor。

Android/iOS 的 theme、header、冷启动和双语扫码证据可以与上述设备矩阵一起采集，但 `NATIVE-UX-04/05/06`
当前只要求 Android/iOS 结论。按以下顺序补证据，不再等待 Windows MSIX：

5. `NATIVE-UX-05System Adaptive Color Theme.md`
   - 合并采集 Android/iOS light/dark、运行中切换、native chrome/scanner 和 locale x theme 证据。
6. `NATIVE-UX-06Android App Header Title Clipping Regression.md`
   - 关闭 Android en/zh-CN、font scale 1.0/1.3/2.0、小屏标题无裁切，并保留 iOS 共享布局对照。
7. `NATIVE-UX-04Startup Performance and Cross Platform UX Exit Gate.md`
   - 合并 Android/iOS release 冷启动中位数、双语页面、无障碍与核心扫码证据。
8. `CROSS-UX-QA-01Persistent Session Theme Locale Regression.md`
   - 在 NATIVE-AUTH-01 与 NATIVE-UX-04/05/06 的 Android/iOS 证据齐全后，执行最终 Web + Android/iOS
     session/theme/locale/header 组合回归。

### C. 已归档：Windows 原生安装包 / MSIX

- `P6-MOBILE-09`、`P6-MOBILE-10`、`P6-MOBILE-11`、`P6-MOBILE-12`、`P6-MOBILE-13` 均已标记
  `Task-Status: ARCHIVED`。监督器会在创建 Session 前以 exit code 78 拒绝执行。
- 归档包括 Windows RNW generated project、Windows camera decoder、Credential Locker、Windows theme/high contrast、
  MSIX build/sign/install 和 Windows device smoke。Android/iOS 已完成成果不受影响。
- 不得通过复制、改名或直接 prompt 绕过归档。恢复时必须先获得产品明确批准，再移除五个 Task 的归档标记，
  恢复 NATIVE-AUTH/UX/CROSS 的 Windows 验收范围，并同步更新本索引和完成度报告。

### D. 上线前最后执行

9. `P5-PILOT-01Windows Target Deployment Verification.md`
    - 在目标 Windows 11 主机完成 Docker full stack、生产 secrets、真实账号、真实 Excel、报告/标签打印、
      PDA/扫码枪、备份恢复、告警/SIEM schedule 和业务签字。该任务必须最后关闭。

Pilot 前必须验收：
1. `UNLOAD-REPORT-04` + `UNLOAD-REPORT-05`：04 保证普通文件区域每柜最多一份
   当前拆柜报告和一份当前托盘面单，成功重生成替换对应 slot，失败/并发/重试保留
   旧 current；05 保证每页 `1–8` 条只使用深色主行、`9–16` 条才按纸面顺序启用
   白色追加行，17+ 按 16 分页。两者共同继承 03 的逐项守恒、一 sheet/一张 A4、
   左侧打印白边和 Standards，并通过 Windows/Microsoft Excel Print Preview、
   Print to PDF 和实际纸张打印。
2. `UNLOAD-PALLET-04` / `UNLOAD-PALLET-10`：真实业务 workbook、目标打印机实体尺寸和 PDA/扫码枪签字。
3. `NATIVE-AUTH-01` / `NATIVE-UX-04/05/06` / `CROSS-UX-QA-01`：Android/iOS 可撤销长会话、
   启动性能、secure store、session/theme/locale/header/device smoke。Windows 原生/MSIX 已归档，不是当前 pilot gate。
4. `P5-PILOT-01`：目标 Windows 11 主机的 full stack、secrets、账号、真实业务、备份恢复和告警验收。

Deferred，按现场反馈再执行：
1. P4-PRINT-03Local Print Agent Decision + Prototype.md
   - 只有 PDF/manual printing 在 pilot 中不稳定时执行。

不需要新开任务的项目：
- Account/RBAC：完成。
- Unloading wage 既有线路：完成；2026-07-25 的托车号可选变更只执行新
  `UNLOAD-WAGE-14`，不得重跑旧 01-13。
- Temporary unloader directory：完成。
- Monthly unloading summary：完成；UNLOAD-WAGE-12 已修复空白导出回归。
- Container unloaded / delivered-to-destination status split：完成。
- Detailed pallet calculation rules：UNLOAD-PALLET-08/09/10 已完成唯一可配置 policy、托盘底面积乘固定限高、YEG1 `+4`、OTHER 分类、木箱/可靠超大件按件数、不可变结果快照、真实结构生成物、库存/重复扫码和 Docker Chromium 双语四档 viewport 关闭门禁；默认纸箱、隐藏 package selector、destination correction 保存和 UPS 非零修复均保留。外部仍待真实木箱/超大件/混合/商业地址 pilot fixture 与目标打印机签字。
- API generated Prisma lint ignore：完成。
- Monitoring / SIEM export / backup-disk alerts：完成到本地生产可落地范围。
- P1 async queue teardown + Docker concurrency regression：完成。
- DOCKER-DEV-01：完成；开发依赖、检查和构建统一走 Docker Compose，宿主 root/API/Web `node_modules` 已清理。
- DOCKER-CACHE-01：完成；依赖和 production build 固化到镜像分层，运行时不再安装/构建，源码与 manifest 缓存契约已自动验证。
- Android/iOS native scan app pilot route：条件通过。
- Windows 原生安装包/MSIX：已归档；P6-MOBILE-09 至 13 的历史实现和 handoff 资料保留，但不属于当前 pilot 前验收项。
- WEB-DASHBOARD-00 至 09 的设计、API、Shell、首页、i18n/视觉、精确 drilldown、全点击退出矩阵及日期/时钟完整性回归均已完成；这些 Task 不得重复启动。
- 持久化登录：完成；AUTH-SESSION-01 已关闭，默认 400 天长会话并保留后端实时账号/权限校验。
- 柜子库存人工消库存：完成；INVENTORY-ADJUST-01 至 03 已覆盖 API/RBAC/audit/统计、Web/i18n 与 Docker full-stack regression。
- Web 企业 logo：WEB-BRAND-01 资源 contract/browser identity、WEB-BRAND-02 Shell/login placement、
  WEB-BRAND-03 strict i18n/theme/a11y/performance/visual exit gate 与 WEB-BRAND-04 transparent Shell wordmark
  regression 已全部完成。

给业务开发 agent 的建议执行顺序：
1. **2026-12-09 OCI 线路挂起**，生产使用本地部署 + 外网访问（Windows 主机 + Cloudflare Named Tunnel）。
   下一步是外部操作：先由运维把 Published Route 改为 `http://nginx:8080` 并关闭 `PUBLIC-DEPLOY-04` 的公网/LAN 外部门禁，
   再关闭 `PUBLIC-DEPLOY-02` 剩余的 Access + MFA 等外部门禁。Agent 只在运维提供脱敏证据后更新记录，不重跑开发。
   OCI 线路（05 至 09 `DONE`，10 `ON_HOLD`）不得继续，`docs/runbooks/cloud-oci-deployment.md` 只在线路恢复后使用。
   以下是挂起前的历史说明：
   云端报告模板已由 07 解决（`compose.cloud.yml` 使用 Git 跟踪的模板）。
   以下时区说明是 06 之前的背景：
   开始 06 前先做一次全局时区诊断：新 `node:22-bookworm-slim`（Node 22.23.5，tzdata 2026e）把 `America/Edmonton`
   冬季算作 UTC-6，已使 API 月边界单测失败、Web 出现 hydration #418（证据见 PUBLIC-DEPLOY-05 报告 §7）。
   2026-12-04 项目负责人确认：阿尔伯塔省不再调时钟、永久使用 MDT，2026 年 11 月后 UTC-6 是正确的；
   过时的是 tzdata `2026a` 镜像和按冬季 MST 写的测试期望。
   `PUBLIC-DEPLOY-04Public Domain and LAN IP Login Coexistence Regression.md` 的真实公网/LAN 外部门禁由运维并行关闭，
   不得用 05 至 10 代替它；Published Route 改为 `http://nginx:8080` 是当前 Windows 生产路线的必要修正。
   FILE-UPLOAD-01、WAGE-HOURS-08 和 WAGE-HOURS-09 均已验收完成且不得重跑。
   **2026-12-04 起项目只使用 Claude Code**：在 macOS 开发机上用 `/bestar-task <Task>` 执行，每个 Task 一个新会话，
   终态、Docker-only 验证和 `HANDOFF.md` 规则不变（见 `CLAUDE.md` 第 2 节）。以下 Codex supervisor 说明仅作历史保留：
   macOS/Linux 使用 `scripts/run-business-agent.sh task '<task-file>'`，
   Windows PowerShell 使用 `scripts\run-business-agent.cmd install` 后再执行
   `scripts\run-business-agent.cmd develop "<task-file>"`。当前 Windows 主机没有 Docker，`develop` 只允许完成实现，
   禁止运行测试、构建、migration、服务、浏览器、模拟器或设备检查，并且只能以
   `CODE_COMPLETE_EXTERNAL_VERIFICATION_PENDING` 结束；完整验证须交给另一台具备环境的主机。不要使用直接 prompt、
   原始 `exec`、手工 `resume`、桌面版 Codex 或旧权限会话绕过监督器。
2. `FILE-UPLOAD-01`、WAGE-HOURS-08 和 WAGE-HOURS-09 均为 `DONE`；PUBLIC-DEPLOY-04
   为 `CODE COMPLETE / EXTERNAL VERIFICATION PENDING`。后续工作均不得把现场
   员工数据、cookie、token、真实域名/IP 或 secret 写入报告和 handoff。
3. `UNLOAD-WAGE-14Optional Trailer Number for US-to-Canada Transfer.md` 已完成；
   美转加托车号已在 API、Worker、Web、i18n、结算与汇总链路真正改为选填，不得恢复旧必填规则。
4. `UNLOAD-REPORT-04Current Report and Label Replacement Regression.md` 已完成；
   报告/面单统一 current contract、数据库唯一约束、staging/失败守恒、repair、
   并发/BullMQ、strict i18n 和 full-stack 浏览器门禁不得回归。
5. `UNLOAD-REPORT-05Adaptive Primary and White Cell Layout.md` 已完成仓库实现、
   当前环境全部自动化和办公室 Windows/Microsoft Excel、Print Preview、Print to
   PDF、目标打印机实际纸张验收，状态为 `DONE`；不得重启该 Task，也不得使用旧
   `report-8` 证据替换 05 新 current 工件。
6. （2026-12-10 已归档，改为执行 `AMZ-POD-01` 至 `07`）POD 开发开始前，业务先提供 blank template、matching approved completed/printed
   example、字段清单和打印规则；输入齐全后严格执行 POD-00 -> 01 -> 02 -> 03 -> 04 -> 05，
   每项一个 fresh Session。没有真实/明确脱敏输入时不要启动 POD-00，更不能跳到 POD-01。
7. `WEB-DASHBOARD-09` 已达到 `DONE`，不得重跑。后续工资 E2E 必须使用
   `scripts/run-web-dashboard-09-e2e.sh`，不得直接运行旧 spec 绕过 cleanup supervisor；
   精确清理工具不得扩展为按未来年份广泛删除业务记录。
8. `PUBLIC-DEPLOY-01` 已达到 `DONE`；`PUBLIC-DEPLOY-02` 旧仓库实现不得重启，但其
   “public mode 下 LAN login healthy”验收已被现场回归推翻，必须由 PUBLIC-DEPLOY-04
   关闭后再继续 02 的剩余外部安全验收。不得以恢复/删除 Access 代替 04。
9. **2026-12-09 OCI 线路挂起，10 为 `ON_HOLD`，下面的外部门禁全部暂停。** `PUBLIC-DEPLOY-03` 已于 2026-12-04 解除归档并由 `PUBLIC-DEPLOY-05` 至 `10` 取代。`PUBLIC-DEPLOY-05`、`06`、`07`、`08`、`09` 已 `DONE`，
   `PUBLIC-DEPLOY-10` 为 `CODE_COMPLETE_EXTERNAL_VERIFICATION_PENDING`（2026-12-08），只剩外部门禁（隐私审批、开通、VM 原生验证、
   异地备份、演练、观察期、切换、切换后验收、30 天回退期）。不得直接执行 03，不得在切换前让云端接受真实业务写入。
10. `WAGE-HOURS-01/02/03/04/05/06/07/08/09` 已关闭，不得重跑。最终 workbook visual gate 的 BIFF/LibreOffice/Chromium
   证据保存在 gitignored `test-results/wage-hours-05/`，办公室文件可见性证据保存在
   gitignored `test-results/wage-hours-06/`，整次导入删除证据保存在 gitignored
   `test-results/wage-hours-07/`。
11. WEB-BRAND-01/02/03/04 已达到 DONE，不得重跑；后续品牌需求必须另立 Task，不得在本线路继续扩大到
   PWA 192/512 icon、Native 或 Excel/PDF/label branding。
12. `WEB-DASHBOARD-00` 至 `09` 与 `WEB-OPS-01/02/03/04/05/06/07/08/09` 均保持关闭，
   不重复启动；后续日期完整性需求必须另立 Task。
13. PARSER-PROFILE-01 至 07 已完成，08 已完成仓库实现和当前环境自动化，只等 4 组真实/明确脱敏 golden pair 与业务签字；
   不得重跑 parser 开发，或在首版批准后跳过 3 个 distinct-SHA 连续复核门槛。该外部 gate 不阻塞
   PUBLIC-DEPLOY 外部激活或其他已批准线路。
   `NATIVE-AUTH-01` 已连续三次合法返回 external pending，不要第四次重复运行；设备项只按现有报告人工补证据。
14. PUBLIC-DEPLOY 之外的既有 Task 仍由外部条件决定：有真实/脱敏包装 workbook 时执行 `UNLOAD-PALLET-04`；只有
   iOS/Android 设备时完成 NATIVE-AUTH/UX 外部证据；有目标部署主机且其他活动 gate 已关闭时执行 `P5-PILOT-01`。
15. Android/iOS release 实机可采集主题、标题、冷启动和双语扫码证据，并按 B-5 至 B-8 关闭活动 Native gate；
   不等待或启动 Windows App。
16. 真实/脱敏业务 workbook 到位后执行 `UNLOAD-PALLET-04`；复用同一数据和目标打印机/PDA关闭
   `UNLOAD-PALLET-10` 的外部签字。08/09/10 代码任务均已完成，不要重复建立规则或重新跑开发任务。
17. P6-MOBILE-09 至 13 已归档，任何主机都不得执行。恢复需要产品批准、移除归档标记、恢复关联验收范围并同步索引/报告。
18. 所有上述外部打印、真实样本、POD exit gate 和 Android/iOS 设备 gate 结束后，最后执行 `P5-PILOT-01`。目标主机是
    办公室 Windows 主机（OCI 线路 2026-12-09 已挂起）；只有 OCI 线路恢复并完成切换后，才改为云端 VM。
19. `UNLOAD-INVENTORY-02`、`UNLOAD-WAGE-13`、`UNLOAD-PALLET-09`、`DOCKER-CACHE-01` 已完成，不得重复执行。

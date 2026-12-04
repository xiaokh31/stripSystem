# 执行 PUBLIC-DEPLOY-06：ARM64 Image and Document Artifact Parity

## 优先级与执行状态

- 优先级：P1。
- Task-Status: DONE（2026-12-04，证据见 `docs/reports/public-deploy-06-arm64-artifact-parity.md`；VM 原生复跑属于 `PUBLIC-DEPLOY-10`）
- 前置任务：`PUBLIC-DEPLOY-05Cloud Single-Host Compose Profile.md` 已 `DONE`。
- 只执行本 Task。达到终态后更新本文件、任务索引、完成度报告、专项验证报告和 `HANDOFF.md`。

## 背景与产品决定

- OCI A1 是 `linux/arm64`，开发机是 Intel Mac（`x86_64`）。目前所有镜像只在 amd64 上构建和验证过。
- 报告、面单和工资表是交给仓库和办公室的实物文件。ARM 上"镜像能 build"不等于"生成结果一样"：
  字体、Cairo/Pango、WeasyPrint、openpyxl、pandas、qrcode 和 BIFF 写入在不同架构上都可能有差异。
- 产品要求：切换前必须证明 ARM64 上生成的工件与 amd64 一致或差异可解释、可接受；最终还要在 VM 上
  原生运行同一套比对（由 `PUBLIC-DEPLOY-10` 执行）。

## 必须读取与使用

- `AGENTS.md`、`HANDOFF.md`、`CONTEXT.md`
- `prompts/agents/business-logic-agent.md`
- `.codex/skills/bestar-handoff/SKILL.md`
- `.codex/skills/docker-local-deploy/SKILL.md`
- `.codex/skills/unloading-report-generator/SKILL.md`
- `.codex/skills/pallet-label-generator/SKILL.md`
- `.codex/skills/qa-regression/SKILL.md`
- `prompts/tasks/PUBLIC-DEPLOY-03OCI Always Free ARM64 Cloud Canonical Profile.md`（"ARM64 and multi-platform image contract" 一节）
- `prompts/tasks/PUBLIC-DEPLOY-05Cloud Single-Host Compose Profile.md` 及其专项报告
- `docs/product/07-free-cloud-deployment-plan.md`
- `docs/reports/docker-cache-verification-2026-07-13.md`、`scripts/verify-docker-cache-contract.sh`
- `infra/docker/*.Dockerfile`、`.dockerignore`
- 现有工件校验：`scripts/verify-unload-report-0*.sh`、`scripts/render-*-visual.sh`、
  `scripts/audit-wage-workbooks.py`、`apps/web/e2e/report-package-inspector.py`、
  `apps/worker-python/tests/fixtures/generate_*_visual_workbooks.py`
- 需要时：`anthropic-skills:xlsx`（Task 中写作 `document-skills:xlsx`）

## 实现要求

### 1. 多平台镜像

- `api`、`web`、`worker-python` 的生产镜像能为 `linux/arm64` 构建并运行；开发机继续使用 amd64。
  用同一份 Dockerfile 和 buildx 多平台构建，不复制出第二套 Dockerfile。
- 所有 base image（`node:22-bookworm-slim`、`ghcr.io/astral-sh/uv:python3.12-bookworm-slim`、
  `postgres:17-alpine`、`redis:7-alpine`、`nginx:1.27-alpine`、已 pin digest 的 cloudflared）都要确认存在
  ARM64 variant。若要 pin digest，pin 的必须是多平台 index digest，不能是单一 amd64 manifest。
- 不从宿主拷贝 amd64 的二进制、venv、`node_modules` 或构建产物；`api.Dockerfile` 从 uv 镜像复制
  Python 的做法要确认在 arm64 上取到的是 arm64 文件。
- 保留 frozen pnpm/uv lockfile 和 DOCKER-CACHE-01 的分层缓存合同，不靠升级业务依赖解决平台问题。
- 新增结构化架构检查：运行中的容器 `uname -m` 为 `aarch64`，镜像 platform 为 `linux/arm64`。

### 2. 工件比对工具

- 新增可在 Mac（QEMU）和 VM（原生 ARM）上运行的同一个脚本，建议 `scripts/verify-arm64-artifact-parity.sh`：
  在 amd64 和 arm64 镜像中用**同一批输入**生成工件，输出机器可读的比对结果和稳定的失败 code。
- 输入必须来自 Git 跟踪的确定性 fixture 或生成器（例如 `generate_*_visual_workbooks.py`、已跟踪的
  脱敏工资模板）。VM 上的 clean checkout 没有 `samples/`，比对不得依赖未跟踪的真实样本。
  在 Mac 上额外用本机真实样本做的比对只能写汇总结论，不得在报告中出现员工姓名、打卡明细或客户信息。
- 至少比对：
  1. 拆柜报告 Excel：单元格值、合并区域、样式、行高列宽、打印区域和页面设置（规范化后比较）。
  2. 面单 PDF：页面尺寸严格 150 mm × 100 mm；二维码物理尺寸 25 mm × 25 mm；二维码 payload 解码后完全一致；
     文本内容一致；栅格化后像素差异在写明的阈值内（中文字形必须正常显示，不得出现方块或缺字）。
  3. 工资表 workbook（BIFF）：沿用 `audit-wage-workbooks.py` 的语义审计，两个架构结果一致。
  4. HTML 任务报告和 parsed JSON：规范化后完全一致（时间戳、随机 ID 等字段要列明并排除）。
  5. 托盘计算结果：同一输入的托盘数、目的仓分配完全一致。
- 时间相关字段统一使用业务时区 America/Edmonton，排除项必须在脚本中显式列出，不能用宽泛的 ignore。

### 3. 性能与资源记录

- 记录 QEMU 下 arm64 的构建耗时、启动耗时和一次完整生成的耗时及内存峰值。QEMU 数值不代表真实 A1 性能，
  只用于发现异常；真实数值由 10 在 VM 上测量。

## Strict i18n 硬门禁

1. 本 Task 不新增用户可见文案。若修复平台问题时触及任何 Web 可见状态，必须同时写入 `en.ts` 和 `zh.ts`。
2. 工件中的中英文内容（报告表头、面单文字、工资表）在两个架构上必须完全一致，不得因字体回退而缺字。
3. 比对脚本的输出是运维 CLI，可以使用英文 stable code，不进入业务 UI。

## 必须新增/更新的测试

- `scripts/verify-arm64-artifact-parity.sh`：正向（两个架构一致）以及负向自检，至少包括：
  人为篡改一个单元格值、把 PDF 页面尺寸改为非 150×100、改动二维码 payload，脚本都必须失败并给出对应 code。
- 架构检查：在 arm64 容器内断言 `uname -m`；在 amd64 构建中断言没有混入 arm64 产物，反之亦然。
- 全部现有 worker、API、Web 测试在 amd64 上继续通过；worker 单测在 arm64（QEMU）上至少运行
  parser、pallets、reports、labels、wage 相关子集并通过（全量太慢时如实说明范围）。

## Docker-only 验证

```bash
C="docker compose -f infra/docker/compose.local.yml"

# amd64 回归
$C up -d --build api web worker-python
$C exec -T api pnpm --filter api test --runInBand
$C exec -T web pnpm --filter web test
$C exec -T worker-python uv run pytest
scripts/verify-docker-cache-contract.sh

# arm64（QEMU）构建、运行与比对；具体 buildx 命令按实现写进报告
scripts/verify-arm64-artifact-parity.sh
```

只使用 Docker/buildx，不在宿主安装 Python、Node 依赖或字体。

## 验收标准

1. `api`、`web`、`worker-python` 能构建 `linux/arm64` 镜像并在 arm64 容器中启动、通过健康检查；
   所有第三方镜像确认有 arm64 variant。
2. 同一份 Dockerfile 同时支持 amd64 和 arm64；amd64 的开发循环、缓存合同和全部测试不回归。
3. 比对脚本在 QEMU arm64 上对报告、面单、二维码、工资表、HTML 任务报告和托盘结果全部通过；
   排除字段显式列出，阈值有理由。
4. 负向自检全部按预期失败。
5. 比对脚本只依赖 Git 跟踪的输入，可以在 VM 的 clean checkout 上原样运行。
6. 专项报告 `docs/reports/public-deploy-06-arm64-artifact-parity.md`（加入 `.gitignore` 白名单）记录
   镜像 digest、架构证据、比对结果、QEMU 耗时和内存，不含真实业务数据。

## 非目标

- 不在 VM 上原生运行比对（10 负责），不开通 OCI。
- 不修改报告、面单、工资表的业务规则或模板；发现的平台差异只能通过修正镜像环境（字体、系统库版本等）解决。
- 不修改原生扫码 App。

## 终态规则

- QEMU 比对和全部回归通过后返回 `DONE`。VM 上的原生比对属于 10 的外部门禁，不阻止本 Task 关闭。
- 若某个依赖确实没有 arm64 版本且无法替换，返回 `BLOCKED`，写清依赖名、版本和可选替代方案。
- 下一个 Task：`PUBLIC-DEPLOY-07Linux Cloud Host Operations and Off-Provider Backup.md`（不在本 Session 启动）。

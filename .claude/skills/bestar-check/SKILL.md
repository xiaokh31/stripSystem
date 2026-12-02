---
name: bestar-check
description: Rebuild the Docker services affected by the current diff and run the matching lint, typecheck and tests inside containers for the Bestar stripSystem repo. Use after code edits under apps/, or when the user says 跑测试 / 验证 / 检查一下 / run checks.
argument-hint: "[可选：api | web | worker | mobile | all | e2e <spec>]"
---

# Docker 内验证

范围参数：`$ARGUMENTS`（为空时根据 diff 自动判断）。

所有命令都在仓库根目录运行，统一写作 `docker compose -f infra/docker/compose.local.yml`（下文简写为 `$C`）。
宿主机禁止运行 `pnpm`、`npm`、`npx`、`jest`、`next`、`prisma`、`uv`。

## 1. 判断范围

运行 `git status --short` 和 `git diff --name-only HEAD`（未跟踪文件也算），把改动路径映射到服务：

| 改动路径 | 服务 | 检查 |
| --- | --- | --- |
| `apps/api/**`、`apps/api/prisma/**` | `api` | lint、typecheck、`test --runInBand`；改了 controller、权限或 schema 时加 `test:e2e` |
| `apps/web/**` | `web` | lint、typecheck、test；改了页面或交互时加相关的 Playwright spec |
| `apps/worker-python/**` | `worker-python` | `uv run pytest`，可以先只跑相关的测试文件 |
| `apps/mobile-scan-app/**` | `mobile-scan-app`（`checks` profile） | typecheck、test |
| `infra/**`、`scripts/**` | 视脚本而定 | 运行该脚本对应的 `scripts/verify-*` 或 `scripts/test-*`，或 `scripts/healthcheck.sh` |
| 只改了文档 | 无 | 只运行 `git diff --check` |

## 2. 重建（源码在镜像里，不重建就测的是旧代码）

```bash
$C ps                                    # 确认全栈已经在运行
$C up -d --build <api|web|worker-python> # 只重建受影响的服务，可以一次写多个
```

## 3. 运行

```bash
$C exec -T api pnpm --filter api lint
$C exec -T api pnpm --filter api typecheck
$C exec -T api pnpm --filter api test --runInBand
$C exec -T api pnpm --filter api test:e2e

$C exec -T web pnpm --filter web lint
$C exec -T web pnpm --filter web typecheck
$C exec -T web pnpm --filter web test

$C exec -T worker-python uv run pytest [tests/unit/test_xxx.py -q]

$C --profile checks build mobile-scan-app
$C --profile checks run --rm -T mobile-scan-app pnpm --filter mobile-scan-app typecheck
$C --profile checks run --rm -T mobile-scan-app pnpm --filter mobile-scan-app test

# 浏览器 E2E：需要用户事先在自己的 shell 中 export E2E_ADMIN_EMAIL 和 E2E_ADMIN_PASSWORD
$C --profile e2e build e2e-web
$C --profile e2e run --rm -T e2e-web <spec>.spec.ts --project=chromium
```

Schema 改动后，在容器内运行 `docs/runbooks/database-migrations.md` 中的 `prisma migrate diff ... --exit-code`
检查漂移（宿主机写法要加上 `$C exec -T api` 前缀）。

## 4. 注意

- `api` 的 lint 带 `--fix`，修正只发生在容器内。lint 指出的问题要用 Edit 改回源码。
- 测试相关的环境变量（`NODE_ENV=test`、`QUEUE_ENABLED=false`）只能作用于单个测试进程，不得写进 `.env`。
- 不运行 `prisma migrate reset`、`db push`、`down -v`，也不删除 `storage/`。
- 命令失败时，先区分是代码问题还是环境问题（容器没起、端口冲突、镜像过期），再决定修代码还是修环境。

## 输出

用表格列出：命令、结果（通过 / 失败 / 未运行）、关键数字（suite 和 test 数量）。没运行的写明原因。最后附上 `git diff --check` 的结果。

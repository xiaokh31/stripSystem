# WEB-OPS-11 左侧菜单收起与展开 — 验证报告

- Task：`prompts/tasks/WEB-OPS-11Collapsible Office Sidebar.md`
- 日期：2026-12-11（America/Edmonton）
- 终态：`DONE`，没有外部验收项

## 1. Cookie 与渲染规则

| 项 | 规则 |
| --- | --- |
| 名称和取值 | `bestar_sidebar` = `expanded` 或 `collapsed`；缺失或非法值按 `expanded` |
| 属性 | `Path=/; Max-Age=31536000; SameSite=Lax`，HTTPS 下加 `Secure`（与 `bestar_theme` 一致） |
| 首屏 | `app/layout.tsx` 读 cookie → `OfficeShellFrame` 输出 `data-sidebar`，首个 HTML 就是正确宽度 |
| 切换 | 先更新界面，再写 cookie；不刷新页面，不请求 API |
| 宽度 | 一个 CSS 变量 `--office-sidebar-width`（16rem / 4rem）同时决定侧栏宽度和内容区左边距 |
| 动画 | 180ms；`prefers-reduced-motion: reduce` 时关闭 |

没有改 API、数据库、权限、路由；没有新增 npm 依赖，`package.json` 和 lockfile 无变化。

## 2. 验收标准

| AC | 结果 | 证据 |
| --- | --- | --- |
| 1 切换与宽度同步 | 通过 | E2E 量侧栏宽度和内容区 `padding-left`：256 / 64px（1366 切换，1920 矩阵） |
| 2 状态保持 | 通过 | 刷新、换页、新浏览器 context 保持；cookie 有效期超过 300 天；清除后回到展开 |
| 3 首屏无闪动 | 通过 | 禁用 JavaScript 的 context：HTML 含 `data-sidebar="collapsed"`，宽度 64px |
| 4 收起时导航可用 | 通过 | 逐个悬停并点击管理员可见的全部入口：tooltip 为本地化名称，`aria-current="page"` 唯一；键盘聚焦也出现 tooltip |
| 5 按钮可访问性 | 通过 | 见第 3 节 |
| 6 权限过滤不变 | 通过 | ADMIN、OFFICE 在两种状态下入口一致；unit 固定 ADMIN / OFFICE / WAREHOUSE_OPERATOR 的入口 |
| 7 窄屏不变 | 通过 | 390、768：无侧栏、无按钮，左边距为 0，即使 cookie 是 `collapsed` |
| 8 主题与语言 | 通过 | 截图矩阵已人工查看，无混语、溢出或看不清的图标 |
| 9 减少动画 | 通过 | `emulateMedia({ reducedMotion: "reduce" })` 下无过渡 |
| 10 现有 shell E2E | 通过 | 见第 5 节 |
| 11 无新依赖 | 通过 | unit 固定依赖清单，lockfile 无 diff |

规则 9：`/containers`、`/pod`、`/pod/new`、`/work-hours` 在 1366 下两种状态都没有页面级横向溢出；
`web-ops-layout.spec.ts`（2048px 工作区合同）通过。

## 3. 可访问性检查

- 切换按钮是 `<button>`，`aria-controls="office-sidebar-nav"`，`aria-expanded` 随状态变化；可访问名称为
  "Collapse menu / Expand menu"、"收起菜单 / 展开菜单"。Enter 和 Space 可操作，有琥珀色焦点框。
- 收起时菜单文字只是视觉隐藏，链接仍有可访问名称。tooltip 为 `aria-hidden`，避免重复朗读；Escape 可关闭。
- 图标 `aria-hidden="true"`，`stroke="currentColor"`。

## 4. 截图清单

目录 `test-results/web-ops-11/`（git 忽略；下一次 Playwright 运行会清空它，需要时重跑 spec），共 26 张：

- `inventory-{en,zh-CN}-{light,dark}-{1366,1920}-{expanded,collapsed}.png`（16 张）
- `workspace-{containers,pod,pod-new,work-hours}-{expanded,collapsed}.png`（8 张）
- `dashboard-en-light-{390,768}-top-nav.png`（2 张）

看图发现并已修复：1366×768 展开时，新按钮占用高度，把最后一项"管理"截掉一半。收紧侧栏的垂直留白后 12 项完整显示，
并加了 E2E 断言。更矮的窗口里导航区照旧可以滚动。

## 5. 实际运行的测试（Docker，重建 `web`、`e2e-web`）

| 命令 | 结果 |
| --- | --- |
| web lint / typecheck | 通过 / 通过 |
| web test | 332/332 |
| `office-sidebar-collapse.spec.ts` | 1/1 |
| `brand-shell.spec.ts` | 2/2 |
| `core-pages.spec.ts` | 9/9 |
| `locale-switch.spec.ts` | 1/1（在最后一次留白微调之前运行） |
| `web-ops-layout.spec.ts` | 1/1（在最后一次留白微调之前运行） |
| `scripts/healthcheck.sh` | 通过 |

红灯：unit 在实现前因模块不存在而失败（TS2307）。Playwright 没有在旧镜像上单独跑过红灯。

更新的既有断言：

- `tests/shell-brand-integration.test.ts`：`BrandLogo` 从 2 处变 3 处，收起状态多一个紧凑标志，同一时刻只显示一个。
- `tests/i18n.test.ts`：`office-nav-icons.tsx` 加入 translator 豁免，它只有 `aria-hidden` 的 SVG，没有文案。

## 6. 已知限制

- `web-ops-exit-gate.spec.ts` 没有运行：它在仪表盘步骤的 selector 已过时，WEB-OPS-10 已记录，与本 Task 无关。
- 同一浏览器的多个标签页不会实时同步，另一个标签页刷新后才生效。

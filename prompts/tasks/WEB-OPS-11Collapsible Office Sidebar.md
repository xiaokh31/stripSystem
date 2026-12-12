# 执行 WEB-OPS-11：Collapsible Office Sidebar

Task-Status: DONE

> 2026-12-11 完成：桌面侧栏可收起成 64px 图标栏，状态存 cookie `bestar_sidebar`，服务端首屏即按状态渲染。只改 Web，
> 无新依赖。报告：`docs/reports/web-ops-11-collapsible-sidebar-verification.md`。

## 优先级与前置任务

- 优先级：P2 办公室界面可用性（已提出需求，2026-12-11）。
- 前置任务：没有业务依赖。为了避免两个会话同时修改 `en.ts` / `zh.ts` 并在同一个工作区重建 `web` 镜像，必须等
  `FILE-UPLOAD-03` 达到终态后再执行。与 `WEB-OPS-10` 互不依赖，两者先后都可以，但不要同时执行。
- 后续任务：无。不得自动开始其他 Task。

## 必须读取与使用

- `AGENTS.md`、`CONTEXT.md`、`prompts/agents/business-logic-agent.md`
- `.codex/skills/nextjs-pwa-ui/SKILL.md`、`.codex/skills/frontend-design/SKILL.md`、`.codex/skills/qa-regression/SKILL.md`
- `prompts/tasks/WEB-OPS-01Wide 2048 Office Workspace.md`（工作区宽度规则）
- `prompts/tasks/WEB-THEME-01Office Web Light Dark System Theme.md`（主题 cookie 与 SSR 无闪烁做法）
- `prompts/tasks/WEB-BRAND-*.md` 中与侧栏 logo 相关的规则
- 代码：
  - `apps/web/src/components/layout/office-shell.tsx`（侧栏 `aside` 宽 `w-64`、内容区 `lg:pl-64`）
  - `apps/web/src/components/layout/{office-navigation.tsx,office-navigation-flow.ts,theme-control.tsx}`
  - `apps/web/src/lib/theme.ts`（`bestar_theme` cookie 的读写方式）
  - `apps/web/src/app/layout.tsx`（服务端读取 cookie）
  - `apps/web/src/components/brand/brand-logo.tsx`（已有 `icon` variant）
  - `apps/web/src/lib/i18n/locales/{en,zh}.ts`
  - `apps/web/e2e/brand-shell.spec.ts`

## 用户需求与已确认决定

用户需求：左侧菜单增加收起、展开功能。

用户已确认（2026-12-11）：

1. 收起后是**窄图标栏**：每个菜单项只显示图标，鼠标悬停或键盘聚焦时显示菜单名称，点击仍然直接跳转。
2. 收起、展开状态**按浏览器记住**：和主题一样存在 cookie 里，刷新、换页、下次打开都保持；服务端渲染时就按这个状态输出，
   不出现先展开再收起的闪动。

已确认现状（读代码）：

- 侧栏只在 `lg`（≥ 1024px）宽度显示，固定在左侧，宽 256px（`w-64`），内容区用 `lg:pl-64` 让位。
  内容依次是：品牌 logo + "Manifest Control Room"、导航（`OfficeNavigation variant="rail"`）、底部的业务时区。
- 小于 `lg` 时没有侧栏，导航是 header 里的横向菜单。
- 导航项目前只有文字，没有图标；项目里没有图标库。
- 导航项按权限过滤，共 12 个入口（Dashboard、Imports、Containers、Parser profiles、Inventory、Load Jobs、Reports、POD、
  Work Hours、Mobile Scan、Settings、Admin）。

## 范围

做：

- 在桌面侧栏增加一个收起/展开切换按钮。
- 两种状态：
  - **展开**：保持现在的样子，宽 256px；
  - **收起**：约 64px 宽的图标栏。
- 给 12 个导航项各配一个图标，展开时显示在文字左边，收起时单独显示。
- 新增 cookie `bestar_sidebar`，取值 `expanded` 或 `collapsed`。服务端读取后传给 `OfficeShell`。

非目标：

- 不改小于 `lg` 时的顶部横向菜单，也不在窄屏增加抽屉菜单。
- 不改导航项、顺序、权限过滤或路由。
- 不把状态存到服务器或用户账号，不改数据库和 API。
- 不改 header 的内容和布局，只调整它的左边距随侧栏宽度变化。
- 不调整原生扫码 App。

## 业务与交互规则

1. **默认值：** 没有 cookie 或 cookie 值非法时按 `expanded` 处理。规范化函数要有单元测试。
2. **cookie：** 写法与 `persistBrowserTheme` 一致：`Path=/`、`Max-Age=31536000`、`SameSite=Lax`，HTTPS 下加 `Secure`。
   只保存这一个枚举值，不保存任何用户信息。
3. **没有闪动：** `app/layout.tsx` 读取 cookie，并把状态传给 `OfficeShell`。首屏 HTML 的侧栏宽度和内容区左边距就要正确。
   切换后先立即改界面，再写 cookie；不能整页刷新。
4. **宽度同步：** 侧栏宽度和内容区左边距使用同一个状态（例如在外层加 `data-sidebar="collapsed"` 并用一个 CSS 变量），
   不能出现内容区被侧栏盖住或留空。粘性 header 跟着内容区一起移动。
5. **切换按钮：**
   - 放在侧栏内固定位置（建议在底部时区区块的上方，或品牌区右侧），收起和展开时位置都能找到；
   - 用 `<button>`，带 `aria-expanded` 和 `aria-controls`（指向侧栏 nav），可访问名称随状态变化
     （"收起菜单"或"展开菜单"）；
   - 键盘可以操作，有可见的焦点框。
6. **收起状态的内容：**
   - 品牌区换成 `BrandLogo variant="icon"`，不显示"Manifest Control Room"；
   - 导航只显示图标，图标居中；当前页仍然有高亮（保留琥珀色左边框和 `aria-current="page"`）；
   - 每个链接必须有可访问名称（文字用视觉隐藏的方式保留，或用 `aria-label`），并有 tooltip 显示菜单名。
     鼠标悬停和键盘聚焦都要出现 tooltip，不能只靠 `title`；
   - 底部的时区区块收起时隐藏，或只显示一个缩写。不能挤出侧栏。
7. **图标：**
   - 不新增 npm 依赖。在 `apps/web/src/components/layout/office-nav-icons.tsx` 里写内联 SVG：24×24 viewBox，
     显示 20px，`stroke="currentColor"`，`aria-hidden="true"`；
   - 每个 `href` 对应一个图标，用一张 map 表维护，并有测试保证 12 个入口都有图标；
   - 风格统一（线条图标，粗细一致），浅色、深色主题下都清楚。
8. **动画：** 宽度变化可以有 150～200ms 的过渡。`prefers-reduced-motion: reduce` 时关闭过渡。
9. **不影响页面功能：** 收起后的宽内容区要遵守 WEB-OPS-01 的工作区宽度规则；表格、POD composer 和库存工作区
   不能因为宽度变化出现溢出或布局错乱。

## i18n 硬门禁

- 新的可见文案和辅助文案（"收起菜单" / "Collapse menu"、"展开菜单" / "Expand menu"，以及 tooltip 的写法）必须同时进入
  `en.ts` 和 `zh.ts`。tooltip 直接用已有的导航项文案，不新建重复的 key。
- 先在 `zh.ts` 中查有没有现成的"菜单""导航"译法（例如 `"Office navigation": "办公室导航"`），新词要与之一致。
- 切换语言后同一时刻只显示一种语言。收起状态的 tooltip 和 aria 名称也要随语言切换。

## 修改前必须建立的红灯

1. Web unit：`normalizeSidebarPreference(undefined)` 返回 `expanded`，`"collapsed"` 返回 `collapsed`，非法值返回 `expanded`
   （函数还不存在时测试先失败）。
2. Web unit：12 个导航 `href` 都能在图标表里找到图标。
3. Playwright：点击切换按钮后侧栏宽度变小，刷新后仍是收起状态（先确认失败）。

## 验收标准

1. 桌面宽度（1366、1920）下，点击按钮可以在展开和收起之间切换。收起后侧栏约 64px，内容区左边距同步变化，没有遮挡或空隙。
2. 刷新、换页、关闭后重新打开，状态保持。清除 cookie 后回到展开状态。
3. 带着 `bestar_sidebar=collapsed` 直接请求页面，服务端返回的 HTML 就是收起状态。Playwright 用禁用 JS 的首屏或 HTML
   断言证明不闪动。
4. 收起状态下，每个导航项都可以点击跳转；当前页有高亮和 `aria-current="page"`；鼠标悬停和键盘 Tab 聚焦都会显示本地化的菜单名。
5. 切换按钮的 `aria-expanded` 和可访问名称随状态变化。键盘可以操作，焦点可见。
6. 权限过滤不变：不同角色看到的入口与改动前一致（用现有角色 fixture 对比展开和收起两种状态）。
7. 小于 1024px（390、768）时没有侧栏和切换按钮，顶部横向菜单和改动前一致。
8. light / dark 主题、en / zh 两种语言下，展开和收起两种状态都没有混语、溢出或图标看不清。
   截图矩阵：1366 / 1920 × light / dark × en / zh × 展开 / 收起，再加 390 / 768 各一张回归。
9. `prefers-reduced-motion: reduce` 时没有宽度过渡动画。
10. 现有 `brand-shell.spec.ts`、`core-pages`、`locale-switch` 等 shell 相关 E2E 全部通过；需要更新的断言要说明原因。
11. 没有新增 npm 依赖，lockfile 不变。

## 测试命令（Docker）

```bash
C="docker compose -f infra/docker/compose.local.yml"
$C up -d --build web
$C exec -T web pnpm --filter web lint
$C exec -T web pnpm --filter web typecheck
$C exec -T web pnpm --filter web test
$C --profile e2e build e2e-web
$C --profile e2e run --rm -T e2e-web office-sidebar-collapse.spec.ts --project=chromium
$C --profile e2e run --rm -T e2e-web brand-shell.spec.ts --project=chromium
scripts/healthcheck.sh
git diff --check
```

- Playwright 每分钟最多跑一个 spec（登录限流 10 次 / 60 秒），不要改限流配置。
- 本地 E2E 管理员按已批准的 seed 方式创建，只在本地使用。
- 本 Task 不改 API、worker 或数据库。如果实现时发现必须改，先停下来报告。

## 文档同步

- 新建 `docs/reports/web-ops-11-collapsible-sidebar-verification.md`，并在 `.gitignore` 加白名单。内容：cookie 规则、截图清单、
  可访问性检查结果。
- `docs/runbooks/warehouse-operator-manual.md` 加一句：左侧菜单可以收起成图标栏，状态按浏览器记住。
- 更新本 Task 状态、任务索引和完成度报告。

## 终态规则

- `DONE`：全部验收标准通过，测试真实运行。本 Task 没有外部验收项。
- `BLOCKED`：只有在 `FILE-UPLOAD-03` 还没达到终态，或者必须新增 npm 依赖而用户还没同意时才可以用，并写清原因。
- 不得自动开始下一个 Task。

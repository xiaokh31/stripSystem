# 执行 WEB-OPS-12：Consistent Back Navigation from Detail Pages

Task-Status: DONE

> 2026-12-11 完成：8 个子页面统一使用"← 返回 xxx"链接，列表状态经校验过的 `returnTo` 恢复。只改 Web，无新依赖。
> 与规划时的假设不同：导入列表没有分页（只有状态筛选），模板列表没有任何 URL 状态。报告：`docs/reports/web-ops-12-back-navigation-verification.md`。

## 优先级与前置任务

- 优先级：P2 办公室界面可用性（用户报告，2026-12-11）。
- 前置任务（都必须达到终态，并且不能与本 Task 同时执行）：
  - `WEB-OPS-10Container Search by FBA Shipment Id.md`：它也改 `app/containers/page.tsx` 和柜列表的 URL 状态；
  - `WEB-OPS-11Collapsible Office Sidebar.md`：它改 Web 外框和 `en.ts` / `zh.ts`；
  - `FILE-UPLOAD-03`。
  这几个 Task 都会在同一个工作区重建 `web` 镜像。
- 后续任务：无。不得自动开始其他 Task。

## 必须读取与使用

- `AGENTS.md`、`CONTEXT.md`、`prompts/agents/business-logic-agent.md`
- `.codex/skills/nextjs-pwa-ui/SKILL.md`、`.codex/skills/frontend-design/SKILL.md`、`.codex/skills/qa-regression/SKILL.md`
- `prompts/tasks/WEB-OPS-07Container Index Created Time and Stable Sorting.md`（柜列表 URL 状态：搜索、排序、方向）
- 代码（页面）：
  - `apps/web/src/app/imports/{page.tsx,new/page.tsx,[id]/page.tsx}`
  - `apps/web/src/app/containers/{page.tsx,[id]/page.tsx}`
  - `apps/web/src/app/parser-profiles/{page.tsx,[id]/page.tsx,[id]/review/page.tsx}`、
    `apps/web/src/components/parser-profiles/parser-profile-review-panel.tsx`
  - `apps/web/src/app/pod/{page.tsx,[id]/page.tsx,[id]/edit/page.tsx,new/page.tsx}`、
    `apps/web/src/components/pod/{pod-page-chrome.tsx,pod-detail-panel.tsx,pod-composer.tsx}`
  - 参考已有的返回链接写法：`app/parser-profiles/[id]/page.tsx`（`i18n.parserProfiles.back`）、
    `app/mobile/load-jobs/[id]/scan/page.tsx`（`Back to load jobs`）
- `apps/web/src/lib/i18n/locales/{en,zh}.ts`：已有 `"Back to imports"`、`"Back to import"`、`"Back to load jobs"`、
  `"i18n.parserProfiles.back"`。其中 `"Back to imports"`（zh：返回导入列表）目前没有被任何代码使用。

## 用户报告与已确认现象

用户报告：在"导入"里打开某个导入的详情后，页面上没有返回按钮，只能点左侧菜单的"导入"回去。

2026-12-11 读代码，共检查 21 个子页面：

| 页面 | 现状 |
| --- | --- |
| `/imports/[id]` 导入详情 | 没有返回导入列表的链接。只有"再上传一个文件"（`/imports/new`）和"创建手工报告"；加载失败时只有"上传文件" |
| `/imports/new` 上传页 | 没有回到导入列表的链接 |
| `/parser-profiles/[id]/review` 模板审核 | 没有回到模板详情或模板列表的链接 |
| `/containers/[id]` 柜详情 | 有一个链接到 `/containers` 的按钮，但文字是"柜子"（`Containers`），看不出是返回；不保留列表的搜索和排序 |
| `/pod/[id]`、`/pod/[id]/edit`、`/pod/new` | 只能用 POD 子导航的"POD 列表"标签页回去，没有明确的返回链接；编辑页有取消，可以回到详情 |
| 其他（解析学习、柜修正、新建手工报告、模板详情、装车历史、移动端扫码与历史、管理员） | 已经有返回入口，本 Task 只统一样式，不改行为（见范围） |

另外，用左侧菜单回到列表时，会回到默认的第一页，列表原来的筛选、排序和页码都丢失。

## 范围

做：

1. 新增一个共用组件 `apps/web/src/components/layout/back-link.tsx`（服务端组件即可），统一样式："← 返回 xxx"，放在页面标题上方。
2. 在下面这些页面加上或改成这个组件：
   - `/imports/[id]`：返回导入列表（正常状态和加载失败状态都要有）；
   - `/imports/new`：返回导入列表；
   - `/parser-profiles/[id]/review`：返回模板详情 `/parser-profiles/[id]`；
   - `/containers/[id]`：返回柜列表。原来写着"柜子"的按钮去掉，换成这个返回链接；"导入详情"按钮保留；
   - `/pod/[id]`、`/pod/new`：返回 POD 列表。`/pod/[id]/edit`：返回 POD 详情（和现有的取消按钮去向一致）。
     POD 子导航保留不动。
3. 列表筛选状态的保留（见业务规则 2～4）：导入列表、柜列表、POD 列表、模板列表进入详情时带上当前列表的查询参数，
   返回时恢复。
4. 已经有返回入口的页面（`/parser-profiles/[id]`、`/containers/[id]/corrections`、解析学习、装车历史、移动端），
   只要组件能直接替换并且行为不变，就统一换成新组件；如果替换会改变去向或布局，保持原样并在报告中列出。

非目标：

- 不使用浏览器后退（`router.back()`、`history.back()`）。从外部链接、书签或新标签页打开时，它会跳出本系统或没有反应。
- 不加面包屑。不改左侧菜单、POD 子导航、管理员标签页。
- 不改任何 API、权限或数据。不在服务器保存列表状态。
- 不改移动端原生 App。

## 业务与交互规则

1. **去向固定：** 每个页面的返回目标是固定的上一级页面（见范围第 2 条），不是"上一个访问的页面"。
2. **带回列表状态：** 列表页生成详情链接时，加一个参数 `returnTo`，值是当前列表的路径加查询参数（URL 编码），
   例如 `/imports?page=2&status=FAILED`。没有筛选时不加这个参数。
3. **安全校验：** 详情页只在 `returnTo` 满足下面所有条件时才使用它，否则退回到该页面的默认返回地址：
   - 是以 `/` 开头的站内相对路径，不能是 `//` 开头、带协议或带主机名；
   - 路径部分必须**等于**这个页面允许的上一级路径（例如导入详情只接受 `/imports`，不接受 `/imports/new` 或其他页面）；
   - 长度有上限（建议 1024），解码失败就丢弃。
   校验函数放在一个共用的 helper 里（例如 `apps/web/src/lib/return-to.ts`），并有单元测试覆盖这些情况。
4. **状态继续传递：** 详情页里通往下一级的链接（例如导入详情 → 解析学习、柜详情 → 修正）不要求传递 `returnTo`。
   但从下一级返回时，如果能简单地把当前的 `returnTo` 带上，就带上；做不到就退回默认地址，不硬做。
5. **样式与可访问性：**
   - 使用 `next/link` 的普通链接，不用 `<button>`；
   - 箭头是装饰性的，屏幕阅读器只读文字；
   - 浅色和深色主题下都清楚，键盘焦点可见；
   - 390 宽度下不换行到奇怪的位置，也不和标题挤在一起。
6. **只是链接：** 这个改动只影响页面跳转，不改变任何数据、状态、审计记录或权限检查。没有权限的页面（403）不用加返回链接，
   仍按现有的"返回仪表盘"处理。

## i18n 硬门禁

- 优先复用已有 key：`"Back to imports"`（返回导入列表）、`"i18n.parserProfiles.back"`（返回模板列表）。
- 需要新增的（例如"返回柜列表"、"返回 POD 列表"、"返回 POD 详情"、"返回模板详情"）必须同时进入 `en.ts` 和 `zh.ts`。
  写之前先在 `zh.ts` 里查"柜子""POD""模板"的现有译法，新文案与之一致。
- 切换语言后同一时刻只显示一种语言。不在代码里拼接中英文。

## 修改前必须建立的红灯

1. Web unit：`resolveReturnTo` 对合法的 `/imports?page=2` 返回原值；对 `https://evil.example/`、`//evil.example`、
   `/imports/new`、`/containers?x=1`（用在导入详情上时）、超长值和无法解码的值都退回默认地址（函数还不存在时先失败）。
2. Playwright：在导入列表翻到第 2 页（或设置一个筛选条件）后打开某个导入详情，页面上找不到"返回导入列表"链接（先确认失败）。

## 验收标准

1. 范围第 2 条列出的每个页面都有"← 返回 xxx"链接，点击后到达预期的上一级页面。导入详情加载失败时也有。
2. 从带筛选、排序或页码的列表进入详情，再点返回，列表的筛选、排序和页码都恢复：导入列表、柜列表（搜索、排序、方向、拼柜筛选）、
   POD 列表、模板列表各有一个 E2E 用例。
3. 直接打开详情链接（没有 `returnTo`），返回到列表的默认状态。
4. 手工修改 URL 里的 `returnTo`，改成外部网站或其他页面，返回链接仍然指向默认地址（E2E 至少覆盖一个外部地址的例子）。
5. 柜详情页原来写着"柜子"的按钮被返回链接代替，"导入详情"按钮仍然可用。
6. POD 子导航、编辑页的取消按钮、左侧菜单的行为都不变。
7. 范围第 4 条中替换了组件的页面，跳转去向和改动前完全一样。没有替换的页面在报告中列出原因。
8. en / zh 两种语言、light / dark 两种主题下没有混语；390 / 1366 / 1920 宽度截图中返回链接位置正常。
9. 现有 E2E（`core-pages`、`locale-switch`、`parser-learning-wizard`、POD 相关 spec、`file-upload-xls` 等）全部通过；
   需要改的断言要说明原因。
10. 没有新增 npm 依赖。没有改 API、worker 或数据库。

## 测试命令（Docker）

```bash
C="docker compose -f infra/docker/compose.local.yml"
$C up -d --build web
$C exec -T web pnpm --filter web lint
$C exec -T web pnpm --filter web typecheck
$C exec -T web pnpm --filter web test
$C --profile e2e build e2e-web
$C --profile e2e run --rm -T e2e-web detail-back-navigation.spec.ts --project=chromium
$C --profile e2e run --rm -T e2e-web core-pages.spec.ts --project=chromium
scripts/healthcheck.sh
git diff --check
```

- Playwright 每分钟最多跑一个 spec（登录限流 10 次 / 60 秒），不要改限流配置。
- 测试夹具用唯一前缀并在结束时清理。本地 E2E 管理员按已批准的 seed 方式创建，只在本地使用。
- 本 Task 不改 API、worker 或数据库。如果实现时发现必须改，先停下来报告。

## 文档同步

- 新建 `docs/reports/web-ops-12-back-navigation-verification.md`，并在 `.gitignore` 加白名单。内容：每个页面的返回去向表、
  `returnTo` 校验规则、截图清单、没有替换的页面及原因。
- 更新本 Task 状态、任务索引和完成度报告。

## 终态规则

- `DONE`：全部验收标准通过，测试真实运行。本 Task 没有外部验收项。
- `BLOCKED`：只有在 `WEB-OPS-10`、`WEB-OPS-11` 或 `FILE-UPLOAD-03` 还没达到终态时才可以用，并写清原因。
- 不得自动开始下一个 Task。

# WEB-OPS-12 详情页返回导航 — 验证报告

- Task：`prompts/tasks/WEB-OPS-12Consistent Back Navigation from Detail Pages.md`
- 日期：2026-12-11（America/Edmonton）
- 终态：`DONE`，没有外部验收项

## 1. 返回去向

| 页面 | 链接文字（en / zh） | 去向 | 恢复列表状态 |
| --- | --- | --- | --- |
| `/imports/[id]`，含加载失败 | Back to imports / 返回导入列表 | `/imports` | 是 |
| `/imports/new` | 同上 | `/imports` | 是 |
| `/containers/[id]`，含加载失败 | Back to containers / 返回柜子列表 | `/containers` | 是 |
| `/parser-profiles/[id]` | Back to profiles / 返回模板列表 | `/parser-profiles` | 列表没有 URL 状态 |
| `/parser-profiles/[id]/review` | Back to profile detail / 返回模板详情 | `/parser-profiles/[id]` | 不适用 |
| `/pod/[id]`，含加载失败 | Back to POD list / 返回 POD 列表 | `/pod` | 是 |
| `/pod/new` | 同上 | `/pod` | 是 |
| `/pod/[id]/edit`，含加载失败 | Back to POD detail / 返回 POD 详情 | `/pod/[id]` | 把 `returnTo` 带回详情 |

组件为 `components/layout/back-link.tsx`（`next/link`，箭头 `aria-hidden`）。没有使用浏览器后退。

## 2. `returnTo` 规则（`apps/web/src/lib/return-to.ts`）

- 列表没有筛选、排序或页码时不加参数。柜列表的默认排序也算"没有状态"。
- 只有路径部分与该页面的上一级路径**完全相等**才使用；外部地址、`//` 开头、其他页面、带 `#`、控制字符、
  超过 1024 个字符、无法解码的值都退回默认列表。
- 柜列表的快速打开框也带上列表状态。柜详情 → 修改历史 → 柜详情、POD 详情 → 编辑 → 详情会继续传递。

## 3. 与 Task 假设不同的地方

- 导入列表没有分页，只有 `importStatus` / `parseStatus` 筛选（来自仪表盘下钻），所以 E2E 用筛选验证。没有新增分页。
- 模板列表没有任何筛选、排序或页码，所以没有状态可恢复，E2E 只验证去向。
- `/parser-profiles/[id]/review` 原来直接复用详情页，其实已有"返回模板列表"。现在两个路由共用
  `parser-profile-detail-view.tsx`，只有返回去向不同。

## 4. 没有替换成新组件的页面

| 页面 | 原因 |
| --- | --- |
| `/containers/[id]/corrections` | 现有按钮在标题右侧，替换会改变布局；只让它继续传递 `returnTo` |
| `/containers/new`（新建手工报告） | 同上，按钮在标题右侧，行为不变 |
| 解析学习 `/imports/[id]/parser-learning` | 返回按钮与状态标签、后续操作同组，替换会改变布局 |
| 装车历史、移动端扫码与历史 | 返回入口是大触控按钮或标题栏按钮，替换会改变布局 |

POD 编辑页的"取消"和保存后的跳转按要求保持不变，因此这两条路径回到详情后，返回 POD 列表是默认状态。

## 5. 验收标准

| AC | 结果 | 证据 |
| --- | --- | --- |
| 1 每页都有返回链接 | 通过 | 新 E2E，含导入、柜、POD 加载失败 |
| 2 列表状态恢复 | 通过 | 导入（筛选）、柜（搜索、排序、方向、拼柜）、POD（筛选 + 第 2 页）、模板（无状态）各一个用例 |
| 3 直接打开 → 默认列表 | 通过 | 新 E2E |
| 4 篡改 `returnTo` | 通过 | 外部地址、`//`、其他页面、双重编码、坏编码 |
| 5 柜详情按钮替换 | 通过 | "Containers" 按钮消失，"Import detail" 指向不变 |
| 6 子导航、取消、侧栏不变 | 通过 | 新 E2E、`pod-documents`、`core-pages` |
| 7 已替换页面去向不变 | 通过 | `/parser-profiles/[id]` 仍到 `/parser-profiles` |
| 8 语言、主题、宽度 | 通过 | 108 种组合自动断言单语言、位置在标题上方、单行、无横向溢出；人工查看其中 6 张 |
| 9 现有 E2E | 通过，例外见第 6 节 | 点名的 spec 全部通过 |
| 10 无新依赖，未改 API/worker/数据库 | 通过 | `package.json`、lockfile 无变化 |

## 6. 实际运行的测试（Docker，重建 `web`、`e2e-web`）

- 红灯：unit 因模块不存在失败（TS2307）；旧 Web 镜像上 Playwright 找不到 "Back to imports"。
- web lint、typecheck 通过；test 338/338。`scripts/healthcheck.sh`、`git diff --check` 通过。
- `detail-back-navigation.spec.ts` 6/6。
- 回归通过：`core-pages` 9、`locale-switch` 1、`parser-learning-wizard` 1、`pod-documents` 6、`pod-warehouse-list` 3、
  `file-upload-xls` 2、`web-ops-container-index` 1、`web-ops-container-search` 1、`container-fba-search` 1、
  `consolidated-container` 2、`web-ops-layout` 1。

以下 4 个 spec **按仓库现状运行会失败**，原因都早于本 Task。仓库文件没有为此修改；用仓库外的临时修正版验证了相关页面：

| spec | 原有问题 | 临时修正后 |
| --- | --- | --- |
| `parser-profile-review` | fixture SQL 缺少 `storage_basename` 列 | 1/1 通过 |
| `web-ops-container-detail` | 中文标题断言过时（现为"当前报告和面单"） | 1/1 通过 |
| `file-upload-unicode` | 不清理上传，本地库已有同一文件，返回 409 | 导入部分通过；之后停在考勤页同名文件的断言 |
| `web-ops-exit-gate` | 仪表盘选择器过时；清理时读取 API 已不返回的 `storagePath` | 业务断言全部通过，只在最后清理时失败 |

- 2026-12-17 更正：以上 4 个及同类 7 个已由 `WEB-E2E-01` 修复，见 `docs/reports/web-e2e-01-stale-spec-repair-verification.md`。
  `file-upload-unicode` 的原因不是"不清理上传"，而是绕过了负责清理的 `scripts/run-file-upload-01-e2e.sh` 直接运行。

修改的既有断言：

- `web-ops-container-index`、`web-ops-exit-gate`：从有筛选的柜列表快速打开详情，URL 现在带 `returnTo`。
- `tests/i18n.test.ts`：translator 豁免改为两个模板路由（只选择返回去向）和 `back-link.tsx`（只接收已翻译文字）；
  `pod/[id]/page.tsx` 移出豁免。

## 7. 截图

`test-results/web-ops-12/`（git 忽略，下一次 Playwright 运行会清空，需要时重跑 spec）：
`{import-detail,import-error,import-new,container-detail,profile-detail,profile-review,pod-detail,pod-new,pod-edit}-{en,zh-CN}-{light,dark}-{390,1366,1920}.png`

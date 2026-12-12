# WEB-OPS-10 柜子页按 FBA 号检索柜号 — 验证报告

- Task：`prompts/tasks/WEB-OPS-10Container Search by FBA Shipment Id.md`
- 日期：2026-12-11（America/Edmonton）
- 终态：`DONE`（见第 7 节）
- 本报告不写任何真实 FBA、柜号或 Ref#；真实样本只记录计数。

## 1. Contract

### 输入规范化（`apps/api/src/common/container-search.ts`）

| 规则 | 实现 |
| --- | --- |
| 柜号匹配 | 不变（WEB-OPS-06）：`trim` + `toLocaleLowerCase`，子串，`escapeSqlLikePattern` |
| FBA 规范化 | `normalizeFbaSearchValue`：去掉所有空白（含换行、Tab）并转大写 |
| 阈值 | `FBA_SEARCH_MIN_LENGTH = 4`；`fbaSearchTerm()` 少于 4 个字符返回 `null`，只按柜号匹配 |
| 列值比较 | SQL 中 `REGEXP_REPLACE(UPPER(fba_shipment_id), '\s', '', 'g') LIKE $pattern ESCAPE '\'`，空值（`IS NOT NULL`）不参与 |

### `GET /api/containers/suggestions`（`containers.read`）

每项新增（stable 数据，无 UI 句子）：

- `matchedBy`: `("CONTAINER_NO" | "FBA_SHIPMENT_ID")[]`，柜号和 FBA 都命中时两项都给；
- `matchedFbaShipmentIds`: 命中的 FBA 原值，去重、升序，最多 3 个；
- `matchedFbaShipmentCount`: 命中的不同 FBA 总数。

排序：柜号完整(0) → 前缀(1) → 子串(2)，然后只由 FBA 命中的柜按 FBA 完整(3) → 前缀(4) → 子串(5)；同级按
`container_no`、`id` 升序。`limit` 默认 10、范围 1..20，按柜计数（每柜一行）。少于 4 个字符时执行与改动前相同的
柜号 SQL，结果每项 `matchedBy: ["CONTAINER_NO"]`。

### `GET /api/inventory/container-suggestions`（`inventory.read`）

完全不变：同一 service，默认 `includeFba: false`，执行原 SQL，response 只有 `containerId`、`containerNo`。
unit（深比较）、mock E2E（不含 `container_lines`，只有两个 key）和真实库 E2E（FBA 查询返回空、柜号查询逐字段相等）三处固定。

### `GET /api/containers?containerNo=...`（`containers.read`）

参数名不变，语义扩展为"柜号或 FBA"。仍是一条 SQL：`WITH fba_match AS (...)`（由绑定的布尔参数开关）+ 原聚合查询
`LEFT JOIN fba_match`，`WHERE` 增加 `OR fm."containerId" IS NOT NULL`。每行新增同样的三个字段（无搜索时
`matchedBy: []`）。`lifecycleStatus`、`review`、`consolidated`、`sort`/`direction` 照旧在原位置处理。

权限：没有改 guard 或角色。`containers.read` 仍是柜子页两个 endpoint 的唯一要求；只有 `inventory.read` 的用户调用柜子页
endpoint 仍为 403（既有 E2E），库存 endpoint 不做 FBA 匹配。检索只读，不写 audit 或 correction。

## 2. Web

- 搜索框 label / placeholder / 屏幕阅读器说明改为新 key（en + zh）：`i18n.containers.search.label`
  "Container or FBA number" / "柜号或 FBA 号"，`.placeholder`，`.instructions`；旧 key `Search container index` 已删除，
  引用它的三个 Playwright spec 同步改名。
- 新组件 `components/containers/container-fba-match.tsx`：FBA 命中时在柜号下第二行显示 `FBA No.` / `FBA 号` + 命中值，
  命中片段加粗（`fbaHighlightSegments`，大小写和空白不敏感，保留原值字符），超过 3 个显示 `+N more` / `另 N 个`，
  每个值带本地化 `title`（`i18n.containers.search.fbaTitle`），长值 `break-all` 换行。只有柜号命中或库存联想（无字段）时不渲染。
- 联想（`container-combobox.tsx`）和提交后的列表（`app/containers/page.tsx`）共用该组件。选中联想项仍跳到柜详情；
  键盘、`aria-activedescendant`、空状态"没有匹配的柜子"不变；拼柜标签照常显示。

## 3. 排序与匹配证据（真实 PostgreSQL，`apps/api/test/container-fba-search.e2e-spec.ts`）

合成边界数据，带唯一前缀，测完删除：

| 场景 | 结果 |
| --- | --- |
| 完整 FBA、末尾 6 位、带空格/换行、小写 | 列表和联想都返回该 FBA 的 2 个柜，各 1 次 |
| 同一柜 2 行同一 FBA | 该柜只出现 1 次，`matchedFbaShipmentIds` 1 个，count 1 |
| 5 个 FBA 命中的柜 | `matchedFbaShipmentIds` 为升序前 3 个，count 5 |
| 柜号 + FBA 都命中 | 只出现 1 次，`matchedBy` 两项，排第一（柜号组） |
| FBA 组排序 | 完整 → 前缀 → 子串（子串内按柜号）顺序与预期完全一致 |
| `limit=2` | 返回 2 个柜（按柜计数） |
| 少于 4 个字符 | 只返回柜号命中的柜，`matchedBy` 只有 `CONTAINER_NO` |
| `%`、`_`、`\` | 按字面匹配；`FBA_9…` 不会把 `_` 当通配符 |
| 空 FBA 行 | 不被匹配 |
| 与 `consolidated=true/false`、`lifecycleStatus`、`sort=containerNo asc/desc` 组合 | 结果正确 |
| 库存联想 | FBA 查询返回空；柜号查询 response 与改动前逐字段相同 |

真实样本链路（同一 spec，验收标准 12）：上传并解析 1 份含 Shipment Id 列的真实 `.xlsx` 清单（真实 worker），从该柜明细中
取 1 个单值 FBA 的末尾 6 位并转小写，`/api/containers` 列表命中 1 个柜（`matchedBy` 含 `FBA_SHIPMENT_ID`），联想命中 1 个柜。
测试结束后删除导入、柜和明细。

单查询（验收标准 9）：unit 与 mock E2E 断言每次列表请求只调用一次 `$queryRaw`，SQL 中没有顶层 `ORDER BY`（排序仍在 Node，
WEB-OPS-07），明细行不返回给 Web（只返回最多 3 个 FBA 值和计数）。

## 4. 性能与索引

方法：在本地库插入 1,000 个合成柜 × 100 行 = **100,000 行**带 FBA 的明细（id 前缀 `perf10-`，测完删除并 `ANALYZE`，
剩余 0 行）。用 `PREPARE` 的与代码相同的 SQL（参数绑定）各执行 20 次，`\timing` 取客户端耗时：

| 查询 | min | median | p95 | max |
| --- | --- | --- | --- | --- |
| 联想（FBA 6 位子串，limit 10） | 78.1 ms | 85.7 ms | **102.8 ms** | 110.4 ms |
| 列表（FBA 6 位子串） | 85.2 ms | 108.6 ms | **164.7 ms** | 172.8 ms |
| 列表（3 个字符，FBA 关闭） | 3.2 ms | 3.6 ms | 4.0 ms | 4.1 ms |

`EXPLAIN (ANALYZE, BUFFERS)` 摘要：

- 联想：`Seq Scan on container_lines l`（filter 为 `REGEXP_REPLACE(...) LIKE`），约 93 ms，Execution Time 94.1 ms；
  `containers` 1221 行 seq scan 0.2 ms。
- 列表：同样的 `container_lines` seq scan 约 90 ms，pallets / destinations / generated_files 部分 < 1 ms，Execution Time 93.3 ms。
- 列表少于 4 个字符：FBA CTE 计划为 `Result ... One-Time Filter: false`，计划中**没有** `container_lines` 扫描节点，
  Execution Time 1.1 ms。联想在少于 4 个字符时执行原柜号 SQL，SQL 文本不含 `container_lines`（unit 断言）。

结论：两个查询 p95 均 ≤ 200 ms，按 Task 规则**不加** `pg_trgm` 索引，没有 schema 改动、没有 migration。
现有 `@@index([fbaShipmentId])` btree 对子串 LIKE 不起作用（已知）。若将来明细超过约 20 万行或 p95 接近 200 ms，
再按 Task 的索引方案新增 forward-only migration（官方 `postgres` 镜像自带 contrib，包含 `pg_trgm`）。

## 5. 截图（`test-results/web-ops-10/`，git-ignored，合成数据）

`containers-fba-{en,zh-CN}-{390,1366,1920}.png`：联想下拉打开 + FBA 检索后的列表。Playwright 断言页面
`scrollWidth - clientWidth ≤ 0`，联想弹层无横向溢出；390 宽度下表格在自身可滚动区域内（既有设计）。

## 6. 测试（全部在 Docker 内实际运行）

重建 `api`、`web`、`e2e-web` 后：

| 检查 | 结果 |
| --- | --- |
| 红灯（改代码前） | API unit 3 个 suite 失败；真实库 E2E 5 失败 / 1 通过（库存契约本来就成立）；Web 新测试缺模块 |
| API lint / typecheck | 0 / 0（`--fix` 的格式修正已拷回源码） |
| API unit 全量 | 62 suites / 539 通过 |
| API E2E 全量 `--runInBand` | 28 suites / 184 通过（含新 `container-fba-search.e2e-spec.ts` 6 条、扩展的 `container-suggestions` 与 `container-index`） |
| Web lint / typecheck | 0 / 0 |
| Web test | 332 条中 331 通过；唯一失败 `rendered web modules import an explicit translator` 指向并行会话未完成的 WEB-OPS-11 文件 `office-nav-icons.tsx`，不属于本 Task |
| Playwright `container-fba-search.spec.ts` | 1/1（en + zh-CN，390/1366/1920） |
| Playwright 回归 | `web-ops-container-search` 1/1、`web-ops-container-index` 1/1、`consolidated-container` 2/2、`locale-switch` 1/1 |
| Playwright `web-ops-exit-gate.spec.ts` | 30 分钟超时，失败在仪表盘步骤 `dashboardRemaining`：spec 找 `a[href="/inventory"]`，而仪表盘"Remaining pallets"磁贴链接自 `cfd3d9b` 起为 `/inventory?scope=REMAINING&...`。仪表盘与该 spec 在本 Task 中均未改动；spec 前面用到新搜索框名称的柜子页步骤已通过。属于既有问题，未在本 Task 修复 |
| 性能 | 见第 4 节 |
| `git diff --check` | clean |

## 7. 终态与运维待办

- `DONE`：全部验收标准有自动化证据；本 Task 没有必须的外部验收。
- 运维待办（不阻塞本 Task）：生产库的历史柜要先执行 AMZ-POD-03 shipment backfill
  （`docs/runbooks/shipment-fields-backfill.md`），否则老柜查不到 FBA。操作手册已写明。

# FILE-UPLOAD-04 合并单元格覆盖多行 FBA：验证报告

- Task：`prompts/tasks/FILE-UPLOAD-04Merged Cells Across FBA Rows.md`
- 日期：2026-12-18（America/Edmonton）
- 执行：Claude Code 交互会话（`/bestar-task`），全部检查在 Docker 中运行。
- 终态：见第 10 节。
- 本报告只写计数、行号、列名、code 和 digest；不写 FC 代码、FBA、Ref#、运单号、地址或真实柜号。

## 1. 实现摘要

| 层 | 改动 |
| --- | --- |
| Worker 读取 | `parser/workbook_source.py` 新增唯一的合并区域读取函数 `read_merged_ranges`：`.xlsx` 读 sheet XML 的 `<mergeCell>`，`.xls` 读 BIFF8 合并记录（顺序与规范化 workbook 的 `merged_cells.ranges` 相同）。`parser_profiles/inspection.py` 改为调用它，原来那份 XML 读取代码已删除。上限 `MAX_MERGED_RANGES_PER_SHEET = 5000`，与 `InspectionLimits().maxMergedRangesPerSheet` 相同（有测试）。 |
| Worker 规则 | 新模块 `parser/merged_cells.py`：`plan_merged_cells` 只展开"单列、跨多行、在表头之下、在已映射列、锚点行是明细行、至少覆盖一个明细行"的合并区域，按 (首行, 列) 排序；文本字段取锚点行的值；数量字段只留在锚点行。两个内置 parser（`unloading_plan_cn`、`bestar_receiving`）都走它。 |
| Worker 托盘 | `pallets/calculator.py`：`inputs_from_parsed_result` 从 `rawMetadata.mergedCells` 读出"体积与前面某行合并"的行（`quantity_shared_rows`），这些行不再触发 0.01 CBM 零体积规则（规则 5）。其他行的零体积规则不变。 |
| Worker 输出 | 合并类 issue 用子类（`MergedCellParseIssue`、`MergedCellBestarParseIssue`、`MergedShipmentWarning`、`MergedCellTaskIssue`），只有它们多出 `merged_first_row`/`merged_last_row`（顶层 CLI 为 `mergedFirstRow`/`mergedLastRow`）；其他 issue 的 JSON 形状不变（有测试）。`rawMetadata.mergedCells` 总是存在。`raw_json` 不变。 |
| API | `sanitizeShipmentWarnings` 保留合法的 `mergedFirstRow`/`mergedLastRow`（安全整数），不合法时只丢弃该字段。POD 候选行、revision 行 warning 透传 `field` 和合并行号；`resolveLine`：被覆盖行重量为空时给 `MERGED_CELL_VALUE_SHARED`（替代 `WEIGHT_MISSING`），锚点行重量/箱数未改时给 `MERGED_CELL_VALUE_TOTAL`。没有 schema 改动、没有 migration。 |
| Web | 新 helper `lib/i18n/merged-cell-labels.ts` 统一生成文案（字段名本地化：箱数/重量/体积；行号缺失时不显示"第 ? 行"）。导入详情、柜详情、POD composer 都用它；composer 中被覆盖行显示"与第 N 行合并"而不是"缺少重量"，手填后消失；锚点行重量未改时显示"合计"。新文案同时进入 `en.ts` 和 `zh.ts`。 |

未改：parser profile 映射与 contract、`parserVersion`、Prisma schema/migrations、托盘规则（除规则 5 要求的被覆盖行外）、零体积规则本身、重新解析规则（`IMPORT_REPARSE_CONTAINER_IN_USE`）、重复导入规则、依赖。

## 2. 红灯（修改前在旧代码上确认失败）

1. Worker（测试的临时副本，不导入新模块，在旧 parser 上运行）：6 个用例失败——真实样本有目的仓为空的明细行（`all(...)` 为 False）；序列化用例没有 `MERGED_CELL_VALUE_SHARED`（`assert [] == [(25, 'volumeCbm', 24, 26), …]`）；`KeyError: 'mergedCells'`；合成隐藏值用例的被覆盖行读到了隐藏值或空值（合并组里出现 3 个不同目的仓，其中一个为空）；合成箱数合并用例报 `MISSING_CARTONS`（第 5、6 行）；Bestar 合成用例没有 `totalCartons` 合并 warning。独立计数用例在旧代码上已通过（它不依赖 parser）。
2. Worker 共享读取：`ImportError: cannot import name 'read_merged_ranges' from 'worker_python.parser.workbook_source'`。
3. Worker 托盘（实现规则 5 的托盘部分之前）：真实样本的托盘结果含 2 个 `ZERO_VOLUME_WITH_CARTONS`；合成"隐藏值"用例的托盘计划有 warning；合成"跨目的仓"用例的第二个目的仓体积为 `0.01` 而不是 `0`。
4. API E2E（`test/merged-cell-destination.e2e-spec.ts`，旧 `api` 镜像，内含旧 worker）：4/4 失败——明细有空目的仓；面单的目的仓分组是 10（含空白组）而不是 9；POD 候选行只有锚点行，没有被覆盖的第 25、26 行。运行前后 `MRGU…` 柜、导入、用户、pay container、合成 FC 残留均为 0。
5. Web 单测与 Playwright spec 与实现一起编写，没有单独在旧代码上记录红灯。

## 3. 修复前后对比（真实合并版式样本，`samples/unloading-plans/` 中前缀 `UETU` 的那份）

"修复前"用 HEAD（`cfa370b`）的 worker 源码在同一容器中实际运行得出，"修复后"为当前代码。

| 项目 | 修复前 | 修复后 |
| --- | --- | --- |
| 明细行数 | 31 | 31 |
| 目的仓为空的行 | 22 | 0 |
| 目的仓汇总分组 / 其中空白分组 | 10 / 1 | 9 / 0 |
| 4 个 FC 目的仓的行数 | 1, 1, 1, 1 | 2, 6, 7, 11 |
| `MISSING_DESTINATION`（顶层 / 托盘计划） | 22 / 22 | 0 / 0 |
| `ZERO_VOLUME_WITH_CARTONS` | 2（第 25、26 行） | 0 |
| 箱数合计 | 481 | 481 |
| 体积合计（明细 / 托盘计划） | 73.388 / 73.388 | 73.368 / 73.368（少 0.02 CBM，等于 Excel 可见值之和） |
| 托盘计划数 / 托盘数 | 10 / 35 | 9 / 36 |
| 顶层 `MERGED_CELL_VALUE_SHARED` | 0 | 2（第 25、26 行，体积，合并第 24–26 行） |
| 行级 `MERGED_CELL_VALUE_SHARED` / `TOTAL` | 0 / 0 | 2（第 25、26 行，重量）/ 1（第 24 行，重量） |
| `rawMetadata.mergedCells` | 无此字段 | 9 项：目的仓 4、运单号 3、重量 1、体积 1 |

托盘数从 35 变为 36：原来空白分组里的行现在归到各自的 FC 目的仓，每个目的仓分别向上取整。

## 4. Digest

| 项目 | 值 |
| --- | --- |
| 本样本 `LEGACY_OUTPUT_SHA256`（旧） | `9e098d8b811bd424964f7ef80bbbec777a25739e226658034bc86a0db951a4d6` |
| 本样本 `LEGACY_OUTPUT_SHA256`（新） | `0e7a785dd4de718b93649b5570dbb0c81e8c4b848d1e5369608a9238aa88f021` |
| 本样本 `FC_FBA_COVERAGE` | 旧 `(4, 4)`，新 `(26, 26)`；独立计数改为按合并单元格计数（openpyxl 普通模式读合并区域，不调用 parser），并用参数化测试对全部样本核对表中数值 |
| 本样本 `raw_json` digest（修改前后相同） | `d3f27495b85f332e67940195c58cd554abc31145ffbf571e1859130f5d05d858` |
| 真实 Bestar 样本输出 digest（修改前后相同） | `f176881e33865ea6d364b51ee90a98ea81a586c1b6052447f2e4fb25be7d1b8c`（`.xls` 转换件也相同） |
| 其余 25 份样本的 `LEGACY_OUTPUT_SHA256` / `FC_FBA_COVERAGE` | 全部不变（测试原样通过） |

测试中的新 digest 带注释指向 FILE-UPLOAD-04，并记录了旧值。

## 5. 全部样本的合并区域扫描（`samples/unloading-plans/` 30 份，只写计数和列名）

20 份含合并区域，共 101 处；只有 1 份（本样本）有被展开的合并。

| 类别 | 数量 | 处理 |
| --- | --- | --- |
| 表头/标题区域 | 76 | 不展开 |
| 横向（多列）合并 | 8 | 不展开（分段标题，行为不变） |
| 纵向，未映射列 | 8 | 不展开（本样本 7 处，另一份 1 处） |
| 纵向，已映射列 | 9 | 全部在本样本中，全部展开：`派送目的地` 4、`运单号` 3、`重量` 1、`体积` 1 |

规划时（2026-12-18）对本机 `storage/` 上传件的只读扫描结论相同：只有这一种版式在已映射数据列中有纵向合并。

## 6. 新 stable code 与出现位置

| Code | 顶层 parse warning（导入详情、柜详情） | 行级 shipment warning（柜详情行数据、POD） |
| --- | --- | --- |
| `MERGED_CELL_VALUE_SHARED` | 箱数、体积：被覆盖行 | 箱数、重量：被覆盖行 |
| `MERGED_CELL_VALUE_TOTAL` | 无 | 箱数、重量：锚点行 |
| `MERGED_CELL_VALUE_CROSSES_DESTINATION` | 锚点行（数量合并跨目的仓时） | 无 |
| `MERGED_CELL_LIMIT_EXCEEDED` | 一个 sheet 合并区域超过 5000 时，不展开 | 无 |

全部带字段名（`field`）以及合并区域的首、末行号（顶层 `mergedFirstRow`/`mergedLastRow`，parsed result 内为 `merged_first_row`/`merged_last_row`）。API 只返回 code、字段名和行号；英文 `message` 仍是技术说明，不在 UI 显示。shipment warning 不改变 parse status（AMZ-POD-01 的决定）。

Web 文案（en / zh）：

- SHARED：`{field} is merged with row {first} (rows {first}–{last} share one value).` / `{field}与第 {first} 行合并（第 {first}–{last} 行共用一个值）。`
- TOTAL：`{field} is the total of rows {first}–{last}.` / `{field}是第 {first}–{last} 行的合计。`
- CROSSES：`{field} merged across rows {first}–{last} covers different destinations; all of it was counted on row {first}. Please correct it.` / `第 {first}–{last} 行合并的{field}跨了不同目的仓，已全部计入第 {first} 行，请修正。`
- LIMIT：`Too many merged cells; they were not expanded. Please check the list.` / `合并单元格过多，未展开，请核对。`
- 字段名：Cartons/Volume/Weight/Value，箱数/体积/重量/数值。

## 7. 没有合并的空白目的仓

只是留空、没有合并的目的仓单元格仍报 `MISSING_DESTINATION`（用户决定 2，合成 fixture 与其余样本 digest 不变共同证明）。办公室仍在柜详情按目的仓修正；目前不能按行批量填充目的仓。如果手工修正太费时间，需要另开需求讨论"按行修正目的仓"。

生产上已导入的合并版式清单：没有托盘的导入可以在导入详情重新解析得到新结果（API E2E 已验证）；已有托盘的仍返回 `IMPORT_REPARSE_CONTAINER_IN_USE`（规则未改）。本 Task 不提供批量处理。

## 8. 其他证据

- Inspection 输出不变：HEAD 的 `inspection.py` 与新版对 36 个文件（30 份样本 + 6 份 `.xls` 转换件）在默认上限和 `maxMergedRangesPerSheet=2` 两种设置下共 72 次比较，完整输出全部相同。
- `.xls` 等价：本样本加入 `convert-xlsx-to-xls.sh` 的 `SOURCES` 和 `XLS_EQUIVALENCE_FIXTURES`（生成件 SHA-256 `2225b50bff05646156079a693e66d429186753b953e80a82394a51f1bbc00f61`，其余转换件重新生成后 SHA 与原来相同）。明细、汇总、warning 和 `mergedCells` 相同；允许两类已记录在 `tests/fixtures/xls_equivalence/README.md` 的 `raw_json` 差异：LibreOffice 丢弃空单元格，以及被覆盖单元格的隐藏值在 `.xls` 规范化 workbook 中不存在。
- 共享读取：测试统计两个 parser 和 inspection 对 `read_merged_ranges` 的调用，并确认 worker 源码中只有 `workbook_source.py` 自己解析 `<mergeCell>`。

## 9. 实际运行的测试（Docker；`worker-python`、`api`、`web`、`e2e-web` 已用最终代码重建，重建后已 `restart nginx`）

| 检查 | 结果 |
| --- | --- |
| `worker-python`：`pytest tests/unit -q -k "merged or shipment_line or xls or inspection or fingerprint"` | 170 passed |
| `worker-python`：`pytest`（全量） | 470 passed |
| `worker-python`：`ruff check src tests`；`mypy`（7 个改动模块） | 通过；无问题 |
| `api`：lint / typecheck | 0 / 0（`--fix` 的两处换行已写回源码，最终镜像中 lint 不再改动文件） |
| `api`：`test --runInBand` | 62 suites / 548 passed |
| `api`：`test:e2e --runInBand` | 29 suites / 189 passed（含新 `merged-cell-destination.e2e-spec.ts` 4/4） |
| `web`：lint / typecheck / test | 0 / 0 / 349 passed |
| `e2e/`：在 `e2e-web` 镜像中 eslint、`tsc --noEmit` | 通过 |
| `scripts/run-web-e2e.sh --check` | Manifest OK（42 个 spec） |
| runner `fu04-20261218b`：`merged-cell-destination` | PASS（en、zh-CN 各 1），行数与文件数前后不变 |
| runner `fu04-20261218c`：`consolidated-container`、`file-upload-xls`、`pod-documents`、`locale-switch` | 全部 PASS，行数与文件数前后不变，exit 0 |
| `scripts/healthcheck.sh` | 通过 |
| `git diff --check` | 无输出 |

过程记录：新 spec 第一次运行（runner `fu04-20261218a`）两条都超时——spec 用了不存在的 `input[name="weightKg"]`（composer 的输入框没有 `name`，外层是 `data-pod-field`），且清理写在 test 内部的 `finally` 中，超时后 request 上下文已关闭，留下 2 个导入及其柜。残留先列出（dry-run），再经 API 删除并按 `purgeDeletedImports` 的方式清除墓碑记录，本地计数回到运行前（imports 66、containers 35、storage 文件 208）。之后 spec 改用 `[data-pod-field="weightKg"] input`，清理移到 `test.afterEach`（超时后也会执行）。

本地 E2E 管理员 `e2e-admin@example.invalid` 按既有做法用 seed 重置，密码只在本会话 scratchpad 中。

没有运行：完整的 70 分钟 runner（与本 Task 无关的 spec 未改动）。

## 10. 终态

`DONE`。全部验收标准通过，测试真实运行；本 Task 没有必须的外部验收项。建议（不阻塞）：办公室用一份新的合并版式清单在生产更新后导入一次，核对目的仓分组与 POD 重量提示。

手工验证步骤：

1. 上传一份合并版式清单（例如本样本的副本）并解析。
2. 导入详情：没有"目的仓代码缺失。"，有"体积与第 N 行合并…"；切换语言后只显示一种语言。
3. 柜详情：目的仓分组中没有空白目的仓；"柜子警告"中显示同一句合并提示。
4. 生成拆柜报告和面单：每张面单都有目的仓。
5. Amazon POD → 新建：选择合并区域第一行的 FC，加入该柜；被覆盖行显示"重量与第 N 行合并…"而不是"缺少重量"，第一行显示"重量是第 N–M 行的合计。"；在被覆盖行填写重量后提示消失。

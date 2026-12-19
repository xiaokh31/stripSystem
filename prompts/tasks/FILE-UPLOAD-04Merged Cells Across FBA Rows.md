# 执行 FILE-UPLOAD-04：Merged Cells Across FBA Rows

Task-Status: DONE

> 2026-12-18 DONE（Claude Code `/bestar-task`）：纵向合并的目的仓、运单号等文本用于覆盖的每一行，合并的数量只记在第一行
> （`MERGED_CELL_VALUE_SHARED` / `TOTAL`，跨目的仓 `CROSSES_DESTINATION`，超上限 `LIMIT_EXCEEDED`）；样本 22 行空目的仓 → 0，
> 9 个目的仓分组、FC 行 2/6/7/11，体积少 0.02 CBM；其余 25 份样本 digest 不变。报告：
> `docs/reports/file-upload-04-merged-cells-verification.md`。

> 2026-12-18 规划（claude-code product planning）。用户报告：有些拆柜清单里多行 FBA 对应同一个目的仓，现在解析不正确。
> 规划时只读确认：现有真实样本中有一份就是这种版式，目的仓是**纵向合并单元格**，内置 parser 只在合并区域的第一行读到目的仓。
> 用户决定（2026-12-18）见"用户决定"一节。

## 优先级与前置任务

- 优先级：P1 导入正确性。错误的目的仓会直接影响托盘计算、拆柜报告、面单和 Amazon POD 候选行。
- 前置任务：无。规划时工作区干净（HEAD `cfa370b`），没有 OPEN 的开发 Task。
- 后续任务：无。不得自动开始其他 Task。
- 执行期间不能有其他会话在同一个工作区重建镜像或运行 Playwright。

## 用户报告与已确认现象

用户报告（2026-12-18）："有些拆柜清单中，存在多行 FBA 号，但是对应同一个目的仓，目前在解析的时候无法正确解析出这样的格式。"
用户补充：两种版式都有，一种是目的仓单元格合并，另一种是只在第一行写目的仓、下面留空（没有合并）。

规划时只读确认（Docker 内运行现有 parser，只记录计数）：

1. 样本：`samples/unloading-plans/` 中以 `UETU` 开头的清单（`apps/worker-python/tests/unit/test_shipment_line_fields.py` 已按完整文件名
   引用）。版式为内置 `UNLOADING_PLAN_CN`（sheet `派送计划 Unloading Plan`，表头第 2 行）。`samples/unloading-plans/` 的
   30 份清单（29 份 `.xlsx`、1 份 `.xls`）和本地 `storage/` 中的真实上传里，它是**唯一一份**在数据区、已映射的列上有纵向合并
   单元格的文件。
2. 数据区的纵向合并共 16 处：
   - `派送目的地` 4 处，共覆盖 22 行；
   - `运单号` 3 处，覆盖 8 行（一个运单号对应多个 FBA）；
   - `重量` 和 `体积` 各 1 处，同一组 3 行（一个数字是这 3 行的合计）；
   - 未映射的 `商业/私人派送地址`（4 处）和 `箱唛标签说明`（3 处）。
3. 现在的解析结果：31 行明细中，22 行报 `MISSING_DESTINATION`，并在目的仓汇总中被归成一个**空白目的仓**分组（22 行）；
   4 个 FC 目的仓分组各只有 1 行。`FC_FBA_COVERAGE` 中这份样本是 `(4, 4)`，按合并单元格正确读取应为 `(26, 26)`。
4. 合并覆盖的重量/体积单元格中，`.xlsx` 文件存了**看不见的 `0`**（read-only 模式能读到，Excel 只显示合并区域左上角的值）。
   于是这 2 行现在报 `ZERO_VOLUME_WITH_CARTONS`，各按 0.01 CBM 计入，柜体积合计多了 0.02 CBM；重量为空。
5. 根因：
   - `unloading_plan_cn.py`、`bestar_receiving.py` 用 `open_source_workbook(read_only=True)` 逐行读值，openpyxl read-only 模式不提供
     合并区域信息，parser 也没有任何合并单元格逻辑；
   - `parser_profiles/inspection.py` 已经能从 sheet XML 读出 `<mergeCell>`，但只用于 learning case 检查，没有共享给 parser。
6. 另外两种情况，规划时确认**不在本 Task 内处理**，只需要保证行为不变：
   - 横向（多列）合并的分段标题，例如一份真实上传中 `箱数/件数` 到 `体积` 三列合并成一个"加西"标签：现在作为无法解析的行跳过并给出
     warning，这是正确的；
   - 一个 FBA 单元格里写了多个 FBA（逗号分隔，均为 UPS 快递行）：现在保留原文并给出 `FBA_MULTIPLE_IN_CELL`，不变。
7. 已导入的柜：可以用现有的"重新解析"按钮重新解析；已经生成托盘的导入会得到现有的 `IMPORT_REPARSE_CONTAINER_IN_USE`，只能走
   修正流程或新建导入。本 Task 不改这条规则。

## 用户决定（2026-12-18）

1. **合并单元格**：合并区域的值适用于它覆盖的每一行（目的仓、运单号等文本字段）。
2. **没有合并、只是留空**：仍报 `MISSING_DESTINATION`，由办公室手工修正。不得自动沿用上一行的值，因为空白也可能是客户漏填。
3. **合并的数量（重量、体积、箱数）**：合计数只记在合并区域的第一行，其余行留空，并标注"与第 N 行合并"，不重复计算。
   Amazon POD 上其余行的重量由办公室按需填写。不按箱数比例拆分。

## 必须读取与使用

- `AGENTS.md`、`HANDOFF.md`、`CONTEXT.md`（"FBA Shipment ID"、目的仓相关术语）、`prompts/agents/business-logic-agent.md`
- `.codex/skills/unloading-excel-parser/SKILL.md`、`.codex/skills/bestar-domain/SKILL.md`、`.codex/skills/nestjs-prisma-api/SKILL.md`、
  `.codex/skills/nextjs-pwa-ui/SKILL.md`、`.codex/skills/qa-regression/SKILL.md`
- `prompts/tasks/AMZ-POD-01Shipment Line Fields Parser Contract.md`（shipment warning 只放在行上，不改变 parse status）、
  `prompts/tasks/FILE-UPLOAD-02Legacy XLS Unloading List Import.md`（`.xls` 读取与等价 fixture）
- Worker：
  - `apps/worker-python/src/worker_python/parser/{workbook_source,unloading_plan_cn,bestar_receiving,shipment_fields}.py`
  - `apps/worker-python/src/worker_python/parser_profiles/inspection.py`（`_merged_ranges_by_sheet`）
  - `apps/worker-python/tests/unit/{test_shipment_line_fields,test_xls_source}.py`、`tests/fixtures/xls_equivalence/`
- API：
  - `apps/api/src/imports/{imports.service.ts,worker-parser.service.ts,shipment-line-fields.ts}`
  - `apps/api/src/pallet-calculation/pallet-calculation.ts`
  - `apps/api/src/pod-documents/{pod-documents.service.ts,dto/pod-document.dto.ts}`
- Web：`apps/web/src/components/{imports/import-detail-flow.ts,containers/container-detail-flow.ts,pod/pod-flow.ts,parser-profiles/parser-profile-review-labels.ts}`、
  `apps/web/src/lib/i18n/{status-labels.ts,locales/en.ts,locales/zh.ts}`
- E2E：`docs/runbooks/web-e2e.md`、`apps/web/e2e/manifest.tsv`、`apps/web/e2e/fixtures/db-fixture.ts`、
  `apps/web/e2e/consolidated-container.spec.ts`（导入真实样本、改 SHA、清理的现成写法）

## 范围

1. **共享的合并区域读取**：在 `workbook_source` 提供一个函数，返回某个 sheet 的合并区域，`.xlsx`（read-only）和 `.xls`
   都走它。`.xlsx` 复用 inspection 现有的 sheet XML 读取方式，并把 inspection 改为调用这个共享函数，inspection 的输出不变。
   不得再写第二份 `<mergeCell>` 解析。
2. **内置 parser 应用合并规则**：`unloading_plan_cn` 和 `bestar_receiving` 都通过同一个共享函数应用下面"业务规则"。
3. **Parsed JSON 合同**：新增 warning code 和合并记录（见"数据与合同"）。
4. **API**：原样保存和返回新增的 warning 字段，包括行级 shipment warning 中的合并行号。目前 `sanitizeShipmentWarnings`
   只保留 `code`、`rowNumber`、`field`，需要扩展。
5. **Web**：导入详情、柜详情的行、Amazon POD composer 显示新 code 的本地化文案（中英文）。
6. **测试与文档**：见下文。

## 非目标

- 不处理"没有合并、只是留空"的目的仓（用户决定 2），也不提供批量填充目的仓的修正功能。
- 不改 parser profile mapping 引擎（ADR 0004：已批准的 profile 版本不可变）。现有 profile 样本的数据区没有纵向合并。
  如果以后有通过 profile 导入的合并版式，另开 Task，作为新合同版本中的可选项。
- 不拆分合并的数量，不估算每行的重量或体积。
- 不改托盘计算规则、零体积规则、重新解析规则（`IMPORT_REPARSE_CONTAINER_IN_USE`）和重复导入规则。
- 不批量重新解析历史导入，也不提供这类脚本。
- 不改 schema，不加 migration，不升级 `parserVersion`（与 FILE-UPLOAD-02/03 一致；新旧结果用 `rawMetadata.mergedCells` 区分）。

## 业务规则

1. **哪些合并需要展开**：起始行在表头行之后（数据区）、只占**一列**、并且该列映射到 parser 字段的纵向合并区域。
   以下情况保持现有行为（只有左上角有值）：
   - 横向或多列合并，例如分段标题；
   - 表头区域内或跨越表头行的合并；
   - 没有映射到任何字段的列。
2. **以原始单元格判断行类型**：空行、合计行、无法解析的行，先按原始单元格值判断，判断方式不变。展开只作用于已判定为明细的行。
   合并区域的第一行（锚点行）如果不是明细行，这个区域就不展开，被覆盖的行保持现有行为。
3. **被覆盖单元格中的隐藏值一律忽略**：被覆盖的单元格只取合并区域的值（文本字段）或视为共用（数量字段），不使用文件中存的隐藏值。
4. **文本字段**（目的仓、运单号、FBA、PO#/Ref#、派送方式、备注等）：锚点行的值用于每个被覆盖行。之后的处理照旧，包括目的仓加运单号后缀、
   快递承运商检查、FBA/Ref# 规范化和 shipment warning。不另加 warning，这就是表格本身的意思。
5. **数量字段**（箱数、重量、体积）：
   - 锚点行保留合计值。被覆盖行的该字段为空，不报 `MISSING_CARTONS`、`MISSING_VOLUME`、`WEIGHT_MISSING`，也不触发
     `ZERO_VOLUME_WITH_CARTONS`。目的仓汇总里只计一次；
   - 被覆盖行记 `MERGED_CELL_VALUE_SHARED`，锚点行记 `MERGED_CELL_VALUE_TOTAL`，都带上字段名和合并区域的首、末行号。
     放在哪里按下表，不在表中的组合不产生：

     | 字段 | 顶层 parse warning（导入详情） | 行级 shipment warning（柜详情行、POD） |
     | --- | --- | --- |
     | 箱数 | 被覆盖行 `SHARED` | 被覆盖行 `SHARED`，锚点行 `TOTAL` |
     | 体积 | 被覆盖行 `SHARED` | 无（POD 不印体积） |
     | 重量 | 无（重量不属于 AGENTS.md 第 5 条的必需字段） | 被覆盖行 `SHARED`，锚点行 `TOTAL` |

     箱数、体积属于 AGENTS.md 第 5 条的必需字段，所以进入顶层，与现有 `MISSING_*` 同级；箱数、重量会印在 POD 上，所以进入行级。
     按 AMZ-POD-01 的决定，shipment warning 不改变 parse status。
6. **跨目的仓的数量合并**：数量合并区域覆盖的行（按规则 4 展开后）属于不同目的仓时，合计仍只记在锚点行（计入锚点行的目的仓），
   并在锚点行给出顶层 warning `MERGED_CELL_VALUE_CROSSES_DESTINATION`（带字段名和首、末行号），由办公室修正。不得静默分摊。
7. **上限**：一个 sheet 的合并区域数量超过 inspection 现有上限（`maxMergedRangesPerSheet`，默认 5000）时不展开，给出 warning
   `MERGED_CELL_LIMIT_EXCEEDED`，不得静默。
8. **原始数据**：`raw_json` 照旧保存文件中的原始单元格值（包括隐藏值和空值），不写入展开后的值。原始文件不变。
9. **空白目的仓**：没有合并的空白目的仓单元格仍报 `MISSING_DESTINATION`（用户决定 2）。

## 数据与合同

- 新 stable code：`MERGED_CELL_VALUE_SHARED`、`MERGED_CELL_VALUE_TOTAL`、`MERGED_CELL_VALUE_CROSSES_DESTINATION`、`MERGED_CELL_LIMIT_EXCEEDED`。
  顶层 issue 和行级 shipment warning 各自沿用现有的命名风格（`row_number` / `rowNumber`），新增字段带合并区域的首、末行号，
  例如 `mergedFirstRow`、`mergedLastRow`（具体字段名由实现决定，但必须是数据，不是句子）。
- `rawMetadata.mergedCells`：本次展开的合并区域列表，每项包括 sheet、区域（如 `G4:G16`）、字段、文本或数量、首行和末行。
  解析结果中这个字段总是存在，没有合并时是空列表。
- API：
  - 导入 warning 和 `ContainerLine.shipmentWarnings` 保存并返回这些字段（安全整数，不合法时丢弃该字段，不丢弃 warning）；
  - POD 候选行和 revision 行的 warning 同样返回这些字段；
  - JSON 列已有，不改 schema。

## i18n 硬门禁

- Worker/API 只返回 stable code、字段名和行号，不返回中英文句子。`ParseIssue.message` 仍是英文技术说明，不能显示在 UI 上。
- Web 新文案同时进入 `en.ts` 和 `zh.ts`，并加到所有能显示这些 code 的映射中（导入详情、柜详情、POD composer；如果 profile review
  也会显示内置 parser 的 code，一并加上）。字段名要本地化（箱数/重量/体积），不显示 `weightKg` 之类的内部名。
  - `MERGED_CELL_VALUE_SHARED`：例如"{字段}与第 {first} 行合并（第 {first}–{last} 行共用一个值）"；
  - `MERGED_CELL_VALUE_TOTAL`：例如"{字段}是第 {first}–{last} 行的合计"；
  - `MERGED_CELL_VALUE_CROSSES_DESTINATION`：例如"第 {first}–{last} 行合并的{字段}跨了不同目的仓，已全部计入第 {first} 行"；
  - `MERGED_CELL_LIMIT_EXCEEDED`：例如"合并单元格过多，未展开，请核对"。
  - 先在 `zh.ts` 中查"合并""合计"的现有译法。英文用 merged / total 一类的平实说法。
- POD composer：被覆盖行的重量为空且未手填时，显示 `MERGED_CELL_VALUE_SHARED`，**不再**显示通用的"缺少重量"；锚点行在重量
  未改动时显示 `MERGED_CELL_VALUE_TOTAL`。
- 切换语言后同一时刻只显示一种语言。运行 catalog parity / i18n 测试，并用 Playwright 中英文各检查一次。

## 修改前必须建立的红灯

在改 parser 之前，先写测试并在旧代码上确认失败（记录失败输出）：

1. Worker：上述样本解析后，22 行目的仓为空、目的仓汇总有空白分组、"用户报告与已确认现象"第 4 条所说的 2 行报 `ZERO_VOLUME_WITH_CARTONS`。
   新测试按"验收标准"第 1 条断言，必须失败。
2. Worker：`.xlsx` read-only 打开后取不到合并区域（证明共享函数是必需的）。
3. API E2E：通过 API 导入这份样本的派生副本（改 SHA 的写法见 `consolidated-container.spec.ts` 或 FILE-UPLOAD-03 的 API gate），
   柜目的仓中有空白目的仓，托盘计算有 `MISSING_DESTINATION`。

## 验收标准

1. 样本解析结果（只在测试和报告中记录计数，不记录 FC 代码、FBA、Ref#、运单号）：
   - 明细行数仍为 31；
   - 来自合并区域的 22 行全部有目的仓，目的仓汇总中**没有空白分组**，分组数从 10 变为 9；
   - 4 个 FC 目的仓的行数分别为 2、11、7、6，`FC_FBA_COVERAGE` 为 `(26, 26)`；
   - 箱数合计不变；体积合计等于 Excel 中可见值之和，比现在少 0.02 CBM，"用户报告与已确认现象"第 4 条所说的 2 行不再报 `ZERO_VOLUME_WITH_CARTONS`；
   - 这 2 行的体积有顶层 `MERGED_CELL_VALUE_SHARED`，重量有行级 `MERGED_CELL_VALUE_SHARED`；锚点行的重量有行级
     `MERGED_CELL_VALUE_TOTAL`。首、末行号正确；
   - 运单号合并覆盖的 8 行都有运单号；
   - `rawMetadata.mergedCells` 列出被展开的区域（4 处目的仓、3 处运单号、重量和体积各 1 处），未映射列和表头区域不在其中；
   - `raw_json` 与现在完全相同。
2. 把这份样本加入 `tests/fixtures/xls_equivalence/convert-xlsx-to-xls.sh` 的 `SOURCES` 和 `XLS_EQUIVALENCE_FIXTURES`。生成的 `.xls`
   与 `.xlsx` 解析出的明细、汇总和 warning 相同（允许现有 README 记录的空值差异）。
3. 其余 25 份样本的 `LEGACY_OUTPUT_SHA256` 和 `FC_FBA_COVERAGE` **全部不变**。只有这份样本的 digest 因本 Task 改变：测试中加注释
   指向 FILE-UPLOAD-04，报告中写出新旧 digest。`FC_FBA_COVERAGE` 的独立计数方法也要按合并单元格计数，不能直接抄 parser 的结果。
4. 没有合并的空白目的仓仍报 `MISSING_DESTINATION`（合成 fixture + 现有样本的 digest 不变共同证明）。
5. 合成 fixture（文件名或测试名标明 synthetic，只用于边界逻辑）覆盖以下情况：
   - 横向多列合并的分段标题不展开，行为与现在相同；
   - 锚点行是合计行或空行时不展开；
   - 表头区域的合并被忽略；
   - 被覆盖单元格存了隐藏值时，按合并区域取值；
   - 箱数合并：两个顶层/行级 code 都正确，POD 字段只在锚点行有值；
   - 数量合并跨目的仓时给出 `MERGED_CELL_VALUE_CROSSES_DESTINATION`，值只计一次；
   - 超过上限时给出 `MERGED_CELL_LIMIT_EXCEEDED` 且不展开；
   - `bestar_receiving` 的数量合并走同一个共享函数，并且它的真实样本 digest 不变。
6. 合并区域只有 `workbook_source` 中的一份读取实现；inspection 改为调用它，现有 inspection / fingerprint 测试全部通过，输出不变。
7. API：
   - E2E 导入样本的派生副本：没有空白目的仓，托盘计算没有 `MISSING_DESTINATION`，4 个 FC 目的仓的行数与第 1 条一致；
   - 行级 shipment warning 带合并行号；
   - 某个 FC 的 POD 候选行包含被覆盖的行，并带 `MERGED_CELL_VALUE_SHARED` / `TOTAL`；
   - `sanitizeShipmentWarnings` 有单元测试：字段合法时保留，不合法时只丢弃该字段。
8. 重新解析：一个已导入、还没有托盘的旧导入重新解析后得到新结果；已有托盘时仍返回 `IMPORT_REPARSE_CONTAINER_IN_USE`
   （现有测试通过即可，不改这条规则）。
9. Web：
   - 导入详情、柜详情、POD composer 中，新 code 的中英文文案正确，每次只显示一种语言；
   - POD composer 被覆盖行显示"与第 N 行合并"而不是"缺少重量"；手填重量后提示消失；
   - 新增 Playwright spec（例如 `merged-cell-destination.spec.ts`，登记到 `manifest.tsv`），en 和 zh-CN 各跑一次，
     运行前后无残留（`RESIDUE` 0）。
10. 拆柜报告和面单用这个柜的数据生成时，目的仓分组与第 1 条一致，没有空白目的仓（API E2E 或 worker 集成测试证明）。
11. Worker、API、Web 全部测试通过；没有 schema 改动和 migration；`git diff --check` 干净。

## 测试命令（Docker）

```bash
C="docker compose -f infra/docker/compose.local.yml"
$C up -d --build worker-python api web
$C restart nginx
$C exec -T worker-python uv run pytest tests/unit -q -k "merged or shipment_line or xls or inspection or fingerprint"
$C exec -T worker-python uv run pytest
$C exec -T worker-python uv run ruff check src tests
$C exec -T api pnpm --filter api lint        # --fix 只在容器内生效，需要保留的格式修正写回源码
$C exec -T api pnpm --filter api typecheck
$C exec -T api pnpm --filter api test --runInBand
$C exec -T api pnpm --filter api test:e2e --runInBand
$C exec -T web pnpm --filter web lint
$C exec -T web pnpm --filter web typecheck
$C exec -T web pnpm --filter web test
$C --profile e2e build e2e-web
scripts/run-web-e2e.sh --check
scripts/run-web-e2e.sh merged-cell-destination consolidated-container file-upload-xls pod-documents locale-switch
scripts/healthcheck.sh
git diff --check
```

- `.xls` 等价 fixture 的生成命令见 `apps/worker-python/tests/fixtures/xls_equivalence/README.md`（`report-visual` profile）。
  生成后要重建 `worker-python`、`api` 和 `e2e-web`，因为它们的镜像里带着 `samples/`。
- Playwright 只经 `scripts/run-web-e2e.sh` 运行（凭据由用户在自己的 shell 中 export，不写进文件）。在 zsh 中用 `bash -c`
  或函数包装 `$C`。改了 `e2e/` 下的文件，要在 `e2e-web` 镜像中跑 eslint 和 tsc。

## 文档同步

- 新建 `docs/reports/file-upload-04-merged-cells-verification.md`，并在 `.gitignore` 加 `!` 白名单。内容包括：
  - 红灯输出、修复前后的计数对比（第 1 条各项）、新旧 digest；
  - 全部样本的合并区域扫描结果（只写计数和列名）；
  - 新 code 一览及其出现的位置（顶层 / 行级）；
  - 没有合并的空白目的仓仍需手工修正的说明。
- `docs/runbooks/warehouse-operator-manual.md` 的 "Office Workflow" 下加一小节"合并单元格的清单"，说明：
  - 合并的目的仓会自动用到每一行，空白的不会；
  - "与第 N 行合并"的含义，以及 POD 上怎样补重量；
  - 旧导入怎样重新解析，已有托盘时为什么不能重新解析。
- `.codex/skills/unloading-excel-parser/SKILL.md`：在规则部分加一条合并单元格规则，指向共享函数。
- 更新本 Task 状态、任务索引和完成度报告。

## 待决问题（不阻塞执行，按默认值做）

1. 没有合并、只是留空的版式：按用户决定仍报缺失。办公室目前在目的仓层面修正，不能按行批量填充目的仓。
   如果手工修正太费时间，另开需求讨论"按行修正目的仓"，不在本 Task 内处理。
2. 生产上已经导入的合并版式清单：没有托盘的可以由办公室重新解析；已有托盘的维持现状。本 Task 不提供批量处理。

## 不要踩的坑

- 不要在打开 workbook 时改成 `read_only=False` 来拿合并区域：大文件会慢很多，`.xls` 路径也不同。用共享函数读取 XML。
- 不要把被覆盖单元格的隐藏 `0` 当成数据，这正是现在多算 0.02 CBM 的原因。
- 不要把展开后的值写进 `raw_json`。
- 不要因为样本 digest 变了就重算全部 digest：只允许这一份样本改变，其余 25 份必须原样通过。
- 不要在测试、报告或 handoff 中写出 FC 代码、FBA、Ref#、运单号或地址，只写计数。
- 导入同一份样本需要改 SHA（重复导入按 SHA 判断，包括已删除的记录）；E2E 结束要按 `db-fixture.ts` 的方式清理。
- `up -d --build api web` 后先 `restart nginx` 再跑 Playwright，否则可能 502。

## 终态规则

- `DONE`：全部验收标准通过，测试真实运行。本 Task 没有必须的外部验收项；办公室用真实新清单复核属于建议，不阻塞 `DONE`。
- `BLOCKED`：只有出现无法在本 Task 范围内解决的产品缺陷或环境问题时才可以用，写清原因和建议的新 Task。
- 不得自动开始下一个 Task。

## 完成证据（2026-12-18）

- Worker：唯一的合并区域读取 `workbook_source.read_merged_ranges`（`.xlsx` XML、`.xls` BIFF8），inspection 改为调用它（新旧 inspection
  对 36 个文件、两种上限共 72 次输出完全相同）；规则在 `parser/merged_cells.py`，两个内置 parser 共用；托盘计算读
  `rawMetadata.mergedCells`，被覆盖的体积行不触发 0.01 CBM 规则（实现中发现：只改 parser 时托盘结果仍多 0.02 CBM，已补红灯和修复）。
- 红灯：worker 6 个用例 + `ImportError`（共享函数不存在）+ 托盘 3 处断言在旧代码上失败；API E2E 在旧 `api` 镜像上 4/4 失败
  （空目的仓、面单 10 个分组含空白、POD 候选缺被覆盖行）。输出摘要见报告第 2 节。
- API：`sanitizeShipmentWarnings` 保留合法合并行号（单元测试）；POD 候选/revision warning 带 `field` 和合并行号；被覆盖行重量为空时
  `SHARED` 替代 `WEIGHT_MISSING`，锚点行未改时 `TOTAL`（`pod-rules.spec.ts`）。新 E2E `test/merged-cell-destination.e2e-spec.ts`。
- Web：`lib/i18n/merged-cell-labels.ts` 统一文案，导入详情、柜详情、POD composer 使用；en/zh 新键；新 Playwright spec
  `e2e/merged-cell-destination.spec.ts`（已登记 `manifest.tsv`）。
- 测试（Docker，最终镜像）：worker `pytest` 470 passed，指定子集 170 passed，ruff、mypy（7 个改动模块）通过；API lint 0、typecheck 0、
  unit 62/548、`test:e2e --runInBand` 29/189；Web lint 0、typecheck 0、test 349/349；`e2e/` eslint、tsc 通过；runner
  `fu04-20261218b`：`merged-cell-destination` PASS（en、zh-CN），`fu04-20261218c`：`consolidated-container`、`file-upload-xls`、
  `pod-documents`、`locale-switch` PASS，行数与文件数前后不变；healthcheck 通过；`git diff --check` 无输出。
- 没有 schema、migration、`parserVersion`、parser profile 或依赖改动。

# 执行 FILE-UPLOAD-02：Legacy XLS Unloading List Import

## 优先级与执行状态

- 优先级：P1。部分客户只提供旧版 Excel 97-2003（`.xls`，BIFF8）格式的拆柜原始清单，
  目前系统只接受 `.xlsx`，办公室需要先手工另存为 `.xlsx`。
- Task-Status: DONE（2026-12-11，`/bestar-task` 交互执行；验证报告 `docs/reports/file-upload-02-xls-import-verification.md`）
- 前置任务：无代码前置。不得重开 `FILE-UPLOAD-01` 或 `AMZ-POD-*`。
- 后续任务：`FILE-UPLOAD-03`（让样本中的新版式能被解析）。
- 本 Task 只交付"`.xls` 文件能和 `.xlsx` 一样上传、保存、检测、解析、回填"的**文件格式支持**，
  不新增或修改任何版式的解析规则。

## 用户需求（2026-12-11）

> 导入原始清单的时候增加一个 xls 格式的文件导入，目前只支持 xlsx。

## 真实样本

- `samples/unloading-plans/ECMU6316061B.xls`（git-ignored，真实客户数据，只读）。
  - 规划时用 `xlrd` 只读确认：文件以 OLE2 CFB 文件头 `D0 CF 11 E0` 开头，BIFF 版本 80，含 2 个可见 sheet，
    没有合并单元格，单元格类型为空、文本、数字和错误。
  - 它是一种**新版式**（见 `FILE-UPLOAD-03`），现有内置 parser 不认识这种版式是预期结果。
- 等价性证明：把现有真实 `.xlsx` 样本在 Docker 中（已有 `report-visual-test` 镜像，含 `libreoffice-calc`）用 LibreOffice 转成 `.xls`，作为
  "同一份内容、两种文件格式"的对照 fixture。这类 fixture 只用来证明两种格式的解析结果相同，
  不得冒充客户提供的原始 `.xls`。转换脚本和 fixture 说明要写进测试目录。

## 必须读取

- `AGENTS.md`、`HANDOFF.md`、`CONTEXT.md`
- `.codex/skills/unloading-excel-parser/SKILL.md`、`.codex/skills/nestjs-prisma-api/SKILL.md`、
  `.codex/skills/nextjs-pwa-ui/SKILL.md`、`.agents/skills/tdd/SKILL.md`
- `prompts/tasks/FILE-UPLOAD-01Unicode Original Filename Integrity Regression.md`（文件名规范化合同不能回退）
- `apps/api/src/imports/imports.service.ts`（`validateXlsx`、`canonicalizeUploadFilename(..., '.xlsx', ...)`、
  `projectCanonicalFilename(..., '.xlsx')`、原始文件保存）、`imports.controller.ts`
- `apps/api/src/imports/shipment-fields-backfill.ts`（回填会重新解析原始文件）
- `apps/worker-python/src/worker_python/parser/{detector,unloading_plan_cn,bestar_receiving}.py`
- `apps/worker-python/src/worker_python/parser_profiles/{inspection,mapping}.py`（这两个文件分别用
  data-only 和 formula 两种方式打开 workbook）
- `apps/worker-python/src/worker_python/wage/legacy_xls.py`（项目已有的 BIFF 处理经验；`xlrd` 已是依赖）
- `apps/web/src/lib/i18n/locales/{en,zh}.ts`（已有多条 "Only .xlsx …" 文案）

## 业务规则

1. 接受的文件格式：`.xlsx`（OOXML zip）和 `.xls`（BIFF8，OLE2 CFB 文件头）。不接受 `.xlsm`、`.xlsb`、
   `.csv`、加密文件或含宏的文件。
2. 以**文件内容**判定格式，扩展名必须与内容一致：
   - 内容是 zip 而扩展名为 `.xls`，或内容是 CFB 而扩展名为 `.xlsx`，返回 `IMPORT_FILE_CONTENT_MISMATCH`；
   - 扩展名为 `.xls`、但内容是 HTML 或 XML 伪装的表格，返回 `IMPORT_FILE_CONTENT_MISMATCH`；
   - 加密的 `.xls`（FILEPASS）返回 `IMPORT_FILE_ENCRYPTED`；
   - 含 VBA 宏的 `.xls` 返回 `IMPORT_FILE_MACRO_NOT_ALLOWED`。
   
   不得静默改扩展名后继续导入。
3. 原始字节原样保存，SHA-256 按原始字节计算。重复导入检测对 `.xls` 同样有效。
   同一份内容的 `.xls` 和 `.xlsx` 字节不同，SHA 也不同，不视为重复，这是预期行为。
4. 原始文件名的扩展名保持用户上传时的 `.xls`，`FILE-UPLOAD-01` 的 Unicode 文件名合同不变。
   列表、详情和下载都显示并返回原扩展名，下载时的 Content-Type 与格式一致。
5. Worker 读取 `.xls`：用 `xlrd` 读取，在内存中转换成一个规范化的 openpyxl workbook，再交给现有的
   detector、内置 parser 和 parser profile。parser 本身不分格式，不复制两套解析逻辑。转换要求：
   - 保留 sheet 名称、顺序和可见性，以及单元格坐标；
   - 文本保持原样；
   - 数字保持原值，不经过格式化文本。整数值的 float（如 `4.0`）与 `.xlsx` 路径的处理方式一致；
   - 日期格式的数字用 workbook 的 datemode 转成 datetime；
   - 布尔值保持原样；错误单元格转成 `None`，并给出 warning `XLS_CELL_ERROR`（附 sheet 和坐标）；
   - 有合并单元格时保留合并区域。
   
   `.xls` 没有缓存公式之外的公式文本，parser profile 的 formula workbook 使用同一个规范化 workbook；
   这一点要在 profile 的 inspection 结果中标明 `sourceFormat: XLS`。
6. 结构指纹（parser profile 的 structural fingerprint）对同一内容的 `.xls` 和 `.xlsx` 必须相同，
   这样已批准的 profile 对两种格式都适用。如果做不到，必须在 profile 上记录格式并说明原因，
   不得让同一版式因为文件格式不同而被当成新版式。
7. 解析失败时与 `.xlsx` 走同一套流程：显示 stable code，可以进入 parser learning case；
   原始 `.xls` 在 learning case 中可以下载。
8. 规模上限与 `.xlsx` 相同（50 MB、行列数上限），转换必须在限定时间内完成，超时返回 stable code。
9. `AMZ-POD-03` 的回填命令对 `.xls` 原始文件同样有效。
10. 不改变现有 `.xlsx` 的任何解析结果。

## 范围

- API：格式检测（magic bytes）和扩展名校验、stable code、文件名规范化支持两种扩展名、
  下载 Content-Type、Swagger/DTO 说明。
- Worker：`.xls` → 规范化 workbook 的读取层，接入 detector、内置 parser、parser profile inspection/mapping、
  回填和 learning case replay。
- Web：上传控件的 `accept` 改为同时接受 `.xlsx` 和 `.xls`；所有提到 ".xlsx" 的可见文案、错误映射和
  空状态同步修改，并在 `en.ts` 与 `zh.ts` 中同时更新。

## 非目标

- 不解析 `ECMU6316061B.xls` 的新版式（见 `FILE-UPLOAD-03`）。
- 考勤导入、Warehouse List 导入、POD 模板不在本 Task 范围；它们各自的格式合同不变。
- 不支持 `.xlsm`、`.xlsb`、`.csv`、`.ods`。
- 不在服务器上调用 LibreOffice 做运行时转换。LibreOffice 只用于测试 fixture 的生成。

## 修改前必须建立的红灯

1. API E2E：上传 `ECMU6316061B.xls`，期望结果是导入记录被创建、原始字节被保存。当前会返回
   `INVALID_IMPORT_FILE_TYPE`，因此测试应当失败。
2. Worker：对 LibreOffice 转出的 `.xls` 对照 fixture 运行解析，期望 parsed JSON 与对应 `.xlsx` 相同。
   当前会失败。

## 验收标准

1. 至少 3 个真实 `.xlsx` 样本转出的 `.xls` 对照 fixture，parsed JSON 与原 `.xlsx` 完全一致
   （包括 lines、destination summaries、warnings、shipment fields），只有 `sourceFormat` 等文件格式元数据可以不同。
2. `ECMU6316061B.xls` 可以上传、保存、下载（字节和 SHA 一致），检测结果为"版式未识别"这类 stable code，
   不会抛出未处理异常，并可以进入 parser learning case。
3. 规则 2 的每个负向用例都有测试：内容与扩展名不一致、伪装成 `.xls` 的 HTML、加密 `.xls`、含宏 `.xls`、空文件。
   负向 fixture 要在测试中明确标注为合成文件。
4. 结构指纹规则 6 有测试。
5. 回填命令对 `.xls` 导入有测试。
6. 现有 `.xlsx` 的 worker、API 和 Web 测试全部通过，且结果不变。
7. Web：上传 `.xls` 的 Playwright 用例在中英文下各跑一次；文案中不再只写 ".xlsx"；
   没有混合语言，也没有缺失的翻译。

## Strict i18n 硬门禁

- API 只返回 stable code（`IMPORT_FILE_CONTENT_MISMATCH`、`IMPORT_FILE_ENCRYPTED`、
  `IMPORT_FILE_MACRO_NOT_ALLOWED`、`XLS_CELL_ERROR` 等）和原始数据。现有响应中的英文 `message` 不能被 Web 直接显示。
- Web 的所有可见文案（包括上传说明、`accept` 相关提示、错误、toast、空状态、aria、title）同时更新
  `en.ts` 和 `zh.ts`，先查找已有译法，例如"拆柜清单"。
- 运行 catalog parity 和 unmanaged-string 测试，以及导入页面的 locale-switch 检查。

## 测试命令

```bash
C="docker compose -f infra/docker/compose.local.yml"
$C up -d --build api web worker-python
$C exec -T worker-python uv run pytest tests/unit -q -k "xls or detector or parser or profile"
$C exec -T worker-python uv run pytest
$C exec -T api pnpm --filter api lint
$C exec -T api pnpm --filter api typecheck
$C exec -T api pnpm --filter api test --runInBand
$C exec -T api pnpm --filter api test:e2e --runInBand
$C exec -T web pnpm --filter web lint
$C exec -T web pnpm --filter web typecheck
$C exec -T web pnpm --filter web test
$C --profile e2e build e2e-web
$C --profile e2e run --rm -T e2e-web <导入相关 spec> --project=chromium
```

## 终态规则

全部验收标准通过后可写为 `DONE`。测试、报告和 handoff 中不得出现真实样本里的 FBA、Ref#、JOB NO. 或收货信息，
只能记录文件名、计数和 hash。

## 执行结果（2026-12-11）

- 终态：`DONE`。7 条验收标准全部由 Docker 内的自动化测试覆盖，证据见
  `docs/reports/file-upload-02-xls-import-verification.md`。
- 实现要点：API 按 magic bytes 和 OLE2/BIFF8 记录判定格式（新 stable code 见规则 2）；新增
  `GET /api/imports/:id/original` 下载原始字节；Worker 新增 `parser/workbook_source.py`，detector、内置 parser、
  profile inspection/mapping 统一经它打开 workbook；`.xls` 的 inspection 标 `sourceFormat: XLS`，
  `workbookType` 保持 `OOXML_XLSX`，结构指纹与 `.xlsx` 相同。
- 对照 fixture：5 份真实 `.xlsx` 的 LibreOffice 转换（转换脚本和说明在
  `apps/worker-python/tests/fixtures/xls_equivalence/`）。其中 1 份因 LibreOffice 丢弃空字符串/空格式单元格，
  只在 raw_json 中忽略空值键，其余 4 份严格相等。
- 有意改变的行为：内容不是 zip 的 `.xlsx`（例如文本）现在在上传时返回 `IMPORT_FILE_CONTENT_MISMATCH`，
  不再先入库再解析失败；相关 3 个旧测试已按此更新。
- 后续：`FILE-UPLOAD-03`。

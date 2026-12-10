# 执行 AMZ-POD-02：Delivery Order Layout Contract, PDF and Excel Renderer

## 优先级与执行状态

- 优先级：P1。Phase 0 的生成物证明。
- Task-Status: DONE
- 前置任务：`AMZ-POD-01` DONE。
- 后续任务：`AMZ-POD-03`。
- 本 Task 只在 Worker 内实现"JSON payload → Delivery Order PDF + 可编辑 Excel"，不做数据库、API 或 Web。
- 2026-12-10 用户决定：每个 revision 同时输出 PDF（正式打印件）和可编辑 Excel。

## 必须读取

- `AGENTS.md`、`HANDOFF.md`
- `docs/product/08-amazon-pod-delivery-order.md`（尤其 Real Inputs、Business Rules 2/6/11–14、
  Output Format Decision）
- `docs/adr/0002-printing-strategy.md`
- `.codex/skills/pallet-label-generator/SKILL.md`（WeasyPrint/条码经验）、`.agents/skills/tdd/SKILL.md`
- `anthropic-skills:xlsx`（只读分析模板）、`anthropic-skills:pdf`（读取样本 PDF）
- `samples/templates/POD 模版.xlsx`、`samples/pods/YEG2-1.pdf`（真实业务数据，只读）
- `apps/worker-python/src/worker_python/labels/`（现有 PDF 生成方式）

## 范围

1. 从模板 `1Page`–`4Page` 与 `YEG2-1.pdf` 冻结 layout contract，写进
   `apps/worker-python/src/worker_python/pod/layout_contract.md`（英文）。内容包括：
   - 纸张：US Letter portrait、页边距、列宽比例和字体；
   - 每页明细行容量：第 1 页与后续页分别从模板实测得出，不得猜测；
   - 表头（`DELIVERY ORDER`、`Fulfillment Center:` + 地址、`n OF N`）、列标题和合并规则；
   - 按柜分组：柜号和 Pallet Count 在该柜所有行上纵向合并；
   - `Delivery Date` 列纵向合并，显示打印时间文本；
   - `Total` 行（托盘合计、箱数合计）；
   - 页脚：FC 代码、ISA ID、ISA 条码、`AMAZON Please stamp and sign:`、`Time In`、`Time Out`。
   
   多页时，由本 Task 从 `2Page`–`4Page` 确定 Total 与页脚出现在哪一页、表头是否每页重复。
2. 条码：从样本识别条码类型（预期为 Code 128）。用确定性的库生成矢量条码，并证明解码后
   等于 ISA ID。
3. 一个柜跨页时：柜号与托盘数在每一页的片段都要显示，或按 contract 中写明的规则处理；
   不得出现某页柜号单元格为空的情况。
4. 实现 `render_delivery_order_pdf(payload) -> bytes`、`render_delivery_order_xlsx(payload) -> bytes`，以及一个
   CLI 子命令（例如 `unloading-worker pod-render --input payload.json --pdf out.pdf --xlsx out.xlsx`），
   供 `AMZ-POD-05` 调用。两种输出共用同一份 payload 校验和分页逻辑。
   - payload 为纯数据：FC 代码与地址、ISA、打印时间文本、按柜分组的行和托盘数；
   - 合计由 renderer 根据 payload 重新计算，并与 payload 中提供的合计核对，不一致时以
     stable code 失败。
5. 文本过长（地址、Ref#）时缩小字号或折行，不得溢出单元格；规则写进 contract。
6. 可编辑 Excel：
   - 从 `samples/templates/POD 模版.xlsx` 派生一份**脱敏版式工作簿**，放在
     `apps/worker-python/templates/pod/amazon-delivery-order-layout-v1.xlsx`，并附 manifest（版本、SHA-256、
     页块行范围、单元格坐标）。派生时：
     - 只保留一个页块（取自 `1Page`/`2Page` 的版式），删除 `shipments-template` 和 `Warehouse List` sheet；
     - 删除外部链接（`externalLinks`）、粘贴图片和所有业务值，包括 FC 代码、ISA、日期、样例 FBA 和托盘数。
     
     脱敏结果要逐项检查并写进报告。原始模板不修改，也不在运行时使用。
   - 生成时写入值，不写跨 sheet 公式；只有 `Total` 行使用本 sheet 内的 `SUM` 公式，编辑数字后合计会自动更新。
   - 柜号和托盘数单元格按柜纵向合并，`Delivery Date` 按页合并，与 PDF 一致。
   - 多页时按页块重复，并插入分页符。打印设置为 US Letter portrait、宽度适配一页，打印区域覆盖全部页。
   - ISA 条码以系统生成的 PNG 图片嵌入页脚位置，图片解码后等于 ISA ID。
   - 输出文件中不得含外部链接、宏、隐藏 sheet 或个人信息元数据（作者统一写系统名）。
7. 生成必须原子：任一文件失败时两个都不输出，返回 stable code（如 `POD_RENDER_XLSX_FAILED`）。

## 非目标

- 不修改原始 Excel 模板，运行时不读取它；不保留模板中的外部链接和粘贴图片。
- Excel 中的修改不回写系统。
- 不做 `YEG2-2` 版式。
- 不接数据库或队列。

## 修改前必须建立的红灯

先写 golden 测试，用**脱敏** payload：FBA 使用格式合法的假号，并在测试中明确标注为 synthetic；
真实样本只用于人工比对布局，不进入 fixture。覆盖：

- 1 柜 1 行；
- 4 柜 30 行（与 `YEG2-1` 结构相同）；
- 恰好等于第 1 页容量的行数，以及容量 +1；
- 一个柜跨页；
- 120 行（多页）。

测试断言页数、每页行数、合计、`n OF N` 和条码解码结果。实现前这些测试应当失败。

## 验收标准

1. 上述所有用例生成 PDF。用 PyMuPDF/pdfplumber 提取文字，结构断言通过。
2. 在 Docker 中把 PDF 转为 PNG，与 `YEG2-1.pdf` 逐项比对版式（列序、合并、表头、页脚），
   比对结论写进 `docs/reports/amz-pod-02-renderer-verification.md`。报告中不出现真实业务号码。
3. 条码可解码，解码结果等于 ISA ID（PDF 与 Excel 都要验证）。
4. Excel：
   - openpyxl 重新打开后，单元格值、合并区域、分页符、打印设置都符合 contract；
   - 包内没有 `externalLinks`、`vbaProject`，没有残留的模板业务值；
   - 修改一个箱数后，用 LibreOffice headless 重算，`Total` 正确；
   - Excel → PDF → PNG 与本 Task 生成的 PDF 版式一致，比对结论写进报告。
5. 渲染两次结果字节一致，或在排除元数据时间戳后一致（PDF 与 Excel 分别验证）。
6. 脱敏版式工作簿的 SHA 与 manifest 一致，并加入 `.gitignore` 白名单后被 Git 跟踪。
7. Worker 全量测试通过。

## Strict i18n 硬门禁

- PDF 是英文业务单据，内容不随 Web locale 改变，不得出现中文 UI 文案。
- Renderer 的错误只返回 stable code，例如 `POD_RENDER_TOTAL_MISMATCH`、`POD_RENDER_PAYLOAD_INVALID`。
- 本 Task 不新增 Web 文案。

## 测试命令

```bash
C="docker compose -f infra/docker/compose.local.yml"
$C up -d --build worker-python
$C exec -T worker-python uv run pytest tests/unit -q -k pod
$C exec -T worker-python uv run pytest
```

## 终态规则

打印机实际打印和 Microsoft Excel 打开/编辑/打印属于外部验收，在 `AMZ-POD-07` 关闭。本 Task 只要全部自动化验收通过即可写为 `DONE`。

## 完成记录（2026-12-10）

- 终态：`DONE`。打印机实际打印、Microsoft Excel 打开/编辑/打印和 ISA 条码现场扫描留在 `AMZ-POD-07`。
- Layout contract：`apps/worker-python/src/worker_python/pod/layout_contract.md`（英文）。从模板实测得出的结论：
  - `1Page`–`4Page` 每页都是同一个 44 行页块：表头 1–3 行，明细 4–38 行（**每页 35 行，第 1 页与后续页相同**），
    `Total` 第 39 行，页脚 40–44 行。表头、`Total` 和页脚每页重复，分页符在 44 的倍数处。
  - `Total` 是本页合计（模板每页的 `SUM` 只覆盖本页明细行），各页合计之和等于 payload 合计。
  - 一个柜跨页时，后一页的片段重复柜号，托盘数单元格显示 `(cont.)`。托盘数只在该柜第一个片段打印和计入合计。
  - 样本的 ISA 条码是 Code 39 字形，但没有 `*` 起止符，无法解码（zxing 读不出）。因此冻结为 **Code 128**
    （数字用 subset C，带校验位）：PDF 为矢量条码，Excel 为 PNG 图片，两者都解码验证等于 ISA。
  - 模板里名为 `Arial Bold` 但没有设置粗体属性的单元格，在样本里按常规字重打印，因此按粗体属性决定字重。
    `Total` 行 D–G 的斜线按模板保留。
- 实现：`worker_python/pod/`，包括 `payload`（schemaVersion 1，pydantic strict）、`layout`（分页、片段、合计、
  按字体实测的缩字/折行）、`barcode`、`pdf`（WeasyPrint + Liberation Sans）、`xlsx`、`layout_workbook`
  （一次性派生 + SHA 预检）和 `render`（内存中同时生成两份，写盘采用临时文件 + replace，失败时两份都不留）。
  CLI 为 `unloading-worker pod-render --input --pdf --xlsx`（失败时 exit 65 + stable code）和
  `pod-layout-derive`。
- 脱敏版式工作簿：`apps/worker-python/templates/pod/amazon-delivery-order-layout-v1.xlsx`
  （SHA-256 `f2d12ef4…7b44dec`）和 manifest `.json`。重新派生的字节相同。去除项逐项列在
  `docs/reports/amz-pod-02-renderer-verification.md`。
- Stable code：`POD_RENDER_PAYLOAD_INVALID`、`POD_RENDER_TOTAL_MISMATCH`、`POD_RENDER_TEXT_OVERFLOW`、
  `POD_RENDER_FONT_UNAVAILABLE`、`POD_RENDER_BARCODE_FAILED`、`POD_RENDER_LAYOUT_INVALID`、`POD_RENDER_PDF_FAILED`、
  `POD_RENDER_XLSX_FAILED`、`POD_RENDER_OUTPUT_FAILED`。
- 依赖：runtime 新增 `python-barcode`；dev 新增 `pymupdf<2` 和 `zxing-cpp`；worker 镜像新增 `fonts-liberation`。
- 测试：`tests/unit/test_pod_delivery_order_renderer.py` 48 passed（全部是 synthetic payload），worker 全量
  379 passed。`ruff` 和 `mypy`（pod 模块）clean。视觉脚本 `scripts/render-amz-pod-02-visual.sh` PASS，覆盖
  7 个用例：页数、每页行数、条码、列线、LibreOffice 重算 `Total` 127，以及样本、PDF、Excel→PDF 的并排 PNG。
- 限制：
  - Microsoft Excel 尚未验证（只用 LibreOffice 验证过）。
  - 多页 POD 采用每页合计，需要办公室在 `AMZ-POD-07` 验收时确认。
  - `AMZ-POD-05` 的输入长度校验应与 `payload.py` 一致（Shipment ID/Ref# ≤ 30，weight ≤ 12，地址 ≤ 160，
    打印时间 ≤ 40）。

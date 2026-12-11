# AMZ-POD-07 Full Stack, I18n and Print Exit Gate — verification

- Date: 2026-12-11
- Task: `prompts/tasks/AMZ-POD-07Full Stack Print Exit Gate.md`
- Terminal state: **`CODE_COMPLETE_EXTERNAL_VERIFICATION_PENDING`**. Every automated gate passed. The office print,
  Microsoft Excel, production import/backfill and business sign-off remain (see "External acceptance").
- Data policy: the gate uploads copies of ten real unloading plans in which only the container number is replaced by a
  per-run `TSGU…` number (some plans carry the number only in the file name; their copies differ only by a ZIP archive
  comment). Every line, destination, FBA ID, Ref#, carton and weight is real input. The Fulfillment Center is a
  synthetic row created and deleted by the run when the local database has none. No FBA ID, Ref#, ISA, address or
  real container number appears in this report. Rasterized sample pages stay in the git-ignored `test-results/`.

## New gate tests

| File | Covers |
| --- | --- |
| `apps/api/test/pod-exit-gate.e2e-spec.ts` (new, 9 cases) | Full chain on real PostgreSQL with the real parser and renderer; five-role API matrix; security; performance; side-effect snapshots |
| `apps/web/e2e/pod-documents.spec.ts` (extended) | Five-role menu/page/action check; first paint in one language without JavaScript; 200% browser zoom; 768 px added to the layout matrix |

## Scope item → evidence

| # | Item | Evidence | Result |
| --- | --- | --- | --- |
| 1 | Full chain | API gate: upload + parse 10 real plans → one container made "historical" (shipment fields cleared) and refilled by the scoped `runShipmentFieldsBackfill` (written = line count, values equal the import) → synthetic FC → candidates for 10 containers (equal the DB lines of that FC) → one POD with 10 containers and **300 ticked lines** (partial selection, one pallet override) → generate → print → revision 2 (one container removed, one line unticked, pallet/carton/Ref#/weight overrides, new default text) → reprint revision 1 (same SHA-256) → pallet default and FBA warnings follow revision 2 → void → defaults and warnings released, files still downloadable, print refused with `POD_VOIDED`. Web: AMZ-POD-06 flow in en and zh-CN (rerun) | PASS |
| 1 | Snapshots unchanged | Run-owned containers, lines, destinations, pallets, pallet events, load-job lines, inventory adjustments, pay containers (+ links) and corrections deep-equal before/after; whole-database counts of pallet events, pallets by status, load jobs, load-job lines, inventory adjustments, other pay containers and attendance rows equal before/after | PASS |
| 2 | RBAC, five roles | API: 14 routes (POD list, detail, revision, PDF, Excel, print, candidates, create, edit, generate, void; Warehouse List list/detail/create) × anonymous + ADMIN/OFFICE/WAREHOUSE_MANAGER/HR_MANAGER/WAREHOUSE: 401 anonymous, `FORBIDDEN` 403 exactly where the product matrix says, otherwise 200/201 or a validation 400; no print event or revision left by denied roles. Web: ADMIN and OFFICE see the POD menu, New POD, composer, Warehouse List and detail; WAREHOUSE_MANAGER sees list/detail/Warehouse List but gets 403 on new and edit and no Edit/Void; WAREHOUSE (zh-CN) and HR_MANAGER (en) get the 403 page on list, new, detail, edit and Warehouse List and see no POD menu | PASS (one fix, see below) |
| 3 | i18n | `web test` 316/316 (catalog parity, zh no-fallback, AST unmanaged-string gate, every POD stable code mapped in both catalogs); JavaScript-disabled render of `/pod`, `/pod/new`, detail and `/pod/warehouses` in en and zh-CN: `html lang` correct and no copy of the other language, so the first paint does not flash; every Playwright screenshot checked for single language; PDF text has no CJK characters (gate PDF and AMZ-POD-02 cases) | PASS |
| 4 | Visual | `scripts/render-amz-pod-02-visual.sh` rerun → `PASS`, no failures: one-line (1 page), capacity-35 (exactly full), capacity-36 (spills to page 2), container spanning pages (`(cont.)`), many-120 (4 pages), long text; LibreOffice Excel→PDF page counts match and the edited workbook recalculates. `compare-sample-vs-renderer.png` reviewed again against `YEG2-1.pdf`: same columns, header, `n OF N`, merged container/pallet cells, Total row with diagonals, merged Delivery Date and footer with ISA barcode. Gate PDF (300 lines, 10 containers): 9 US Letter pages (612 × 792 pt), labels `1 OF 9` … `9 OF 9`, exactly one decodable Code 128 ISA per page. Web: 48 screenshots (list, detail, composer × 390/768/1366/1920 × light/dark × en/zh-CN) + 12 at 200% zoom (683 CSS px, device scale 2), reviewed by eye; no page-level horizontal overflow, no overlapping controls | PASS |
| 5 | Security | Download path stored as `/etc/hostname` → 500 `POD_FILE_MISSING`, body without the path; `…/../../etc/hostname` relative escape → `POD_FILE_MISSING`; the stored PDF swapped for a symlink to another file → refused by the SHA-256 check; afterwards the original bytes are served again. Unknown POD → 404 `POD_NOT_FOUND`, unknown revision → 404 `POD_REVISION_NOT_FOUND`. No response body of the run contains the storage root, `storagePath` or `/workspace/`. Length limits: FBA override 31 → `POD_LINE_SHIPMENT_ID_INVALID`, Ref# 31 → `POD_LINE_REFERENCE_INVALID`, cartons 1 000 000 → `POD_LINE_CARTONS_INVALID`, weight of 10 integer digits → `POD_LINE_WEIGHT_INVALID`, ISA 21 digits, printed text 41, idempotency key 129, 1001 lines → `POD_TOO_MANY_LINES`, list filter 101 chars and candidate container 101 chars → 400, void reason 501 → 400. Idempotency: 4 concurrent saves with one key → one POD number and one revision; 3 concurrent edits on revision 1 → one 201 and two `POD_REVISION_CONFLICT` | PASS |
| 6 | Performance | Local Docker stack (Apple Silicon Mac), 10 containers / 300 lines, measured in three runs: candidates 23–72 ms per container (≈ 390 ms for all 10); **save 487–545 ms**; **synchronous generate (PDF + Excel) 7.7–8.2 s**; detail 54–56 ms; filtered list 27–30 ms. Budgets asserted: candidates < 10 s each, save < 10 s, generate < 120 s, detail and list < 5 s | PASS |
| 7 | Migrations | `scripts/verify-amz-pod-05-migration.sh` → `PASS`: empty database applies every migration with the 6 POD tables; a copy of the local database rolled back to the pre-POD shape migrates with every existing table snapshot unchanged and the exact `pod.document.*` grants. `migrate diff --exit-code` = 2 with the **same 11 pre-existing drift statements** recorded since AMZ-POD-03 (`updated_at` defaults and 63-character index names); 0 touch POD or Warehouse List objects | PASS for POD; legacy drift unchanged (separate corrective Task) |
| 8 | Report | This file | Done |
| 9 | Operator manual | `docs/runbooks/warehouse-operator-manual.md` → "Making An Amazon POD (制作 Amazon POD)" | Done |

## Defects found and fixed (minimal)

1. **Warehouse List without permission showed an inline alert instead of the POD 403 page.** `/pod/warehouses` for
   WAREHOUSE and HR_MANAGER rendered the page title with a small "Permission denied" alert, unlike every other POD page.
   No data leaked (the API was not called). Fix: `apps/web/src/app/pod/warehouses/page.tsx` returns the shared
   `PodForbidden` page when `pod.warehouse.read` is missing. Covered by the five-role Playwright test.

## Behaviour confirmed, not changed

- An idempotency key replayed with a **different** body is treated as the same save: it returns the original POD and
  stores none of the changed values (no second POD number, no extra revision). The same key used for another POD's
  edit is refused with `POD_IDEMPOTENCY_KEY_REUSED`. The Web makes a new key for every changed save attempt
  (AMZ-POD-06), so an edited form is never swallowed by a replay.
- Multi-page PODs print **per-page** totals (template formulas, AMZ-POD-02). The office should confirm this during
  the print acceptance.

## Tests actually run (Docker, rebuilt `api`, `web` and `e2e-web` images)

- API: `lint` exit 0 (one unused variable in the new spec fixed; prettier output copied back); `typecheck` exit 0;
  `test --runInBand` 60 suites / 514 passed; `test:e2e --runInBand` **26 suites / 162 passed** (incl. the new 9-case
  gate and the AMZ-POD-03/04/05 suites).
- Web: `lint` exit 0; `typecheck` exit 0; `test` 316/316.
- Worker: `uv run pytest` 384 passed.
- Playwright (chromium): `pod-documents.spec.ts` + `pod-warehouse-list.spec.ts` **9/9 passed**, 0 console errors,
  page errors, failed requests, 5xx, hydration or missing-translation messages. Regression `brand-shell.spec.ts`,
  `core-pages.spec.ts`, `locale-switch.spec.ts`: 12/12 passed. In the first run, 2 cases failed on login `429`
  right after the POD runs, as in AMZ-POD-06. They passed when rerun after the rate-limit window.
- `scripts/render-amz-pod-02-visual.sh` PASS; `scripts/verify-amz-pod-05-migration.sh` PASS; `scripts/healthcheck.sh`
  passed; `git diff --check` clean.
- After the runs: 0 POD documents, 0 POD generated files, 0 `TSGU…` containers, 0 run users or pay containers,
  0 Fulfillment Centers left in the local database.

## External acceptance (office only, not done)

1. Generate a POD from real business data on the production host and print the PDF on the office printer at
   US Letter. Check the layout, scan the ISA barcode with the dock/Amazon scanner, and compare the content with the
   POD made by hand. Confirm that per-page totals on multi-page PODs are acceptable.
2. Open the exported Excel in Microsoft Excel: no repair or external-link prompt; change a carton count and the Total
   updates; printing from Excel is acceptable.
3. On the production host, import the Warehouse List once from the office template and spot-check it
   (AMZ-POD-04 operator step; add the row reported as `FC_POSTAL_CODE_INVALID` by hand).
4. On the production host, run the AMZ-POD-03 historical backfill (`docs/runbooks/shipment-fields-backfill.md`) and
   spot-check it.
5. Business owner sign-off. Only then can AMZ-POD-07 be marked `DONE`.

## Limitations

- Headless Chromium has no PDF viewer, so automated Print covers the download fallback; the in-browser print dialog
  is part of external item 1.
- Timings are from the local development stack, not the production Windows host.
- The 768 px shell navigation scrolls inside its own bar (shell behaviour, not POD); the page itself has no
  horizontal overflow.

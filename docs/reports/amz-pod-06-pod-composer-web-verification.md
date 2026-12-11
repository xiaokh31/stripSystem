# AMZ-POD-06 POD Composer, Print and Archive Web — verification

- Date: 2026-12-11
- Task: `prompts/tasks/AMZ-POD-06POD Composer Print and Archive Web.md`
- Scope: Web only (API contract from AMZ-POD-05, unchanged). One Web CSP directive added.
- Data policy: the Playwright run copies two real unloading plans and changes only the container
  number (per-run `TSPU…`), so every line, destination, FBA ID, Ref#, carton and weight is real input.
  The Fulfillment Center is the local row with the plans' code or a synthetic row created and deleted
  by the run. No FBA ID, Ref#, ISA, address or real container number is written to this report.

## What the Web does

| Area | Behavior | Files |
| --- | --- | --- |
| Menu | `POD` (same text in both languages) now shows for `pod.document.read` or `pod.warehouse.read`; sub-navigation "POD list" / "Warehouse List" on every POD page | `components/layout/office-shell.tsx`, `components/pod/pod-page-chrome.tsx`, `app/pod/warehouses/page.tsx` |
| List / archive | `/pod`: filters POD number, FC, container, FBA, ISA, appointment date range, status; 25 per page; voided rows red with a VOIDED chip and struck POD number | `app/pod/page.tsx` |
| Composer | `/pod/new`, `/pod/[id]/edit`: FC choice with code search (active FCs only); FC locked once a container is added (and always on edit); candidates per container, all lines ticked; system / used / default pallets; pallet input defaulting to the default with a "manually adjusted" chip; per-line FBA (editable when missing or doubtful), Ref#, cartons, weight with "Source: …" diff; live warnings FBA missing / several FBA / Ref# missing / weight missing / "Already on POD" with links; ISA; `datetime-local` appointment read with `parseOperationalDateTimeInput`; printed time text auto-generated (`MM/DD/YYYY HH:mm MDT`), editable, "Restore default"; live totals (display only); remove container; stable codes mapped to localized messages, including `details.errors[].path` mapped back to the line or container | `components/pod/pod-composer.tsx`, `components/pod/pod-flow.ts` |
| Save | one idempotency key per save attempt (reused for an identical retry); edits send `expectedRevision`; `POD_REVISION_CONFLICT` offers "Reload the latest revision"; client never sends totals | `pod-flow.ts` |
| Detail | generation status (queued with auto refresh, generated, failed with code and "Retry generation"); Print, Download PDF, Download Excel and the note that Excel edits are not synced; revision history with PDF/Excel of any revision and Reprint; print events; audit trail; void with required reason and a second confirmation | `components/pod/pod-detail-panel.tsx` |
| Print | `POST …/print` records the event and returns the stored PDF; the page shows it in a hidden same-origin frame and calls the browser print dialog when it has loaded. A browser without a built-in PDF viewer (`navigator.pdfViewerEnabled === false`) gets the same bytes as a file download with its own message | `pod-detail-panel.tsx`, `middleware.ts` (`frame-src 'self' blob:`) |
| Downloads | `/pod/[id]/revisions/[n]/pdf|xlsx` streams the API bytes (audited by the API) | `app/pod/[id]/revisions/[revisionNo]/[kind]/route.ts` |
| RBAC | actions hidden by `pod.document.create/update/print/void`; a URL opened without the permission shows a 403 page; role page labels `pod.document` + `print`/`void` | `lib/permissions.ts`, `lib/i18n/admin-labels.ts` |
| i18n | 176 new keys in `en.ts` and `zh.ts` (every AMZ-POD-05 error, warning, generation, status and audit code) | `lib/i18n/locales/*` |

## Decisions (owner may revise)

1. `/pod` is now the POD list; users with only `pod.warehouse.read` are redirected to the Warehouse List.
2. The FBA cell is editable when the source FBA is missing or carries a source FBA warning; a clean source FBA is read-only.
3. "Duplicate FBA" in acceptance 2 is the `POD_FBA_ON_OTHER_POD` warning; its link opens the POD list filtered by that POD number.
4. The Web CSP gains `frame-src 'self' blob:` only, so the print frame can show the PDF this page fetched. `object-src 'none'` and `frame-ancestors 'none'` are unchanged.

## Tests actually run (Docker, rebuilt `web` and `e2e-web` images)

- `web lint` exit 0, `web typecheck` exit 0, `web test` 316/316 (new `tests/pod-flow.test.ts`: 11 cases, including a check
  that every stable code in `apps/api/src/pod-documents/pod-rules.ts` has a message in both catalogs; i18n parity,
  untranslated-copy and AST unmanaged-string gates pass).
- Playwright `pod-documents.spec.ts` + `pod-warehouse-list.spec.ts`, chromium: 7/7 passed.
  - Full flow **en** and **zh-CN**: new → FC by code search → 2 containers → duplicate container refused → untick
    1 line → change pallets (adjusted chip) → ISA, appointment, default text, edit + restore → save → GENERATED →
    print (event recorded) → PDF and Excel downloads → edit prefilled → revision 2 GENERATED → reprint revision 1 →
    second POD for the same container shows the decremented default and "Already on POD" with the POD link →
    void with reason and confirmation → archive filter finds it as VOIDED. Server totals checked through the API.
  - RBAC: WAREHOUSE_MANAGER sees no New/Edit/Void and gets 403 on `/pod/new` and edit; WAREHOUSE gets the 403 page
    on list, new and detail, and no POD menu.
  - Layout matrix: list, detail and composer (2 containers, line table scrolled and operated) at 390, 1366 and 1920 px,
    light and dark, en and zh-CN: 36 full-page screenshots, no page-level horizontal overflow, no overlapping
    controls, no copy of the other language. Screenshots reviewed by eye; fixes made: totals bar sticky only from
    `sm` up, "Restore default" no longer wraps, table cells no longer wrap at 390 px.
  - Every test asserts 0 console errors, page errors, failed requests, 5xx responses, hydration and
    missing-translation messages.
- Regression: `core-pages.spec.ts`, `brand-shell.spec.ts`, `locale-switch.spec.ts` passed (two cases first hit the
  login rate limit `429` from the preceding runs and passed on rerun after the window).
- `scripts/healthcheck.sh` passed. `git diff --check` clean.
- After the runs: 0 POD documents, 0 POD generated files, 0 run pay containers, 0 containers created by the run, no
  synthetic FC left, `storage/pod-documents/` empty.

## Limitations

- Headless Chromium has no PDF viewer, so the E2E covers the download fallback of Print. The in-frame print dialog
  and a real printer belong to AMZ-POD-07.
- Full-page screenshots repeat the sticky shell header in the middle of the image; that is how full-page capture
  treats sticky elements and does not happen in the browser.

## Manual verification

1. `docker compose -f infra/docker/compose.local.yml up -d --build web` (API from AMZ-POD-05).
2. As OFFICE open `POD` → `New POD`, pick an FC, add a container with Unloading Completion, untick a line, change the
   pallets, set ISA and appointment, save.
3. On the detail page wait for "Generated", click Print (Chrome/Edge show the print dialog), then Download PDF/Excel.
4. Edit → save → revision 2; in Revision history use Reprint on revision 1.
5. Void with a reason; the list shows the POD as VOIDED.

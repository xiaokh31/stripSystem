# AMZ-POD-05 POD Document, Revision and Generation API — verification

- Date: 2026-12-10
- Task: `prompts/tasks/AMZ-POD-05POD Document Revision Generation API.md`
- Scope: backend only. Prisma models + migration, NestJS module `pod-documents`, async job
  `POD_DOCUMENT_GENERATION`, RBAC `pod.document.*`. No Web change (AMZ-POD-06).
- Data policy: tests use two real unloading plans and one more for the queue path; the
  Fulfillment Center is the local row with the matching code or a synthetic row that the
  test creates and deletes. No FBA ID, Ref#, ISA or container number is written to this report.

## Implementation summary

| Area | Files |
| --- | --- |
| Migration | `apps/api/prisma/migrations/20261212090000_pod_documents/migration.sql` (6 tables, 3 enums, 3 added enum values, incremental grants) |
| Schema | `PodDocument`, `PodRevision`, `PodRevisionContainer`, `PodRevisionLine`, `PodPrintEvent`, `PodAuditEvent`; `GeneratedFileType` += `POD_DELIVERY_ORDER_PDF`/`_XLSX`; `AsyncJobType` += `POD_DOCUMENT_GENERATION` |
| RBAC | `pod.document.read/create/update/print/void` in `permissions.ts`, `default-rbac.ts` (seed), `route-permissions.ts` and the migration |
| API | `apps/api/src/pod-documents/*`: `pod-rules.ts` (pure rules), `pod-documents.service.ts`, `pod-renderer.service.ts` (runs `unloading-worker pod-render`), controller, DTOs |
| Queue | `async-jobs.processor.ts` case `POD_DOCUMENT_GENERATION`; target type `POD_REVISION` |
| Time | `operationalUsDateTimeText()` in `common/operational-time.ts` → `MM/DD/YYYY HH:mm MDT` |
| Image | `infra/docker/api.Dockerfile` installs `fonts-liberation`: the API runs the worker CLI in its own container, and the AMZ-POD-02 renderer needs that font (`POD_RENDER_FONT_UNAVAILABLE` without it) |

### Routes (`/api/pod-documents`)

| Method | Path | Permission |
| --- | --- | --- |
| GET | `/` (`podNumber`, `fulfillmentCenterId`, `containerNo`, `fbaShipmentId`, `isaId`, `dateFrom`, `dateTo`, `status=all\|ACTIVE\|VOIDED`, `page`, `pageSize≤100`) | `pod.document.read` |
| GET | `/candidates?fulfillmentCenterId=&containerNo=&excludePodDocumentId=` | `pod.document.create` |
| POST | `/` (create; revision 1) | `pod.document.create` |
| GET | `/:id` (document, current revision, revision history, audit events, print events) | `pod.document.read` |
| POST | `/:id/revisions` (edit → new revision; `expectedRevision`) | `pod.document.update` |
| GET | `/:id/revisions/:revisionNo` | `pod.document.read` |
| POST | `/:id/revisions/:revisionNo/generate` (synchronous render or re-render) | `pod.document.update` |
| GET | `/:id/revisions/:revisionNo/pdf`, `/xlsx` (exact stored bytes, audited) | `pod.document.read` |
| POST | `/:id/revisions/:revisionNo/print` (print event + exact stored PDF) | `pod.document.print` |
| POST | `/:id/void` (`reason` required) | `pod.document.void` |

### Stable codes (for AMZ-POD-06 `en.ts`/`zh.ts`)

Errors: `POD_FC_NOT_FOUND`, `POD_FC_INACTIVE`, `POD_FC_LOCKED`, `POD_CONTAINER_NOT_FOUND`,
`POD_CONTAINER_NO_LINES_FOR_FC`, `POD_CONTAINER_NOT_UNLOADED`, `POD_CONTAINER_ALREADY_ADDED`,
`POD_CONTAINERS_REQUIRED`, `POD_CONTAINER_NO_SELECTED_LINES`, `POD_TOO_MANY_LINES`,
`POD_LINE_NOT_IN_CONTAINER_FC`, `POD_LINE_DUPLICATE`, `POD_LINE_SHIPMENT_ID_REQUIRED`,
`POD_LINE_SHIPMENT_ID_INVALID`, `POD_LINE_REFERENCE_INVALID`, `POD_LINE_CARTONS_INVALID`,
`POD_LINE_WEIGHT_INVALID`, `POD_PALLET_COUNT_INVALID`, `POD_ISA_INVALID`, `POD_APPOINTMENT_INVALID`,
`POD_DELIVERY_TEXT_INVALID`, `POD_IDEMPOTENCY_KEY_INVALID`, `POD_IDEMPOTENCY_KEY_REUSED`,
`POD_EXPECTED_REVISION_INVALID`, `POD_NOT_FOUND`, `POD_REVISION_NOT_FOUND`, `POD_REVISION_CONFLICT`,
`POD_VOIDED`, `POD_VOID_REASON_REQUIRED`, `POD_VOID_REASON_INVALID`, `POD_REVISION_NOT_GENERATED`,
`POD_FILE_MISSING`, `POD_FILTER_INVALID`.
Validation errors carry `details.errors[] = { code, path }` (payload path, never a value).

Generation failure codes on the revision (`generationErrorCode`): the renderer's `POD_RENDER_*`
codes (AMZ-POD-02), plus `POD_GENERATION_WORKER_FAILED` and `POD_GENERATION_STORAGE_FAILED`.

Warnings: `POD_FBA_ON_OTHER_POD` (with `podNumbers`), `REFERENCE_MISSING`, `WEIGHT_MISSING`, and
the source FBA warnings `FBA_MISSING`, `FBA_MULTIPLE_IN_CELL`, `FBA_TEXT_TRIMMED`, `FBA_FORMAT_INVALID`
while the FBA is not overridden. Enums: POD `ACTIVE`/`VOIDED`; revision `QUEUED`/`GENERATED`/`FAILED`.

## Business rules → evidence

| Rule | Behavior | Tests |
| --- | --- | --- |
| 1 One FC, several containers, no repeat | FC fixed at create (`POD_FC_LOCKED` on edit); inactive FC rejected for new PODs (`POD_FC_INACTIVE`), still usable on edits; repeated container → `POD_CONTAINER_ALREADY_ADDED` | rules spec; E2E validation case |
| 2 Candidates | lines whose destination code (trim + upper) equals the FC code, source FBA/Ref#/cartons/weight/warnings; 404/422 codes for missing container, no FC lines, no Unloading Completion; `systemPallets` = Σ `ContainerDestination.finalPallets` for the code; `usedPallets` = Σ pallet count of other non-voided PODs' **current** revisions for the same container + FC; `defaultPallets` = max(0, system − used); `POD_FBA_ON_OTHER_POD` per line | E2E "lists exactly…" (compared with the DB rows of 2 real plans), "rejects candidates…", "decrements the pallet default…" |
| 3 Save | ISA digits ≤ 20, printed text ≤ 40, ISO instant with offset, cartons/pallets non-negative integers, weight non-negative ≤ 3 decimals; FBA required (source or override); default text `MM/DD/YYYY HH:mm MDT` via `operationalUsDateTimeText`; totals and warnings recomputed by the backend (a client `totals` field is rejected); revision stores source + override values, FC code/address snapshot, actor, time; idempotency key unique per revision; `expectedRevision` under a row lock → `POD_REVISION_CONFLICT` | rules spec (validation, overrides, totals, payload), operational-time spec, E2E partial save + retry + concurrent edits |
| 4 Generation | save writes an `AsyncJob` outbox row in the same transaction and dispatches after commit; the processor (or `POST …/generate`) writes the payload, runs `pod-render`, verifies both SHA-256 values and records two `GeneratedFile` rows; `GENERATED` only when both exist; failure → `FAILED` + stable code, files of a failed or superseded attempt are removed and never linked; regenerate allowed | E2E generate/download, failure → regenerate (renderer stubbed once), queue E2E (real Redis, run-owned queue name), processor spec |
| 5 Archive | filters (POD number, FC, container, FBA, ISA on the current revision; operational-day date range on the appointment; status), pagination; detail with revision history, audit and print events; PDF/Excel download returns the chosen revision's bytes and is audited (`PDF_DOWNLOADED`/`XLSX_DOWNLOADED`) | E2E archive and download cases |
| 6 Print event | actor, time, revision; a request only; returns the stored PDF | E2E "records print requests…" |
| 7 Void | reason required (≤ 500); revisions/files kept and downloadable; voided POD no longer counts for `usedPallets` or duplicate FBA; edit/print/regenerate of a voided POD → `POD_VOIDED` | E2E void case |
| 8 No side effects | containers, lines, destinations, pallets, pallet events, load job lines, inventory adjustments, pay containers and corrections compared before/after the whole flow | E2E "never changes…" (deep equality) |
| 9 RBAC | ADMIN/OFFICE all five; WAREHOUSE_MANAGER read + print; WAREHOUSE/HR_MANAGER none; 401 without a session | `default-rbac.spec.ts`, E2E RBAC case, migration grants check |
| 10 No storage paths | responses carry file id, kind, SHA-256, size, MIME only; download path is checked to stay under the storage root | E2E asserts the storage root never appears in any JSON response |

## Tests actually run (Docker, rebuilt images)

- API `lint` → exit 0; `typecheck` → clean.
- API unit `test --runInBand` → 60 suites, 514 passed (new: `pod-rules.spec.ts`, `pod-renderer.service.spec.ts`,
  `async-jobs.processor.pod.spec.ts`, POD cases in `default-rbac.spec.ts` and `operational-time.spec.ts`).
- API E2E `test:e2e --runInBand` → 25 suites, 153 passed, including `pod-documents.e2e-spec.ts` (13) and
  `pod-documents-queue.e2e-spec.ts` (1).
- Red first: before implementation `pod-documents.e2e-spec.ts` failed (module not found).
- Worker `uv run pytest` → 384 passed (no worker change).
- `scripts/verify-amz-pod-05-migration.sh` → PASS (output `test-results/amz-pod-05/migration-verification.txt`):
  - empty DB: all migrations apply, 6 POD tables present;
  - copy of the local DB rolled back to the pre-AMZ-POD-05 shape: migration applies, every existing table
    unchanged, `pod.document.*` grants exactly match the role matrix, 0 POD rows created.
- `migrate diff --exit-code` = 2: the same 11 pre-existing drift statements recorded since AMZ-POD-03; 0 touch POD objects.
- `scripts/healthcheck.sh` → passed.
- After the runs: 0 POD rows, 0 POD generated files, 0 run-owned users/queue keys; container count unchanged;
  nothing written under the real `storage/`.

## Decisions taken in this Task (assumptions, owner may revise)

1. POD number `POD-000001`: one global, gapless sequence allocated under a PostgreSQL advisory lock.
2. "Unloading Completion recorded" = the container is linked to a pay container with `completedAt` set
   (the same source the container detail and the wage pages use).
3. The FC match is exact after trim + upper-case, as product rule 3 says; a `CA-` prefixed destination
   (for example `CA-YYC4`) does not match. No real sample used by this Task has such a code.
4. A revision stores only the ticked lines. An override equal to the source value is not stored.
5. Printed weight: two decimals like the template (`18.00`), three when the third decimal is non-zero.
6. Archive date range filters the current revision's appointment by operational (Edmonton) day.
7. A voided POD can still be read and downloaded, but not edited, printed or regenerated.
8. The generation job has one attempt; a failed render stays `FAILED` until someone regenerates it.

## Limitations

- No Web yet. The role-management page shows `pod.document.*` with its generic
  "description unavailable" label until AMZ-POD-06 adds the `pod.document` resource and the
  `print`/`void` action labels to `admin-labels.ts`, `en.ts` and `zh.ts`.
- Error and warning codes above have no locale strings yet (AMZ-POD-06).
- The api image must be rebuilt on the production host (font package); `scripts\update-production.cmd` does this.

## Manual verification

1. Rebuild: `docker compose -f infra/docker/compose.local.yml up -d --build api worker-python`.
2. With an OFFICE session, `GET /api/pod-documents/candidates?fulfillmentCenterId=<fc>&containerNo=<container>`
   for a container with Unloading Completion → lines, `systemPallets`, `usedPallets`, `defaultPallets`.
3. `POST /api/pod-documents` with `fulfillmentCenterId`, `isaId`, `appointmentAt`, `idempotencyKey` and
   `containers[].lines[].containerLineId` → `POD-…`, revision 1 `QUEUED`; a few seconds later
   `GET /api/pod-documents/<id>` shows `GENERATED` with a PDF and an XLSX.
4. `GET …/revisions/1/pdf` opens the Delivery Order; `POST …/revisions/1/print` records a print event.
5. `POST …/void` with a reason; the same container's candidates no longer count that POD.

# Warehouse Operator Manual

> **Compose command rule:** every `docker compose` command here includes
> `--env-file .env`; without it the root `.env` is not read and the API falls
> back to the development database password (Prisma `P1000`). On a host
> published through Cloudflare Tunnel (the current production host) also add
> `-f infra/docker/compose.public.yml -f infra/docker/compose.cloudflare-tunnel.yml --profile public-tunnel`,
> exactly as in
> [production-startup-troubleshooting.md](production-startup-troubleshooting.md)
> section 1; otherwise `up`, `run` or `restart` drops the public overlay.

## Scope

This manual is for office staff, loading staff, supervisors, and local IT. It
assumes the system is already deployed with Docker Compose. It does not replace
the Linux or Windows deployment runbooks.

Deployment references:

- Linux: [deploy-linux.md](deploy-linux.md)
- Windows: [deploy-windows.md](deploy-windows.md)
- Backup and restore: [backup-restore.md](backup-restore.md)

## Access URLs

Office web app:

```text
http://<server-lan-ip>/
```

Mobile or PDA loading scan:

```text
http://<server-lan-ip>/mobile/load-jobs
```

API health check for local IT:

```text
http://<server-lan-ip>/api/health
```

Phones and PDA devices must be on the same LAN or Wi-Fi network as the server.

## Start Of Day Checks

Local IT or the shift supervisor should confirm:

- Office app opens on at least one office computer.
- Mobile/PDA page opens on at least one scanner device.
- API health reports OK.
- `storage/` has free disk space.
- Latest PostgreSQL and storage backups exist.
- Printer is set to 150mm x 100mm label paper.
- Print scaling is disabled.
- Scanner sends Enter after each scan.

Linux or WSL/Git Bash:

```bash
scripts/healthcheck.sh
```

PowerShell quick check:

```powershell
docker compose --env-file .env -f infra/docker/compose.local.yml ps
curl.exe http://localhost/api/health
```

## Office Workflow

1. Open the office web app.
2. Upload real `.xlsx` or legacy `.xls` (Excel 97-2003) unloading files. Do not rename a file to
   change its type: the system checks the content, and rejects encrypted files and files with macros.
3. If the same file was already imported, confirm the duplicate upload error.
4. Open import detail.
5. Trigger parse.
6. Review parser warnings and errors.
7. If parsing fails or the source file is incomplete, use manual container
   creation instead of waiting on the page.
8. Open container detail.
9. Review destination totals, cartons, volume, and calculated pallets.
10. Correct destination or pallet counts when required.
11. Generate the Excel unloading report.
12. Generate pallet label PDFs.
13. Download and print labels.

Do not use mock or temporary spreadsheets as if they are real business files.
Original uploaded Excel files must be preserved.

### Collapsing the left menu (收起左侧菜单)

- On a desktop screen, "Collapse menu" (收起菜单) at the bottom of the left menu shrinks it to icons; hover over
  an icon to see its name. "Expand menu" (展开菜单) brings it back. Each browser remembers its own choice.

### Going back from a detail page (从详情页返回)

- Import, container, parser profile and POD pages have a "← Back to …" (← 返回…) link above the title. It goes to
  the page one level up and keeps the list's filters, sorting and page number when you came from that list.

### Finding a container by FBA number (按 FBA 号找柜)

- The Containers page search box ("Container or FBA number" / 柜号或 FBA 号) accepts a container
  number or an FBA Shipment ID. For FBA, type at least 4 characters (for example the last 6); spaces,
  line breaks and lower case from mail or PDF are ignored. Each matching container is listed once,
  with the matched FBA under the container number. One FBA in several containers lists all of them.
- Only FBA values read from the original unloading list are searched (not POD overrides).
- Production: containers imported before the shipment-field update have no stored FBA until the
  AMZ-POD-03 shipment backfill has been run (`docs/runbooks/shipment-fields-backfill.md`). Before that,
  older containers are not found by FBA.

### Lists with merged cells (合并单元格的清单)

- Some unloading lists merge one destination cell over several FBA rows. A merged destination, and
  any other merged text such as the waybill, FBA, Ref# or delivery method, is used on every row the
  merge covers. A destination cell that is only left blank (not merged) is still reported as
  "Destination code is missing." (目的仓代码缺失。); correct it on container detail as before.
- A merged quantity (cartons, weight or volume) is counted once, on the first row of the merge; it is
  never split. Import detail then shows, for example, "Volume is merged with row 24 (rows 24–26 share
  one value)." (体积与第 24 行合并（第 24–26 行共用一个值）。). Container totals equal what Excel shows.
- POD: a row covered by a merged weight shows "Weight is merged with row N …" (重量与第 N 行合并…)
  instead of "Weight missing" (缺少重量), and the first row shows "Weight is the total of rows N–M."
  (重量是第 N–M 行的合计。). If the POD needs one weight per row, type the weight into each row's
  weight field; the hint on that row disappears. Change the first row too, or it keeps the whole total.
- "… covers different destinations; all of it was counted on row N. Please correct it." (…跨了不同目的仓，
  已全部计入第 N 行，请修正。): the merged quantity was counted for the first row's destination only;
  correct the other destination's cartons or volume on container detail.
- "Too many merged cells; they were not expanded." (合并单元格过多，未展开): check the list and correct
  the container by hand.
- An import parsed before this change can be parsed again with "Parse file" (解析文件) on import detail
  while no pallets have been generated for it. After pallets (labels) exist, parsing again is refused
  (`IMPORT_REPARSE_CONTAINER_IN_USE`), because labels may already be printed and scanned; use container
  corrections or a new import instead.

### Operational settings (运营设置)

- Settings (设置) → "Operational settings" (运营设置). An administrator can change only the four values
  the system really uses:
  - pallet length and width (托盘长度（米） / 托盘宽度（米）): new pallet calculations use them;
    containers already calculated keep their recorded pallet policy;
  - the ocean container and US-to-Canada transfer unloading wage rates (海柜卸柜工资 CAD /
    美加转运卸柜工资 CAD): the default rate used when a pay container's unloading wage is
    recorded.
- Every other value is shown greyed out with a short reason under it. They are what the system actually
  uses, not choices:
  - "Fixed by the system" (由系统固定): built into the system or a business rule, for example the
    150 mm x 100 mm label, the 25 mm QR code, duplicate uploads being blocked and corrections being
    audited. Site name and delivery phase are for reference only; no other page shows them.
  - "Set by the deployment configuration" (由部署配置决定): the operational time zone. It is
    `America/Edmonton` (MDT, UTC-6 all year). Changing it needs a change to the deployment
    configuration and a service restart by the administrator of the host; it cannot be changed on
    this page.
- A yellow warning under the time zone means the API service and the web app use different time zones,
  so times may be shown wrongly. Do not keep working on time-sensitive records; ask the host
  administrator to set the same time zone for both and restart the services. Without the warning,
  nothing needs to be done.
- Values saved on this page before this change for the greyed-out settings are kept in the database
  but have no effect.

## Manual Corrections

Corrections must be entered through the system.

Do not rely on handwritten-only changes because:

- generated reports will not match system state
- labels may contain old destination or pallet information
- inventory reports will be wrong
- audit trail will be incomplete

If a container or destination is manually created, confirm the final container
number, destination code, cartons, pallets, and notes before printing labels.

## Making An Amazon POD (制作 Amazon POD)

Who: `ADMIN` and `OFFICE` create, edit and void PODs. `WAREHOUSE_MANAGER` can open,
download and print them. Other roles do not see the `POD` menu.

Before the first POD on a host, the office imports the Warehouse List once:
`POD` → `Warehouse List` → `Import Warehouse List`, upload the office POD workbook,
check the preview counts, confirm, then add any row reported as invalid by hand.

A container can be added only after its unloading list was imported and parsed and
its Unloading Completion was recorded.

1. Open `POD` → `New POD`.
2. Choose the Fulfillment Center (search by code). It locks after the first
   container; remove all containers to change it.
3. Type a container number and press `Add container`. Every line of that container
   for this Fulfillment Center appears, ticked. The pallet box shows the default:
   the container's pallets for this Fulfillment Center minus the pallets already on
   other PODs.
4. Untick the lines that are not on this truck. Change the pallet count, cartons,
   Ref# or weight when the truck differs from the plan. Changed values show
   "Source: …" and are recorded; they never change the container, inventory,
   loading or wages.
5. Read the warnings: FBA missing (enter it), several FBA IDs in one cell, Ref# or
   weight missing, and "Already on POD …" (the FBA ID is on another POD that is not
   voided; open the link to check before you save).
6. Enter the ISA ID (digits only) and the appointment time. The printed time text
   fills in as `MM/DD/YYYY HH:mm MDT`; edit it if needed, or press `Restore default`.
7. Check the totals and press `Save and generate`. The POD gets its number.
8. On the POD page wait for `Generated`, then press `Print` and print on US Letter,
   portrait, 100% scale. If the browser cannot show the PDF, it downloads the PDF;
   open it and print from the PDF viewer.
9. `Download Excel` gives an editable copy for a last-minute change. Changes made in
   Excel are **not** saved in the system; edit the POD in the system instead.
10. To change a saved POD press `Edit`; saving creates a new revision. Older
    revisions keep their own PDF and Excel and can be reprinted from
    `Revision history`.
11. A wrong POD is voided with a reason, never deleted. A voided POD stays readable
    and no longer counts for pallet defaults or duplicate FBA warnings.

If generation shows `Failed`, press `Retry generation`. If it fails again, note the
code shown on the page and contact support.

## Label Printing Rules

- Label paper size must be 150mm x 100mm.
- QR target size is 25mm x 25mm.
- Disable automatic print scaling.
- Do not print labels from screenshots.
- Do not edit generated label PDFs outside the system.
- Reprints must use the system reprint flow so the event is audited.
- The pilot path is PDF/manual printing. No local print agent or Tauri desktop
  app is installed unless a later ADR/runbook explicitly says so.

If QR scans are unreliable, stop printing and check:

- printer paper size
- print scaling
- QR physical size
- label damage
- scanner focus and Enter suffix

Record the following before asking for a local print agent:

- printer model
- label stock and supplier
- driver version and default paper/scaling settings
- PDF viewer or browser used for printing
- measured outer label size
- measured QR size
- number of failed labels and total labels printed
- whether failures were caused by scaling, damaged stock, scanner focus, or
  operator workflow

Continue using the generated PDF download/manual print fallback until the
supervisor and local IT confirm that repeated print failures justify direct
printer control.

## Warehouse Loading Workflow

1. Open the mobile/PDA page.
2. Select an open load job.
3. Scan each pallet QR label.
4. Read the scan result before moving to the next pallet.
5. Continue only after the scan is accepted or supervisor instructions are
   clear.
6. Close the load job when loading is complete.

Expected scan outcomes:

- success
- duplicate
- invalid
- already loaded
- load job closed

## Browser Scanning Through the Public Address

The move to the cloud host is suspended (2026-12-09). Inside the warehouse,
keep scanning over the LAN as before. Use this section only when scanning
through the public address with the phone or PDA browser (`PUBLIC-DEPLOY-09`).
The native scan app is not used for production scanning on the public address.

1. Ask the office for the company public address (it is not written in this
   manual). Open `https://<public-hostname>/mobile/load-jobs` in Chrome
   (Android) or Safari (iOS).
2. The company identity check (Cloudflare Access) opens first. Sign in with the
   approved company identity and complete MFA. Every scanner user must be on the
   Access allow list; ask the administrator if the identity is refused.
3. The Bestar sign-in page opens next. Sign in with your own Bestar account.
4. Optional: use the browser menu **Add to Home screen** so the scan page opens
   like an app. It is still the same web page and still needs both sign-ins.
5. Pick the open load job and scan. Allow the camera when the browser asks.
   If the camera is refused or unavailable, the page says so in the selected
   language; keep scanning with the scanner gun or type the QR text and press
   Enter.

When the identity check expires (the Access session ends, for example at the
end of its configured duration):

- The page shows **Identity check expired** with a **Sign in again** button
  (Chinese interface: **身份验证已过期** / **重新登录**).
  A scan made at that moment is saved on the device as pending; inventory did
  not change.
- Tap **Sign in again**. The browser reloads, completes the company identity
  check and returns to the same scan page. The pending scan is still listed.
- Tap **Sync queue**. Each pending scan is sent once; the server ignores a
  pallet that was already loaded for the same job, so inventory is never
  decremented twice.
- If the Bestar session also expired, the Bestar sign-in page opens after the
  identity check. Sign in, open the same load job again and sync.

Offline queue meaning: **Pending** scans exist only on this device and have not
changed inventory. **Synced** scans were accepted by the server. **Failed** scans
were rejected (for example invalid label or wrong load job) and need a
supervisor decision. Do not clear the browser data or change device while scans
are pending, and do not close a load job while scans are still pending.

## Duplicate Scan Handling

If a pallet is scanned twice for the same load job:

- the system should return duplicate
- inventory must not decrement twice
- staff should continue with the next pallet

If a pallet is already loaded to another job:

- stop and notify supervisor or office staff
- do not manually mark inventory loaded
- keep the pallet aside until the issue is resolved

## Offline Or Network Issues

If offline queue is enabled:

- scans during network failure enter pending state
- pending scans are not confirmed inventory changes
- sync when network returns
- resolve failed sync items before closing the load job

If the phone or PDA cannot open the app:

1. Confirm Wi-Fi is connected to the warehouse LAN.
2. Confirm the server LAN IP did not change.
3. Ask local IT to check firewall port 80.
4. Do not continue scanning on paper unless the supervisor approves an
   exception process.

## Backup Responsibility

Backups must include both:

- PostgreSQL database
- `storage/` directory

`storage/` contains original uploaded files and generated reports/labels. A
database-only backup is not enough.

Linux or WSL/Git Bash example:

```bash
BACKUP_DIR=/var/backups/bestar-unloading scripts/backup-postgres.sh
BACKUP_DIR=/var/backups/bestar-unloading scripts/backup-storage.sh
```

Windows with WSL example:

```bash
BACKUP_DIR=/mnt/d/bestar-backups scripts/backup-postgres.sh
BACKUP_DIR=/mnt/d/bestar-backups scripts/backup-storage.sh
```

Store backups outside the project folder and, when possible, on a separate
disk or backup share.

## Restore Escalation

Restore can overwrite current database or file state. Operators should not run
restore during active unloading or loading unless a supervisor and local IT
approve it.

Before restore:

- stop app traffic
- confirm the backup file path
- run dry-run restore commands
- create a fresh backup of the current state
- keep staff informed that the system is unavailable

Dry-run commands:

```bash
DRY_RUN=1 scripts/restore-postgres.sh <postgres-backup.sql>
DRY_RUN=1 scripts/restore-storage.sh <storage-backup.tar.gz>
```

Confirmed restore requires:

```bash
CONFIRM_RESTORE=yes
```

Run `scripts/healthcheck.sh` after restore and verify a known import, report,
label, and inventory page.

## Logs For Support

If local IT asks for logs:

```bash
docker compose --env-file .env -f infra/docker/compose.local.yml logs --tail=200
docker compose --env-file .env -f infra/docker/compose.local.yml logs --tail=200 api
docker compose --env-file .env -f infra/docker/compose.local.yml logs --tail=200 web
docker compose --env-file .env -f infra/docker/compose.local.yml logs --tail=200 nginx
```

Do not delete logs, backups, `storage/`, or Docker volumes while an incident is
being investigated.

## Common Faults

| Symptom | Action |
| --- | --- |
| Office app does not open | Ask local IT to run `scripts/healthcheck.sh` and check nginx/web logs. |
| API health fails | Check PostgreSQL container, API logs, and `.env` database settings. |
| Phone/PDA cannot connect | Check LAN IP, Wi-Fi, firewall port 80, and URL spelling. |
| Upload is missing after success | Stop and check `storage/` mount and disk space. |
| Duplicate file is accepted | Escalate; duplicate import by SHA-256 should be enforced. |
| Report or label generation fails | Check API logs and worker Python/template paths. |
| QR label scans invalid | Confirm the label came from the current system and was not printed from a screenshot. |
| Inventory count looks wrong | Do not edit database manually; check scan history and duplicate scan results. |
| Backup fails | Stop restore attempts and escalate with script output. |

## End Of Day Checks

- All required unloading reports were generated.
- All required labels were printed from generated PDFs.
- Load jobs are closed or intentionally left open.
- Exceptions and correction notes are entered in the system.
- Backup scripts completed successfully.
- The latest backup files are present in the configured backup directory.

Escalate to technical support when:

- original upload is missing
- duplicate file is accepted incorrectly
- report or label generation fails
- QR labels scan as invalid
- inventory count does not match loaded pallets
- backup or restore fails

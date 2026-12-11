# Consolidated Container Marker (FILE-UPLOAD-03)

> **Compose command rule:** every `docker compose` command here includes
> `--env-file .env`; without it the root `.env` is not read and the API falls
> back to the development database password (Prisma `P1000`). On the
> production host published through Cloudflare Tunnel, always use the three
> compose files and `--profile public-tunnel`, exactly as in
> [production-startup-troubleshooting.md](production-startup-troubleshooting.md)
> section 1. Never run `down -v`, `prisma migrate reset` or `prisma db push`.

## Background

A `B` right after the 11-character container number (for example
`ABCD1234567B`) is a **consolidated marker** (拼柜), not part of the number:
the ocean container was partly unloaded in the US and the rest came to Canada
in a 53-foot trailer together with other cargo. The business confirmed this on
2026-12-11.

From `FILE-UPLOAD-03` on, every parser (built-in and parser profile) stores the
number **without** `B` and sets `containers.is_consolidated = true`, with
`consolidated_source` = `filename` or `content`. Calculations (pallets, wages,
pay classification) do not use the flag. The container list and detail pages
show a Consolidated / 拼柜 badge, and the list can be filtered by it.

Containers imported **before** this change may still have a system number that
ends in `B`. They are **never renamed automatically**: the number is printed on
pallet QR codes and labels and is linked to loading and wage records. Whether
to rename them is an office decision and needs its own Task.

## What the command does

`apps/api/src/corrections/backfill-consolidated-marker.ts`:

- Lists containers whose system number matches `^[A-Z]{4}[0-9]{7}B$`.
- **Dry run (default):** reads only. Prints JSON:

  | Field | Meaning |
  | --- | --- |
  | `contractVersion` | `consolidated-marker-backfill-v1` |
  | `mode` | `dry-run` or `apply` |
  | `containersWithMarker` | containers whose number ends in `B` |
  | `alreadyMarked` | of those, already `is_consolidated = true` |
  | `pending` | of those, still `false` (what `--apply` would change) |
  | `written` | rows changed by this run (always 0 in dry run) |
  | `containerNos` | the system numbers found (numbers only) |

- **`--apply`:** sets `is_consolidated = true` and
  `consolidated_source = 'legacy_container_no'` for the pending containers.
  It never changes `container_no`, lines, pallets, files, statuses or any
  other column. A second run writes 0 (idempotent).

The report contains container numbers and counts only. Do not paste it into
tracked documents (container numbers are customer data); keep it with the
deployment record.

## Production steps (operator)

1. Update the code with `scripts\update-production.cmd` as usual. The API
   applies migration `20261213090000_container_consolidated_flag` at startup.
   Confirm with `prisma migrate status` (`Database schema is up to date!`).
2. Back up PostgreSQL first (see [backup-restore.md](backup-restore.md)).
3. Dry run (read only):

   ```powershell
   docker compose @bestarCompose --profile public-tunnel exec -T api `
     node /workspace/apps/api/dist/src/corrections/backfill-consolidated-marker.js `
     > consolidated-marker-dry-run.json
   ```

   Check `mode = dry-run` and `written = 0`. Show the office the
   `containerNos` list and the `pending` count.
4. Only after the office agrees that these containers are consolidated, apply:

   ```powershell
   docker compose @bestarCompose --profile public-tunnel exec -T api `
     node /workspace/apps/api/dist/src/corrections/backfill-consolidated-marker.js --apply `
     > consolidated-marker-apply-1.json
   ```

   Expect `written` = the dry run's `pending`.
5. Run the apply command again (`> consolidated-marker-apply-2.json`). Expect
   `written = 0` and `pending = 0`.
6. Open `/containers?consolidated=true` and confirm the badge on those
   containers. Their numbers still end in `B`; that is expected.

On a Linux host or the local stack use
`docker compose --env-file .env -f infra/docker/compose.local.yml exec -T api ...`
(plus the public overlay files when the host uses them). The package script
`pnpm --filter api check:consolidated-marker` runs the same dry run.

## Re-import of a historical `…B` container

Uploading the identical file again is rejected as `DUPLICATE_IMPORT` (same
SHA-256). A different file for the same container produces the number without
`B`, which differs from the historical number, so it would become a separate
container; it is not merged. Decide renaming first (separate Task) before
importing new files for such containers.

## Recovery

`--apply` only sets the two marker columns. To undo it for specific containers,
use a reviewed forward fix that sets `is_consolidated = false` and
`consolidated_source = NULL` where `consolidated_source = 'legacy_container_no'`,
or restore the backup from step 2 with the owner's approval.

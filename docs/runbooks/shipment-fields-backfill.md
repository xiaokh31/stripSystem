# Shipment Fields Backfill (AMZ-POD-03)

> **Compose command rule:** every `docker compose` command here includes
> `--env-file .env`; without it the root `.env` is not read and the API falls
> back to the development database password (Prisma `P1000`). On the
> production host published through Cloudflare Tunnel, always use the three
> compose files and `--profile public-tunnel`, exactly as in
> [production-startup-troubleshooting.md](production-startup-troubleshooting.md)
> section 1. Never run `down -v`, `prisma migrate reset` or `prisma db push`.

## Purpose

`AMZ-POD-03` added four nullable columns to `container_lines`:
`fba_shipment_id`, `reference_no`, `weight_kg` and `shipment_warnings`. New
imports fill them automatically. Containers imported **before** the migration
have NULL in these columns until this backfill runs. The POD composer
(`AMZ-POD-05`/`06`) reads only these columns, so run the backfill once after
the code update that contains the migration.

## What the command does and does not do

- For every container of a non-deleted import, it re-parses the preserved
  original Excel with the current parser: the built-in parser, or the
  container's own parser-profile version.
- It verifies the stored file against the import's SHA-256 before parsing.
- It aligns lines by `line_no` = parsed `rowNumber`, and writes a line only
  when the stored destination and cartons still equal the re-parsed row.
- It writes **only** the four shipment columns. Destination, cartons, volume,
  pallets, statuses, `raw_json`, `updated_at` and every other table are not
  changed.
- It is idempotent. A second run writes 0 lines.
- Soft-deleted imports are skipped. Manual containers have no source to
  re-parse and are reported, not filled.
- It never guesses. Anything it cannot align is reported with a stable code:

| Code | Counted per | Meaning |
| --- | --- | --- |
| `BACKFILL_SOURCE_MISSING` | container | Original Excel missing or unreadable in `storage/`. |
| `BACKFILL_SOURCE_OUTSIDE_STORAGE` | container | Stored path resolves outside the storage root. |
| `BACKFILL_SOURCE_SHA_MISMATCH` | container | Stored bytes differ from the registered SHA-256. |
| `BACKFILL_SOURCE_MANUAL` | container | Manual container: no parser source. |
| `BACKFILL_PROFILE_VERSION_MISSING` | container | The container's parser-profile version is gone. |
| `BACKFILL_PARSE_FAILED` | container | The worker could not parse the file. |
| `BACKFILL_LINE_MISMATCH` | line | No parsed row with that number, duplicate rows, or the stored destination/cartons differ from the source row. |

The report is JSON with counts, container ids and codes only. It never prints
FBA IDs, Ref#, weights, container numbers or file names.

## Production steps (operator, Windows host)

1. Update the code with `scripts\update-production.cmd` as usual. The API
   applies the migration at startup. Confirm the migration status:

   ```powershell
   docker compose @bestarCompose --profile public-tunnel exec -T api `
     pnpm --filter api prisma migrate status
   ```

   Expected: `Database schema is up to date!`

2. Back up PostgreSQL first (see [backup-restore.md](backup-restore.md)),
   for example from Git Bash or WSL in the project directory:

   ```bash
   BACKUP_DIR=/d/bestar-backups scripts/backup-postgres.sh
   ```

3. Dry run (no writes):

   ```powershell
   docker compose @bestarCompose --profile public-tunnel exec -T api `
     node /workspace/apps/api/dist/src/imports/backfill-shipment-fields.js `
     > shipment-backfill-dry-run.json
   ```

   Check `mode = dry-run`, `linesPending` (lines that will be written) and the
   skip counts. Parsing every container takes a few seconds each.

4. Apply:

   ```powershell
   docker compose @bestarCompose --profile public-tunnel exec -T api `
     node /workspace/apps/api/dist/src/imports/backfill-shipment-fields.js --apply `
     > shipment-backfill-apply-1.json
   ```

   Expect `linesWritten` = the dry run's `linesPending`.

5. Run the apply command once more (`> shipment-backfill-apply-2.json`).
   Expect `linesWritten = 0` and `linesPending = 0`. This proves idempotency.

6. Keep the three JSON files with the deployment record. Do not commit them.
   Report non-zero skip codes to the office: those containers will show empty
   FBA/Ref#/weight in the POD composer, and the operator fills them by hand.

On a Linux host the same commands use
`docker compose --env-file .env -f infra/docker/compose.local.yml ... exec -T api ...`
plus the public overlay files when the host uses them.

## Local verification

`scripts/verify-amz-pod-03-backfill.sh` runs the whole procedure on two
disposable databases (an empty one and a copy of the local database rolled
back to the pre-migration shape), never on the live local database. It writes
counts to `test-results/amz-pod-03/backfill-verification.txt`.

## Recovery

The command writes only the four new columns. If a run must be undone, set
them back to NULL with a reviewed forward fix, or restore the backup from
step 2 with the owner's approval. Do not edit `raw_json` or other columns.

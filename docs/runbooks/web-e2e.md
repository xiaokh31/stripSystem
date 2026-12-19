# Web E2E (Playwright) runbook

All browser end-to-end specs live in `apps/web/e2e/*.spec.ts` and run in the `e2e-web`
container against the local Docker stack. `scripts/run-web-e2e.sh` runs them one at a
time, each the way `apps/web/e2e/manifest.tsv` says it must be started, and checks that
no spec leaves rows or files behind.

There is no CI for these specs. Run the whole set before closing a Task that touches the
Web, the API or the worker, or at least the specs listed for the area you changed.

**Local development stack only.** The specs write test data. The runner refuses to start
when `PUBLIC_DEPLOYMENT_ENABLED=true` is set in the shell or in the running `api`
container, and it only ever uses `infra/docker/compose.local.yml`. Never run it on the
production host.

## 1. Prepare

```bash
C() { docker compose -f infra/docker/compose.local.yml "$@"; }
C up -d --build api web worker-python      # images bake the source: rebuild after every change
C restart nginx                            # nginx keeps old upstream addresses after a rebuild
C --profile e2e build e2e-web              # the specs are baked into this image too
scripts/healthcheck.sh
```

Direct specs log in as a local administrator. Create or reset one with the seed (local
stack only). `read -s` keeps the password off the command line and out of the history; the
seed upserts by e-mail, which it stores in lower case:

```bash
export E2E_ADMIN_EMAIL=e2e-admin@example.invalid
read -rs E2E_ADMIN_PASSWORD && export E2E_ADMIN_PASSWORD   # type a long random password
SEED_ADMIN_EMAIL="$E2E_ADMIN_EMAIL" SEED_ADMIN_PASSWORD="$E2E_ADMIN_PASSWORD" \
  C exec -T -e SEED_ADMIN_EMAIL -e SEED_ADMIN_PASSWORD api pnpm --filter api prisma db seed
```

The runner reads both values from the environment only. It never prints them, never puts
them on a command line and never writes them to a file. Script entries do not use them:
each script creates and deletes its own temporary administrator.

## 2. Run

```bash
scripts/run-web-e2e.sh                          # every runnable entry, in manifest order
scripts/run-web-e2e.sh locale-switch            # one spec (".spec.ts" is optional)
scripts/run-web-e2e.sh core-pages settings      # several
scripts/run-web-e2e.sh --direct-only            # only the entries started directly
scripts/run-web-e2e.sh --run-id my-run          # results in web-e2e-results/my-run
scripts/run-web-e2e.sh --run-id my-run          # same id again: resumes, skips finished specs
scripts/run-web-e2e.sh --check                  # validate the manifest only (no Docker)
scripts/run-web-e2e.sh --list                   # print the plan only
scripts/test-run-web-e2e.sh                     # the runner's own tests (no Docker)
```

A full run takes a long time. Start it in the background and resume with the same
`--run-id` after an interruption; the spec that was running when it stopped runs again.

What the runner does for each entry:

1. Checks that the `api` container is not in public mode and that the stack answers
   through nginx. If it does not, it restarts nginx once; if it still does not, the run
   stops with exit code 3.
2. Waits until 65 seconds have passed since the previous direct spec ended (see 429 below).
   Override with `WEB_E2E_PAUSE_SECONDS`.
3. Counts the rows of every table and the files and directories under `storage/`.
4. Runs the spec (or its script), with output to its own directory.
5. Counts again. A spec that passes but changed a business table or the storage file count
   is reported as `RESIDUE` and fails the run.

It continues after a failure and prints a summary at the end.

| Exit code | Meaning |
| --- | --- |
| 0 | every selected entry passed and nothing was left behind |
| 1 | at least one `FAIL` or `RESIDUE`, or the counts differ between run start and end |
| 2 | usage error, manifest error, unregistered spec or missing credentials |
| 3 | the stack is not healthy |
| 4 | public mode detected, nothing was run |
| 5 | another run holds `web-e2e-results/.lock` |

## 3. Results

Everything goes to `web-e2e-results/<run-id>/` (git-ignored, outside `test-results/`, so
later Playwright runs cannot clear it):

| Path | Content |
| --- | --- |
| `summary.tsv` | one row per manifest entry: mode, status, seconds, rows left behind, note |
| `counts-start.txt`, `counts-end.txt` | row counts of every table and the storage counts for the whole run |
| `<spec>/output.log` | the full Playwright or script output |
| `<spec>/result.txt` | status, exit code, seconds, `residue=`, `audit=` (growth of audit/session tables) |
| `<spec>/counts-before.txt`, `counts-after.txt` | counts around this entry |
| `<spec>/playwright/` | direct entries: traces, screenshots and videos of failed tests |
| `<spec>/report/` | direct entries: the Playwright HTML report |
| `<spec>/artifacts/` | script entries that failed: what the script wrote under `test-results/` |

Statuses: `PASS`, `FAIL` (non-zero exit), `RESIDUE` (passed but left rows or files),
`NOT_RUN` (manual entry), `NOT_SELECTED` (not part of this invocation). A `via` entry shows
the status of the entry that runs it.

Failed direct tests keep a trace (`trace: "retain-on-failure"`). Open it with the Playwright
image, then browse to `http://127.0.0.1:9323/` (Ctrl+C stops the viewer):

```bash
docker run --rm --init -v "$PWD/web-e2e-results:/r:ro" -p 127.0.0.1:9323:9323 \
  --entrypoint ./node_modules/.bin/playwright bestar_web_e2e_local:latest \
  show-trace --host 0.0.0.0 --port 9323 /r/<run-id>/<spec>/playwright/<test>/trace.zip
```

## 4. The manifest

`apps/web/e2e/manifest.tsv` has one tab-separated line per spec: `spec`, `mode`, `target`,
`note`. Lines starting with `#` are comments. Entries run in file order.

| Mode | Target | Meaning |
| --- | --- | --- |
| `direct` | Playwright projects, comma-separated | `e2e-web <spec> --project=…` as `E2E_ADMIN_EMAIL`. Use `mobile-chrome` only for specs written for it. |
| `script` | a script in `scripts/` and its arguments | the script owns the admin, the isolation and the cleanup |
| `via` | another manifest entry | the spec is a helper or cleanup step run inside that entry's script |
| `manual` | empty; the note gives the reason | never run automatically |

**Adding a spec:** add its line in the same change. Until then the runner (including
`--check`) exits with code 2 and names the unregistered file. If the spec needs setup,
isolation or cleanup that a plain run cannot give it, put that in a script, make the spec
fail at once with a message naming the script when it is started directly, and register it
as `script`.

## 5. How each spec is started

<!-- Keep in step with apps/web/e2e/manifest.tsv. -->

| Spec | Mode | Started by | Note |
| --- | --- | --- | --- |
| `auth-login.spec.ts` | direct | `e2e-web auth-login.spec.ts --project=chromium` |  |
| `brand-identity.spec.ts` | direct | `e2e-web brand-identity.spec.ts --project=chromium` |  |
| `brand-shell.spec.ts` | direct | `e2e-web brand-shell.spec.ts --project=chromium` |  |
| `consolidated-container.spec.ts` | direct | `e2e-web consolidated-container.spec.ts --project=chromium` |  |
| `container-fba-search.spec.ts` | direct | `e2e-web container-fba-search.spec.ts --project=chromium` |  |
| `core-pages.spec.ts` | direct | `e2e-web core-pages.spec.ts --project=chromium` |  |
| `detail-back-navigation.spec.ts` | direct | `e2e-web detail-back-navigation.spec.ts --project=chromium` |  |
| `file-upload-xls.spec.ts` | direct | `e2e-web file-upload-xls.spec.ts --project=chromium` |  |
| `locale-switch.spec.ts` | direct | `e2e-web locale-switch.spec.ts --project=chromium` |  |
| `office-sidebar-collapse.spec.ts` | direct | `e2e-web office-sidebar-collapse.spec.ts --project=chromium` |  |
| `pallet-policy-full-stack.spec.ts` | direct | `e2e-web pallet-policy-full-stack.spec.ts --project=chromium` |  |
| `parser-learning-wizard.spec.ts` | direct | `e2e-web parser-learning-wizard.spec.ts --project=chromium` |  |
| `parser-profile-review.spec.ts` | direct | `e2e-web parser-profile-review.spec.ts --project=chromium` |  |
| `pilot-unloading-scan.spec.ts` | direct | `e2e-web pilot-unloading-scan.spec.ts --project=chromium` |  |
| `pod-documents.spec.ts` | direct | `e2e-web pod-documents.spec.ts --project=chromium` |  |
| `pod-warehouse-list.spec.ts` | direct | `e2e-web pod-warehouse-list.spec.ts --project=chromium` |  |
| `public-tunnel-local.spec.ts` | direct | `e2e-web public-tunnel-local.spec.ts --project=chromium` |  |
| `settings.spec.ts` | direct | `e2e-web settings.spec.ts --project=chromium` |  |
| `web-ops-08-inventory-pagination.spec.ts` | direct | `e2e-web web-ops-08-inventory-pagination.spec.ts --project=chromium` |  |
| `web-ops-clock.spec.ts` | direct | `e2e-web web-ops-clock.spec.ts --project=chromium` |  |
| `web-ops-container-detail.spec.ts` | direct | `e2e-web web-ops-container-detail.spec.ts --project=chromium` |  |
| `web-ops-container-index.spec.ts` | direct | `e2e-web web-ops-container-index.spec.ts --project=chromium` |  |
| `web-ops-container-search.spec.ts` | direct | `e2e-web web-ops-container-search.spec.ts --project=chromium` |  |
| `web-ops-exit-gate.spec.ts` | direct | `e2e-web web-ops-exit-gate.spec.ts --project=chromium` |  |
| `web-ops-inventory.spec.ts` | direct | `e2e-web web-ops-inventory.spec.ts --project=chromium` |  |
| `web-ops-layout.spec.ts` | direct | `e2e-web web-ops-layout.spec.ts --project=chromium` |  |
| `work-hours.spec.ts` | direct | `e2e-web work-hours.spec.ts --project=chromium` |  |
| `dashboard.spec.ts` | script | `scripts/run-dashboard-exit-gate-e2e.sh dashboard.spec.ts --project=chromium` |  |
| `dashboard-drilldown.spec.ts` | script | `scripts/run-dashboard-exit-gate-e2e.sh dashboard-drilldown.spec.ts --project=chromium` |  |
| `file-upload-unicode.spec.ts` | script | `scripts/run-file-upload-01-e2e.sh` | includes a failure probe |
| `unloading-wage.spec.ts` | script | `scripts/run-unload-wage-14-e2e.sh` | failure probe, then chromium and mobile-chrome |
| `unloading-wage-fixture-cleanup.spec.ts` | via | inside the `unloading-wage.spec.ts` entry | cleanup step of run-unload-wage-14-e2e.sh |
| `dashboard-clock-integrity.spec.ts` | script | `scripts/run-web-dashboard-09-e2e.sh` | also runs unloading-wage.spec.ts (chromium) |
| `dashboard-09-fixture-cleanup.spec.ts` | via | inside the `dashboard-clock-integrity.spec.ts` entry | cleanup step of run-web-dashboard-09-e2e.sh |
| `unload-report-rich-text.spec.ts` | script | `scripts/verify-unload-report-02.sh` | rebuilds the stack; failure probe and visual gate |
| `current-artifact-replacement.spec.ts` | script | `scripts/verify-unload-report-04.sh` | rebuilds the stack; repair dry-run in a scratch database |
| `adaptive-report-layout.spec.ts` | script | `scripts/verify-unload-report-05.sh` | rebuilds the stack; failure and conservation probes |
| `wage-hours-08.spec.ts` | script | `scripts/run-wage-hours-08-e2e.sh` | rebuilds the stack; needs the local real attendance sample |
| `public-deploy-04-dual-ingress.spec.ts` | script | `scripts/run-public-deploy-04-dual-ingress.sh` | recreates api/web/nginx in public mode, then restores them |
| `public-deploy-09-access-scan.spec.ts` | script | `scripts/run-public-deploy-09-access-emulator.sh` | recreates api/web/nginx in public mode, then restores them |
| `public-deploy-11-static-cache.spec.ts` | script | `scripts/run-public-deploy-11-ingress-performance.sh` | recreates api/web/nginx in public mode, then restores them |
| `public-deploy-05-cloud-profile.spec.ts` | script | `scripts/run-public-deploy-05-cloud-profile.sh` | separate bestar-cloud project with a temporary data root |

Direct entries log in as `E2E_ADMIN_EMAIL` and clean up in their own `afterEach`/`finally`.
Script entries create and delete their own temporary administrator, so they never use the
exported credentials. Never start a script spec directly with `e2e-web`: only
`file-upload-unicode` refuses at once (naming its script), the cleanup helpers and the
`public-deploy-*` phases skip themselves, and the others would run without the isolation and
cleanup their script provides. The runner always starts them through their script.

`scripts/verify-unload-report-01.sh` also runs `unload-report-rich-text.spec.ts`, but it
leaves its fixture behind by design (UNLOAD-REPORT-01 evidence). The manifest uses
`verify-unload-report-02.sh`, which covers the same spec and cleans up.

`public-deploy-05-cloud-profile.spec.ts` starts a separate `bestar-cloud` Compose project
with a temporary data root and removes it again; it does not touch the local stack's data.

## 6. Cleanup rules

- A spec removes every row and file it created, also when it fails. The runner proves it:
  run start and end counts must be equal for every table except the audit and session
  tables, and for the storage file count.
- Audit and session tables (`*_audit_events`, `native_auth_sessions`,
  `native_refresh_tokens`) only grow; logins and audited actions add rows by design. They
  are listed separately (`audit=`) and do not fail a run.
- Deleting an import through `DELETE /api/imports/:id` keeps a tombstone row and a deletion
  record on purpose (product history). A spec that uses it must still remove its own rows.
  Database fixtures and cleanup go through `apps/web/e2e/fixtures/db-fixture.ts`.
- Clean up by keys the test created (ids, run-specific prefixes, derived SHA-256), never by
  broad patterns that could match real local data.
- Never reuse or change records the test did not create. Upload a derived copy with its own
  SHA-256 (see `real-workbook-fixture.ts`, or the attendance header bytes 52-55 used by
  `work-hours.spec.ts` and `locale-switch.spec.ts`) instead of accepting a 409 and working
  on the existing import.
- Anything summarised per month (unloading-wage settlements, monthly summaries) uses a
  dedicated historical month that holds no other data, and the spec checks that it is empty
  first: `2001-01` for the unloading-wage and dashboard-09 scripts, `2001-02` for
  `locale-switch`.
- Settings a spec changes are put back to the values it found, not to the defaults
  (`pallet-policy-full-stack` starts from the defaults and restores the original values).
  Row counts cannot catch a changed value.
- Never use `prisma migrate reset`, `db push`, `docker compose down -v`, and never empty
  `storage/`. Local `storage/` holds real files.

## 7. Common failures

- **429 `AUTH_RATE_LIMITED`.** Browser logins are limited per client address and email
  (`AUTH_RATE_LIMIT_MAX=10` per `AUTH_RATE_LIMIT_WINDOW_SECONDS=60`). Every direct spec logs
  in as the same administrator, so the runner waits 65 seconds between direct specs. Do not
  start a second run or a manual Playwright run at the same time (the lock prevents a second
  runner), and do not raise the limit.
- **502 or "stack does not answer through nginx".** After `up -d --build` recreates `api`
  or `web`, nginx can keep the old container addresses. Run `C restart nginx`. The runner
  does this once by itself before each entry.
- **409 `DUPLICATE_IMPORT`.** A previous run was interrupted or a script spec was started
  directly, and its import is still there. Find it by the spec's file name or prefix, delete
  it with the spec's own cleanup (or the API plus `db-fixture.ts`), then run the spec again
  through the runner.
- **`test-results/` is empty after a run.** Playwright clears its output directory at the
  start of every run, and several scripts use `test-results/`. The runner keeps its own
  results in `web-e2e-results/`.
- **A spec passes alone but leaves rows (`RESIDUE`).** Look at `<spec>/result.txt`
  (`residue=`) and `counts-before/after.txt` to see which table changed, then fix the
  spec's cleanup. Do not delete the rows by hand and move on.
- **Slow `docker build` on this Mac.** If Docker Hub is unreachable, BuildKit waits about
  two minutes for base image metadata and then uses the local cache. That is not a failure.

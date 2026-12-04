# PUBLIC-DEPLOY-05 Cloud Single-Host Compose Profile — Verification

- Task: `prompts/tasks/PUBLIC-DEPLOY-05Cloud Single-Host Compose Profile.md`
- Date: 2026-12-04 (America/Edmonton)
- Host: macOS development machine, Docker Desktop, Docker Compose v5.8.1
- Scope: repository profile only. No cloud resource, real token, domain, IP or business data was used.

## 1. Pre-change facts (proved with `docker compose config`)

| # | Fact | Evidence |
| --- | --- | --- |
| 1 | `compose.local.yml` + `compose.public.yml` renders `LAN_BROWSER_ENABLED: "true"` and publishes nginx `80` | rendered `{"lan":"true","nginx":[{"host_ip":"127.0.0.1","published":"8080","target":8080},{"host_ip":"127.0.0.1","published":"80","target":80}]}` |
| 2 | Public profile refuses to render without `LAN_BROWSER_ORIGINS` / `LAN_BIND_ADDRESS` | `required variable LAN_BROWSER_ORIGINS is missing a value`; `required variable LAN_BIND_ADDRESS is missing a value` |
| 3 | Without `--env-file`, `POSTGRES_PASSWORD` falls back to the development default | `compose.local.yml` alone renders the documented development default password (root cause of `P1000`) |

The cloud therefore cannot disable the LAN by blanking variables; a separate overlay was built.

## 2. What was delivered

| File | Purpose |
| --- | --- |
| `infra/docker/compose.cloud.yml` | Cloud overlay: `compose.local.yml` + `compose.cloudflare-tunnel.yml` + this file. No duplicated service definitions. |
| `infra/nginx/nginx.cloud.conf` | Cloud nginx: public listener only (no LAN `server` block). |
| `infra/nginx/shared/upstreams.conf`, `infra/nginx/shared/public-listener.conf` | Public 8080 listener and upstreams extracted once, included by both `nginx.public.conf` and `nginx.cloud.conf`. |
| `infra/nginx/nginx.public.conf`, `infra/docker/compose.public.yml` | Windows dual-ingress profile now includes the shared snippets (read-only mount `../nginx/shared:/etc/nginx/bestar`). |
| `scripts/test-cloud-compose-contract.sh` | Static contract: positive + negative mutations. |
| `scripts/cloud-data-root-init.sh` | Idempotent, additive preparation of `${BESTAR_DATA_ROOT}/postgres` and `${BESTAR_DATA_ROOT}/storage`. |
| `scripts/run-public-deploy-05-cloud-profile.sh`, `infra/docker/compose.cloud-test.yml`, `apps/web/e2e/public-deploy-05-cloud-profile.spec.ts` | Runtime verification on a dev machine (temporary data root, TLS edge emulator instead of a real token). |
| `scripts/verify-cloudflare-tunnel-contract.sh` | Now checks the public listener in the shared snippet and the snippet mount. |
| `apps/api/src/config/public-deployment.config.spec.ts`, `apps/api/src/auth/browser-ingress.spec.ts` | Cloud-contract unit cases. |
| `.env.example` | Cloud profile variable notes (placeholders only). |

### Cloud start command (repository root)

```bash
scripts/cloud-data-root-init.sh "$BESTAR_DATA_ROOT"     # once, after mounting the block volume
docker compose --env-file .env \
  -f infra/docker/compose.local.yml \
  -f infra/docker/compose.cloudflare-tunnel.yml \
  -f infra/docker/compose.cloud.yml \
  --profile public-tunnel up -d
# first start on an empty database only (idempotent):
docker exec bestar_api_cloud pnpm --filter api prisma db seed
```

Never combine `compose.cloud.yml` with `compose.public.yml`. Never run `down -v`.

### Names for PUBLIC-DEPLOY-07 / 10

| Kind | Name |
| --- | --- |
| Compose project | `bestar-cloud` (fixed by `name:` in the overlay) |
| Containers | `bestar_postgres_cloud`, `bestar_redis_cloud`, `bestar_api_cloud`, `bestar_web_cloud`, `bestar_worker_python_cloud`, `bestar_nginx_cloud`, `bestar_cloudflared_cloud` |
| Images | `bestar_api_cloud:latest`, `bestar_web_cloud:latest`, `bestar_worker_python_cloud:latest` (nginx/postgres/redis/cloudflared images unchanged) |
| Named volumes | none (top-level `volumes: !reset {}`) |
| Bind mounts | `${BESTAR_DATA_ROOT}/postgres` → `/var/lib/postgresql/data`; `${BESTAR_DATA_ROOT}/storage` → `/workspace/storage` (api, worker-python, e2e-web); `create_host_path: false` |
| Networks | `bestar-cloud_default` (subnet `10.250.50.0/24`, nginx fixed at `10.250.50.10`); `bestar-cloud_bestar_public_tunnel` (nginx + cloudflared only) |
| Host ports | none |

## 3. Contract decisions

- **Ingress.** Only nginx `8080` exists. nginx has no host port at all (the contract would also accept a `127.0.0.1:<port>:8080` binding, nothing else). `X-Bestar-Browser-Ingress public` and `X-Forwarded-Proto https` are always set by nginx; no `X-Forwarded-*` / ingress header is copied from the client.
- **API.** `PUBLIC_DEPLOYMENT_ENABLED=true`, `LAN_BROWSER_ENABLED=false`, `LAN_BROWSER_ORIGINS` removed from the environment (`!reset`), `BROWSER_COOKIE_SECURE=true`, `AUTH_RATE_LIMIT_FAIL_CLOSED=true`. Trusted proxy = nginx only: `TRUSTED_PROXY_CIDRS` must equal `10.250.50.10/32`.
- **Required variables.** `POSTGRES_PASSWORD`, `JWT_SECRET`, `PUBLIC_BASE_URL`, `CORS_ORIGINS`, `TRUSTED_PROXY_MODE`, `TRUSTED_PROXY_CIDRS`, `BESTAR_DATA_ROOT` use `${VAR:?...}`. `DATABASE_URL` (api, worker-python) and e2e-web are rewritten so the development password can no longer render anywhere.
- **Data root.** Binds use `create_host_path: false`, so an unmounted/unprepared data root fails the start instead of writing onto the boot disk. PostgreSQL directory is created `0700`; the official entrypoint takes ownership. No `chmod 777`.
- **Migration gate.** Unchanged API command: `prisma migrate deploy && node dist/src/main.js`. A failed migration exits before the server starts, so the API never becomes healthy and nginx (which waits for `api: service_healthy`) never routes writes. The contract asserts this ordering.
- **Restart/health.** All long-running services `restart: unless-stopped`; start order postgres/redis → api/worker → web → nginx → cloudflared, all on `service_healthy`. nginx healthcheck uses `127.0.0.1:8080` (there is no port 80).

## 4. Resource limits and measurement

Measured with `docker stats` sampled about once per second while `scripts/run-public-deploy-05-cloud-profile.sh` ran
the cloud stack on the Mac (Apple Silicon, arm64 images). Values are peak RSS in MiB.

| Phase | api | web | worker-python | postgres | redis | nginx |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Idle (45 s after healthy) | 161 | 71 | 2 | 32 | 10 | 4 |
| Browser login + import, parse, Excel report, label PDF (real fixture) | 378 | 97 | 177 | 62 | 11 | 5 |
| Wage workbook generation (`pytest -k wage`, 46 tests, in worker) | 285 | 82 | 316 | 38 | 10 | 4 |
| Whole run peak | 500 | 97 | 316 | 62 | 11 | 5 |
| Peak CPU % (100 % = 1 core) | 148 | 43 | 103 | 47 | 7 | 7 |

Limits (2 OCPU / 8 GB VM; contract keeps the sum ≤ 6.5 GiB so ≥ 1.5 GiB stays for the OS and Docker):

| Service | mem_limit | cpus | pids_limit | Headroom vs peak |
| --- | ---: | ---: | ---: | --- |
| api (also runs the embedded Python document generators) | 2g | 1.50 | 512 | ~4× |
| web | 768m | 1.00 | 256 | ~8× (Next.js cache growth) |
| worker-python | 1g | 1.00 | 256 | ~3× |
| postgres | 1g | 1.00 | 200 | sized for real data growth, not the empty test DB |
| redis | 256m | 0.50 | 64 | — |
| nginx | 128m | 0.50 | 64 | — |
| cloudflared (unchanged, tunnel overlay) | 256m | 0.50 | 100 | — |
| **Total** | **5.375 GiB** | | | |

Logs: every service uses `json-file` with `max-size: 10m`, `max-file: 5` (cloudflared keeps `10m × 3`).
No business function was removed or disabled. Native ARM VM numbers are re-measured in PUBLIC-DEPLOY-06/10.

## 5. Tests actually run

| Command | Result |
| --- | --- |
| `scripts/test-cloud-compose-contract.sh` | PASS: positive contract; missing root `.env`; each of 7 required variables missing **and** empty (14 cases); 18 mutations (33 negative cases in total): `postgres_HOST_PORT`, `redis_HOST_PORT`, `NGINX_NON_LOOPBACK_PORT`, `NGINX_LAN_PORT`, `NGINX_LAN_LISTENER`, `CLOUD_NGINX_CONFIG`, `LAN_BROWSER_ENABLED`, `LAN_BROWSER_ORIGINS_PRESENT`, `TUNNEL_NETWORK_ISOLATION` (cloudflared on default network; API on tunnel network), `TRUSTED_PROXY_NOT_NGINX_ONLY`, `DATA_ROOT` (named volume; storage outside root), `RESOURCE_LOG_RESTART_POLICY` (no mem limit; no log rotation), `MEMORY_BUDGET_EXCEEDED`, `HEALTH_DEPENDENCIES`, `DEFAULT_SECRET_RENDERED` |
| `scripts/test-cloudflare-tunnel-contract.sh` | PASS |
| `scripts/verify-public-deployment-contract.sh` | PASS |
| Windows profile equivalence | `compose.local + public + tunnel` JSON before/after differs only by the added read-only `/etc/nginx/bestar` mount; `nginx.public.conf` with includes flattened is line-for-line identical to `HEAD` (`EQUIVALENT`); `nginx -t` passes |
| `scripts/run-public-deploy-05-cloud-profile.sh --reuse-local-images` | PASS (see §6) |
| API config + ingress unit (`public-deployment.config.spec.ts`, `browser-ingress.spec.ts`) | 37/37 pass |
| `api lint`, `api typecheck`, `web lint`, `web typecheck`, `web test` | pass (dev stack rebuilt with `up -d --build`) |
| `api test --runInBand` | 437/438; the one failure is unrelated to this Task, see §7 |
| `scripts/run-public-deploy-04-dual-ingress.sh` | see §6.3 |

### API unit cases covering acceptance item "LAN disabled"

- `public deployment configuration › accepts the cloud single-host contract with LAN disabled and no LAN origin`
- `… › fails closed when the cloud contract receives a LAN origin` (`LAN_BROWSER_ORIGINS_REQUIRE_ENABLE`, `PUBLIC_CORS_HTTPS_ORIGINS_REQUIRED`)
- `browser ingress policy on the cloud single-host profile › accepts public ingress forwarded by nginx`
- `… › fails closed for LAN or non-nginx input` (LAN ingress → `LAN_BROWSER_INGRESS_MISMATCH`; HTTP LAN origin → `CSRF_ORIGIN_REJECTED`; peers other than nginx, e.g. `10.250.50.11`, `172.18.0.5` → `UNTRUSTED_BROWSER_INGRESS`)

## 6. Runtime verification (cloud profile on the Mac)

### 6.1 Image provenance

Docker Hub was unreachable during the first attempts (`x509: certificate is valid for *.facebook.com … not registry-1.docker.io`), so the
runner was executed with `--reuse-local-images`: the existing development images were tagged as the cloud images. Before that, every
source file baked into `bestar_api_local`, `bestar_web_local`, `bestar_worker_python_local` and `bestar_web_e2e_local` was hashed and
compared with the worktree: identical except the two changed API spec files and the new E2E spec (the new spec is mounted read-only into
the E2E run). The registry recovered later the same session; the dev stack was then rebuilt normally for lint/typecheck/unit and the
04 regression. The runner's default mode (`compose build`) was then run once as well; it reached healthy, passed the tunnel probe and
the spoofed-ingress test, but both browser tests failed on React hydration error #418 — see §7 (base-image time-zone data, not the
cloud profile).

### 6.2 Result

Temporary `BESTAR_DATA_ROOT` under `$TMPDIR`, synthetic secrets, `PUBLIC_BASE_URL=https://public-edge-emulator`, `TRUSTED_PROXY_CIDRS=10.250.50.10/32`.

| Step | Result |
| --- | --- |
| `up -d --wait` postgres, redis, api, web, worker-python, nginx | all healthy in ~30 s (migrations applied on the empty DB) |
| Host ports (`docker ps` for project `bestar-cloud`) | none published |
| Mounts | no named/anonymous volume; `PG_VERSION` present under `${BESTAR_DATA_ROOT}/postgres` |
| `tunnel-origin-probe` (on the tunnel network) | `CLOUD_TUNNEL_PROBE_PASS`: `nginx:8080` health and `/` reachable; `nginx:80`, `api:4000`, `web:3000` unreachable |
| `prisma db seed` | default roles/permissions created (required on any empty DB) |
| Chromium en | `/login` `lang=en`, sign in through the form, dashboard, Secure/Lax cookies, refresh (access cookie removed → reload renews, refresh cookie rotates), sign out, `/api/auth/me` 401; no Chinese phrase; no infrastructure term; no console/page error — PASS |
| Chromium zh-CN | same flow with `lang=zh-CN`, `登录` / `运营中控台` / `退出登录`; no English phrase — PASS |
| Spoofed `X-Bestar-Browser-Ingress: lan` + HTTP LAN origin | 403 `CSRF_ORIGIN_REJECTED` (nginx overwrote the header); health has HSTS and `Cache-Control: no-store` — PASS |
| Workload (real fixture `Unloading Plan CSNU8877228.xlsx`): upload, parse, Excel report, label PDF, download | PASS; `${BESTAR_DATA_ROOT}/storage`: `original_files` 1, `reports` 2, `labels` 2 files |
| `docker compose down` (no `-v`) → containers gone → `up --wait` | PASS; same import readable and the same report downloads with identical byte length |

Infrastructure terms checked in body text and markup: cloud container/project names, `BESTAR_DATA_ROOT`, `/workspace/`, PostgreSQL data path, `OCI`, `ocid1.`, `10.250.50.x`, `nginx`, `docker`, edge host name.

### 6.3 Windows dual-ingress and development regression

- `scripts/run-public-deploy-04-dual-ingress.sh` (dev stack rebuilt, e2e image rebuilt): normal → outage → normal → LAN-disabled
  public-only phases all passed — `PUBLIC-DEPLOY-04 dual-ingress Chromium and outage regression: PASS`.
- `scripts/healthcheck.sh`: `Healthcheck passed.`

## 7. Findings outside this Task (global time-zone data change — needs its own diagnosis)

A fresh pull of `node:22-bookworm-slim` now ships Node `22.23.5` with tzdata `2026e`, in which `America/Edmonton` stays on
UTC-6 ("MDT") after November 2026. Images built from the older base (Node `22.23.1`/`22.23.2`, tzdata `2026a`) give MST (UTC-7) in winter as before.
Two symptoms seen in this Session, neither caused by a file of this Task:

1. API unit `business-time.service.spec.ts › uses Edmonton month boundaries across MST, MDT, year end, and DST` fails in the
   rebuilt `bestar_api_local` (December range starts `06:00Z` instead of `07:00Z`); passes in the older image.
2. The cloud runner in build mode produced `bestar_web_cloud` on Node `22.23.5`: the server renders the operational clock as
   MDT while Chromium 149 in the e2e image renders MST, so hydration fails with React #418 on `/login` and `/`. The dev
   `bestar_web_local` was built from the cached older base (tzdata `2026a`) and has no error, which is why the 04 regression passed.

Every freshly built image (Windows, cloud, ARM64 in PUBLIC-DEPLOY-06) will hit this.

**Decision (project owner, 2026-12-04):** Alberta no longer changes clocks and stays on MDT permanently, so UTC-6 after
November 2026 is correct. tzdata `2026e` is right; images with tzdata `2026a` and test expectations that assume a winter MST
(UTC-7) are outdated. Per project rule this is fixed globally in a separate diagnosis session (server images, tests, and any
browser-side formatting that depends on the client's own time-zone data), not per page.

**Resolution (permanent-MDT session, 2026-12-04):** business time no longer depends on any runtime's tz data.
API (`apps/api/src/common/operational-time.ts`), Web (`apps/web/src/lib/date-time.ts`, shared by SSR and the browser), the
mobile app (`load-job-view-model.ts`) and the worker (`worker_python/time_utils.py`) apply one explicit rule: for
`America/Edmonton`, instants from `2026-11-01T06:00:00Z` (00:00 MDT) use fixed UTC-6 named with the locale's MDT label; earlier
instants keep the IANA rules, on which every tz data version agrees. Browser `datetime-local` inputs are read as operational wall
time, not the browser zone; the PostgreSQL-side month in the dashboard e2e fixture is now passed in from the shared helper. Node
images pin `node:22.23.5-bookworm-slim` (tzdata `2026e`) with a build-time guard; Debian images upgrade `tzdata`. Tests simulate
stale tz data to prove independence.

## 8. Not covered here (later Tasks)

ARM64 native parity (06), Linux operations and off-provider backup (07), migration tooling (08), `/mobile` through Access (09),
OCI provisioning and cutover (10).

#!/usr/bin/env bash
# PUBLIC-DEPLOY-05 runtime verification of the cloud single-host profile on a
# development machine. It starts an isolated `bestar-cloud` project next to the
# development stack (no host port is published), with a temporary
# BESTAR_DATA_ROOT, synthetic secrets and a TLS edge emulator instead of a real
# Cloudflare token. It never touches the development storage/ or its volume.
#
# Evidence (no secret, domain or IP) is written to test-results/public-deploy-05/.
# Set KEEP_CLOUD_TEST_DATA=1 to keep the temporary data root for inspection.
#
# --reuse-local-images: when the registry is unreachable, tag the existing
# development images as the cloud images instead of building. Use it only after
# proving the development images were built from the current source.
set -euo pipefail

reuse_local_images=false
[[ "${1:-}" == "--reuse-local-images" ]] && reuse_local_images=true

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
docker_dir="$repo_root/infra/docker"
evidence_dir="$repo_root/test-results/public-deploy-05"
work_dir="$(mktemp -d "${TMPDIR:-/tmp}/bestar-cloud-05.XXXXXX")"
data_root="$work_dir/data"
tls_dir="$work_dir/tls"
env_file="$work_dir/cloud.env"
token_file="$work_dir/tunnel-token-fixture"
stats_file="$evidence_dir/docker-stats.tsv"
phase_file="$evidence_dir/phases.log"
sampler_pid=""

mkdir -p "$data_root" "$tls_dir" "$evidence_dir"
: >"$stats_file"
: >"$phase_file"

run_suffix="$(date +%s)-$$"
test_user_id="public-deploy-05-$run_suffix"
test_email="public-deploy-05-$run_suffix@example.invalid"
test_password="$(openssl rand -base64 30 | tr -d '\n')Aa1!"

umask 077
printf '%s\n' 'static-test-fixture-not-a-cloud-token' >"$token_file"
printf '%s\n' \
  "POSTGRES_PASSWORD=$(openssl rand -hex 24)" \
  "JWT_SECRET=$(openssl rand -hex 32)" \
  'PUBLIC_BASE_URL=https://public-edge-emulator' \
  'CORS_ORIGINS=https://public-edge-emulator' \
  'TRUSTED_PROXY_MODE=cloudflare-tunnel' \
  'TRUSTED_PROXY_CIDRS=10.250.50.10/32' \
  "BESTAR_DATA_ROOT=$data_root" \
  "CLOUDFLARE_TUNNEL_TOKEN_FILE=$token_file" \
  "PUBLIC_DEPLOY_05_TLS_DIR=$tls_dir" >"$env_file"
umask 022

compose() {
  env -i PATH="$PATH" HOME="$HOME" \
    ${DOCKER_HOST:+DOCKER_HOST="$DOCKER_HOST"} \
    ${DOCKER_CONTEXT:+DOCKER_CONTEXT="$DOCKER_CONTEXT"} \
    ${DOCKER_CONFIG:+DOCKER_CONFIG="$DOCKER_CONFIG"} \
    docker compose --env-file "$env_file" \
      -f "$docker_dir/compose.local.yml" \
      -f "$docker_dir/compose.cloudflare-tunnel.yml" \
      -f "$docker_dir/compose.cloud.yml" \
      -f "$docker_dir/compose.cloud-test.yml" \
      "$@"
}

mark() {
  printf '%s\t%s\n' "$(date +%s)" "$1" | tee -a "$phase_file"
}

psql_cloud() {
  docker exec -i bestar_postgres_cloud sh -c \
    'psql -X -q -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" "$@"' sh "$@"
}

start_sampler() {
  (
    while :; do
      docker stats --no-stream --format '{{.Name}}\t{{.MemUsage}}\t{{.CPUPerc}}' \
        $(docker ps -q --filter label=com.docker.compose.project=bestar-cloud) 2>/dev/null \
        | sed "s/^/$(date +%s)\t/" >>"$stats_file" || true
      sleep 1
    done
  ) &
  sampler_pid=$!
}

cleanup() {
  local status=$?
  trap - EXIT
  set +e
  [[ -n "$sampler_pid" ]] && kill "$sampler_pid" 2>/dev/null
  compose --profile cloud-test --profile public-tunnel-test --profile e2e down --remove-orphans >/dev/null 2>&1
  if [[ "${KEEP_CLOUD_TEST_DATA:-}" == "1" ]]; then
    echo "kept temporary cloud data root under $work_dir"
  elif [[ "$work_dir" == */bestar-cloud-05.* ]]; then
    rm -rf "$work_dir"
  fi
  exit "$status"
}
trap cleanup EXIT

run_e2e_phase() {
  local phase="$1"
  mark "e2e-$phase-start"
  compose --profile cloud-test --profile e2e run --rm --no-deps \
    -e E2E_ADMIN_EMAIL="$test_email" \
    -e E2E_ADMIN_PASSWORD="$test_password" \
    -e PUBLIC_DEPLOY_05_PHASE="$phase" \
    -v "$repo_root/apps/web/e2e/public-deploy-05-cloud-profile.spec.ts:/workspace/apps/web/e2e/public-deploy-05-cloud-profile.spec.ts:ro" \
    e2e-web pnpm exec playwright test public-deploy-05-cloud-profile.spec.ts \
      --project=chromium --output=test-results/public-deploy-05/playwright-"$phase"
  mark "e2e-$phase-end"
}

assert_no_host_ports() {
  local published
  published="$(docker ps --filter label=com.docker.compose.project=bestar-cloud --format '{{.Names}} {{.Ports}}' | grep -- '->' || true)"
  if [[ -n "$published" ]]; then
    echo "CLOUD_RUNTIME_FAILED:HOST_PORT_PUBLISHED" >&2
    echo "$published" >&2
    exit 1
  fi
}

assert_data_under_root() {
  [[ -f "$data_root/postgres/PG_VERSION" ]] || { echo "CLOUD_RUNTIME_FAILED:POSTGRES_NOT_IN_DATA_ROOT" >&2; exit 1; }
  local mounts
  mounts="$(docker inspect -f '{{range .Mounts}}{{.Type}} {{.Destination}}{{"\n"}}{{end}}' \
    bestar_postgres_cloud bestar_api_cloud bestar_worker_python_cloud)"
  if grep -q '^volume ' <<<"$mounts"; then
    echo "CLOUD_RUNTIME_FAILED:NAMED_OR_ANONYMOUS_VOLUME" >&2
    exit 1
  fi
}

count_files() {
  find "$data_root/storage/$1" -type f ! -name .gitkeep 2>/dev/null | wc -l | tr -d ' '
}

mark "init"
"$repo_root/scripts/cloud-data-root-init.sh" "$data_root"
openssl req -x509 -newkey rsa:2048 -nodes -days 1 \
  -subj '/CN=public-edge-emulator' \
  -addext 'subjectAltName=DNS:public-edge-emulator' \
  -keyout "$tls_dir/tls.key" -out "$tls_dir/tls.crt" >/dev/null 2>&1
chmod 0644 "$tls_dir/tls.key"

mark "build"
if [[ "$reuse_local_images" == true ]]; then
  for service in api web worker_python; do
    docker tag "bestar_${service}_local:latest" "bestar_${service}_cloud:latest"
  done
  docker image inspect bestar_web_e2e_local:latest >/dev/null
else
  compose build api web worker-python
  compose --profile cloud-test --profile e2e build e2e-web
fi

mark "up"
start_sampler
compose up -d --no-build --wait --wait-timeout 600 postgres redis api web worker-python nginx
mark "healthy"
compose ps --format '{{.Name}}\t{{.Service}}\t{{.Status}}' | tee "$evidence_dir/compose-ps.txt"
assert_no_host_ports
assert_data_under_root

mark "tunnel-probe"
compose --profile public-tunnel-test run --rm tunnel-origin-probe | tee "$evidence_dir/tunnel-probe.txt"
grep -Fq CLOUD_TUNNEL_PROBE_PASS "$evidence_dir/tunnel-probe.txt"

mark "idle-start"
sleep 45
mark "idle-end"

# A fresh database needs the documented idempotent seed for default roles and
# permissions (docs/runbooks/deploy-linux.md "Initialize Accounts").
mark "seed"
docker exec bestar_api_cloud pnpm --filter api prisma db seed

test_hash="$(
  docker exec -e TASK_PASSWORD="$test_password" bestar_api_cloud node -e \
    'const {PasswordService}=require("/workspace/apps/api/dist/src/auth/password.service"); new PasswordService().hashPassword(process.env.TASK_PASSWORD).then((value)=>process.stdout.write(value))'
)"
psql_cloud -v user_id="$test_user_id" -v email="$test_email" -v password_hash="$test_hash" <<'SQL'
BEGIN;
INSERT INTO users
  (id, email, name, password_hash, role, is_active, created_at, updated_at)
VALUES
  (:'user_id', :'email', 'PUBLIC-DEPLOY-05 E2E Admin', :'password_hash',
   'OFFICE', true, NOW(), NOW());
INSERT INTO user_roles
  (id, user_id, role_id, assigned_at, created_at, updated_at)
SELECT :'user_id' || '-role', :'user_id', id, NOW(), NOW(), NOW()
FROM roles WHERE code = 'ADMIN';
COMMIT;
SQL

compose --profile cloud-test up -d --wait public-edge-emulator
run_e2e_phase browser
run_e2e_phase workload

mark "wage-start"
docker exec bestar_worker_python_cloud uv run pytest -q tests -k "wage" -p no:cacheprovider \
  | tail -3 | tee "$evidence_dir/wage-workload.txt"
mark "wage-end"

for kind in original_files reports labels; do
  count="$(count_files "$kind")"
  echo "storage/$kind files under data root: $count" | tee -a "$evidence_dir/storage-files.txt"
  [[ "$count" -gt 0 ]] || { echo "CLOUD_RUNTIME_FAILED:STORAGE_NOT_IN_DATA_ROOT:$kind" >&2; exit 1; }
done
du -sh "$data_root/postgres" "$data_root/storage" | awk '{print $1}' | paste -sd' ' - \
  | sed 's/^/data root usage (postgres storage): /' | tee -a "$evidence_dir/storage-files.txt"

mark "down-up"
compose --profile cloud-test down
docker ps -a --filter label=com.docker.compose.project=bestar-cloud --format '{{.Names}}' | grep -q . \
  && { echo "CLOUD_RUNTIME_FAILED:CONTAINERS_SURVIVED_DOWN" >&2; exit 1; }
compose up -d --no-build --wait --wait-timeout 600 postgres redis api web worker-python nginx
assert_no_host_ports
assert_data_under_root
compose --profile cloud-test up -d --wait public-edge-emulator
run_e2e_phase persistence
mark "done"

kill "$sampler_pid" 2>/dev/null || true
sampler_pid=""
echo "PUBLIC-DEPLOY-05 cloud profile runtime verification: PASS"

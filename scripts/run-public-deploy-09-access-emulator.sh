#!/usr/bin/env bash
# PUBLIC-DEPLOY-09: Chromium Web mobile scan behind an emulated Cloudflare
# Access edge. Starts the public profile plus the TEST-ONLY Access emulator
# overlay, creates a disposable admin, runs the prepare / scan / camera phases
# of apps/web/e2e/public-deploy-09-access-scan.spec.ts and removes every row,
# stored file and generated document the run created.
#
# PUBLIC_DEPLOY_09_PHASES (default "prepare scan camera") limits the phases;
# "prepare" must run first because it writes the fixture the others read.
# PUBLIC_DEPLOY_09_BUILD=0 starts the existing api/web images without a build.
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
local_compose="$repo_root/infra/docker/compose.local.yml"
public_compose="$repo_root/infra/docker/compose.public.yml"
tunnel_compose="$repo_root/infra/docker/compose.cloudflare-tunnel.yml"
test_compose="$repo_root/infra/docker/compose.public-access-emulator-test.yml"
evidence_dir="$repo_root/test-results/public-deploy-09"
tls_dir="$(mktemp -d)"
run_suffix="$(date +%s)-$$"
test_user_id="public-deploy-09-$run_suffix"
test_email="public-deploy-09-$run_suffix@example.invalid"
test_password="$(openssl rand -base64 30 | tr -d '\n')Aa1!"
test_secret="$(openssl rand -hex 32)"
phases="${PUBLIC_DEPLOY_09_PHASES:-prepare scan camera}"

export PUBLIC_BASE_URL=https://public-access-emulator
export CORS_ORIGINS=https://public-access-emulator
export LAN_BROWSER_ORIGINS=http://nginx
export LAN_BIND_ADDRESS=127.0.0.1
export LAN_HTTP_PORT=18091
export PUBLIC_HTTP_PORT=18090
export PUBLIC_DEPLOY_09_TLS_DIR="$tls_dir"
export TRUSTED_PROXY_MODE=cloudflare-tunnel
export TRUSTED_PROXY_CIDRS=172.16.0.0/12
export JWT_SECRET="$test_secret"

compose_args=(
  -f "$local_compose"
  -f "$public_compose"
  -f "$tunnel_compose"
  -f "$test_compose"
)

psql_task() {
  docker compose -f "$local_compose" exec -T postgres sh -c \
    'psql -X -q -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" "$@"' \
    sh "$@"
}

cleanup_user() {
  psql_task -v user_id="$test_user_id" <<'SQL'
BEGIN;
DELETE FROM auth_audit_events
WHERE user_id = :'user_id' OR actor_user_id = :'user_id';
DELETE FROM native_auth_sessions
WHERE user_id = :'user_id' OR revoked_by_user_id = :'user_id';
DELETE FROM user_roles
WHERE user_id = :'user_id' OR assigned_by_id = :'user_id';
DELETE FROM users WHERE id = :'user_id';
COMMIT;
SQL
}

cleanup_business_fixture() {
  local storage_path relative_path host_path storage_paths

  storage_paths="$(
    psql_task -At -v user_id="$test_user_id" <<'SQL'
WITH target_imports AS (
  SELECT id FROM import_files
  WHERE imported_by_id = :'user_id'
     OR original_filename LIKE 'public-deploy-09-%'
), target_containers AS (
  SELECT id FROM containers
  WHERE import_file_id IN (SELECT id FROM target_imports)
)
SELECT stored_path FROM import_files
WHERE id IN (SELECT id FROM target_imports)
UNION
SELECT storage_path FROM generated_files
WHERE import_file_id IN (SELECT id FROM target_imports)
   OR container_id IN (SELECT id FROM target_containers)
ORDER BY 1;
SQL
  )"

  psql_task -v user_id="$test_user_id" <<'SQL'
BEGIN;
CREATE TEMP TABLE pd09_imports (id text PRIMARY KEY) ON COMMIT DROP;
INSERT INTO pd09_imports (id)
SELECT id FROM import_files
WHERE imported_by_id = :'user_id'
   OR original_filename LIKE 'public-deploy-09-%';
CREATE TEMP TABLE pd09_containers (id text PRIMARY KEY) ON COMMIT DROP;
INSERT INTO pd09_containers (id)
SELECT id FROM containers WHERE import_file_id IN (SELECT id FROM pd09_imports);
CREATE TEMP TABLE pd09_lines (id text PRIMARY KEY) ON COMMIT DROP;
INSERT INTO pd09_lines (id)
SELECT id FROM container_lines WHERE container_id IN (SELECT id FROM pd09_containers);
CREATE TEMP TABLE pd09_destinations (id text PRIMARY KEY) ON COMMIT DROP;
INSERT INTO pd09_destinations (id)
SELECT id FROM container_destinations WHERE container_id IN (SELECT id FROM pd09_containers);
CREATE TEMP TABLE pd09_pallets (id text PRIMARY KEY) ON COMMIT DROP;
INSERT INTO pd09_pallets (id)
SELECT id FROM pallets WHERE container_destination_id IN (SELECT id FROM pd09_destinations);
CREATE TEMP TABLE pd09_generated (id text PRIMARY KEY) ON COMMIT DROP;
INSERT INTO pd09_generated (id)
SELECT id FROM generated_files
WHERE import_file_id IN (SELECT id FROM pd09_imports)
   OR container_id IN (SELECT id FROM pd09_containers);
CREATE TEMP TABLE pd09_load_jobs (id text PRIMARY KEY) ON COMMIT DROP;
INSERT INTO pd09_load_jobs (id)
SELECT id FROM load_jobs
WHERE created_by_id = :'user_id'
   OR container_id IN (SELECT id FROM pd09_containers)
UNION
SELECT load_job_id FROM load_job_lines
WHERE container_id IN (SELECT id FROM pd09_containers)
   OR container_destination_id IN (SELECT id FROM pd09_destinations);

DELETE FROM generated_file_replacements
WHERE old_generated_file_id IN (SELECT id FROM pd09_generated)
   OR new_generated_file_id IN (SELECT id FROM pd09_generated);
DELETE FROM correction_feedback
WHERE import_file_id IN (SELECT id FROM pd09_imports)
   OR container_id IN (SELECT id FROM pd09_containers)
   OR container_line_id IN (SELECT id FROM pd09_lines)
   OR container_destination_id IN (SELECT id FROM pd09_destinations)
   OR pallet_id IN (SELECT id FROM pd09_pallets)
   OR generated_file_id IN (SELECT id FROM pd09_generated);
DELETE FROM parser_profile_audit_events
WHERE import_file_id IN (SELECT id FROM pd09_imports)
   OR container_id IN (SELECT id FROM pd09_containers);
DELETE FROM parser_profile_reviews WHERE import_file_id IN (SELECT id FROM pd09_imports);
DELETE FROM parser_profile_evidence WHERE import_file_id IN (SELECT id FROM pd09_imports);
DELETE FROM pallet_events
WHERE pallet_id IN (SELECT id FROM pd09_pallets)
   OR load_job_id IN (SELECT id FROM pd09_load_jobs)
   OR operator_id = :'user_id';
DELETE FROM inventory_adjustments
WHERE container_id IN (SELECT id FROM pd09_containers)
   OR container_destination_id IN (SELECT id FROM pd09_destinations);
DELETE FROM async_jobs
WHERE import_file_id IN (SELECT id FROM pd09_imports)
   OR container_id IN (SELECT id FROM pd09_containers)
   OR generated_file_id IN (SELECT id FROM pd09_generated);
UPDATE pallets SET load_job_id = NULL WHERE id IN (SELECT id FROM pd09_pallets);
DELETE FROM load_job_lines WHERE load_job_id IN (SELECT id FROM pd09_load_jobs);
DELETE FROM load_jobs WHERE id IN (SELECT id FROM pd09_load_jobs);
DELETE FROM pallets WHERE id IN (SELECT id FROM pd09_pallets);
DELETE FROM container_lines WHERE id IN (SELECT id FROM pd09_lines);
DELETE FROM container_destinations WHERE id IN (SELECT id FROM pd09_destinations);
DELETE FROM generated_files WHERE id IN (SELECT id FROM pd09_generated);
DELETE FROM containers WHERE id IN (SELECT id FROM pd09_containers);
DELETE FROM import_files WHERE id IN (SELECT id FROM pd09_imports);
COMMIT;
SQL

  while IFS= read -r storage_path; do
    [[ -z "$storage_path" ]] && continue
    relative_path="${storage_path#/workspace/storage/}"
    if [[ "$relative_path" == "$storage_path" || "$relative_path" == *".."* ]]; then
      echo "Unsafe PUBLIC-DEPLOY-09 fixture path rejected: $storage_path" >&2
      return 1
    fi
    host_path="$repo_root/storage/$relative_path"
    find "$host_path" -maxdepth 0 -type f -delete 2>/dev/null || true
    # Each report/label attempt directory also holds the worker's manifest.
    case "$relative_path" in
      labels/*/*/*|reports/*/*/*)
        find "$(dirname "$host_path")" -maxdepth 1 -type f -name '*_manifest.json' -delete 2>/dev/null || true
        rmdir "$(dirname "$host_path")" "$(dirname "$(dirname "$host_path")")" 2>/dev/null || true
        ;;
    esac
  done <<< "$storage_paths"

  if [[ "$(psql_task -At -v user_id="$test_user_id" <<'SQL'
SELECT
  (SELECT COUNT(*) FROM import_files
   WHERE imported_by_id = :'user_id' OR original_filename LIKE 'public-deploy-09-%')
  + (SELECT COUNT(*) FROM load_jobs WHERE created_by_id = :'user_id');
SQL
)" != "0" ]]; then
    echo "PUBLIC-DEPLOY-09 fixture database cleanup was incomplete" >&2
    return 1
  fi
}

# Inventory may only be decremented once per pallet: at most one LOADED event
# per pallet across every scenario, including the replays after sign-in.
assert_single_decrement() {
  local result duplicates loaded
  result="$(psql_task -At -F '|' -v user_id="$test_user_id" <<'SQL'
WITH loaded AS (
  SELECT pallet_id, COUNT(*) AS n FROM pallet_events
  WHERE operator_id = :'user_id' AND event_type = 'LOADED'
  GROUP BY pallet_id
)
SELECT COUNT(*) FILTER (WHERE n > 1), COALESCE(SUM(n), 0) FROM loaded;
SQL
)"
  duplicates="${result%%|*}"
  loaded="${result##*|}"
  echo "PUBLIC-DEPLOY-09 LOADED events: $loaded; pallets with more than one: $duplicates"
  if [[ "$duplicates" != "0" ]]; then
    echo "PUBLIC-DEPLOY-09 found a pallet decremented more than once" >&2
    return 1
  fi
}

cleanup() {
  status=$?
  trap - EXIT
  set +e
  cleanup_business_fixture
  cleanup_user
  docker compose "${compose_args[@]}" --profile public-deploy-09-test rm -sf public-access-emulator >/dev/null 2>&1
  docker compose -f "$local_compose" up -d --no-deps --force-recreate api web nginx >/dev/null 2>&1
  find "$tls_dir" -type f -exec unlink {} + 2>/dev/null || true
  rmdir "$tls_dir" 2>/dev/null || true
  rm -f "$evidence_dir/fixture.json" "$evidence_dir/camera-qr.y4m"
  exit "$status"
}
trap cleanup EXIT

mkdir -p "$evidence_dir"
openssl req -x509 -newkey rsa:2048 -nodes -days 1 \
  -subj '/CN=public-access-emulator' \
  -addext 'subjectAltName=DNS:public-access-emulator,DNS:access-login-emulator' \
  -keyout "$tls_dir/tls.key" -out "$tls_dir/tls.crt" >/dev/null 2>&1
chmod 0644 "$tls_dir/tls.key" "$tls_dir/tls.crt"

build_flag=--build
if [[ "${PUBLIC_DEPLOY_09_BUILD:-1}" == "0" ]]; then
  # Reuse already-built api/web images (used to record the red baseline
  # against an image built from the committed code).
  build_flag=--no-build
fi
# --no-deps: PostgreSQL and Redis keep their development container (the public
# overlay would recreate them without host ports, and the cleanup restores only
# api/web/nginx).
docker compose "${compose_args[@]}" --profile public-deploy-09-test \
  up -d "$build_flag" --no-deps --wait api web nginx public-access-emulator
PUBLIC_DEPLOY_09_EDGE_IP="$(
  docker inspect "$(docker compose "${compose_args[@]}" --profile public-deploy-09-test ps -q public-access-emulator)" \
    | jq -r '.[0].NetworkSettings.Networks | to_entries | map(.value.IPAddress) | map(select(length > 0)) | first'
)"
export PUBLIC_DEPLOY_09_EDGE_IP
if [[ ! "$PUBLIC_DEPLOY_09_EDGE_IP" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "Unable to resolve the Access emulator container IP" >&2
  exit 1
fi
docker compose "${compose_args[@]}" --profile public-deploy-09-test --profile e2e build e2e-web

test_hash="$(
  docker compose -f "$local_compose" exec -T -e TASK_PASSWORD="$test_password" api node -e \
    'const {PasswordService}=require("/workspace/apps/api/dist/src/auth/password.service"); new PasswordService().hashPassword(process.env.TASK_PASSWORD).then((value)=>process.stdout.write(value))'
)"
cleanup_business_fixture
cleanup_user
psql_task -v user_id="$test_user_id" -v email="$test_email" -v password_hash="$test_hash" <<'SQL'
BEGIN;
INSERT INTO users
  (id, email, name, password_hash, role, is_active, created_at, updated_at)
VALUES
  (:'user_id', :'email', 'PUBLIC-DEPLOY-09 E2E Admin', :'password_hash',
   'OFFICE', true, NOW(), NOW());
INSERT INTO user_roles
  (id, user_id, role_id, assigned_at, created_at, updated_at)
SELECT
  :'user_id' || '-role', :'user_id', id, NOW(), NOW(), NOW()
FROM roles
WHERE code = 'ADMIN';
COMMIT;
SQL

# Contract of the emulated edge itself: a valid session passes, an expired
# AJAX request gets 401, everything else goes to the cross-origin login page,
# and the login round trip sets the session and returns to the same path.
docker compose "${compose_args[@]}" --profile public-deploy-09-test --profile e2e \
  run --rm --no-deps --entrypoint sh e2e-web -c '
    set -e
    code() { curl -ks -o /dev/null -w "%{http_code}" "$@"; }
    expect() {
      if [ "$1" != "$2" ]; then echo "edge contract: $3 returned $1, expected $2" >&2; exit 1; fi
    }
    expect "$(code -b CF_Authorization=emulated-valid https://public-access-emulator/api/health)" 200 "valid session"
    expect "$(code -b CF_Authorization=emulated-expired -H "X-Requested-With: XMLHttpRequest" https://public-access-emulator/api/health)" 401 "expired AJAX"
    expect "$(code -b CF_Authorization=emulated-expired https://public-access-emulator/api/health)" 302 "expired navigation"
    expect "$(code https://public-access-emulator/mobile)" 302 "missing session"
    final="$(curl -ksL -c /tmp/jar -o /dev/null -w "%{http_code} %{url_effective}" https://public-access-emulator/api/health)"
    expect "$final" "200 https://public-access-emulator/api/health" "login round trip"
    grep -q "emulated-valid" /tmp/jar
  '
echo "PUBLIC-DEPLOY-09 Access emulator contract: PASS"

run_phase() {
  local phase="$1"
  docker compose "${compose_args[@]}" --profile public-deploy-09-test --profile e2e run --rm --no-deps \
    -e E2E_ADMIN_EMAIL="$test_email" \
    -e E2E_ADMIN_PASSWORD="$test_password" \
    -e PUBLIC_DEPLOY_09_PHASE="$phase" \
    e2e-web public-deploy-09-access-scan.spec.ts \
      --project=chromium --output="test-results/public-deploy-09/$phase"
}

# A short YUV4MPEG2 clip that shows one real pallet QR; Chromium plays it as
# the fake camera. Encoded with the worker's qrcode package.
make_camera_video() {
  local payload
  payload="$(jq -r '.en.pallets[8].qrPayload' "$evidence_dir/fixture.json")"
  docker compose -f "$local_compose" exec -T -e QR_PAYLOAD="$payload" worker-python uv run python - \
    > "$evidence_dir/camera-qr.y4m" <<'PY'
import os
import sys

import qrcode

width, height, frames = 640, 480, 30
image = qrcode.make(os.environ["QR_PAYLOAD"], border=4).get_image().convert("L")
side = min(width, height) - 40
image = image.resize((side, side))
luma = bytearray([235]) * (width * height)
left, top = (width - side) // 2, (height - side) // 2
pixels = image.tobytes()
for row in range(side):
    start = (top + row) * width + left
    luma[start:start + side] = bytes(
        16 if value < 128 else 235 for value in pixels[row * side:(row + 1) * side]
    )
chroma = bytes([128]) * ((width // 2) * (height // 2))
out = sys.stdout.buffer
out.write(f"YUV4MPEG2 W{width} H{height} F10:1 Ip A1:1 C420jpeg\n".encode())
for _ in range(frames):
    out.write(b"FRAME\n")
    out.write(luma)
    out.write(chroma)
    out.write(chroma)
PY
}

for phase in $phases; do
  if [[ "$phase" == "camera" ]]; then
    make_camera_video
  fi
  run_phase "$phase"
done

assert_single_decrement
cleanup_business_fixture
cleanup_user
echo "PUBLIC-DEPLOY-09 Access emulator Chromium regression: PASS"

#!/usr/bin/env bash
# PUBLIC-DEPLOY-11: browser caching of content-hashed /_next/static/ files and
# JSON compression on the production nginx listeners (LAN 80, public 8080).
#
# Starts the public profile (compose.local + public + cloudflare-tunnel) with
# the TEST-ONLY PUBLIC-DEPLOY-09 Access emulator, creates a disposable
# administrator, runs apps/web/e2e/public-deploy-11-static-cache.spec.ts in
# three phases (prepare -> check -> cleanup), reads the nginx access log for the
# three browser windows (first load, refresh, reopen), removes every row and
# file the run created and puts api/web/nginx back to the development config.
#
# Every check runs even when an earlier one fails; the exit code is non-zero if
# any failed. Evidence (no secrets, no business data) goes to
# test-results/public-deploy-11/.
#
# PUBLIC_DEPLOY_11_BUILD=0 starts the existing api/web images without a build.
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
local_compose="$repo_root/infra/docker/compose.local.yml"
public_compose="$repo_root/infra/docker/compose.public.yml"
tunnel_compose="$repo_root/infra/docker/compose.cloudflare-tunnel.yml"
test_compose="$repo_root/infra/docker/compose.public-access-emulator-test.yml"
evidence_dir="$repo_root/test-results/public-deploy-11"
tls_dir="$(mktemp -d)"
run_suffix="$(date +%s)-$$"
test_user_id="public-deploy-11-$run_suffix"
test_email="public-deploy-11-$run_suffix@example.invalid"
test_password="$(openssl rand -base64 30 | tr -d '\n')Aa1!"
test_secret="$(openssl rand -hex 32)"
nginx_container=bestar_nginx_local
public_url=https://public-access-emulator
lan_url=http://nginx

export PUBLIC_BASE_URL="$public_url"
export CORS_ORIGINS="$public_url"
export LAN_BROWSER_ORIGINS="$lan_url"
export LAN_BIND_ADDRESS=127.0.0.1
export LAN_HTTP_PORT=18093
export PUBLIC_HTTP_PORT=18092
# The Access emulator overlay belongs to PUBLIC-DEPLOY-09 and keeps its names.
export PUBLIC_DEPLOY_09_TLS_DIR="$tls_dir"
export TRUSTED_PROXY_MODE=cloudflare-tunnel
export TRUSTED_PROXY_CIDRS=172.16.0.0/12
export JWT_SECRET="$test_secret"

compose_args=(
  -f "$local_compose"
  -f "$public_compose"
  -f "$tunnel_compose"
  -f "$test_compose"
  --profile public-deploy-09-test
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

e2e_image_ready=false
run_phase() {
  local phase="$1"
  docker compose "${compose_args[@]}" --profile e2e run --rm --no-deps \
    -e E2E_ADMIN_EMAIL="$test_email" \
    -e E2E_ADMIN_PASSWORD="$test_password" \
    -e PUBLIC_DEPLOY_11_PHASE="$phase" \
    -e PUBLIC_DEPLOY_11_PUBLIC_URL="$public_url" \
    -e PUBLIC_DEPLOY_11_LAN_URL="$lan_url" \
    -e PUBLIC_DEPLOY_11_USER_ID="$test_user_id" \
    -e PUBLIC_DEPLOY_11_SPKI="$spki" \
    e2e-web public-deploy-11-static-cache.spec.ts \
      --project=chromium --output="test-results/public-deploy-11/$phase"
}

cleanup() {
  status=$?
  trap - EXIT
  set +e
  if [[ "$e2e_image_ready" == "true" ]]; then
    run_phase cleanup || {
      echo "PUBLIC-DEPLOY-11 fixture cleanup failed; rerun it before the next run" >&2
      status=1
    }
  fi
  cleanup_user >/dev/null
  docker compose "${compose_args[@]}" rm -sf public-access-emulator >/dev/null 2>&1
  docker compose -f "$local_compose" up -d --no-deps --force-recreate api web nginx >/dev/null 2>&1
  find "$tls_dir" -type f -exec unlink {} + 2>/dev/null || true
  rmdir "$tls_dir" 2>/dev/null || true
  rm -f "$evidence_dir/fixture.json"
  exit "$status"
}
spki=""
trap cleanup EXIT

mkdir -p "$evidence_dir"
find "$evidence_dir" -maxdepth 1 -type f \( -name '*.json' -o -name '*.tsv' \) -delete
openssl req -x509 -newkey rsa:2048 -nodes -days 1 \
  -subj '/CN=public-access-emulator' \
  -addext 'subjectAltName=DNS:public-access-emulator,DNS:access-login-emulator' \
  -keyout "$tls_dir/tls.key" -out "$tls_dir/tls.crt" >/dev/null 2>&1
chmod 0644 "$tls_dir/tls.key" "$tls_dir/tls.crt"
# Chromium trusts this one test key by its SPKI hash (see the spec).
spki="$(
  openssl x509 -in "$tls_dir/tls.crt" -pubkey -noout |
    openssl pkey -pubin -outform der |
    openssl dgst -sha256 -binary |
    openssl base64 -A
)"

build_flag=--build
if [[ "${PUBLIC_DEPLOY_11_BUILD:-1}" == "0" ]]; then
  build_flag=--no-build
fi
# nginx.public.conf is a single-file bind mount: always recreate nginx so it
# reads the file as it is now, and start the emulator after it (the emulator
# resolves nginx once at start). --no-deps: PostgreSQL and Redis keep their
# development container; the public overlay would recreate them without host
# ports, and the cleanup restores only api/web/nginx.
docker compose "${compose_args[@]}" up -d "$build_flag" --no-deps --force-recreate --wait \
  api web nginx
docker compose "${compose_args[@]}" up -d --no-deps --force-recreate --wait public-access-emulator
edge_ip="$(
  docker inspect "$(docker compose "${compose_args[@]}" ps -q public-access-emulator)" |
    jq -r '.[0].NetworkSettings.Networks | to_entries | map(.value.IPAddress) | map(select(length > 0)) | first'
)"
if [[ ! "$edge_ip" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "Unable to resolve the Access emulator container IP" >&2
  exit 1
fi
export PUBLIC_DEPLOY_09_EDGE_IP="$edge_ip"
docker compose "${compose_args[@]}" --profile e2e build e2e-web
e2e_image_ready=true

test_hash="$(
  docker compose -f "$local_compose" exec -T -e TASK_PASSWORD="$test_password" api node -e \
    'const {PasswordService}=require("/workspace/apps/api/dist/src/auth/password.service"); new PasswordService().hashPassword(process.env.TASK_PASSWORD).then((value)=>process.stdout.write(value))'
)"
cleanup_user >/dev/null
psql_task -v user_id="$test_user_id" -v email="$test_email" -v password_hash="$test_hash" <<'SQL'
BEGIN;
INSERT INTO users
  (id, email, name, password_hash, role, is_active, created_at, updated_at)
VALUES
  (:'user_id', :'email', 'PUBLIC-DEPLOY-11 E2E Admin', :'password_hash',
   'OFFICE', true, NOW(), NOW());
INSERT INTO user_roles
  (id, user_id, role_id, assigned_at, created_at, updated_at)
SELECT
  :'user_id' || '-role', :'user_id', id, NOW(), NOW(), NOW()
FROM roles
WHERE code = 'ADMIN';
COMMIT;
SQL

run_phase prepare
echo "PUBLIC-DEPLOY-11 fixtures: PREPARED"

check_status=0
run_phase check || check_status=$?

# Requests of the browser windows reach nginx through the emulator only; the
# spec brackets each window with /api/health?pd11-window=<name>-start|end.
access_log="$(mktemp)"
docker logs "$nginx_container" 2>/dev/null >"$access_log" || true
windows_tsv="$evidence_dir/nginx-windows.tsv"
awk -v edge="$edge_ip" '
  BEGIN { OFS = "\t"; print "window", "requests", "static_hits", "document_hits", "api_hits", "rsc_hits", "body_bytes" }
  $1 != edge { next }
  {
    path = $7
    if (path ~ /^\/api\/health\?pd11-window=/) {
      split(path, parts, "=")
      marker = parts[2]
      if (marker ~ /-start$/) { current = marker; sub(/-start$/, "", current); requests[current] = 0; order[++n] = current }
      else { current = "" }
      next
    }
    if (current == "") { next }
    requests[current]++
    bytes[current] += $10
    if (path ~ /^\/_next\/static\//) { statics[current]++ }
    else if (path ~ /^\/api\//) { apis[current]++ }
    else if (path ~ /[?&]_rsc=/) { rscs[current]++ }
    else if (path == "/containers") { documents[current]++ }
  }
  END {
    for (i = 1; i <= n; i++) {
      w = order[i]
      print w, requests[w] + 0, statics[w] + 0, documents[w] + 0, apis[w] + 0, rscs[w] + 0, bytes[w] + 0
    }
  }
' "$access_log" >"$windows_tsv"
unlink "$access_log"
echo "PUBLIC-DEPLOY-11 nginx access log per browser window (requests from the Access emulator):"
column -t -s $'\t' "$windows_tsv"

log_status=0
window_value() {
  awk -F '\t' -v w="$1" -v col="$2" 'NR > 1 && $1 == w { print $col }' "$windows_tsv"
}
for window in first refresh reopen; do
  if [[ -z "$(window_value "$window" 1)" ]]; then
    echo "PUBLIC-DEPLOY-11 nginx log has no '$window' window" >&2
    log_status=1
    continue
  fi
  static_hits="$(window_value "$window" 3)"
  document_hits="$(window_value "$window" 4)"
  api_hits="$(window_value "$window" 5)"
  if [[ "$window" == "first" ]]; then
    (( static_hits > 0 )) || { echo "first load: no /_next/static/ request reached nginx" >&2; log_status=1; }
  else
    (( static_hits == 0 )) || { echo "$window: $static_hits /_next/static/ requests reached nginx" >&2; log_status=1; }
  fi
  (( document_hits > 0 )) || { echo "$window: the HTML document did not reach nginx" >&2; log_status=1; }
  (( api_hits > 0 )) || { echo "$window: no /api request reached nginx" >&2; log_status=1; }
done

if (( check_status != 0 || log_status != 0 )); then
  echo "PUBLIC-DEPLOY-11 ingress performance regression: FAIL (spec exit $check_status, nginx log check $log_status)" >&2
  exit 1
fi
echo "PUBLIC-DEPLOY-11 ingress performance regression: PASS"

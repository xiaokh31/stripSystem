#!/usr/bin/env bash
# PUBLIC-DEPLOY-05 cloud single-host Compose contract.
#
# Renders compose.local.yml + compose.cloudflare-tunnel.yml + compose.cloud.yml
# with a synthetic env file (no real secret, domain or IP) and asserts the
# cloud profile invariants. Every negative mutation must fail with a stable
# CLOUD_COMPOSE_CONTRACT_FAILED:<CODE> line. Static only: starts no container.
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
local_compose="$repo_root/infra/docker/compose.local.yml"
tunnel_compose="$repo_root/infra/docker/compose.cloudflare-tunnel.yml"
cloud_compose="${CLOUD_COMPOSE_FILE:-$repo_root/infra/docker/compose.cloud.yml}"
tmp_dir="$(mktemp -d)"
trap 'find "$tmp_dir" -type f -exec unlink {} + 2>/dev/null || true; rmdir "$tmp_dir" 2>/dev/null || true' EXIT

command -v jq >/dev/null 2>&1 || {
  echo "CLOUD_COMPOSE_CONTRACT_FAILED:JQ_REQUIRED" >&2
  exit 1
}

# Synthetic, contract-only values. Never a real credential, domain or address.
data_root="/srv/bestar-contract-data"
nginx_ip="10.250.50.10"
contract_token="$tmp_dir/contract-token"
printf '%s\n' 'static-contract-fixture-not-a-cloud-token' >"$contract_token"
chmod 0600 "$contract_token"

base_env="$tmp_dir/cloud.env"
printf '%s\n' \
  'POSTGRES_PASSWORD=contract-only-postgres-password-1234567890' \
  'JWT_SECRET=contract-check-only-secret-value-1234567890' \
  'PUBLIC_BASE_URL=https://warehouse.example.test' \
  'CORS_ORIGINS=https://warehouse.example.test' \
  'TRUSTED_PROXY_MODE=cloudflare-tunnel' \
  "TRUSTED_PROXY_CIDRS=$nginx_ip/32" \
  "BESTAR_DATA_ROOT=$data_root" \
  "CLOUDFLARE_TUNNEL_TOKEN_FILE=$contract_token" >"$base_env"

required_vars=(
  POSTGRES_PASSWORD
  JWT_SECRET
  PUBLIC_BASE_URL
  CORS_ORIGINS
  TRUSTED_PROXY_MODE
  TRUSTED_PROXY_CIDRS
  BESTAR_DATA_ROOT
)

# Run docker compose with a clean environment so host shell variables cannot
# satisfy a required variable by accident.
clean_compose() {
  env -i PATH="$PATH" HOME="$HOME" \
    ${DOCKER_HOST:+DOCKER_HOST="$DOCKER_HOST"} \
    ${DOCKER_CONTEXT:+DOCKER_CONTEXT="$DOCKER_CONTEXT"} \
    ${DOCKER_CONFIG:+DOCKER_CONFIG="$DOCKER_CONFIG"} \
    docker compose "$@"
}

# render <env-file|-> [extra overlay...] -> rendered JSON on stdout
render() {
  local env_file="$1"
  shift
  local args=()
  [[ "$env_file" != "-" ]] && args+=(--env-file "$env_file")
  args+=(-f "$local_compose" -f "$tunnel_compose" -f "$cloud_compose")
  local extra
  for extra in "$@"; do args+=(-f "$extra"); done
  clean_compose "${args[@]}" \
    --profile public-tunnel --profile public-tunnel-test \
    config --format json
}

# verify <env-file> [extra overlay...]: exits non-zero with a stable code.
verify() (
  local rendered="$tmp_dir/rendered.json"
  fail() {
    echo "CLOUD_COMPOSE_CONTRACT_FAILED:$1" >&2
    exit 1
  }
  render "$@" >"$rendered" || fail "RENDER_FAILED"
  jq -e . "$rendered" >/dev/null || fail "INVALID_COMPOSE_JSON"

  local long_running='["postgres","redis","api","web","worker-python","nginx","cloudflared"]'

  # --- Identity: fixed project, cloud-only container names -------------------
  jq -e '.name == "bestar-cloud"' "$rendered" >/dev/null || fail "PROJECT_NAME"
  jq -e '
    .services as $s
    | $s.postgres.container_name == "bestar_postgres_cloud"
    and $s.redis.container_name == "bestar_redis_cloud"
    and $s.api.container_name == "bestar_api_cloud"
    and $s.web.container_name == "bestar_web_cloud"
    and $s["worker-python"].container_name == "bestar_worker_python_cloud"
    and $s.nginx.container_name == "bestar_nginx_cloud"
    and $s.cloudflared.container_name == "bestar_cloudflared_cloud"
  ' "$rendered" >/dev/null || fail "CONTAINER_NAMES"

  # --- No default development secret survives rendering ----------------------
  if jq -r '.. | strings' "$rendered" | grep -Eq 'bestar_dev_password|replace-with-long-random-secret'; then
    fail "DEFAULT_SECRET_RENDERED"
  fi
  if jq -r '.. | strings' "$rendered" | grep -Fq 'static-contract-fixture-not-a-cloud-token'; then
    fail "SECRET_RENDERED"
  fi

  # --- Host ports: none, except an optional loopback -> nginx:8080 -----------
  for service in postgres redis; do
    [[ "$(jq --arg s "$service" '(.services[$s].ports // []) | length' "$rendered")" == "0" ]] \
      || fail "${service}_HOST_PORT"
  done
  for service in api web worker-python cloudflared; do
    [[ "$(jq --arg s "$service" '(.services[$s].ports // []) | length' "$rendered")" == "0" ]] \
      || fail "${service}_HOST_PORT"
  done
  jq -e 'all((.services.nginx.ports // [])[]; .target != 80)' "$rendered" >/dev/null \
    || fail "NGINX_LAN_PORT"
  jq -e '
    all((.services.nginx.ports // [])[]; .host_ip == "127.0.0.1" and .target == 8080)
  ' "$rendered" >/dev/null || fail "NGINX_NON_LOOPBACK_PORT"
  jq -e '
    [.services | to_entries[] | select(.key != "nginx") | (.value.ports // [])[]] | length == 0
  ' "$rendered" >/dev/null || fail "UNEXPECTED_HOST_PORT"

  # --- Network isolation: tunnel network reaches nginx only ------------------
  jq -e --arg ip "$nginx_ip" '
    (.services.cloudflared.networks | keys) == ["public_tunnel"]
    and (.services["tunnel-origin-probe"].networks | keys) == ["public_tunnel"]
    and (.services.nginx.networks | keys | sort) == ["default", "public_tunnel"]
    and .services.nginx.networks.default.ipv4_address == $ip
    and ([.services | to_entries[]
          | select(.key != "nginx" and .key != "cloudflared"
                   and .key != "tunnel-origin-probe" and .key != "tunnel-drill-sentinel")
          | (.value.networks // {"default": {}}) | keys
          | index("public_tunnel")] | all(. == null))
    and ([.services | to_entries[] | (.value.network_mode // "")] | all(. != "host"))
  ' "$rendered" >/dev/null || fail "TUNNEL_NETWORK_ISOLATION"

  # --- API public-only configuration -----------------------------------------
  jq -e '
    .services.api.environment as $e
    | $e.PUBLIC_DEPLOYMENT_ENABLED == "true"
    and $e.BROWSER_COOKIE_SECURE == "true"
    and $e.AUTH_RATE_LIMIT_FAIL_CLOSED == "true"
    and $e.TRUSTED_PROXY_MODE == "cloudflare-tunnel"
    and ($e.PUBLIC_BASE_URL | startswith("https://"))
    and $e.CORS_ORIGINS == $e.PUBLIC_BASE_URL
    and .services.web.environment.PUBLIC_DEPLOYMENT_ENABLED == "true"
  ' "$rendered" >/dev/null || fail "API_PUBLIC_MODE"
  jq -e '.services.api.environment.LAN_BROWSER_ENABLED == "false"' "$rendered" >/dev/null \
    || fail "LAN_BROWSER_ENABLED"
  jq -e '(.services.api.environment | has("LAN_BROWSER_ORIGINS")) | not' "$rendered" >/dev/null \
    || fail "LAN_BROWSER_ORIGINS_PRESENT"
  jq -e --arg ip "$nginx_ip" '.services.api.environment.TRUSTED_PROXY_CIDRS == ($ip + "/32")' \
    "$rendered" >/dev/null || fail "TRUSTED_PROXY_NOT_NGINX_ONLY"

  # --- Report template: Git-tracked copy (a clean checkout has no samples/) ----
  local report_template
  report_template="$(jq -r '.services.api.environment.REPORT_TEMPLATE_PATH // ""' "$rendered")"
  [[ "$report_template" == /workspace/apps/worker-python/templates/report/*.xlsx ]] \
    || fail "REPORT_TEMPLATE_UNTRACKED"
  git -C "$repo_root" ls-files --error-unmatch -- "${report_template#/workspace/}" >/dev/null 2>&1 \
    || fail "REPORT_TEMPLATE_UNTRACKED"

  # --- nginx: cloud config, public listener only -----------------------------
  local nginx_conf shared_dir
  nginx_conf="$(jq -r '.services.nginx.volumes[] | select(.target == "/etc/nginx/nginx.conf") | .source' "$rendered")"
  shared_dir="$(jq -r '.services.nginx.volumes[] | select(.target == "/etc/nginx/bestar") | .source' "$rendered")"
  [[ "$nginx_conf" == */infra/nginx/nginx.cloud.conf || "${CLOUD_CONTRACT_ALLOW_TEST_NGINX:-}" == "1" ]] \
    || fail "CLOUD_NGINX_CONFIG"
  [[ -f "$nginx_conf" && -d "$shared_dir" ]] || fail "CLOUD_NGINX_CONFIG"
  jq -e '.services.nginx.volumes | all(.read_only == true)' "$rendered" >/dev/null \
    || fail "CLOUD_NGINX_CONFIG"
  local effective="$tmp_dir/nginx-effective.conf"
  cat "$nginx_conf" "$shared_dir"/*.conf | sed 's/#.*$//' >"$effective"
  local listeners
  listeners="$(grep -Eo 'listen[[:space:]]+[^;]+;' "$effective" | sed -E 's/[[:space:]]+/ /g' | sort -u)"
  [[ "$listeners" == "listen 8080;" ]] || fail "NGINX_LAN_LISTENER"
  if grep -Fq 'X-Bestar-Browser-Ingress lan' "$effective"; then fail "NGINX_LAN_LISTENER"; fi
  grep -Fq 'X-Bestar-Browser-Ingress public' "$effective" || fail "PUBLIC_INGRESS_MARKER_MISSING"
  grep -Fq 'X-Forwarded-Proto https' "$effective" || fail "PUBLIC_FORWARDED_PROTO"
  if grep -Eq 'proxy_set_header[[:space:]]+X-(Forwarded-[A-Za-z]+|Bestar-Browser-Ingress)[[:space:]]+\$http_' "$effective"; then
    fail "NGINX_TRUSTS_CLIENT_FORWARDED_HEADER"
  fi
  grep -Fq 'include /etc/nginx/bestar/public-listener.conf;' "$nginx_conf" \
    || fail "PUBLIC_LISTENER_NOT_SHARED"

  # --- Durable data only under BESTAR_DATA_ROOT ------------------------------
  jq -e --arg root "$data_root" '
    (.volumes // {}) == {}
    and ([.services[] | (.volumes // [])[] | select(.type == "volume")] | length == 0)
    and .services.postgres.volumes == [{
      type: "bind", source: ($root + "/postgres"),
      target: "/var/lib/postgresql/data", bind: {create_host_path: false}
    }]
    and ([.services.api, .services["worker-python"]]
         | all(.volumes == [{
             type: "bind", source: ($root + "/storage"),
             target: "/workspace/storage", bind: {create_host_path: false}
           }]
           and .environment.STORAGE_ROOT == "/workspace/storage"))
  ' "$rendered" >/dev/null || fail "DATA_ROOT"

  # --- Resources, logs, restart, health-ordered dependencies -----------------
  jq -e --argjson services "$long_running" '
    [ .services as $s | $services[] | $s[.] ]
    | all(
        (.mem_limit // "" | length) > 0
        and (.cpus // 0) > 0 and (.cpus // 0) <= 2
        and (.pids_limit // 0) > 0
        and .logging.driver == "json-file"
        and (.logging.options["max-size"] // "" | length) > 0
        and (.logging.options["max-file"] // "" | length) > 0
        and .restart == "unless-stopped"
        and (.healthcheck.test // [] | length) > 0
      )
  ' "$rendered" >/dev/null || fail "RESOURCE_LOG_RESTART_POLICY"
  # Budget: 2 OCPU / 8 GiB VM, keep >= 1.5 GiB for the host OS and Docker.
  jq -e --argjson services "$long_running" '
    ([ .services as $s | $services[] | ($s[.].mem_limit | tonumber) ] | add)
      <= (6.5 * 1024 * 1024 * 1024)
  ' "$rendered" >/dev/null || fail "MEMORY_BUDGET_EXCEEDED"
  jq -e '
    .services as $s
    | $s.api.depends_on.postgres.condition == "service_healthy"
    and $s.api.depends_on.redis.condition == "service_healthy"
    and $s["worker-python"].depends_on.postgres.condition == "service_healthy"
    and $s.web.depends_on.api.condition == "service_healthy"
    and $s.nginx.depends_on.api.condition == "service_healthy"
    and $s.nginx.depends_on.web.condition == "service_healthy"
    and $s.cloudflared.depends_on.nginx.condition == "service_healthy"
    and ($s.nginx.healthcheck.test | join(" ") | test("127\\.0\\.0\\.1:8080/api/health"))
  ' "$rendered" >/dev/null || fail "HEALTH_DEPENDENCIES"
  # A failed `prisma migrate deploy` must stop the API before it serves writes.
  jq -e '
    (.services.api.command | join(" ")) as $c
    | ($c | test("prisma migrate deploy &&\\s+node dist/src/main.js"))
  ' "$rendered" >/dev/null || fail "MIGRATION_NOT_GATING_API"

  echo "Cloud compose contract: PASS"
)

expect_failure() {
  local expected_code="$1"
  shift
  local output_file="$tmp_dir/failure-output"
  if "$@" >"$output_file" 2>&1; then
    echo "EXPECTED_FAILURE_MISSING:$expected_code" >&2
    exit 1
  fi
  grep -Eq "$expected_code" "$output_file" || {
    echo "EXPECTED_FAILURE_CODE_MISSING:$expected_code" >&2
    sed 's/^/  | /' "$output_file" >&2
    exit 1
  }
  echo "negative ok: $expected_code"
}

mutation() {
  local name="$1"
  local path="$tmp_dir/mutation-$name.yml"
  cat >"$path"
  printf '%s' "$path"
}

# 1. Positive contract.
verify "$base_env"

# 2. Missing root .env: config must fail and name a required variable, never
#    fall back to the development password.
expect_failure 'required variable [A-Z_]+ is missing a value' render -

# 3. Each required variable missing or empty must fail and name the variable.
for var in "${required_vars[@]}"; do
  grep -v "^$var=" "$base_env" >"$tmp_dir/missing.env"
  expect_failure "required variable $var is missing a value" render "$tmp_dir/missing.env"
  { grep -v "^$var=" "$base_env"; echo "$var="; } >"$tmp_dir/empty.env"
  expect_failure "required variable $var is missing a value" render "$tmp_dir/empty.env"
done

# 4. Mutations that must break the contract with a stable code.
expect_failure 'CLOUD_COMPOSE_CONTRACT_FAILED:postgres_HOST_PORT' verify "$base_env" "$(mutation pg-port <<'YAML'
services:
  postgres:
    ports: ["127.0.0.1:15432:5432"]
YAML
)"
expect_failure 'CLOUD_COMPOSE_CONTRACT_FAILED:redis_HOST_PORT' verify "$base_env" "$(mutation redis-port <<'YAML'
services:
  redis:
    ports: ["0.0.0.0:16379:6379"]
YAML
)"
expect_failure 'CLOUD_COMPOSE_CONTRACT_FAILED:NGINX_NON_LOOPBACK_PORT' verify "$base_env" "$(mutation nginx-public-port <<'YAML'
services:
  nginx:
    ports: ["0.0.0.0:18090:8080"]
YAML
)"
expect_failure 'CLOUD_COMPOSE_CONTRACT_FAILED:NGINX_LAN_PORT' verify "$base_env" "$(mutation nginx-lan-port <<'YAML'
services:
  nginx:
    ports: ["127.0.0.1:18081:80"]
YAML
)"
lan_nginx="$tmp_dir/nginx.lan.conf"
{
  sed '$d' "$repo_root/infra/nginx/nginx.cloud.conf"
  printf '%s\n' \
    '  server {' \
    '    listen 80;' \
    '    location / {' \
    '      proxy_pass http://bestar_web;' \
    '      proxy_set_header X-Bestar-Browser-Ingress lan;' \
    '    }' \
    '  }' \
    '}'
} >"$lan_nginx"
verify_with_test_nginx() { CLOUD_CONTRACT_ALLOW_TEST_NGINX=1 verify "$@"; }
expect_failure 'CLOUD_COMPOSE_CONTRACT_FAILED:NGINX_LAN_LISTENER' verify_with_test_nginx "$base_env" "$(mutation nginx-lan-conf <<YAML
services:
  nginx:
    volumes: !override
      - $lan_nginx:/etc/nginx/nginx.conf:ro
      - $repo_root/infra/nginx/shared:/etc/nginx/bestar:ro
YAML
)"
expect_failure 'CLOUD_COMPOSE_CONTRACT_FAILED:CLOUD_NGINX_CONFIG' verify "$base_env" "$(mutation windows-nginx-conf <<'YAML'
services:
  nginx:
    volumes: !override
      - ../nginx/nginx.public.conf:/etc/nginx/nginx.conf:ro
      - ../nginx/shared:/etc/nginx/bestar:ro
YAML
)"
expect_failure 'CLOUD_COMPOSE_CONTRACT_FAILED:LAN_BROWSER_ENABLED' verify "$base_env" "$(mutation lan-enabled <<'YAML'
services:
  api:
    environment:
      LAN_BROWSER_ENABLED: "true"
YAML
)"
expect_failure 'CLOUD_COMPOSE_CONTRACT_FAILED:LAN_BROWSER_ORIGINS_PRESENT' verify "$base_env" "$(mutation lan-origins <<'YAML'
services:
  api:
    environment:
      LAN_BROWSER_ORIGINS: http://192.168.20.15
YAML
)"
expect_failure 'CLOUD_COMPOSE_CONTRACT_FAILED:TUNNEL_NETWORK_ISOLATION' verify "$base_env" "$(mutation tunnel-default-net <<'YAML'
services:
  cloudflared:
    networks:
      default: {}
      public_tunnel: {}
YAML
)"
expect_failure 'CLOUD_COMPOSE_CONTRACT_FAILED:TUNNEL_NETWORK_ISOLATION' verify "$base_env" "$(mutation api-tunnel-net <<'YAML'
services:
  api:
    networks:
      default: {}
      public_tunnel: {}
YAML
)"
sed "s#^TRUSTED_PROXY_CIDRS=.*#TRUSTED_PROXY_CIDRS=10.250.50.0/24#" "$base_env" >"$tmp_dir/wide-proxy.env"
expect_failure 'CLOUD_COMPOSE_CONTRACT_FAILED:TRUSTED_PROXY_NOT_NGINX_ONLY' verify "$tmp_dir/wide-proxy.env"
expect_failure 'CLOUD_COMPOSE_CONTRACT_FAILED:DATA_ROOT' verify "$base_env" "$(mutation named-volume <<'YAML'
services:
  postgres:
    volumes: !override
      - bestar_postgres_data:/var/lib/postgresql/data
volumes:
  bestar_postgres_data: {}
YAML
)"
expect_failure 'CLOUD_COMPOSE_CONTRACT_FAILED:DATA_ROOT' verify "$base_env" "$(mutation storage-outside-root <<'YAML'
services:
  api:
    volumes: !override
      - ../../storage:/workspace/storage
YAML
)"
expect_failure 'CLOUD_COMPOSE_CONTRACT_FAILED:RESOURCE_LOG_RESTART_POLICY' verify "$base_env" "$(mutation no-limit <<'YAML'
services:
  api:
    mem_limit: !reset null
YAML
)"
expect_failure 'CLOUD_COMPOSE_CONTRACT_FAILED:RESOURCE_LOG_RESTART_POLICY' verify "$base_env" "$(mutation no-log-rotation <<'YAML'
services:
  web:
    logging: !reset null
YAML
)"
expect_failure 'CLOUD_COMPOSE_CONTRACT_FAILED:MEMORY_BUDGET_EXCEEDED' verify "$base_env" "$(mutation over-budget <<'YAML'
services:
  postgres:
    mem_limit: 4g
YAML
)"
expect_failure 'CLOUD_COMPOSE_CONTRACT_FAILED:HEALTH_DEPENDENCIES' verify "$base_env" "$(mutation unordered-start <<'YAML'
services:
  api:
    depends_on: !override
      postgres:
        condition: service_started
      redis:
        condition: service_healthy
YAML
)"
expect_failure 'CLOUD_COMPOSE_CONTRACT_FAILED:DEFAULT_SECRET_RENDERED' verify "$base_env" "$(mutation dev-password <<'YAML'
services:
  worker-python:
    environment:
      DATABASE_URL: postgresql://bestar:bestar_dev_password@postgres:5432/bestar_unloading?schema=public
YAML
)"

expect_failure 'CLOUD_COMPOSE_CONTRACT_FAILED:REPORT_TEMPLATE_UNTRACKED' verify "$base_env" "$(mutation untracked-template <<'YAML'
services:
  api:
    environment:
      REPORT_TEMPLATE_PATH: /workspace/samples/templates/report.xlsx
YAML
)"

echo "Cloud compose contract regression (positive + negative mutations): PASS"

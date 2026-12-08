# shellcheck shell=bash
# Shared host-side helpers for the PUBLIC-DEPLOY-07 Linux cloud operation
# scripts (cloud-production.sh, cloud-backup.sh, cloud-monitor.sh, ...).
#
# Host requirements are deliberately small: bash (3.2+ so the contract test
# also runs on macOS), docker with compose v2, git, coreutils/df/awk, curl.
# Encryption, hashing, JSON and S3 work run in the tools image
# (infra/docker/cloud-ops-tools.Dockerfile), never on the host.
#
# Failures print one stable line `CLOUD_OPS_FAILED:<CODE>` on stderr and exit 1.

CLOUD_OPS_REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
CLOUD_OPS_ENV_FILE="$CLOUD_OPS_REPO_ROOT/.env"
CLOUD_PROJECT="bestar-cloud"
CLOUD_SERVICES="postgres redis api web worker-python nginx cloudflared"
# shellcheck disable=SC2034 # used by the scripts that source this file
CLOUD_TUNNEL_NETWORK="bestar-cloud_bestar_public_tunnel"
CLOUD_NGINX_TRUSTED_CIDR="10.250.50.10/32"
CLOUD_QUEUE_PREFIX="bull:bestar-async-jobs"

# Git Bash on Windows (office machine pulling backups) must not rewrite the
# container paths passed to docker.
case "$(uname -s 2>/dev/null)" in
  MINGW* | MSYS* | CYGWIN*) export MSYS_NO_PATHCONV=1 ;;
esac

ops_fail() {
  local code="$1"
  shift
  echo "CLOUD_OPS_FAILED:$code" >&2
  if [[ $# -gt 0 ]]; then echo "  $*" >&2; fi
  exit 1
}

ops_step() {
  echo "[cloud-ops] $*" >&2
}

ops_container_name() { # service -> container name in the cloud project
  printf 'bestar_%s_cloud' "$(printf '%s' "$1" | tr '-' '_')"
}

# --- .env access (parsed, never sourced) ------------------------------------

ops_env_file_value() { # file key -> value of the last KEY=... line, quotes removed
  awk -v key="$2" '
    /^[[:space:]]*#/ { next }
    {
      line = $0
      sub(/^[[:space:]]+/, "", line)
      if (index(line, key "=") == 1) { value = substr(line, length(key) + 2); found = 1 }
    }
    END {
      if (!found) exit 0
      sub(/[[:space:]]+$/, "", value)
      if (value ~ /^".*"$/ || value ~ /^'\''.*'\''$/) value = substr(value, 2, length(value) - 2)
      print value
    }' "$1"
}

ops_env_value() { # key -> value from the root .env
  ops_env_file_value "$CLOUD_OPS_ENV_FILE" "$1"
}

# Operational tunables: process environment first (for one-off runs and the
# contract test), then the root .env, then the default. Never used for secrets.
ops_setting() { # key default
  local value
  eval "value=\${$1-}"
  if [[ -z "$value" && -f "$CLOUD_OPS_ENV_FILE" ]]; then
    value="$(ops_env_value "$1")"
  fi
  printf '%s' "${value:-$2}"
}

ops_bool() { # value -> 0 when true
  case "$1" in true | TRUE | True | 1 | yes) return 0 ;; *) return 1 ;; esac
}

ops_uint() { # value code: assert a non-negative integer
  [[ "$1" =~ ^[0-9]+$ ]] || ops_fail "$2"
}

ops_file_mode() {
  stat -c %a "$1" 2>/dev/null || stat -f %Lp "$1"
}

ops_require_private_file() { # path code-prefix: refuse group/world access
  local mode
  mode="$(ops_file_mode "$1")" || ops_fail "${2}_PERMISSIONS"
  if (( (8#$mode & 8#077) != 0 )); then
    ops_fail "${2}_PERMISSIONS" "mode $mode; expected 0600 or 0400"
  fi
}

ops_sha256() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | cut -d' ' -f1
  else
    shasum -a 256 "$1" | cut -d' ' -f1
  fi
}

ops_utc_now() { date -u '+%Y-%m-%dT%H:%M:%SZ'; }

ops_id_epoch() { # bestar-backup-YYYYmmddTHHMMSSZ -> epoch seconds
  local stamp="${1#bestar-backup-}"
  date -u -d "${stamp:0:4}-${stamp:4:2}-${stamp:6:2}T${stamp:9:2}:${stamp:11:2}:${stamp:13:2}Z" +%s 2>/dev/null \
    || date -u -j -f '%Y%m%dT%H%M%SZ' "$stamp" +%s
}

ops_is_set_id() {
  [[ "$1" =~ ^bestar-backup-[0-9]{8}T[0-9]{6}Z$ ]]
}

ops_free_mb() { # path -> free MiB on its filesystem
  df -Pk "$1" | awk 'NR == 2 { print int($4 / 1024) }'
}

ops_used_percent() { # path -> used percent on its filesystem
  df -Pk "$1" | awk 'NR == 2 { gsub("%", "", $5); print $5 }'
}

ops_host_path() { # Docker Desktop on Windows needs C:/... for bind sources
  if command -v cygpath >/dev/null 2>&1; then cygpath -m "$1"; else printf '%s' "$1"; fi
}

# --- environment validation --------------------------------------------------

ops_load_env() {
  [[ -f "$CLOUD_OPS_ENV_FILE" ]] || ops_fail CLOUD_ENV_FILE_MISSING "create the root .env from .env.example"
  ops_require_private_file "$CLOUD_OPS_ENV_FILE" CLOUD_ENV_FILE
  local key value
  for key in POSTGRES_PASSWORD JWT_SECRET PUBLIC_BASE_URL CORS_ORIGINS \
    TRUSTED_PROXY_MODE TRUSTED_PROXY_CIDRS BESTAR_DATA_ROOT CLOUDFLARE_TUNNEL_TOKEN_FILE; do
    value="$(ops_env_value "$key")"
    [[ -n "$value" ]] || ops_fail "CLOUD_ENV_${key}_MISSING"
  done
  [[ "$(ops_env_value TRUSTED_PROXY_MODE)" == cloudflare-tunnel ]] || ops_fail CLOUD_TRUSTED_PROXY_MODE_INVALID
  [[ "$(ops_env_value TRUSTED_PROXY_CIDRS)" == "$CLOUD_NGINX_TRUSTED_CIDR" ]] || ops_fail CLOUD_TRUSTED_PROXY_CIDRS_INVALID
  value="$(ops_env_value JWT_SECRET)"
  (( ${#value} >= 32 )) || ops_fail CLOUD_JWT_SECRET_TOO_SHORT
  value="$(ops_env_value PUBLIC_BASE_URL)"
  if [[ ! "$value" =~ ^https://[^*[:space:]]+$ || "$(ops_env_value CORS_ORIGINS)" != "$value" ]]; then
    ops_fail CLOUD_PUBLIC_ORIGIN_INVALID
  fi
  OPS_DATA_ROOT="$(ops_env_value BESTAR_DATA_ROOT)"
  OPS_DATA_ROOT="${OPS_DATA_ROOT%/}"
  [[ "$OPS_DATA_ROOT" == /* ]] || ops_fail CLOUD_DATA_ROOT_NOT_ABSOLUTE
  if ! git -C "$CLOUD_OPS_REPO_ROOT" check-ignore -q -- .env; then
    ops_fail CLOUD_SECRET_PATH_NOT_GIT_IGNORED .env
  fi
  if grep -q 'AGE-SECRET-KEY-' "$CLOUD_OPS_ENV_FILE"; then
    ops_fail CLOUD_BACKUP_PRIVATE_KEY_ON_HOST ".env contains an age private key"
  fi
}

# The data root is the mount point of the durable block volume. An unmounted
# mount point is an empty directory on the boot disk: it has no marker (written
# by scripts/cloud-data-root-init.sh onto the volume) and is not a mount point.
ops_check_data_root() {
  [[ -d "$OPS_DATA_ROOT" ]] || ops_fail CLOUD_DATA_ROOT_MISSING
  [[ -f "$OPS_DATA_ROOT/.bestar-data-root" ]] || ops_fail CLOUD_DATA_ROOT_NOT_MOUNTED "marker missing"
  if ops_bool "$(ops_setting CLOUD_DATA_ROOT_REQUIRE_MOUNTPOINT true)"; then
    command -v mountpoint >/dev/null 2>&1 || ops_fail CLOUD_MOUNTPOINT_TOOL_MISSING
    mountpoint -q "$OPS_DATA_ROOT" || ops_fail CLOUD_DATA_ROOT_NOT_MOUNTED "not a mount point"
  fi
  [[ -d "$OPS_DATA_ROOT/postgres" && -d "$OPS_DATA_ROOT/storage" ]] \
    || ops_fail CLOUD_DATA_ROOT_NOT_INITIALIZED "run scripts/cloud-data-root-init.sh"
}

# --- compose -----------------------------------------------------------------

# The only compose file list for the cloud host. Operators never type -f.
# BESTAR_CLOUD_OPS_TEST_MODE=1 (contract test only) appends the test overlay
# that replaces cloudflared with an offline stub; it is announced every time.
ops_compose() {
  local files=(
    -f "$CLOUD_OPS_REPO_ROOT/infra/docker/compose.local.yml"
    -f "$CLOUD_OPS_REPO_ROOT/infra/docker/compose.cloudflare-tunnel.yml"
    -f "$CLOUD_OPS_REPO_ROOT/infra/docker/compose.cloud.yml"
  )
  if [[ "${BESTAR_CLOUD_OPS_TEST_MODE:-}" == 1 ]]; then
    echo "CLOUD_OPS_TEST_MODE:ACTIVE (offline cloudflared stub)" >&2
    files+=(-f "$CLOUD_OPS_REPO_ROOT/infra/docker/compose.cloud-ops-test.yml")
  fi
  # A clean environment: shell variables can never override the root .env.
  # BESTAR_BUILD_REVISION is computed here (never taken from the shell); it
  # labels the images that `build` produces (PUBLIC-DEPLOY-08 checks it).
  env -i PATH="$PATH" HOME="$HOME" \
    BESTAR_BUILD_REVISION="$(ops_build_revision)" \
    ${DOCKER_HOST:+DOCKER_HOST="$DOCKER_HOST"} \
    ${DOCKER_CONTEXT:+DOCKER_CONTEXT="$DOCKER_CONTEXT"} \
    ${DOCKER_CONFIG:+DOCKER_CONFIG="$DOCKER_CONFIG"} \
    docker compose --env-file "$CLOUD_OPS_ENV_FILE" "${files[@]}" --profile public-tunnel "$@"
}

# Git revision of this checkout for image labels: the full commit, with
# "-dirty" appended when the worktree has any change (tracked or untracked).
ops_build_revision() {
  local revision
  revision="$(git -C "$CLOUD_OPS_REPO_ROOT" rev-parse HEAD 2>/dev/null)" || { printf unknown; return 0; }
  if [[ -n "$(git -C "$CLOUD_OPS_REPO_ROOT" status --porcelain 2>/dev/null)" ]]; then
    revision="$revision-dirty"
  fi
  printf '%s' "$revision"
}

# --- tools image ---------------------------------------------------------------

ops_ensure_tools() {
  local dockerfile="$CLOUD_OPS_REPO_ROOT/infra/docker/cloud-ops-tools.Dockerfile" hash
  hash="$(git hash-object "$dockerfile" 2>/dev/null | cut -c1-12)"
  [[ -n "$hash" ]] || hash="$(ops_sha256 "$dockerfile" | cut -c1-12)"
  OPS_TOOLS_IMAGE="bestar_cloud_ops_tools:$hash"
  if ! docker image inspect "$OPS_TOOLS_IMAGE" >/dev/null 2>&1; then
    ops_step "building $OPS_TOOLS_IMAGE"
    docker build -q -t "$OPS_TOOLS_IMAGE" - <"$dockerfile" >/dev/null \
      || ops_fail CLOUD_OPS_TOOLS_BUILD_FAILED
  fi
}

ops_tools() { # [docker run options...] -- command...  (network none unless given)
  local opts=() network=none
  while [[ $# -gt 0 && "$1" != -- ]]; do
    if [[ "$1" == --network ]]; then network="$2"; shift 2; continue; fi
    opts+=("$1")
    shift
  done
  [[ "${1:-}" == -- ]] && shift
  docker run --rm --network "$network" \
    -v "$(ops_host_path "$CLOUD_OPS_REPO_ROOT/scripts/cloud-ops/container"):/ops:ro" \
    ${opts[@]+"${opts[@]}"} "$OPS_TOOLS_IMAGE" "$@"
}

# --- rendered configuration -----------------------------------------------------

# Validates the rendered `docker compose config` of the fixed overlay set.
ops_check_compose_config() {
  local rendered
  rendered="$(ops_compose config --format json 2>/dev/null)" || ops_fail CLOUD_COMPOSE_CONFIG_INVALID
  printf '%s' "$rendered" | ops_tools -i -e DATA_ROOT="$OPS_DATA_ROOT" -- bash -c '
    set -euo pipefail
    cat >/tmp/c.json
    fail() { echo "CLOUD_OPS_FAILED:$1" >&2; exit 1; }
    jq -e . /tmp/c.json >/dev/null || fail CLOUD_COMPOSE_CONFIG_INVALID
    jq -e ".name == \"bestar-cloud\"" /tmp/c.json >/dev/null || fail CLOUD_COMPOSE_PROJECT_INVALID
    for s in postgres redis api web worker-python nginx cloudflared; do
      jq -e --arg s "$s" ".services[\$s] != null" /tmp/c.json >/dev/null \
        || fail "CLOUD_COMPOSE_SERVICE_$(echo "$s" | tr a-z- A-Z_)_MISSING"
    done
    for s in $(jq -r ".services | keys[]" /tmp/c.json); do
      [[ "$s" == nginx ]] && continue
      [[ "$(jq --arg s "$s" "(.services[\$s].ports // []) | length" /tmp/c.json)" == 0 ]] \
        || fail "CLOUD_$(echo "$s" | tr a-z- A-Z_)_HOST_PORT"
    done
    jq -e "all((.services.nginx.ports // [])[]; .host_ip == \"127.0.0.1\" and .target == 8080)" \
      /tmp/c.json >/dev/null || fail CLOUD_PUBLISHED_PORT_NOT_LOOPBACK
    jq -e ".services.api.environment as \$e
      | \$e.PUBLIC_DEPLOYMENT_ENABLED == \"true\" and \$e.LAN_BROWSER_ENABLED == \"false\"" \
      /tmp/c.json >/dev/null || fail CLOUD_COMPOSE_PUBLIC_MODE_INVALID
    jq -e --arg root "$DATA_ROOT" "
      ([.services.postgres.volumes[] | select(.target == \"/var/lib/postgresql/data\") | .source] == [\$root + \"/postgres\"])
      and all(.services.api.volumes[], .services[\"worker-python\"].volumes[];
              .target != \"/workspace/storage\" or .source == \$root + \"/storage\")
      and ((.volumes // {}) | length == 0)" /tmp/c.json >/dev/null || fail CLOUD_COMPOSE_DATA_ROOT_MISMATCH
    jq -e ".services.api.environment.REPORT_TEMPLATE_PATH // \"\" | startswith(\"/workspace/apps/worker-python/templates/report/\")" \
      /tmp/c.json >/dev/null || fail CLOUD_REPORT_TEMPLATE_UNTRACKED
  ' || exit 1
}

# Tunnel token path as compose resolves it: relative paths are relative to the
# project directory (infra/docker, the directory of the first compose file).
ops_tunnel_token_path() {
  local path
  path="$(ops_env_value CLOUDFLARE_TUNNEL_TOKEN_FILE)"
  case "$path" in
    /*) printf '%s' "$path" ;;
    *) printf '%s' "$(cd "$CLOUD_OPS_REPO_ROOT/infra/docker" && cd "$(dirname "$path")" 2>/dev/null && pwd)/$(basename "$path")" ;;
  esac
}

ops_check_tunnel_token() { # resolved path
  local token_path="$1" token
  [[ -f "$token_path" ]] || ops_fail CLOUD_TUNNEL_TOKEN_FILE_MISSING
  ops_require_private_file "$token_path" CLOUD_TUNNEL_TOKEN_FILE
  token="$(tr -d '[:space:]' <"$token_path")"
  if (( ${#token} < 80 || ${#token} > 4096 )) || [[ ! "$token" =~ ^eyJ[A-Za-z0-9._=-]+$ ]]; then
    ops_fail CLOUD_TUNNEL_TOKEN_FILE_INVALID
  fi
  case "$token_path" in
    "$CLOUD_OPS_REPO_ROOT"/*)
      git -C "$CLOUD_OPS_REPO_ROOT" check-ignore -q -- "${token_path#"$CLOUD_OPS_REPO_ROOT"/}" \
        || ops_fail CLOUD_SECRET_PATH_NOT_GIT_IGNORED tunnel-token
      ;;
  esac
}

# --- runtime state -----------------------------------------------------------------

ops_container_status() { # container -> "status|health|restarts" or empty
  docker inspect --format \
    '{{.State.Status}}|{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}|{{.RestartCount}}' \
    "$1" 2>/dev/null || true
}

ops_assert_health() {
  local service container state
  for service in $CLOUD_SERVICES; do
    container="$(ops_container_name "$service")"
    state="$(ops_container_status "$container")"
    [[ -n "$state" ]] || ops_fail "CLOUD_CONTAINER_$(printf '%s' "$service" | tr 'a-z-' 'A-Z_')_MISSING"
    case "$state" in
      running\|healthy\|*) ;;
      *) ops_fail "CLOUD_CONTAINER_$(printf '%s' "$service" | tr 'a-z-' 'A-Z_')_UNHEALTHY" "$state" ;;
    esac
  done
}

# The report template must be readable inside the running api container.
ops_assert_report_template() {
  docker exec "$(ops_container_name api)" sh -c 'test -r "$REPORT_TEMPLATE_PATH"' >/dev/null 2>&1 \
    || ops_fail CLOUD_REPORT_TEMPLATE_MISSING
}

ops_assert_no_runtime_host_ports() {
  local published
  published="$(docker ps --filter "label=com.docker.compose.project=$CLOUD_PROJECT" \
    --format '{{.Names}} {{.Ports}}' | grep -- '->' | grep -v '127\.0\.0\.1:[0-9]*->8080/tcp$' || true)"
  [[ -z "$published" ]] || ops_fail CLOUD_RUNTIME_HOST_PORT
}

# BullMQ live states of the application queue must all be empty before an
# update (same keys as scripts/update-production.ps1).
ops_assert_queue_empty() {
  local redis entry op key count
  redis="$(ops_container_name redis)"
  for entry in LLEN:active LLEN:wait LLEN:paused ZCARD:delayed ZCARD:prioritized ZCARD:waiting-children; do
    op="${entry%%:*}"
    key="$CLOUD_QUEUE_PREFIX:${entry#*:}"
    count="$(docker exec "$redis" redis-cli "$op" "$key" 2>/dev/null | tr -d '[:space:]')" \
      || ops_fail CLOUD_QUEUE_CHECK_FAILED
    [[ "$count" =~ ^[0-9]+$ ]] || ops_fail CLOUD_QUEUE_CHECK_FAILED
    if [[ "$count" != 0 ]]; then
      ops_fail CLOUD_QUEUE_NOT_EMPTY "state=${entry#*:} count=$count"
    fi
  done
}

# A fresh data directory makes the postgres image run a temporary,
# socket-only server for initdb scripts, report healthy, then shut it down and
# start the real one. Only the real server listens on TCP, so wait for that
# before restoring (otherwise psql meets "the database system is shutting down").
ops_wait_postgres_tcp() { # container [timeout-seconds]
  local container="$1" deadline=$(( $(date +%s) + ${2:-180} ))
  until docker exec "$container" sh -c 'pg_isready -q -h 127.0.0.1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"' >/dev/null 2>&1; do
    (( $(date +%s) < deadline )) || return 1
    sleep 2
  done
}

ops_psql() { # SQL via the postgres container's own socket; args after -c
  docker exec -i "$(ops_container_name postgres)" sh -c \
    'psql -X -q -v ON_ERROR_STOP=1 -At -F "	" -U "$POSTGRES_USER" -d "$POSTGRES_DB" "$@"' sh "$@"
}

# --- locking (one backup/update at a time) -----------------------------------------

ops_lock() {
  [[ "${CLOUD_OPS_LOCK_HELD:-}" == 1 ]] && return 0
  OPS_LOCK_DIR="$OPS_DATA_ROOT/.cloud-ops.lock"
  if ! mkdir "$OPS_LOCK_DIR" 2>/dev/null; then
    local holder
    holder="$(cat "$OPS_LOCK_DIR/pid" 2>/dev/null || true)"
    if [[ -n "$holder" ]] && ! kill -0 "$holder" 2>/dev/null; then
      rm -f "$OPS_LOCK_DIR/pid"
      rmdir "$OPS_LOCK_DIR" 2>/dev/null || true
      mkdir "$OPS_LOCK_DIR" 2>/dev/null || ops_fail CLOUD_OPS_LOCKED
    else
      ops_fail CLOUD_OPS_LOCKED "another backup or update is running"
    fi
  fi
  echo "$$" >"$OPS_LOCK_DIR/pid"
  export CLOUD_OPS_LOCK_HELD=1
  OPS_LOCK_OWNER=1
}

ops_unlock() {
  if [[ "${OPS_LOCK_OWNER:-}" == 1 ]]; then
    rm -f "$OPS_LOCK_DIR/pid"
    rmdir "$OPS_LOCK_DIR" 2>/dev/null || true
    OPS_LOCK_OWNER=""
    unset CLOUD_OPS_LOCK_HELD
  fi
}

# --- alerts ----------------------------------------------------------------------------

# Sends one JSON line to ALERT_WEBHOOK_URL. Lines are built only from stable
# codes and numbers (see emit functions); nothing else is ever posted.
ops_send_alert() {
  local url
  url="$(ops_setting ALERT_WEBHOOK_URL "")"
  [[ -n "$url" ]] || return 0
  curl --fail --silent --show-error --max-time 15 \
    -H 'Content-Type: application/json' --data "$1" "$url" >/dev/null 2>&1 \
    || echo "CLOUD_ALERT_WEBHOOK_FAILED" >&2
}

ops_forward_alerts() { # reads JSON lines on stdin, prints them, posts non-ok ones
  local line
  while IFS= read -r line; do
    printf '%s\n' "$line"
    case "$line" in
      *'"severity":"ok"'*) ;;
      *'"severity":'*) ops_send_alert "$line" ;;
    esac
  done
}

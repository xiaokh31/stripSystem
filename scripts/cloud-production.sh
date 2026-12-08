#!/usr/bin/env bash
# PUBLIC-DEPLOY-07 Linux cloud host entry point (Linux counterpart of
# scripts/update-production.ps1). Run from anywhere; it always uses the root
# .env and the fixed cloud overlay set:
#
#   compose.local.yml + compose.cloudflare-tunnel.yml + compose.cloud.yml
#   --profile public-tunnel
#
# Operators never type `-f` lists (hand-typed compose commands caused the P1000
# incident) and this script never runs `down -v` or deletes a data directory.
#
#   scripts/cloud-production.sh start
#   scripts/cloud-production.sh stop
#   scripts/cloud-production.sh status
#   scripts/cloud-production.sh update --validate-only [--allow-dirty]
#   scripts/cloud-production.sh update --business-paused
#   scripts/cloud-production.sh backup            (= scripts/cloud-backup.sh scheduled)
#
# Failures print CLOUD_OPS_FAILED:<CODE> and exit 1.
set -euo pipefail
# shellcheck source=cloud-ops/lib.sh
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/cloud-ops/lib.sh"

wait_timeout() {
  local value
  value="$(ops_setting CLOUD_WAIT_TIMEOUT_SECONDS 600)"
  [[ "$value" =~ ^[0-9]+$ ]] && (( value >= 60 && value <= 1800 )) || ops_fail CLOUD_WAIT_TIMEOUT_OUT_OF_RANGE
  printf '%s' "$value"
}

preflight() { # common to every command that touches the stack
  command -v docker >/dev/null 2>&1 || ops_fail CLOUD_COMMAND_DOCKER_MISSING
  command -v git >/dev/null 2>&1 || ops_fail CLOUD_COMMAND_GIT_MISSING
  docker info >/dev/null 2>&1 || ops_fail CLOUD_DOCKER_UNAVAILABLE
  ops_load_env
  ops_check_data_root
  ops_ensure_tools
  ops_check_compose_config
  ops_check_tunnel_token "$(ops_tunnel_token_path)"
}

cmd_start() {
  preflight
  ops_step "starting the cloud stack"
  # Builds only images that do not exist yet (first start); otherwise reuses them.
  ops_compose up -d --wait --wait-timeout "$(wait_timeout)" >&2 || ops_fail CLOUD_STACK_START_FAILED
  ops_assert_health
  ops_assert_no_runtime_host_ports
  ops_assert_report_template
  echo "CLOUD_START:PASS"
}

cmd_stop() {
  ops_load_env
  ops_step "stopping the cloud stack (containers and data are kept)"
  ops_compose stop >&2 || ops_fail CLOUD_STACK_STOP_FAILED
  echo "CLOUD_STOP:PASS"
}

cmd_status() {
  local service container state healthy=true
  for service in $CLOUD_SERVICES; do
    container="$(ops_container_name "$service")"
    state="$(ops_container_status "$container")"
    [[ -n "$state" ]] || state="missing|none|0"
    printf '%-14s %s\n' "$service" "$state"
    case "$state" in running\|healthy\|*) ;; *) healthy=false ;; esac
  done
  if [[ "$healthy" == true ]]; then
    echo "CLOUD_STATUS:HEALTHY"
  else
    echo "CLOUD_STATUS:DEGRADED"
    return 1
  fi
}

check_git() { # allow_dirty
  local dirty branch upstream divergence
  dirty="$(git -C "$CLOUD_OPS_REPO_ROOT" status --porcelain)" || ops_fail CLOUD_GIT_STATUS_FAILED
  if [[ -n "$dirty" ]]; then
    if [[ "$1" == true ]]; then
      echo "CLOUD_UPDATE_VALIDATION_WARNING:CLOUD_GIT_WORKTREE_DIRTY" >&2
    else
      ops_fail CLOUD_GIT_WORKTREE_DIRTY
    fi
  fi
  branch="$(git -C "$CLOUD_OPS_REPO_ROOT" rev-parse --abbrev-ref HEAD)" || ops_fail CLOUD_GIT_BRANCH_FAILED
  [[ "$branch" == main ]] || ops_fail CLOUD_GIT_BRANCH_NOT_MAIN
  upstream="$(git -C "$CLOUD_OPS_REPO_ROOT" rev-parse --abbrev-ref --symbolic-full-name '@{u}' 2>/dev/null)" \
    || ops_fail CLOUD_GIT_UPSTREAM_MISSING
  divergence="$(git -C "$CLOUD_OPS_REPO_ROOT" rev-list --left-right --count "HEAD...$upstream")" \
    || ops_fail CLOUD_GIT_DIVERGENCE_CHECK_FAILED
  [[ "$divergence" =~ ^0[[:space:]]+0$ ]] || ops_fail CLOUD_GIT_NOT_SYNCHRONIZED
  OPS_HEAD_COMMIT="$(git -C "$CLOUD_OPS_REPO_ROOT" rev-parse --short HEAD)"
}

check_build_space() {
  local need free
  need="$(ops_setting CLOUD_UPDATE_MIN_FREE_MB 4096)"
  ops_uint "$need" CLOUD_UPDATE_MIN_FREE_MB_INVALID
  # Images and build cache live under Docker's root (boot disk on the VM).
  local docker_root
  docker_root="$(docker info --format '{{.DockerRootDir}}' 2>/dev/null || echo /)"
  [[ -d "$docker_root" ]] || docker_root=/
  free="$(ops_free_mb "$docker_root")"
  (( free >= need )) || ops_fail CLOUD_DISK_INSUFFICIENT "docker root free=${free}MiB required=${need}MiB"
}

validate_update() { # allow_dirty
  command -v curl >/dev/null 2>&1 || ops_fail CLOUD_COMMAND_CURL_MISSING
  check_git "$1"
  preflight
  ops_step "commit=$OPS_HEAD_COMMIT"
  ops_assert_health
  ops_assert_no_runtime_host_ports
  ops_step "checking BullMQ live states"
  ops_assert_queue_empty
  check_build_space
  # The backup must be possible before anything is rebuilt.
  local recipients
  recipients="$(ops_setting CLOUD_BACKUP_AGE_RECIPIENTS_FILE "")"
  [[ -n "$recipients" && -f "$recipients" ]] || ops_fail CLOUD_BACKUP_RECIPIENTS_MISSING
}

post_update_checks() { # since-timestamp
  local logs
  ops_assert_health
  local api_state
  api_state="$(ops_container_status "$(ops_container_name api)")"
  [[ "${api_state##*|}" == 0 ]] || ops_fail CLOUD_API_RESTART_COUNT_NONZERO
  ops_assert_no_runtime_host_ports
  ops_assert_report_template
  logs="$(docker logs --since "$1" "$(ops_container_name api)" 2>&1)" || ops_fail CLOUD_API_LOG_CHECK_FAILED
  if grep -Eq 'P1000|P3009|P3018|"level":"error"|Unhandled|FATAL' <<<"$logs"; then
    ops_fail CLOUD_API_STARTUP_ERROR_FOUND
  fi
  ops_step "checking Prisma migrations"
  ops_compose exec -T api pnpm --filter api prisma migrate status >/dev/null 2>&1 \
    || ops_fail CLOUD_PRISMA_MIGRATION_STATUS_FAILED
  ops_step "probing the tunnel origin network"
  local probe
  probe="$(ops_compose --profile public-tunnel-test run --rm --no-deps tunnel-origin-probe 2>/dev/null)" \
    || ops_fail CLOUD_TUNNEL_ORIGIN_PROBE_FAILED
  grep -q CLOUD_TUNNEL_PROBE_PASS <<<"$probe" || ops_fail CLOUD_TUNNEL_ORIGIN_PROBE_FAILED
  if ops_bool "$(ops_setting CLOUD_PUBLIC_PROBE true)"; then
    local code
    code="$(curl -sS -o /dev/null --max-time 20 -w '%{http_code}' "$(ops_env_value PUBLIC_BASE_URL)/" 2>/dev/null)" \
      || ops_fail CLOUD_PUBLIC_HTTPS_CHECK_FAILED
    [[ "$code" =~ ^[23][0-9][0-9]$ ]] || ops_fail CLOUD_PUBLIC_HTTPS_STATUS_INVALID "status=$code"
    PUBLIC_STATUS="$code"
  else
    echo "CLOUD_PUBLIC_PROBE_SKIPPED" >&2
    PUBLIC_STATUS=skipped
  fi
}

cmd_update() {
  local mode="" allow_dirty=false
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --validate-only) mode=validate ;;
      --business-paused) mode=apply ;;
      --allow-dirty) allow_dirty=true ;;
      *) ops_fail CLOUD_UPDATE_ARGUMENT_UNKNOWN "$1" ;;
    esac
    shift
  done
  [[ -n "$mode" ]] || ops_fail CLOUD_UPDATE_MODE_REQUIRED "use --validate-only or --business-paused"
  if [[ "$allow_dirty" == true && "$mode" != validate ]]; then
    ops_fail CLOUD_DIRTY_SWITCH_REQUIRES_VALIDATE_ONLY
  fi

  validate_update "$allow_dirty"
  if [[ "$mode" == validate ]]; then
    echo "CLOUD_UPDATE_VALIDATION:PASS commit=$OPS_HEAD_COMMIT"
    return 0
  fi

  ops_lock
  trap 'status=$?; ops_unlock; if (( status != 0 )); then echo "Keep business operations paused. Inspect scripts/cloud-production.sh status and the first failing service before retrying." >&2; fi' EXIT

  ops_step "creating the pre-update backup"
  local backup_output backup_id
  backup_output="$("$CLOUD_OPS_REPO_ROOT/scripts/cloud-backup.sh" create)" || ops_fail CLOUD_UPDATE_BACKUP_FAILED
  backup_id="$(sed -n 's/^CLOUD_BACKUP:PASS id=//p' <<<"$backup_output")"
  [[ -n "$backup_id" ]] || ops_fail CLOUD_UPDATE_BACKUP_FAILED
  if [[ "$(ops_setting CLOUD_BACKUP_OFFSITE_MODE pull)" == s3 ]]; then
    "$CLOUD_OPS_REPO_ROOT/scripts/cloud-backup.sh" upload "$backup_id" >&2 || ops_fail CLOUD_UPDATE_OFFSITE_UPLOAD_FAILED
  fi

  ops_step "building api, web and worker-python images before downtime"
  ops_compose build api web worker-python >&2 || ops_fail CLOUD_IMAGE_BUILD_FAILED

  local started_at
  started_at="$(ops_utc_now)"
  ops_step "stopping public ingress and application containers"
  ops_compose stop cloudflared nginx web api >&2 || ops_fail CLOUD_APPLICATION_STOP_FAILED
  ops_step "starting the stack with the verified configuration"
  ops_compose up -d --no-build --wait --wait-timeout "$(wait_timeout)" >&2 || ops_fail CLOUD_STACK_START_FAILED

  post_update_checks "$started_at"
  echo "CLOUD_UPDATE:PASS"
  echo "commit=$OPS_HEAD_COMMIT"
  echo "backup=$backup_id"
  echo "public_http_status=$PUBLIC_STATUS"
}

case "${1:-}" in
  start) cmd_start ;;
  stop) cmd_stop ;;
  status) cmd_status ;;
  update) shift; cmd_update "$@" ;;
  backup) exec "$CLOUD_OPS_REPO_ROOT/scripts/cloud-backup.sh" scheduled ;;
  *)
    cat >&2 <<'USAGE'
Usage:
  scripts/cloud-production.sh start | stop | status
  scripts/cloud-production.sh update --validate-only [--allow-dirty]
  scripts/cloud-production.sh update --business-paused
  scripts/cloud-production.sh backup
USAGE
    exit 64
    ;;
esac

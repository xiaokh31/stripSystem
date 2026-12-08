#!/usr/bin/env bash
# PUBLIC-DEPLOY-07 cloud host monitoring (run by bestar-cloud-monitor.timer).
#
#   scripts/cloud-monitor.sh            run every check once, record metrics
#   scripts/cloud-monitor.sh idle-report  7-day p95 memory/CPU from the records
#
# Checks: container health, public listener health (nginx:8080 as seen from
# the tunnel network) and optionally the public URL, memory, CPU, data disk and
# boot disk separately, PostgreSQL and storage/ growth, queue backlog, failed
# generation jobs in 24 h and backup freshness/off-site copy.
#
# Output: one JSON line per check (event bestar_cloud_check). Lines contain
# only stable codes, numbers and service names — never a secret, domain, IP
# or path. Non-ok lines are posted to ALERT_WEBHOOK_URL. Metrics are appended
# to ${CLOUD_MONITOR_STATE_DIR:-$BESTAR_DATA_ROOT/monitoring}/metrics.jsonl as
# evidence (for example for the idle-reclaim review). Exit 0 ok, 1 warning,
# 2 critical. This script only observes; it never generates load.
set -euo pipefail
# shellcheck source=cloud-ops/lib.sh
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/cloud-ops/lib.sh"

worst=0
note() { # severity
  case "$1" in
    critical) worst=2 ;;
    warning) (( worst < 1 )) && worst=1 ;;
  esac
  return 0
}

emit() { # check code severity value threshold unit [subject]
  local subject=""
  [[ -n "${7:-}" ]] && subject=",\"subject\":\"$7\""
  printf '{"event":"bestar_cloud_check","check":"%s","code":"%s","severity":"%s","value":%s,"threshold":%s,"unit":"%s"%s}\n' \
    "$1" "$2" "$3" "${4:-null}" "${5:-null}" "$6" "$subject"
  note "$3"
}

threshold() { # key default
  local value
  value="$(ops_setting "$1" "$2")"
  ops_uint "$value" CLOUD_MONITOR_THRESHOLD_INVALID
  printf '%s' "$value"
}

level() { # value warn crit -> ok|warning|critical
  if (( $1 >= $3 )); then echo critical; elif (( $1 >= $2 )); then echo warning; else echo ok; fi
}

ops_load_env
ops_ensure_tools
state_dir="$(ops_setting CLOUD_MONITOR_STATE_DIR "$OPS_DATA_ROOT/monitoring")"
metrics="$state_dir/metrics.jsonl"

# p95 of one numeric field over the records of the last N seconds.
p95() { # field window-seconds now
  [[ -f "$metrics" ]] || { echo "null 0 0"; return; }
  awk -v field="\"$1\":" -v since="$(( $3 - $2 ))" '
    match($0, /"ts":[0-9]+/) {
      ts = substr($0, RSTART + 5, RLENGTH - 5) + 0
      if (ts < since) next
      i = index($0, field)
      if (i == 0) next
      rest = substr($0, i + length(field))
      if (rest !~ /^[0-9]/) next
      match(rest, /^[0-9.]+/)
      n++; v[n] = substr(rest, 1, RLENGTH) + 0
      if (first == "" || ts < first) first = ts
      if (ts > last) last = ts
    }
    END {
      if (n == 0) { print "null 0 0"; exit }
      for (i = 1; i <= n; i++) for (j = i + 1; j <= n; j++) if (v[j] < v[i]) { t = v[i]; v[i] = v[j]; v[j] = t }
      k = int(0.95 * n + 0.999999); if (k < 1) k = 1; if (k > n) k = n
      printf "%d %d %d\n", v[k], n, (last - first) / 3600
    }' "$metrics"
}

idle_review() { # now -> emits idle lines
  local window=$((7 * 86400)) warn min_span mem cpu samples span
  warn="$(threshold CLOUD_MONITOR_IDLE_WARN_PERCENT 25)"
  min_span="$(threshold CLOUD_MONITOR_IDLE_MIN_SPAN_HOURS 144)"
  read -r mem samples span <<<"$(p95 memUsedPercent "$window" "$1")"
  read -r cpu _ _ <<<"$(p95 cpuPercent "$window" "$1")"
  if [[ "$mem" == null ]] || (( span < min_span )); then
    emit idle_memory_p95 CLOUD_IDLE_EVIDENCE_INSUFFICIENT ok "$span" "$min_span" hours_of_records
    return
  fi
  # Oracle reclaims an Always Free instance whose 7-day p95 CPU, network and
  # memory utilisation all stay below 20%. CPU is normally low here, so memory
  # decides; warn with a margin above 20%.
  if (( mem < warn )); then
    emit idle_memory_p95 CLOUD_IDLE_RECLAIM_RISK warning "$mem" "$warn" percent
  else
    emit idle_memory_p95 CLOUD_IDLE_MEMORY_OK ok "$mem" "$warn" percent
  fi
  emit idle_cpu_p95 CLOUD_IDLE_CPU_P95 ok "$cpu" "$warn" percent
}

if [[ "${1:-run}" == idle-report ]]; then
  idle_review "$(date -u +%s)" | ops_forward_alerts
  exit 0
fi
[[ "${1:-run}" == run ]] || { echo "Usage: $0 [run|idle-report]" >&2; exit 64; }

run_checks() {
  local now service container state restarts healthy=0 total=0
  now="$(date -u +%s)"

  # --- containers -----------------------------------------------------------
  for service in $CLOUD_SERVICES; do
    total=$((total + 1))
    container="$(ops_container_name "$service")"
    state="$(ops_container_status "$container")"
    restarts="${state##*|}"
    [[ "$restarts" =~ ^[0-9]+$ ]] || restarts=null
    case "$state" in
      running\|healthy\|*) healthy=$((healthy + 1)) ;;
      *) emit container_health CLOUD_CONTAINER_UNHEALTHY critical "$restarts" 0 restart_count "$service" ;;
    esac
  done
  if (( healthy == total )); then
    emit container_health CLOUD_CONTAINERS_HEALTHY ok "$healthy" "$total" containers
  fi

  # --- public listener ------------------------------------------------------
  if ops_tools --network "$CLOUD_TUNNEL_NETWORK" -- curl -fsS --max-time 10 -o /dev/null \
    http://nginx:8080/api/health >/dev/null 2>&1; then
    emit public_listener CLOUD_PUBLIC_LISTENER_OK ok null null none
  else
    emit public_listener CLOUD_PUBLIC_LISTENER_UNHEALTHY critical null null none
  fi
  if ops_bool "$(ops_setting CLOUD_MONITOR_PUBLIC_URL_PROBE true)"; then
    local code
    code="$(curl -s -o /dev/null --max-time 20 -w '%{http_code}' "$(ops_env_value PUBLIC_BASE_URL)/api/health" 2>/dev/null || true)"
    [[ "$code" =~ ^[0-9]{3}$ ]] || code=0
    # Access-protected hosts answer 302/401/403 without a session: reachable.
    case "$code" in
      2?? | 3?? | 401 | 403) emit public_edge CLOUD_PUBLIC_EDGE_OK ok "$code" null http_status ;;
      *) emit public_edge CLOUD_PUBLIC_EDGE_UNREACHABLE critical "$code" null http_status ;;
    esac
  fi

  # --- memory and CPU (host values: /proc is not namespaced for these) -------
  local mem_cpu mem cpu
  mem_cpu="$(ops_tools -- bash -c '
    set -euo pipefail
    total=$(awk "/^MemTotal:/ {print \$2}" /proc/meminfo)
    avail=$(awk "/^MemAvailable:/ {print \$2}" /proc/meminfo)
    read -r _ a b c d e f g h _ </proc/stat; t1=$((a+b+c+d+e+f+g+h)); i1=$((d+e))
    sleep 1
    read -r _ a b c d e f g h _ </proc/stat; t2=$((a+b+c+d+e+f+g+h)); i2=$((d+e))
    dt=$((t2 - t1)); (( dt > 0 )) || dt=1
    echo "$(( (total - avail) * 100 / total )) $(( (dt - (i2 - i1)) * 100 / dt ))"
  ')" || mem_cpu="null null"
  read -r mem cpu <<<"$mem_cpu"
  if [[ "$mem" =~ ^[0-9]+$ ]]; then
    local warn crit
    warn="$(threshold CLOUD_MONITOR_MEMORY_WARN_PERCENT 85)"
    crit="$(threshold CLOUD_MONITOR_MEMORY_CRITICAL_PERCENT 95)"
    case "$(level "$mem" "$warn" "$crit")" in
      critical) emit memory CLOUD_MEMORY_CRITICAL critical "$mem" "$crit" percent ;;
      warning) emit memory CLOUD_MEMORY_HIGH warning "$mem" "$warn" percent ;;
      *) emit memory CLOUD_MEMORY_OK ok "$mem" "$warn" percent ;;
    esac
    emit cpu CLOUD_CPU_SAMPLE ok "$cpu" null percent
  else
    emit memory CLOUD_MEMORY_CHECK_FAILED warning null null percent
    mem=null; cpu=null
  fi

  # --- disks: data volume and boot disk separately ------------------------------
  local dwarn dcrit data_pct boot_pct
  dwarn="$(threshold CLOUD_MONITOR_DISK_WARN_PERCENT 80)"
  dcrit="$(threshold CLOUD_MONITOR_DISK_CRITICAL_PERCENT 90)"
  if [[ -f "$OPS_DATA_ROOT/.bestar-data-root" ]]; then
    data_pct="$(ops_used_percent "$OPS_DATA_ROOT")"
    case "$(level "$data_pct" "$dwarn" "$dcrit")" in
      critical) emit disk_data CLOUD_DISK_DATA_CRITICAL critical "$data_pct" "$dcrit" percent ;;
      warning) emit disk_data CLOUD_DISK_DATA_WARNING warning "$data_pct" "$dwarn" percent ;;
      *) emit disk_data CLOUD_DISK_DATA_OK ok "$data_pct" "$dwarn" percent ;;
    esac
  else
    data_pct=null
    emit disk_data CLOUD_DATA_ROOT_NOT_MOUNTED critical null null none
  fi
  boot_pct="$(ops_used_percent /)"
  case "$(level "$boot_pct" "$dwarn" "$dcrit")" in
    critical) emit disk_boot CLOUD_DISK_BOOT_CRITICAL critical "$boot_pct" "$dcrit" percent ;;
    warning) emit disk_boot CLOUD_DISK_BOOT_WARNING warning "$boot_pct" "$dwarn" percent ;;
    *) emit disk_boot CLOUD_DISK_BOOT_OK ok "$boot_pct" "$dwarn" percent ;;
  esac

  # --- PostgreSQL / storage growth ------------------------------------------------
  local pg_bytes storage_bytes
  pg_bytes="$(ops_psql -c 'select pg_database_size(current_database())' 2>/dev/null | tr -d '[:space:]' || true)"
  [[ "$pg_bytes" =~ ^[0-9]+$ ]] || { pg_bytes=null; emit postgres_size CLOUD_POSTGRES_SIZE_CHECK_FAILED warning null null bytes; }
  storage_bytes="$(du -sk "$OPS_DATA_ROOT/storage" 2>/dev/null | awk '{print $1 * 1024}' || true)"
  [[ "$storage_bytes" =~ ^[0-9]+$ ]] || { storage_bytes=null; emit storage_size CLOUD_STORAGE_SIZE_CHECK_FAILED warning null null bytes; }
  growth() { # field current limit-mb code check
    [[ "$2" =~ ^[0-9]+$ && -f "$metrics" ]] || return 0
    local min_interval ref
    min_interval="$(threshold CLOUD_MONITOR_GROWTH_MIN_INTERVAL_SECONDS 72000)"
    # Newest record at least min_interval old (and at most 3 days old).
    ref="$(awk -v field="\"$1\":" -v newest="$(( now - min_interval ))" -v oldest="$(( now - 259200 ))" '
      match($0, /"ts":[0-9]+/) {
        ts = substr($0, RSTART + 5, RLENGTH - 5) + 0
        if (ts > newest || ts < oldest) next
        i = index($0, field); if (i == 0) next
        rest = substr($0, i + length(field)); if (rest !~ /^[0-9]/) next
        match(rest, /^[0-9]+/); best_ts = ts; best = substr(rest, 1, RLENGTH)
      }
      END { if (best_ts != "") print best_ts, best }' "$metrics")"
    [[ -n "$ref" ]] || return 0
    local ref_ts ref_value elapsed per_day_mb
    read -r ref_ts ref_value <<<"$ref"
    elapsed=$(( now - ref_ts )); (( elapsed > 0 )) || elapsed=1
    per_day_mb=$(( ($2 - ref_value) * 86400 / elapsed / 1048576 ))
    if (( $2 > ref_value && per_day_mb >= $3 )); then
      emit "$5" "$4" warning "$per_day_mb" "$3" mib_per_day
    else
      emit "$5" "${4%_HIGH}_OK" ok "$per_day_mb" "$3" mib_per_day
    fi
  }
  growth postgresBytes "$pg_bytes" "$(threshold CLOUD_MONITOR_PG_GROWTH_MB_PER_DAY 500)" CLOUD_POSTGRES_GROWTH_HIGH postgres_growth
  growth storageBytes "$storage_bytes" "$(threshold CLOUD_MONITOR_STORAGE_GROWTH_MB_PER_DAY 2048)" CLOUD_STORAGE_GROWTH_HIGH storage_growth

  # --- queue backlog and failed generation jobs -----------------------------------
  local backlog=0 entry count redis
  redis="$(ops_container_name redis)"
  for entry in LLEN:active LLEN:wait LLEN:paused ZCARD:delayed ZCARD:prioritized ZCARD:waiting-children; do
    count="$(docker exec "$redis" redis-cli "${entry%%:*}" "$CLOUD_QUEUE_PREFIX:${entry#*:}" 2>/dev/null | tr -d '[:space:]' || true)"
    if [[ ! "$count" =~ ^[0-9]+$ ]]; then backlog=null; break; fi
    backlog=$((backlog + count))
  done
  local qmax
  qmax="$(threshold CLOUD_MONITOR_QUEUE_BACKLOG_MAX 20)"
  if [[ "$backlog" == null ]]; then
    emit queue CLOUD_QUEUE_CHECK_FAILED warning null "$qmax" jobs
  elif (( backlog > qmax )); then
    emit queue CLOUD_QUEUE_BACKLOG warning "$backlog" "$qmax" jobs
  else
    emit queue CLOUD_QUEUE_OK ok "$backlog" "$qmax" jobs
  fi
  local failed fmax
  fmax="$(threshold CLOUD_MONITOR_FAILED_JOBS_MAX 0)"
  failed="$(ops_psql -c "select count(*) from async_jobs where status = 'FAILED' and coalesce(finished_at, updated_at) > now() - interval '24 hours'" 2>/dev/null | tr -d '[:space:]' || true)"
  if [[ ! "$failed" =~ ^[0-9]+$ ]]; then
    failed=null
    emit generation_jobs CLOUD_GENERATION_CHECK_FAILED warning null "$fmax" jobs_24h
  elif (( failed > fmax )); then
    emit generation_jobs CLOUD_GENERATION_FAILURES warning "$failed" "$fmax" jobs_24h
  else
    emit generation_jobs CLOUD_GENERATION_OK ok "$failed" "$fmax" jobs_24h
  fi

  # --- record evidence --------------------------------------------------------------
  if mkdir -p "$state_dir" 2>/dev/null; then
    printf '{"ts":%s,"memUsedPercent":%s,"cpuPercent":%s,"dataDiskPercent":%s,"bootDiskPercent":%s,"postgresBytes":%s,"storageBytes":%s,"queueBacklog":%s,"failedJobs24h":%s}\n' \
      "$now" "$mem" "$cpu" "$data_pct" "$boot_pct" "$pg_bytes" "$storage_bytes" "$backlog" "$failed" >>"$metrics"
    if (( $(wc -l <"$metrics") > 6000 )); then
      tail -n 5000 "$metrics" >"$metrics.tmp" && mv "$metrics.tmp" "$metrics"
    fi
  else
    emit metrics_record CLOUD_MONITOR_STATE_NOT_WRITABLE warning null null none
  fi

  idle_review "$now"
  echo "__WORST__ $worst"
}

# Backup freshness and off-site copy (it forwards its own alerts).
backup_status=0
"$CLOUD_OPS_REPO_ROOT/scripts/check-cloud-backups.sh" || backup_status=$?

result="$(run_checks)"
printf '%s\n' "$result" | grep -v '^__WORST__' | ops_forward_alerts
worst="$(printf '%s\n' "$result" | sed -n 's/^__WORST__ //p')"
[[ "$worst" =~ ^[0-2]$ ]] || worst=2
[[ "$worst" =~ ^[0-2]$ ]] || worst=2
if (( backup_status != 0 && worst < 2 )); then worst=2; fi
exit "$worst"

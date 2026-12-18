#!/usr/bin/env bash
# Run the Playwright specs in apps/web/e2e one at a time against the local
# Docker stack, the way apps/web/e2e/manifest.tsv says each spec must be started.
#
# Usage:
#   scripts/run-web-e2e.sh                     every runnable manifest entry
#   scripts/run-web-e2e.sh SPEC [SPEC ...]     only these (name with or without .spec.ts)
#   scripts/run-web-e2e.sh --direct-only       only the entries started directly
#   scripts/run-web-e2e.sh --run-id ID ...     write to (or resume) web-e2e-results/ID
#   scripts/run-web-e2e.sh --check             validate the manifest and exit
#   scripts/run-web-e2e.sh --list              print the plan and exit
#
# Direct entries log in as E2E_ADMIN_EMAIL / E2E_ADMIN_PASSWORD, read from the
# environment only. Script entries create and remove their own temporary admin.
#
# Exit codes: 0 all passed, 1 a spec failed or left rows/files behind,
# 2 usage/manifest/credential error, 3 stack not healthy, 4 public mode refused,
# 5 another run holds the lock.
#
# See docs/runbooks/web-e2e.md.
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
compose_file="$repo_root/infra/docker/compose.local.yml"
spec_dir="${WEB_E2E_SPEC_DIR:-$repo_root/apps/web/e2e}"
manifest="${WEB_E2E_MANIFEST:-$spec_dir/manifest.tsv}"
scripts_dir="${WEB_E2E_SCRIPTS_DIR:-$repo_root/scripts}"
storage_dir="${WEB_E2E_STORAGE_DIR:-$repo_root/storage}"
results_root="${WEB_E2E_RESULTS_DIR:-$repo_root/web-e2e-results}"
host_test_results="${WEB_E2E_TEST_RESULTS_DIR:-$repo_root/test-results}"
pause_seconds="${WEB_E2E_PAUSE_SECONDS:-65}"

# Only the local compose file is ever used; ignore compose overrides from the shell.
unset COMPOSE_FILE COMPOSE_PROJECT_NAME COMPOSE_PROFILES

usage() {
  sed -n '5,11p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//' >&2
}

lower() { printf '%s' "$1" | tr '[:upper:]' '[:lower:]'; }

refuse_public() {
  echo "Refusing to run: $1 (PUBLIC_DEPLOYMENT_ENABLED=true)." >&2
  echo "The E2E specs write test data; run them only against the local development stack." >&2
  exit 4
}

# --- arguments ---------------------------------------------------------------
mode_check=false
mode_list=false
direct_only=false
run_id=""
requested=()
while [[ $# -gt 0 ]]; do
  case "$1" in
    --check) mode_check=true ;;
    --list) mode_list=true ;;
    --direct-only) direct_only=true ;;
    --run-id)
      [[ $# -ge 2 ]] || { usage; exit 2; }
      run_id="$2"
      shift
      ;;
    -h|--help) usage; exit 0 ;;
    -*) echo "Unknown option: $1" >&2; usage; exit 2 ;;
    *) requested+=("$1") ;;
  esac
  shift
done
if [[ -n "$run_id" && ! "$run_id" =~ ^[A-Za-z0-9._-]+$ ]]; then
  echo "--run-id may contain only letters, digits, '.', '_' and '-'." >&2
  exit 2
fi

if [[ "$(lower "${PUBLIC_DEPLOYMENT_ENABLED:-}")" == "true" ]]; then
  refuse_public "the environment of this shell"
fi

# --- manifest ----------------------------------------------------------------
m_spec=()
m_mode=()
m_target=()
m_note=()
errors=()

index_of() {
  local name="$1" i
  for ((i = 0; i < ${#m_spec[@]}; i++)); do
    if [[ "${m_spec[$i]}" == "$name" ]]; then
      printf '%s' "$i"
      return 0
    fi
  done
  return 1
}

if [[ ! -f "$manifest" ]]; then
  echo "Manifest not found: $manifest" >&2
  exit 2
fi

# Tabs are IFS whitespace in bash and would collapse empty columns, so convert
# them to the ASCII unit separator first.
line_no=0
while IFS=$'\037' read -r f_spec f_mode f_target f_note f_extra; do
  line_no=$((line_no + 1))
  [[ -z "$f_spec" || "$f_spec" == \#* ]] && continue
  if [[ -n "${f_extra:-}" ]]; then
    errors+=("manifest line $line_no: more than four tab-separated columns")
    continue
  fi
  if index_of "$f_spec" >/dev/null; then
    errors+=("manifest line $line_no: $f_spec is listed twice")
    continue
  fi
  m_spec+=("$f_spec")
  m_mode+=("$f_mode")
  m_target+=("$f_target")
  m_note+=("$f_note")
done < <(awk -F'\t' 'BEGIN { OFS = "\037" } { sub(/\r$/, ""); $1 = $1; print }' "$manifest")

for ((i = 0; i < ${#m_spec[@]}; i++)); do
  spec="${m_spec[$i]}"
  target="${m_target[$i]}"
  [[ "$spec" == *.spec.ts ]] || errors+=("$spec: entry name must end in .spec.ts")
  [[ -f "$spec_dir/$spec" ]] || errors+=("$spec: listed in the manifest but the spec file is missing")
  case "${m_mode[$i]}" in
    direct)
      if [[ -z "$target" ]]; then
        errors+=("$spec: direct entry needs a project list (for example chromium)")
      else
        for project in $(printf '%s' "$target" | tr ',' ' '); do
          case "$project" in
            chromium|mobile-chrome) ;;
            *) errors+=("$spec: unknown Playwright project '$project'") ;;
          esac
        done
      fi
      ;;
    script)
      script_name="${target%% *}"
      if [[ -z "$script_name" || "$script_name" == */* ]]; then
        errors+=("$spec: script entry needs a script name from scripts/ (no path)")
      elif [[ ! -x "$scripts_dir/$script_name" ]]; then
        errors+=("$spec: script scripts/$script_name is missing or not executable")
      fi
      ;;
    via)
      if ! parent_index="$(index_of "$target")"; then
        errors+=("$spec: 'via' must name another manifest entry, got '$target'")
      elif [[ "${m_mode[$parent_index]}" != "direct" && "${m_mode[$parent_index]}" != "script" ]]; then
        errors+=("$spec: 'via' entry $target is not a direct or script entry")
      fi
      ;;
    manual)
      [[ -n "${m_note[$i]}" ]] || errors+=("$spec: manual entry needs a reason in the fourth column")
      ;;
    *)
      errors+=("$spec: unknown mode '${m_mode[$i]}' (direct, script, via or manual)")
      ;;
  esac
done

if [[ -d "$spec_dir" ]]; then
  while IFS= read -r spec_path; do
    name="$(basename "$spec_path")"
    index_of "$name" >/dev/null ||
      errors+=("$name: not registered in $(basename "$manifest"); add a line that says how it is started")
  done < <(find "$spec_dir" -maxdepth 1 -type f -name '*.spec.ts' | LC_ALL=C sort)
fi

if [[ ${#errors[@]} -gt 0 ]]; then
  echo "Manifest check failed ($manifest):" >&2
  for message in "${errors[@]}"; do
    echo "  - $message" >&2
  done
  exit 2
fi

count_mode() {
  local wanted="$1" n=0 i
  for ((i = 0; i < ${#m_spec[@]}; i++)); do
    [[ "${m_mode[$i]}" == "$wanted" ]] && n=$((n + 1))
  done
  printf '%s' "$n"
}

if $mode_check; then
  echo "Manifest OK: ${#m_spec[@]} specs ($(count_mode direct) direct, $(count_mode script) script," \
    "$(count_mode via) via another entry, $(count_mode manual) manual)."
  exit 0
fi

if $mode_list; then
  for ((i = 0; i < ${#m_spec[@]}; i++)); do
    printf '%-42s %-7s %s\n' "${m_spec[$i]}" "${m_mode[$i]}" "${m_target[$i]:-${m_note[$i]}}"
  done
  exit 0
fi

# --- selection ---------------------------------------------------------------
selected=()
is_selected() {
  local wanted="$1" i
  for ((i = 0; i < ${#selected[@]}; i++)); do
    [[ "${selected[$i]}" == "$wanted" ]] && return 0
  done
  return 1
}

if [[ ${#requested[@]} -gt 0 ]]; then
  for name in "${requested[@]}"; do
    name="$(basename "$name")"
    [[ "$name" == *.spec.ts ]] || name="$name.spec.ts"
    if ! idx="$(index_of "$name")"; then
      echo "$name is not in the manifest." >&2
      exit 2
    fi
    case "${m_mode[$idx]}" in
      manual)
        echo "$name is not run automatically: ${m_note[$idx]}" >&2
        exit 2
        ;;
      via)
        echo "$name runs as part of ${m_target[$idx]}; running that entry."
        idx="$(index_of "${m_target[$idx]}")"
        ;;
    esac
    if $direct_only && [[ "${m_mode[$idx]}" != "direct" ]]; then
      continue
    fi
    is_selected "$idx" || selected+=("$idx")
  done
else
  for ((i = 0; i < ${#m_spec[@]}; i++)); do
    case "${m_mode[$i]}" in
      direct) selected+=("$i") ;;
      script) $direct_only || selected+=("$i") ;;
    esac
  done
fi

if [[ ${#selected[@]} -eq 0 ]]; then
  echo "Nothing to run." >&2
  exit 2
fi

needs_admin=false
for idx in "${selected[@]}"; do
  [[ "${m_mode[$idx]}" == "direct" ]] && needs_admin=true
done
if $needs_admin && [[ -z "${E2E_ADMIN_EMAIL:-}" || -z "${E2E_ADMIN_PASSWORD:-}" ]]; then
  echo "Direct specs log in as E2E_ADMIN_EMAIL / E2E_ADMIN_PASSWORD; export both first." >&2
  echo "They are read from the environment only and never printed or written." >&2
  exit 2
fi
if $needs_admin; then
  export E2E_ADMIN_EMAIL E2E_ADMIN_PASSWORD
fi

# --- run directory and lock --------------------------------------------------
[[ -n "$run_id" ]] || run_id="$(date -u +%Y%m%dT%H%M%SZ)"
run_dir="$results_root/$run_id"
mkdir -p "$run_dir"
lock_dir="$results_root/.lock"
if ! mkdir "$lock_dir" 2>/dev/null; then
  echo "Another run-web-e2e.sh run holds $lock_dir (pid $(cat "$lock_dir/pid" 2>/dev/null || echo '?'))." >&2
  echo "Only one Playwright run may use the stack at a time. Remove the directory if that run is gone." >&2
  exit 5
fi
printf '%s\n' "$$" >"$lock_dir/pid"
release_lock() { rm -rf "$lock_dir"; }

compose() { docker compose -f "$compose_file" "$@"; }

check_api_not_public() {
  local value
  value="$(compose exec -T api printenv PUBLIC_DEPLOYMENT_ENABLED 2>/dev/null | tr -d '\r' || true)"
  if [[ "$(lower "$value")" == "true" ]]; then
    release_lock
    refuse_public "the running api container"
  fi
}

stack_healthy() {
  compose exec -T nginx sh -c \
    'wget -qO- http://127.0.0.1/api/health >/dev/null && wget -qO /dev/null http://127.0.0.1/' \
    >/dev/null 2>&1
}

ensure_stack() {
  local attempt
  stack_healthy && return 0
  echo "The stack does not answer through nginx; restarting nginx once."
  compose restart nginx >/dev/null 2>&1 || true
  for attempt in $(seq 1 45); do
    stack_healthy && return 0
    sleep 2
  done
  return 1
}

snapshot_counts() {
  local output="$1"
  {
    compose exec -T postgres sh -c \
      'psql -X -q -At -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"' <<'SQL'
SELECT table_name || '=' || (xpath('/row/c/text()', query_to_xml(
  format('SELECT count(*) AS c FROM public.%I', table_name), false, true, '')))[1]::text
FROM information_schema.tables
WHERE table_schema = 'public'
  AND table_type = 'BASE TABLE'
  AND table_name <> '_prisma_migrations'
ORDER BY table_name;
SQL
    printf 'storage_files=%s\n' "$(find "$storage_dir" -type f 2>/dev/null | wc -l | tr -d ' ')"
    printf 'storage_dirs=%s\n' "$(find "$storage_dir" -mindepth 1 -type d 2>/dev/null | wc -l | tr -d ' ')"
  } >"$output"
}

# Prints "residue=<list>" and "audit=<list>" for two count snapshots.
# Audit and session tables only grow by design; storage_dirs is informational.
compare_counts() {
  awk -F= '
    NR == FNR { before[$1] = $2; next }
    {
      delta = $2 - before[$1]
      if (delta == 0) next
      item = sprintf("%s:%+d", $1, delta)
      if ($1 ~ /_audit_events$/ || $1 == "native_auth_sessions" || $1 == "native_refresh_tokens") {
        audit = audit (audit == "" ? "" : ",") item
      } else if ($1 == "storage_dirs") {
        info = info (info == "" ? "" : ",") item
      } else {
        residue = residue (residue == "" ? "" : ",") item
      }
    }
    END { print "residue=" residue; print "audit=" audit; print "info=" info }
  ' "$1" "$2"
}

summary_line() {
  # $1 = manifest index
  local i="$1" spec mode stem result status seconds residue note parent
  spec="${m_spec[$i]}"
  mode="${m_mode[$i]}"
  stem="${spec%.spec.ts}"
  result="$run_dir/$stem/result.txt"
  status="NOT_SELECTED"
  seconds=""
  residue=""
  note="${m_note[$i]}"
  if [[ -f "$result" ]]; then
    status="$(sed -n 's/^status=//p' "$result")"
    seconds="$(sed -n 's/^seconds=//p' "$result")"
    residue="$(sed -n 's/^residue=//p' "$result")"
  elif [[ "$mode" == "manual" ]]; then
    status="NOT_RUN"
  elif [[ "$mode" == "via" ]]; then
    parent="${m_target[$i]}"
    result="$run_dir/${parent%.spec.ts}/result.txt"
    [[ -f "$result" ]] && status="$(sed -n 's/^status=//p' "$result")"
    note="runs inside $parent${note:+; $note}"
  fi
  printf '%s\t%s\t%s\t%s\t%s\t%s\n' "$spec" "$mode" "$status" "$seconds" "$residue" "$note"
}

write_summary() {
  local i
  {
    printf 'spec\tmode\tstatus\tseconds\tresidue\tnote\n'
    for ((i = 0; i < ${#m_spec[@]}; i++)); do
      summary_line "$i"
    done
  } >"$run_dir/summary.tsv"
}

on_interrupt() {
  echo "Interrupted; the current spec has no result and will run again with --run-id $run_id." >&2
  write_summary
  release_lock
  exit 130
}
trap on_interrupt INT TERM
trap release_lock EXIT

check_api_not_public
if ! ensure_stack; then
  echo "The local stack is not healthy. Start it first:" >&2
  echo "  docker compose -f infra/docker/compose.local.yml up -d --build" >&2
  exit 3
fi

if [[ ! -f "$run_dir/run.txt" ]]; then
  {
    echo "run_id=$run_id"
    echo "started_utc=$(date -u +%Y-%m-%dT%H:%M:%SZ)"
    echo "git_head=$(git -C "$repo_root" rev-parse --short HEAD 2>/dev/null || echo unknown)"
    echo "uncommitted_paths=$(git -C "$repo_root" status --short 2>/dev/null | wc -l | tr -d ' ')"
  } >"$run_dir/run.txt"
fi
[[ -f "$run_dir/counts-start.txt" ]] || snapshot_counts "$run_dir/counts-start.txt"

echo "run-web-e2e: ${#selected[@]} entr$([[ ${#selected[@]} -eq 1 ]] && echo y || echo ies) -> $run_dir"

last_direct_end=0
any_failed=false
for idx in "${selected[@]}"; do
  spec="${m_spec[$idx]}"
  mode="${m_mode[$idx]}"
  target="${m_target[$idx]}"
  stem="${spec%.spec.ts}"
  dir="$run_dir/$stem"
  if [[ -f "$dir/result.txt" ]]; then
    echo "== $spec already finished in this run ($(sed -n 's/^status=//p' "$dir/result.txt")); skipping."
    grep -Eq '^status=(FAIL|RESIDUE)$' "$dir/result.txt" && any_failed=true
    continue
  fi
  rm -rf "$dir"
  mkdir -p "$dir/playwright" "$dir/report"

  check_api_not_public
  if ! ensure_stack; then
    echo "The stack stopped answering before $spec; stopping the run." >&2
    write_summary
    exit 3
  fi

  if [[ "$mode" == "direct" && "$last_direct_end" -gt 0 ]]; then
    wait_seconds=$((last_direct_end + pause_seconds - $(date +%s)))
    if [[ "$wait_seconds" -gt 0 ]]; then
      echo "   waiting ${wait_seconds}s so the browser-login rate-limit window resets"
      sleep "$wait_seconds"
    fi
  fi

  echo "== $spec ($mode)"
  snapshot_counts "$dir/counts-before.txt"
  started="$(date +%s)"
  marker="$dir/.started"
  : >"$marker"
  set +e
  if [[ "$mode" == "direct" ]]; then
    project_args=()
    for project in $(printf '%s' "$target" | tr ',' ' '); do
      project_args+=("--project=$project")
    done
    printf 'docker compose -f infra/docker/compose.local.yml --profile e2e run --rm -T e2e-web %s %s\n' \
      "$spec" "${project_args[*]}" >"$dir/command.txt"
    compose --profile e2e run --rm -T \
      -v "$dir/playwright:/workspace/apps/web/test-results" \
      -v "$dir/report:/workspace/apps/web/playwright-report" \
      e2e-web "$spec" "${project_args[@]}" >"$dir/output.log" 2>&1
    exit_code=$?
    last_direct_end="$(date +%s)"
  else
    set -f
    words=($target)
    set +f
    printf 'scripts/%s\n' "$target" >"$dir/command.txt"
    (
      cd "$repo_root" &&
        env -u E2E_ADMIN_EMAIL -u E2E_ADMIN_PASSWORD \
          "$scripts_dir/${words[0]}" ${words[1]+"${words[@]:1}"}
    ) >"$dir/output.log" 2>&1
    exit_code=$?
  fi
  set -e
  seconds=$(($(date +%s) - started))

  # Script entries write Playwright output under test-results/; keep a copy of
  # what this entry wrote when it failed, before a later run clears it.
  if [[ "$mode" == "script" && "$exit_code" -ne 0 && -d "$host_test_results" ]]; then
    while IFS= read -r artifact; do
      relative="${artifact#"$host_test_results"/}"
      mkdir -p "$dir/artifacts/$(dirname "$relative")"
      cp -p "$artifact" "$dir/artifacts/$relative" 2>/dev/null || true
    done < <(find "$host_test_results" -type f -newer "$marker" 2>/dev/null)
  fi
  rm -f "$marker"

  # A script may have recreated containers; make sure the counts are read from
  # a healthy stack.
  ensure_stack || true
  snapshot_counts "$dir/counts-after.txt"
  comparison="$(compare_counts "$dir/counts-before.txt" "$dir/counts-after.txt")"
  residue="$(printf '%s\n' "$comparison" | sed -n 's/^residue=//p')"
  audit="$(printf '%s\n' "$comparison" | sed -n 's/^audit=//p')"
  info="$(printf '%s\n' "$comparison" | sed -n 's/^info=//p')"

  if [[ "$exit_code" -ne 0 ]]; then
    status="FAIL"
  elif [[ -n "$residue" ]]; then
    status="RESIDUE"
  else
    status="PASS"
  fi
  [[ "$status" == "PASS" ]] || any_failed=true
  {
    echo "status=$status"
    echo "exit=$exit_code"
    echo "seconds=$seconds"
    echo "residue=$residue"
    echo "audit=$audit"
    echo "info=$info"
  } >"$dir/result.txt"
  printf '   %s in %ss%s\n' "$status" "$seconds" "${residue:+ (left behind: $residue)}"
done

snapshot_counts "$run_dir/counts-end.txt"
write_summary
run_comparison="$(compare_counts "$run_dir/counts-start.txt" "$run_dir/counts-end.txt")"
run_residue="$(printf '%s\n' "$run_comparison" | sed -n 's/^residue=//p')"
run_audit="$(printf '%s\n' "$run_comparison" | sed -n 's/^audit=//p')"

echo
echo "Summary ($run_dir/summary.tsv):"
awk -F'\t' 'NR > 1 { printf "  %-42s %-7s %-12s %6s  %s\n", $1, $2, $3, $4, ($5 != "" ? "left: " $5 : "") }' \
  "$run_dir/summary.tsv"
echo "Rows and storage files, run start -> now: ${run_residue:-unchanged}"
echo "Audit/session tables (append-only, growth expected): ${run_audit:-unchanged}"

if $any_failed || [[ -n "$run_residue" ]]; then
  exit 1
fi
exit 0

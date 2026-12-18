#!/usr/bin/env bash
# Behavioural tests for scripts/run-web-e2e.sh. No Docker, browser or database is
# used: a fake `docker` records every call and answers the few queries the runner
# makes. Run from the repository root: scripts/test-run-web-e2e.sh
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
runner="$repo_root/scripts/run-web-e2e.sh"
work="$(mktemp -d "${TMPDIR:-/tmp}/web-e2e-runner-test.XXXXXX")"
trap 'rm -rf "$work"' EXIT

failures=0
pass() { printf 'ok   - %s\n' "$1"; }
fail() { printf 'FAIL - %s\n' "$1" >&2; failures=$((failures + 1)); }

fake_bin="$work/bin"
mkdir -p "$fake_bin"
cat >"$fake_bin/docker" <<'FAKE'
#!/usr/bin/env bash
# Fake docker: log the call, answer the runner's queries.
printf '%s\n' "$*" >>"$FAKE_DOCKER_LOG"
args=" $* "
case "$args" in
  *" exec -T api printenv PUBLIC_DEPLOYMENT_ENABLED "*)
    printf '%s\n' "${FAKE_API_PUBLIC:-false}"
    exit 0
    ;;
  *" exec -T nginx "*)
    exit 0
    ;;
  *" exec -T postgres "*)
    cat >/dev/null
    containers=2
    [[ -n "${FAKE_LEAK_FLAG:-}" && -e "$FAKE_LEAK_FLAG" ]] && containers=3
    printf 'import_files=1\ncontainers=%s\npallets=3\nload_jobs=4\nattendance_imports=5\nusers=6\nauth_audit_events=7\n' "$containers"
    exit 0
    ;;
  *" run "*" e2e-web "*)
    for word in $*; do
      if [[ -n "${FAKE_LEAK_SPEC:-}" && "$word" == "$FAKE_LEAK_SPEC" ]]; then
        : >"$FAKE_LEAK_FLAG"
      fi
    done
    for word in $*; do
      if [[ -n "${FAKE_FAIL_SPEC:-}" && "$word" == "$FAKE_FAIL_SPEC" ]]; then
        printf '1 failed\n'
        exit 1
      fi
    done
    printf 'E2E_ADMIN_EMAIL seen by the test process: %s\n' "${E2E_ADMIN_EMAIL:+set}"
    printf '1 passed\n'
    exit 0
    ;;
esac
exit 0
FAKE
chmod +x "$fake_bin/docker"

make_fixture() {
  # $1 = fixture dir; remaining args = spec file names to create
  local dir="$1"
  shift
  mkdir -p "$dir/e2e" "$dir/scripts" "$dir/storage/a" "$dir/results"
  : >"$dir/storage/a/file.bin"
  local spec
  for spec in "$@"; do
    : >"$dir/e2e/$spec"
  done
  cat >"$dir/scripts/fake-gate.sh" <<'GATE'
#!/usr/bin/env bash
printf 'fake gate args: %s\n' "$*"
GATE
  chmod +x "$dir/scripts/fake-gate.sh"
}

run_runner() {
  # $1 = fixture dir; remaining args = runner arguments. Sets rc, out.
  local dir="$1"
  shift
  : >"$dir/docker.log"
  set +e
  out="$(
    PATH="$fake_bin:$PATH" \
    FAKE_DOCKER_LOG="$dir/docker.log" \
    WEB_E2E_SPEC_DIR="$dir/e2e" \
    WEB_E2E_MANIFEST="$dir/e2e/manifest.tsv" \
    WEB_E2E_SCRIPTS_DIR="$dir/scripts" \
    WEB_E2E_STORAGE_DIR="$dir/storage" \
    WEB_E2E_RESULTS_DIR="$dir/results" \
    WEB_E2E_PAUSE_SECONDS=0 \
    "$runner" "$@" 2>&1
  )"
  rc=$?
  set -e
}

if [[ ! -x "$runner" ]]; then
  fail "scripts/run-web-e2e.sh exists and is executable"
  printf '%s check(s) failed\n' "$((failures + 2))" >&2
  exit 1
fi

# 1. A spec on disk that the manifest does not register stops the runner.
fx="$work/unregistered"
make_fixture "$fx" alpha.spec.ts beta.spec.ts
printf 'alpha.spec.ts\tdirect\tchromium\t\n' >"$fx/e2e/manifest.tsv"
run_runner "$fx" --check
if [[ "$rc" -eq 2 && "$out" == *"beta.spec.ts"* && "$out" == *"not registered"* ]]; then
  pass "--check rejects an unregistered spec (exit 2, names it)"
else
  fail "--check rejects an unregistered spec: rc=$rc out=$out"
fi
E2E_ADMIN_EMAIL=e2e@example.invalid E2E_ADMIN_PASSWORD=secret-not-printed \
  run_runner "$fx"
if [[ "$rc" -eq 2 && "$out" == *"beta.spec.ts"* ]] && ! grep -q ' run ' "$fx/docker.log"; then
  pass "a full run refuses to start with an unregistered spec and runs nothing"
else
  fail "full run with unregistered spec: rc=$rc out=$out"
fi
printf 'alpha.spec.ts\tdirect\tchromium\t\ngone.spec.ts\tdirect\tchromium\t\nbeta.spec.ts\tdirect\tchromium\t\n' \
  >"$fx/e2e/manifest.tsv"
run_runner "$fx" --check
if [[ "$rc" -eq 2 && "$out" == *"gone.spec.ts"* ]]; then
  pass "--check rejects a manifest entry whose spec file is missing"
else
  fail "--check missing spec file: rc=$rc out=$out"
fi
printf 'alpha.spec.ts\tmanual\t\t\nbeta.spec.ts\tdirect\tchromium\t\n' >"$fx/e2e/manifest.tsv"
run_runner "$fx" --check
if [[ "$rc" -eq 2 && "$out" == *"alpha.spec.ts"* && "$out" == *"reason"* ]]; then
  pass "--check rejects a manual entry without a reason"
else
  fail "--check manual without reason: rc=$rc out=$out"
fi

# 2. One failing spec does not stop the run; the exit code is non-zero.
fx="$work/failure"
make_fixture "$fx" alpha.spec.ts beta.spec.ts gamma.spec.ts delta.spec.ts
printf '%s\n' \
  '# comment lines and blank lines are ignored' \
  '' \
  "$(printf 'beta.spec.ts\tdirect\tchromium\t')" \
  "$(printf 'alpha.spec.ts\tdirect\tchromium,mobile-chrome\t')" \
  "$(printf 'gamma.spec.ts\tscript\tfake-gate.sh gamma.spec.ts --project=chromium\t')" \
  "$(printf 'delta.spec.ts\tmanual\t\tneeds a real device')" \
  >"$fx/e2e/manifest.tsv"
E2E_ADMIN_EMAIL=e2e@example.invalid E2E_ADMIN_PASSWORD=secret-not-printed FAKE_FAIL_SPEC=beta.spec.ts \
  run_runner "$fx" --run-id t1
summary="$fx/results/t1/summary.tsv"
if [[ "$rc" -ne 0 ]]; then
  pass "a failing spec makes the exit code non-zero (rc=$rc)"
else
  fail "failing spec exit code: rc=$rc out=$out"
fi
if [[ -f "$summary" ]] &&
  grep -q $'^beta.spec.ts\tdirect\tFAIL' "$summary" &&
  grep -q $'^alpha.spec.ts\tdirect\tPASS' "$summary" &&
  grep -q $'^gamma.spec.ts\tscript\tPASS' "$summary" &&
  grep -q $'^delta.spec.ts\tmanual\tNOT_RUN' "$summary"; then
  pass "the run continues after a failure and the summary lists every spec"
else
  fail "summary after failure: $(cat "$summary" 2>/dev/null) out=$out"
fi
if grep -q -- '--project=chromium --project=mobile-chrome' "$fx/docker.log" &&
  grep -q 'beta.spec.ts --project=chromium' "$fx/docker.log"; then
  pass "direct entries run only the projects listed for them"
else
  fail "project selection: $(cat "$fx/docker.log")"
fi
if [[ -s "$fx/results/t1/beta/output.log" && -s "$fx/results/t1/alpha/output.log" &&
  -s "$fx/results/t1/gamma/output.log" ]] &&
  grep -q 'fake gate args: gamma.spec.ts --project=chromium' "$fx/results/t1/gamma/output.log" &&
  grep -q 'beta/playwright:/workspace/apps/web/test-results' "$fx/docker.log" &&
  grep -q 'alpha/playwright:/workspace/apps/web/test-results' "$fx/docker.log"; then
  pass "each spec keeps its own log and Playwright output directory"
else
  fail "per-spec result directories: $(ls -R "$fx/results/t1" 2>&1)"
fi
if ! grep -rq 'secret-not-printed' "$fx/results" && [[ "$out" != *secret-not-printed* ]] &&
  ! grep -q 'secret-not-printed' "$fx/docker.log"; then
  pass "the password is not printed, passed on a command line or written to a file"
else
  fail "password leaked"
fi

# Resume: a second call with the same run id skips the finished specs.
E2E_ADMIN_EMAIL=e2e@example.invalid E2E_ADMIN_PASSWORD=secret-not-printed \
  run_runner "$fx" --run-id t1
if ! grep -q ' run ' "$fx/docker.log" && [[ "$out" == *"already finished"* ]]; then
  pass "--run-id resumes a run without repeating finished specs"
else
  fail "resume: $(cat "$fx/docker.log") out=$out"
fi

# --direct-only skips script entries; a named spec runs alone.
E2E_ADMIN_EMAIL=e2e@example.invalid E2E_ADMIN_PASSWORD=secret-not-printed \
  run_runner "$fx" --direct-only --run-id t2
if [[ "$rc" -eq 0 ]] && grep -q 'alpha.spec.ts' "$fx/docker.log" &&
  ! [[ -e "$fx/results/t2/gamma/output.log" ]]; then
  pass "--direct-only runs only direct entries"
else
  fail "--direct-only: rc=$rc $(cat "$fx/docker.log") out=$out"
fi
E2E_ADMIN_EMAIL=e2e@example.invalid E2E_ADMIN_PASSWORD=secret-not-printed \
  run_runner "$fx" --run-id t3 gamma
if [[ "$rc" -eq 0 && -s "$fx/results/t3/gamma/output.log" && ! -e "$fx/results/t3/alpha" ]]; then
  pass "naming a spec runs only that spec"
else
  fail "named spec: rc=$rc out=$out"
fi
E2E_ADMIN_EMAIL='' E2E_ADMIN_PASSWORD='' run_runner "$fx" --run-id t4 alpha
if [[ "$rc" -eq 2 && "$out" == *"E2E_ADMIN_EMAIL"* ]] && ! grep -q ' run ' "$fx/docker.log"; then
  pass "direct specs require the admin credentials from the environment"
else
  fail "missing credentials: rc=$rc out=$out"
fi

# A spec that passes but leaves a row behind is reported as RESIDUE.
FAKE_LEAK_SPEC=alpha.spec.ts FAKE_LEAK_FLAG="$fx/leak.flag" \
E2E_ADMIN_EMAIL=e2e@example.invalid E2E_ADMIN_PASSWORD=secret-not-printed \
  run_runner "$fx" --run-id t5 alpha beta
if [[ "$rc" -eq 1 ]] &&
  grep -q $'^alpha.spec.ts\tdirect\tRESIDUE\t[0-9]*\tcontainers:+1' "$fx/results/t5/summary.tsv" &&
  grep -q $'^beta.spec.ts\tdirect\tPASS' "$fx/results/t5/summary.tsv" &&
  [[ "$out" == *"run start -> now: containers:+1"* ]]; then
  pass "a passing spec that leaves rows behind is RESIDUE and fails the run"
else
  fail "residue detection: rc=$rc $(cat "$fx/results/t5/summary.tsv" 2>/dev/null) out=$out"
fi

# 3. Public mode is refused before anything runs.
fx="$work/public"
make_fixture "$fx" alpha.spec.ts
printf 'alpha.spec.ts\tdirect\tchromium\t\n' >"$fx/e2e/manifest.tsv"
PUBLIC_DEPLOYMENT_ENABLED=true E2E_ADMIN_EMAIL=e2e@example.invalid E2E_ADMIN_PASSWORD=x \
  run_runner "$fx"
if [[ "$rc" -eq 4 && "$out" == *"PUBLIC_DEPLOYMENT_ENABLED"* && ! -s "$fx/docker.log" ]]; then
  pass "PUBLIC_DEPLOYMENT_ENABLED=true in the environment is refused (exit 4, no docker call)"
else
  fail "public env refusal: rc=$rc out=$out calls=$(cat "$fx/docker.log")"
fi
FAKE_API_PUBLIC=true E2E_ADMIN_EMAIL=e2e@example.invalid E2E_ADMIN_PASSWORD=x \
  run_runner "$fx"
if [[ "$rc" -eq 4 && "$out" == *"PUBLIC_DEPLOYMENT_ENABLED"* ]] && ! grep -q ' run ' "$fx/docker.log"; then
  pass "a running api with PUBLIC_DEPLOYMENT_ENABLED=true is refused (exit 4, nothing run)"
else
  fail "public api refusal: rc=$rc out=$out calls=$(cat "$fx/docker.log")"
fi

if [[ "$failures" -ne 0 ]]; then
  printf '%s check(s) failed\n' "$failures" >&2
  exit 1
fi
printf 'All run-web-e2e.sh checks passed.\n'

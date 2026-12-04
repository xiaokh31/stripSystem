#!/usr/bin/env bash
# PUBLIC-DEPLOY-06: ARM64 image and document artifact parity gate.
#
# One script for the Intel Mac (arm64 through QEMU) and the OCI A1 VM (arm64
# native, amd64 through QEMU/binfmt). It only uses Docker/buildx and Git-tracked
# inputs, so it runs unchanged on a clean checkout:
#
#   1. confirms every base/third-party image provides linux/arm64 (and amd64);
#   2. builds api, worker-python and web for both platforms from the same
#      Dockerfiles (buildx, frozen lockfiles, DOCKER-CACHE-01 layers);
#   3. architecture checks: image platform, `uname -m` in a running container,
#      and an ELF scan proving no foreign-architecture binary was mixed in;
#   4. starts the full stack from arm64 images (compose.arm64-smoke.yml) and
#      waits for every health check;
#   5. generates the same artifacts on both platforms in the api image (the
#      production generator) and the worker image, then compares them;
#   6. negative self-tests: a changed report cell, a non-150x100 label page and
#      a changed QR payload must each fail with their stable code.
#
# Usage: scripts/verify-arm64-artifact-parity.sh [--skip-build] [--skip-smoke]
#        [--skip-self-test]
# Environment:
#   PARITY_EVIDENCE_DIR     evidence output (default test-results/public-deploy-06)
#   PARITY_REGISTRY_MIRROR  optional Docker Hub mirror (e.g. mirror.gcr.io) used
#                           only when a base image platform is missing locally and
#                           docker.io is unreachable; pulls are by digest, so the
#                           content is identical to Docker Hub.
# Stable failure codes are printed as `<CODE>: <detail>`; the last line is
# ARM64_PARITY_GATE=PASS|FAIL.
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DOCKER_DIR="$ROOT_DIR/infra/docker"
EVIDENCE_DIR="${PARITY_EVIDENCE_DIR:-$ROOT_DIR/test-results/public-deploy-06}"
INSPECTOR_IMAGE="bestar_artifact_parity_inspector:local"
# 2026-12-04T00:00:00Z: makes WeasyPrint/fontTools PDF output byte-reproducible.
SOURCE_DATE_EPOCH_VALUE=1796342400
PLATFORMS=(linux/amd64 linux/arm64)
BUILD_SERVICES=(api worker-python web)
GENERATOR_SERVICES=(api worker-python)
THIRD_PARTY_IMAGES=(
  "node:22.23.5-bookworm-slim"
  "ghcr.io/astral-sh/uv:python3.12-bookworm-slim"
  "postgres:17-alpine"
  "redis:7-alpine"
  "nginx:1.27-alpine"
  "debian:bookworm-slim"
  "cloudflare/cloudflared:2026.7.2@sha256:4f6655284ab3d252b7f28fedb19fe6c8fc82ee5b1295c20ac74d475e5398a52d"
)
SMOKE_COMPOSE=(docker compose -f "$DOCKER_DIR/compose.local.yml" -f "$DOCKER_DIR/compose.arm64-smoke.yml")

SKIP_BUILD=0
SKIP_SMOKE=0
SKIP_SELF_TEST=0
for argument in "$@"; do
  case "$argument" in
    --skip-build) SKIP_BUILD=1 ;;
    --skip-smoke) SKIP_SMOKE=1 ;;
    --skip-self-test) SKIP_SELF_TEST=1 ;;
    *) echo "Usage: $0 [--skip-build] [--skip-smoke] [--skip-self-test]" >&2; exit 2 ;;
  esac
done

mkdir -p "$EVIDENCE_DIR"
SUMMARY="$EVIDENCE_DIR/summary.tsv"
: >"$SUMMARY"

record() { printf '%s\t%s\t%s\n' "$1" "$2" "$3" >>"$SUMMARY"; }
fail() {
  echo "$1: $2" >&2
  record "$1" FAIL "$2"
  echo "ARM64_PARITY_GATE=FAIL"
  exit 1
}
pass() {
  echo "PASS: $1"
  record "$1" PASS "${2:-}"
}
image_tag() { echo "bestar_${1//-/_}_parity:${2//\//-}"; }
machine_of() { case "$1" in linux/amd64) echo x86_64 ;; linux/arm64) echo aarch64 ;; esac; }
arch_of() { echo "${1#linux/}"; }

# --- 1. base images ---------------------------------------------------------
ensure_platform_image() {
  local reference="$1" platform="$2"
  if docker image inspect --platform "$platform" "$reference" >/dev/null 2>&1; then
    return 0
  fi
  if docker pull -q --platform "$platform" "$reference" >/dev/null 2>&1; then
    return 0
  fi
  if [[ -n "${PARITY_REGISTRY_MIRROR:-}" ]]; then
    local repository="${reference%%[:@]*}" digest
    [[ "$repository" == */* ]] || repository="library/$repository"
    if [[ "$reference" == *@sha256:* ]]; then
      digest="${reference##*@}"
    else
      # Resolve the tag through the mirror, then pull that exact index digest.
      digest="$(docker buildx imagetools inspect "$PARITY_REGISTRY_MIRROR/$repository:${reference##*:}" 2>/dev/null |
        awk '/^Digest:/ {print $2; exit}')"
      if docker image inspect "$reference" >/dev/null 2>&1; then
        local known
        known="$(docker image inspect -f '{{.Id}}' "$reference")"
        [[ "$known" == "$digest" ]] || digest="$known"
      fi
    fi
    if [[ -n "$digest" ]] &&
      docker pull -q --platform "$platform" "$PARITY_REGISTRY_MIRROR/$repository@$digest" >/dev/null 2>&1; then
      [[ "$reference" == *@sha256:* ]] || docker tag "$PARITY_REGISTRY_MIRROR/$repository@$digest" "$reference"
      docker image inspect --platform "$platform" "$reference" >/dev/null 2>&1 && return 0
    fi
  fi
  return 1
}

check_base_images() {
  local evidence="$EVIDENCE_DIR/base-images.tsv"
  printf 'image\tindexDigest\tplatform\tarchitecture\n' >"$evidence"
  for reference in "${THIRD_PARTY_IMAGES[@]}"; do
    for platform in "${PLATFORMS[@]}"; do
      ensure_platform_image "$reference" "$platform" ||
        fail PARITY_BASE_IMAGE_UNAVAILABLE "$reference has no usable $platform variant (set PARITY_REGISTRY_MIRROR if docker.io is blocked)"
      local architecture
      architecture="$(docker image inspect --platform "$platform" -f '{{.Architecture}}' "$reference")"
      [[ "$architecture" == "$(arch_of "$platform")" ]] ||
        fail PARITY_BASE_IMAGE_UNAVAILABLE "$reference $platform resolved to $architecture"
      printf '%s\t%s\t%s\t%s\n' "$reference" "$(docker image inspect -f '{{.Id}}' "$reference")" \
        "$platform" "$architecture" >>"$evidence"
    done
  done
  pass "base images provide linux/amd64 and linux/arm64" "$evidence"
}

check_platform_execution() {
  for platform in "${PLATFORMS[@]}"; do
    local machine
    machine="$(docker run --rm --platform "$platform" debian:bookworm-slim uname -m 2>/dev/null || true)"
    [[ "$machine" == "$(machine_of "$platform")" ]] ||
      fail PARITY_PLATFORM_UNAVAILABLE "$platform cannot execute (got '$machine'); install QEMU binfmt for the non-native platform"
  done
  pass "both platforms execute on this host" "host=$(uname -m)"
}

# --- 2. builds --------------------------------------------------------------
build_images() {
  local timings="$EVIDENCE_DIR/build-seconds.tsv"
  printf 'service\tplatform\tseconds\n' >"$timings"
  for platform in "${PLATFORMS[@]}"; do
    for service in "${BUILD_SERVICES[@]}"; do
      local started=$SECONDS tag
      tag="$(image_tag "$service" "$platform")"
      if ! docker buildx build --platform "$platform" --provenance=false \
        -f "$DOCKER_DIR/$service.Dockerfile" -t "$tag" --load "$ROOT_DIR" \
        >"$EVIDENCE_DIR/build-$service-$(arch_of "$platform").log" 2>&1; then
        fail PARITY_IMAGE_BUILD_FAILED "$service $platform (see build-$service-$(arch_of "$platform").log)"
      fi
      printf '%s\t%s\t%s\n' "$service" "$platform" "$((SECONDS - started))" >>"$timings"
    done
  done
  pass "api, worker-python and web built for both platforms" "$timings"
}

build_inspector() {
  docker build -q -f "$DOCKER_DIR/artifact-parity-inspector.Dockerfile" -t "$INSPECTOR_IMAGE" "$ROOT_DIR" >/dev/null ||
    fail PARITY_IMAGE_BUILD_FAILED "artifact parity inspector"
}

inspector() {
  docker run --rm -i -v "$ROOT_DIR/scripts:/parity/scripts:ro" -v "$EVIDENCE_DIR:/parity/evidence" "$@"
}

# --- 3. architecture checks -------------------------------------------------
check_architectures() {
  local evidence="$EVIDENCE_DIR/architecture.tsv"
  printf 'service\tplatform\timageId\timagePlatform\tunameM\telfScan\n' >"$evidence"
  for platform in "${PLATFORMS[@]}"; do
    local machine
    machine="$(machine_of "$platform")"
    for service in "${BUILD_SERVICES[@]}"; do
      local tag image_platform uname_m container scan
      tag="$(image_tag "$service" "$platform")"
      image_platform="$(docker image inspect -f '{{.Os}}/{{.Architecture}}' "$tag")"
      [[ "$image_platform" == "$platform" ]] ||
        fail PARITY_IMAGE_PLATFORM_MISMATCH "$tag is $image_platform, expected $platform"
      uname_m="$(docker run --rm --platform "$platform" --entrypoint uname "$tag" -m)"
      [[ "$uname_m" == "$machine" ]] ||
        fail PARITY_ARCH_UNAME_MISMATCH "$tag runs as $uname_m, expected $machine"
      container="$(docker create --platform "$platform" "$tag")"
      if ! scan="$(docker export "$container" | inspector --entrypoint python3 "$INSPECTOR_IMAGE" \
        -I /parity/scripts/arm64-parity/elf_arch_scan.py "$machine")"; then
        docker rm "$container" >/dev/null
        fail PARITY_FOREIGN_ELF "$tag: $scan"
      fi
      docker rm "$container" >/dev/null
      printf '%s\t%s\t%s\t%s\t%s\t%s\n' "$service" "$platform" "$(docker image inspect -f '{{.Id}}' "$tag")" \
        "$image_platform" "$uname_m" "$scan" >>"$evidence"
    done
  done
  pass "image platform, uname -m and ELF scan match on both platforms" "$evidence"
}

# --- 4. arm64 smoke ---------------------------------------------------------
run_arm64_smoke() {
  local started=$SECONDS
  case "$(docker info -f '{{.Architecture}}')" in
    aarch64 | arm64) export ARM64_SMOKE_REDIS_ARGS="" ;;
    # QEMU user-mode makes Redis' ARM64-COW-BUG kernel probe a false positive.
    *) export ARM64_SMOKE_REDIS_ARGS="--ignore-warnings ARM64-COW-BUG" ;;
  esac
  record "arm64 smoke redis args" INFO "${ARM64_SMOKE_REDIS_ARGS:-none}"
  smoke_down
  trap smoke_down EXIT
  if ! "${SMOKE_COMPOSE[@]}" up -d --no-build --wait --wait-timeout 1200 \
    postgres redis api web worker-python nginx >"$EVIDENCE_DIR/arm64-smoke-up.log" 2>&1; then
    "${SMOKE_COMPOSE[@]}" logs --no-color --tail 80 >"$EVIDENCE_DIR/arm64-smoke-logs.txt" 2>&1 || true
    fail PARITY_ARM64_SMOKE_UNHEALTHY "stack did not become healthy (see arm64-smoke-logs.txt)"
  fi
  local startup=$((SECONDS - started))
  "${SMOKE_COMPOSE[@]}" ps --format '{{.Service}}\t{{.Status}}' >"$EVIDENCE_DIR/arm64-smoke-ps.tsv"
  for service in postgres redis api web worker-python nginx; do
    local machine
    machine="$("${SMOKE_COMPOSE[@]}" exec -T "$service" uname -m | tr -d '\r')"
    [[ "$machine" == aarch64 ]] || fail PARITY_ARCH_UNAME_MISMATCH "smoke $service runs as $machine"
    printf '%s\tuname -m=%s\n' "$service" "$machine" >>"$EVIDENCE_DIR/arm64-smoke-ps.tsv"
  done
  "${SMOKE_COMPOSE[@]}" exec -T nginx wget -qO- http://127.0.0.1/api/health >"$EVIDENCE_DIR/arm64-smoke-health.json" ||
    fail PARITY_ARM64_SMOKE_UNHEALTHY "nginx -> api health failed"
  "${SMOKE_COMPOSE[@]}" exec -T nginx wget -qO /dev/null http://127.0.0.1/ ||
    fail PARITY_ARM64_SMOKE_UNHEALTHY "nginx -> web page failed"
  docker stats --no-stream --format '{{.Name}}\t{{.MemUsage}}\t{{.CPUPerc}}' \
    $("${SMOKE_COMPOSE[@]}" ps -q) >"$EVIDENCE_DIR/arm64-smoke-idle-stats.tsv"
  smoke_down
  trap - EXIT
  pass "arm64 stack healthy through nginx" "startupSeconds=$startup"
}

# Tmpfs only: `down` removes everything; never `down -v`.
smoke_down() { "${SMOKE_COMPOSE[@]}" down --remove-orphans >/dev/null 2>&1 || true; }

# --- 5. generation and comparison --------------------------------------------
generate() {
  local service="$1" platform="$2" output="$3"
  shift 3
  local tag
  tag="$(image_tag "$service" "$platform")"
  rm -rf "$EVIDENCE_DIR/$output"
  mkdir -p "$EVIDENCE_DIR/$output"
  docker run --rm --platform "$platform" --entrypoint /workspace/apps/worker-python/.venv/bin/python \
    -e SOURCE_DATE_EPOCH="$SOURCE_DATE_EPOCH_VALUE" -e TZ=America/Edmonton -e OPERATIONAL_TIME_ZONE=America/Edmonton \
    -v "$ROOT_DIR/scripts/arm64-parity:/parity/bin:ro" -v "$EVIDENCE_DIR/input:/parity/input:ro" \
    -v "$EVIDENCE_DIR/$output:/parity/out" "$tag" \
    -I /parity/bin/generate_artifacts.py generate --input /parity/input --output /parity/out "$@" \
    >"$EVIDENCE_DIR/$output.generate.log" 2>&1 ||
    fail PARITY_GENERATION_FAILED "$service $platform (see $output.generate.log)"
}

compare() {
  local baseline="$1" baseline_machine="$2" candidate="$3" candidate_machine="$4" result="$5"
  inspector "$INSPECTOR_IMAGE" --baseline "/parity/evidence/$baseline" --baseline-machine "$baseline_machine" \
    --candidate "/parity/evidence/$candidate" --candidate-machine "$candidate_machine" \
    --result "/parity/evidence/$result" >"$EVIDENCE_DIR/${result%.json}.log" 2>&1
}

run_parity() {
  rm -rf "$EVIDENCE_DIR/input"
  mkdir -p "$EVIDENCE_DIR/input"
  docker run --rm --platform linux/amd64 --entrypoint /workspace/apps/worker-python/.venv/bin/python \
    -v "$ROOT_DIR/scripts/arm64-parity:/parity/bin:ro" -v "$EVIDENCE_DIR/input:/parity/input" \
    "$(image_tag worker-python linux/amd64)" -I /parity/bin/generate_artifacts.py inputs --output /parity/input \
    >"$EVIDENCE_DIR/input.log" 2>&1 || fail PARITY_GENERATION_FAILED "synthetic inputs"

  local metrics="$EVIDENCE_DIR/generation-metrics.tsv"
  printf 'service\tplatform\twallSeconds\tgenerationSeconds\tpeakRssKiB\n' >"$metrics"
  for service in "${GENERATOR_SERVICES[@]}"; do
    for platform in "${PLATFORMS[@]}"; do
      local output="artifacts/$service/$(arch_of "$platform")" started=$SECONDS
      generate "$service" "$platform" "$output"
      local values
      values="$(inspector --entrypoint python3 "$INSPECTOR_IMAGE" -I -c \
        'import json,sys;m=json.load(open(sys.argv[1]));print(m["generationSeconds"],m["peakRssKiB"],sep="\t")' \
        "/parity/evidence/$output/metrics.json")"
      printf '%s\t%s\t%s\t%s\n' "$service" "$platform" "$((SECONDS - started))" "$values" >>"$metrics"
    done
    if ! compare "artifacts/$service/amd64" x86_64 "artifacts/$service/arm64" aarch64 "parity-$service.json"; then
      cat "$EVIDENCE_DIR/parity-$service.log" >&2
      local code
      code="$(grep -o '^PARITY_[A-Z_]*' "$EVIDENCE_DIR/parity-$service.log" | head -1)"
      fail "${code:-PARITY_COMPARISON_FAILED}" \
        "$service amd64 vs arm64 (see parity-$service.json)"
    fi
    pass "$service artifacts identical on amd64 and arm64" "parity-$service.json"
  done
}

# --- 6. negative self-tests --------------------------------------------------
expect_failure() {
  local name="$1" expected_code="$2" candidate="$3" candidate_machine="$4"
  if compare artifacts/worker-python/amd64 x86_64 "$candidate" "$candidate_machine" "self-test-$name.json"; then
    fail PARITY_SELF_TEST_FAILED "$name: comparison passed but must fail with $expected_code"
  fi
  grep -q "\"$expected_code\"" "$EVIDENCE_DIR/self-test-$name.json" ||
    fail PARITY_SELF_TEST_FAILED "$name: expected $expected_code, got $(grep -o '^PARITY_[A-Z_]*' "$EVIDENCE_DIR/self-test-$name.log" | sort -u | tr '\n' ' ')"
  pass "self-test $name fails with $expected_code"
}

run_self_tests() {
  local tampered="$EVIDENCE_DIR/self-test"
  rm -rf "$tampered"
  mkdir -p "$tampered"
  for mode in cell page-size; do
    cp -R "$EVIDENCE_DIR/artifacts/worker-python/arm64" "$tampered/$mode"
    inspector --entrypoint python3 "$INSPECTOR_IMAGE" -I /parity/scripts/arm64-parity/tamper_artifact.py \
      "$mode" "/parity/evidence/self-test/$mode" || fail PARITY_SELF_TEST_FAILED "could not tamper $mode"
  done
  expect_failure cell PARITY_REPORT_XLSX_MISMATCH self-test/cell aarch64
  expect_failure page-size PARITY_LABEL_PAGE_SIZE_INVALID self-test/page-size aarch64
  generate worker-python linux/amd64 self-test/qr-payload --tamper-qr-image
  expect_failure qr-payload PARITY_LABEL_QR_PAYLOAD_MISMATCH self-test/qr-payload x86_64
  # The architecture guard itself: an amd64 run presented as arm64 must fail.
  expect_failure wrong-architecture PARITY_ARCH_MISMATCH artifacts/worker-python/amd64 aarch64
}

check_platform_execution
check_base_images
if [[ "$SKIP_BUILD" -eq 0 ]]; then
  build_images
fi
build_inspector
check_architectures
if [[ "$SKIP_SMOKE" -eq 0 ]]; then
  run_arm64_smoke
fi
run_parity
if [[ "$SKIP_SELF_TEST" -eq 0 ]]; then
  run_self_tests
fi
echo "Evidence: $EVIDENCE_DIR"
echo "ARM64_PARITY_GATE=PASS"

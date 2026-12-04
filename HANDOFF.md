# Bestar Agent Handoff

> 新会话必须先读 `AGENTS.md` 和本文件，再核对当前 Task、任务索引、完成度报告与 `git status`。本文件用于交接，不替代验收证据。

## 交接元数据

- Generated at: `2026-12-05T00:30:00Z`
- Source: `claude-code /bestar-task PUBLIC-DEPLOY-06`
- Active Task: `prompts/tasks/PUBLIC-DEPLOY-06ARM64 Image and Document Artifact Parity.md` — `DONE`.
- Next Task file: `prompts/tasks/PUBLIC-DEPLOY-07Linux Cloud Host Operations and Off-Provider Backup.md` (`OPEN`, not started).
- Parallel items: permanent-MDT fix stays `CODE_COMPLETE_EXTERNAL_VERIFICATION_PENDING` only for "build with the pinned
  Node base" — now satisfied locally (node:22.23.5 pulled by digest from mirror.gcr.io and built); `PUBLIC-DEPLOY-04` stays
  `CODE_COMPLETE_EXTERNAL_VERIFICATION_PENDING` (Published Route → `http://nginx:8080`).
- Session: `not supervised`. Git HEAD `8e28e15`; everything is uncommitted (05 + planning + MDT + 06); the user commits personally.

## 现在在做什么

Nothing active. 06 is closed: `scripts/verify-arm64-artifact-parity.sh` → `ARM64_PARITY_GATE=PASS`.

## 已完成（本会话）

- Same Dockerfiles build `linux/amd64` + `linux/arm64` with buildx; no Dockerfile changed. All base/third-party images have
  arm64 (index digests in the report). ELF scan: 0 foreign binaries in all 6 images; `uname -m` checked.
- arm64 full stack (`infra/docker/compose.arm64-smoke.yml`, tmpfs, no host ports) healthy through nginx.
- Parity in api image (production generator) and worker image: report xlsx, label/calibration PDF (150×100 mm, QR 25 mm, CJK
  payload decode), wage BIFF, HTML report, parsed JSON, pallet plan — zero differences, PDF/BIFF bytes identical.
  4 negative self-tests fail with their codes.
- User decision: track de-identified report template `apps/worker-python/templates/report/unloading-report-en-v1.xlsx`
  (only docProps author fields blanked, sha `aefa3309…`). Production `REPORT_TEMPLATE_PATH` NOT changed.

### Changed files

New: `scripts/verify-arm64-artifact-parity.sh`, `scripts/arm64-parity/{generate_artifacts,compare_artifacts,elf_arch_scan,tamper_artifact}.py`,
`infra/docker/artifact-parity-inspector.Dockerfile`, `infra/docker/compose.arm64-smoke.yml`,
`apps/worker-python/templates/report/unloading-report-en-v1.xlsx`, `apps/worker-python/tests/unit/test_tracked_report_template.py`,
`docs/reports/public-deploy-06-arm64-artifact-parity.md`.
Edited: `.gitignore` (report whitelist), the 06 Task file, Task index, `docs/reports/project-completion-status.html`, `HANDOFF.md`.

### Tests actually run

- Full gate `PARITY_REGISTRY_MIRROR=mirror.gcr.io scripts/verify-arm64-artifact-parity.sh` → PASS (941 s); a later
  `--skip-build --skip-smoke` rerun after recording native library versions (see report).
- amd64 (rebuilt `api web worker-python`): worker pytest 254 passed, api unit 441/441, web 290/290,
  `verify-docker-cache-contract.sh` PASS, `healthcheck.sh` PASS, ruff clean for new Python.
- Not run: API e2e, Playwright e2e (no app code changed).

## 卡在哪里

- Remaining implementation: none. Blockers: none.
- Handed on (not 06 scope): cloud host needs the report template (clean checkout has no `samples/templates/`) → 07/10;
  native A1 gate run, real timings, Redis without the QEMU-only `ARM64-COW-BUG` override → 10.

## 下一步

- `/bestar-task PUBLIC-DEPLOY-07` in a fresh session.

## 不要再踩的坑

- Docker Hub is TLS-intercepted from this Mac: use `PARITY_REGISTRY_MIRROR=mirror.gcr.io` (pulls by index digest, same content);
  do not edit Dockerfiles or base tags to work around it.
- `--ignore-warnings ARM64-COW-BUG` is a QEMU false-positive workaround in the smoke overlay only; never add it to cloud compose.
- Parity outputs are bind mounts: generator must empty, not remove, `/parity/out`. Keep `SOURCE_DATE_EPOCH` or PDFs differ per run.
- The report writes the container number as an inline string in `sheet1.xml` (not sharedStrings).
- Smoke stack uses tmpfs: tear down with `down`, never `down -v`. Never `down -v` any project.
- Earlier pitfalls still apply: cloud start needs `--env-file .env` + local/tunnel/cloud files; never `compose.public.yml` on cloud;
  do not "fix" UTC-6 back to MST; format business time only through the operational-time helpers; no secrets/real data in handoff.

## 权威参考

- `docs/reports/public-deploy-06-arm64-artifact-parity.md`, `docs/reports/public-deploy-05-cloud-compose-verification.md`
- `prompts/tasks/PUBLIC-DEPLOY-07…10` Task files, `prompts/tasks/OPEN-FUNCTIONS-20260707Task Index.md`,
  `docs/reports/project-completion-status.html`, `docs/product/07-free-cloud-deployment-plan.md`

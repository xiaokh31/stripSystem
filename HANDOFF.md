# Bestar Agent Handoff

> 新会话必须先读 `AGENTS.md` 和本文件，再核对当前 Task、任务索引、完成度报告与 `git status`。本文件用于交接，不替代验收证据。

## 交接元数据

- Generated at: `2026-12-09T01:30:00Z`
- Source: `claude-code /bestar-task PUBLIC-DEPLOY-10`
- Active Task: `prompts/tasks/PUBLIC-DEPLOY-10OCI Provisioning Rehearsal and Cutover Exit Gate.md` — `CODE_COMPLETE_EXTERNAL_VERIFICATION_PENDING`.
- Next Task file: none for development. The OCI line has no repository work left; the next step is external (operators).
- Parallel items: `PUBLIC-DEPLOY-04` stays `CODE_COMPLETE_EXTERNAL_VERIFICATION_PENDING` (Published Route → `http://nginx:8080`, an external prerequisite of the cutover).
- Session: `not supervised`. Git HEAD `9ed8cbc`; all 09 and 10 work is uncommitted; the user commits personally.
- Current only writer: the office Windows host. The cloud has accepted no business writes.

## 现在在做什么

Nothing active. 10 part 1 (repository work) is complete; part 2 (external gates 1–9) has not started.

## 已完成（本会话）

- New Chinese operator runbook `docs/runbooks/cloud-oci-deployment.md`: OCI provisioning checklist (personal account MFA and
  recovery, Canadian home region, Always Free labels, A1 2 OCPU / 8 GB, Ubuntu 24.04 arm64, boot 50 GB + data ~100 GB +
  50 GB rehearsal volume, no inbound rules, Bastion), account owner handover, VM init, cloud startup troubleshooting, Access,
  rehearsal matrix R1–R15, 72 h / 7-day observation, day-before config switch, cutover via the 08 checklist, rollback,
  30-day window, daily ops, fallback to Windows.
- External gate record `docs/reports/public-deploy-10-cloud-cutover-verification.md` (empty rows; §3 holds the contract results).
- Pointers: Route B in `public-access-and-free-cloud-deployment.md`, `deploy-linux.md`, `production-startup-troubleshooting.md`,
  `cloud-host-operations.md`. `.gitignore` whitelists both new docs.
- Status sync: Task 10 file, Task Index, completion report, ADR 0005 ("cutover procedure ready, not cut over"), Task 03 note.

### Tests actually run (dev Mac, one at a time)

- `test-cloud-compose-contract` PASS; `test-cloudflare-tunnel-contract` PASS; `test-cloud-operations-contract` PASS (98);
  `test-cloud-migration-contract` PASS (108); `run-public-deploy-05-cloud-profile` PASS; `run-public-deploy-09-access-emulator`
  PASS (8/8, 18 LOADED, 0 duplicates); `verify-arm64-artifact-parity` `ARM64_PARITY_GATE=PASS` (2378 s, mirror.gcr.io);
  `healthcheck.sh` passed; `git diff --check` clean.
- Not run: API/Web/Worker unit suites (no code changed in this Task).

## 卡在哪里

- Remaining implementation: none. Blockers: none for the repository.
- External (operators, in order): 1 written privacy approval; 2 OCI provisioning; 3 VM-native parity + CPU/memory;
  4 real off-site backup + restore drill + alert delivery; 5 rehearsal R1–R15 (print, real scan devices through Access,
  offline/expiry, hotspot, reboot, Windows dry-run, timings); 6 72 h + 7-day memory observation; 7 cutover;
  8 post-cutover acceptance; 9 30-day rollback window.
- After cutover and product confirmation only: mark 04's Windows-LAN-only gates "no longer applicable", close/move 02
  Access/MFA gates, set the ADR 0005 writer date, change P5-PILOT-01 target host to the cloud VM.

## 下一步

- Operators follow `docs/runbooks/cloud-oci-deployment.md`; an agent session only records their redacted evidence in the
  10 report and re-evaluates the terminal state. Do not re-run development for 05–10.

## 不要再踩的坑

- Rehearsal must not use the production tunnel token while Windows still serves it: use a separate rehearsal tunnel/hostname.
- Rehearsal must not use the production data volume: `target-preflight` refuses any non-empty target.
- Before putting the production token on the VM, disable `bestar-cloud.service` and timers; a reboot would start `cloudflared`.
- Re-generate the systemd units after changing `BESTAR_DATA_ROOT` (`RequiresMountsFor=` is baked in).
- The ARM64 parity run takes ~40 min on this Intel Mac under QEMU; the other contracts ~30 min together. Run them one at a time.
- Earlier pitfalls still apply: never `down -v`; Docker Hub via `mirror.gcr.io`; do not "fix" UTC-6 back to MST.

## 权威参考

- `docs/runbooks/cloud-oci-deployment.md`, `docs/reports/public-deploy-10-cloud-cutover-verification.md`,
  `docs/runbooks/cloud-host-operations.md`, `docs/runbooks/cloud-migration-cutover.md`
- `prompts/tasks/PUBLIC-DEPLOY-10…`, `prompts/tasks/OPEN-FUNCTIONS-20260707Task Index.md`,
  `docs/reports/project-completion-status.html`, `docs/product/07-free-cloud-deployment-plan.md`, ADR 0005

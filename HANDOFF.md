# Bestar Agent Handoff

> 新会话必须先读 `AGENTS.md` 和本文件，再核对当前 Task、任务索引、完成度报告与 `git status`。本文件用于交接，不替代验收证据。

## 交接元数据

- Generated at: `2026-12-09T22:00:00Z`
- Source: `claude-code docs session (new Windows production host runbook)`
- Active route: **Route A**. The owner is deploying a **new** Windows production host (i5-1135G7 / 16GB / 954GB)
  with Docker Desktop on WSL 2. Old data is **not** migrated; the new host starts with an empty database. Once the new
  host is connected, it is the only writer. The old host must be stopped, and its Tunnel token refreshed, before then.
- Next action (external, operators): set up the new host by following `docs/runbooks/fresh-windows-production-host.md`.
  After that come the `PUBLIC-DEPLOY-04` and `PUBLIC-DEPLOY-02` field gates, now on the new host.
- No development Task is due. `POD-00` needs business samples first. OCI line unchanged (`PUBLIC-DEPLOY-10` `ON_HOLD`).
- Session: `not supervised`.
- Git HEAD: `d6aa44d`. The working tree was clean at the start; this session's doc edits are uncommitted.

## 现在在做什么

Nothing is in implementation. The owner is installing the new host. This session answered "WSL 2 vs Docker VMM":
use WSL 2, because VMM is macOS-only. It also wrote the from-scratch runbook and fixed the beginner guide.

## 已完成（本会话，仅文档）

- New `docs/runbooks/fresh-windows-production-host.md` (zh), with `.gitignore` whitelist line:
  - Steps 0–3: install WSL 2, Docker Desktop, Git Bash and jq; clone; copy the report templates before the first build.
  - Steps 4–5: LAN baseline with `--env-file .env`. `POSTGRES_PORT` and `REDIS_PORT` are bound to `127.0.0.1`. Seed the
    admin through prompts. Firewall allows only the LAN CIDR. Record the Docker `docker_default` subnet for
    `TRUSTED_PROXY_CIDRS`.
  - Steps 6–10: stop the old host, then refresh the Tunnel token. Write the token file and set its NTFS ACL with
    `icacls`. Set the phase-2 `.env`, run `cloudflare-tunnel-local.sh preflight` and `start`, then check Access and the
    cache rule.
  - Steps 11–13: acceptance, backups, daily operations and `update-production.cmd`.
- `docs/runbooks/production-deployment-beginner-guide.md` fixes:
  - Every compose command now uses `--env-file .env`; the bare single-file form caused `P1000` on a fresh volume.
  - Windows updates use `update-production.cmd`.
  - Templates must be present before the build (`COPY samples samples`).
  - The timezone note no longer says MDT/MST switching.
  - Added jq, Docker Desktop autostart, Git Bash instead of System32 `bash.exe`, a CIDR-scoped firewall rule, the
    loopback DB/Redis ports and hex secrets.
  - Admin seed now uses prompts, and the guide explains old-host and token handling when a host is replaced.
- Sweep for the same bug class: every bare `docker compose -f infra/docker/compose.local.yml` now has `--env-file .env`.
  - `deploy-windows.md` and `deploy-linux.md` also got:
    - a command-rule callout;
    - loopback DB/Redis ports, the timezone fix, `POSTGRES_PASSWORD` first-init-only, and a template-before-build
      note;
    - "clone with Git" wording;
    - (Windows only) Git Bash as the recommended shell.
  - Production runbooks also got a callout saying a Tunnel host must add the public and tunnel overlays:
    `account-role-permission-management`, `backup-restore`, `current-generated-artifact-production-repair`,
    `pilot-data-cleanup-archive`, `pilot-run-checklist`, `warehouse-operator-manual`, `upload-filename-repair`,
    `monitoring-alerting-siem`, `database-migrations` and `external-ip-domain-access.html`.
  - Left as-is on purpose:
    - historical `docs/reports/*`;
    - dev-only runbooks: `local-deployment`, `native-scan-app-*`, `work-hours-settlement-regression`;
    - the intentional "wrong command" examples in `production-startup-troubleshooting.md`, `cloud-oci-deployment.md` and
      the beginner guide.

### Changed files (this session, uncommitted)

- `HANDOFF.md`
- `.gitignore`
- `docs/runbooks/production-deployment-beginner-guide.md`
- `docs/runbooks/fresh-windows-production-host.md` (new)
- `docs/runbooks/{deploy-windows,deploy-linux,account-role-permission-management,backup-restore,current-generated-artifact-production-repair,pilot-data-cleanup-archive,pilot-run-checklist,warehouse-operator-manual,upload-filename-repair,monitoring-alerting-siem,database-migrations}.md`
- `docs/runbooks/external-ip-domain-access.html`

### Tests actually run

- `git diff --check` is clean. No application tests were run, because no code changed.
- The runbook commands were checked against `compose.local.yml`, `compose.public.yml`, `compose.cloudflare-tunnel.yml`,
  `scripts/cloudflare-tunnel-local.sh`, `scripts/verify-windows-secret-file-acl.ps1`, `scripts/update-production.ps1` and
  `scripts/healthcheck.sh`. They have **not** been executed on a Windows host.

## 卡在哪里

- Remaining implementation: none.
- External, in order (operators, new Windows host):
  1. Follow `fresh-windows-production-host.md` through step 11.
  2. Close the `PUBLIC-DEPLOY-04` field gates (report `docs/reports/public-deploy-04-dual-origin-login-verification.md`).
  3. Close the remaining `PUBLIC-DEPLOY-02` gates.
- Blockers: none in the repository.
- Doc follow-up: none known. The bare single-file form remains only in the dev, historical and "wrong example" places
  listed above.

## 下一步

- The operator runs the new-host runbook. An agent session only helps troubleshoot and records redacted evidence.

## 不要再踩的坑

- On the new host, the first `up` must include `--env-file .env`. Otherwise the volume is initialized with the dev
  password and later starts fail with `P1000`. Never fix that with `down -v` or by resetting the password.
- `samples/templates/卸柜报告-En.xlsx` is not in Git and is baked in at build time. It must be copied in before the first
  build.
- Two `cloudflared` connectors on one Tunnel would split writes. Stop the old host and refresh the token first.
- After the switch to public mode, LAN users must use exactly `http://<LAN-IP>/`; `localhost:80` no longer listens.
- Do not execute `PUBLIC-DEPLOY-10` (`ON_HOLD`) or `03`. Do not "fix" UTC-6 back to MST.
- Never print `.env`, tokens, the real domain or IPs.

## 新会话启动清单

1. Read `AGENTS.md` and `.codex/skills/bestar-handoff/SKILL.md` (Claude Code: `/bestar-start`).
2. Check `git status`. Preserve the uncommitted doc edits listed above.
3. Ask how far the operator got in `docs/runbooks/fresh-windows-production-host.md` on the new host.

## 权威参考

- `docs/runbooks/fresh-windows-production-host.md`, `docs/runbooks/production-deployment-beginner-guide.md`
- `docs/product/07-free-cloud-deployment-plan.md` (status header and §5), ADR 0005 (2026-12-09 amendment)
- `prompts/tasks/OPEN-FUNCTIONS-20260707Task Index.md`, `docs/reports/project-completion-status.html`
- `prompts/tasks/PUBLIC-DEPLOY-04…`, `docs/reports/public-deploy-04-dual-origin-login-verification.md`
- `prompts/tasks/PUBLIC-DEPLOY-02…`, `docs/runbooks/cloudflare-named-tunnel-deployment.md`,
  `docs/runbooks/production-startup-troubleshooting.md`, `docs/runbooks/public-access-and-free-cloud-deployment.md`

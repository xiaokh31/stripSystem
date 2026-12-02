# Bestar Agent Handoff

> 新会话必须先读 `AGENTS.md` 和本文件，再核对当前 Task、任务索引、完成度报告与 `git status`。本文件用于交接，不替代验收证据。

## 交接元数据

- Generated at: `2026-12-02T02:21:29Z`
- Source: `claude-code documentation session (Claude Code vibe-coding docs); no Task executed`
- Task: `PUBLIC-DEPLOY-04` (unchanged by this session)
- Task file: `prompts/tasks/PUBLIC-DEPLOY-04Public Domain and LAN IP Login Coexistence Regression.md`
- Status: `CODE_COMPLETE_EXTERNAL_VERIFICATION_PENDING`
- Execution mode: `PUBLIC-DEPLOY-04 production diagnosis plus tracked runbook/contract correction; no production access`
- Session: `not supervised`
- Git HEAD: `9560498` (the user committed and pushed the Claude Code docs as "update to claude env")
- Worktree: staged removal of `samples/attendance_test/*.xls` from the index (the local file is
  kept) plus an unstaged `.gitignore` change. Not committed; the user will commit it. The user
  declined the Git history rewrite (see "本会话")

## 现在在做什么

The production LAN origin can log in, but the public hostname returns HTTP 403 with
`LAN_BROWSER_INGRESS_MISMATCH`. Diagnosis proves the public request entered nginx's LAN listener.
The production Cloudflare Published Route must be changed to the Tunnel-only public listener at
`http://nginx:8080`, then the public/LAN matrix must be rerun.

## 已完成

- Traced the stable code to `resolveBrowserIngressPolicy`: it is emitted only after a trusted request
  is marked `lan` but its protocol, CF header or exact LAN host contract does not match.
- Confirmed nginx port `8080` sets public/HTTPS ingress and port `80` sets LAN/HTTP ingress.
- Found the tracked Compose and contract correctly use `http://nginx:8080`, while both runbook
  Published Route tables still incorrectly instructed operators to use the LAN port.
- Corrected the Chinese and English route tables and added direct troubleshooting for this 403.
- Added a contract regression that rejects the obsolete route URL in the runbook and repaired the
  stale quick-tunnel mutation fixture to target the current public listener.
- Recorded the production report without claiming that the real Cloudflare change or retest occurred.

### Changed files (PUBLIC-DEPLOY-04, committed in `1608420`)

- `HANDOFF.md`
- `docs/reports/public-deploy-04-dual-origin-login-verification.md`
- `docs/runbooks/cloudflare-named-tunnel-deployment.md`
- `scripts/test-cloudflare-tunnel-contract.sh`

### Tests and verification actually run (PUBLIC-DEPLOY-04 session)

- Focused API ingress policy in Docker: 1 suite / 8 tests passed.
- New documentation route gate first failed with
  `PUBLIC_ROUTE_DOCUMENTATION_POINTS_TO_LAN_LISTENER`, proving the tracked runbook regression.
- After the correction, `scripts/test-cloudflare-tunnel-contract.sh` passed both the base contract
  and contract regression.
- `git diff --check` passed before the final handoff update and must be rerun afterward.

### 本会话（2026-12-01，Claude Code 文档，未执行任何 Task）

- Read AGENTS.md, HANDOFF.md, the handoff skill, CONTEXT.md, the agent prompts, the Task index,
  the architecture/product docs and runbooks. Handoff verdict at start: **stale**. The four
  PUBLIC-DEPLOY-04 files were already committed in `1608420`, the worktree was clean, and
  nothing contradicted the Task state.
- Added Claude Code onboarding without changing AGENTS.md or any Task:
  - `CLAUDE.md`: imports AGENTS.md and HANDOFF.md, maps Codex mechanisms to Claude Code, and
    covers the project map, skill table, Docker rebuild-then-test loop and common pitfalls.
  - `.claude/skills/bestar-{start,task,check,review,plan,handoff}/SKILL.md`: thin slash-command
    wrappers that point to the canonical prompts and skills.
  - `docs/runbooks/vibe-coding-with-claude-code.md`: the human guide (division of work, prompt
    templates, pre-commit checklist).
  - `.gitignore`: allowlisted the new runbook.
- Tests actually run: `git diff --check` only. Docs-only change, so no application tests were run.
- Version control (checked read-only): code lives in Git, and GitHub `origin/main` equals local
  `1608420`. The parent SVN working copy (`../.svn`, last changed at r75 on 2026-06-25) versions
  only an early `策划案/` snapshot, not the code. Its format is too old for the local SVN 1.14
  client. Do not run `svn upgrade` without the user's approval.
- Startup-failure diagnosis (read-only, no production access): the user reports that every
  start of the local Cloudflare-tunnel deployment fails with what looks like a database error.
  This Mac has no public `.env` keys and no tunnel token, so production is the Windows host.
  The leading hypothesis is the documented incident in
  `docs/runbooks/cloudflare-named-tunnel-deployment.md` §13.1: starting with only
  `compose.local.yml` skips the root `.env` and the overlays, so Prisma returns `P1000`.
  It is unconfirmed until the user supplies the first `bestar_api_local` log error. Added a
  CLAUDE.md pitfall for this. No containers, volumes or secrets were touched.
- Documented the diagnosis for the target host in a new runbook,
  `docs/runbooks/production-startup-troubleshooting.md` (allowlisted in `.gitignore`). It covers
  the single production command, a keyword triage table, `P1000` case A (recreate with the
  correct overlays) versus case B (align the role password to `.env` with interactive
  `\password`), container-name/volume conflicts, exit gates and first-deploy prevention.
  Added pointer rows to `deploy-windows.md`, `production-deployment-beginner-guide.md` and the
  vibe-coding guide. Nothing in it was executed on a real Windows host, so treat it as
  unverified field guidance.
- The user asked that every reply in this project be in Chinese. This is recorded in CLAUDE.md
  §0, which keeps code, commands, paths, error codes and logs untranslated, and in the
  vibe-coding guide §5.
- Privacy remediation, done at the user's request: the real July attendance workbook under
  `samples/attendance_test/` was added in commit `973f3a1` (2026-08-01). It is present in 11
  commits up to `9560498` and on `origin/main`, and the GitHub repo is **PUBLIC** (0 forks,
  no PRs, no tags, only `main`).
  - Done: removed the `!samples/attendance_test/` allowlist line, added a comment, and ran
    `git rm --cached` (local file kept and now ignored).
  - **User decision (2026-12-02):** the impact is judged small, so the repo stays public and
    history will not be rewritten. Do not re-propose a rewrite or force push unless the user
    raises it again. The file remains in history from `973f3a1` onward.
  - Tests that read the local sample (`test_wage_generation_regression.py`, the
    `wage-hours-08` and `file-upload-unicode` E2E specs, `run-wage-hours-08-e2e.sh`,
    `verify-file-upload-01-repair.sh`) keep working on this Mac because the file stays on disk.
  - Tests actually run: none (Git index and docs only).

## 卡在哪里

### Remaining implementation

- No application implementation remains. The production route is external Cloudflare state.

### External verification

- In the actual Tunnel's Published application route, change the service URL from the LAN listener
  to exactly `http://nginx:8080`.
- Confirm the running cloudflared command contains `http://nginx:8080` and running nginx has both
  the public 8080 and LAN 80 listener/markers; recreate from all three production overlays if stale.
- Retest public and LAN login independently, including refresh/reload/logout and Cookie attributes,
  then complete the remaining outage/isolation matrix before marking the Task `DONE`.

### Blockers

- The agent has no access to the real Cloudflare account or production host. An authorized operator
  must change the Published Route and report the sanitized result.

## 下一步

- Authorized operator edits the real Cloudflare Published application Service URL to
  `http://nginx:8080`, waits for propagation, then retries public login in a fresh private window.

## 不要再踩的坑

- Do not fix this by disabling Secure cookies, widening CORS, adding the public hostname to
  `LAN_BROWSER_ORIGINS`, or weakening ingress checks. The 403 is correctly failing closed.
- Port 8080 is public/Tunnel only; port 80 is LAN only.
- If public still fails after the dashboard edit, inspect running container command/config before
  changing environment variables. A wrong trusted proxy CIDR would normally return
  `UNTRUSTED_BROWSER_INGRESS`, not this stable code.
- Do not print the Tunnel token, `.env`, Cookie values, credentials, real domain or private IP.
- Claude Code sessions do not run or imitate the Codex supervisor. `/bestar-task` is the
  interactive route. A complete unattended Task still goes through
  `scripts/run-business-agent.sh task`. Do not run both against the same checkout.

## 新会话启动清单

1. Read `AGENTS.md` and `.codex/skills/bestar-handoff/SKILL.md`. In Claude Code, `CLAUDE.md`
   loads both, and `/bestar-start` performs the reconciliation.
2. Check whether the user has committed the staged untracking of `samples/attendance_test/`
   and the `.gitignore` change. Then inspect the production route result.
3. Read the PUBLIC-DEPLOY-04 Task, verification report and corrected Named Tunnel runbook.
4. Do not mark the Task `DONE` until the real public/LAN matrix is complete.

## 权威参考

- `prompts/tasks/PUBLIC-DEPLOY-04Public Domain and LAN IP Login Coexistence Regression.md`
- `docs/reports/public-deploy-04-dual-origin-login-verification.md`
- `docs/runbooks/cloudflare-named-tunnel-deployment.md`
- `infra/nginx/nginx.public.conf`
- `infra/docker/compose.cloudflare-tunnel.yml`
- `scripts/test-cloudflare-tunnel-contract.sh`
- `CLAUDE.md` and `docs/runbooks/vibe-coding-with-claude-code.md` (Claude Code sessions)

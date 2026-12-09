# Bestar Agent Handoff

> 新会话必须先读 `AGENTS.md` 和本文件，再核对当前 Task、任务索引、完成度报告与 `git status`。本文件用于交接，不替代验收证据。

## 交接元数据

- Generated at: `2026-12-09T18:00:00Z`
- Source: `claude-code product decision session (OCI route suspended; production back to local deployment + public access)`
- Active route: **Route A**. The office Windows host runs behind the Cloudflare Named Tunnel
  (`PUBLIC-DEPLOY-02` and `04`) and is the only writer. There is no planned cutover.
- Next action (external, operators): `PUBLIC-DEPLOY-04` field gates. They start with changing the Published Route to
  `http://nginx:8080`. Then come the remaining `PUBLIC-DEPLOY-02` external gates (Access deny-by-default with MFA, and others).
- No development Task is due on this route. `POD-00` needs business samples first.
- OCI line:
  - `PUBLIC-DEPLOY-05` to `09` are `DONE`, and their tooling stays in the repo.
  - `PUBLIC-DEPLOY-10` is now `ON_HOLD`.
  - `PUBLIC-DEPLOY-03` is still `SUPERSEDED_BY_PUBLIC_DEPLOY_05_TO_10`, with a suspension note.
- Session: `not supervised`.
- Git HEAD: `79561c6`. The user committed the 09/10 work. Only this session's doc edits are uncommitted.

## 现在在做什么

Nothing is active. On 2026-12-08 the owner reported that personal OCI signup failed three times with a Canadian credit
card; each attempt showed a charge or hold on the card. On 2026-12-09 the owner decided (verbatim):
"OCI受阻，先把该方案挂起，切换回本地部署+外网可访问方案。"

## 已完成（本会话，仅文档与状态）

- `docs/product/07-free-cloud-deployment-plan.md`:
  - The status header is now "已挂起（2026-12-09）".
  - §5 has the 12-08 correction (the account was never opened) and the 12-09 decision.
- `prompts/tasks/PUBLIC-DEPLOY-10…`: `Task-Status: ON_HOLD`, with the reason and the resume conditions.
  - Before the hold, the status was `CODE_COMPLETE_EXTERNAL_VERIFICATION_PENDING`.
- `prompts/tasks/PUBLIC-DEPLOY-03…`: suspension note.
- Task index:
  - Header date and a new conclusion entry.
  - Item 4: the route change is now a fix to the current production route.
  - Item 10: `ON HOLD`.
  - Recommended order: item 1 is rewritten (next is 04, then 02). Items 9 and 18 are updated; P5 targets the Windows host.
- Completion report: header, summary, Public note, row 01 note, row 10 badge `On Hold` (deferred style), P5 note, acceptance
  list.
- ADR 0005: `## Amendment 2026-12-09: OCI route suspended`.
- Runbooks:
  - Suspension banners or notes in `public-access-and-free-cloud-deployment.md` (Short Answer item 2, platform row, Route B
    heading and banner), `cloud-oci-deployment.md`, `cloud-host-operations.md`, `deploy-linux.md` and
    `production-startup-troubleshooting.md`.
  - `cloudflare-named-tunnel-deployment.md` §9.0 (zh and en) and `warehouse-operator-manual.md`: the browser-through-Access
    guidance now applies to the Windows host's public hostname; warehouse scanning stays on the LAN.
- `docs/reports/public-deploy-10-cloud-cutover-verification.md` §2: note recording the failed signup.
- `.claude/skills/bestar-task/SKILL.md`: refuses `Task-Status: ON_HOLD`.
- Verified that the committed 09 changes are host-neutral and safe on Windows:
  - nginx and middleware only changed `Permissions-Policy` to `camera=(self)`.
  - Access-expiry detection only triggers on Access 401 or an opaque redirect.

### Changed files (this session, uncommitted)

- `HANDOFF.md`
- `.claude/skills/bestar-task/SKILL.md`
- `docs/product/07-free-cloud-deployment-plan.md`
- `docs/adr/0005-single-writer-public-access-and-cloud-hosting.md`
- `docs/reports/project-completion-status.html`
- `docs/reports/public-deploy-10-cloud-cutover-verification.md`
- In `docs/runbooks/`:
  - `public-access-and-free-cloud-deployment.md`
  - `cloud-oci-deployment.md`
  - `cloud-host-operations.md`
  - `deploy-linux.md`
  - `production-startup-troubleshooting.md`
  - `cloudflare-named-tunnel-deployment.md`
  - `warehouse-operator-manual.md`
- In `prompts/tasks/`:
  - `OPEN-FUNCTIONS-20260707Task Index.md`
  - `PUBLIC-DEPLOY-03…`
  - `PUBLIC-DEPLOY-10…`

### Tests actually run

- `git diff --check` is clean.
- No application tests were run, because no code changed.

## 卡在哪里

- Remaining implementation: none.
- External, in order (operators, Windows host):
  1. `PUBLIC-DEPLOY-04`:
     - Change the Published Route to exactly `http://nginx:8080`.
     - Take a matching PostgreSQL + `storage/` backup.
     - Run the public and LAN privacy-window matrix, the Tunnel/Internet-down and LAN-block drills, and the firewall check
       (report `docs/reports/public-deploy-04-dual-origin-login-verification.md`, "现场外部门禁").
  2. `PUBLIC-DEPLOY-02` remaining gates (`docs/runbooks/cloudflare-named-tunnel-deployment.md`):
     - Access deny-by-default with MFA, a non-company network, public cache/upload/download, and token rotate/revoke.
- Blockers: none in the repository.
- The OCI line waits on a product decision plus a working OCI account. Do not re-propose paid hosting. Do not suggest
  signing up with another person's identity or card.
- The owner may contact Oracle sign-up support (Chat) once. Until a decision is made, the 3 card holds are the owner's
  matter with their bank.

## 下一步

- Operators close the `PUBLIC-DEPLOY-04` field gates on the Windows host. An agent session only records their redacted
  evidence.

## 不要再踩的坑

- Do not execute `PUBLIC-DEPLOY-10` (`ON_HOLD`) or `03`. Do not provision OCI, rehearse or cut over until product resumes.
- Windows production start: `--env-file .env` plus `compose.local.yml`, `compose.public.yml` and
  `compose.cloudflare-tunnel.yml`, plus `--profile public-tunnel`. Use `scripts\update-production.cmd` for updates.
  Never use the dev single-file command, which causes `P1000`.
- Port 8080 is public only and port 80 is LAN only. Do not fix 403s by weakening CORS, Secure cookies or ingress checks.
- Never `down -v`, `prisma migrate reset` or `db push`. Never print `.env`, tokens, the real domain or IPs.
- Do not "fix" UTC-6 back to MST: permanent MDT is the confirmed business rule.

## 新会话启动清单

1. Read `AGENTS.md` and `.codex/skills/bestar-handoff/SKILL.md` (Claude Code: `/bestar-start`).
2. Check `git status`. Preserve the uncommitted doc edits listed above.
3. Ask whether the operator has changed the `PUBLIC-DEPLOY-04` Published Route and run the field matrix.

## 权威参考

- `docs/product/07-free-cloud-deployment-plan.md` (status header and §5), ADR 0005 (2026-12-09 amendment)
- `prompts/tasks/OPEN-FUNCTIONS-20260707Task Index.md`, `docs/reports/project-completion-status.html`
- `prompts/tasks/PUBLIC-DEPLOY-04…`, `docs/reports/public-deploy-04-dual-origin-login-verification.md`
- `prompts/tasks/PUBLIC-DEPLOY-02…`, `docs/runbooks/cloudflare-named-tunnel-deployment.md`,
  `docs/runbooks/production-startup-troubleshooting.md`, `docs/runbooks/public-access-and-free-cloud-deployment.md`

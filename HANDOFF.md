# Bestar Agent Handoff

> 新会话必须先读 `AGENTS.md` 和本文件，再核对当前 Task、任务索引、完成度报告与 `git status`。本文件用于交接，不替代验收证据。

## 交接元数据

- Generated at: `2026-12-10T19:00:00Z`
- Source: `claude-code product planning`
- Active route: **Route A** (new Windows production host, unchanged). Operators are still following
  `docs/runbooks/fresh-windows-production-host.md`; after that come the `PUBLIC-DEPLOY-04` and `PUBLIC-DEPLOY-02` field gates.
- **Next development Task: `AMZ-POD-01`** (run it with `/bestar-task` in a fresh session). `POD-00`…`05` are ARCHIVED.
  OCI line unchanged (`PUBLIC-DEPLOY-10` `ON_HOLD`).
- Session: `not supervised`.
- Git HEAD: `bd8d905`. The working tree was clean at the start; this session's planning edits are uncommitted.

## 现在在做什么

Planning only, no code. The owner chose a new POD direction, and this session replaced the generic template-registry plan
with an **Amazon Delivery Order** plan.

### Owner decisions (2026-12-10)

1. One POD = one Fulfillment Center (FC), and it may hold several containers.
2. Pallet count is per container, taken from the container's final pallets for that FC. The default subtracts
   pallets used on other non-voided PODs, and manual override is allowed (multi-batch shipments).
3. Partial FBA selection is allowed. The same FBA on another non-voided POD gives a warning.
4. FCs come from a manually maintained Warehouse List (code, address, postal code). Template:
   `samples/templates/POD 模版.xlsx` (git-ignored).
5. The printed time defaults to `MDT` and stays editable.
6. The new plan replaces `POD-00`…`05`.

### Planning decisions made in this session (in `docs/product/08-…`)

- Each revision outputs a US Letter PDF (official print) **and** an editable `.xlsx` (owner decision 2026-12-10).
  The xlsx comes from a sanitized layout workbook tracked in Git (created in `AMZ-POD-02`), not from the original
  template, which has external links and pasted images. Edits made in Excel are not synced back to the system.
- The `YEG2-2` carrier layout is out of scope.
- A container must have Unloading Completion before it can be added.

### Changed files (this session, uncommitted)

- New: `docs/product/08-amazon-pod-delivery-order.md`, and `prompts/tasks/AMZ-POD-01`…`07` (7 files).
- `.gitignore`: whitelist lines for `AMZ-POD-*` and product doc 08.
- `POD-00`…`05`: an ARCHIVED header was added. `docs/product/06-…` is marked superseded.
- `prompts/tasks/OPEN-FUNCTIONS-20260707Task Index.md`: a 2026-12-10 entry was added and the old queue items were marked
  archived.
- `docs/reports/project-completion-status.html`: the POD rows are now archived, and a new AMZ-POD section was added.
- `CONTEXT.md`: new terms Amazon POD, Fulfillment Center, FBA Shipment ID and POD Pallet Override.
- `HANDOFF.md`

### Tests actually run

- `git diff --check`. No application tests were run, because no code changed.
- The template was inspected read-only through `openpyxl` in the worker container.

### Open questions (non-blocking; defaults are in product doc 08)

- Weight is assumed to be kg.
- `WAREHOUSE_MANAGER` is assumed to get read and print access only.
- (Decided) The template's 28 Warehouse List rows are imported once through an audited
  upload → preview → confirm flow in `AMZ-POD-04`, not through a seed. 2 of the 28 addresses have no postal code;
  they are flagged and completed by hand.

### Deferred requirement: AI-assisted parsing (owner decision 2026-12-10)

- **Deferred until the AMZ-POD line is finished.** Do not plan or build it before then.
- Owner requirements for the future plan:
  - Build a provider-agnostic AI parsing **interface** with an on/off switch.
  - The owner may later deploy a **local Qwen model** for office-document work, so the design must not lock in one
    cloud vendor.
- Constraints for the future `/bestar-plan`:
  - Fit ADR 0004: the AI only proposes a parser-profile mapping, and a human approves it.
  - The AI must not write business data directly.
  - The switch defaults to off. With the switch off or the AI unavailable, the current manual flow is unchanged.
  - Secrets stay in `.env` only.

## 已完成（2026-12-09 上一会话，已提交）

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

### Changed files (2026-12-09 session, committed)

- `HANDOFF.md`
- `.gitignore`
- `docs/runbooks/production-deployment-beginner-guide.md`
- `docs/runbooks/fresh-windows-production-host.md` (new)
- `docs/runbooks/{deploy-windows,deploy-linux,account-role-permission-management,backup-restore,current-generated-artifact-production-repair,pilot-data-cleanup-archive,pilot-run-checklist,warehouse-operator-manual,upload-filename-repair,monitoring-alerting-siem,database-migrations}.md`
- `docs/runbooks/external-ip-domain-access.html`

### Tests actually run

- (2026-12-09) `git diff --check` was clean. No application tests were run.
- The runbook commands were checked against `compose.local.yml`, `compose.public.yml`, `compose.cloudflare-tunnel.yml`,
  `scripts/cloudflare-tunnel-local.sh`, `scripts/verify-windows-secret-file-acl.ps1`, `scripts/update-production.ps1` and
  `scripts/healthcheck.sh`. They have **not** been executed on a Windows host.

## 卡在哪里

- Remaining implementation: the Amazon POD line `AMZ-POD-01`…`07` (all `OPEN`, in order).
- External, in order (operators, new Windows host):
  1. Follow `fresh-windows-production-host.md` through step 11.
  2. Close the `PUBLIC-DEPLOY-04` field gates (report `docs/reports/public-deploy-04-dual-origin-login-verification.md`).
  3. Close the remaining `PUBLIC-DEPLOY-02` gates.
- Blockers: none in the repository.
- Doc follow-up: none known. The bare single-file form remains only in the dev, historical and "wrong example" places
  listed above.

## 下一步

- Development: run `/bestar-task AMZ-POD-01` in a fresh session (Shipment Line Fields Parser Contract).
- AI-assisted parsing is deferred until AMZ-POD is done (see the deferred requirement above).
- Operations: the operator runs the new-host runbook. An agent session only helps troubleshoot and records redacted evidence.

## 不要再踩的坑

- On the new host, the first `up` must include `--env-file .env`. Otherwise the volume is initialized with the dev
  password and later starts fail with `P1000`. Never fix that with `down -v` or by resetting the password.
- `samples/templates/卸柜报告-En.xlsx` is not in Git and is baked in at build time. It must be copied in before the first
  build.
- Two `cloudflared` connectors on one Tunnel would split writes. Stop the old host and refresh the token first.
- After the switch to public mode, LAN users must use exactly `http://<LAN-IP>/`; `localhost:80` no longer listens.
- Do not execute `PUBLIC-DEPLOY-10` (`ON_HOLD`) or `03`. Do not "fix" UTC-6 back to MST.
- Never print `.env`, tokens, the real domain or IPs.
- Do not execute archived `POD-00`…`05`. Never commit `samples/pods/*` or `samples/templates/POD 模版.xlsx`, and never
  copy real FBA, Ref#, ISA or container numbers into tracked files. Use synthetic, clearly labelled values in fixtures.
- POD pallet override must never change `ContainerDestination.finalPallets`, inventory or pallet status.

## 新会话启动清单

1. Read `AGENTS.md` and `.codex/skills/bestar-handoff/SKILL.md` (Claude Code: `/bestar-start`).
2. Check `git status`. Preserve the uncommitted planning edits listed above.
3. For development, start `AMZ-POD-01`. For operations, ask how far the operator got in
   `docs/runbooks/fresh-windows-production-host.md`.

## 权威参考

- `docs/product/08-amazon-pod-delivery-order.md`, `prompts/tasks/AMZ-POD-0*.md`
- `docs/runbooks/fresh-windows-production-host.md`, `docs/runbooks/production-deployment-beginner-guide.md`
- `docs/product/07-free-cloud-deployment-plan.md` (status header and §5), ADR 0005 (2026-12-09 amendment)
- `prompts/tasks/OPEN-FUNCTIONS-20260707Task Index.md`, `docs/reports/project-completion-status.html`
- `prompts/tasks/PUBLIC-DEPLOY-04…`, `docs/reports/public-deploy-04-dual-origin-login-verification.md`
- `prompts/tasks/PUBLIC-DEPLOY-02…`, `docs/runbooks/cloudflare-named-tunnel-deployment.md`,
  `docs/runbooks/production-startup-troubleshooting.md`, `docs/runbooks/public-access-and-free-cloud-deployment.md`

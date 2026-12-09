---
status: accepted
date: 2026-07-22
---

# Keep one canonical writer for public access and cloud hosting

The Bestar system stores one business transaction across PostgreSQL and durable
files under `storage/`. Inventory, scans, corrections, generated reports and
audit history must therefore use exactly one canonical writable deployment.
The supported first public-access route is a Cloudflare named tunnel to the
existing local Docker deployment. This removes the dependency on a stable
public or LAN IP while preserving local warehouse access during an Internet
outage; remote access still stops if the warehouse host, power or Internet is
down.

An OCI Always Free Ampere A1 cloud-canonical migration was evaluated and then
archived by product decision on 2026-07-22. It is not an approved current
deployment route and `PUBLIC-DEPLOY-03` must not execute while archived. If
explicitly reactivated later, it remains a migration rather than a replica:
writes must be frozen, PostgreSQL and `storage/` restored and verified together,
and the old local deployment kept read-only or stopped after cutover.

Splitting Web, API, PostgreSQL, Redis and generated files across unrelated free
PaaS products, running local/cloud active-active, copying only the database, or
exposing nginx/PostgreSQL/Redis directly to the Internet are not supported.
Public activation requires HTTPS, an identity gate, hardened revocable browser
sessions, rate limits, verified backup/restore, audit logging and a privacy/data
residency review. Cloudflare Quick Tunnels (`trycloudflare.com`) are for
development only and are not an approved production path.

## Amendment 2026-12-04: OCI route re-approved

Product re-approved the OCI Always Free Ampere A1 cloud-canonical route on
2026-12-04 (`docs/product/07-free-cloud-deployment-plan.md`), because the shared
office PC that hosts production is often in use by other staff.
`PUBLIC-DEPLOY-03` is no longer archived. It is kept as the route contract and
implemented by `PUBLIC-DEPLOY-05` to `10`.

The single-writer rule above is unchanged:

- The Windows host stays the only writable production system until the
  `PUBLIC-DEPLOY-10` cutover. The cutover is a frozen migration of PostgreSQL
  and `storage/` from one recovery point, verified by row counts and file
  hashes. It is not a replica.
- The Windows `cloudflared` must stop before the cloud `cloudflared` starts.
  Running one tunnel token on two hosts splits traffic between two writers.
- After cutover the Windows stack stays stopped and its data is kept for a
  rollback window. Rollback after cloud writes must export a new cloud recovery
  point, not reopen the old local snapshot.

The cloud host has no warehouse LAN, so it runs without the port 80 LAN
listener (`LAN_BROWSER_ENABLED=false`) and exposes no inbound ports. Scanning
uses the web `/mobile` page behind Cloudflare Access. The native app remains
LAN-only until a separate Task adds a managed-device route; Cloudflare service
tokens embedded in the app remain rejected. Real business data may reach OCI
only after written privacy approval. Off-provider encrypted backups are
mandatory, because the free tier has no SLA and its limits have changed without
notice.

## Status 2026-12-08: cutover procedure ready, not cut over

The repository work of `PUBLIC-DEPLOY-05` to `10` is complete. The operator
procedure is `docs/runbooks/cloud-oci-deployment.md`. Two rules were added to
keep the single writer during rehearsal:

- Rehearsal runs on a separate rehearsal tunnel and hostname, never on the
  production tunnel token, because the Windows host still serves that token.
- Rehearsal uses a separate rehearsal volume. The production data volume stays
  empty until the cutover import, which refuses a non-empty target.

The Windows host is still the only writer. The date on which the cloud VM
becomes the only writer, and the end of the 30-day rollback window, will be
added here after the `PUBLIC-DEPLOY-10` cutover; they are recorded in
`docs/reports/public-deploy-10-cloud-cutover-verification.md`.

## Amendment 2026-12-09: OCI route suspended

The product owner's personal OCI signup failed three times on 2026-12-08, so no
OCI account exists. On 2026-12-09 product suspended the OCI route and returned
to the local deployment with public access: the office Windows host behind the
Cloudflare named tunnel (`PUBLIC-DEPLOY-02` and `04`). The Windows host remains
the only writer with no planned cutover date.

`PUBLIC-DEPLOY-05` to `09` stay done and their tooling stays in the repository.
`PUBLIC-DEPLOY-10` is `ON_HOLD`; no provisioning, rehearsal or cutover may
start until product resumes the route and a working OCI account exists. The
single-writer rules above still apply if the route resumes.

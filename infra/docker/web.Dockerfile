# syntax=docker/dockerfile:1.7

# Pinned so a stale local node:22-bookworm-slim (tzdata 2026a) cannot be reused.
ARG NODE_IMAGE=node:22.23.5-bookworm-slim

FROM ${NODE_IMAGE}

# Alberta stays on MDT (UTC-6) permanently from November 2026; Node bundles its own
# tz data, which must be 2026e or newer. Business-time code applies the rule itself
# (operational-time.ts / date-time.ts), so this guard only keeps images current.
ARG NODE_TZDATA_MIN=2026e
RUN node -e 'const v=process.versions.tz||"";const m=process.env.NODE_TZDATA_MIN;if(m!=="0"&&v<m){console.error("Node tz data "+v+" is older than "+m+"; rebuild with --pull");process.exit(1)}'

RUN corepack enable \
  && corepack prepare pnpm@11.9.0 --activate

WORKDIR /workspace

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/web/package.json apps/web/package.json

RUN --mount=type=cache,id=bestar-pnpm-web-store-v1,target=/root/.local/share/pnpm/store,sharing=locked \
  pnpm install --filter web... --frozen-lockfile --ignore-scripts

COPY apps/web apps/web

RUN pnpm --filter web build

# The locale contract test compares dashboard response keys with the API source.
# Copy only that contract source after the production build so API changes do not
# invalidate the Web dependency or build layers.
COPY apps/api/src/dashboard/dashboard.service.ts apps/api/src/dashboard/dashboard.service.ts
# AMZ-POD-06: the Web unit test checks every POD stable code has a localized message.
COPY apps/api/src/pod-documents/pod-rules.ts apps/api/src/pod-documents/pod-rules.ts

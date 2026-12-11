# syntax=docker/dockerfile:1.7

# Pinned so a stale local node:22-bookworm-slim (tzdata 2026a) cannot be reused.
ARG NODE_IMAGE=node:22.23.5-bookworm-slim

FROM ${NODE_IMAGE}

# Alberta stays on MDT (UTC-6) permanently from November 2026; Node bundles its own
# tz data, which must be 2026e or newer. Business-time code applies the rule itself
# (operational-time.ts / date-time.ts), so this guard only keeps images current.
ARG NODE_TZDATA_MIN=2026e
RUN node -e 'const v=process.versions.tz||"";const m=process.env.NODE_TZDATA_MIN;if(m!=="0"&&v<m){console.error("Node tz data "+v+" is older than "+m+"; rebuild with --pull");process.exit(1)}'

ENV UV_PYTHON_DOWNLOADS=never

# The API runs the worker CLI in-process for reports, labels and the Amazon
# Delivery Order (POD). fonts-liberation is the Arial-metric font the POD
# renderer measures and embeds (worker_python/pod/layout_contract.md).
RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    ca-certificates \
    curl \
    fontconfig \
    fonts-dejavu-core \
    fonts-liberation \
    fonts-noto-cjk \
    libcairo2 \
    libgdk-pixbuf-2.0-0 \
    libpango-1.0-0 \
    libpangocairo-1.0-0 \
    openssl \
    python3 \
    python3-venv \
    shared-mime-info \
  && apt-get install -y --no-install-recommends --only-upgrade tzdata \
  && rm -rf /var/lib/apt/lists/*

COPY --from=ghcr.io/astral-sh/uv:python3.12-bookworm-slim /usr/local/bin/uv /usr/local/bin/uvx /usr/local/bin/
COPY --from=ghcr.io/astral-sh/uv:python3.12-bookworm-slim /usr/local/bin/python3.12 /usr/local/bin/python3.12
COPY --from=ghcr.io/astral-sh/uv:python3.12-bookworm-slim /usr/local/lib/libpython3.12.so.1.0 /usr/local/lib/libpython3.12.so.1.0
COPY --from=ghcr.io/astral-sh/uv:python3.12-bookworm-slim /usr/local/lib/python3.12 /usr/local/lib/python3.12

RUN ln -sf /usr/local/bin/python3.12 /usr/local/bin/python

RUN corepack enable \
  && corepack prepare pnpm@11.9.0 --activate

WORKDIR /workspace

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/package.json

RUN --mount=type=cache,id=bestar-pnpm-api-store-v1,target=/root/.local/share/pnpm/store,sharing=locked \
  pnpm install --filter api... --frozen-lockfile --ignore-scripts

COPY apps/worker-python/pyproject.toml apps/worker-python/uv.lock apps/worker-python/README.md apps/worker-python/

RUN --mount=type=cache,id=bestar-uv-api-cache-v1,target=/root/.cache/uv,sharing=locked \
  uv sync --directory apps/worker-python --frozen --no-install-project

COPY apps/api apps/api
COPY apps/worker-python apps/worker-python
COPY samples samples

RUN --mount=type=cache,id=bestar-uv-api-cache-v1,target=/root/.cache/uv,sharing=locked \
  uv sync --directory apps/worker-python --frozen \
  && chmod 0444 apps/worker-python/templates/wage/bestar-wage-template-v1.xls \
  && apps/worker-python/.venv/bin/unloading-worker wage-template-preflight \
    --template apps/worker-python/templates/wage/bestar-wage-template-v1.xls \
    --expected-sha256 f9e11d6f2c6f45b0453f8346df2ff8347f2e6f5c8b7505a642367f1dade4206c \
    --expected-version bestar-wage-template-v1 \
    --require-read-only \
  && pnpm --filter api prisma generate \
  && pnpm --filter api build

ENV PATH="/workspace/apps/worker-python/.venv/bin:${PATH}" \
  UV_NO_SYNC=1

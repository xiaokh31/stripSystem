# syntax=docker/dockerfile:1.7

FROM ghcr.io/astral-sh/uv:python3.12-bookworm-slim

# WeasyPrint renders pallet labels and reports in the worker process. Keep its
# native Cairo, Pango, GObject, font, and MIME dependencies in the worker image.
# fonts-liberation provides the Arial-metric font the Amazon Delivery Order
# renderer measures and embeds (see worker_python/pod/layout_contract.md).
RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    ca-certificates \
    fontconfig \
    fonts-dejavu-core \
    fonts-liberation \
    fonts-noto-cjk \
    libcairo2 \
    libgdk-pixbuf-2.0-0 \
    libglib2.0-0 \
    libpango-1.0-0 \
    libpangocairo-1.0-0 \
    shared-mime-info \
  && apt-get install -y --no-install-recommends --only-upgrade tzdata \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /workspace

COPY apps/worker-python/pyproject.toml apps/worker-python/uv.lock apps/worker-python/README.md apps/worker-python/

WORKDIR /workspace/apps/worker-python

RUN --mount=type=cache,id=bestar-uv-worker-cache-v1,target=/root/.cache/uv,sharing=locked \
  uv sync --frozen --no-install-project

COPY apps/worker-python ./
COPY samples /workspace/samples
COPY docs/fixtures.md /workspace/docs/fixtures.md

RUN --mount=type=cache,id=bestar-uv-worker-cache-v1,target=/root/.cache/uv,sharing=locked \
  uv sync --frozen \
  && chmod 0444 templates/wage/bestar-wage-template-v1.xls \
  && .venv/bin/unloading-worker wage-template-preflight \
    --template templates/wage/bestar-wage-template-v1.xls \
    --expected-sha256 f9e11d6f2c6f45b0453f8346df2ff8347f2e6f5c8b7505a642367f1dade4206c \
    --expected-version bestar-wage-template-v1 \
    --require-read-only

ENV PATH="/workspace/apps/worker-python/.venv/bin:${PATH}" \
  UV_NO_SYNC=1

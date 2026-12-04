# syntax=docker/dockerfile:1.7

# PUBLIC-DEPLOY-06 artifact parity inspector. Test-only: it never runs in the
# application stack. It reads artifacts produced by the amd64 and arm64
# application images and compares them with one fixed toolchain, so a
# difference can only come from the artifacts themselves. Debian packages keep
# it reproducible without a separate Python lockfile; it builds natively on
# amd64 (Mac) and arm64 (OCI VM) from the same multi-platform base.
FROM debian:bookworm-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    poppler-utils \
    python3 \
    python3-openpyxl \
    python3-pil \
    python3-xlrd \
    zbar-tools \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /parity
ENTRYPOINT ["python3", "-I", "/parity/scripts/arm64-parity/compare_artifacts.py"]

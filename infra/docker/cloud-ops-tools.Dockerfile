# PUBLIC-DEPLOY-07 cloud operations tools image.
#
# Every encryption, hashing, archive, S3 transfer and restore-verification step
# of the Linux cloud operation scripts runs in this image, so the VM (and the
# office machine that pulls backups) installs no toolchain on the host.
#
# - Based on the same postgres:17-alpine image as the database service, so
#   pg_dump/psql match the server major version.
# - age: public-key encryption of every backup file before it leaves the host
#   (only the recipient/public key is ever on the VM).
# - rclone: S3-compatible upload/download/verify (optional off-site mode) and,
#   in the contract test only, a local S3-compatible simulator (`rclone serve s3`).
# - jq, coreutils, GNU tar, curl, bash: manifest, checksums, archives, probes.
#
# Built by scripts/cloud-ops/lib.sh as bestar_cloud_ops_tools:<dockerfile-hash>.
ARG POSTGRES_IMAGE=postgres:17-alpine
FROM ${POSTGRES_IMAGE}

RUN apk add --no-cache \
    age \
    bash \
    coreutils \
    curl \
    findutils \
    jq \
    rclone \
    tar \
    tzdata \
  && age --version >/dev/null \
  && rclone version >/dev/null

ENTRYPOINT []
CMD ["bash"]

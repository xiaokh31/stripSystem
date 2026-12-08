#!/usr/bin/env bash
# backup-stream.sh <name> [--expect-pg-dump]
#
# Reads plaintext on stdin and writes only ciphertext: /out/<name>.age,
# encrypted to every recipient in /keys/recipients (public keys only). The
# plaintext SHA-256 and byte count are measured on the fly into /out/.meta/, so
# no plaintext copy of the dump or archive is ever written to disk.
source /ops/common.sh

name="${1:?name required}"
expect_pg_dump=false
[[ "${2:-}" == "--expect-pg-dump" ]] && expect_pg_dump=true

[[ -s /keys/recipients ]] || fail CLOUD_BACKUP_RECIPIENTS_MISSING
mkdir -p /out/.meta
fifo_dir="$(mktemp -d)"
mkfifo "$fifo_dir/hash" "$fifo_dir/count" "$fifo_dir/head"

sha256sum <"$fifo_dir/hash" | cut -d' ' -f1 >"/out/.meta/$name.sha256" &
hash_pid=$!
wc -c <"$fifo_dir/count" | tr -d ' ' >"/out/.meta/$name.bytes" &
count_pid=$!
{
  # Read the first 4 KiB into memory, then drain the rest (no early exit, so
  # tee never sees a closed pipe).
  header="$(head -c 4096 | tr -d '\0')"
  cat >/dev/null
  if [[ "$header" == *'PostgreSQL database dump'* ]]; then
    echo yes >"/out/.meta/$name.pg-header"
  else
    echo no >"/out/.meta/$name.pg-header"
  fi
} <"$fifo_dir/head" &
head_pid=$!

if ! tee "$fifo_dir/hash" "$fifo_dir/count" "$fifo_dir/head" \
  | age -R /keys/recipients -o "/out/$name.age"; then
  wait "$hash_pid" "$count_pid" "$head_pid" || true
  rm -f "/out/$name.age"
  fail CLOUD_BACKUP_ENCRYPT_FAILED "$name"
fi
wait "$hash_pid" "$count_pid" "$head_pid"
rm -f "$fifo_dir/hash" "$fifo_dir/count" "$fifo_dir/head"
rmdir "$fifo_dir"

bytes="$(cat "/out/.meta/$name.bytes")"
[[ "$bytes" =~ ^[0-9]+$ && "$bytes" -gt 0 ]] || fail CLOUD_BACKUP_EMPTY_STREAM "$name"
if [[ "$expect_pg_dump" == true && "$(cat "/out/.meta/$name.pg-header")" != yes ]]; then
  fail CLOUD_BACKUP_POSTGRES_DUMP_INVALID
fi
rm -f "/out/.meta/$name.pg-header"
echo "encrypted $name bytes=$bytes"

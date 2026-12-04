"""Scan an exported image filesystem (tar on stdin) for foreign-architecture ELF files.

    docker export <container> | docker run -i --entrypoint python3 <inspector> \
        -I /parity/scripts/arm64-parity/elf_arch_scan.py aarch64

Every ELF file under the application and runtime prefixes must match the
expected machine. This catches amd64 binaries, virtualenvs, node_modules or
build output copied into an arm64 image (and the reverse).
"""

from __future__ import annotations

import json
import struct
import sys
import tarfile

MACHINES = {62: "x86_64", 183: "aarch64", 3: "i386", 40: "arm", 8: "mips", 20: "ppc", 21: "ppc64", 22: "s390", 243: "riscv"}
PREFIXES = ("workspace/", "usr/local/", "usr/bin/", "usr/lib/", "lib/", "bin/", "sbin/", "usr/sbin/")


def main() -> None:
    expected = sys.argv[1]
    counts: dict[str, int] = {}
    foreign: list[str] = []
    with tarfile.open(fileobj=sys.stdin.buffer, mode="r|") as archive:
        for member in archive:
            if not member.isfile() or not member.name.lstrip("./").startswith(PREFIXES):
                continue
            handle = archive.extractfile(member)
            if handle is None:
                continue
            header = handle.read(20)
            if len(header) < 20 or header[:4] != b"\x7fELF":
                continue
            endian = "<" if header[5] == 1 else ">"
            machine = MACHINES.get(struct.unpack(f"{endian}H", header[18:20])[0], "unknown")
            counts[machine] = counts.get(machine, 0) + 1
            if machine != expected:
                foreign.append(f"{member.name} ({machine})")
    result = {
        "expected": expected,
        "elfCounts": counts,
        "foreignCount": len(foreign),
        "foreign": foreign[:50],
        "result": "PASS" if not foreign and counts.get(expected) else "FAIL",
    }
    print(json.dumps(result, sort_keys=True))
    sys.exit(0 if result["result"] == "PASS" else 1)


if __name__ == "__main__":
    main()

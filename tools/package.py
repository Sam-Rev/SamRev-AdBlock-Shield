#!/usr/bin/env python3
"""Deterministic release zip for SamRev AdBlock Shield.

Sorted entries, fixed timestamps and permissions, so rebuilding the same
extension tree always produces the same SHA-256. Chromium-generated
_metadata is excluded. Usage: package.py <output.zip>
"""
import hashlib
import os
import sys
import zipfile

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "extension")
FIXED_DATE = (2026, 12, 30, 0, 0, 0)


def main() -> int:
    out = sys.argv[1]
    entries = []
    for dirpath, dirnames, filenames in os.walk(ROOT):
        dirnames[:] = sorted(d for d in dirnames if d != "_metadata")
        for name in sorted(filenames):
            full = os.path.join(dirpath, name)
            arc = os.path.relpath(full, ROOT)
            entries.append((arc, full))
    entries.sort()
    os.makedirs(os.path.dirname(os.path.abspath(out)), exist_ok=True)
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
        for arc, full in entries:
            info = zipfile.ZipInfo(arc, date_time=FIXED_DATE)
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = 0o644 << 16
            with open(full, "rb") as fh:
                zf.writestr(info, fh.read())
    digest = hashlib.sha256(open(out, "rb").read()).hexdigest()
    print(f"{out} files={len(entries)} bytes={os.path.getsize(out)} sha256={digest}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

#!/usr/bin/env python3
"""Normalize existing default TIFF display names; never rewrite image bytes.

Default is dry-run. --apply requires a new private --receipt path recording
the old names before any writes. User-renamed assets are left alone.
"""
from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import slide_naming
import slide_storage
import slide_store


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true")
    parser.add_argument("--receipt", type=Path)
    args = parser.parse_args()
    if args.apply and not args.receipt:
        parser.error("--apply requires --receipt (new private file)")
    planned, errors = [], []
    for desc in slide_store.list_ready_descriptors():
        if not desc.original_filename or (desc.display_name and
                                          desc.display_name != desc.original_filename):
            continue
        try:
            path = slide_storage.resolve_descriptor_path(desc)
            name = slide_naming.canonical_tiff_name(path, desc.original_filename)
        except Exception as exc:
            errors.append({"slide_id": desc.slide_id, "error": type(exc).__name__})
            continue
        if name and name != (desc.display_name or desc.original_filename):
            planned.append({"slide_id": desc.slide_id,
                            "original_filename": desc.original_filename,
                            "old_display_name": desc.display_name,
                            "new_display_name": name})
    if args.apply:
        fd = os.open(args.receipt, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, "w") as f:
            json.dump({"planned": planned, "errors": errors}, f, ensure_ascii=False, indent=2)
            f.flush()
            os.fsync(f.fileno())
    changed = 0
    for row in planned:
        if args.apply:
            changed += bool(slide_store.update_default_display_name(
                row["slide_id"], row["original_filename"], row["new_display_name"]))
        else:
            print(json.dumps(row, ensure_ascii=False))
    print(json.dumps({"apply": args.apply, "planned": len(planned),
                      "changed": changed, "errors": errors}, ensure_ascii=False))
    return 1 if errors else 0


if __name__ == "__main__":
    raise SystemExit(main())

#!/usr/bin/env python3
"""Make a small JPEG card thumb for the project list (disk-cached by caller)."""

from __future__ import annotations

import argparse
import sys
from pathlib import Path


def main() -> int:
    p = argparse.ArgumentParser()
    p.add_argument("--src", type=Path, required=True)
    p.add_argument("--out", type=Path, required=True)
    p.add_argument("--max", type=int, default=480, help="max edge px")
    p.add_argument("--quality", type=int, default=70)
    args = p.parse_args()

    src = args.src.expanduser().resolve()
    out = args.out.expanduser().resolve()
    if not src.is_file():
        print(f"missing src: {src}", file=sys.stderr)
        return 2

    try:
        from PIL import Image
    except ImportError:
        print("Pillow not installed", file=sys.stderr)
        return 3

    out.parent.mkdir(parents=True, exist_ok=True)
    with Image.open(src) as im:
        im = im.convert("RGB")
        _r = getattr(
            getattr(Image, "Resampling", None),
            "LANCZOS",
            getattr(Image, "LANCZOS", 1),
        )
        im.thumbnail((args.max, args.max), _r)
        im.save(out, "JPEG", quality=args.quality, optimize=True)
    print(out)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

#!/usr/bin/env python3
"""Optional DWG → DXF via ODA File Converter or LibreDWG dwg2dxf."""

from __future__ import annotations

import argparse
import os
import shutil
import subprocess
import sys
from pathlib import Path


def find_oda() -> str | None:
    env = (os.environ.get("ODA_FILE_CONVERTER") or "").strip()
    if env and Path(env).is_file():
        return env
    candidates = [
        r"E:\ODA\ODAFileConverter.exe",
        r"D:\ODA\ODAFileConverter.exe",
        r"C:\ODA\ODAFileConverter.exe",
        r"C:\Program Files\ODA\ODAFileConverter\ODAFileConverter.exe",
        r"C:\Program Files (x86)\ODA\ODAFileConverter\ODAFileConverter.exe",
        "/usr/bin/ODAFileConverter",
        "/usr/local/bin/ODAFileConverter",
    ]
    for c in candidates:
        if Path(c).is_file():
            return c
    return shutil.which("ODAFileConverter")


def find_dwg2dxf() -> str | None:
    env = (os.environ.get("DWG2DXF") or "").strip()
    if env and Path(env).is_file():
        return env
    return shutil.which("dwg2dxf")


def convert_dwg_to_dxf(dwg: Path, out_dxf: Path) -> Path:
    dwg = dwg.resolve()
    out_dxf = out_dxf.resolve()
    out_dxf.parent.mkdir(parents=True, exist_ok=True)
    if dwg.suffix.lower() == ".dxf":
        if dwg.resolve() != out_dxf.resolve():
            shutil.copy2(dwg, out_dxf)
        return out_dxf

    oda = find_oda()
    if oda:
        # ODAFileConverter <in> <out> <version> <type> <recurse> <audit>
        # type: ACAD2018 DXF
        in_dir = dwg.parent
        out_dir = out_dxf.parent
        cmd = [
            oda,
            str(in_dir),
            str(out_dir),
            "ACAD2018",
            "DXF",
            "0",
            "1",
            str(dwg.name),
        ]
        subprocess.run(cmd, check=False, capture_output=True, text=True, timeout=180)
        # ODA writes same stem .dxf into out_dir
        produced = out_dir / (dwg.stem + ".dxf")
        if produced.is_file():
            if produced.resolve() != out_dxf.resolve():
                shutil.copy2(produced, out_dxf)
            return out_dxf

    dwg2 = find_dwg2dxf()
    if dwg2:
        subprocess.run(
            [dwg2, "-o", str(out_dxf), str(dwg)],
            check=True,
            capture_output=True,
            text=True,
            timeout=180,
        )
        if out_dxf.is_file():
            return out_dxf

    raise RuntimeError(
        "无法转换 DWG→DXF。请安装 ODA File Converter（设 ODA_FILE_CONVERTER）"
        "或 LibreDWG dwg2dxf，或直接上传 DXF。"
    )


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser()
    p.add_argument("--input", required=True)
    p.add_argument("--output", required=True)
    args = p.parse_args(argv)
    try:
        out = convert_dwg_to_dxf(Path(args.input), Path(args.output))
    except Exception as e:
        print(f"CAD_CONVERT_FAIL {e}", file=sys.stderr)
        return 2
    print("CAD_CONVERT_OK", out)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

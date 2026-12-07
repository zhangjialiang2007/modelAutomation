"""Minimize combined frontHW + endDH error."""
from __future__ import annotations

import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "forge" / "stage4_review"))
from check_proportion_contract import measure_screen_proportions  # noqa: E402

CASE = ROOT / "workspace" / "charcoal-l-office-glass-20260827"
FACTORY = CASE / "src" / "createThingModel.js"
SPEC = CASE / "object-sculpt-spec.json"


def patch(text: str, **kw) -> str:
    for k, v in kw.items():
        text = re.sub(rf"\b{k}\s*:\s*[-+]?\d*\.?\d+(?:[eE][-+]?\d+)?", f"{k}: {v}", text, count=1)
    return text


def gate(ext: dict) -> tuple[dict, dict, int]:
    text = FACTORY.read_text(encoding="utf-8")
    for k, v in ext.items():
        text = patch(text, **{k: v})
    FACTORY.write_text(text, encoding="utf-8")
    subprocess.run([sys.executable, str(CASE / "intake" / "capture_preview.py"), "--workspace", str(CASE), "--pass-id", "blockout"], check=True, cwd=ROOT)
    r = subprocess.run([
        sys.executable, str(ROOT / "forge/stage4_review/check_proportion_contract.py"),
        "--reference", str(CASE / "reference.png"), "--render", str(CASE / "renders/blockout.png"),
        "--factory", str(FACTORY), "--spec", str(SPEC),
    ], capture_output=True, text=True, cwd=ROOT)
    ref = measure_screen_proportions(CASE / "reference.png", mode="ref")
    ren = measure_screen_proportions(CASE / "renders/blockout.png", mode="render")
    return ref, ren, r.returncode


ref0 = measure_screen_proportions(CASE / "reference.png", mode="ref")
best = None
for pavW in range(34, 68, 2):
    for mainD in range(16, 36, 2):
        for towerCx in (-8, -10, -12):
            ext = dict(
                towerCx=towerCx, towerCz=-9, mainW=18, mainH=42, mainD=mainD,
                pavW=pavW, pavH=11, pavD=16, pavFrontProud=4.5, cornerOverlap=3.5,
            )
            ref, ren, code = gate(ext)
            fh_e = abs(ren["frontHW"] - ref["frontHW"]) / ref["frontHW"]
            ed_e = abs(ren["endDH"] - ref["endDH"]) / ref["endDH"]
            combo = fh_e + ed_e
            fh_ok = fh_e <= 0.20
            ed_ok = ed_e <= 0.28
            if best is None or combo < best[0] or (fh_ok and ed_ok):
                best = (combo, ext, ren, fh_ok, ed_ok, code)
            if fh_ok and ed_ok:
                print("BOTH OK", ext, ren["endW"], ren["endDH"], ren["frontHW"])
                break
        else:
            continue
        break
    else:
        continue
    break

if best:
    combo, ext, ren, fh_ok, ed_ok, code = best
    gate(ext)
    print("BEST combo_err", combo, ext)
    print(f" endW={ren['endW']} endDH={ren['endDH']:.3f} frontHW={ren['frontHW']:.3f} fh_ok={fh_ok} ed_ok={ed_ok} exit={code}")

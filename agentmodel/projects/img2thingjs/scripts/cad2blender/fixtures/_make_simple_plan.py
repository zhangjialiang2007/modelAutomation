#!/usr/bin/env python3
import ezdxf
from pathlib import Path

p = Path(__file__).resolve().parent
doc = ezdxf.new("R2010")
doc.header["$INSUNITS"] = 6  # meters
msp = doc.modelspace()
pts = [(0, 0), (10, 0), (10, 8), (0, 8), (0, 0)]
for a, b in zip(pts, pts[1:]):
    msp.add_line(a, b, dxfattribs={"layer": "WALL"})
msp.add_line((5, 0), (5, 8), dxfattribs={"layer": "WALL"})
out = p / "simple_plan.dxf"
doc.saveas(out)
print("wrote", out)

from __future__ import annotations

import unittest
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "stage4_review"))

from check_geometry_hygiene import analyze_factory_source


BAD_FACTORY = """
function build() {
  extrudeAt(THING, root, 'hex-pod-a', hexPts, HEX_H, HEX_A_X0, 0, HEX_Z0, body, nodes);
  boxAt(THING, root, 'hex-a-facet-l', 0.35, HEX_H, 4, x, y, z, body, nodes);
  boxAt(THING, root, 'hex-a-facet-r', 0.35, HEX_H, 4, x, y, z, body, nodes);
  nodes['hex-a-facet-l'].angles = [0, 28, 0];
  nodes['hex-a-facet-r'].angles = [0, -28, 0];
  boxAt(THING, root, 'facade-hex-a-fl', 2, 4, 0.1, x, y, z, glass, nodes);
  boxAt(THING, root, 'facade-hex-a-fr', 2, 4, 0.1, x, y, z, glass, nodes);
  nodes['facade-hex-a-fl'].angles = [0, 32, 0];
  nodes['facade-hex-a-fr'].angles = [0, -32, 0];
  boxAt(THING, root, 'hex-roof-a', HEX_W, 0.2, HEX_D * 0.7, cx, cy, cz, roof, nodes);
}
"""

GOOD_FACTORY = """
function hexPodPoints() {
  return [[0,0],[11,0],[9,15],[2,15]];
}
function build() {
  const hexPts = hexPodPoints();
  extrudeAt(THING, root, 'hex-pod-a', hexPts, HEX_H, HEX_A_X0, 0, HEX_Z0, body, nodes);
  extrudeAt(THING, root, 'hex-roof-a', hexPts, 0.26, HEX_A_X0, HEX_H, HEX_Z0, roof, nodes);
  boxAt(THING, root, 'facade-hex-a', 6, HEX_H * 0.9, 0.08, cx, cy, HEX_Z1, glass, nodes);
  boxAt(THING, root, 'facade-left-front', 10, 6, 0.08, cx, cy, z, glass, nodes);
  boxAt(THING, root, 'facade-left-rear', 10, 6, 0.08, cx, cy, z, glass, nodes);
  boxAt(THING, root, 'facade-spine-rear', 40, 6, 0.1, cx, cy, z, glass, nodes);
}
"""

BLANK_BACK_FACTORY = """
function build() {
  boxAt(THING, root, 'facade-left-front', 10, 6, 0.08, cx, cy, z, glass, nodes);
  boxAt(THING, root, 'facade-hex-a', 6, 6, 0.08, cx, cy, z, glass, nodes);
  boxAt(THING, root, 'facade-right-front', 8, 8, 0.08, cx, cy, z, glass, nodes);
}
"""


class GeometryHygieneTest(unittest.TestCase):
    def test_bad_stack_fails(self) -> None:
        report = analyze_factory_source(BAD_FACTORY, path="bad.js")
        self.assertFalse(report["passed"])
        ids = {f["id"] for f in report["findings"]}
        self.assertIn("rotated-overlay-stack", ids)
        self.assertIn("extrude-plus-facet-boxes", ids)
        self.assertIn("messy-volume-stack", report["defectTags"])

    def test_clean_extrude_passes(self) -> None:
        report = analyze_factory_source(GOOD_FACTORY, path="good.js")
        self.assertTrue(report["passed"])
        self.assertEqual(report["errorCount"], 0)

    def test_blank_rear_fails(self) -> None:
        report = analyze_factory_source(BLANK_BACK_FACTORY, path="blank.js")
        self.assertFalse(report["passed"])
        self.assertIn("blank-elevation", report["defectTags"])
        ids = {f["id"] for f in report["findings"]}
        self.assertIn("blank-elevation-rear", ids)


if __name__ == "__main__":
    unittest.main()

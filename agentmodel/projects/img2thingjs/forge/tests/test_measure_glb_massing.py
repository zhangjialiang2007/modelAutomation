#!/usr/bin/env python3
"""Unit test for measure_glb_massing AABB on fixture."""

from __future__ import annotations

import json
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
FIX = ROOT / "forge" / "tests" / "fixtures" / "massing_unit_box.glb"

import sys

sys.path.insert(0, str(ROOT / "forge" / "stage1_intake"))
from measure_glb_massing import measure_glb  # noqa: E402


class TestMeasureGlbMassing(unittest.TestCase):
    def test_unit_box_aabb(self) -> None:
        self.assertTrue(FIX.is_file(), f"missing fixture {FIX}")
        result = measure_glb(FIX)
        self.assertEqual(result["schema"], "img2thingjs.glb-massing-measure.v1")
        size = result["aabb"]["size"]
        self.assertAlmostEqual(size[0], 2.0, places=3)
        self.assertAlmostEqual(size[1], 4.0, places=3)
        self.assertAlmostEqual(size[2], 3.0, places=3)
        hints = result["extHints"]
        self.assertEqual(hints["mainW"], 2.0)
        self.assertEqual(hints["mainH"], 4.0)
        self.assertEqual(hints["mainD"], 3.0)


if __name__ == "__main__":
    unittest.main()

from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "stage4_review"))

from check_proportion_contract import (  # noqa: E402
    compare,
    infer_joint_kind,
    parse_factory_ext,
    parse_factory_joint_kind,
    resolve_joint_kind,
    measure_screen_proportions,
)


FACTORY_NEAR_SQUARE = """
const EXT = {
  mainW: 18.0,
  mainD: 16.0,
  mainH: 36.0,
  pavW: 14.0,
  pavD: 17.0,
  pavH: 9.0,
  pavFrontProud: 2.0,
  sitePad: 40,
};
"""

FACTORY_SLAB_OK = """
const EXT = {
  mainW: 24.0,
  mainD: 12.0,
  mainH: 36.0,
  pavW: 14.0,
  pavD: 10.0,
  pavH: 6.0,
  pavFrontProud: 6.5,
  sitePad: 40,
};
"""


class ProportionContractTest(unittest.TestCase):
    def test_parse_factory_ext(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            path = Path(td) / "createThingModel.js"
            path.write_text(FACTORY_SLAB_OK, encoding="utf-8")
            ext = parse_factory_ext(path)
            self.assertEqual(ext["mainW"], 24.0)
            self.assertEqual(ext["pavFrontProud"], 6.5)

    def test_annex_deeper_and_joint_fail(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            path = Path(td) / "f.js"
            path.write_text(FACTORY_NEAR_SQUARE, encoding="utf-8")
            ext = parse_factory_ext(path)
        ref = {
            "frontHW": 2.0,
            "endDH": 0.4,
            "faceAspectFE": 1.5,
            "rightCropped": False,
            "topClipped": False,
            "annexHRatioScreen": 0.16,
        }
        ren = {
            "frontHW": 2.05,
            "endDH": 0.42,
            "faceAspectFE": 1.4,
            "rightCropped": False,
            "topClipped": False,
            "annexHRatioScreen": 0.25,
        }
        contract = {
            "planKind": "slab",
            "planAspect": 2.0,
            "annexVsMain": {
                "H": 0.17, "W": 0.55, "D": 0.8,
                "jointKind": "front-podium",
            },
        }
        result = compare(
            ref, ren, ext=ext, contract=contract,
            tol_front=0.2, tol_end=0.28, tol_annex=0.05,
        )
        self.assertFalse(result["pass"])
        blob = " ".join(result["reasons"])
        self.assertIn("annexD > mainD", blob)
        self.assertIn("frontProj/pavD", blob)
        self.assertIn("near-square plan", blob)

    def test_slab_factory_passes_when_screen_matches(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            path = Path(td) / "f.js"
            path.write_text(FACTORY_SLAB_OK, encoding="utf-8")
            ext = parse_factory_ext(path)
        ref = {
            "frontHW": 2.0,
            "endDH": 0.45,
            "faceAspectFE": 1.6,
            "rightCropped": False,
            "topClipped": False,
            "annexHRatioScreen": 0.17,
        }
        ren = {
            "frontHW": 2.1,
            "endDH": 0.48,
            "faceAspectFE": 1.5,
            "rightCropped": False,
            "topClipped": False,
            "annexHRatioScreen": 0.18,
        }
        contract = {
            "planKind": "slab",
            "planAspect": 2.0,
            "annexVsMain": {"H": 0.167, "W": 0.58, "D": 0.83},
        }
        result = compare(
            ref, ren, ext=ext, contract=contract,
            tol_front=0.2, tol_end=0.28, tol_annex=0.05,
        )
        self.assertTrue(result["pass"], msg=result["reasons"])

    def test_measure_synthetic_box(self) -> None:
        """White-bg dark rectangle → measurable frontHW."""
        from PIL import Image, ImageDraw

        with tempfile.TemporaryDirectory() as td:
            path = Path(td) / "ref.png"
            im = Image.new("RGB", (400, 300), (255, 255, 255))
            d = ImageDraw.Draw(im)
            # Parallelogram-ish: tall front + shorter end shelf on right of roof
            d.rectangle([80, 40, 220, 260], fill=(120, 120, 120))
            d.rectangle([220, 70, 320, 260], fill=(150, 150, 150))
            # roof step: left higher
            d.rectangle([80, 40, 220, 55], fill=(100, 100, 100))
            d.rectangle([220, 70, 320, 85], fill=(130, 130, 130))
            im.save(path)
            m = measure_screen_proportions(path, mode="ref")
            self.assertGreater(m["frontHW"], 0.5)
            self.assertGreater(m["height"], 50)

    def test_unspecified_kind_does_not_hard_fail_small_proud(self) -> None:
        """Missing jointKind must not apply the front-podium 0.55 default."""
        ext = {
            "mainW": 24.0, "mainD": 12.0, "mainH": 36.0,
            "pavW": 14.0, "pavD": 10.0, "pavH": 6.0,
            "pavFrontProud": 1.2,
        }
        ref = {
            "frontHW": 2.0, "endDH": 0.45, "faceAspectFE": 1.6,
            "rightCropped": False, "topClipped": False, "annexHRatioScreen": 0.17,
        }
        ren = {
            "frontHW": 2.1, "endDH": 0.48, "faceAspectFE": 1.5,
            "rightCropped": False, "topClipped": False, "annexHRatioScreen": 0.18,
        }
        contract = {
            "planKind": "slab",
            "planAspect": 2.0,
            "annexVsMain": {"H": 0.167, "W": 0.58, "D": 0.83},
        }
        result = compare(
            ref, ren, ext=ext, contract=contract,
            tol_front=0.2, tol_end=0.28, tol_annex=0.05,
        )
        self.assertTrue(result["pass"], msg=result["reasons"])
        self.assertIsNone(result["jointKind"])
        blob = " ".join(result["notes"])
        self.assertIn("jointKind missing", blob)
        self.assertNotIn("frontProj/pavD", " ".join(result["reasons"]))

    def test_side_l_small_proud_passes_joint(self) -> None:
        ext = {
            "mainW": 8.4, "mainD": 13.0, "mainH": 30.0,
            "pavW": 22.0, "pavD": 11.0, "pavH": 16.0,
            "pavFrontProud": 1.1,
        }
        ref = {
            "frontHW": 2.0, "endDH": 0.7, "faceAspectFE": 0.9,
            "rightCropped": False, "topClipped": False, "annexHRatioScreen": 0.5,
        }
        ren = {
            "frontHW": 2.1, "endDH": 0.72, "faceAspectFE": 0.9,
            "rightCropped": False, "topClipped": False, "annexHRatioScreen": 0.52,
        }
        contract = {
            "planKind": "L-slab",
            "annexVsMain": {
                "H": 0.533, "W": 2.619, "D": 0.846,
                "jointKind": "side-l",
            },
        }
        result = compare(
            ref, ren, ext=ext, contract=contract,
            tol_front=0.2, tol_end=0.28, tol_annex=0.05,
        )
        self.assertTrue(result["pass"], msg=result["reasons"])
        self.assertEqual(result["jointKind"], "side-l")

    def test_side_l_large_proud_fails_front_stack(self) -> None:
        ext = {
            "mainW": 8.4, "mainD": 13.0, "mainH": 30.0,
            "pavW": 22.0, "pavD": 11.0, "pavH": 16.0,
            "pavFrontProud": 7.2,
        }
        ref = {
            "frontHW": 2.0, "endDH": 0.7, "faceAspectFE": 0.9,
            "rightCropped": False, "topClipped": False, "annexHRatioScreen": 0.5,
        }
        ren = {
            "frontHW": 2.1, "endDH": 0.72, "faceAspectFE": 0.9,
            "rightCropped": False, "topClipped": False, "annexHRatioScreen": 0.52,
        }
        contract = {
            "planKind": "L-slab",
            "annexVsMain": {
                "H": 0.533, "W": 2.619, "D": 0.846,
                "jointKind": "side-l",
            },
        }
        result = compare(
            ref, ren, ext=ext, contract=contract,
            tol_front=0.2, tol_end=0.28, tol_annex=0.05,
        )
        self.assertFalse(result["pass"])
        blob = " ".join(result["reasons"])
        self.assertIn("front-stack", blob)
        self.assertIn("frontProj/pavD", blob)

    def test_infer_not_front_podium_is_side_l(self) -> None:
        self.assertEqual(
            infer_joint_kind(
                "side-by-side L: WX0≈TX1, WZ1≈TZ1; NOT front podium"
            ),
            "side-l",
        )
        self.assertEqual(infer_joint_kind("front podium at left-front"), "front-podium")
        kind = resolve_joint_kind({
            "annexVsMain": {
                "joint": "side-by-side L: WX0≈TX1; NOT front podium",
            }
        })
        self.assertEqual(kind, "side-l")

    def test_parse_factory_joint_kind(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            path = Path(td) / "f.js"
            path.write_text(
                "const EXT = {\n  mainW: 8,\n  jointKind: 'side-l',\n  pavD: 11,\n};\n",
                encoding="utf-8",
            )
            self.assertEqual(parse_factory_joint_kind(path), "side-l")


if __name__ == "__main__":
    unittest.main()

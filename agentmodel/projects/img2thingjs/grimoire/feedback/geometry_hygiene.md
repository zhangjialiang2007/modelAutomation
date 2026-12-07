# Geometry hygiene (anti–messy volume stack + duplicate faces)

Lesson from **orange-atrium-campus** hex bays: agents “fixed” faceted pods by stacking
`ExtrudeShape` **plus** yaw-rotated thin `Box` facets **plus** angled glass panels and a
rectangular roof slab. The render looked **scrambled** (clipping, skewed roofs, shard walls)
even though each piece was locally intentional.

Lesson from **terracotta-blue-atrium** GLB export: one wall exploded into **many parallel
planes** in Blender — primary `mass-*` Boxes had `style.image` (maps on **all six** faces)
**and** near-coplanar `facade-*-rear/side` thin panels repeated the same elevation. Preview
hid it; export did not.

## Rule (hard — after factory write / before claiming a visual pass)

Run:

```bash
python forge/stage4_review/check_geometry_hygiene.py workspace/<case>/src/createThingModel.js
```

**FAIL** if the factory hits any of:

| Anti-pattern | Why it looks messy / breaks export | defectTag |
| --- | --- | --- |
| Extrude bay **+** `*-facet-*` Boxes with `.angles` yaw | Thin walls poke through the Extrude | `messy-volume-stack` |
| Multiple `facade-*-fl` / `facade-*-fr` with yaw | Glass fans clip white mass | `messy-volume-stack` |
| Rectangular `Box` roof on Extrude plan | Roof silhouette ≠ bay plan | `roof-plan-mismatch` |
| `mass-*` (or Extrude body) **with** `style.image` **and** `facade-*` overlays | Six mapped mass faces + thin panel = coplanar stack in GLB | `duplicate-faces` |
| Mapped `glass-*` volume **and** mapped `facade-*-front` on same opening | Double glass wall | `duplicate-faces` |

## Correct pattern

### Volumes vs facades (Face Uniqueness)

1. Primary mass / Extrude body: **color only** — no facade albedo `image`.
2. Each visible elevation: **exactly one** textured thin panel (`facade-*-front/side/rear`).
3. Glass: **one** node per opening (volume **or** panel, not both mapped).
4. Do not rely on ε≈0.05 offsets to “fix” z-fighting — delete the duplicate layer.
5. Neighboring bay contact planes: do not also insert a side facade into the joint.

### Extrude bays

1. **One** `ExtrudeShape` (or one Extrude + thin Extrude roof with the **same** `selfPlanePoints`).
2. Facade: **1 flush** textured panel on a plan-parallel edge (no yaw), or texture on a thin panel only.
3. Do **not** reinforce Extrude facets with rotated Boxes.

## Agent checklist

- After every `createThingModel.js` edit that touches Extrude / facade / bay volumes → run hygiene check.
- Hygiene FAIL ⇒ `refine-code` only (delete overlays / strip mass maps); do not unlock the next pass or claim ≥0.95.
- Before claiming GLB-ready: mentally explode one wall — you should see **one** elevation mesh, not a deck of cards.
- Vision review may still score materials high while volumes look “messy” or export is invalid — this gate catches that class of defect **without** relying on pixel scores.

Canonical skill: `.cursor/skills/img2thingjs/SKILL.md` → **Face Uniqueness** + **Geometry Hygiene**.  
Related: `primitive_selection.md`, `texture_vs_geometry.md`.

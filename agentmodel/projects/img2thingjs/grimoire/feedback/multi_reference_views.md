# Multi-reference views (多张不同角度参考图)

**User preference (v0.2.71+):** users may attach **multiple** photos of the same building
from different angles. img2thingjs is still **code reconstruction**, not photogrammetry.

Canonical: skill § **Multi-reference views** · § **Four-elevation mode**.

## Roles

| Role | File | Used for |
| --- | --- | --- |
| **Primary** | `reference.png` | Locked camera, capture viewport size, Step A proportion/camera gates, default underlay target |
| **Elevation / secondary** | `references/<id>.png` | Step B+ **per-face** structure / form / material; fill faces not visible on primary |

## Four-elevation mode (正/背/左/右)

**Trigger:** filenames or user labels identify **正面 / 背面 / 左面 / 右面**.

### Fixed axes (immutable)

| 立面 | Axis |
| --- | --- |
| 正面 | **+Z** |
| 背面 | **−Z** |
| 左面 | **−X** |
| 右面 | **+X** |

### Hard rules learned from charcoal-cream-split-tower

1. **Filename > upload order** — Chinese stems (`正面.jpg` …) decide the face; never mount by attachment order.
2. **Elevation photos do not drive camera** — keep Ortho 32°/45° lock on primary; inspect faces with the preview **axis gizmo** (±X/±Z click) + ref strip, do **not** thrash `REF_CAM`.
3. **Step B+ is per-face** — structural / form / material each axis must match **that** elevation image. Do not paint all four faces from the primary sheet.
4. **When all four exist, do not invent** — § Complete Unseen Elevations is for **missing** faces only.
5. **Wrong L/R feel** is often “corner camera shows −X+Z while user selected 右面 strip” — explain/gizmo; only remount if filename↔axis mapping is wrong (axes themselves stay fixed).

Factory header must record:

```text
Orientation FIXED: 正面=+Z 背面=-Z 左面=-X 右面=+X
```

Preview gizmo labels: `FIXED_AXIS_LABELS` in `templates/preview/src/axisGizmo.js`.

## Manifest

Case-root `references.json`:

```json
{
  "schema": "img2thingjs.references.v1",
  "primaryId": "primary",
  "views": [
    { "id": "primary", "path": "reference.png", "file": "reference.png", "role": "primary",
      "label": "正面", "axis": "+Z", "sourceName": "正面.jpg" },
    { "id": "rear", "path": "references/rear.png", "file": "references/rear.png",
      "label": "背面", "axis": "-Z", "sourceName": "背面.jpg" },
    { "id": "left", "path": "references/left.png", "file": "references/left.png",
      "label": "左面", "axis": "-X", "sourceName": "左面.jpg" },
    { "id": "right", "path": "references/right.png", "file": "references/right.png",
      "label": "右面", "axis": "+X", "sourceName": "右面.jpg" }
  ],
  "worldMapping": { "正面": "+Z", "背面": "-Z", "左面": "-X", "右面": "+X" }
}
```

Always write both `path` and `file` (preview `refSrc` accepts either).

Init:

```bash
python scripts/init_workspace.py <case> \
  --reference <正面.png> \
  --extra-reference <背面.jpg@rear> \
  --extra-reference <左面.jpg@left> \
  --extra-reference <右面.jpg@right> \
  --massing-glb <optional.glb>
```

Then **verify** `references.json` axes against the fixed table (init `@left` is only an id).

## Pipeline

| Stage | Primary | Elevations |
| --- | --- | --- |
| Step A camera / EXT | Primary only (or GLB AABB) | Never flip camera; never rewrite EXT from side photos |
| structural / form / material | Visible cues on primary | **Each axis ← its elevation image** |
| QC capture | Primary size / default cmp | Optional face cmp after gizmo snap; camera contract unchanged |

## Anti-patterns

| Wrong | Right |
| --- | --- |
| Mount faces by upload order | Parse 正面/背面/左面/右面 filenames |
| Flip `side`/`azim` so 3D “matches” left photo | Axis gizmo + ref strip; keep `REF_CAM` |
| One front map on all four facades | Per-axis maps / structure |
| Average sizes across all photos into EXT | Primary (or GLB) metrics only |
| Invent rear when `背面.jpg` exists | Build rear from `背面` |
| Swap ±X because “feels mirrored” under corner view | Re-check with +X/−X ortho snaps first |

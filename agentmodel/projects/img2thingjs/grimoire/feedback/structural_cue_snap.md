# Structural cue snap (结构部件不许悬空)

Lesson (`editor-mass-20260904`): structural-pass used heuristic offsets → user red-box
「部件悬空」— porch posts short of soffit (`postH * 0.92`), entrance canopy floating
(`stubTop + 0.35`).

Canonical skill: `.cursor/skills/img2thingjs/SKILL.md` → **Structural cue snap** (v0.2.75).

## Rule (hard)

**`cue-*` must kiss adjacent mass faces.** No invented air gaps.

| Do | Do not |
| --- | --- |
| Column height = full recess (floor → soffit) | `postH * 0.92` / `* 0.95` leaving a visible gap |
| Canopy Y = roof/top + half thickness | `stubTop + 0.35` literal float |
| Canopy back edge meets wall | Slab hovering away from mass |
| Posts Z mid-recess under overhang | Posts at outer `zFront` floating in void |

口令：**结构部件不许悬空；cue 必须贴齐相邻面。**

## Also: submerged ≠ floating

Lesson (`editor-mass-20260904` rear): columns placed at `zRear + ε` while podium only
inset on **+Z** → cols sit **inside solid mass** (“淹没”).

| Symptom | Cause | Fix |
| --- | --- | --- |
| Float | cue gaps to floor/soffit/wall | Snap heights / flush canopy |
| Submerged | cue in “void coords” but host mass still full-depth on that axis | **Carve inset on that axis first**, then place cols in the void |

口令：**先挖虚空，再放柱；只摆柱不 inset = 淹没。**

# Per-face structure cues (一面一图)

Lesson (`editor-mass-20260904`): rear **cylindrical colonnade / pilotis** was built on
camera-facing **+Z front** because the agent treated “ground has a recess” as “recess on
the preview front.” User red-boxed the columns: 这是背面结构，怎么变成正面了.

Canonical skill: `.cursor/skills/img2thingjs/SKILL.md` → **Feature ownership before mesh**
(v0.2.74) · **Four-elevation mode**.

## Rule (hard)

**先挂面，再写 `cue-*` / inset。**

| Do | Do not |
| --- | --- |
| Before structural: write **cue → elevation photo → axis** | Dump every recess onto +Z because that faces the locked camera |
| Colonnade visible only on rear → inset / columns on **−Z** | Copy rear pilotis onto front “to make structure look done” |
| Front dark podium + shallow setback from **front** photo only | Assume `+Z` = “all structure dump side” |
| Verify with axis gizmo: +Z vs front sheet, −Z vs rear sheet | Cross-face invent when that face’s photo exists |

口令：**一面一图；柱廊在 rear 就挂 −Z；不要把「地面有凹」默认做成正面。**

## Defect tag

`wrong-elevation-axis` — cue / colonnade / banding language on the wrong world axis.

## Related

- `grimoire/feedback/unseen_elevations.md` — invent **only when that face is missing**
- `grimoire/feedback/editor_massing_handoff.md` — envelope freeze ≠ wrong-face recess
- Skill § **Complete Unseen Elevations** — opposite of this rule when four faces exist

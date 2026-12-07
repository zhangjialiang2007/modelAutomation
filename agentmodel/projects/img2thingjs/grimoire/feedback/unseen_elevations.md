# Complete unseen elevations (no blank backs)

Lesson from modern-tower-annex: the locked review camera showed a finished front, but
orbiting to the rear revealed empty charcoal / cream slabs. Users reject blank backs.

## Rule (hard)

**场景的背面没有效果时，需要根据正面效果自行补充，而不是空着。**

A single reference photo hides rear and far-side elevations. That limits **metric** certainty,
but it does **not** allow shipping blank walls. After visible-side identity details exist,
**invent secondary faces from the same facade language** so orbit / scene integration looks
complete.

Canonical skill section: `.cursor/skills/img2thingjs/SKILL.md` → **Complete Unseen Elevations**.

## What to invent

| Visible on reference | Apply to unseen faces |
| --- | --- |
| Louvers / mullion grid / floor bands | Rear (-Z) with same storey rhythm (may be slightly simpler) |
| Side window columns | Opposite side face |
| Wing punched windows | Wing rear / secondary faces |
| Glass podium curtain grid | Podium rear / side mullions |
| Annex openings | Small windows on secondary elevations |

## Rules

1. Invent from **front language** — bay density, banding, window size, materials. Do not invent
   a conflicting style.
2. Secondary faces may be **simpler** (fewer bays) but must still read as the same building.
3. During form/material review, capture at least one **rear / opposite-side** shot.
   Blank backs → `defectTags: blank-elevation` and `refine-code`.
4. Proportion + outline gates still come first — do not detail backs while Priority 0–1 fails.
5. **Static gate:** after factory edits run
   `python forge/stage4_review/check_geometry_hygiene.py workspace/<case>/src/createThingModel.js`
   — front facade panels without any `facade-*-rear/back` → **FAIL** `blank-elevation`.

## Naming convention (architecture factories)

| Face | Preferred node name |
| --- | --- |
| Reference front | `facade-*-front` / `facade-hex-a` |
| Unseen rear (−Z typical) | `facade-*-rear` / `facade-spine-rear` |
| Far side | `facade-*-end` / `facade-*-side` |

## Anti-patterns

| Wrong | Right |
| --- | --- |
| Only detail the locked-camera front | Detail all orbit-visible faces |
| Leave rear as solid color slab | Mirror louvers / windows / mullions from front |
| Invent a totally different rear style | Same language, optional simpler density |
| Claim “single-view so backs stay empty” | Single-view limits metrics, not presence of facade |

## Related

- Massing order: `massing_first.md`
- Scoring: `likeness_gate.md`
- Camera lock: `camera_match.md`

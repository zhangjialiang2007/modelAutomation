# Form relief — 造型阶段凹凸（依参考图，勿写死）

**Lesson case:** `grey-tower-glass-pavilion-20260821` — user: “墙面太平整了，缺少结构凹凸细节，在造型阶段给我补充一下”.

That case used setback / proud piers / few fins / colonnade / hollow roof / pavilion mullions because **that reference** showed them. Treat it as a **vocabulary example**, not a mandatory package for every building.

## Problem

Flat `facade-*` image planes (even with good maps) read as **paper-thin walls** when the reference has real depth.  
Material-pass maps alone cannot invent missing **silhouette depth** — relief belongs in **form-refinement**, not material-pass.

## Rule (reference-driven)

1. Read **this** `reference.png` → write a short **depth cue list** (only what is visible).
2. Implement **only** those cues as `relief-*` / `cue-*` / mass setbacks.
3. **Do not** hardcode or copy sibling-case relief (no default “always piers + fins + pergola”).
4. If the reference is flush / map-only depth → maps can suffice; say so. If the sheet shows recess / proud frames / roof voids and the model is still a flat quad → form-refinement is **not** done.

## Vocabulary (examples — pick from ref)

| If reference shows… | Possible geometry |
| --- | --- |
| Base / podium recess, colonnade | Split `mass-*`; columns in void |
| Proud bay frames / inset panels | Outer piers + inset `facade-bay-*` |
| Sparse **vertical** ribs that read in silhouette | Few fins — **not** floor bands |
| Hollow roof / pergola / trellis | Frame walls + beams |
| Annex glass outer mullions | Proud mullions; dense grid on map |
| End-wall reveal | Thin lip + inset panel |
| Dense window grid / floor banding lines | **Map only** (no `relief-*-groove` / cornice / sill strips) |

## Forbidden

| Wrong | Right |
| --- | --- |
| Same relief checklist on every case | Depth cues from **this** reference only |
| Default tower **horizontal strips** (`relief-tower-groove*`, `groove-tower-*`, `relief-tower-cornice`, `relief-tower-sill`, `relief-*-band`) | Skip; paint storey lines in material-pass |
| Detail absent from the sheet | Skip or map-only |
| 100+ Box fins for window grid | Dense grid on **facade map** |
| `style.image` on `mass-*` | One `facade-*` panel per elevation |
| Add relief during `material-pass` | Stay on / drop to `form-refinement` |
| Coplanar duplicate shells | Run `check_geometry_hygiene.py` |

## Factory sketch

```js
function buildFormRelief(parent, passId) {
  if (!passAtLeast(passId, 'form-refinement')) return;
  // From THIS case's depth-cue list only — omit builders the ref does not need.
}
```

## QC

- Capture `--pass form-refinement`; cmp depth families should match the reference.
- `check_geometry_hygiene.py` PASS.
- If user says “还是太平” → re-read the reference; add **one missing cue family**, not a generic detail dump.

## Related

- `grimoire/feedback/texture_vs_geometry.md` — when to map vs mesh
- `grimoire/feedback/geometry_hygiene.md` — coplanar / facet stacks
- Skill: `.cursor/skills/img2thingjs/SKILL.md` § Form relief
- Handbook: `.cursor/skills/img2thingjs/SKILL.md` § Form relief

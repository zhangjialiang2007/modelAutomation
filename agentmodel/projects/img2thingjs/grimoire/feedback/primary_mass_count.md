# Primary mass count (Step A — clay silhouette)

Lesson: **`grey-louver-stepa-20260827`** — agent shipped **3** Step A blocks
(`mass-tower` + `mass-wing` + `mass-pavilion`) when the reference has **2** building
solids: one unified grey tower + one glass pavilion. User red-box on the extra right
`mass-wing`.

## Rule (hard)

**Step A counts outer silhouette solids only.** Ignore paint, glass vs grey, window type,
louver fields, and facade recesses. If the whole building were one clay color, how many
separate convex chunks remain?

## Root cause (grey-louver-stepa)

| Misread | Reality |
| --- | --- |
| Central louver recess = “left tower half” | Facade depth cue → form / map |
| Right punched-window bay = `mass-wing` | Same footprint as main tower → widen `mainW` |
| Podium step / wider base = `mass-main-base` | Same grey monolith → **one** envelope (`white_clay_envelope.md`) |
| Iso end-face reads as “side building” | End elevation band, not plan-offset wing |
| Prior case pattern “tower + wing + pavilion” | This ref = **tower + pavilion only** |

## Clay silhouette test (mandatory before spec + factory)

1. Mentally render **one clay color** on **this** `reference.png`.
2. Count **building** solids (exclude `site-pad`).
3. Write count + one-line evidence in spec `primaryMassing` and factory header Q2.
4. If count > 2, each extra solid needs **plan** proof: height break, detach offset, or
   separate pavilion — not “different windows on the same box.”

## Spec contract

```json
"primaryMassing": {
  "count": 2,
  "nodes": ["mass-main", "mass-pavilion"],
  "claySilhouetteTest": "one tall monolith + one low glass pod; shared roof line on tower",
  "splitsRejected": [
    "central louver recess → form cue",
    "right window bay → facade band on same footprint"
  ]
}
```

`componentTree` macro masses must match `count` and `nodes`. `site-pad` is not counted.

## Factory contract

- Step A: `site-pad` + **N** `mass-*` primaries where N = `primaryMassing.count`.
- Forbidden names when not in spec: `mass-wing`, `mass-annex-*` glued for facade bands.
- Merge rule: if two greys share **same bottom, top, and plan footprint** → **one** `mass-main`.

## First cmp gate (before proportion loops)

**Block count OK?** User / agent counts blocks on cmp vs reference. Wrong count → delete /
merge masses; do not tune W/D/H until count matches.

## Anti-patterns

| Wrong | Right |
| --- | --- |
| `mass-tower` + `mass-wing` for window/louver bands | One `mass-main` full tower width |
| Split central recess into two boxes | Single envelope; recess in Step B / form |
| `mass-main-tower` + `mass-main-base` for podium step | **One** `mass-main` white envelope |
| `nodes 4` = pad + 3 buildings when ref has 2 | pad + 2 buildings |
| Q2 answered from image caption “tower + wing” | Q2 from clay squint on **this** ref |

Detail: skill § **Clay silhouette test**, § **Facade band ≠ second solid**.

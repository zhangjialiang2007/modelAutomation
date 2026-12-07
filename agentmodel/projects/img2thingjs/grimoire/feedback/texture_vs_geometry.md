# Texture vs geometry (lightweight models)

Lesson from modern-tower-annex: hundreds of louver / mullion / window **Box** instances
matched the front camera but blew up node count and still looked heavier than a textured slab.
Users expect **lightweight** ThingJS props — prefer maps when the detail does not change silhouette.

## Rule (hard)

**能用贴图表达的，就用贴图表达（尤其是外立面结构比较多的），避免节点数量过多。**

Same as: **有些结构可以用贴图来代替的就不要用几何来创建；模型要尽可能轻量化。**

Agents must run a **Texture-vs-Geometry judgment** before coding repetitive facade / surface
detail. Curtain-wall grids, louvers, punched window fields, floor banding, and similar
**planar repeating patterns** default to **albedo (and optional roughness) maps on a few
slabs** — not one Box per mullion / fin / window.

Canonical skill section: `.cursor/skills/img2thingjs/SKILL.md` → **Texture vs Geometry**.

## Node budget (architecture props)

| Scope | Target |
| --- | --- |
| Whole building prop (typical) | Prefer **dozens** of nodes, not hundreds |
| One elevation facade field | **1–3** textured panels, not 40–200 boxes |
| Soft fail signal | One face would need **>~20–30** near-identical boxes → **must** use texture |

Dense exterior structure (百叶 / 幕墙 / 窗格阵列) is the **primary** place to apply this rule.
Do not “improve likeness” by adding geometric fin farms after massing is locked.

## Judgment logic

Ask, in order:

1. **Does it change the silhouette / massing outline?**  
   Yes → **geometry** (or Extrude). No → prefer **texture**.
2. **Is it a dense planar repeat** (curtain wall, louvers, window grid, waffle roof top)?  
   Yes → **texture** on the face slab / thin panel. **Especially exterior facades.**
3. **Is it a unique identity mass** (portico canopy thickness, wing offset, annex volume,
   roof garden *volume*, blue door block)?  
   Yes → **geometry** (keep few nodes).
4. **Would N instances exceed ~20–30 near-identical boxes for one face?**  
   Yes → **texture** (mandatory).
5. **Does the user / skill demand lightweight / scene integration?**  
   Bias harder toward maps.

| Prefer texture | Prefer geometry |
| --- | --- |
| Curtain-wall / louver / mullion grids | Primary mass W/D/H volumes |
| Dense punched window fields | Distinct wing / podium / annex masses |
| Floor banding, panel joints | Portico depth, canopy thickness, piers |
| Waffle / skylight grid on a flat roof | Roof garden planter **volume** (simple slab OK) |
| Side-face window columns | Blue door / vestibule as readable cue volumes |

## Implementation pattern (ThingJS)

```js
// Paper-thin flush face panel + map — not 100 louver boxes. Mass stays unmapped.
// 薄板要尽可能贴合，不要太厚 — PANEL_T scales with scene (small GLB ~0.003–0.008; never copy 0.08 blindly).
const PANEL_T = Math.min(0.06, 0.005 * Math.min(width, depth));
const mass = new THING.Box(width, height, depth, {
  parent, name: 'mass-wing',
  position: [cx, cy, cz],
  style: { color: '#8B5A4A', roughness: 0.9 }, // no image on mass
});
const panel = new THING.Box(width * 0.995, height * 0.995, PANEL_T, {
  parent, name: 'facade-front',
  position: [cx, cy, zFace + PANEL_T / 2],
  style: { color: '#5A6066', image: assetUrl(base, 'facade_louver.png'), roughness: 0.85 },
});
```

- Keep **massing boxes** untextured or lightly colored; put maps on **face panels**
  in form/material (front / side / rear / cream / glass — still few panels).
- **薄板要尽可能贴合，不要太厚** — if the sheet reads as a second thick shell, shrink `PANEL_T`
  (see skill § Face Uniqueness · Panel thickness).
- **Never** put `style.image` on the mass **and** also add a `facade-*` panel on the same
  elevation (GLB export shows parallel duplicate walls — see Face Uniqueness in the skill /
  `geometry_hygiene.md`).
- Generate or crop maps under `workspace/<case>/assets/` only if needed; pass `options.assetBase` for Earth apps.
- **Preferred (flexible):** factory Canvas — `createElement('canvas')` + `make*Map` + `toDataURL` → `facade-*` `style.image`; tune cols/rows/colors per elevation in code.
- **Legacy optional:** `gen_facade_maps.py` preset PNGs into `assets/` (not photo-sampled; less flexible).
- **Forbidden:** `reference.png` / `references/*` as albedo.
- Capture front **and** rear after switching to maps — textures must exist on unseen elevations too.

## Anti-patterns

| Wrong | Right |
| --- | --- |
| One Box per louver / mullion / window | One textured panel per elevation |
| 200+ nodes for a single facade | Dozens of nodes for whole building |
| Geometric fin farm to chase likeness | Texture rhythm + correct massing |
| Texture on silhouette-critical steps | Geometry for massing / deep recesses |
| Default to `gen_facade_maps.py` for every case | Factory Canvas `make*Map` tuned to **this** ref |
| Skip maps because “procedural only” | Canvas / authored maps still count as code-built |
| `mass-*` + `image` **and** `facade-*` overlay | Mass color-only; **one** mapped panel per face |
| Mapped glass volume + mapped glass panel | One glass node only |
| Thick facade slab (`PANEL_T` copied as `0.08` on a ~2u scene) | Paper-thin flush skin; thickness scales with mass |

## Related

- Massing proportions first: `massing_first.md`
- Unseen elevations: `unseen_elevations.md`
- Material realism when maps are used: `shading_realism.md`

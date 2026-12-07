# Form ≠ material maps (造型不上贴图)

Lesson (`editor-mass-20260904`): agent put `style.image` (fin / window grids) on
`facade-*` inside `form-refinement`. User clicked the **造型** stage chip and saw a
finished texture wall — “造型阶段为什么就有材质了”.

Canonical skill: `.cursor/skills/img2thingjs/SKILL.md` → **Form relief** · **Form ≠ material maps** (v0.2.75) · **Material Pass Freeze**.

## Rule (hard)

| Pass | Allowed | Forbidden |
| --- | --- | --- |
| `form-refinement` | Relief / setbacks; create `facade-*` panels; **solid face colors** | `style.image` louver / window / elevation maps |
| `material-pass` | Attach `style.image` on **existing** panels; `MAT` polish | New recess geometry / `EXT` edits |

```js
if (passAtLeast(passId, 'form-refinement')) buildFormFacades(root, nodes); // no maps
if (passAtLeast(passId, 'material-pass')) applyMaterialPass(nodes, maps);  // maps here
```

口令：**造型建板不上图；材质上图不改形。**

## Why staged preview cares

Stage chips switch `passId`. If form already mounts maps, **造型** and **材质** look the
same — the chip contract is broken.

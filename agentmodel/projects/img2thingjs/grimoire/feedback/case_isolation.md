# Case isolation (no sibling workspace reuse)

## Rule (hard)

**每一次重建任务都是独立的。不要去参考 `workspace/` 里其它项目，即使看起来一模一样。**

Each `/img2thingjs` job owns one case folder. The only visual ground truth is **that** case’s
`reference.png` (plus user-attached images for this turn). Sibling cases under `workspace/`
are **out of scope** for geometry, camera, materials, and assets.

## Allowed vs forbidden

| Allowed | Forbidden |
| --- | --- |
| `templates/preview/`, `scripts/init_workspace.py`, forge pipeline scripts | Reading `workspace/other-case/src/createThingModel.js` to copy massing |
| `grimoire/feedback/*` process lessons (gates, anti-patterns) | Copying another case’s `REF_CAM`, extents, Extrude paths, or textures “because same building” |
| `.agent/sdk/thingjs-primitives.md` API notes | Diffing two cases to “match” an older rebuild |
| New intake → new assessment → new factory for **this** image | Continuing an old case folder when the user attached a **new** reference without saying so |

## Why

Agents previously reused L-office / clay-* factories when a new image looked similar, which
scrambled cameras, proportions, and identity features. Isolation forces camera-first and
massing-first against the **current** reference.

Canonical: `.cursor/skills/img2thingjs/SKILL.md` → **Case Isolation**.

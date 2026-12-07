# Primitive selection (anti–Box-default)

Lesson from clay-villa and similar architecture rebuilds: **do not reconstruct a polygonal
building as a pile of `THING.Box`.** Likeness ≥0.90 needs the plan outline to match; boxes
cannot express U-recesses, stepped setbacks, and curved bays without looking generic.

## Rule

Before writing `createThingModel.js`:

1. Trace the **plan silhouette** from the reference (steps / notches / curves / voids).
2. Non-rectangle plan → **`ExtrudeShape`** (`selfPlanePoints`, arcs as dense samples).
3. Use `Box` only for true rectangular parts (lintels, frames, racks, short wall segments).
4. Prefer one Extrude for the main mass over many glued boxes.
5. **Massing first** — lock that Extrude outline to the reference parapet before window /
   ornament passes (`grimoire/feedback/massing_first.md`).

## Quick map

| Reference reads as… | Prefer |
| --- | --- |
| Jagged / L / U / stepped footprint | `ExtrudeShape` |
| Semi-cylinder wing / drum | Extrude arc **or** `Cylinder` |
| Crescent canopy (plan) | Thin Extrude crescent |
| Parapet / courtyard wall ring | Extrude + `selfPlaneHoles` |
| Axis-aligned slab only | `Box` |

## Fail the likeness gate if

- Reference plan is polygonal but render mass is a single rectangle (or obvious box collage).
- Curved identity features are fans of rotated boxes.

Canonical skill section: `.cursor/skills/img2thingjs/SKILL.md` → **Primitive Selection**.  
API notes: `.agent/sdk/thingjs-primitives.md`.

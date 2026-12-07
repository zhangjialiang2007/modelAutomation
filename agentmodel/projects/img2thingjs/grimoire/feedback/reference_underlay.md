# Reference underlay (底图叠层)

**User preference (v0.2.69+):** 底图**默认关闭**。全幅 `#ref-underlay` 仍随模板提供；需要对边时再开
（工具栏「底图」或 `?underlay=1`）。左右并排 cmp 仍是主存档。

Lesson from `grey-louver-tower-pavilion-20260828`: same-pixel underlay makes silhouette / joint
mismatch obvious **when enabled**.

Lesson from `charcoal-l-tower-wing-blockout-20260828`: when underlay is ON during align, chat
must still say **占位≠成品** and **EXT 冻结**. Do not treat the placeholder blob as finished
massing.

Lesson (v0.2.69): user requested **do not default-open underlay**.

Canonical: skill § **Reference underlay** / § **Sequential underlay massing**.

## Rule (hard)

**底图默认关；需要对边再开。** Underlay is an optional same-pixel red-box surface.
It does **not** replace `proportionContract` / gates / cmp archive. While underlay ON and
camera aligning, **EXT stays frozen** (only `REF_CAM`).

| Do | Do not |
| --- | --- |
| Preview default **OFF**; enable toolbar / `?underlay=1` | Default-ON on every load |
| Use underlay when same-pixel overlay helps | Claim underlay is mandatory every session |
| Semi-transparent masses over ref α≈0.25–0.45 when ON | Opaque masses hiding the ref |
| Align **one primary at a time** after EXT unlock | Nudge all placeholders as “finished” |
| Match viewport to `reference.png` size for capture | Different aspect → meaningless edges |
| Keep cmp + QC as evidence | Claim ship from underlay alone with no archive |

## Priority order (Step A)

1. Camera-prop placeholders → lock **angles** (elev/azim/side; underlay opt-in for landmarks; **`target` still OK**)
2. **Site pad completely overlaps** ref site (`MASS_BUILD='pad'`) — translation → **`target` first**, then `padW/D` / `padCx/Cz` (underlay optional)
3. Unlock building EXT → sequential: main envelope → each annex (contract → one-axis EXT / placement)
4. Capture `?clean` + cmp + scripts (archive; clean has underlay OFF)

## Preview (hard)

`templates/preview/preview.html` must ship `#ref-underlay` (full-bleed `reference.png`,
toolbar **底图**, off on `?clean`). **Default OFF**. Explicit `?underlay=1|on` enables.
Corner thumb ≠ underlay. Old workspaces must re-copy from template after this change.

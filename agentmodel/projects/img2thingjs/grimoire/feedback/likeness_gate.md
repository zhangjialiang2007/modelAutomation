# Likeness gate (~95% goal)

img2thingjs: **more correction loops are allowed and expected**. Do not silently ship as
“done / 95%” without a comparison sheet. Acceptance authority is **cmp red-box + named gaps**;
the float is a goal and signal, not a fake unlock key.

## Numeric bar

| Field | Gate |
| --- | --- |
| `fidelity` / `aiVisionScore` | Aim **≈ 0.95**; below target → list gaps and ask user; never invent 0.95 |
| Identity feature scores | each critical ≥ **0.90** preferred |
| Comparison sheet | required every refine |
| Camera family | **must match reference** before geometry scores count |

Policy helper defaults: `forge/stage4_review/correction_loop.py`

- `target_fidelity=0.95`
- `max_iter=12`

Iteration ledger (**advisory**): `forge/stage4_review/iteration_ledger.py`

- Every scored capture should be a version (`reviews/iterations.json`)
- Score drop → investigate the sheet. **Hard restore** when cmp/red-box clearly regresses
- Noisy numeric drop with same-or-better sheet → keep + note; do not thrash restores
- New pass starts a new baseline so clay and material scores are not mixed

## Camera before geometry

1. Solve / lock `frameThingModelCamera` to the reference family (landmarks → side; clay/iso → ortho).
2. Capture with `lockCam` immediately before screenshot; log live pose vs `refCamera`.
3. Pad reference + render to one canvas before feature crops.
4. Only then score identity features / fidelity.

If landmarks disagree (curve on the wrong image side, gate missing from frame), choose
`refine-code` for **camera**, not for massing. Full rules: `grimoire/feedback/camera_match.md`.

## Massing before details

**基础体块的比例问题要放在第一位，不能错。体块是整个模型的基础，要多花时间打磨。**

1. **Proportion first** — primary volume W/D/H and relative sizes vs wing / podium / annex.
2. Site → whole-building Extrude (parapet outline) → massing cues only.
3. If proportions **or** footprint / parapet mismatch the reference, stay on blockout and edit
   extents / `selfPlanePoints` only — do not cut window boxes, louvers, or materials to
   “improve” the score.
4. Unlock window / ornament / material refine only after the proportion + outline gates pass.
5. **Script PASS ≠ visual width OK** — cmp / red-box beats `check_proportion_contract` exit 0;
   dirty crop/`endDH≈0` ⇒ re-measure (see `massing_first.md` § Script PASS ≠ visual width OK).
6. **Unlock Step B only after human cmp red-box OK; script PASS alone never unlocks** —
   `MASSING_PHASE='detail'` / roof cues / stubs require camera OK (or OVERRIDE) **and** red-box
   line = 是 **and** combined silhouette OK. See `massing_first.md` § Unlock Step B.
7. **材质不需要完全一致（例如色差），大体差不多就行** — do not spend correction loops on hue /
   IBL tint chase; approximate region colors are enough once massing reads.
8. **材质阶段只做材质，不动造型（Material Pass Freeze）** — once on `material-pass`, edit
   only colors/maps; never mutate `EXT` / primary masses under a material label. If boxes
   are wrong mid-material → drop to blockout, fix extents, then re-enter material.
   Canonical: skill **Material Pass Freeze** / `massing_first.md` § Material pass freeze.

Full rules: `grimoire/feedback/massing_first.md`.

## Complete unseen elevations

**场景的背面没有效果时，需要根据正面效果自行补充，而不是空着。**

Single-view limits **metric** certainty on hidden sides; it does **not** allow blank walls.
After front identity details exist, mirror the same facade language onto rear / opposite
faces. Capture a rear/opposite screenshot in form review; blank backs are a defect.

Full rules: `grimoire/feedback/unseen_elevations.md`.

## Texture vs geometry (lightweight)

**能用贴图表达的，就用贴图表达（尤其是外立面结构比较多的），避免节点数量过多。**

Dense planar facade repeats (curtain wall, louvers, window grids) → albedo maps on few panels
(1–3 per elevation). Keep geometry for silhouette / massing / unique volumes only. Target
**dozens** of nodes for a typical building prop — not hundreds.

Full rules: `grimoire/feedback/texture_vs_geometry.md`.

## Preview GLB export (default)

**最终生成的预览页面都要有 GLB 导出功能。**

Interactive `preview.html` must include **导出 GLB** + `src/exportGlb.js` (template defaults).
Missing export is a preview contract defect, not optional polish.

Full rules: `grimoire/feedback/glb_export.md`.

## Staged preview process (default)

**模型在重建的时候，预览界面要有对应阶段的效果呈现；每个阶段自动刷新。**

Stage HUD + `pipeline-status.json` auto-refresh + `options.passId` gating so users can watch
blockout → form → material. Use **演示阶段** / `?process`.

Full rules: `grimoire/feedback/staged_preview.md`.

## Agent behavior

1. Capture render at **locked** reference-matched camera.
2. `make_comparison_sheet.py` → score honestly **and commit** ledger (or `write_qc_report.py --commit-iteration`).
3. If the **sheet / red-box clearly regresses** → restore factory. Noisy score drop with same-or-better sheet → keep + note.
4. If `< 0.95` and the sheet is still improving → `refine-code` (or `refine-spec` on plateau), re-loop.
5. Hit `max_iter` still low → ask user. Never fake 0.95.

## Architecture identity features

For villas / campuses, do not give ≥0.95 if any of these still read as generic blocks vs reference:

- storey / width proportion **and polygonal footprint** (not a fake-rect box pile)
- portico / entrance massing
- distinctive wing / curve
- roof penthouse silhouette
- courtyard / gate placement

Use the right ThingJS primitive for those silhouettes (`ExtrudeShape`, `Cylinder`, `Torus`,
`Circle`, …) — see `.agent/sdk/thingjs-primitives.md` and
`grimoire/feedback/primitive_selection.md`.

**Footprint rule:** if the reference plan is stepped / L / U / curved and the model is still
assembled from rectangular boxes, fidelity must stay **< 0.95** until ExtrudeShape (or equivalent)
fixes the outline.

## Interaction vs likeness

Unless the user says otherwise: **massing outline → form likeness → drill / racks / doors**.

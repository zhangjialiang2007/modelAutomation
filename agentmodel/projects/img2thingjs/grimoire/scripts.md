# Scripts Cheatsheet

All scripts are pure Python 3.10+ **standard library** — no pip install, no PIL/numpy, no
Playwright/Chromium. PNG read/write is done via `struct`/`zlib`. Run from the skill root so
paths resolve as `forge/<name>.py`. Non-zero exit = a gate failed; read the printed reasons.

Division of labor: **scripts enforce structure and package evidence; they never score visuals.**
The acceptance score always comes from the agent's own vision inspecting the comparison sheet.

## scripts/init_workspace.py
`scripts/init_workspace.py <case> [--reference IMG] [--massing-glb WHITE.glb] [--force]`
Copies `templates/preview` into `workspace/<case>/`. Pass `--reference` always; pass
`--massing-glb` when user uploads white massing (v0.2.66: **有 GLB → 1:1 复刻**;
**无 GLB → WARN 并继续**，体块基于 reference). Also copies `massingGhost.js`.

## stage1_intake/measure_glb_massing.py
`stage1_intake/measure_glb_massing.py --workspace workspace/<case> [--glb PATH]`
Reads `massing.glb` (stdlib GLB parser), writes `reviews/glb-massing-measure.json` with compound
AABB and `extHints`. **GLB path:** agent also measures per-node world AABB → code boxes 1:1.
**Reference path:** skip or ignore for EXT; use reference silhouette instead. See
`feedback/glb_massing_reference.md`.

## stage1_intake/probe_image.py
`stage1_intake/probe_image.py <image>` — image type, dimensions, aspect ratio, obvious technical
issues. Metadata only; not a substitute for visual inspection.

## stage2_spec/new_pre_spec_assessment.py
`stage2_spec/new_pre_spec_assessment.py "Name" [--image IMG] [--complexity simple|moderate|complex|ultra-complex] --out assessment.json [--force]`
Emits a pre-spec assessment + `qualityContract` skeleton. Refine `--complexity` after looking at
the image. See `intake/quality_contract.md` for the scoring axes and contract checklist.

## stage2_spec/new_sculpt_spec.py
`stage2_spec/new_sculpt_spec.py "Name" [--image IMG] [--assessment assessment.json] --out object-sculpt-spec.json [--force]`
Starter `ObjectSculptSpec` (schema 2.0). With `--assessment` it seeds from the completed gate.
Always replace generic starter `featureReviewTargets` with real identity-defining systems.

## stage2_spec/validate_sculpt_spec.py
`stage2_spec/validate_sculpt_spec.py spec.json [--json] [--strict-quality]`
Normal: checks required fields, score ranges, material refs, component IDs, parent links,
transforms, primitive names (warnings allowed). `--strict-quality`: promotes quality warnings to
errors — blocks code gen when the spec is too shallow for its contract (min macro/meso/micro
counts, material layers, repetition systems, review viewpoints, non-generic feature targets,
material-pass locality, lighting-pass real lights). Fix per `intake/quality_contract.md`.

## stage3_build/orchestrate_passes.py
- `status spec.json` — current unlocked pass + required evidence.
- `check spec.json --pass-id <pass>` — non-zero unless that pass is unlocked or already done.
- `sync spec.json --in-place` — recompute `sculptPipeline` from `reviewHistory`.

Ordered passes: `blockout → structural-pass → form-refinement → material-pass → lighting-pass →
interaction-pass → optimization-pass`. A pass unlocks only after the prior pass has a review with
`action=continue` backed by a render screenshot, a comparison sheet, a global AI-vision score ≥
threshold (default 0.7), and every critical feature ≥ its own threshold.

## stage3_build/generate_threejs_factory.py
`stage3_build/generate_threejs_factory.py spec.json --out src/createObjectModel.ts [--pass-id PASS] [--force]`
Emits a TypeScript Three.js `Group` factory for the **current unlocked pass only**. Passing a
future `--pass-id` fails until earlier passes are reviewed `continue`. Output exposes
`root.userData.sculptRuntime` (nodes/meshes/sockets/colliders/destructionGroups) — hand-refine it.

## stage4_review/make_comparison_sheet.py
`stage4_review/make_comparison_sheet.py --reference IMG --render SHOT --out cmp.png [--panel-width N] [--panel-height N] [--gutter N] [--json]`
Aligns + packages one side-by-side sheet. It does **not** compute an acceptance score — inspect
`cmp.png` with agent vision and write the score back via `stage4_review/append_review.py`.

## stage4_review/append_review.py
`stage4_review/append_review.py spec.json --pass-id PASS --fidelity 0-1 --action continue|refine-spec|refine-code|request-input|stop --summary "..." [evidence flags] --in-place`
Evidence flags: `--matched --mismatches --spec-fixes --code-fixes --evidence --reference-screenshot
--render-screenshot --comparison-image --ai-vision-score 0-1 --layer-scores-json '{...}'
--feature-reviews-json f.json --ai-vision-notes "..." --visual-threshold 0-1 --camera-view NAME
--require-screenshot-files`. Layer keys: `silhouetteProportion, componentStructure, formDetail,
materialSurface, lightingCamera`. Records one self-correction entry into `reviewHistory`.

## stage4_review/write_qc_report.py
`stage4_review/write_qc_report.py --workspace workspace/<case> --pass-id PASS --run-gates [--landmark-side ±1] [--red-box pending|ok|fail] --verdict PASS|HOLD|FAIL --fidelity 0-1 --ai-vision-score 0-1 --action … --checklist checklist.json`

Archives the **stage-end self-check** to `workspace/<case>/reviews/qc-<pass>-<stamp>.md` + `.json`
and `qc-<pass>-latest.md`. Chat tables are not the archive. `--run-gates` re-runs camera /
proportion / hygiene (needs Pillow+numpy, same as those gates). `--commit-iteration` records
the score in the monotonic ledger (`reviews/iterations.json`); a non-improving score restores
the last accepted factory and exits 3. Verdict `FAIL` exits 1; `HOLD`/`PASS` exit 0 unless
the ledger rejected. Do not unlock the next pass without `qc-<pass>-latest.md`.

## stage4_review/iteration_ledger.py
`stage4_review/iteration_ledger.py commit --workspace workspace/<case> --pass-id PASS --score 0-1 --knob camera|mainWH|mainD|annex|outline|detail|material|hygiene|other [--summary …] [--comparison cmp.png]`

Every scored capture is a version. The new score must be **strictly greater** than the last
accepted score in that pass/series, or the command REJECTS (exit 1) and restores
`src/createThingModel.js` from the last accepted snapshot. First version of a pass is the
baseline. `status` prints `reviews/iterations-latest.md`. `--force-keep` is human override only.

## stage1_intake/extract_pbr_evidence.py
`stage1_intake/extract_pbr_evidence.py <crop> --out-dir DIR --material-id ID [--target-threshold 0.7] [--size N]
[--palette-size N] [--spec spec.json --in-place | --out-spec p.json] [--report r.json]
[--allow-low-confidence] [--multi-view-reference]`
Extracts reference-derived evidence: albedo palette, de-lit albedo, roughness estimate, height,
normal, AO. **Inference, not inverse rendering** — pixels include baked lighting. Exits non-zero
and refuses to patch the spec when confidence < `--target-threshold` (default 0.7) unless
`--allow-low-confidence`. Treat sub-threshold as `request-input`/`refine-spec`, not a pass.

## _shared/feature_acceptance_policy.py
Internal helper imported by the orchestrator/validator (`feature_gate_failures`,
`feature_review_policy`). Enforces the ≤5 critical / ≤3 important feature-tier policy. Not a CLI.

# Massing first (proportions → outline → details)

Lesson from clay-villa, modern-tower-annex, building2, and similar architecture rebuilds:
polishing windows, louvers, materials, or roof gardens **while primary volume proportions are
wrong** wastes loops. Polishing massing **while the camera family is wrong** is worse — it
produces fake “structure bugs.”

## Rule (hard)

**一定要先对齐相机，再去推敲体块结构** (see `camera_match.md` Priority −1).

**基础体块的比例问题要放在第一位，不能错。体块是整个模型的基础，要多花时间打磨。**
(After the camera is locked.)

1. **Camera first** — placeholder volumes OK; lock side / elev / azim / ortho vs reference.
2. **Underlay next (after lock)** — full-bleed `reference.png` under clay for same-pixel
   red-box (see `reference_underlay.md`); side-by-side cmp remains archive evidence.
3. **Proportion next** — each primary volume’s width / depth / height (and relative sizes
   between main / wing / podium / annex) must match the reference.
4. **Outline next** — Extrude parapet / plan path when non-rect.
5. **Details last** — windows, louvers, materials, ornament.

Do not unlock a window / ornament / material **fidelity claim** until **camera + proportion +
outline** are acceptable — but **default is full pipeline**: continue structural / form /
material in the same rebuild. Stopping on clay is **opt-in** only when the user asks for
体块-only. Canonical: skill **Full Pipeline Mode** / **Blockout-Only Mode (opt-in)**.

**Priority ≠ skip:** if W/D/H is wrong mid-pipeline, fix extents / outline first, then keep going.

### Time budget (user policy)

| Spend loops on | Do **not** burn loops on |
| --- | --- |
| Primary W/D/H, relative volume sizes, camera family | Exact hue / saturation / IBL blue-cast chase |
| Silhouette / parapet outline at locked view | Pixel-perfect glass reflectance, cream tint matching |
| Massing cues (portico depth, annex volume, roof mass) | Dense facade grids while extents still wrong |

**材质不需要完全一致（例如色差），大体差不多就行。** Flat clay or flat region colors are enough
for blockout scoring. Material / texture refine is a **short** pass after massing clears — not the
main correction budget. If the comparison sheet looks “wrong color but right boxes,” **keep
massing** and accept approximate materials.

### Material pass freeze (hard — 材质阶段不做造型)

**材质阶段只做材质添加，不做造型。** Extents / joints / primary volumes are frozen before
`material-pass`. Editing `EXT` or `mass-*` sizes while `--preview-pass material-pass` is a
process defect (lesson: grey-louver-stepped-office).

| In material-pass | Do |
| --- | --- |
| Color / map looks wrong | Edit `MAT` + facade maps only |
| Boxes look wrong (W/D/H / joint) | Leave material → `previewPass=blockout` → fix one axis → re-enter material |

Canonical: skill **Material Pass Freeze**.

### Ignore materials when splitting volumes (hard)

**做体块时忽略材质影响因素。** Primary-mass count = silhouette solids, not paint zones.

- Grey face + cream face on one tall body → **one** primary box / Extrude (same clay).
- Do **not** add a second tower because albedo or window rhythm changes.
- Detached / clearly lower pavilions (glass lobby) may be a second primary.
- Lesson: `charcoal-louver-cream` — cream strip ≠ second primary mass.

Canonical: skill **Two-Step Blockout** → *Ignore materials when counting primary masses*.

Canonical skill section: `.cursor/skills/img2thingjs/SKILL.md` → **Massing First**.

### Measured proportion loop (hard — do not guess EXT)

Lesson: `charcoal-louver-cream` — width looked OK after screen H/W fix, but depth stayed wrong
because **end-face D was never measured**; earlier fat↔skinny thrash made it worse.

After camera lock, **before** claiming massing OK:

1. Write `proportionContract`: `{ frontHW, endDH, mainW, mainD, mainH, annex… }` from **this**
   `reference.png` at the locked view.
2. Edit **one family at a time**: front W+H → then end D → then annex joint.
3. Recapture and re-measure the **same** metrics on the render; stop when they match the contract.
4. **Hard gate (required):**

```bash
python forge/stage4_review/check_proportion_contract.py \
  --reference workspace/<case>/reference.png \
  --render workspace/<case>/renders/blockout.png \
  --factory workspace/<case>/src/createThingModel.js \
  --spec workspace/<case>/object-sculpt-spec.json
```

FAIL ⇒ do not claim proportion OK. Fix the cited axis only (`frontHW`→W/H, `endDH`→D,
`annexVsMain`→derive pav*, `near-square`→widen/thin plan, `frontProj`→`jointKind` then proud).
5. **Human sheet gate (hard):** cmp / red-box — script PASS alone is **not** enough.
6. User “宽度对了深度不对” → change **only** depth (`mainD`), not a full re-guess of W/H/D.

**Never** set `mainD ≈ mainW` “to look solid.” Many towers are thin slabs (`mainD ≪ mainW`).

Canonical: skill **Proportion contract gate**; script
`forge/stage4_review/check_proportion_contract.py`.

### Script PASS ≠ visual width OK (hard — grey-tower-glass-pavilion)

**对比图 / 人眼红框 > `check_proportion_contract` exit 0。**

Failure mode: gate reported `frontHW` ref≈1.78 vs rend≈1.99 (err≈11% < 20% tol) → agent
claimed “比例已通过” while the clay tower was a **needle** vs the reference facade. Root
causes stacked:

| Factor | Effect |
| --- | --- |
| Metric is screen **H/W**, not “how wide it looks” | Ratio can match while mass still reads too narrow/fat |
| `TOL_FRONT_HW ≈ 0.20` | Mild needle/fat errors slip through |
| Ref `rightCropped` / `topClipped` | Auto crease/`frontHW` on reference is **inflated or noisy** |
| Clay render `endDH≈0` / huge `faceFE` | Crease failed — render `frontHW` also untrusted |
| Agent equated script exit 0 with done | Skipped cmp / red-box self-check |

**Do**

1. If measure log shows crop/clip **or** render crease is dead → pad letterbox / hand-measure
   tower front H÷W; write that into `proportionContract` (do not chase the dirty auto number).
2. World sanity before claiming OK: tower front usually `mainH > mainW`; thin slab
   `mainW/mainD ≳ 1.6`. Reject near-square plan while calling it a wide slab (or the reverse).
3. Acceptance line: *「主楼红框叠在参考主楼上，宽高是否同量级？」* — No ⇒ **比例未过**,
   edit **one** axis family (`mainW`/`mainH` for width complaints), re-capture cmp.
4. Report proportion OK only when **script PASS ∧ human sheet OK** (or user explicitly accepts).

**Do not** unlock later passes or tell the user massing is done on script PASS alone.

### Unlock Step B only after human cmp red-box OK (hard)

**Unlock Step B only after human cmp red-box OK; script PASS alone never unlocks.**

Lesson (`grey-tower-glass-pavilion-mass`): agent saw `check_proportion_contract` exit 0
(and soft-noted `endDH≈0`), set `MASSING_PHASE='detail'`, and started roof gardens while the
cmp still showed a **needle tower** vs reference. Script PASS was treated as proportion OK —
process defect, not a ThingJS API issue.

| Unlock Step B / `MASSING_PHASE='detail'` only if **all** true | If any false |
| --- | --- |
| Camera family OK **or** documented landmark OVERRIDE | Camera-only; stay Step A |
| `check_proportion_contract` has been run this capture | Run gate; do not skip |
| Red-box line = **是**（主楼宽高同量级） | **比例未过** — edit `mainW`/`mainH` only |
| Combined silhouette (main + annex) reads vs reference | Fix annex ratios / joint; stay Step A |
| Render crease usable **or** depth accepted by eye (`endDH` not ≈0 ignored) | Soft `endDH` note ≠ depth OK |

**Forbidden:** `MASSING_PHASE='detail'`, roof-trellis / groove / foyer / right-stub cues, or
telling the user “比例已通过 / 进入小体块” because the proportion script printed PASS.

口诀：**脚本过 ≠ 比例过；红框过才开 Step B。**

### Annex / podium global ratios (hard — charcoal-louver-cream)

**附属体必须相对主楼锁全局合同；禁止只拧附属体自己的长宽比。**

Failure mode: glass lobby fixed for side-gap → then flat `W≫D` → then square `W=D` in
isolation → shipped `glassD > mainD` and wrong height vs tower. Local axes looked
“improved”; **combined** silhouette stayed wrong.

#### Contract fields (`proportionContract.annexVsMain`)

| Field | Meaning | Typical |
| --- | --- | --- |
| `H` | `annexH / mainH` | ≈ 1/3.5–1/4.5 for 2-storey lobby |
| `W` | `annexW / mainW` | ≈ 0.45–0.55 |
| `D` | `annexD / mainD` | ≈ 0.7–0.9; **default ≤ 1** |
| `jointKind` | Enum | `front-podium` / `side-l` / `side-pier` / `t-plan` / `none` — **required before numeric joint** |
| `joint` | One sentence | e.g. side-by-side L; WX0≈TX1; small colonnade lip |

Derive `annex*` from `main*` × ratios after main `frontHW` / `endDH` pass.
Require a one-line `note` on how each ratio was read from **this** `reference.png`.

#### Contract authority (hard — grey-tower-glass-pavilion-iso)

`check_proportion_contract` grades **factory vs contract**, not **contract vs reference**.

| Wrong | Right |
| --- | --- |
| `pavW/mainW ≈ 0.84` in EXT → write contract `W: 0.84` → gate PASS | Measure pavilion vs tower on the sheet → write `W` → set `pavW = mainW × W` |
| Quiet the annex gate by aligning the contract to EXT | If EXT ≠ ref-based contract → change EXT |
| Screen-X span of a near pavilion as world `annexW/mainW` | Iso foreshortens the near annex; use plan/silhouette + storey counts |

口诀：**合同量参考图，EXT 跟合同；禁止合同跟 EXT。**

#### Annex `W` eyeball failure (hard — grey-tower-glass-pavilion-rebuild)

**Failure chain (do not repeat):** iso near-pavilion looks huge on screen → agent says
“馆≈塔宽” → writes `annexVsMain.W ≈ 1.05` with a conclusion-only note → keeps
`pavW ≳ mainW` while widening the tower → `25/23.2 ≈ 1.08` → **copies that ratio
into the contract** so the annex gate goes quiet → ships clay where pav and tower
read ~equal width while the reference tower front is ~**2×** the pavilion.

| Root cause | Fix |
| --- | --- |
| Screen span of the **near** annex treated as plan `pavW` | Plan / roof-grid / bay count only; screen is audit, not the meter |
| Note was a verdict (“pav≈tower front”) not a measure | Note must recompute: “X bays pav / Y bays tower front → W≈…” |
| Contract `W` set from `pavW/mainW` (circular) | Measure ref → write `W` → `pavW = mainW × W` only |
| Gate PASS on annex ratios trusted as “like the photo” | Gate only checks factory↔contract; red-box still required |

**Prior (hard) before accepting any `W`:**

1. If a large band of tower front remains visible **beside** the pavilion (corner pod /
   left-front lobby, not a full-width skirt) → expect `W ≈ 0.4–0.7`. **Reject**
   `W ≥ 0.95` unless the measure note proves full-width skirt.
2. Red-box add-on: 「馆左右跨度大约是塔正面的几分之几？½ / ⅔ / ≈1？」Mismatch with
   contract `W` → **edit contract first**, then one-axis `pavW`.
3. Three must-pass before writing `W` (also in skill short): plan partial cover? →
   `W<1`; using near-screen span? → void; note recomputable? → else do not write `W`.

Lesson source: `workspace/grey-tower-glass-pavilion-rebuild` (user caught `W: 1.08`).

#### Joint model before numbers

Write `jointKind` **before** extents. Do **not** default to front-podium.

| `jointKind` | Sheet read | Numeric gate |
| --- | --- | --- |
| `front-podium` | Annex hides most of main front; main rises behind | `frontProj/annexD ≥ ~0.55` |
| `side-l` | Main front still visible **beside** annex | **FAIL if** `frontProj/annexD ≥ ~0.40` (front-stack) |
| `side-pier` | Annex hangs on an end wall | Do not apply 0.55; FAIL if ratio ≥ 0.55 (mislabeled podium) |
| `t-plan` / `none` | Stem / no annex | Skip frontProj 0.55 |

Missing `jointKind` is a **soft** note — never a hard 0.55.

**Numeric joint gate is kind-specific (hard):**  
Labeling `joint: front-podium-left` is **not enough**. After placing the annex, apply
**only** the row for that kind:

| Metric | `front-podium` pass | `front-podium` fail (side pier — charcoal-cream-glass-office) | `side-l` fail (front-stack — charcoal-l-office-garden) |
| --- | --- | --- | --- |
| `frontProj / annexD` | **≥ ~0.55** | ≪ 0.5 (e.g. 11% ahead) | **≥ ~0.40** (e.g. 65% of wing depth ahead of tower, hiding the base) |
| `leftOverhang / mainW` | small (≈ 0.05–0.15) | large (≈ 0.25+) used to fake an “L” | not a substitute for lateral `WX0≈TX1` |
| Placement | `pavZ0 = TZ1 - embed`; majority of `pavD` ahead of `TZ1` | tiny `frontProud` + deep box pulled back | `WX0≈TX1`, `WZ1≈TZ1`; small colonnade lip only |

Iso: lower-in-frame ≠ all world `+Z`. Red-box: 主楼座是否露在附属体旁边，还是被挡在后面？

If the sheet reads “馆贴在主楼左侧 / 相对前立面偏后” **and** `jointKind` is front-podium, **stop all W/H/D growth** — fix joint numbers only.
If the sheet reads “高塔在左后、矮翼在右、塔座仍露在矮楼旁边”, that is **`side-l`**, not a reason to raise `pavFrontProud` to 0.55.

**Height measure (glass-only):**  
Count **storeys of the glass box alone** (e.g. 2/12 ≈ 0.17). Do **not** include the tower’s continuous grey base floors in `annexH`. Heuristic “2-storey ≈ 1/4 main” overshoots when the tower is 10–12 storeys.

**Refine discipline:**  
User marks pavilion position wrong → edit **joint + `annexH/mainH` only**. Never “馆偏小就 W/H/D 一起加大” — that amplifies a bad side-pier.

Lesson source: `charcoal-cream-glass-office` (front-podium label + side-pier numbers).

#### Screen ≠ world (iso)

- Frame-left annex ≠ all world −X (front +Z foreshortens leftward).
- Wide screen span ≠ all `annexW` (mixes projected depth).
- Do not set `overhang ≈ 0.3×mainW` from screen left pixels alone.

#### Anti-patterns

| Wrong | Right |
| --- | --- |
| Tune annex W:D alone | Lock H/W/D **vs main**, then fine-tune |
| `annexD > mainD` while “making it square” | Cap `annexD ≤ mainD` unless ref proves deeper |
| Apply `frontProj/pavD≥0.55` with no `jointKind` | Classify from the sheet first; only `front-podium` uses 0.55 |
| `jointKind: side-l` but `frontProj/annexD ≥ ~0.40` | Cut proud; L is lateral (`WX0≈TX1`, `WZ1≈TZ1`) |
| Huge left overhang for “L shape” | Side-L uses `WX0≈TX1`; podium uses small overhang + front `overlap` |
| `joint: front-podium` but `frontProj/annexD ≪ 0.5` | Re-place so majority of depth is ahead of main front |
| Grow W+H+D together when user marks position | Fix joint / H ratio only; re-check combined silhouette |
| `annexH` includes tower base floors | Measure glass pavilion storeys alone |
| Skip re-check of combined silhouette | After any annex edit, re-score vs main on sheet |
| Near-screen “馆≈塔宽” → `W≈1.05` → back-fill contract from `pavW/mainW` (→1.08) | Three must-pass + prior reject `W≥0.95` for corner pods; measure note must recompute |

口诀：**主楼比例 → 附属相对比 → 接缝种类（jointKind）→ 再微调；屏幕只做核对，不当世界尺。**

Canonical: skill **Massing First** → *Annex / podium global ratios*.

## Priority 0 — Proportion gate

At the locked reference camera, side-by-side vs `reference.png`:

| Check | Question |
| --- | --- |
| Front W vs H | Slab / needle / cube — which does the reference read as? |
| Front W vs depth | Thin slab ≠ near-square box |
| **End face D vs H (hard)** | Short-end rectangle: often **D ≈ 1.5–2.5× H**. Square end while ref is long → **`mainD` wrong** |
| Relative widths | Main : wing : podium (e.g. main ≈ 2.5–3× glass pavilion) |
| Relative heights | Cream shorter? Podium ~2 storeys? Annex 1 storey? |

**Fail → edit extents only** (`Box` sizes / Extrude `height` + plan span).  
Do not add facade grids, fix cream hue, or refine roof gardens until this passes.

User callout that “主楼宽度不对” / “深度像正方形” / “端墙该是长方形” is an automatic
**Priority 0** reopen — stop other work and fix massing immediately.

### End-face D:H recipe (canal-tower lesson)

1. On `reference.png`, find the visible **short end** (depth × height).
2. Estimate **D:H** (eyeball or pixel span on padded sheet). Typical bar: ~2:1.
3. Choose `mainH`, set `mainD = endDH * mainH`, then set `mainW` from front W:H.
4. Persist in spec: `referenceCamera.proportionContract: { mainW, mainD, mainH, endDH }`.
5. Blockout capture: end face must read as the same rectangle family as the reference —
   **not** a near-square.

Never copy `mainD` from an old contract / sibling case without re-measuring this image.

## Order of work

1. **Site** — courtyard pad + thin perimeter (no decorative wave/teeth yet).
2. **Proportion blockout** — primary volumes with correct W/D/H (flat clay OK).
3. **Main mass outline** — one `THING.ExtrudeShape` whose `selfPlanePoints` trace the reference
   parapet / roof outline when non-rect (U-recess, steps, curve bay, rear notches in **one** path).
4. **Massing cues only** — portico piers + canopy volume, low roof penthouse / utility block.
5. **Gate** — side-by-side + overlay: proportions + parapet outline vs reference.
   Fail → edit extents / footprint only.
6. **Then** recessed windows, louvers, perimeter wave, materials, AO polish.

## What counts as “massing matched”

Under the locked reference camera (see `camera_match.md`):

- Overall width / depth / storey proportion (**first**)
- Relative volume sizes (main vs wing vs podium vs annex)
- Portico U depth and span
- Right/left wing extent and curve integration (not a glued silo)
- Rear notches / steps that read in the roof edge
- Continuous parapet following the same path

Windows and wall teeth are **out of scope** for this gate.

## Anti-patterns

| Wrong | Right |
| --- | --- |
| Polish louvers / materials while main width is wrong | Fix primary W/D/H first |
| Near-square box when ref is a wide thin slab (or reverse) | Measure front:depth from reference |
| **End face ~square when ref end is long rectangle (D≈2H)** | Measure **end D:H**; set `mainD = endDH * mainH` |
| Reuse old `proportionContract` / sibling `mainD` | Re-measure **this** `reference.png` only |
| Cut window boxes while footprint is still a fat drum / wrong U | Fix `houseFootprintPoints` / extents only |
| Score “windows look ok” when proportions or parapet mismatch | Massing gate fails → fidelity stays low |
| Glued boxes for main mass, Extrude “later” | Extrude in blockout for non-rect plans |
| Detail pass unlocked to “catch up” likeness | Stay on blockout until proportion + outline pass |
| Keep a lower-scoring refine because a gate script passed (V10 < V9) | Commit the ledger; REJECT restores the last accepted factory |
| Tune annex W:D alone / `annexD > mainD` | Global `annexVsMain` H·W·D + joint model first |
| Claim proportion OK on script PASS while cmp/red-box disagrees | Human sheet wins; dirty crop/`endDH≈0` ⇒ re-measure |
| Write `annexVsMain.*` from current `pav*/main*` (circular self-grade) | Measure ref first; contract is target, EXT is attempt |

## Related

- Primitives for the outline: `primitive_selection.md`
- Scoring after outline: `likeness_gate.md` (monotonic version scores)
- Viewpoint lock: `camera_match.md`

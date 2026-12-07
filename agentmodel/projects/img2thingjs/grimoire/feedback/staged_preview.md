# Staged preview process (default)

**模型在重建的时候，预览界面要有对应阶段的效果呈现；每个阶段自动刷新，能看到重建过程。**

## What users see

| UI | Behavior |
| --- | --- |
| Stage chips (体块 → 结构 → 造型 → 材质 …) | Highlight viewing / completed; **click** a reached chip to rebuild at that `passId` (`?pass=` pinned). Unreached chips stay locked/grey. |
| Task timeline (left HUD) | Poll `task-status.json`; shows 第N轮体块完成 / 评审中 / 评审不通过 / … |
| Auto-refresh | Poll `pipeline-status.json`; on version/pass change → reload with cache-bust |
| **演示阶段** | Rebuilds `createThingModel` at each pass with delay (`?process` auto-plays) |
| **体块编辑** | Legacy opt-in (`?massing=1`); default is GLB massing reference |
| **白模参考** | Ghost `massing.glb` if present (not in `?clean`) |
| **原图参考** | Bottom-right thumbnail of `./reference.png` for live massing compare |
| `?pass=<id>` | Force a single pass for review (also set by chip click) |
| `?watch=0` | Disable auto-refresh (still show chips if status exists) |
| `?massing=1` | Legacy human Box editor ON |
| `?ghost=0` | Disable massing.glb ghost even if file exists |
| `?clean` / `?review` | Hide HUD / toolbar / ref thumb / massing panel (screenshot contract unchanged) |

## Clickable stage chips (hard — v0.2.72)

用户要「点芯片看不同阶段」时：

1. `stageWatch.renderStageHud`：可达芯片加 `clickable`（`completed ∪ currentPass ∪ viewingPass` 的最远索引以内）；未到达 `locked`。
2. `preview.html`：`#stage-hud` 委托 click/Enter → `selectStagePass` → `rebuildAtPass` + `history.replaceState(?pass=)`。
3. **Hit-test：** `.hud` 是 `pointer-events: none`（留给 orbit）。**必须**给 `#stage-hud` / `#task-hud` 设 `pointer-events: auto`，否则点击透传到 canvas，表现为「无法点击」。
4. 旧 case：从 `templates/preview/` 重拷 `preview.html` + `src/stageWatch.js`，硬刷新。

| Symptom | Fix |
| --- | --- |
| 芯片无反应 / 点了在转相机 | `#stage-hud { pointer-events: auto }` |
| 点了仍停在同一阶段 | factory 缺 `passAtLeast` 分阶段构建 |
| 点完闪回材质 | 未 pin `?pass=`；或 watch reload 未保留 URL pass |

## Required artifacts

| Path | Role |
| --- | --- |
| `pipeline-status.json` | `version`, `passOrder`, `currentPass`, `completedPasses`, `previewPass` |
| `task-status.json` | `current`, `timeline[]` — iteration/review states for left HUD |
| `src/stageWatch.js` | Poll + HUD + process walk helpers |
| `preview.html` | Wires watch (default on) + play button + task timeline |

Write / bump status after factory edits or pass sync:

```bash
# Human-facing preview: ALWAYS set --preview-pass to the pass you want people to SEE
python scripts/write_pipeline_status.py workspace/<case>/object-sculpt-spec.json --bump --preview-pass material-pass
# or after gate sync (auto-bumps when preview.html sits beside the spec):
python forge/stage3_build/orchestrate_passes.py sync object-sculpt-spec.json --in-place
```

Task timeline (agents must keep preview in sync during generate/review loops):

```bash
# round 1 blockout done → capture → QC will auto-set reviewing / review_passed|failed
python scripts/write_task_status.py --workspace workspace/<case> --pass-id blockout --round 1 --state built

# start round 2 after reject
python scripts/write_task_status.py --workspace workspace/<case> --pass-id blockout --round 2 --state modifying

# optional: combine with pipeline bump
python scripts/write_pipeline_status.py workspace/<case>/object-sculpt-spec.json \
  --bump --preview-pass blockout --task-state built --task-round 2
```

`write_qc_report.py` updates `task-status.json` by default (`--skip-task-status` to disable).

## `previewPass` vs `currentPass` (hard — do not confuse)

**预览默认显示什么，由 `previewPass` 决定，不是“我已经做到材质了”的主观进度。**

`src/stageWatch.js` → `resolveActivePass` order:

1. URL `?pass=<id>` (wins)
2. **`pipeline-status.json` → `previewPass`**
3. `currentPass`
4. `lastCompletedPass`

| Field | Meaning |
| --- | --- |
| `sculptPipeline.currentPass` / status `currentPass` | Gate / unlock pointer (what the *pipeline* is working on) |
| status **`previewPass`** | What the open preview **loads and shows** after auto-refresh |
| `?pass=` / **演示阶段** | Force or walk stages without changing the status file |

**Anti-pattern (lesson: l-office-campus):** factory already builds `material-pass`, agent sets `currentPass: material-pass`, but leaves `previewPass: blockout` → user refreshes forever and only sees white 体块.

**Rules for agents**

1. After factory edits meant for human viewing of the latest look → bump with `--preview-pass <that-pass>` (usually `material-pass` once form/material exist).
2. Capture scripts may use `?clean&pass=blockout` (etc.); after capture, **restore** `previewPass` to the human-facing pass and `--bump`, or the watching tab snaps back to 体块.
3. Do not hand-edit only `currentPass` in `pipeline-status.json` and assume the UI follows — set **`previewPass` too** (or use `--preview-pass`).
4. Keep `object-sculpt-spec.json` → `sculptPipeline.currentPass` in sync with the intended gate; `write_pipeline_status.py` defaults `previewPass` from `currentPass` when `--preview-pass` is omitted.

## Factory contract (so stages *look* different)

`createThingModel(app, { passId })` must honor `options.passId` (fallback `SCULPT_PASS`) via `passAtLeast`:

- `blockout` — massing only
- `structural-pass` — primary parts
- `form-refinement` — openings / identity geometry / facade panels + **solid colors** (no `style.image`)
- `material-pass` — colors / maps on existing panels

Without pass gating, auto-refresh still works when the file changes, but **演示阶段** will look identical each step — treat that as a factory defect for staged rebuild cases.

Templates: `templates/preview/`. Init: `scripts/init_workspace.py`.

# Editor massing → img2thingjs handoff

人工在 `editor/` 体块编辑器完成 Step A 后，一键交接给 img2thingjs，**跳过体块阶段**，从 structural → form → material 继续。

## Flow

1. 编辑器完成体块建模。
2. 点 **下一步 · 接入 img2thingjs** → 填个案名 +（强烈建议）参考图。
3. 服务端运行：
   ```bash
   python scripts/handoff_editor_to_img2thingjs.py --case <name> --scene … [--glb …] [--reference …]
   ```
4. 产出 `workspace/<case>/`：
   - `intake/editor-scene.json`
   - `massing.glb`（若导出成功）
   - `src/createThingModel.js`（由场景生成，`massingFrozen: true`）
   - `reviews/editor-handoff.json`（`skipToPass: structural-pass`）
   - `AGENT_CONTINUE.md`（粘贴给 Cursor 的提示）
5. 用户对 Cursor 说「按 AGENT_CONTINUE.md 继续」或粘贴其中提示词。

## Agent hard rules on handoff

| Do | Do not |
| --- | --- |
| `继续 workspace/<case>` | Fresh intake / 从零重建体块 |
| 从 `structural-pass` 起全流程 | 为「比例微调」改整体 `EXT` / 主量体 W·D·H |
| Step B+ 权威 = `reference.png` | 用 GLB 上色 |
| **结构内凹 / 悬挑 / soffit**（外包络 AABB 不变） | 把 `massingFrozen` 理解成「结构阶段只能白模平盒子」 |
| **cue→面表先于 mesh**；柱廊/内凹挂对轴 | 把背面柱廊默认做到相机朝向的 +Z |
| Material-pass 只改材质 | 材质轮改造型 / 进退 |

**Envelope freeze（v0.2.73）：** 冻的是 **整体体块尺寸**，不是禁止结构进退。口令：整体体块尺寸不动；结构内凹这些细节可以做。详见 skill § **Envelope freeze vs structural recess**。

**Structural parts from reference（v0.2.80）：** `derive_img2thingjs_structural_parts` → `reviews/structural-parts.json`；门禁按清单，不按固定模板。

**Per-face cues（v0.2.74）：** 有多立面时，一面一图；内凹方向 = 拥有该 cue 的立面轴。详见 skill § **Feature ownership before mesh**、`grimoire/feedback/per_face_structure.md`。

**Structural cue snap（v0.2.75）：** 柱/雨棚/soffit 贴齐相邻面，禁止启发式悬空（`*0.92`、`top+0.35`）。详见 skill § **Structural cue snap**、`grimoire/feedback/structural_cue_snap.md`。

**Form ≠ maps（v0.2.75）：** 造型建板+纯色；贴图只在材质。详见 skill § **Form relief**、`grimoire/feedback/form_vs_material_maps.md`。

## Files

| Path | Role |
| --- | --- |
| `editor/` | 体块编辑器 UI + `/api/handoff` |
| `scripts/handoff_editor_to_img2thingjs.py` | 交接编排 |
| `scripts/generate_factory_from_editor_scene.py` | scene → factory |
| `workspace/<case>/reviews/editor-handoff.json` | 冻结握手 |
| `workspace/<case>/AGENT_CONTINUE.md` | Agent 接续文案 |

## Multi-reference

交接对话框支持多选参考图：

- 第 1 张 → `reference.png`（主权威）
- 第 2+ 张 → `references/` + manifest，可标 `front` / `rear` / `left` / `right` / `side` / `iso` …
- CLI：`--reference` + 重复 `--extra-reference path[@viewpoint]`

## Same-origin workflow (方案一)

交接成功后可在**同一** `editor/serve.py` 进程内打开个案预览：

```text
http://127.0.0.1:8787/case/<case>/preview.html?pass=structural-pass&from=editor
```

- 服务把 `/case/<name>/` 映射到 `workspace/<name>/`
- 默认勾选「交接后自动进入工作流页」；也可点「进入工作流」
- Cursor Agent 仍可按 `AGENT_CONTINUE.md` 改 factory；预览会热更新

## 「复制续做提示词」按钮

工作流页工具栏（有 `editor-handoff.json` 或 `?from=editor` 时显示）：

1. 点击 → `POST /api/agent-run` `{ case }`
2. 写入 `reviews/agent-run-request.json`（含完整提示词）
3. 浏览器把提示词复制到剪贴板
4. 用户粘贴到 **Cursor 对话框**，执行命名个案续做（结构 → 造型 → 材质）

不自动唤起 SDK / deeplink；也不再依赖 `sessionStart` inbox。

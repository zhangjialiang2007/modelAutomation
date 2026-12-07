# img2thingjs

**Rebuild a reference image as a code-only, procedural ThingJS 2.0 model.**

Quality-gated, animation-ready, and deliberately token-efficient — reconstruction-by-code for the优锘 / ThingJS stack, not photogrammetry or downloaded mesh packs.

Derived from the pipeline design of [img2threejs](https://github.com/img2threejs/img2threejs) (Apache-2.0). Forge scripts adapted for ThingJS factory output. Project collaboration rules adapted from OpenSpec (优锘数字孪生前端规范).

## What it does

You give it one reference image. It produces:

| Artifact | Description |
| --- | --- |
| `object-sculpt-spec.json` | Component tree, materials, detail inventory, pass state |
| `src/createThingModel.js` | `export function createThingModel(app, options)` |
| `preview.html` | Standalone ThingJS 2.0 preview |

## 效果展示

从参考图重建 ThingJS 模型；预览支持分阶段切换（体块 → 结构 → 造型 → 材质），并支持建筑 → 楼层 → 房间 → 机柜的下钻交互。

### 全流程演示

端到端重建过程（体块 → 结构 / 造型 / 材质 → 楼层下钻）实录：

<video src="docs/assets/full-pipeline-demo.mp4" controls width="100%" poster="docs/showcase/showcase-01.png">
  你的浏览器不支持 HTML5 视频。请直接打开
  <a href="docs/assets/full-pipeline-demo.mp4">docs/assets/full-pipeline-demo.mp4</a>
</video>

> 源文件：桌面 `效果/全流程.mp4` → 仓库 `docs/assets/full-pipeline-demo.mp4`（约 54 MB）。若 GitHub 预览无法内嵌播放，请下载该文件本地观看。

### 静态截图

| 橙色中庭园区（体块） | 炭黑广场办公楼（材质） |
| --- | --- |
| ![orange-atrium-campus 体块预览](docs/showcase/showcase-orange-atrium-campus.png) | ![charcoal-plaza-office 材质预览](docs/showcase/showcase-charcoal-plaza-office.png) |

| 建筑外观 | 楼层爆炸 / 下钻 |
| --- | --- |
| ![建筑外观重建](docs/showcase/showcase-01.png) | ![楼层爆炸视图](docs/showcase/showcase-02.png) |

| 单层房间布局 | 房间内机柜 |
| --- | --- |
| ![一层房间](docs/showcase/showcase-03.png) | ![房间机柜](docs/showcase/showcase-04.png) |

| 机柜开门交互 |
| --- |
| ![机柜开门](docs/showcase/showcase-05.png) |

## Quick start (Agent Skill)

1. Open this repo in **Cursor** or **Trae 国内版** (Claude Code / Codex also work).
   - Cursor 加载 `.cursor/skills/img2thingjs/`
   - Trae CN 加载 `.trae-cn/skills/img2thingjs/`（中文宿主入口 + `references/`）
2. Attach a reference image and run:

```text
/img2thingjs Rebuild this object as a ThingJS model. Keep proportions, angles, and colours.
```

3. Follow the staged pipeline: probe → assessment → spec → strict-quality → pass-gated codegen → screenshot review.

## Workspace 账号隔离（TModel Web）

磁盘路径为 `workspace/<userId>/<case>/`（内置账号 `admin` / `test`）。升级旧布局时在本目录执行一次：

```bash
python scripts/migrate_workspace_to_admin.py
```

会把顶层 `workspace/<case>/` 迁入 `workspace/admin/`，并创建空的 `workspace/test/`。脚本可重复执行。

## Architecture redlines (from OpenSpec)

1. **ThingJS first** — do not write raw `THREE.*` without explicit human authorization.
2. **Vue isolation** — never put `app` / 3D objects into `ref` / `reactive` (use `markRaw` or plain fields).
3. **Story / module isolation** — 3D business logic stays out of Vue components.

See `.agent/rules/` and `docs/THINGJS_TARGET.md`.

**整套流程与目录架构（中文）：** [`docs/ARCHITECTURE.zh.md`](docs/ARCHITECTURE.zh.md)

## Pipeline (same gates as img2threejs)

```
reference → probe → pre-spec → ObjectSculptSpec → strict-quality
         → pass codegen (ThingJS factory) → preview screenshot
         → comparison sheet → agent vision → refine-spec | refine-code | continue
```

Passes: `blockout → structural-pass → form-refinement → material-pass → …`

## Repo layout

```
SKILL.md                        Thin pointer → .cursor/skills/img2thingjs/SKILL.md
.cursor/skills/img2thingjs/     Canonical unified SKILL.md (Executive summary + Detailed reference)
forge/                          Deterministic gates (Python)
grimoire/                       Rubrics / process lessons
templates/preview/              ThingJS preview + vendor runtime
workspace/                      Reconstruction outputs
docs/showcase/                  README gallery screenshots
docs/assets/                    Demo videos (e.g. full-pipeline-demo.mp4)
openspec/                       Change proposals (OpenSpec)
.agent/rules/                   Architecture redlines
.trae-cn/skills/                Trae CN host entry (points at canonical skill)
docs/                           Contracts & principles
docs/ARCHITECTURE.zh.md         End-to-end architecture (ZH)
```

## License

- Pipeline / forge adaptations: follow Apache-2.0 attributions from img2threejs where files were ported.
- ThingJS runtime vendor binary is proprietary to优锘 / ThingJS; redistributed only for local preview under your existing license terms.

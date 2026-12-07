# GLB massing reference (v0.2.67)

**GLB vs 参考图 分支仅作用于 Step A（blockout 体块）。Step B+ 永远以 `reference.png` 为权威。**

## Scope table (hard)

| Pass | 有 `massing.glb` | 无 `massing.glb` |
| --- | --- | --- |
| **Step A blockout** | GLB 1:1 复刻（世界 AABB → 代码 Box） | reference 粘土剪影 + 合同 + 底图红框 |
| **Step B structural** | **reference.png** | **reference.png** |
| **form-refinement** | **reference.png** | **reference.png** |
| **material-pass** | **reference.png**（配色/玻璃/炭黑框） | **reference.png** |
| **lighting / later** | **reference.png** | **reference.png** |

Step A 过关后冻的是 **整体外包络**（W·D·H / footprint）— **禁止**后续为比例微调改整体体量；**允许**结构内凹/悬挑等进退（AABB 不变）。material-pass 仍只改材质。见 skill § **Envelope freeze vs structural recess**（v0.2.73）。

## Step A — GLB path

```bash
python scripts/init_workspace.py <case> --reference <img> --massing-glb <white.glb>
python forge/stage1_intake/measure_glb_massing.py --workspace workspace/<case>
```

- Map GLB meshes → `site-pad` / `mass-*`; size + center = world AABB.
- Accept: code vs ghost GLB. **Do not** ref-tune EXT in Step A.
- QC: `massingAuthority=glb` for Step A only.

### Lean Step A when user also sends 正/背/左/右 photos (hard — lesson 20260903)

**有 `massing.glb` 时，体块阶段不要拿四张立面图去猜主图 / 比立面语言 / 粘土剪影选权威。**

| Do | Do not |
| --- | --- |
| `measure_glb_massing.py` **一次** → Box 1:1；相机框住 GLB | 反复手写 AABB / Blender MCP / 多轮试量 |
| 把四张图 **只登记** `label`+`axis`（正面=+Z…）供 Step B+ | 用四张图争论「哪张像主楼」来改 EXT |
| 正面缺文件名时：问用户一句映射，或 `@` 仓库路径保留中文名 | 按 UUID 附件瞎猜 iso / secondary |
| Cursor 附件丢文件名 → 立刻问「1=正面…」 | 自行起 `cream-banded` 等描述性 id 盖掉朝向 |

口诀：**白模定体块；立面图只挂轴，留给结构/造型/材质。**

## Step A — Reference path

- Sequential underlay, proportionContract, red-box vs reference.
- No GLB required (init WARN only).

## Step B+ (both paths)

- Read **this `reference.png`** for every feature: facade bands, glass/grey split, relief, color, lighting.
- cmp / red-box / feature reviews vs **reference** — not vs GLB.
- **Forbidden:** use GLB colors or mesh layout for material/form passes.

## User phrases

| Phrase | Meaning |
| --- | --- |
| 体块只跟 GLB | Step A hard GLB mode only |
| 后续还是参考图 | Confirms Step B+ = reference (default) |
| 无白模 | Step A reference path |

## Both paths

- Deliverable = procedural `createThingModel.js`, not imported GLB.
- Preview ghost = Step A diff aid only.

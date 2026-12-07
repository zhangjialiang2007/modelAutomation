# Sequential underlay massing (对着底图一块一块建)

**User preference (v0.2.61+ / underlay default v0.2.69):** 底图**默认关闭**（需要对边再开）。顺序：**相机角度 → 场地底板完全重叠 → 建筑体块**。

## Site pad first (hard — 完全重叠)

**角度（elev/azim/side）对齐后，先生成 `site-pad`，与参考场地四边完全重合重叠，再起楼。** 底图可用（`?underlay=1`）也可对 cmp。

验收：**完全重叠**，不是「大小差不多」。垫在楼腰 / 整体平移 / 边线叉开 = FAIL。

| 错位类型 | 先拧 | 禁止 |
| --- | --- | --- |
| 边斜率已接近，整块平移（或像从楼腰切开） | **`REF_CAM.target`**（必要时 `orthoDistance`） | 先改 elev；只拧 `padW` |
| 同中心偏大/偏小 | `padW` / `padD` | 用 `mainW` 假扮场地 |
| 平面内挪锚点 | `padCx` / `padCz` | 混进建筑 EXT |
| 边斜率明显叉开 | 用户「视角不对」→ `CAMERA_OVERRIDE` elev/azim | 假装 `padW` 能改边角 |

Lesson (`charcoal-l-tower-wing-blockout-20260828`): 大小对了仍叠不齐 → **只调 target** 即可对上。

| Phase | `MASS_BUILD` | Visible | Gate |
| --- | --- | --- | --- |
| Camera aligning | props | pad props OK | `REF_CAM`（side/target/ortho） |
| After angle lock | `'pad'` | **`site-pad` only** | **完全重叠** vs ref site |
| After pad OK | `'pad+main'`… | pad + one primary | Tower/wing |
| Combined | `'all'` | all primaries | Block-count + silhouette |

Canonical: skill § **Site pad first** / § **Sequential underlay massing**.

## Rule (hard)

**底图默认关；需要对边再开；先底板重叠后楼；占位≠成品；一块一块加。**

| Phase | Underlay | Visible masses | Agent |
| --- | --- | --- | --- |
| Camera aligning | **OFF** default | Pad props; building EXT frozen | `REF_CAM` only; chat 占位≠成品 |
| Site pad | Opt-in ON | `site-pad` only | **target → padW/D → padCx/Cz** until 完全重叠 |
| Primary 1…N | Opt-in ON | pad + focused primary | One axis family |
| Capture (`?clean`) | **OFF** | — | Archive cmp / QC |

## Anti-patterns

| Wrong | Right |
| --- | --- |
| Camera OK → tower+wing immediately | Pad-only until **完全重叠** |
| Size OK + offset → elev / only `padW` | **`target` first** |
| 「量级接近」就算底板 OK | 四边与底图场地重合 |
| Underlay OFF by default | Default ON |
| Treat placeholder as finished shape | Chat 占位≠成品 |

## Related

- `reference_underlay.md`
- `camera_match.md`
- `massing_first.md`
- `mass_placement.md`
- skill § **Site pad first**

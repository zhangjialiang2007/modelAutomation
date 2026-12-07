---
name: img2blender
description: 图生 Blender 原生建模（本机 bpy CLI）。用 Boolean/Bevel/Solidify 等几何能力做体块→结构→造型→材质。modeling-backend=blender 时必须用本 skill；禁止 img2thingjs / createThingModel.js。
---

# img2blender（独立工作流 · 基于 Blender 几何）

这是 **另一套工作流**，不是 ThingJS 的换皮。建模能力来自 **Blender mesh / modifier**，交付 `.blend` + `.glb`。

**本 skill 的门禁与写法只约束 Blender 案；不影响 img2thingjs。**

## 与 ThingJS 的本质区别

| | ThingJS (`img2thingjs`) | Blender (`img2blender`) |
|--|-------------------------|-------------------------|
| 场景图 | `THING.Box` / factory JS | `bpy` 网格 + Modifier |
| 凹进 | 改 `position/depth` 或假盒子 | **真凹空**（按主空组织选原语：位移 / Boolean / 分段缩进） |
| 边线 / 厚度 | 薄 | **Bevel / Solidify / Inset** |
| 立面分面 | `facade-*` 薄板 | **mass 上按视角开洞/窗套**（禁贴纸平板） |
| 预览 | `preview.html` Playwright | `preview-glb.html` + 阶段截图 |
| 工具 | `*_img2thingjs_*` | **`*_img2blender_*`** |

口令：**backend=blender → skill=img2blender → 工具只用 img2blender_* → 几何用 bpy。**

## 模型精细度（新建项目可选 · `reviews/modeling-detail.json`）

| 档 | 硬差异（与中档必须可区分） |
|----|------|
| `low` | Boolean≥1；造型从简；paint 可较小；场地可不做 |
| `medium` | Boolean≥2；常规造型；paint≈1024 |
| `high` | 环楼 + ≥3 类真几何（按参考选类）；须有凸出次级构件循环或 Solidify·Inset；参考主视觉点缀独立几何（禁只靠贴图）；paint≥2048；细部咬合；site-* 或 `no-site`。 |

continue / 强制推进注入 `DETAIL=…`。主立面光墙、细部类不足或贴图过疏则 form/material 写入被拒。

## 多视角证据链（与 ThingJS 一致 · 硬）

与 ThingJS 同一套上传与清单：`reference.png` + `references/*` + `references.json`。

| 文件 | 作用 |
|------|------|
| `reference.png` | **对齐视口 / captureView**（体块锁相机、likeness 左图）——**不是唯一真相** |
| `references/*` + `references.json` | front / rear / left / right 等 **平等几何证据** |

硬规则（对齐 ThingJS SKILL）：

1. 每张带标签的证据图（`[front]` / `[rear]` / `[left]` / `[right]` / captureView）**平等参与还原**。  
2. captureView **只锁相机**，禁止只摹这一张做四面。  
3. **体块分轨**：单图 → 锁主体个数与家族比例；多视角（≥2 立面）→ 正/背定宽、左/右定进深。`blender-blockout-likeness` 只验对齐视口剪影（软）。inspect 看 `blockoutMultiViewOk`。  
4. **透视消解（硬）**：街景里「远处更矮/更小」是透视，不是真实体量差。须 **① 同檐口 ② 同排尺度接近**，但 **≠ 克隆 N 栋同尺寸孤立盒** 用对角线 position 装远近。  
   - **先还原参考整体轮廓**：连续板楼 / 转角 L / 贴边分段均可；禁止 `for + 共用 W,D,H` 排屋交差。  
   - 禁台阶高度、禁远处细条、禁同尺寸克隆排屋。  
   - 真退台 → `STEP_HEIGHTS=True`；真细辅楼 → `STEP_FOOTPRINT=True`；真相同多栋园区 → `CLONE_ROW=True`。  
5. **有该向照片 → 该向开洞/凹进/窗套必须跟那张图走**（在脚本或物体名中体现 front/rear/left/right）。  
6. **无该向照片 / 图中看不清 → 按建筑外观与常识推敲补全**（与 ThingJS「看不见也要补」一致）：古建推屋檐下椽望/梁枋短柱咬合，现代推竖肋/遮阳/女儿墙；**禁止**为交差洒几根悬空细棍。  
7. 材质：多视角时禁止四面共用一张正面 exclusive 贴图；paint/assets 须覆盖各证据视角（文件名或内容含 front/rear/left/right 等）。  
8. `derive_img2blender_parts` 须看全部证据标签；`authority` 写 `evidence:front+rear+…`。

## 单张参考（硬 · 必须推理背面）

口令：**单图 ≠ 只做正面；须自行推理背面/未见侧，并在当前阶段还原。**

1. 体块：推理背面**整体外包络**（栋数/比例/进深）；主退台/主凹不做。禁止背面完全不像同一栋。  
2. 结构：还原主退台/主凹与开口（Boolean 或真缩进）；单图须推理背面主凹/开口；禁止 `unseen rear stays solid`。  
3. 造型：环楼母题跟到背面；禁止正面戏台。  
4. 材质：背面同色系/同风格；禁止只挂正面图、背面中性灰。  
5. 验收只看 `review-top` + 两转角；单角有主母题而对侧空 = fail。

## 建模阶段（新建时勾选）

口令：**体块必选；结构/造型/材质按项目启用。未启用档跳过，勿写对应 `SCULPT_PASS`。**

配置落盘：`reviews/pipeline-stages.json`。仅体块案（如素方块）新建时只勾体块即可。

## 结构 / 造型（硬 · 对照参考，禁止敷衍）

不是配方填空，也 **不是**「挖几刀 + 贴图」交差。以 **全部证据图** 为准；单图则证据 + 推理背面：

### 结构档

口令：**有凹才凹；Void 先于 Fitout；先归纳主空如何组织再选原语；主量须连通；口不对禁止往洞里填细节；有证据图的立面禁止当成 unseen 留光墙；单图背面也要按推理还原主凹/开口。**

#### 主空组织 → 操作原语（硬 · 通用）

对照参考当场归纳，**不套楼型清单**。结构动手前必须在 `scripts/build_scene.py` 声明：

```python
VOID_ORGANIZATION = "continuous_band"  # local_openings | storey_setback | courtyard | mixed
VOID_PRIMITIVE = "displace"            # boolean | mass_split | through_void
```

| 主空组织方式 (`VOID_ORGANIZATION`) | 原语 (`VOID_PRIMITIVE`) |
|--------------|----------|
| `continuous_band` 连续凹带 / 绕角贯通带 | **`displace`**：对照参考列 **折点 knots** → `place_band_knots`/`insert_control_loops` **只在拐点插环** → `push_band`；**禁止**均匀 densify 堆直线段废点；**禁止**只动八角点；**禁止**声明 boolean |
| `local_openings` 局部洞 / 门洞 | **`boolean`** 或真 inset |
| `storey_setback` 整层退台 / 体块错位 | **`mass_split`** 分层 mass 或一次缩进 |
| `courtyard` 中庭 / 内院 | **`through_void`** 一次贯通，禁止多刀斜切 |

产物：`reviews/void-strategy.json`。结构验收连续失败≥2 且仍是局部 Boolean → **自动升级换原语**（`requireRebuild`），强制 displace 整段重捏，禁止再对齐局部缺口空转。

**结构参数 brief（硬 · 通用）**：结构前（或首次结构验收时）写出 `reviews/void-brief.json`：`organization` + `bandCount` + `bandHeightsNorm` + `depthClass` + `wrapExtent` + `pitchFamily`（对照参考归纳，**不套楼型清单**）。`bandHeightsNorm` = 各主空带相对总高的中心（0=底、1=顶，升序）；**带数对但落点错 = 不合格**。可用 `derive_img2blender_void_brief`。脚本建议同步声明 `VOID_BAND_COUNT` / `VOID_BAND_HEIGHTS_NORM` / `VOID_DEPTH_CLASS` / `VOID_WRAP_EXTENT` / `VOID_PITCH_FAMILY`。

**结构放行（硬 · 防误过）**：Vision pass **不够**。须同时满足：① `VOID_*` 声明与脚本塑形**组织一致**；② Vision 回报的模型 `voidParams` 与 void-brief **参数家族对齐**（带数/**高程落点**/绕转/走势；连续折带凹深以浅为准）；③ 截面探针（有 Blender 时）不与 brief 硬冲突（含 `bandHeightsNorm`；带数对齐时 deep↔shallow 软过）；④ **主空网格完整性**（非流形/零面积/细长碎面比过高 → fail；碎段/叠刀硬拒，位移浅带细核软警告）；⑤ 正常放行 `confidence ≥ 0.9`。`continuous_band` 的 `wrapExtent` **须 full_perimeter**（禁止 corner 交差）。口令：**有洞 ≠ 过关；折带浅推面；数量对位置不对也不过；破面碎面不过。**  

**结构/造型兜底（硬 · 防卡死）**：结构或造型连续验收失败 ≥4 次仍过不了 → **自动选历史最高相似度方案 pass**（`bestEffort`）再进下一档（**无 Fitout 填充契约**时造型兜底阈值 **2**）。**细核/体积硬拒同样计入结构 4 次**（禁止 review 时也会累加）；达阈值由写后路径或 unstick **自动放行结构**，并**机械把脚本里所有 `SCULPT_PASS` 提到 `form-refinement`（以后一次赋值为准）**；放行后禁止再写 structural / 禁止因同一细核拽回。造型兜底：**口内/封皮 craft 未做 → 仍硬拦进材质**；craft 已有但视觉挑刺、或环楼/点缀未齐 → **允许软过**进材质。**void-brief=courtyard 禁止把 brief 锁成 open_terrace**（庭院贯通空≠露台口内）。造型连败≥1 且视觉读成无口内/露台 → **立刻把 fitout-brief 降级为 none+surface 并同步脚本 FITOUT_***（防契约死锁）。`fitout-mismatch` 时 **禁止先补环楼横带**，先纠口内或 brief。Fitout 真完成 = 契约对齐且视觉不否决（禁脚本有名却假绿）。维修 Agent 若见结构已放行仍停在结构 → `advance_form`，只推进造型。口令：**捏不到完美就带最像的往前走；契约错了先改契约；没做 Fitout 不能走；做过仍不像就切档。**

**死循环排障（硬 · 跨档可重入）**：结构阶段已 unstick 过，**不阻止**材质档因 CLI/挂图再介入。材质机械挂图（通用）：`assets≥2` 且缺有效 `load_image_mat(bpy,…)` / kwargs 叠段 / hung=0+Cycles → **自动写入标准挂图到全部 mass-***、删末尾 render 并 rebuild。口令：**排障跨档可重入；缺挂图也能机械修，不只写 fixPlan。**

**禁止跳档进材质（硬）**：造型验收未 pass（含未兜底）时 **禁止** 写 `material-pass`；强制推进不得在结构/造型 pending 时催材质。口令：**结构→造型→材质，过一档走一档。**

**阶段冻结（硬 · 防回退）**：`SCULPT_PASS` 已进造型/材质后，**禁止**因改脚本 mtime / 指纹漂移把案拽回结构或体块。任何 Bevel（含 detail）在造型档硬拦并要求删倒角，**不**因此打回结构。体积完整性灾难（细核/碎段硬）仍可拦。口令：**过了结构就冻住；倒角就地删，不重做结构。**

#### 控制顶点（硬 · 通用 · 位移塑形）

1. **折带感 = 关键折点上的控制点**，不是边上均匀密铺。直线段少点或不加点；立面拐点 / 转角换向才插点。  
2. 对照参考写出归一化 `knots`（0..1），用 `geom_ops.place_band_knots` / `insert_control_loops`，再 `push_band`。可声明 `VOID_BAND_KNOTS=(0.22,0.48,0.72)`。  
3. **禁止** `densify_edges(cuts=3+)` 均匀密切冒充折面（点多但拐点不对 → 软槽/波浪）。  
4. **禁止**因超时砍掉折点环、改回粗盒斜切。

#### Void → Fitout（硬 · 通用）

1. **结构档只做主空轮廓与连通**（洞/凹怎么组织、转角是否同类、主量是否一块）。  
2. **口内填充一律留给造型档**：后退墙厚、楼板、栏杆、deck/soffit/玻璃、加厚补板等。  
3. **禁止**主空未对就往口里加细节「遮丑」；验收 fail 也不得把 fix 写成补厚度/补楼板。

其余：

1. 保留实心 mass；对照证据图做主退台/主凹与开口（只挖图上看得见的洞/凹）。  
2. **主量须保持一块连通体**；禁止叠布尔切成细核或多段。碎稿 → 从干净主量按原语整段重捏主空，禁止在烂布尔上再叠切。  
2b. **禁止任何 Bevel**：`mass-*` / `detail-*` / `facade-*` / `cue-*` 一律直角棱边；禁止 `modifiers.new(…BEVEL)` / `bevel=…`（含造型细部）。  
3. 有 `left`/`right` 证据 → 必须按该图处理几何 **和** 贴图；禁止注释 `unseen right stays solid` 直接留光墙。  
4. 仅一张参考 → 按建筑类型推理 rear/left/right 主退台/主凹/开口并做；禁止只挖 capture 正面。  
5. 平实墙/窄窗按图保持，禁止无凹硬挖。  
6. 细密窗格可留给材质，但侧立面 paint 须有 `face=='left'/'right'` 分支（窗洞或分色分缝），禁止纯灰格。

### 造型档（不可跳过 · 分批）

1. **Boolean 次数 ≠ 造型过关**。  
2. **分三子阶段（硬 · 防 CLI 超时）**：脚本声明 `FORM_SUBSTAGE='fitout'|'ring'|'accent'`，进度见 `reviews/form-substage.json`。  
   - **Fitout**：只做口内/内缩壳；**禁止**本批 dense 窗框/栏杆循环。  
   - **环楼**：四边同构细部；控制 `range` 密度，超预算拒写。**宁可少量多次 write**（如先正背、再两侧），禁止一次 `10×27` 级嵌套 `box()` 把 CLI 拖到数分钟（用户侧会像卡死）。优先批量网格/`from_pydata`，少用逐窗 `primitive_cube_add`。  
   - **点缀**：入口/机房等；无焦点则 `FORM_ACCENT_SKIP=True`。  
   - 子阶段未齐禁止 `review form` 过关 / 进材质。  
3. **Fitout 契约（硬 · 通用 · 对照参考）**：造型前写出 `reviews/fitout-brief.json`：`fitoutClass` + **`apertureSeal`** + **`glassPlacement`**（`surface|recess_lip`）+ `needsRail` + `needsSoffit`。可用 `derive_img2blender_fitout_brief`。脚本：`FITOUT_CLASS` / `FITOUT_APERTURE_SEAL` / **`FITOUT_GLASS_PLACEMENT`** /（仅 recess_lip）`FITOUT_GLASS_SKIN_INSET`。  
   - **平幕/窗格在立面皮上** → `apertureSeal=open` + `glassPlacement=surface`（贴图即可）。  
   - **斜撑/网架/外皮构架贴在玻璃外或表面**（蚕茧塔等）→ `glassPlacement=surface`，`fitoutClass=none`，**禁止**判成深 `glazed_recess` 再把玻璃往里推。  
   - **真挖空凹口 + 外口透明封皮** → `apertureSeal=glazed_skin` + `glassPlacement=recess_lip`（口沿内缩壳）；**内侧 Fitout 照做**。  
   - `glazed_recess` / `open_terrace` → **必须**整齐口内填充；**透明壳 ≠ 口内填充**。  
   - `surface` 可 flush；把表面玻璃推进结构深处 = fail。`recess_lip` 才强制内缩。  
   - `fitout-glass-skin-*` **禁止**挂 `facade-*.png`。  
   - **结构已放行 → 只改造型**；禁止打回 structural。  
4. 参考看得见的门厅/阳台/屋顶机房/出檐 → 几何做出（点缀批）。  
5. **图中看不清的细部**：按建筑类型用常识补咬合简模；**禁止**半截悬空柱。  
6. **环楼一体（硬）**：`for side in sides`（或 ±X±Y）四边同构；**禁止**只正面一排 detail。  
7. 或 Solidify / Inset 做可见厚度。  
8. **禁止** 结构完直接 `material-pass`；**禁止**一次写齐所有 dense 细部导致 CLI 超时。

口令：**造型 = Fitout→环楼→点缀；surface 贴外皮、recess_lip 才内缩；禁把幕墙推进结构里；结构放行后不打回。**

## 材质 / 场地（硬 · 对照参考）

材质档 **不是**「随便挂两张 png 就算过」。须对照 `reference.png` / `references/*`：

### UV / 分体挂图（硬 · 防「底下乱贴」）

口令：**一张整楼 facade 图 ≠ 可以套到每一个 mass-*。挂了 Image Texture ≠ 材质合格。**

1. **共面主楼**（`mass-tower-*` + 同宽同面的主 `mass-podium-*`）必须**同一套世界 UV**：优先 `geom_ops.main_mass_world_bounds` + `geom_ops.apply_facade_world_uv`（paint 也按同一世界坐标画窗格）。  
2. **禁止**对每个 `mass-*` 各自算局部 AABB 再投影（塔/裙各 0..1 → 窗格错位、拉伸乱跳）。  
3. **禁止**多套硬编码除数打架（如 podium `z/6.2`、塔 `z/27`）或 material-pass 内多段各自写 UV。  
4. **附属体**（`hall` / `wing` / `canopy` / `annex` / 错位矮厅）**禁止**只挂 tower/podium：  
   - 玻璃廊 → 单独玻璃材质；  
   - 雨棚/实墙辅体 → 素色或按**自身 AABB** 局部 UV + 专图；  
   - 禁止附属体继续 `blockout-neutral` 灰。  
5. 禁止对全部 `mass-*`（或只挂主楼却让附属体吃整楼图）写死 `(p.x+C)/W`、`p.z/H` 不分支（写入会被拒）。  
6. 基座开间柱网须与塔楼竖缝对齐（paint 与 Boolean 用同一套 x 坐标）。

### 侧立面 paint（硬 · 防「端墙浮窗」）

1. 有 left/right 证据 → `face=='left'/'right'` 按**整面**画：实墙分色分缝，或窗带铺满该向可见宽度。  
2. **禁止**灰墙上只盖一列窄窗（如 `window(.59,.70)` 竖戳）——预览会像乱贴浮窗。  
3. 结构若挖了 `left-small-window` 等侧洞，paint 窗带 U 宽须 ≥0.25 并与洞位对齐；参考其实是实墙 → **删侧挖洞**，不要又挖又戳。  
4. 无该向照片的端墙：允许实墙分缝，禁止发明一列装饰窗交差。

### 墙面颜色与明度

1. 参考墙体偏白 / 浅灰 → paint 主墙 Base Color **高明度**（避免整面中灰、深灰「粘土感」）。  
2. 禁止默认 `Principled` 灰泥色交差；禁止只靠预览暗光把白墙看成深色却不改贴图。  
3. 窗洞/阴影可以深，但 **实体墙面区域** 须跟参考同色系（白墙不能画成深咖/深灰）。  
4. `load_image_mat` 后检查：主 mass 贴图平均亮度应接近参考墙面（肉眼：白墙在 GLB 预览里仍应读成浅色）。

### 场地构件（参考里有就要做）

参考图可见、且影响「像不像现场」的周边物，**material-pass 必须补简模**（低模盒子/薄片即可，禁止忽略）：

| 参考里常见 | 命名建议 | 做法 |
|------------|----------|------|
| 地坪 / 铺装 / 马路 | `site-ground*` | 贴地薄板，色跟参考地面 |
| 绿化 / 树丛 / 草坪 | `site-green*` / `site-tree*` | 绿块或矮锥，色跟参考植被 |
| 小车 / 停车 | `site-car*` | 小盒近似车身比例与位置 |
| 围墙 / 路缘 / 小品 | `site-prop*` | 按参考位置摆 |

口令：**建筑 mass 对了 ≠ 完成；参考里的场地也要进 GLB。**  
无场地的室内/纯立面特写参考 → 可只做建筑，并在脚本注释写明 `no-site: closeup`。

## 硬禁止

1. `load_skill(img2thingjs)` / `createThingModel.js` / `THING.*` / `capture_img2thingjs_preview`  
2. 用深色盒子 **冒充** 凹进  
3. 只改 `SCULPT_PASS` 跳档  
4. 空场景跳过 blockout；默认外包络  
5. `assets/` 为空写 `material-pass`  
6. 墙面贴 `facade-*` 假窗平板凑数  
7. **只做对齐视口 / 正面**，忽略已上传的 rear/left/right 证据图  
8. 多视角下四面共用一张正面贴图  
9. **任何 Bevel / 全边倒角**（mass/detail/facade/cue 都不行；横平竖直直角棱边）  
10. **白墙参考却输出整面深灰/深咖贴图**  
11. **参考有明显绿化/车辆/地坪，GLB 却只有光秃建筑**（未标 `no-site`）  
12. **对全部 mass-* 做四面×多层密窗网格 Boolean**（空壳线框）  
13. **结构档只留光秃盒子、几乎无开洞/凹槽/屋檐**（细节全丢）  
13b. **结构档口不对就往洞里填细节**（后退墙/楼板/栏杆/deck/soffit/加厚）——Void 未成先 Fitout  
14. **透视近大远小建成台阶楼 / 细条远楼 / 同尺寸克隆排屋**（含 `for+W,D,H` 对角线复制）  
15. **hall/wing/canopy 与主楼共用整楼硬编码 UV**（底下/侧厅「乱贴」）  
16. **附属体只留中性灰、material 只挂 tower/podium**  
17. **侧立面灰墙+一列窄浮窗**（`window` 的 U 带宽过窄）  
18. **悬空细部**：廊柱/栏杆柱/檐下短柱不落到楼面或不顶到梁/檐底；看不清细部时宁可用咬合的简模组合，也不要漂浮短棍  
19. **正面戏台**：细部只做 captureView/正面一排，其它方向光盒（高精细会拒）

## 四阶段门禁

| 档 | 过关含义 |
|----|----------|
| `blockout` | 整体外包络 mass-*（栋数/比例/进深）+ 相机；先定 `MASS_ASSEMBLY` / `mass-brief`；**不做主退台/主凹/Boolean/材质** |
| `structural-pass` | 主退台/主凹 + 真挖空；**有多视角证据时各向须有对应开口痕迹** |
| `form-refinement` | 立面/边线推敲；多视角缺向 → 不过；禁 Image Texture |
| `material-pass` | paint→assets≥2 挂 mass-*；侧墙画满/实墙（禁浮窗列）；附属体玻璃/素色；主楼世界 UV；墙面色系跟参考；有场地则 `site-*` |

### 阶段验收 Agent（硬 · 硬过 ≠ 放行）

体块 / 结构 / 造型 / 材质硬门禁过关后必须 `review_img2blender_stage(stage=blockout|structural|form|material)`：vision 对照参考 + `renders/*`，写入 `reviews/stage-review-{stage}.json`（含 fingerprint）。  
**验收标准（粗 · 多角度）**：每一档验收前系统必须先拍模型 orbit 三图（俯视 `review-top.png` + `review-corner-front-right/left.png`），**统一机位/画幅/Cycles CPU 2spp textured**（有贴图保留，无贴图灰 Principled；含顶视补光）。体块/结构与造型/材质同一套截图标准，避免 solid 1spp 顶视噪点把浅凹误杀成「看不清」。有多向参考则对照参考；**仅一张参考时须自行推理未见侧并在本阶段还原**（看两转角）。禁止只做单角就 pass；「一角有主母题、对侧光秃」算大错必须 fail；次要细部缺失不因此 fail。无主空/浅凹（void-brief `bandCount=0`）允许轻量结构放行，禁止用 `full_perimeter` 等声明对抗 brief。  
**体块验收口径（硬）**：立面验外包络（栋数/宽高比/进深）+ **俯视验平面家族与装配**（一字/L/U/围合/蛇形；多块有缝须拼合）。**不验**窗洞、Boolean 开口细部（留给结构档）。fail 后 fix 只能改 mass 平面分段/独立外包络/W·D·H/栋数。  

**体块装配原语（硬 · 通用）**：多块案动手前先拆单——写 `reviews/mass-brief.json`（每块 id/role）**或**在脚本声明：

```python
MASS_ASSEMBLY = "segmented"  # monolith | segmented | cluster | ring_continuous
MASS_COUNT = 6
GAP_POLICY = "readable"      # none | readable | tight
```

体块短迭代：**只改 mass 外包络**；禁止提前 Boolean 开洞、挂贴图、堆 detail/fitout。  

| 装配 | 何时用 | 写法 |
|------|--------|------|
| `monolith` | 单一体/一条板楼 | 1–2 个连续 mass |
| `segmented` | 俯视能数出多块且块间有缝/深槽 | **每块各自完整外包络**；缝是空的 |
| `cluster` | 多栋园区 | 多 mass，各自完整 |
| `ring_continuous` | 真连续环/中庭环 | 连续 core/ring，不是尖瓣蛋糕 |

禁止「画一圈 outer → 按下标切开 → `rim+[center]` 汇到尖点」冒充 segmented（一体切片 ≠ 拼合）。颜色分区 ≠ 体量分区。  
口令：**先定拼法，再堆盒子；有缝就分段，禁止一笔画完再切开。**  
**结构验收口径（硬）**：真凹/开口 + **主结构母题的组织方式与参考同类**（对照参考当场归纳，不套固定清单）+ **主量连通**。禁止仅因各向都有凹/开口就 pass。口内填充/造型细部不全不 fail；组织方式错/假凹/细核碎段/背面光墙 = fail。fail 后按原语只修主空轮廓，禁止再叠布尔、禁止口内填充、禁止加窗框栏杆。  
**pass 才放行下一档**；fail → 按 `issues`/`fix` 改大错误再验（须点名哪一向）。脚本/网格一变 fingerprint 作废须重验。  
**写后验收锁（硬）**：每次改 `scripts/build_scene.py` 后，硬门禁已过则必须先 `review_img2blender_stage`；未验收禁止连写。验收失败 → 只许一次 `old_string/new_string` 纠正 → 立刻复验；**同稿连续失败≥2 → 禁止空 review**，必须先改几何再复验。  
**写后细核硬拒（硬 · 通用）**：**碎段/叠刀** → **禁止 review**，须整段重捏。**纯细核 + 位移浅带（`VOID_PRIMITIVE=displace` / `push_band`）→ 软警告，仍可验收**（交给截面探针/视觉判带数）；禁止再叠布尔加深。布尔堆出来的细核仍硬拒：减凹深或改 displace。结构连续失败≥3 且碎段 → **允许整段按原语重捏主空**。细核硬拒连续 ≥4 → **自动 bestEffort 放行结构进造型**。  
**细核↔截面探针对齐（硬）**：`continuous_band` 一律浅凹位移（brief 的 deep/through 会钳成 shallow）；探针对浅带更敏感；带数对齐时 deep↔shallow 不硬掐。口令：**折带用浅推面，勿深布尔；硬门禁过 ≠ 放行；写后必验；碎段禁验收；同稿禁空 review；Void 先于 Fitout。**

### 死循环排障 Agent（监管加强）

同档催办 ≥2 次仍不推进、或 **CLI 超时 / assets 齐但 hung=0** 时提前注入 `unstick_img2blender_case` → `reviews/unstick-diagnosis.json`（`rootCause` + `fixPlan`；缺挂图时**自动补写**）。  
常见：`cli_timeout`（删 Cycles/render）、`material_hung`（机械挂到全部 mass-*）。  
按计划最短 patch；**不弱化门禁、不伪造过关 JSON**。同一卡住指纹只排障一次。  
口令：**空转/超时先 unstick，再按 fixPlan 改；勿空转 inspect。**

脚本：`scripts/build_scene.py`、`scripts/geom_ops.py`。

材质挂图（硬 · 防死循环）：**必须** `from geom_ops import load_image_mat`（或 `next(n for n in nodes if n.type == "BSDF_PRINCIPLED")`）。  
**禁止** `nodes.get('Principled BSDF')`（中文 Blender 节点显示名不同 → AttributeError → 强制推进空转）。写入工具会直接拒写。  
**禁止 paint 空转**：`assets/` 已有 ≥2 张且 `materialHung=0` 时，禁止再写 `paint_facade_free.py`；唯一动作是 patch `build_scene.py` 挂到 `mass-*`。

## 工具

| 工具 | 作用 |
|------|------|
| `continue_img2blender_case` | 连跑 / Todo（含 `needsStageReview`） |
| `inspect_img2blender_scene` | 体检（含 `evidenceElevations` / `missingEvidenceElevations`） |
| `write_img2blender_scene` | 写脚本；build 自动 CLI；paint 写后自动 python |
| `read_img2blender_file` | 读本案文件 |
| `derive_img2blender_parts` | 可选清单（vision 看全部视角） |
| `run_img2blender_build` | 补跑 CLI |
| `review_img2blender_stage` | **阶段验收 Agent**：硬过后再 vision 放行 |
| `unstick_img2blender_case` | **死循环排障 Agent**：诊断 + fixPlan |

### 写入防卡死（硬）

上游对流式 tool JSON 有「连续空白」上限；**一次塞整份长 `build_scene.py` 会报**  
`Tool arguments stopped making progress: consecutive whitespace`。

1. **首次 blockout**：整文件 `content` 只写短骨架（建议少于 80 行 / 8KB）。  
2. **structural / form / material**：`read_img2blender_file` → `write_img2blender_scene` 带 **`old_string` + `new_string`** 局部 patch。  
3. 禁止反复整文件超长 rewrite；单次 `content` 过长会被工具直接拒写。

## 自动连跑

1. `load_skill(img2blender)`  
2. `continue_img2blender_case`  
3. blockout → **review** → structural → **review** → form → **review** → material → **review**  
4. 卡住 → `unstick_img2blender_case` → 按 fixPlan write  
5. 只用 `*_img2blender_*`  

---
name: img2thingjs
description: 图生 ThingJS / 体块编辑器交接 / 分 pass 重建。用户说 img2thingjs、图生三维、体块、白模、立面重建、打开编辑器、继续某 case 时使用。
---

# img2thingjs（TModel 入口）

工程默认：`projects/img2thingjs`（可用 `IMG2THINGJS_ROOT` 覆盖）。  
权威细则：`<ROOT>/.cursor/skills/img2thingjs/SKILL.md`（分段读 Form relief / Material freeze / **Envelope freeze vs structural recess**）。

目标：对齐原版 Cursor/E 盘工作流观感（约 0.95）。**红框/立面意图 > 弱脚本过关。**

## 编辑器交接路径（硬 · 与 E 盘一致）

交接后 `massingFrozen=true` 只冻结 **整体外包络 AABB**（`EXT` / 交接盒子的 W·D·H·中心），**不是**冻结「两块粘土盒永远留着」。

**结构清单（硬 · 参考图定义）：** 交接后先 `derive_img2thingjs_structural_parts` → `reviews/structural-parts.json`。  
门禁按该清单验收（`massList` / `cueOwnership` / `recessHints` / `protrusionHints`），**不是**固定 E 盘模板。图上没有的 `present:false` 禁止建造。  
**软验收（减少空转）：** mass/cue **语义对齐**即可（不必精确同名）；凹进达到清单 `minRatio` 的约 65% 即过硬门槛；凸出看几何可读性，不全量 kinds 字面匹配。软偏差写入 `softWarnings`，不拦连跑。  
**凹进比非硬指标：** 仅当清单 `recessHints` 要求（`minRatio>0` 且 front/rear 未双 false）才验收；平直立面应写 `minRatio:0, front:false, rear:false`，**禁止**为过关硬凑 ≥12% 或空转调 Z。

## 模型精细度（新建项目 · `reviews/modeling-detail.json`）

`low` / `medium`（默认）/ `high`：控制生成细节预算（结构挖洞多少、贴图窗格疏密、场地是否必做），**不是**网格细分。continue 会带 `DETAIL=…`。密窗格仍留给 material 贴图，禁止结构密挖空壳。

**结构阶段忽略材质（硬）：** derive / structural-pass **只看体块几何**——哪里要凹、哪里要凸（出挑/外框/压檐/雨棚）、哪里补 soffit/柱。  
清单必须同时填 `recessHints` 与 `protrusionHints`。凸 = 外皮留在冻结 EXT 上、内心/地面/幕墙后退，**禁止涨出外包络**，也**禁止只 inset 交差**。  
**禁止**因立面深灰/米色、玻璃幕墙观感、窗格疏密去拆 `mass-*` 或写进清单 note。配色与密窗格留给 material-pass。

**结构尺寸跟场景比例（硬）：** derive 会注入编辑器 `intake/editor-scene.json` 盒子 / AABB。  
写 factory 时 **W·H·D 必须来自这些盒子 × 比例**（如 `podiumH≈0.22*mainH`，`recess≈minRatio*mainD`）；  
**禁止**另发明绝对尺寸重写外包络。ThingJS `Box(w,h,d)` = X宽·Y高·Z深。

## 自动连跑关 / 局部修改（硬 · 优先于整段 structural）

当页面 **「自动连跑」关闭**，或用户说内凹/只改/局部/红框/这个位置 / 消息含 `[IMG2_LOCAL_PATCH]` `[IMG2_AUTO_PIPELINE_OFF]`：

1. **只做局改**：先 **read 磁盘当前** `createThingModel.js`，再真 inset/删用户点名的行；**一次 write 后停**。  
2. **禁止** `continue_img2thingjs_case`（整段 mandatory）。  
3. **禁止**无明示就 `derive_img2thingjs_structural_parts`。  
4. **禁止**按完整 structural 配方推倒重做（翼楼薄片、透明空壳、整案重拆 mass、擅自加满套柱廊/soffit）。  
5. **禁止**删掉已有 `mass-tower-shaft` / `mass-pavilion*` 只留半截基座。  
6. 「内凹」= **改 `mass-podium*` 的 D/position**；**禁止** `mass-*-recess` 贴面假盒子。  
7. 「删柱/删 soffit」= **只删那些 id 相关行**；禁止用对话里旧坏稿整文件 rewrite。  
8. 关连跑 write 会被拒：丢主量、内容缩太多、新加翼楼/透明壳/假 recess 盒；勿为过门禁加戏。  

口令：**关连跑 = 局改；局改 = 真 inset/删指定行，不重拆、不贴假凹进。**  
整段推进请用户打开「自动连跑」或点「继续生成三维」。

进入 `structural-pass` 及以后时（仅 **自动连跑开** / 用户明确整段续做）：

1. **不要**再 `buildBlockout` 式保留 `box-demo` + `box-*` 实心粘土当主楼。  
2. **先有 structural-parts.json**（看 `reference.png` + 四向）；无清单不得宣称结构完成。  
3. 用 `EXT` 在壳内实现**清单上 present:true** 的 `mass-*` 与对应轴上的 `cue-*`（白模/中性色即可）。  
4. **结构必须比体块更深（硬）：** 禁止只把 `blockout-*` 改名 `mass-*`。须做出相机可读的**凹与凸**——架空+出挑、连廊退进、真 inset、**外框留在 EXT 前皮**、柱+soffit、可量测压檐；预览上应明显有别于体块剪影。  
5. `mass-tower-crown*` **仅当清单 present:true**；门禁不强制 crown  
6. 密窗格 / 深色涂料感 / 层间线 defer 到 form 薄板 + material 贴图；结构档不要窗农场。结构档**要**做可量测的凸框/出挑（不是窗格）。

**禁止**：无清单 / 无视清单只调 `RECESS`；清单 `present:false` 仍建造；结构未过冲材质。  
**禁止**：按材质/颜色拆双塔或另开玻璃体量（除非粘土剪影高度+底盘都独立）。  
**禁止**：`new THING.Group`（用 `Object3D`）；`new THING.Cylinder(数字,…)` 位置参数（须 `{ radiusTop, radiusBottom, height, parent, position, style }`，失败可退回 Box）。否则预览起不来 → 截图门禁死循环。

口令：**外包络听编辑器；零件清单听参考图几何（structural-parts.json）；结构不问材质。**

### 纯 AI 模式 · blockout（硬 · 对齐 Blender）

无人工编辑器时，**体块也必须基于参考图**。体块 = **整体外包络**，不是结构预演。

1. **相机硬锁 Orthographic（防越改越歪）**：`frameThingModelCamera` 必须 `cam.setProjectionType('Orthographic')` + `orthoDistance`；俯视/转角参考须同视角。  
   - **先相机后盒子**：禁止在透视下拧 H/W/D。  
   - 缺 Orthographic → 拒写 / `blockoutTodo` 不过门禁。  
2. **几何硬门禁**：有效主体盒（非 stub）、进深非卡片薄板；多视角时按侧立面定 D。  
3. 看 `reference.png` 定主体个数、相对位置、家族比例；不要套预设配方。  
4. **透视消解（硬）**：近大远小 ≠ 真实体量差；同檐口 + 同排尺度接近；禁台阶/细条；也禁克隆 N 栋同尺寸孤立盒装透视——先还原连续/转角整体轮廓。  
5. **外包络 only（硬 · 与 Blender 共用纪律）**：**禁止**体块档做主退台 / 斜向退台 / 螺旋廊 / 主凹 / 柱廊 cue。剪影不像 → **只调 W·H·D/平面分段**；退台一律留给 `structural-pass`。写入含斜退台/spiral/setback/cue-col 等会被拒。  
6. **剪影 likeness 仅软提示**（`blockout-likeness.json` 可评分但不硬拦 handoff）；**不得**为刷剪影提前挖结构。  
7. 弱体块 / boot 崩溃 → 先修好工厂再推进。

口令：**体块 = Orthographic + 外包络几何；禁提前挖退台；同檐口消解透视；剪影不硬拦。**

### form-refinement

- 按立面挂 **整面** `facade-tower-*` / `facade-podium-*` / `facade-base-*`（有冠才 `facade-crown-*`），分色分区。  
- **密窗格办公楼**：窗网格 **留给 material-pass 贴图**，不要在造型档用几何假窗格。  
- **禁止默认层间横条（硬）**：不要再加 `relief-tower-groove*` / `groove-tower-*` / `relief-tower-cornice` / `relief-tower-sill` / `relief-*-band` 这类「装饰性水平带」。层间分缝用材质贴图表达；用户已明确此类横条鸡肋。仅当参考图有**清晰、可量测的真凸檐/勒脚体量**（不是细线）才允许单独做对应 `mass-*`/`cue-*`，禁止配方化铺满塔身。  
- **禁止盖住结构（硬）**：若确有 `mass-tower-crown2` 退台，薄板须贴合小体量；禁止 full-depth `relief-*`（门禁 `formOccludesStructure`）。  
- **禁止稀疏假竖挺（硬）**：3～15 根 `mullion-tower-*` 假装密窗格（门禁 `formSparseMullionNoise`）。  
- **禁止** `style.image`（贴图只在 material-pass）。  
- **禁止薄板封死凹进（硬）**：门禁 `facadeSealsRecess`。

### material-pass

- **硬要求：对照本 case 参考分面自绘**，禁止用 `gen_img2thingjs_facade_maps` / 默认冲孔网格当**最终**贴图交差。
- **允许同参考图多案**：多项目可用同一套原图；**禁止**互拷产出。
- **全阶段禁串案（硬）**：
  - 会话内禁止 `read`/`write` 其它 case 的 `createThingModel.js`、`structural-parts.json`、`paint_facade_free.py`、`assets/*`、`facade-params`
  - factory 与邻案实质相同（只改 case 名）→ 拒写 / `factoryCollidesWithSibling`
  - 参考图不同时：structural/form 段配方同构、或 structural-parts 清单同构 → 拒写/门禁不过
  - 材质：tower PNG / paint 同构仍卡
- **须吃本 case 色板**：若已有 `reviews/facade-params.json`，paint 脚本里必须出现 `faces.front.wall` 的 `R, G, B` 字面量；否则判 `paintIgnoresFacadeParams`。
- **推荐流程**：
  1. 只用**本 case 目录里的** `reference.png` + `references/*`（可与别的项目同源）。
  2. 对本 case `derive` 清单 → 独立写 structural / form → 独立 paint → assets。
  3. **禁止**打开邻案 factory/paint 当模板。
  4. `run_img2thingjs_cli` 只跑本 case 脚本。
  5. factory `material-pass` 只挂本 case `./assets/…`。
- **禁止终态**：仅调用 `derive_img2thingjs_facade_params` → `gen_img2thingjs_facade_maps` 产出的均匀冲孔（manifest `generator: gen_facade_maps.py`）即收工。
- **禁止** `data:` / `toDataURL` 直挂、`reference.png` 直链、贴 `mass-*`。
- `gen_*` / `derive_*` 仅允许当你要临摹起步色板时用，**用完必须再 case 自绘覆盖**。

### 材质完成后 · 底部楼板 `floor`（硬）

结构 + 造型 + 材质门禁都过了之后，**立刻**补地面楼板，再宣称主流程完成。

1. **先 read** 磁盘当前 `createThingModel.js`。  
2. 若已有 `name: 'floor'`（精确此名）→ 跳过。  
3. 否则 **只追加一块** `THING.Box`，`name` 必须是 **`floor`**（不要 `mass-floor` / `cue-floor`）。  
   - 平面对齐**主楼外包络** W×D（`EXT.towerW`×`EXT.towerD`，有裙楼/整体 AABB 时用外包络宽深）  
   - 厚度约 **0.2**（0.15–0.25）  
   - 贴地：`position` y ≈ 厚度/2（如 `0.1`），x/z 对齐主楼中心  
   - 中性浅灰即可，**不挂贴图**  
4. **禁止**重做 structural / form / material；禁止改 EXT；一次 write。  
5. **导出 GLB（硬）**：`floor` 对应的 glTF **node.name / mesh.name 必须是 `floor`**，禁止变成 `Node_6` / `NodeXX`。预览「导出 GLB」会把 ThingJS `name` 写入节点。

口令：**材质过关 → 主楼底下加 `floor`；只加这一块。导出 GLB 节点名也是 `floor`。**

#### 贴图挂载铁律（效果自绘，挂载必守）

1. **落盘再挂**：写入 `assets/` 后用相对路径；禁止 `data:` 留在 `style.image`。
2. **路径用相对**：`./assets/facade_tower_front.png` 等。
3. **挂到 `facade-*` 薄板**，不要贴 `mass-*`。
4. **tintFacade**：`color` + `image` + `setStyle('image', …)`。
5. **mass/cue** 再刷一次 `color`。
6. **验收**：四面应能看出跟参考走的差异；禁止四面同一套灰冲孔纸。

## 质量门禁（硬）

1. 结构：须有 `reviews/structural-parts.json`（参考图派生）；工厂对照清单；缺清单或 mismatch → `needsStructuralPartsManifest` / `structuralPartsMatchOk=false`  
2. hygiene + Playwright capture/cmp  
3. 红框/cmp 立面意图优先于脚本 PASS；禁止问「要不要做下一档」

## 与 Blender 共用的阶段合同（ThingJS 适配执行）

口令：**体块外包络 → 结构 Void → 造型 Fitout→环楼 → 材质自绘；硬门禁过 ≠ 放行。**

1. **体块**：整体外包络 + 相机；**禁**斜退台/螺旋廊/主凹/cue（对齐 Blender「不做主退台/主凹」）。  
2. **结构（Void）**：清单须填 `voidOrganization`；允许柱/soffit/出挑；**禁止** `mass-*-recess` 假盒子；**禁止**结构档塞 deck/glass-skin/密 mullion/`facade-*` 板。  
3. **造型分批**：Fitout（声明 `GLASS_PLACEMENT=surface|recess_lip`；有柱廊须 inset facade）→ 环楼分面 → 点缀/`FORM_ACCENT_SKIP=True`；子阶段未齐禁进材质。  
4. **阶段验收（多角度）**：硬门禁绿后须 `review_img2thingjs_stage`：优先用**使用者已打开的预览页** WebGL 截 `renders/review-top.png` + 两转角（预览须在线心跳）；无预览再回退 Playwright。vision 必须看 top+两转角；禁止只看对齐视口单张就过。无 LLM 且 orbit+captureOk 可软过；写后验收锁禁止未验叠写。  
5. **卡死**：`unstick_img2thingjs_case`（体块提前挖退台/假凹/过早 Fitout/封凹/assets 未挂可机械挂图）；禁止伪造过关 JSON。

## 自动连跑

1. `continue_img2thingjs_case`  
2. blockout 外包络 → review blockout  
3. `derive_img2thingjs_structural_parts`（无清单时；填 voidOrganization）  
4. structural：按清单 mass/cue 真 inset → write → 门禁 → **review structural**  
5. form（Fitout→环楼→点缀）→ review form → material（**case 自绘 paint_facade_free.py → assets**，禁止 gen_facade_maps 终态）→ review material  
6. 卡住 → `unstick_img2thingjs_case`  
7. 材质过关后追加 `name:'floor'` 主楼底薄板（贴地、对齐 W×D）  
8. 预览 `?pass=material-pass`

## 工具

| 工具 | 用途 |
|------|------|
| `continue_img2thingjs_case` | 续做入口 |
| `derive_img2thingjs_structural_parts` | vision 看参考图 → `structural-parts.json` |
| `inspect_img2thingjs_factory` | 体检（含清单匹配 / 子阶段 / stage-review） |
| `write_img2thingjs_case_file` | 写 factory / structural-parts（自动门禁） |
| `review_img2thingjs_stage` | **阶段验收（多角度）**：orbit 拍四面+俯视 → vision 粗验放行 |
| `unstick_img2thingjs_case` | **死循环排障** + 可选机械挂图 |
| `capture_img2thingjs_preview` | 截图 + cmp |
| `gen_img2thingjs_facade_maps` | **禁止作终态**；仅可选起步，须再 case 自绘覆盖 |
| `read_img2thingjs_canonical_skill` | 分段读权威 SKILL |

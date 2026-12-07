# 可复用提示词：img2thingjs 可下钻建筑（修订版）

> 已写入仓库：`grimoire/feedback/drill_interaction.md` + `.cursor/rules/drill-interaction.mdc`  
> 下次直接粘贴本节即可；Agent 会同时吃到规则红线。

---

请按参考图用 img2thingjs 重建建筑，并实现可下钻的交互预览，比例、角度、配色尽量贴近参考图。

## 模型结构

根节点下按楼层分层：基座（不可下钻）、一层、二层、屋顶（可下钻）。各层带 `floorLayer` / `drillable` / `floorLabel` / `explodeOffsetY`。

可住楼层做成开顶外壳（地板 + 四面墙，含前墙始终可见），俯视能看到室内；用**完整四面隔墙**划分房间（可留门洞），走廊留缝。

每间房是独立 Group（`room`、`roomLabel`），内含一块**抬高且色相可区分**的独立房间地面板（`roomFloor`，供高亮）+ 2–3 台机柜 + **1 台墙角监控摄像头** + **1 台壁挂空调**；不要床/桌/卫浴等家具。同一层俯视时，房间必须一眼可分——禁止整层一块同色地板 + 稀疏矮隔断。

机柜为低模机柜（壳体、层板、设备块），带铰链柜门（`doorPivot`、`doorOpen`）；运行时导出 `sculptRuntime.floorLayers` / `rooms` / `racks` / `cameras` / `airConditioners`。

建筑总览态隐藏室内房间与机柜；从楼层展开起再显示。

## 交互层级（建筑 → 楼层展开 → 单层 → 房间 → 机柜）

| 层级 | 悬浮 | 左键双击 | 右键双击 |
| --- | --- | --- | --- |
| 建筑 | 整栋 emissive | 进入楼层展开（垂直 explode，隐藏不可下钻基座） | **无效（已是顶层，禁止误进入）** |
| 楼层展开 | 高亮当前层 | 进入该单层（仅显示该层，Y 提到焦点高度） | 返回建筑，**必须稳定停留，禁止闪一下又钻回展开** |
| 单层 | **只**高亮该房间 `roomFloor`（不高亮机柜/墙） | 进入房间，相机平滑飞到房间视角；进房后隐藏同层其它房间 | 返回楼层展开 |
| 房间 | 高亮机柜 | 双击机柜开关门（绕铰链开合动画） | 返回单层，相机飞回进房前视角 |

Orbit / 拖转 / 滚轮缩放保留：**使用 ThingJS 默认相机控制**，不要引入 `THREE.OrbitControls`（除非我明确授权降级 Three.js）。

HUD 面包屑：`建筑 › 楼层 › 一层 › 一层-房间N`，并提示当前操作。

## 交互实现红线（必须遵守，曾回归过）

1. **禁止**用 `app.on('dblclick' | 'DBClick' | 'dblClick')` 做进入/返回（ThingJS 可能把右键序列也派成 dblclick → 误进入）。
2. 在预览 canvas 上用 **`pointerdown` 分键双击计时**（`capture: true`）：左键 `button===0` = 进入；右键 `button===2` = 返回。
3. **吞掉** canvas 上的原生 `dblclick` 与 `contextmenu`（`preventDefault` + `stopPropagation`）。
4. 任意右键活动或成功返回后，设置 **`suppressEnterUntil = now + ≥700ms`**，期间所有进入路径直接 return。缺了会出现：楼层右键返回时建筑一闪又回到展开层。
5. 进入/返回共用短冷却（约 400ms），防止连触双次切换。
6. 详细协议以仓库 `grimoire/feedback/drill_interaction.md` 为准。
7. 机柜零件是楼层兄弟节点：悬浮高亮必须记录并清除 `rack.parts[]`，不能只 `clearEmissiveDeep(shellTop)`。
8. 柜门开关：开门瞬间用 `getPos(door)` **实时捕获**关闭位（楼层抬高后的坐标系），绕左铰链半宽公转 + `angles`；禁止写创建时本地坐标（会掉虚空），禁止只绕门中心转 `angles`（铰链离柜）。禁止 nested pivot。

## 表现

悬浮用材质 **emissive 高亮**（不要描边轮廓）；栏杆细杆、LED、齿顶等设 `userData.skipHighlight`，跳过高亮。

正交等距预览页；暖主光 + 冷补光（或中性环境光，避免粘土白被冷色 IBL 洗蓝）；支持 `?clean=1` 隐藏 HUD/参考图。

交付可打开的 `preview.html` + `src/createThingModel.js` + `src/drillController.js`（或等价拆分），不要只给代码片段。

# 将 img2thingjs 建筑集成到其它场景

本文说明如何把 `img2thingjs` 产出的 `createThingModel` 工厂，**无缝**接到园区 / 地球 / 其它 ThingJS 业务场景。内容来自真实地球落点联调（白膜点击替换、贴地朝向、贴图资源路径等）。

配套契约见 [`THINGJS_TARGET.md`](./THINGJS_TARGET.md)。造型原语见 [`.agent/sdk/thingjs-primitives.md`](../.agent/sdk/thingjs-primitives.md)。

---

## 1. 交付物是什么

每个案例工作区至少包含：

| 文件 | 作用 |
| --- | --- |
| `src/createThingModel.js` | 程序化工厂：`createThingModel(app, options) → root` |
| `preview.html` | 本地预览（园区相机 + 光照） |
| `assets/*.png`（可选） | 立面 / 玻璃 / 屋面等贴图 |
| `object-sculpt-spec.json` | 规格与审查记录（集成时可不读） |

**集成只依赖工厂文件 + 贴图资源**，不依赖 `preview.html` 的相机与光照。

工厂约定：

```js
export function createThingModel(app, options = {}) {
  // options.parent 必填（挂载父节点）
  // options.assetBase 可选（贴图根路径，地球/子应用务必显式传入）
  // options.skipLighting / skipSite / skipMaterials 按场景裁剪
  // return root；几何在 root 的子树或 root.userData.sculptRuntime.nodes
}
```

本地坐标系：**`+Y` 向上**，建筑靠近原点，尺寸单位为米。

---

## 2. 集成总览

```text
┌─────────────────────┐
│ img2thingjs 工作区   │
│ createThingModel.js │──copy──► 业务工程 modelData/
│ assets/*.png        │──copy──► 业务工程 static/.../assets/
└─────────────────────┘
            │
            ▼
   createThingModel(app, { parent, assetBase, skipLighting })
            │
     ┌──────┴──────┐
     ▼             ▼
  园区 Campus    地球 Earth
  parent=组/楼层   parent=Object3D @ app.root
  局部坐标即可     + convertLonlatToWorld
                   + getAnglesFromLonlat
```

---

## 3. 拷贝清单（业务工程侧）

以 Vite / 静态资源工程为例（路径可按项目调整）：

```text
src/.../modelData/createThingModel.js          # ES module 源码（推荐 import）
public/static/modelData/createThingModel.js    # 若需 UMD/动态加载可再放一份
public/static/modelData/assets/
  facade_main.png
  glass_pavilion.png
  roof_green.png
  ...
```

**禁止**用相对 `preview.html` 的 `./assets/` 在业务页里猜路径。业务侧创建时显式传：

```js
createThingModel(app, {
  parent: anchor,
  assetBase: './static/modelData/assets/',
  skipLighting: true,   // 地球/大屏务必 true，避免改全局背景与灯光
})
```

工厂内贴图应支持：

```js
function resolveAssetBase(options = {}) {
  if (options.assetBase) return String(options.assetBase).replace(/\/?$/, '/')
  return new URL('assets/', window.location.href).href // 仅预览兜底
}
```

创建后在 Network 面板确认贴图 **HTTP 200**，不是 `index.html`（MIME `text/html`）。

---

## 4. 园区场景（Campus）集成

园区与预览环境一致，最简单。

```js
import { createThingModel } from '@/.../modelData/createThingModel.js'

const group = new THING.Object3D({ name: 'my-building', parent: app.root })
const root = createThingModel(app, {
  parent: group,
  assetBase: './static/modelData/assets/',
})

// 平移到园区坐标（米）
group.position = [x, y, z]
group.angles = [0, yawDeg, 0]
group.scale = [s, s, s]
```

要点：

- 保持**整组父子树**，不要把每个 `Box` 拆到场景根上单独摆。
- 需要下钻时，读 `root.userData.sculptRuntime`（若工厂实现了楼层 / sockets）。
- 不要调用预览专用的强锁相机，除非你在做截图审查。

---

## 5. 地球场景（Earth）集成

### 5.1 正确贴地姿势（官方）

```js
const lonlat = [longitude, latitude]
const height = 1 // 略抬离地，减少埋地

const anchor = new THING.Object3D({
  name: `thing-building-${id}`,
  parent: app.root, // 见下一节：不要先 ThingLayer.add
})

createThingModel(app, {
  parent: anchor,
  assetBase: './static/modelData/assets/',
  skipLighting: true,
  skipSite: true, // 若工厂有院子/地面，地球上通常关掉
})

anchor.position = THING.EARTH.Utils.convertLonlatToWorld(lonlat, height)
anchor.angles = THING.EARTH.Utils.getAnglesFromLonlat(lonlat, azimuthDeg) // 方位角
anchor.scale = [scale, scale, scale]
```

缩放建议：用白膜 footprint / 楼高对齐工厂本地尺寸，例如：

```text
scale ≈ max(白膜边长 / 工厂平面宽, 目标高度 / 工厂高度)
```

不要一上来乘 100 倍「先看见再说」；先对齐真实米制，再微调。

### 5.2 硬性禁忌（联调结论）

| 做法 | 结果 | 正确做法 |
| --- | --- | --- |
| 先把 `Object3D` `ThingLayer.add`，再 `new Box({ parent })` | 子节点挂不上（`children=0`） | 先在 `app.root` 建父子树，再贴地 |
| 校园 `Box/ExtrudeShape` 整组进 `EARTH.ThingLayer` | 子树丢失；再设 `position` 可能 `setWorldPosition` 空引用 | **几何留在 `app.root`**；图层只放 GeoPoint/GeoBuilding/Marker |
| 每个 mesh 单独 `layer.add` + 各自 `lookAt` | 扁平 footprint + 构件散落 | **只旋转父节点**，子节点保持局部坐标 |
| 用 `lookAt` / 手写四元数贴地 | Extrude/Box 躺平或歪斜 | **`getAnglesFromLonlat`** |
| 创建后强制改 `emissive` / 统一 `opacity` | 贴图被冲成一片白灰 | 只设 `visible`；材质交给工厂 |
| `import('./static/...')` 相对 `src/` | Vite 解析到 `src/.../static` → HTML MIME | 用 `@/` 静态 import 或 `public` 绝对 URL |

### 5.3 推荐挂载策略

```text
app.root
  └── Object3D (anchor)          ← position/angles/scale 只设这里
        ├── Box / ExtrudeShape   ← 工厂局部坐标，勿再贴地
        └── ...
```

`ThingLayer` 适合：

- 白膜 `BigBuildingLayer` / `GeoBuilding`
- 标注 `GeoPoint` / `Marker`

不适合：把 img2thingjs 的校园原语树当图层对象塞进去。

### 5.4 与白膜点击替换（可选模式）

常见产品流程：

1. 地球上始终显示白膜（拾取稳定）。
2. 单击某一栋 → `inVisibleIndices` 隐藏该 feature。
3. 同经纬度创建工厂几何。
4. 双击仍走原有楼层下钻；单击用短延迟与双击去抖。

伪代码：

```js
async function replaceWhiteWithFactory(feature, lon, lat, props) {
  hideFeature(featureIndex)
  await createCoreBuildingThingModelAt(lon, lat, props, {
    assetBase: './static/modelData/assets/',
    skipSite: true,
  })
}
```

拾取注意：App 级 `Click` 常有 `pickedId` 但 `e.object` 为空，需回退到白膜层 `getRealFeatureIndexByPickId`。

---

## 6. 颜色与贴图如何「一起带走」

1. **工厂内写死映射**（推荐）：创建几何后对 `nodes[name]` 调 `style.color` + `style.image`（或 `setMaterial`）。
2. **资源与代码同发**：`assets/` 必须随工厂一起部署；缺图时只有纯色。
3. **业务侧传 `assetBase`**：预览用 `./assets/`，业务用 `./static/modelData/assets/`。
4. **不要在落点后再统一刷 emissive**。

ThingJS `Box` 六面共用一张图，立面精细度不如预览对照图；若要单面立面，需额外 `Plane`/`独立薄板`，那是造型迭代，不是集成层能「自动修好」的。

---

## 7. 最小可运行示例

### 园区

```js
import { createThingModel } from './modelData/createThingModel.js'

export function placeInCampus(app, { x = 0, y = 0, z = 0, yaw = 0, scale = 1 } = {}) {
  const anchor = new THING.Object3D({ name: 'img2thingjs-building', parent: app.root })
  createThingModel(app, {
    parent: anchor,
    assetBase: './static/modelData/assets/',
  })
  anchor.position = [x, y, z]
  anchor.angles = [0, yaw, 0]
  anchor.scale = [scale, scale, scale]
  return anchor
}
```

### 地球

```js
import { createThingModel } from './modelData/createThingModel.js'

export function placeOnEarth(app, lon, lat, { azimuth = 0, height = 1, scale = 1 } = {}) {
  const anchor = new THING.Object3D({
    name: `img2thingjs-earth-${lon}_${lat}`,
    parent: app.root,
  })
  createThingModel(app, {
    parent: anchor,
    assetBase: './static/modelData/assets/',
    skipLighting: true,
    skipSite: true,
  })
  const lonlat = [lon, lat]
  anchor.position = THING.EARTH.Utils.convertLonlatToWorld(lonlat, height)
  anchor.angles = THING.EARTH.Utils.getAnglesFromLonlat(lonlat, azimuth)
  anchor.scale = [scale, scale, scale]
  return anchor
}
```

---

## 8. 验收清单

创建成功后，在控制台确认：

```js
const a = /* 你的 anchor */
a.destroyed === false
a.children?.length > 0                 // 必须 > 0
a.position                             // 接近 convertLonlatToWorld 结果
THING.App.current.query(`.${a.name}`)  // 能查到

// 贴图
performance.getEntriesByType('resource')
  .filter(r => r.name.includes('modelData/assets'))
```

| 现象 | 含义 |
| --- | --- |
| 有日志 `placed` 但 `children=0` | 父子挂载失败（多半动过 ThingLayer） |
| 扁平轮廓 + 散片 | 逐网格拆挂或错误 `lookAt` |
| 纯白无图案 | 未挂材质 / `assetBase` 404 / 被 emissive 覆盖 |
| `setWorldPosition` 报错 | Object3D 被 ThingLayer 弄坏后又设 position |
| 白膜消失但无楼 | 创建抛错被 catch 并恢复白膜——看堆栈 |

建议封装诊断函数：统计 `children`、贴图 URL、`getAnglesFromLonlat` 是否返回有效 `angles`，必要时 `flyTo` 锚点。

---

## 9. 工厂作者给集成方的可选开关

在 `createThingModel` 中建议支持：

| 选项 | 默认 | 说明 |
| --- | --- | --- |
| `parent` | 必填 | 挂载父节点 |
| `assetBase` | 预览相对路径 | 业务显式传入 |
| `skipLighting` | `false` | 地球/大屏 `true` |
| `skipSite` | `false` | 地球可 `true`（去掉院子地面） |
| `skipMaterials` | `false` | 调试纯色时用 |

并写入：

```js
root.userData.sculptRuntime = {
  nodes,
  passId,
  assetBase,
  version,
}
```

便于业务侧排查「用的是哪一版工厂」。

---

## 10. 多栋白膜 ↔ 多工厂映射表

千栋白膜默认共用一个工厂；后续可为单栋补独立 `createThingModel_*.js`。

### 文件

| 路径 | 作用 |
| --- | --- |
| `public/static/modelData/thingModelFactoryMap.json` | 映射表（运行时加载） |
| `src/.../modelData/factoryRegistry.js` | 工厂模块静态注册（Vite 可分析） |
| `src/.../modelData/thingModelFactoryMap.js` | 加载 / 解析映射 |

### 映射表结构

```json
{
  "primaryKey": "name",
  "defaultFactoryId": "clay-massing-slabs",
  "factories": {
    "clay-massing-slabs": {
      "moduleId": "clay-massing-slabs",
      "assetBase": "./static/modelData/assets/",
      "label": "Clay Massing Slabs（当前默认）"
    }
  },
  "byName": {
    "朝阳区数字北京大厦西楼位置点": "clay-massing-slabs"
  },
  "byBuildingId": {},
  "byIntId": {},
  "byUuid": {}
}
```

主键为 `coreBuildingMarkers.json` 的 **`name`**。  
解析优先级：`byName` → `byBuildingId` → `byIntId` → `byUuid` → `defaultFactoryId`。

### 为某一栋换独立工厂

1. img2thingjs 产出 `createThingModel_xxx.js`，拷到 `modelData/`
2. 在 `factoryRegistry.js` 增加静态 import 与 `FACTORY_MODULES` 条目
3. 在 `thingModelFactoryMap.json` 的 `factories` 登记，并把该栋 `byName["..."]` 改成新 `factoryId`

当前各 `name` 均指向 `clay-massing-slabs`。

---

## 11. 一句话流程

1. 拷贝 `createThingModel.js` + `assets/` +（可选）`thingModelFactoryMap.json`  
2. 业务里按映射解析工厂，或直接 `createThingModel(app, { parent, assetBase, skipLighting: true })`  
3. **园区**：移父节点；**地球**：父节点留在 `app.root`，用 `convertLonlatToWorld` + `getAnglesFromLonlat`  
4. 保持整组父子，不进 `ThingLayer`，不拆 mesh 贴地  
5. 用 `children > 0` + 贴图 200 做验收  

按以上步骤，预览里审过的建筑可以稳定落到其它 ThingJS 场景，而不会再次出现「只有锚点 / 躺平散架 / 一片白模」。

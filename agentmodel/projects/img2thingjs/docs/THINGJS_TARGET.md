# ThingJS 工厂契约（img2thingjs）

## 导出

```js
/**
 * @param {THING.App} app
 * @param {{ castShadow?: boolean, receiveShadow?: boolean, parent?: object }} [options]
 * @returns {object} root ThingJS object (with children)
 */
export function createThingModel(app, options = {}) { /* ... */ }
```

可选附带（**视觉审查必做**）：

```js
export function frameThingModelCamera(app, root) { /* lock reference-matched view */ }
```

实现要求见 `grimoire/feedback/camera_match.md`：

- 按参考图地标判定前左 / 前右，禁止仅凭 vision 文案反复翻转
- 黏土 / 等轴测参考优先 `cam.setProjectionType('orthographic')`，`flyTo` 后再施加一次
- 审查时关闭旋转/平移/缩放；截图前再次 `lockCam`
- 写入 `app.userData.refCamera`；规格里建议有 `referenceCamera`

## 硬性要求

1. **不 import three**；不写 `new THREE.*`（除非用户书面授权降级）。
2. 使用 ThingJS 造型原语组装（见 `.agent/sdk/thingjs-primitives.md`）：
   `Box` / `Sphere` / `Cylinder`（含圆锥）/ `Torus` / `Capsule` / `Circle` / `Plane` / `ExtrudeShape` 等。
   **按参考轮廓选型**；建筑/园区非矩形平面默认 ExtrudeShape，禁止用方块堆假装折线/弧翼。运行时缺构造器则探测后降级近似，仍不够再请示 Three.js。
3. `+Y` 向上；物体靠近原点；命名稳定（kebab-case）。
4. 写入 `root.userData.sculptRuntime`：`nodes`、`passId`、可选 `sockets`。
5. 父节点：优先 `options.parent`，否则创建场景根组并 `app.root.add` / 兼容 `app.add`（模板提供 `resolveSceneParent(app)`）。
6. 颜色来自 spec `materials[].baseColor` 或参考图像素，禁止默认漆黑主体（除非参考如此）。

## 与 img2threejs 对照

| img2threejs | img2thingjs |
| --- | --- |
| `createModel(THREE)` / `createXxxModel` | `createThingModel(app)` |
| `THREE.Group` + `MeshStandardMaterial` | ThingJS 实体 + `style.color` / 材质 API |
| `preview.html` + three CDN | `preview.html` + ThingJS UMD |

## Pass 期望

- **blockout**：锁比例与**平面轮廓**；非矩形平面已用 `ExtrudeShape`，禁止整栋大盒子糊弄
- **structural**：按 componentTree 拆部件
- **form**：开口/筋板/曲面翼等用对原语（`ExtrudeShape`/`Cylinder`/`Torus`…），禁止纯贴图或纯方块假装结构
- **material**：分材质区，对齐参考色相

## 预览

工作区必须包含：

- `src/createThingModel.js`（须支持 `options.passId` + 分阶段几何，便于过程演示）
- `src/exportGlb.js`（**默认必带** — `exportThingModelGlb`，预览页「导出 GLB」）
- `src/stageWatch.js`（**默认必带** — 阶段 HUD / 轮询 / 过程演示）
- `pipeline-status.json`（阶段状态；变更后预览自动刷新）
- `preview.html`（可由 `templates/preview/preview.html` 复制；交互模式须有 GLB 导出 + 阶段呈现）
- `reference.png`
- `object-sculpt-spec.json`

`scripts/init_workspace.py` 会从模板复制上述预览文件。
改工厂或推进 pass 后执行：

`python scripts/write_pipeline_status.py <spec> --bump`

## 集成到其它场景

把工厂接到园区 / 地球 / 业务大屏时，见 **[`SCENE_INTEGRATION.zh.md`](./SCENE_INTEGRATION.zh.md)**（贴地、`assetBase`、ThingLayer 禁忌与验收清单）。

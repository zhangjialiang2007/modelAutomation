# ThingJS 程序化原语小抄（img2thingjs）

面向 `createThingModel(app, options)` 的造型 API。以本仓库 `templates/preview` + openspec Demo 实测为准。  
**优先用对形状的原语贴近参考轮廓**，不要凡事都堆 `Box`。

> **建筑 / 园区：** 参考平面是折线、L/U、凹进、弧翼时，**主体默认 `ExtrudeShape`**，不要先堆盒子再“以后再 Extrude”。  
> 详见 skill **Primitive Selection** 与 `grimoire/feedback/primitive_selection.md`。

## App 创建

```js
const app = new THING.App({ container: document.getElementById('thingjs-container') });
// 兼容兜底：domElement / 选择器 / 仅传 element
```

预览模板提供 `createThingApp()` 做多形态构造兜底。创建后 `parent.add(obj)`（或构造时传 `parent`）；不要假定 parent 一定是 `app`。

## 形状选用（对着参考图选型）

| 参考特征 | 优先原语 | 备注 |
| --- | --- | --- |
| **异形平面 / 折线轮廓 / L·U·台阶·弧湾** | **`THING.ExtrudeShape`** | **建筑主体默认**；弧线用密折线采样 |
| 真正的轴对齐方体量 / 墙段 / 机柜 / 板 | `THING.Box` | 仅当轮廓就是矩形时 |
| 柱 / 烟囱 / 圆塔段 | `THING.Cylinder` | `radiusTop===radiusBottom` |
| 锥顶 / 尖顶 | `THING.Cylinder` | `radiusTop: 0` |
| 球 / 圆钮 / 灯 | `THING.Sphere` | |
| 环形檐 / 圆环装饰 | `THING.Torus` | |
| 立柱圆角感 / 胶囊 | `THING.Capsule` | |
| 圆盘地面 / 圆盖 | `THING.Circle` | **必须** `sideType: Double` + 常要旋转平铺 |
| 薄矩形板 / 匾 | `THING.Plane` | |
| 带洞板 / 女儿墙环 / 围墙环 | `ExtrudeShape` + `selfPlaneHoles` | 外轮廓 + 内缩孔 |
| 平滑大弧立面 | `ExtrudeShape` 折线逼近 **或** `Cylinder` | 禁止用一排旋转 `Box` 扇区糊弄 |

运行时若缺少某构造器：先 `typeof THING.Xxx === 'function'` 探测 → 降级到 `Box`/`Cylinder` 近似 → 仍不够再请示是否降级 Three.js。

## 基本体

```js
// 立方体 — width, height, depth
new THING.Box(2, 2, 2, {
  name: 'mass-main',
  parent,
  position: [0, 1, 0],
  style: { color: '#4CAF50' },
});

// 球体
new THING.Sphere(1.1, {
  name: 'knob',
  parent,
  position: [5, 1.1, -5],
  style: { color: '#2196F3' },
});

// 圆柱（对象参数写法；亦可能支持位置参数，以运行时为准）
new THING.Cylinder({
  name: 'column',
  parent,
  radiusTop: 0.5,
  radiusBottom: 0.5,
  height: 2,
  position: [-5, 1, 0],
  style: { color: '#ccc' },
});

// 圆锥：radiusTop = 0
new THING.Cylinder({
  name: 'spire',
  parent,
  radiusTop: 0,
  radiusBottom: 0.8,
  height: 2,
  position: [5, 1, 0],
  style: { color: '#ccc' },
});

// 圆环
new THING.Torus({
  name: 'ring',
  parent,
  radius: 1,
  tube: 0.3,
  position: [0, 1.25, -5],
  style: { color: '#ccc' },
});

// 胶囊
new THING.Capsule({
  name: 'capsule-post',
  parent,
  radius: 0.7,
  cylinderHeight: 1,
  position: [-4.5, 1.2, 4.5],
  style: { color: '#ccc' },
});

// 圆形平面 — 注意旋转到水平 + 双面
new THING.Circle({
  name: 'disc',
  parent,
  radius: 1.5,
  position: [0, 0.1, 5],
  rotation: [-90, 0, 0], // 或 angles: [-90, 0, 0]（以运行时字段为准）
  style: {
    color: '#ddd',
    sideType: THING.SideType.Double, // ⚠ 必须双面，否则俯视可能不可见
  },
});

// 矩形平面
new THING.Plane(2, 2, {
  name: 'plaque',
  parent,
  position: [3, 0.1, 3],
  style: { color: '#ddd' },
});
```

兼容旧写法（部分 runtime）：

```js
new THING.Cylinder(radiusTop, radiusBottom, height, { parent, position, style });
```

工厂里应用 **try 多种签名**，与现有 `boxAt` / `createGroup` 兜底风格一致。

## 拉伸体 `ExtrudeShape`（异形平面默认）

平面轮廓沿局部上方向拉伸。`selfPlanePoints` 的 `[u,v]` 在 SDK 中映射为 `[u, 0, v]`，`height` 沿 **+Y**。

**优先用于：** 整栋建筑/园区多边形平面、门廊 U 凹、折线台阶、弧形翼（弧线密采样）、屋顶亭 D 形、女儿墙/围墙环（外轮廓 + `selfPlaneHoles`）。

```js
// 多边形建筑主体（参考有折角/凹进时 — 不要用 Box 堆）
const mass = new THING.ExtrudeShape({
  name: 'main-mass',
  parent,
  selfPlanePoints: [/* CCW plan: steps, U-recess, ...arcSamples */],
  height: storeyH * 2,
  position: [ox, 0, oz],
  style: { color: '#F5E6C8' },
});

// 实心矩形拉伸（仅当平面真是矩形）
const shape = new THING.ExtrudeShape({
  name: 'plinth',
  parent,
  selfPlanePoints: [[0, 0], [2, 0], [2, 2], [0, 2]],
  height: 3,
  position: [0, 0, 0],
  style: { color: '#0088FF' },
});

// 带孔洞（中庭 / 女儿墙环 / 围墙）
const shapeWithHole = new THING.ExtrudeShape({
  name: 'deck-with-void',
  parent,
  selfPlanePoints: [[0, 0], [10, 0], [10, 10], [0, 10]],
  selfPlaneHoles: [[[2, 2], [8, 2], [8, 8], [2, 8]]],
  height: 5,
  visibleDirection: 'Both', // 'Both' | 'Top' | 'Bottom'
  style: { color: '#b8b8b8' },
});
```

**造型提示**

- 弧墙 / 曲面翼：用 `selfPlanePoints` 采密点折线逼近圆弧，再 `height = 层高`，比一排歪斜 `Box` 更稳。
- 半圆挑檐俯视轮廓：Extrude 薄 `height` + 前缘圆弧点列；或 `Torus`/`Cylinder` 切片组合。
- 孔洞勿与外轮廓共线；保持逆/顺时针一致（以 SDK 要求为准）。
- 创建后用 `position` / `angles` 把局部平面摆到世界方位（常见：绕 X 或 Y 转 90°）。
- **blockout 阶段**就应对非矩形平面使用 Extrude，不要等 form-pass 再补。

## 变换与材质

```js
obj.position = [x, y, z];          // 或构造时传入
obj.angles = [rxDeg, ryDeg, rzDeg]; // 度；部分版本用 rotation
obj.style.color = '#rrggbb';
obj.style.roughness = 0.9;
obj.style.metalness = 0;
// 可选：map / imageUrl（贴图）；Circle 必须 SideType.Double
```

颜色从参考图像素或 spec `materials[].baseColor` 取样，禁止凭空编色。

## 层级与查询

- 所有网格/实体必须有稳定 `name` / `id`（kebab-case）。
- 宿主应用检索优先 `app.query('.name')` / `app.query('#{id}')`（以官方语法为准）。
- 工厂返回根节点，并设置：

```js
root.userData = root.userData || {};
root.userData.sculptRuntime = {
  nodes: { /* id -> object */ },
  materials: {},
  passId: 'blockout',
};
```

## 相机

blockout 预览：看向物体包围盒中心；保持与参考图相近的三分之四仰视即可。

## 禁止

- 默认 `import * as THREE from 'three'` 搭场景。
- 把 `app` 塞进 Vue `reactive`。
- 明明适合 `Cylinder` / `ExtrudeShape` / `Torus` 却硬用一堆 `Box` 糊弄身份特征（会卡 likeness ≥0.90 门禁）。
- 参考是多边形平面却把整栋楼做成「一个大 Box + 侧面粘盒子」；应在 blockout 就 Extrude 平面。

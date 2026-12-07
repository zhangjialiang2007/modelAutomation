---
trigger: always_on
---

---
description: "img2thingjs 架构红线：ThingJS 优先、禁止擅自降级 Three.js、Vue 与 3D 隔离"
glob: "**/*.{js,ts,vue,mjs}"
alwaysApply: true
---

# img2thingjs 架构红线 (Architecture Redlines)

改编自优锘 OpenSpec 前端铁律，适用于本仓库的 ThingJS 工厂与预览代码。

## 红线一：Vue 响应式与 3D 实例隔离（致命级）

- **禁止**：把 `app`、园区/对象实例放入 Vue `ref` / `reactive`。
- **必须**：放在 Story/普通模块属性；若在 Vue 中持有，使用 `markRaw()` 或非响应式变量。

## 红线二：原生 Three.js 降级拦截（越权级）

- **禁止**：未获用户明确授权时编写 `THREE.Mesh` / `THREE.ShaderMaterial` 等原生 WebGL 代码实现场景。
- **必须**：优先 ThingJS 2.0 API（见 `.agent/sdk/thingjs-primitives.md`）。若 SDK 不足，停止并询问：
  > 当前需求需要降级使用底层 Three.js，是否同意？

## 红线三：工厂与预览契约

- **必须**：重建工厂导出 `createThingModel(app, options)`，返回根对象并写入 `userData.sculptRuntime`。
- **禁止**：把 img2threejs 的 `createModel(THREE)` 当作本仓库默认目标。
- **必须**：交付可打开的 `preview.html`（可运行验收），不要只给代码片段。

## 红线四：流水线诚实

- 脚本执法、Agent 视觉审判；不要用脚本对「像不像」打主观分。
- 单图无法保证背面几何；假设写进 `assumptions`，禁止假装测量级还原。

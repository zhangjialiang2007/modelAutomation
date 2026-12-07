# img2thingjs 技术原理（简版）

完整思想对齐上游 [img2threejs](https://github.com/img2threejs/img2threejs) 的「规格驱动 + 分 pass 写码 + 视觉门禁」。  
本仓库将工厂目标换成 **ThingJS 2.0**，并把 OpenSpec 红线纳入 Agent 约束。

详见：

- 上游长文：`img2threejs/docs/TECHNICAL_PRINCIPLES.zh.md`（若并列克隆）
- 本仓契约：[`THINGJS_TARGET.md`](./THINGJS_TARGET.md)
- 红线：`.agent/rules/00-architecture-redline.md`

## 差异一览

| 项 | img2threejs | img2thingjs |
| --- | --- | --- |
| 运行时 | Three.js | ThingJS 2.0 (`THING.App`) |
| 工厂 | `createModel(THREE)` | `createThingModel(app)` |
| 协作 | Skill + forge | Skill + forge + OpenSpec changes |
| 红线 | 无 Vue/Thing 约束 | 禁止擅自 Three 降级、Vue 隔离 |

## 闭环

```
参考图 → ObjectSculptSpec → generate_thingjs_factory
      → preview.html 截图 → 对比图 → Agent 视觉 → refine
```

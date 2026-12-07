# ModelAutomation

用于模型资源自动生成的仓库，包含两个子项目：

- `agentmodel/`：拷贝自第三方项目 TModel（Agent Runtime + Skill 协议），支持 ThingJS 与 Blender 两种建模后端。说明见 [`agentmodel/README.md`](agentmodel/README.md)，来源与许可声明见 [`agentmodel/projects/img2thingjs/NOTICE`](agentmodel/projects/img2thingjs/NOTICE)。
- `agentanimation/`：本地新建项目，用于加载 glTF/GLB 模型并通过自然语言生成骨骼动画（Three.js + FastAPI + OpenSpec）。说明见 [`agentanimation/README.md`](agentanimation/README.md)。

> `agentmodel` 中的 ThingJS 运行时二进制受第三方许可约束，未纳入本仓库；本地运行请按 `NOTICE` 自行获取。

# Proposal

## Why

项目初始化后已具备最小可运行骨架，但“加载模型 + 自然语言生成骨骼动画”的行为尚未形成明确规格，解析结果、骨骼匹配规则与播放回退行为缺少统一验收标准。需要在实现继续演进前固化用户可观察行为，确保前后端与后续大模型接入保持同一契约。

## What Changes

- 明确用户可上传 `.glb` 或资源内嵌的 `.gltf`，并查看骨骼列表与内置动画数量。
- 明确自然语言动画计划的输入、输出与字段语义，包括动作、时长、循环、速度和骨骼关键词。
- 明确 Python 后端在线解析与前端本地兜底的切换行为，后端不可用时不影响基本使用。
- 明确基于骨骼名称匹配生成动画、匹配失败时退化为根节点动画的行为。
- 明确动画播放控制（暂停、继续、复位）与停止动作的可观察结果。
- 明确 `.gltf` 外部资源不受支持的边界与错误提示。
- 无 **BREAKING** 变更。

## Capabilities

### New Capabilities

- `natural-language-animation-planning`: 将中文或英文动作描述与模型骨骼上下文转换为稳定、可校验的动画计划，并定义在线解析与本地回退契约。
- `skeleton-animation-runtime`: 加载 glTF/GLB 模型，提取骨骼与动画信息，执行动画计划并提供播放控制与回退行为。

### Modified Capabilities

无。

## Impact

- 前端：`src/animation.ts`、`src/api.ts`、`src/viewer.ts`、`src/main.ts` 及对应页面交互。
- 后端：`server/main.py` 中 `/api/animation-plan` 与 `/api/health` 的请求/响应契约。
- 依赖：Three.js、Vite、TypeScript、FastAPI、Pydantic、Uvicorn 已引入，预计不新增运行时依赖。
- 用户可见行为：模型上传、自然语言动作生成、动画播放控制、错误提示与后端状态提示。

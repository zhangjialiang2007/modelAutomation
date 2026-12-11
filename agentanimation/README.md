# Agent Animation Studio

一个用于验证「加载 glTF/GLB 模型 + 自然语言生成骨骼动画」的项目骨架。

当前版本提供：

- TypeScript 前端：模型上传、Three.js 渲染、骨架结构可视化、程序化骨骼动画与整体变换动画。
- Python 后端：FastAPI 接口，分别解析骨架构建计划与动画计划；前端在后端不可用时自动使用本地规则解析。
- OpenSpec：已初始化，可直接按 spec-driven 流程推进后续变更。

## 目录结构

```text
.
├── index.html              # 页面入口
├── src/                    # 前端 TypeScript 源码
│   ├── actionPresets.ts    # 人形预设动作（站立/走路/跑步/挥手）与角色映射
│   ├── animation.ts        # 本地自然语言解析、反馈调整与动画片段生成
│   ├── animationEditor.ts  # 动画编辑 store（片段、播放头、选中骨骼、参数）
│   ├── animationEditorView.ts # 时间线、片段库、预设与导出的 DOM 交互
│   ├── animationExport.ts  # 通道数据 → THREE.AnimationClip，GLB/GLTF 导出与回读
│   ├── animationModel.ts   # 通道/关键帧数据模型与插值求值
│   ├── animationValidation.ts # 根运动、姿势、权重与命名校验
│   ├── api.ts              # 后端接口调用与本地兜底
│   ├── autorig.ts          # 按模型外形创建骨骼并蒙皮
│   ├── boneRoles.ts        # 骨骼名称 → 人形角色推断
│   ├── main.ts             # 页面交互
│   ├── styles.css          # 样式
│   ├── types.ts            # 前后端共享数据结构（TS 侧）
│   └── viewer.ts           # Three.js 场景与模型加载
├── server/                 # Python 后端
│   ├── main.py             # FastAPI 入口
│   └── requirements.txt    # Python 依赖
└── openspec/               # OpenSpec 工作区
```

## 快速开始

### 1. 启动前端

```bash
npm install
npm run dev
```

访问 `http://127.0.0.1:5173`。

### 2. 启动后端（可选，但推荐）

```bash
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r server\requirements.txt
.\.venv\Scripts\python.exe -m uvicorn server.main:app --reload --port 8000
```

使用项目内虚拟环境可以避免与全局 Python 依赖冲突。

前端已配置 Vite 代理，`/api` 请求会转发到 `http://127.0.0.1:8000`。后端未启动时，页面会自动降级为本地规则解析。

### 3. 使用

1. 拖入或选择一个 `.glb` 文件（推荐），或资源内嵌的 `.gltf` 文件。
2. 在「骨架结构」Tab 描述要构建的结构，点击「构建骨架」。生成的骨骼角色与描述一致：`挥手/手臂` 生成髋部、脊柱、双臂；`跑步/腿部` 再补双腿；`转身` 只生成髋部与脊柱。已有蒙皮骨架则直接复用。视口会显示骨骼标记、连线与名称标签。
3. 在「动画」Tab 描述动画，例如 `挥手 3 秒，慢一点，循环`、`向前走 5 秒，快一点`，点击「生成动画」。动画只基于已构建的骨架生成，进度条会显示「第二步：生成骨骼动画」等阶段。
4. 两个 Tab 都支持持续交互：在同一输入框继续输入意见即可增量调整，不丢失当前结果。
   - 骨架结构：`手臂位置高一点`、`手臂向外`、`优先右手`、`重置`
   - 动画：`幅度大一点`、`幅度小一点`、`再快一点`、`慢一点`、`换右手`、`抬高一点`、`循环`、`不循环`、`重置改进`
   输入新的动作词（如「跑步」）会被识别为新请求，重新执行对应步骤。骨架版本变化后，已生成动画会标记为过期并提示重新生成。

## 关键帧动画编辑器

「动画」Tab 现在提供完整的片段库与时间线，不再只能一键播放：

1. **预设动作库**：内置站立、走路、跑步、挥手、跳跃、转身。选择预设后点击「套用预设」，会按人形角色（骨盆 / 脊柱 / 头 / 左右臂 / 左右腿）把动作写成当前片段的关键帧通道；可先调幅度、抬臂角度、左右手、时长与是否循环。
2. **动画片段**：`idle` / `walk` / `run` / `jump` 是彼此独立的片段。可新建、复制、重命名、删除片段，并单独设置时长与循环；编辑其中一段不会影响其他片段。
3. **时间线与关键帧**：拖动播放头实时预览；在「目标」下拉框选择骨骼，选择通道（旋转 / 位移 / 缩放）与缓动（线性 / 缓入缓出），点击「插入关键帧」。同一时间重复插入会覆盖，删除后重新插值。
4. **预设 + 描述**：点击「从描述生成草稿」时优先复用命中的预设（如「挥手 3 秒」），未命中则回退到通用程序化规则。
5. **动画校验**：检查根骨骼位移（循环首尾、位移相对角色尺寸）、姿势扭曲、蒙皮权重与关节索引、片段命名冲突。`error` 会阻断导出，`warning` 需二次确认。
6. **导出 glTF / GLB**：导出前恢复绑定姿态，包含 `nodes`、`skins`（`joints` + `inverseBindMatrices`）、网格 `JOINTS_0` / `WEIGHTS_0` 与 `animations`（channel + sampler）。支持单文件 `.glb` 与内嵌 `.gltf`，并可用「回读自检」重新载入核对动画数量、通道目标与采样器时间序列。

## 当前能力边界

- `wave/walk/run` 是骨骼动作：从 `SkinnedMesh.skeleton` 中按骨骼名匹配，在**绑定姿态之上叠加局部旋转**，生成 `QuaternionKeyframeTrack` 驱动真实骨骼；匹配不到骨骼时明确报错，不再退化成模型整体旋转。
- 模型本身没有骨骼时，在**第一步（根据描述构建骨骼结构）**里用网格语义命名与水平切片识别头/肩/腰和手臂位置，按需求创建骨骼节点并把普通网格转为 `SkinnedMesh` 完成蒙皮；头部区域只绑定脊柱，不会被误当成手臂带动。骨架建好后会立即刷新模型信息面板。
- `jump/turn/idle` 是整体变换动作：分别驱动根节点的位移和旋转，符合"平移/旋转/缩放"类需求的既有做法。
- 模型信息面板展示节点、骨骼父子关系、是否被蒙皮引用、蒙皮根节点、内置动画及其轨道目标；完整信息也会随请求发给后端。
- `.gltf` 若引用外部 `.bin` 或贴图，当前加载方式无法保证资源可用，建议先转换为 `.glb`。
- 后端目前是规则解析，提供 `/api/skeleton-plan`（骨架构建计划）与 `/api/animation-plan`（动画计划，请求体包含骨架结构摘要与完整模型信息）；接入大模型时替换对应解析函数并保持响应结构即可。

## OpenSpec 工作流

项目已通过 `openspec init --tools codebuddy` 初始化，产物语言配置为简体中文。

常用命令：

```bash
openspec list                 # 查看进行中的变更
openspec list --specs         # 查看当前规格
openspec validate --all       # 校验所有制品
```

在 CodeBuddy 中，可以用 `/openspec-propose "你的想法"` 创建第一个变更提案，然后按提案、规格、设计、任务的顺序进入实现。

## 校验

```bash
npm run typecheck
npm run build
```

# Agent Animation Studio

一个用于验证「加载 glTF/GLB 模型 + 自然语言生成骨骼动画」的项目骨架。

当前版本提供：

- TypeScript 前端：模型上传、Three.js 渲染、骨骼识别、基础程序化动画。
- Python 后端：FastAPI 接口，将自然语言解析为动画计划；前端在后端不可用时自动使用本地规则解析。
- OpenSpec：已初始化，可直接按 spec-driven 流程推进后续变更。

## 目录结构

```text
.
├── index.html              # 页面入口
├── src/                    # 前端 TypeScript 源码
│   ├── animation.ts        # 本地自然语言解析与动画片段生成
│   ├── api.ts              # 后端接口调用与本地兜底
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
2. 在动作输入框中描述需求，例如：
   - `挥手 3 秒，慢一点，循环`
   - `向前走 5 秒，快一点`
   - `原地跳 2 次`
   - `转身一圈`
   - `停止动画`
3. 点击「生成动画」。

## 当前能力边界

- 支持通过骨骼名称匹配生成基础动作：挥手、行走、跑步、跳跃、转身、待机。
- 未匹配到骨骼时，退化为模型根节点动画，便于任何 glTF/GLB 都能看到反馈。
- `.gltf` 若引用外部 `.bin` 或贴图，当前加载方式无法保证资源可用，建议先转换为 `.glb`。
- 后端目前是规则解析；接入大模型时只需替换 `server/main.py` 中 `animation_plan` 的实现，并保持响应结构不变。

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

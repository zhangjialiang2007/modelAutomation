# Proposal

## Why

当前原型只能在浏览器内用规则启发式生成内存中的 Three.js 骨架，缺少一个稳定的、可被外部调用的接口：输入模型描述与几何体，输出符合 glTF 2.0 规范、带骨骼与蒙皮且通过合法性校验的文件。用户已给出从语义理解到 glTF Skin 组装的六步流程，需要把它固化为可评审、可测试的能力契约，并为第二阶段动画生成提供干净的输入。

## What Changes

- 新增“根据描述构建骨骼”的接口契约：接收模型描述、模型文件/几何特征与可选偏好，输出带 `skin` 的 glTF 结果和结构化构建报告。
- 将语义解析、几何分析、骨骼树规划沉淀为独立能力：LLM 负责把“人形/机械臂”等描述翻译为骨骼拓扑图，工具负责包围盒、主方向、部件分割与连杆/转轴识别。
- 明确骨骼树只描述逻辑关系（根节点、父子层级、骨骼 ID/名称/预期功能、数量与长度约束），不包含位置与变换。
- 明确绑定姿态与 `inverseBindMatrices` 的计算要求：骨骼局部变换在 bind pose 下与原始网格对齐，逆绑定矩阵等于绑定姿态世界矩阵的逆。
- 明确权重分配约束：每顶点最多 4 个影响骨骼、权重和为 1、剔除过小权重；支持几何距离法、热图/拉普拉斯自动权重与 AI 预测权重三类策略。
- 明确 glTF Skin 组装字段：`joints`、`inverseBindMatrices`、primitive 的 `skin` 绑定，以及顶点属性 `JOINTS_0` / `WEIGHTS_0` 的缓冲区要求。
- 明确校验规则：骨骼树无环、父子关系正确、逆绑定矩阵数量与 joints 一致、joint 索引不越界、权重归一、bind pose 渲染不扭曲/炸开。
- 本变更只产出“可蒙皮 glTF”，**不生成动画通道**；动画通道留给后续阶段消费本接口输出。
- 与现有原型的关系：`agentanimation` 中的 `two-stage-skeleton-workflow` 已实现双 Tab 交互与规则建骨原型，本变更不重复其 UI 与动画阶段，而是抽取并标准化其背后的接口、glTF 输出与校验契约；现有原型作为参考实现，不修改其嵌套 OpenSpec 制品。

## Capabilities

### New Capabilities

- `skeleton-topology-planning`: 覆盖描述语义解析、几何分析与骨骼树规划，输出仅含逻辑关系的拓扑图。
- `skinning-binding`: 覆盖绑定姿态初始化、`inverseBindMatrices` 计算与顶点蒙皮权重分配。
- `gltf-skin-assembly-validation`: 覆盖 glTF Skin 结构组装与骨骼系统合法性校验，输出可蒙皮 glTF。

### Modified Capabilities

无。根 OpenSpec 当前没有已生效的主规格。

## Impact

- 默认接口落在 `agentmodel/packages/runtime`，复用现有 `AgentRuntime`、`SkillRegistry` 与 OpenAI 工具调用链路；`agentanimation` 继续作为可视化验证端，不强制改造其前端流程。
- 新增前后端共享的数据契约：拓扑计划、骨骼树、绑定姿态、权重报告、校验报告与 glTF 输出引用。
- 依赖：LLM 调用复用现有 OpenAI SDK；几何分析和 glTF 读写所需库（如网格处理、glTF 序列化）在 `design.md` 中选型，优先复用已有依赖。
- 验证：`npm run typecheck` / `npm run build`（若改动 TS 端）、Python `py_compile` 与新增单元测试；人工验收以“载入模型 → 调接口 → 得到带 skin 的 glTF → bind pose 渲染无扭曲”为准。
- 性能：几何分析与权重分配应按顶点数分块或采样，避免大网格阻塞接口；具体指标在 `design.md` 与 `tasks.md` 中细化。

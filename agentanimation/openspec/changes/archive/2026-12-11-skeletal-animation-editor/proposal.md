# Proposal

## Why

当前 `生成骨骼动画` Tab 只能根据一句描述一次性生成程序化片段，用户既无法在时间线上逐根骨骼打关键帧，也无法维护 idle/walk/run/jump 等多段独立动画，更无法在导出前检查根运动、姿势扭曲与权重崩溃。骨架页已经能产出可蒙皮的骨骼结构，需要把动画 Tab 补齐为真正可编辑、可校验、可导出的动画制作流程。

## What Changes

- 在 `生成骨骼动画` Tab 中引入时间线与关键帧编辑：选定一根骨骼或节点后，可在指定帧插入平移 / 旋转 / 缩放关键帧，系统在关键帧之间自动插值，并支持缓入缓出曲线。
- 以「节点（骨骼 UUID）+ 变换类型（translation / rotation / scale）+ 时间-值关键帧」作为动画通道的唯一数据模型，编辑只修改骨骼节点的局部 TRS，不直接改顶点。
- 支持多段独立动画片段（如 `idle`、`walk`、`run`、`jump`），每段拥有独立名称与时长，可新建、切换、重命名与删除；片段之间互不影响。
- 新增预设动作模板：内置站立（idle）、走路（walk）、跑步（run）、挥手（wave）等人形动作，用户选定预设即可把动作套用到当前人形骨架，生成可继续编辑的关键帧草稿，形成「选预设 → 套用 → 微调 → 导出」的简化流程。
- 预设按人形角色（骨盆 / 脊柱 / 头 / 左右上臂前臂手 / 左右大腿小腿脚）映射骨骼，复用并改造现有 `createGeneratedClip` 的程序化动作，避免仅靠骨名正则匹配。
- 新增动画整理能力：修剪片段时长、调整缓动曲线、编辑根骨骼位移（根运动），并保留描述驱动的快速生成作为时间线草稿。
- 新增动画校验能力：检查根骨骼位移是否合理、姿势是否产生不合理扭曲、蒙皮权重是否崩溃、多动画命名是否重复，并输出可读报告。
- 新增 glTF / GLB 动画导出：把骨骼写入 `nodes`，生成 `skins`（`joints` 与 `inverseBindMatrices`），网格携带 `JOINTS_0` / `WEIGHTS_0`，动画写入 `animations`（每个 channel 指向一个骨骼节点 + 目标 + 采样器），支持 `.glb` 与内嵌资源的 `.gltf`。
- 动画 Tab 继续以骨架页结果为唯一结构输入：未接收骨架页结果或骨架未就绪时，MUST 拒绝进入编辑与导出。
- **BREAKING**：动画 Tab 的交互从「提交一句描述即播放」变为「片段库 + 时间线关键帧」；描述驱动的程序化生成仅作为创建草稿的手段保留。

## Capabilities

### New Capabilities

- `keyframe-animation-editing`: 时间线与关键帧编辑，包括骨骼/节点选择、平移/旋转/缩放通道、时间-值关键帧、自动插值与缓动。
- `animation-clip-library`: 多段独立动画片段的管理，包括命名、切换、时长修剪、根运动与片段间隔离。
- `action-preset-library`: 人形动作预设库，包括站立 / 走路 / 跑步 / 挥手等预设、按角色映射骨骼、套用为可编辑关键帧草稿，以及角色缺失时的降级提示。
- `animation-validation`: 导出前的动画整理与校验，包括根骨骼位移、姿势扭曲、权重崩溃与命名冲突检查。
- `gltf-animation-export`: 将片段导出为符合 glTF 2.0 的 `.glb` / 内嵌 `.gltf`，包含 nodes、skins、蒙皮顶点属性与 animations 通道/采样器。

### Modified Capabilities

无。当前主规格目录为空，本变更新增的能力将作为后续归档的主规格。

## Impact

- 前端：`index.html`（预设动作库、片段库、时间线、骨骼选择、关键帧与校验面板）、`src/main.ts`、`src/viewer.ts`、`src/animation.ts`、`src/api.ts`、`src/types.ts`、`src/styles.css`；新增 `src/actionPresets.ts` 承载预设定义与角色映射。
- 数据契约：新增动画片段、通道、关键帧、缓动与校验报告类型，供前后端共享。
- 后端：`server/main.py` 的动画计划接口可选扩展以理解关键帧编辑指令，保留本地规则兜底；关键帧编辑本身在浏览器内完成，不依赖后端。
- 依赖：继续使用 `three` 的 `AnimationClip` / `KeyframeTrack` / `GLTFExporter`，不引入新的运行时依赖。
- 验证：`npm run typecheck`、`npm run build`；导出后的 GLB 用 `GLTFLoader` 重新载入，确认 `animations`、`skins`、`JOINTS_0`、`WEIGHTS_0` 与关键帧数值正确。

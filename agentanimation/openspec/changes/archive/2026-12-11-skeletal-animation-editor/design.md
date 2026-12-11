# Design

## Context

见 `proposal.md - Why`。当前 `生成骨骼动画` Tab 的动画来自 `src/animation.ts` 中的 `createGeneratedClip`：它按动作类型在若干采样时刻直接改写骨骼四元数/位置，返回一个 `THREE.AnimationClip` 交给 `viewer.ts` 的 `AnimationMixer` 播放。`viewer.ts` 已持有模型根节点、骨骼引用与 `SkinnedMesh`，并通过 `GLTFExporter` 导出 GLB。`src/main.ts` 负责 Tab 与面板事件绑定，`src/api.ts` 负责向 `server/main.py` 请求动画计划。

约束：动画只应改骨骼节点局部 TRS；骨架页结果（`buildSkeleton` 产出、经 `使用骨架页结果` 接收）是唯一结构来源；three 已作为依赖，不新增运行时依赖；导出需符合 glTF 2.0 的 `nodes` / `skins` / 蒙皮属性 / `animations` 结构。

## Goals / Non-Goals

**Goals:**
- 以纯数据模型承载「通道 + 时间-值关键帧」，可插入/修改/删除关键帧、自动插值与缓动。
- 时间线为权威数据源，擦洗（scrub）、预览、校验、导出都从它派生，避免多份状态。
- 多段独立片段（idle/walk/run/jump）可在同一骨架下管理、切换与分别导出。
- 内置站立/走路/跑步/挥手预设，按人形角色映射骨骼并生成可继续编辑的关键帧草稿。
- 导出前做根运动、姿势/权重、命名校验，失败阻断、警告二次确认。
- 导出 `.glb` 与内嵌 `.gltf`，并支持回读自检。

**Non-Goals:**
- 不做完整 DCC 级曲线编辑器（贝塞尔手柄、可视化曲线面板）。
- 不引入新的状态管理框架或后端动画存储。
- 不实现运行时动画状态机/混合树，只导出静态片段。
- 不改变骨架页的骨骼生成与蒙皮绑定逻辑。

## Decisions

### D1. 动画数据模型独立于 three 对象
新增 `src/animationEditor.ts`（或 `src/animationModel.ts`）定义纯数据：

```
AnimationClipData { id, name, duration, loop, channels[] }
AnimationChannel { nodeId, nodeName, transformType: 'translation'|'rotation'|'scale', keyframes[] }
Keyframe { time, value: number[], easing: 'linear'|'easeInOut' }
```

rotation 用四元数 `[x,y,z,w]` 存储，translation/scale 用 `[x,y,z]`。UI 以欧拉角/数值输入编辑，读写时转换。

- **理由**：`THREE.AnimationClip` / `KeyframeTrack` 面向导出、缺少分段缓动与编辑语义；纯模型便于序列化、校验与后续持久化。
- **备选**：直接用 `AnimationClip` 作为唯一状态——编辑与缓动表达困难，放弃。
- **备选**：Euler 存储——UI 简单但插值非 slerp、导出要转换，放弃；改为四元数存储 + 欧拉 UI。

### D2. 预览采用手动求值，导出时才构造 AnimationClip
实现 `evaluateChannel(channel, time)` 与 `evaluateClipAtTime(clip, time)`：相邻关键帧之间线性或 `easeInOut`（smoothstep）插值，rotation 用 slerp；结果逐通道写回骨骼 `position/quaternion/scale`。播放由 `requestAnimationFrame` 驱动播放头，拖动播放头即擦洗预览。

- **理由**：擦洗到任意帧需要确定性求值，`AnimationMixer` 更适合整段播放；单一数据源避免「编辑器通道」与「baked 轨道」不一致。
- **备选**：每次编辑重建临时 `AnimationClip` 交给 `AnimationMixer`——擦洗与逐帧反馈成本高，放弃为主路径；导出时仍复用该路径。

### D3. 缓动在导出时烘焙为采样点
glTF 采样器仅支持 `LINEAR` / `STEP` / `CUBICSPLINE`。线性通道直接按键帧导出；含 `easeInOut` 的通道在导出时按片段帧率（约 30fps）烘焙为等距采样点并用 `LINEAR` 导出。

- **理由**：避免用切线拟合缓动的正确性问题；采样足够密时视觉误差可忽略。
- **备选**：`CUBICSPLINE` + 手工切线——实现复杂、易出错，暂不作为默认；留作后续优化。

### D4. 多片段导出为多个 animation
每段 `AnimationClipData` 在导出时构造一个 `THREE.AnimationClip`（名称即片段名），一次性传给 `GLTFExporter` 的 `animations` 选项，由导出器写入 `animations[]`，每个内部 channel 指向对应骨骼节点 + 目标 + 采样器。

- **理由**：`GLTFExporter` 已按 `SkinnedMesh` 生成 `skins`、`joints`、`inverseBindMatrices` 与 `JOINTS_0`/`WEIGHTS_0`；复用可降低出错面。
- **备选**：自研 glTF 组装器——控制力强但工作量大，且需重新实现蒙皮导出，放弃。

### D5. 校验为纯函数，读取骨架蒙皮数据
新增 `src/animationValidation.ts`，输入片段集合 + 骨骼引用 + `SkinnedMesh`，输出 `ValidationIssue[]`（`severity: 'pass'|'warning'|'error'`，含 `clipId`/`nodeName`/`frame` 定位）。校验点：
- 根运动：循环片段首尾根位移差异、单段位移相对角色包围盒的异常。
- 姿势：逐帧采样骨骼相对绑定姿态的旋转角与网格拉伸比，超阈值告警。
- 权重：扫描 `skinWeight`/`skinIndex`，检查权重和≈1 与关节索引合法。
- 命名：片段名重复/为空。
- **理由**：纯函数易测、不依赖 UI；`SkinnedMesh` 已在 `viewer.ts` 中持有。
- **备选**：后端校验——需要上传网格与动画，延迟高，放弃。

### D6. 状态保持模块级单例，跨 Tab 复用
片段库、当前片段、播放头、选中骨骼放在 `animationEditor.ts` 的模块级 store；`main.ts` 负责渲染与事件，`viewer.ts` 负责应用姿态。切换 Tab 不销毁 store，保持编辑结果。

- **理由**：现有代码已是单页多 Tab 结构，引入框架或全局状态库属于过度设计。
- **备选**：`localStorage` 持久化——可作为后续增强（见 Open Questions），本期不做。

### D7. 后端保持可选，快速生成转成通道草稿
保留 `requestAnimationPlan`；若后端返回按采样点给出的根/骨骼变换，前端把它换算为各骨骼的关键帧通道写入当前片段（作为草稿）。后端无需新增契约即可上线本期功能。

- **理由**：满足「描述驱动的快速生成作为草稿」，同时不阻塞关键帧编辑这一核心能力。
- **备选**：后端直接返回通道结构——更简洁但需后端改造，列为后续。

### D8. 预设动作用角色映射而非骨名正则
新增 `src/actionPresets.ts` 定义预设：`{ id, label, action, loop, duration, defaultTuning }`，首期提供 `idle` / `walk` / `run` / `wave`（并复用现有 `jump` / `turn` 波形）。套用时按人形角色取骨骼：

- 骨架摘要 `SkeletonBoneSummary` 已带 `role` 字段（`autorig.ts` 以 `ROLE_NAMES` 生成 `Hips`/`LeftThigh` 等规范名），可先按 role 命中；运行期用骨名与 `ROLE_NAMES` 反查兜底。
- 复用 `animation.ts` 的波形思路（正弦摆动、根位移、抬臂），改为输出「角色 → 各变换通道的时间-值关键帧」写入 `AnimationClipData`，而不是直接返回 `THREE.AnimationClip`。
- 相位分组：左右腿反相、腿与其对侧上臂同相；`wave` 抬起指定侧上臂/前臂/手；`idle` 用脊柱/头部微幅摆动与轻微骨盆起伏。
- 预设参数（时长、循环、幅度 `amplitude`、速度 `speed`、抬臂 `lift`、左右侧 `armSide`）复用 `AnimationTuning`，生成后即普通关键帧，可继续编辑。

- **理由**：角色映射对标准人形确定性强；把预设产物落成通道数据，天然与时间线、校验、导出串成一条链。
- **备选**：沿用现有 `selectBones` 正则匹配——对非标准骨架仍有效，作为「角色缺失」时的 fallback 保留。

## Risks / Trade-offs

- [四元数 + 欧拉 UI 可能产生翻转/万向节混淆] → 内部始终用四元数 slerp，跨越 180° 的相邻值给出提示；UI 输入即时换算并回显四元数。
- [glTF 不支持缓动曲线，烘焙增加体积] → 仅对含 `easeInOut` 的通道烘焙，采样率可调，其余通道保留关键帧。
- [导出缺少蒙皮属性（骨架未绑定）] → 校验中权重检查为 error 时阻断导出，并提示先完成蒙皮。
- [擦洗时逐帧求值全部通道可能卡顿] → 只重算受影响骨骼、用 `requestAnimationFrame` 节流、骨骼数量大时降采样预览。
- [大网格权重扫描耗时] → 校验按需触发，必要时抽样/限制顶点数并给出进度。
- [多片段共享骨架导致误改] → store 以 `clipId` 隔离通道，切换片段只切换视图不复制骨架。
- [预设只覆盖标准人形角色，非标准骨架套用不完整] → 缺失角色降级跳过并提示，剩余角色回退骨名正则匹配，保证可用。

## Migration Plan

- 全部为前端增量改造：先加数据模型与求值/校验纯函数，再接入时间线 UI 与预览，最后接导出与回读；旧 `createGeneratedClip` 保留为快速生成种子。
- 无持久化数据，无需数据迁移；回滚即还原 Tab 相关文件与模块。
- 部署：随静态资源发布，不涉及后端 schema 变更。

## Open Questions

- 片段是否需要跨会话持久化（`localStorage` 或后端），本期默认不持久化，后续按需增强。
- 姿势扭曲与权重异常的阈值取值，建议先设保守默认值，实测后再调。
- 默认导出是否总是携带根运动，还是提供「原地循环/根运动」开关，留待交互评审确认。

# Tasks

## 1. 动画数据模型与求值核心

- [x] 1.1 在 `src/types.ts` 中定义 `AnimationClipData`、`AnimationChannel`、`Keyframe`、`ValidationIssue` 等类型，验证 `npm run typecheck` 通过
- [x] 1.2 新增 `src/animationModel.ts`，实现片段的通道增删改查、关键帧按时间排序与同帧覆盖，验证这些函数在 dev 控制台脚本中对插入/覆盖/删除的输入输出符合预期
- [x] 1.3 在 `src/animationModel.ts` 实现 `evaluateChannel` 与 `evaluateClipAtTime`（线性 + slerp + `easeInOut`），验证两帧插值、单关键帧常量、缓动两端取值与手算一致
- [x] 1.4 在 `src/viewer.ts` 暴露按通道写回骨骼局部 TRS 的方法，验证调用后骨骼 `position/quaternion/scale` 更新而顶点与绑定姿态不变

## 2. 时间线与关键帧编辑

- [x] 2.1 在 `index.html` 与 `src/styles.css` 增加时间线（帧刻度、播放头、帧输入）与关键帧区结构，验证 Tab 切换到 `生成骨骼动画` 时布局完整可交互
- [x] 2.2 在 `src/main.ts` 绑定播放头拖动、帧跳转与 `requestAnimationFrame` 预览循环，验证拖动播放头时视口姿态实时变化
- [x] 2.3 在 `src/main.ts` 与 `src/viewer.ts` 打通骨骼列表选择与高亮，验证选中 `LeftUpperArm` 后插入关键帧只影响该骨骼
- [x] 2.4 在 `src/main.ts` 实现插入、修改、删除关键帧与未选目标时的提示，验证同帧重复写入被覆盖、删除后重新插值
- [x] 2.5 在 `src/main.ts` 加未接收骨架页结果时禁用编辑的门槛与提示，验证无骨架时点击插入被拒绝

## 3. 片段库与根运动

- [x] 3.1 在 `src/animationEditor.ts` 建立模块级 store（片段列表、当前片段、播放头、选中骨骼），验证切换 Tab 后状态保持
- [x] 3.2 在 `index.html` 与 `src/main.ts` 实现片段的创建、重命名、切换、删除，验证编辑 `walk` 不影响 `idle/run/jump`
- [x] 3.3 实现片段时长编辑与超范围关键帧提示，验证把 4 秒修剪为 2 秒后时间线刻度与关键帧状态正确
- [x] 3.4 实现根骨骼位移通道的编辑入口，验证编辑根位移后角色整体位移而四肢姿态不变
- [x] 3.5 把描述驱动的快速生成结果换算为当前片段的关键帧通道草稿，验证生成后可继续修改任一关键帧且不污染其他片段
- [x] 3.6 在 `README.md` 补充片段库与时间线的使用说明，验证文档步骤可在 dev 中按描述复现

## 4. 预设动作库

- [x] 4.1 新增 `src/actionPresets.ts` 定义 `idle` / `walk` / `run` / `wave` 预设（含时长、循环、默认参数），验证预设清单与 `AnimationAction` 对齐且 `npm run typecheck` 通过
- [x] 4.2 实现按 `SkeletonBoneSummary.role` 取骨骼、缺失角色回退骨名反查与降级提示，验证标准人形能命中左右腿/臂、缺手臂骨架能降级且不报错
- [x] 4.3 复用 `animation.ts` 波形把预设换算为当前片段的关键帧通道草稿，验证套用走路后左右腿相位相反、套用挥手只驱动指定侧手臂
- [x] 4.4 在 `index.html` 与 `src/main.ts` 增加预设选择、参数（时长/循环/幅度/速度/左右手）与套用入口，验证套用后可继续在时间线上修改任一关键帧
- [x] 4.5 让描述驱动的快速生成优先复用预设、未命中时回退通用规则，验证「挥手 3 秒」走预设、「转一圈并跳一下」回退并给出说明
- [x] 4.6 在 `README.md` 补充预设动作的简化流程说明（选预设 → 套用 → 微调 → 导出），验证步骤可复现

## 5. 动画校验

- [x] 5.1 新增 `src/animationValidation.ts` 实现根骨骼位移校验（循环首尾衔接、位移相对角色尺寸异常），验证对构造的异常片段给出 warning
- [x] 5.2 实现姿势扭曲校验（逐帧采样旋转角与拉伸比）与权重校验（权重和≈1、关节索引合法），验证构造的过度旋转与坏权重分别命中对应校验项
- [x] 5.3 实现片段命名冲突/空名校验，验证两个同名 `walk` 片段产生命名冲突 warning
- [x] 5.4 在 `index.html` 与 `src/main.ts` 展示校验报告并接入导出闸门，验证 error 阻断导出、仅 warning 时二次确认

## 6. glTF / GLB 导出

- [x] 6.1 在 `src/viewer.ts` 或新增导出模块把片段转换为 `THREE.AnimationClip`，对含 `easeInOut` 的通道按帧率烘焙采样、线性通道保留关键帧，验证导出前打印的通道数与目标正确
- [x] 6.2 通过 `GLTFExporter` 导出 `.glb` 与内嵌 `.gltf`，验证两种格式都含 `animations`、`skins`（joints + inverseBindMatrices）与网格 `JOINTS_0`/`WEIGHTS_0`
- [x] 6.3 实现导出后回读自检（`GLTFLoader` 重新载入并比对动画数量、通道目标、采样器时间序列），验证人为缺失动画时回读能报告问题

## 7. 集成验证

- [x] 7.1 运行 `npm run typecheck` 与 `npm run build`，验证全部通过且无新增编译错误
- [ ] 7.2 在 `npm run dev` 中走通「使用骨架页结果 → 套用站立/走路/跑步/挥手预设并微调 → 新建 idle/walk/run/jump → 校验 → 导出 GLB 并回读」全流程，验证各环节符合对应规格场景（当前 `data/乔.glb` 无蒙皮骨架，已用合成人形骨架在浏览器内验证预设→校验→导出→回读；真实模型点击流程待补测）

## Workflow follow-up

- 代码实现完成并通过评审后，归档 `skeletal-animation-editor` 变更。
- 归档后复核主规格目录中新增的五个能力规格。

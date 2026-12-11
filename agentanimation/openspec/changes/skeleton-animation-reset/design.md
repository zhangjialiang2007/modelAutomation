# Design

## Context

动画页有两套互不相通的状态：

- `src/main.ts` 的 `states.animation`（`WorkflowState`）：模型/骨架、生成计划 `animationResult`、改进参数 `tuning`、导出字节 `processedBytes`。
- `src/animationEditor.ts` 的片段仓库：预设动作与关键帧编辑使用，当前不受「生成动画」流程影响。

已生成的 Three.js 片段保存在 `ModelViewer.generatedClip`，`viewer.reset()` 只停止当前 action 并恢复绑定姿态，不会清空 `generatedClip`，因此重置后点击「开始」仍可重建旧动作。改进回退能力来自 `src/animation.ts` 的 `applyFeedback`，其中「重新 / 重置 / 恢复默认」分支会把 `tuning` 归零。

## Goals / Non-Goals

**Goals:**

- 「重置」清空动画页的生成动画与改进过程，且不可撤销、必须先确认。
- 改进路径变为纯增量：任何输入都不能让参数回退。
- 重置不破坏骨架结构与已载入模型。

**Non-Goals:**

- 不改变骨架页的「重建骨架」与结构改进里的「重置」措辞。
- 不清空关键帧编辑器（动画片段、时间线、校验、导出）里的片段。
- 不引入弹窗组件库或撤销栈。

## Decisions

1. **重置只清空动画生成管线，不重新载入模型**
   清空 `states.animation` 的 `animationResult`、`tuning`、`processedBytes`、`savedName`，以及描述输入与节点目标选择；保留 `sourceBytes`、`modelInfo`、`structure`、`skeletonPlan`。
   备选方案：用 `sourceBytes` 重新走 `loadModelIntoViewer`。放弃，因为会重置骨架计划与描述状态、触发一次多余加载，且对用户而言骨架并未改变。

2. **在 `ModelViewer` 增加专用清空方法，而不是复用 `reset()`**
   新方法停止当前 action、清空 `generatedClip`、把播放速度与循环标记归位并恢复绑定姿态。`reset()` 保持原语义（复位播放），避免影响视口「复位」按钮。
   备选方案：让 `reset()` 一并清空 `generatedClip`。放弃，因为「复位」按钮的既有预期是复位姿态而非丢弃动作。

3. **`applyFeedback` 移除回退分支**
   删除「重新 / 重置 / 恢复默认」对 `tuning` 与 `speed` 的归零逻辑；命中该措辞时返回提示「改进只能继续增量调整，如需清空请点击重置」，不修改任何状态。
   备选方案：保留文本回退并仅在按钮上改名。放弃，因为需求要求改进无法回退，保留隐藏回退路径会与规格冲突。

4. **确认使用 `window.confirm`**
   与导出前的警告确认保持一致，不引入新依赖。取消时直接返回，不改变任何状态。
   备选方案：自定义模态框。放弃，投入与收益不成比例。

5. **保留现有按钮 id，仅改文案**
   按钮仍为 `#resetTuningBtn`，只把文案从「重置改进」改为「重置」，并在处理函数内更新注释与状态提示，把改动面压到最小。

6. **重置同步执行，不走进度条**
   清空操作没有异步步骤，不进入 `runTask` 的进度流程，只复用 `busy` 守卫与 `updateUI` 刷新。

## Risks / Trade-offs

- [用户误以为重置也会清空关键帧编辑器中的片段] → 在重置确认文案与 README 中写明只清空「生成动画」结果；关键帧编辑器的片段需自行删除。
- [改进输入中的回退措辞不再生效，用户可能反复尝试] → 命中回退措辞时返回明确提示，指向「重置」按钮。
- [重置后 `processedBytes` 被清空，动画页「已保存 / 可保存」徽标回到未保存] → 这是归零语义的预期表现，导出按钮会重新可用。
- [已生成但未导出的动画无法找回] → 通过确认提示提前告知不可撤销。

# Proposal

## Why

当前骨骼构建接口只能从几何和描述“从零建骨”，不知道模型里已经存在的节点，也无法表达“猫已有头部节点，请补全四肢和尾巴”这类局部补全需求。实际模型常常带有部分节点或骨骼，直接重建会丢失原节点 ID、变换和蒙皮权重，导致外部引用失效。

## What Changes

- 扩展骨骼构建输入，新增可选的已有节点、已有骨骼、已有绑定姿态与已有蒙皮权重信息；现有从零构建请求保持兼容。
- 新增“已有骨架盘点与差异分析”：识别哪些节点/骨骼必须保留、哪些目标角色缺失，并标记冲突。
- 新增四足生物类别与目标拓扑，支持“猫”这类模型：`root → spine → chest → neck → head`、`chest → frontLeft / frontRight`、`spine → hips → hindLeft / hindRight`、`hips → tailBase → tailTip`。
- 支持“保留 + 补全”而非整体重建：已有节点锁定，新增骨骼只补缺失角色；新增骨骼挂接到合适的已有父节点。
- 绑定姿态合并：保留已有骨骼的局部变换与世界矩阵/逆绑定矩阵，只为新增骨骼计算变换，并保证 joints 顺序稳定。
- 权重合并：保留已有蒙皮权重，对新增四肢/尾巴附近顶点追加影响，按最多 4 个影响重新归一，并在报告中区分保留权重与新增权重。
- glTF 组装支持复用已有 node 并追加新 node，维护全局节点索引映射，避免外部对旧节点 ID/index 的引用失效。
- 校验规则扩展：旧节点未被改写、新增骨骼父子关系正确、逆绑定矩阵数量一致、索引不越界、权重归一、绑定姿态不扭曲、无动画通道。
- 构建报告新增“保留节点 / 新增节点 / 冲突项 / 权重变更”摘要。
- 本变更仍不生成动画通道；动画阶段继续使用最终输出的骨骼与蒙皮结构。

## Capabilities

### New Capabilities

- `existing-skeleton-intake`: 接收并规范化已有节点、骨骼、绑定姿态与权重，识别锁定项和缺失项。
- `quadruped-topology-planning`: 规划四足生物目标拓扑，并根据补全需求推导缺失的四肢与尾巴骨骼。
- `partial-bind-weight-merge`: 合并已有绑定姿态/权重与新增骨骼的绑定姿态/权重。
- `node-preserving-gltf-assembly`: 复用已有 glTF 节点并追加新节点，输出带稳定索引映射的可蒙皮 glTF。

### Modified Capabilities

无。根 OpenSpec 当前没有已生效主规格。

## Impact

- 依赖 `description-driven-skeleton-api` 已实现的能力，但该变更尚未归档；本变更只新增补全行为，不替换其从零构建流程。
- 代码影响：`agentmodel/packages/runtime/src/skeleton/` 下的 `types.ts`、`geometry.ts`、`topology.ts`、`binding.ts`、`weights.ts`、`gltf.ts`、`validate.ts`、`report.ts`、`build.ts`，以及 CLI、README、测试与性能基准。
- 接口影响：`SkeletonBuildRequest` 增加可选字段；`SkeletonBuildReport` 增加保留/新增/冲突/权重变更摘要。现有请求不提供新字段时行为不变。
- `agentanimation` 可选验证入口需要额外提取已有节点/骨骼信息；原双 Tab 流程不受影响。
- 依赖：继续复用 OpenAI SDK 与 `@gltf-transform/core`，不引入新的运行时依赖；已有节点解析使用 glTF Transform 读取节点与 skin。
- 验证：人形/机械臂既有回归必须继续通过；新增猫“只缺尾巴”和“缺四肢+尾巴”两类端到端样例；检查旧节点 ID/index 不变。
- 性能：保留 10 万顶点基准；补全场景额外记录节点盘点与权重合并耗时，目标与既有能力一致。

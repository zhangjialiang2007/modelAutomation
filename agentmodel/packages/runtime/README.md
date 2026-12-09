# @agent/runtime

除通用 Agent 运行时外，本包提供“根据描述构建骨骼”的正式接口，输出带骨骼与蒙皮、且不含动画通道的 glTF/GLB。

## 骨骼构建接口

```ts
import { buildSkeletonFromDescription } from "@agent/runtime";

const result = await buildSkeletonFromDescription({
  description: "机械臂",
  meshes: [{
    name: "robot",
    positions: [0, 0, 0, 0, 1, 0, 0, 2, 0, 0, 3, 0],
    groups: [
      { name: "base", indices: [0] },
      { name: "link1", indices: [1] },
      { name: "axis1", indices: [2] },
      { name: "link2", indices: [3] },
    ],
  }],
  strategy: "distance",
  outputFormat: "glb",
});
```

- 返回值：`{ glb?, gltfJson?, bin?, report }`；失败时抛出 `SkeletonBuildError`，其 `report` 包含失败原因，且不会返回半成品 GLB。
- 输入 `description`：模型类别或结构描述，例如 `人形`、`机械臂`。
- 输入 `meshes`：`positions` 为扁平顶点坐标；`groups` 可选，用于提供部件语义；`indices` 可选。
- `strategy`：`distance`（默认，机械刚体）、`heat`、`laplacian`、`ai`。`ai` 必须通过 `predictor` 选项提供预测函数。
- `outputFormat`：`glb`（默认）或 `gltf`；后者同时返回 `gltfJson` 与 `bin`。
- `options.runtime`：传入 `AgentRuntime` 时使用其 LLM 配置做结构化拓扑规划；缺省使用规则规划器。
- 报告包含拓扑来源、几何分析摘要、绑定姿态摘要、权重策略、校验结果与输出引用。

## CLI

```bash
pnpm exec tsx scripts/build-skeleton-cli.mjs <input.json> <output.glb>
```

输入 JSON 与 `buildSkeletonFromDescription` 的请求体一致；stdout 输出构建报告 JSON。

## 校验

```bash
pnpm --filter @agent/runtime test
pnpm --filter @agent/runtime run benchmark:skeleton
```

性能基准使用 10 万顶点样例，目标为 p95 ≤ 10 秒、峰值内存 ≤ 512 MB。

## 已知限制

- 几何分析默认采样上限 5 万顶点；超大会跳过部分顶点并在报告中记录采样率。
- `agentanimation` 的可选验证入口每个网格最多上传 5000 顶点，仅用于目视检查。
- glTF 2.0 标准把 `skin` 放在节点上；本实现同时把引用写入 primitive 的 `extras.skin` 以满足契约追溯。
- 热图/拉普拉斯为基于距离权重的邻域平滑近似；AI 权重依赖调用方注入预测器。
- LLM 拓扑规划需要有效的 OpenAI 兼容配置；离线或 CI 环境使用规则规划器。

## 已有节点补全

在请求中提供 `existingSkeleton` 即进入补全模式；要保留原节点索引，还必须提供 `sourceGltf`。

```ts
const result = await buildSkeletonFromDescription({
  description: "猫，补全四肢和尾巴",
  meshes: [catMesh],
  existingSkeleton: {
    nodes: [],
    bones: [{ id: "Head", role: "head", parentId: null, nodeIndex: 0, /* 绑定姿态字段 */ }],
  },
  sourceGltf: glbBytes,
});
```

- 目标拓扑固定为四足生物：`root → spine → chest → neck → head`、前肢挂 `chest`、后肢与尾根挂 `hips`。
- 已有节点与骨骼保持锁定；只新增差异分析给出的缺失角色。
- 没有 `sourceGltf` 时必须显式设置 `preserveNodeIndices: false`，此时输出不保证原节点索引不变。
- `report.completion` 包含差异结果、保留/新增骨骼、权重变更顶点数、节点索引映射与各阶段耗时。
- `sourceGltf` 可以是 GLB 字节、base64 字符串或 `{ json, bin }`。

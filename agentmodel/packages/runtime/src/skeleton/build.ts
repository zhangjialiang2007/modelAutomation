import type { LlmConfig } from "../types";
import { createBindPose } from "./binding";
import { analyzeGeometry } from "./geometry";
import { assembleGltf } from "./gltf";
import { buildCompletion } from "./buildCompletion";
import { validateCompletionRequest } from "./request";
import { createBuildReport } from "./report";
import {
  buildWeightReport,
  createWeightAdapter,
  type AiWeightPredictInput,
} from "./weights";
import { LlmTopologyPlanner, RuleTopologyPlanner } from "./topology";
import type {
  BindPose,
  SkeletonBuildReport,
  SkeletonBuildRequest,
  SkeletonBuildResult,
  TopologyPlanner,
  WeightAdapter,
  WeightStrategy,
} from "./types";
import { validateSkeletonOutput } from "./validate";
import { SkeletonBuildError } from "./errors";

export { SkeletonBuildError } from "./errors";

/** AgentRuntime 的最小结构契约，避免骨骼模块反向依赖 Agent 实现。 */
export interface AgentRuntimeLike {
  getDefaultLlm(): LlmConfig;
}

export interface BuildSkeletonOptions {
  /** 自定义拓扑规划器；缺省时根据是否提供 runtime 选择 LLM 或规则规划。 */
  planner?: TopologyPlanner;
  /** 提供 AgentRuntime 时使用其 LLM 配置构造 LlmTopologyPlanner。 */
  runtime?: AgentRuntimeLike;
  weightAdapter?: WeightAdapter;
  predictor?: (input: AiWeightPredictInput) => Promise<number[][]>;
  reuseBindPose?: BindPose;
  fileName?: string;
}

function emptyWeightReport(strategy: WeightStrategy) {
  return {
    strategy,
    influencesPerBone: {},
    distribution: {},
    trimmed: 0,
    fallbacks: 0,
    unusedBones: [],
    warnings: [],
  };
}

/**
 * 单一编排入口：几何分析 → 拓扑规划 → 绑定姿态 → 权重 → glTF 组装与校验。
 * 校验失败会抛出 SkeletonBuildError，调用方不会拿到未通过校验的产物。
 */
export async function buildSkeletonFromDescription(
  request: SkeletonBuildRequest,
  options: BuildSkeletonOptions = {},
): Promise<SkeletonBuildResult> {
  const format = request.outputFormat ?? "glb";
  const strategy = request.strategy ?? "distance";
  const weightThreshold = request.weightThreshold ?? 0.01;
  const fileName = options.fileName ?? `skeleton.${format}`;
  const geometry = analyzeGeometry(request.meshes, request.sampleLimit);

  const requestErrors = validateCompletionRequest(request);
  if (requestErrors.length) {
    const message = requestErrors.join("；");
    throw new SkeletonBuildError(message, createBuildReport({
      category: "quadruped",
      topology: {
        category: "quadruped",
        tree: { rootId: "", bones: [], minBones: 0, maxBones: 0, warnings: [] },
        conflicts: requestErrors,
        sources: { topology: "semantic" },
        message,
      },
      geometry,
      bindPose: { bones: [], reused: false },
      weightReport: emptyWeightReport(strategy),
      validation: { passed: false, checks: { request: false }, issues: [{ code: "INVALID_COMPLETION_REQUEST", message }] },
      output: { format, fileName },
    }));
  }
  if (request.existingSkeleton) {
    return buildCompletion(request, geometry, {
      weightAdapter: options.weightAdapter,
      predictor: options.predictor,
      fileName: options.fileName,
    });
  }

  const planner = options.planner ?? (
    options.runtime
      ? new LlmTopologyPlanner(options.runtime.getDefaultLlm())
      : new RuleTopologyPlanner()
  );
  const topology = await planner.plan({ description: request.description, geometry });
  if (topology.conflicts.length || !topology.tree.bones.length) {
    const message = topology.conflicts.join("；") || "无法根据描述生成骨骼拓扑";
    const report = createBuildReport({
      category: topology.category,
      topology,
      geometry,
      bindPose: { bones: [], reused: false },
      weightReport: emptyWeightReport(strategy),
      validation: {
        passed: false,
        checks: { topology: false },
        issues: [{ code: "TOPOLOGY_REJECTED", message }],
      },
      output: { format, fileName },
    });
    throw new SkeletonBuildError(message, report);
  }

  const bindPose = createBindPose(topology.tree, geometry, { reuse: options.reuseBindPose });
  const adapter = options.weightAdapter ?? createWeightAdapter(strategy, { predictor: options.predictor });
  const weights = await adapter.compute({
    meshes: request.meshes,
    bindPose,
    tree: topology.tree,
    threshold: weightThreshold,
  });
  const weightReport = buildWeightReport(weights, topology.tree, strategy);
  const assembled = await assembleGltf({
    meshes: request.meshes,
    tree: topology.tree,
    bindPose,
    weights,
    format,
  });
  const validation = validateSkeletonOutput({
    tree: topology.tree,
    bindPose,
    weights,
    gltf: assembled.json,
  });
  const report = createBuildReport({
    category: topology.category,
    topology,
    geometry,
    bindPose,
    weightReport,
    validation,
    output: {
      format,
      fileName,
      size: assembled.glb?.byteLength ?? (assembled.bin?.byteLength ?? 0) + (assembled.gltfJson?.length ?? 0),
      uri: fileName,
    },
  });

  if (!validation.passed) {
    const message = validation.issues.map((issue) => issue.message).join("；");
    throw new SkeletonBuildError(message, report);
  }
  return {
    glb: assembled.glb,
    gltfJson: assembled.gltfJson,
    bin: assembled.bin,
    report,
  };
}

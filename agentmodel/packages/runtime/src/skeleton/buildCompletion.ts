import { assembleCompletionGltf, assembleCompletionFresh } from "./assembleCompletion";
import { SkeletonBuildError } from "./errors";
import { analyzeSkeletonGap } from "./gap";
import { extractExistingSkeleton, readSourceDocument } from "./intake";
import { buildWeightMergeReport, mergeBindPose, mergeWeights } from "./merge";
import { pruneTreeToRoles, quadrupedTargetTree } from "./quadruped";
import { createBuildReport } from "./report";
import { normalizeSkeletonTree } from "./tree";
import type {
  BoneConstraints,
  BoneRole,
  ExistingSkeleton,
  GeometryAnalysis,
  NodeMappingReport,
  SkeletonBuildReport,
  SkeletonBuildRequest,
  SkeletonBuildResult,
  SkeletonTree,
  WeightAdapter,
  WeightStrategy,
} from "./types";
import { buildWeightReport, createWeightAdapter, type AiWeightPredictInput } from "./weights";
import { validateCompletionOutput } from "./validateCompletion";
import { validateSkeletonOutput } from "./validate";

export interface BuildCompletionOptions {
  weightAdapter?: WeightAdapter;
  predictor?: (input: AiWeightPredictInput) => Promise<number[][]>;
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

async function resolveExisting(request: SkeletonBuildRequest): Promise<ExistingSkeleton> {
  const summary = request.existingSkeleton!;
  if (!request.sourceGltf) return summary;
  const document = await readSourceDocument(request.sourceGltf);
  const extracted = extractExistingSkeleton(document);
  const roleById = new Map(
    summary.bones.filter((bone) => bone.role !== "custom").map((bone) => [bone.id, bone.role]),
  );
  return {
    ...extracted,
    bones: extracted.bones.map((bone) => ({ ...bone, role: roleById.get(bone.id) ?? bone.role })),
  };
}

function buildCompletionTree(existing: ExistingSkeleton, targetTree: SkeletonTree, missingRoles: BoneRole[]): SkeletonTree {
  const pruned = pruneTreeToRoles(targetTree, missingRoles);
  const existingRoles = new Set(existing.bones.map((bone) => bone.role));
  const targetById = new Map(targetTree.bones.map((bone) => [bone.id, bone]));
  const newBones = pruned.bones.filter((bone) => !existingRoles.has(bone.role));

  const existingTreeBones: BoneConstraints[] = existing.bones.map((bone) => ({
    id: bone.id,
    name: bone.id,
    role: bone.role,
    parentId: bone.parentId,
    expectedFunction: bone.role,
    source: "semantic",
  }));
  const addedTreeBones: BoneConstraints[] = newBones.map((bone) => {
    const target = targetById.get(bone.id);
    const parentRole = target?.parentId ? targetById.get(target.parentId)?.role : undefined;
    const parent = [...existing.bones, ...newBones].find((item) =>
      item.id === target?.parentId || (parentRole !== undefined && item.role === parentRole),
    );
    return {
      id: bone.id,
      name: bone.name,
      role: bone.role,
      parentId: parent?.id ?? null,
      expectedFunction: bone.expectedFunction,
      source: bone.source,
    };
  });
  const bones = [...existingTreeBones, ...addedTreeBones];
  const root = bones.find((bone) => bone.role === "root") ?? bones[0];
  return normalizeSkeletonTree({
    rootId: root.id,
    bones,
    minBones: 2,
    maxBones: 64,
    warnings: [],
  });
}

/** 补全模式编排入口：盘点 → 目标拓扑 → 差异 → 合并 → 节点保留组装 → 校验。 */
export async function buildCompletion(
  request: SkeletonBuildRequest,
  geometry: GeometryAnalysis,
  options: BuildCompletionOptions = {},
): Promise<SkeletonBuildResult> {
  const started = Date.now();
  const format = request.outputFormat ?? "glb";
  const strategy = request.strategy ?? "distance";
  const threshold = request.weightThreshold ?? 0.01;
  const fileName = options.fileName ?? `skeleton-completion.${format}`;

  const existing = await resolveExisting(request);
  const intakeMs = Date.now() - started;
  const targetTree = quadrupedTargetTree();
  const gap = analyzeSkeletonGap(existing, targetTree, geometry, request.description);
  if (gap.conflicts.length) {
    const message = gap.conflicts.join("；");
    const report: SkeletonBuildReport = createBuildReport({
      category: "quadruped",
      topology: { category: "quadruped", tree: targetTree, conflicts: gap.conflicts, sources: { topology: "semantic" }, message },
      geometry,
      bindPose: { bones: [], reused: false },
      weightReport: emptyWeightReport(strategy),
      validation: { passed: false, checks: { topology: false }, issues: [{ code: "COMPLETION_CONFLICT", message }] },
      output: { format, fileName },
      completion: {
        gap,
        weightMerge: buildWeightMergeReport(
          [],
          [],
          { weights: { vertices: [], threshold, fallbackCount: 0, trimmedCount: 0 }, changedVertices: 0 },
          { vertices: [], threshold, fallbackCount: 0, trimmedCount: 0 },
        ),
        preservedNodeIndices: Boolean(request.sourceGltf),
      },
    });
    throw new SkeletonBuildError(message, report);
  }

  const tree = buildCompletionTree(existing, targetTree, gap.missingRoles);
  const bindStarted = Date.now();
  const bindPose = mergeBindPose(existing, tree, geometry);
  const bindMergeMs = Date.now() - bindStarted;

  const adapter = options.weightAdapter ?? createWeightAdapter(strategy, { predictor: options.predictor });
  const generated = await adapter.compute({ meshes: request.meshes, bindPose, tree, threshold });
  const merged = mergeWeights(existing.weights, generated, existing.bones.length, threshold);
  const weightMergeMs = Date.now() - bindStarted - bindMergeMs;
  const weightReport = buildWeightReport(merged.weights, tree, strategy);

  const weightMerge = buildWeightMergeReport(
    existing.bones.map((bone) => bone.id),
    tree.bones.filter((bone) => !existing.bones.some((item) => item.id === bone.id)).map((bone) => bone.id),
    merged,
    generated,
  );

  const sourceGltf = request.sourceGltf;
  const assembled = sourceGltf
    ? await assembleCompletionGltf({ sourceGltf, existing, meshes: request.meshes, tree, bindPose, weights: merged.weights, format })
    : await assembleCompletionFresh({ meshes: request.meshes, tree, bindPose, weights: merged.weights, format });
  const nodeMapping = "nodeMapping" in assembled
    ? assembled.nodeMapping as NodeMappingReport | undefined
    : undefined;

  const validation = sourceGltf && nodeMapping
    ? validateCompletionOutput({ tree, bindPose, weights: merged.weights, gltf: assembled.json, locks: existing.nodes, mapping: nodeMapping })
    : validateSkeletonOutput({ tree, bindPose, weights: merged.weights, gltf: assembled.json });

  const report = createBuildReport({
    category: "quadruped",
    topology: {
      category: "quadruped",
      tree,
      conflicts: [],
      sources: { topology: "semantic", geometry: "geometry" },
      message: "已按四足目标拓扑补全缺失骨骼",
    },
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
    completion: {
      gap,
      weightMerge,
      nodeMapping,
      preservedNodeIndices: Boolean(sourceGltf),
      timings: { intakeMs, bindMergeMs, weightMergeMs },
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

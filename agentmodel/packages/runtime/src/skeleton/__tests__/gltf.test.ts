import { NodeIO } from "@gltf-transform/core";
import { describe, expect, it } from "vitest";
import { createBindPose } from "../binding";
import { analyzeGeometry } from "../geometry";
import { assembleGltf } from "../gltf";
import { createBuildReport } from "../report";
import { RuleTopologyPlanner } from "../topology";
import type { SkeletonMeshInput, SkeletonTree, WeightData } from "../types";
import { validateSkeletonOutput } from "../validate";
import { createWeightAdapter } from "../weights";

const mechanicalMesh: SkeletonMeshInput = {
  name: "robot",
  positions: [0, 0, 0, 0, 1, 0, 0, 2, 0, 0, 3, 0],
  groups: [
    { name: "base", indices: [0] },
    { name: "link1", indices: [1] },
    { name: "axis1", indices: [2] },
    { name: "link2", indices: [3] },
  ],
};

async function setup() {
  const geometry = analyzeGeometry([mechanicalMesh]);
  const topology = await new RuleTopologyPlanner().plan({ description: "机械臂", geometry });
  const bindPose = createBindPose(topology.tree, geometry);
  const weights = await createWeightAdapter("distance").compute({
    meshes: [mechanicalMesh],
    bindPose,
    tree: topology.tree,
    threshold: 0.01,
  });
  return { topology, bindPose, weights };
}

function cloneTree(tree: SkeletonTree): SkeletonTree {
  return { ...tree, bones: tree.bones.map((bone) => ({ ...bone })) };
}

function cloneWeights(weights: WeightData): WeightData {
  return {
    ...weights,
    vertices: weights.vertices.map((vertex) => ({
      indices: [...vertex.indices],
      weights: [...vertex.weights],
      count: vertex.count,
    })),
  };
}

describe("assembleGltf", () => {
  it("输出包含 skin、JOINTS_0 与 WEIGHTS_0 的 GLB", async () => {
    const { topology, bindPose, weights } = await setup();
    const result = await assembleGltf({
      meshes: [mechanicalMesh],
      tree: topology.tree,
      bindPose,
      weights,
      format: "glb",
    });

    expect(result.glb).toBeDefined();
    const json = result.json as { skins?: Array<{ joints: number[]; inverseBindMatrices: number }>; animations?: unknown[] };
    expect(json.skins).toHaveLength(1);
    expect(json.skins![0].joints).toHaveLength(topology.tree.bones.length);
    expect(json.animations).toBeUndefined();

    const document = await new NodeIO().readBinary(result.glb!);
    expect(document.getRoot().listSkins()).toHaveLength(1);
    expect(document.getRoot().listNodes().some((node) => node.getSkin() !== null)).toBe(true);
    expect(document.getRoot().listAccessors().some((accessor) => accessor.getType() === "VEC4")).toBe(true);
  });

  it("按需输出 gltf JSON 与 bin", async () => {
    const { topology, bindPose, weights } = await setup();
    const result = await assembleGltf({
      meshes: [mechanicalMesh],
      tree: topology.tree,
      bindPose,
      weights,
      format: "gltf",
    });

    expect(result.gltfJson).toBeDefined();
    expect(result.bin).toBeDefined();
    expect(JSON.parse(result.gltfJson!).skins).toHaveLength(1);
  });
});

describe("validateSkeletonOutput", () => {
  it("正常产物通过全部校验", async () => {
    const { topology, bindPose, weights } = await setup();
    const assembled = await assembleGltf({
      meshes: [mechanicalMesh],
      tree: topology.tree,
      bindPose,
      weights,
      format: "glb",
    });
    const report = validateSkeletonOutput({ tree: topology.tree, bindPose, weights, gltf: assembled.json });

    expect(report.passed).toBe(true);
    expect(Object.values(report.checks).every(Boolean)).toBe(true);
  });

  it("拒绝成环、越界、未归一与带动画的产物", async () => {
    const { topology, bindPose, weights } = await setup();
    const base = { bindPose, gltf: { animations: [] } as Record<string, unknown> };

    const cyclic = cloneTree(topology.tree);
    const root = cyclic.bones.find((bone) => bone.id === "base")!;
    root.parentId = null;
    cyclic.bones.find((bone) => bone.id === "joint-1")!.parentId = "joint-2";
    cyclic.bones.find((bone) => bone.id === "joint-2")!.parentId = "joint-1";
    const cyclicReport = validateSkeletonOutput({ ...base, tree: cyclic, weights });
    expect(cyclicReport.checks.treeAcyclic).toBe(false);
    expect(cyclicReport.issues.some((issue) => issue.code === "TREE_INVALID")).toBe(true);

    const outOfRange = cloneWeights(weights);
    outOfRange.vertices[0].indices[0] = 99;
    const rangeReport = validateSkeletonOutput({ ...base, tree: topology.tree, weights: outOfRange });
    expect(rangeReport.checks.jointIndicesInRange).toBe(false);

    const unnormalized = cloneWeights(weights);
    unnormalized.vertices[0].weights = [0.5, 0, 0, 0];
    const weightReport = validateSkeletonOutput({ ...base, tree: topology.tree, weights: unnormalized });
    expect(weightReport.checks.weightsNormalized).toBe(false);

    const animationReport = validateSkeletonOutput({
      ...base,
      tree: topology.tree,
      weights,
      gltf: { animations: [{}] },
    });
    expect(animationReport.checks.noAnimations).toBe(false);
  });
});

describe("createBuildReport", () => {
  it("聚合拓扑、几何、绑定、权重与校验结果", async () => {
    const { topology, bindPose, weights } = await setup();
    const weightReport = {
      strategy: "distance" as const,
      influencesPerBone: {},
      distribution: {},
      trimmed: weights.trimmedCount,
      fallbacks: weights.fallbackCount,
      unusedBones: [],
      warnings: [],
    };
    const validation = validateSkeletonOutput({
      tree: topology.tree,
      bindPose,
      weights,
      gltf: { animations: [] },
    });
    const report = createBuildReport({
      category: topology.category,
      topology,
      geometry: analyzeGeometry([mechanicalMesh]),
      bindPose,
      weightReport,
      validation,
      output: { format: "glb", fileName: "robot-skeleton.glb", size: 1024 },
    });

    expect(report.category).toBe("mechanical");
    expect(report.bindPose.boneCount).toBe(topology.tree.bones.length);
    expect(report.output.fileName).toBe("robot-skeleton.glb");
    expect(report.validation).toBe(validation);
  });
});

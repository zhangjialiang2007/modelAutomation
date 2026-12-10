import { NodeIO } from "@gltf-transform/core";
import { describe, expect, it } from "vitest";
import { buildSkeletonFromDescription } from "../build";
import { createBindPose } from "../binding";
import { analyzeGeometry } from "../geometry";
import { assembleGltf } from "../gltf";
import { extractExistingSkeleton, readSourceDocument } from "../intake";
import { normalizeSkeletonTree } from "../tree";
import type { SkeletonMeshInput, SkeletonTree } from "../types";
import { validateCompletionOutput } from "../validateCompletion";
import { createWeightAdapter } from "../weights";

const catMesh: SkeletonMeshInput = {
  name: "cat",
  positions: [0, 5, 0, 0, 2, 0, -2, 3, 0, 2, 3, 0, -1, -2, 0, 1, -2, 0, 0, 2, -3],
  groups: [
    { name: "head", indices: [0] },
    { name: "torso", indices: [1] },
    { name: "frontLeft", indices: [2] },
    { name: "frontRight", indices: [3] },
    { name: "hindLeft", indices: [4] },
    { name: "hindRight", indices: [5] },
    { name: "tail", indices: [6] },
  ],
};

const sourceTree: SkeletonTree = normalizeSkeletonTree({
  rootId: "root",
  bones: [
    { id: "root", name: "Root", role: "root", parentId: null, expectedFunction: "根" },
    { id: "hips", name: "Hips", role: "hips", parentId: "root", expectedFunction: "骨盆" },
    { id: "spine", name: "Spine", role: "spine", parentId: "hips", expectedFunction: "脊柱" },
    { id: "head", name: "Head", role: "head", parentId: "spine", expectedFunction: "头" },
    { id: "leftArm", name: "LeftArm", role: "leftArm", parentId: "spine", expectedFunction: "左臂" },
    { id: "rightArm", name: "RightArm", role: "rightArm", parentId: "spine", expectedFunction: "右臂" },
    { id: "leftLeg", name: "LeftLeg", role: "leftLeg", parentId: "hips", expectedFunction: "左腿" },
    { id: "rightLeg", name: "RightLeg", role: "rightLeg", parentId: "hips", expectedFunction: "右腿" },
  ],
  minBones: 2,
  maxBones: 64,
  warnings: [],
});

async function sourceState() {
  const geometry = analyzeGeometry([catMesh]);
  const bindPose = createBindPose(sourceTree, geometry);
  const weights = await createWeightAdapter("distance").compute({
    meshes: [catMesh],
    bindPose,
    tree: sourceTree,
    threshold: 0.01,
  });
  const assembled = await assembleGltf({
    meshes: [catMesh],
    tree: sourceTree,
    bindPose,
    weights,
    format: "glb",
  });
  const glb = assembled.glb!;
  const document = await readSourceDocument(glb);
  return { geometry, glb, existing: extractExistingSkeleton(document), document };
}

describe("completion integration", () => {
  it("保留原节点并补全四足与尾巴", async () => {
    const { glb, existing, document } = await sourceState();
    const originalNames = document.getRoot().listNodes().map((node) => node.getName());

    const result = await buildSkeletonFromDescription({
      description: "猫，补全四肢和尾巴",
      meshes: [catMesh],
      existingSkeleton: existing,
      sourceGltf: glb,
    });

    expect(result.glb).toBeDefined();
    expect(result.report.category).toBe("quadruped");
    expect(result.report.validation.passed).toBe(true);
    expect(result.report.completion?.preservedNodeIndices).toBe(true);
    const missingRoles = result.report.completion?.gap.missingRoles ?? [];
    expect(missingRoles).toEqual(expect.arrayContaining(["frontLeft", "frontRight", "tailBase", "tailTip"]));

    const outputDocument = await new NodeIO().readBinary(result.glb!);
    const outputNames = outputDocument.getRoot().listNodes().map((node) => node.getName());
    expect(outputNames.slice(0, originalNames.length)).toEqual(originalNames);
    expect(outputDocument.getRoot().listSkins()[0].listJoints()).toHaveLength(16);
    expect(result.report.completion?.nodeMapping?.added.length).toBeGreaterThan(0);
  });

  it("放弃索引稳定时也能基于摘要补全", async () => {
    const { existing } = await sourceState();
    const result = await buildSkeletonFromDescription({
      description: "猫，补全四肢和尾巴",
      meshes: [catMesh],
      existingSkeleton: existing,
      preserveNodeIndices: false,
    });

    expect(result.glb).toBeDefined();
    expect(result.report.completion?.preservedNodeIndices).toBe(false);
    expect(result.report.completion?.nodeMapping).toBeUndefined();
  });

  it("校验门禁拒绝被改写的锁定节点", async () => {
    const { existing, document } = await sourceState();
    const tree: SkeletonTree = normalizeSkeletonTree({
      rootId: existing.bones[0].id,
      bones: existing.bones.map((bone) => ({
        id: bone.id,
        name: bone.id,
        role: bone.role,
        parentId: bone.parentId,
        expectedFunction: bone.role,
      })),
      minBones: 2,
      maxBones: 32,
      warnings: [],
    });
    const assembled = await assembleGltf({
      meshes: [catMesh],
      tree,
      bindPose: { bones: existing.bones, reused: true },
      weights: existing.weights!,
      format: "glb",
    });
    const report = validateCompletionOutput({
      tree,
      bindPose: { bones: existing.bones, reused: true },
      weights: existing.weights!,
      gltf: assembled.json,
      locks: [{ ...existing.nodes[0], name: "Renamed" }],
      mapping: {
        preserved: existing.nodes.map((node) => ({ id: node.id, index: node.index })),
        added: [],
      },
    });

    expect(report.checks.lockedNodesUnchanged).toBe(false);
    expect(report.issues.some((issue) => issue.code === "LOCKED_NODE_ALTERED")).toBe(true);
    expect(document.getRoot().listNodes().length).toBeGreaterThan(0);
  });
});

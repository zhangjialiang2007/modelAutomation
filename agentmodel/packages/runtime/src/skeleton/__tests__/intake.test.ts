import { describe, expect, it } from "vitest";
import { createBindPose } from "../binding";
import { analyzeGeometry } from "../geometry";
import { assembleGltf } from "../gltf";
import { analyzeSkeletonGap } from "../gap";
import { extractExistingSkeleton, readSourceDocument } from "../intake";
import { normalizeSkeletonTree } from "../tree";
import { RuleTopologyPlanner } from "../topology";
import type { ExistingSkeleton, SkeletonMeshInput, SkeletonTree } from "../types";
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

const targetTree: SkeletonTree = normalizeSkeletonTree({
  rootId: "root",
  bones: [
    { id: "root", name: "Root", role: "root", parentId: null, expectedFunction: "根" },
    { id: "head", name: "Head", role: "head", parentId: "root", expectedFunction: "头" },
    { id: "tailBase", name: "TailBase", role: "tailBase", parentId: "root", expectedFunction: "尾根" },
    { id: "tailTip", name: "TailTip", role: "tailTip", parentId: "tailBase", expectedFunction: "尾尖" },
  ],
  minBones: 2,
  maxBones: 64,
  warnings: [],
});

async function sourceWithHead() {
  const geometry = analyzeGeometry([catMesh]);
  const topology = await new RuleTopologyPlanner().plan({ description: "人形", geometry });
  const bindPose = createBindPose(topology.tree, geometry);
  const weights = await createWeightAdapter("distance").compute({
    meshes: [catMesh],
    bindPose,
    tree: topology.tree,
    threshold: 0.01,
  });
  const assembled = await assembleGltf({
    meshes: [catMesh],
    tree: topology.tree,
    bindPose,
    weights,
    format: "glb",
  });
  return { geometry, assembled: assembled.glb! };
}

describe("intake", () => {
  it("从源 GLB 提取节点、骨骼与角色", async () => {
    const { assembled } = await sourceWithHead();
    const document = await readSourceDocument(assembled);
    const existing = extractExistingSkeleton(document);

    expect(existing.nodes.length).toBeGreaterThan(0);
    expect(existing.bones.length).toBe(18);
    expect(existing.bones.some((bone) => bone.role === "head")).toBe(true);
    expect(existing.weights?.vertices).toHaveLength(catMesh.positions.length / 3);
  });

  it("差异分析识别缺失尾巴与保留头部", async () => {
    const { geometry, assembled } = await sourceWithHead();
    const document = await readSourceDocument(assembled);
    const existing = extractExistingSkeleton(document);
    const gap = analyzeSkeletonGap(existing, targetTree, geometry, "补全四肢和尾巴");

    expect(gap.preservedRoles).toContain("head");
    expect(gap.missingRoles).toContain("tailBase");
    expect(gap.missingRoles).toContain("tailTip");
    expect(gap.conflicts).toEqual([]);
  });

  it("移动锁定节点与头部位置冲突会被报告", async () => {
    const { geometry, assembled } = await sourceWithHead();
    const document = await readSourceDocument(assembled);
    const existing = extractExistingSkeleton(document);
    const moveGap = analyzeSkeletonGap(existing, targetTree, geometry, "移动头部");
    expect(moveGap.conflicts.some((item) => item.includes("移动"))).toBe(true);

    const broken: ExistingSkeleton = {
      ...existing,
      bones: existing.bones.map((bone) =>
        bone.role === "head"
          ? { ...bone, worldMatrix: [...bone.worldMatrix.slice(0, 12), 100, 100, 100, 1] }
          : bone,
      ),
    };
    const conflictGap = analyzeSkeletonGap(broken, targetTree, geometry, "补齐骨架");
    expect(conflictGap.conflicts.some((item) => item.includes("头部"))).toBe(true);
  });
});

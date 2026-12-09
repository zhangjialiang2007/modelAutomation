import { describe, expect, it } from "vitest";
import { anchorForRole } from "../binding";
import { analyzeGeometry } from "../geometry";
import { buildWeightMergeReport, mergeBindPose, mergeWeights } from "../merge";
import { normalizeSkeletonTree } from "../tree";
import type { ExistingSkeleton, GeometryAnalysis, SkeletonMeshInput, SkeletonTree } from "../types";
import { identityMatrix } from "../matrix";

const mesh: SkeletonMeshInput = {
  name: "cat",
  positions: [0, 5, 0, 0, 2, 0, 0, 2, -3],
  groups: [
    { name: "head", indices: [0] },
    { name: "torso", indices: [1] },
    { name: "tail", indices: [2] },
  ],
};
const geometry: GeometryAnalysis = analyzeGeometry([mesh]);

const tree: SkeletonTree = normalizeSkeletonTree({
  rootId: "root",
  bones: [
    { id: "root", name: "Root", role: "root", parentId: null, expectedFunction: "根" },
    { id: "hips", name: "Hips", role: "hips", parentId: "root", expectedFunction: "髋" },
    { id: "tailBase", name: "TailBase", role: "tailBase", parentId: "hips", expectedFunction: "尾根" },
    { id: "tailTip", name: "TailTip", role: "tailTip", parentId: "tailBase", expectedFunction: "尾尖" },
  ],
  minBones: 2,
  maxBones: 32,
  warnings: [],
});

function matrixAt(x: number, y: number, z: number) {
  const matrix = identityMatrix();
  matrix[12] = x;
  matrix[13] = y;
  matrix[14] = z;
  return matrix;
}

const existing: ExistingSkeleton = {
  nodes: [],
  bones: [
    {
      id: "root", role: "root", parentId: null, nodeIndex: 0,
      localTranslation: [0, 0, 0], localRotation: [0, 0, 0, 1], localScale: [1, 1, 1],
      worldMatrix: matrixAt(0, 0, 0), inverseBindMatrix: matrixAt(0, 0, 0),
    },
    {
      id: "hips", role: "hips", parentId: "root", nodeIndex: 1,
      localTranslation: [0, 1, 0], localRotation: [0, 0, 0, 1], localScale: [1, 1, 1],
      worldMatrix: matrixAt(0, 1, 0), inverseBindMatrix: matrixAt(0, -1, 0),
    },
  ],
};

describe("mergeBindPose", () => {
  it("保留旧骨骼矩阵并为新骨骼计算相对父节点平移", () => {
    const bindPose = mergeBindPose(existing, tree, geometry);
    expect(bindPose.bones[0].worldMatrix).toBe(existing.bones[0].worldMatrix);
    expect(bindPose.bones[1].inverseBindMatrix).toBe(existing.bones[1].inverseBindMatrix);

    const anchor = anchorForRole("tailBase", "tailBase", 2, geometry);
    const expected = [anchor[0] - 0, anchor[1] - 1, anchor[2] - 0];
    bindPose.bones[2].localTranslation.forEach((value, index) => {
      expect(value).toBeCloseTo(expected[index], 6);
    });
  });
});

describe("mergeWeights", () => {
  const existingWeights = {
    vertices: [
      { indices: [0, 0, 0, 0] as [number, number, number, number], weights: [1, 0, 0, 0] as [number, number, number, number], count: 1 },
      { indices: [1, 0, 0, 0] as [number, number, number, number], weights: [1, 0, 0, 0] as [number, number, number, number], count: 1 },
      { indices: [1, 0, 0, 0] as [number, number, number, number], weights: [1, 0, 0, 0] as [number, number, number, number], count: 1 },
    ],
    threshold: 0,
    fallbackCount: 0,
    trimmedCount: 0,
  };
  const generated = {
    vertices: [
      { indices: [0, 2, 0, 0] as [number, number, number, number], weights: [0.2, 0.8, 0, 0] as [number, number, number, number], count: 2 },
      { indices: [1, 2, 0, 0] as [number, number, number, number], weights: [0.4, 0.6, 0, 0] as [number, number, number, number], count: 2 },
      { indices: [1, 2, 0, 0] as [number, number, number, number], weights: [0.3, 0.7, 0, 0] as [number, number, number, number], count: 2 },
    ],
    threshold: 0.01,
    fallbackCount: 0,
    trimmedCount: 0,
  };

  it("冻结旧权重并只追加新增骨骼影响", () => {
    const result = mergeWeights(existingWeights, generated, 2);
    expect(result.changedVertices).toBe(3);
    expect(result.weights.vertices[0].indices.slice(0, result.weights.vertices[0].count)).toContain(0);

    const tail = result.weights.vertices[2];
    expect(tail.indices).toContain(2);
    const sum = tail.weights.slice(0, tail.count).reduce((total, value) => total + value, 0);
    expect(sum).toBeCloseTo(1, 6);
  });

  it("报告区分保留与新增骨骼", () => {
    const result = mergeWeights(existingWeights, generated, 2);
    const report = buildWeightMergeReport(["root", "hips"], ["tailBase", "tailTip"], result, generated);
    expect(report.preservedBones).toEqual(["root", "hips"]);
    expect(report.addedBones).toEqual(["tailBase", "tailTip"]);
    expect(report.changedVertices).toBe(3);
  });
});

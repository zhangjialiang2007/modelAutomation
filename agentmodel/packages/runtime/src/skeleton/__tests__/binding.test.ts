import { describe, expect, it } from "vitest";
import { createBindPose, identityBindCheck } from "../binding";
import { analyzeGeometry } from "../geometry";
import { composeMatrix, identityMatrix, invertMatrix, multiplyMatrices, transformPoint } from "../matrix";
import { RuleTopologyPlanner } from "../topology";
import type { SkeletonMeshInput, Vec3 } from "../types";

function expectClose(actual: number[], expected: number[], epsilon = 1e-6): void {
  expect(actual).toHaveLength(expected.length);
  actual.forEach((value, index) => expect(Math.abs(value - expected[index])).toBeLessThan(epsilon));
}

const humanoidMesh: SkeletonMeshInput = {
  name: "humanoid",
  positions: [0, 5, 0, 0, 2, 0, -2, 3, 0, 2, 3, 0, -1, -2, 0, 1, -2, 0],
  groups: [
    { name: "head", indices: [0] },
    { name: "torso", indices: [1] },
    { name: "leftArm", indices: [2] },
    { name: "rightArm", indices: [3] },
    { name: "leftLeg", indices: [4] },
    { name: "rightLeg", indices: [5] },
  ],
};

describe("matrix utilities", () => {
  it("求逆后与原矩阵相乘为单位矩阵", () => {
    const matrix = composeMatrix([1, 2, 3], [0, 0, 0, 1], [2, 3, 4]);
    const inverse = invertMatrix(matrix);
    expect(inverse).not.toBeNull();
    expectClose(multiplyMatrices(matrix, inverse!), identityMatrix());
  });

  it("逆变换可还原顶点坐标", () => {
    const matrix = composeMatrix([-3, 5, 2], [0, 0, 0, 1], [1, 1, 1]);
    const inverse = invertMatrix(matrix)!;
    const point: Vec3 = [7, -1, 4];
    expectClose(transformPoint(inverse, transformPoint(matrix, point)), point);
  });
});

describe("createBindPose", () => {
  it("为每个骨骼产生数量一致且可逆的逆绑定矩阵", async () => {
    const geometry = analyzeGeometry([humanoidMesh]);
    const plan = await new RuleTopologyPlanner().plan({ description: "人形", geometry });
    const bindPose = createBindPose(plan.tree, geometry);

    expect(bindPose.bones).toHaveLength(plan.tree.bones.length);
    bindPose.bones.forEach((bone) => {
      expect(bone.inverseBindMatrix).toHaveLength(16);
      expect(identityBindCheck(bone)).toBe(true);
      expect(bone.localRotation).toEqual([0, 0, 0, 1]);
      expect(bone.localScale).toEqual([1, 1, 1]);
    });
  });

  it("支持复用已有绑定姿态", async () => {
    const geometry = analyzeGeometry([humanoidMesh]);
    const plan = await new RuleTopologyPlanner().plan({ description: "人形", geometry });
    const original = createBindPose(plan.tree, geometry);
    const reused = createBindPose(plan.tree, geometry, { reuse: original });

    expect(reused.reused).toBe(true);
    expect(reused.bones).toEqual(original.bones);
    expect(reused.reason).toContain("复用");
  });
});

import { describe, expect, it } from "vitest";
import { buildSkeletonFromDescription, SkeletonBuildError } from "../build";
import type { SkeletonMeshInput } from "../types";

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

describe("buildSkeletonFromDescription", () => {
  it("端到端构建人形骨架并通过校验", async () => {
    const result = await buildSkeletonFromDescription({
      description: "人形",
      meshes: [humanoidMesh],
    });

    expect(result.glb).toBeDefined();
    expect(result.report.category).toBe("humanoid");
    expect(result.report.bindPose.boneCount).toBe(18);
    expect(result.report.validation.passed).toBe(true);
    expect(result.report.output.format).toBe("glb");
  });

  it("端到端构建机械臂骨架且不包含动画", async () => {
    const result = await buildSkeletonFromDescription({
      description: "机械臂",
      meshes: [mechanicalMesh],
      outputFormat: "gltf",
    });

    expect(result.gltfJson).toBeDefined();
    expect(result.bin).toBeDefined();
    expect(JSON.parse(result.gltfJson!).animations).toBeUndefined();
    expect(result.report.validation.checks.noAnimations).toBe(true);
  });

  it("语义与几何冲突时抛出带报告的失败且不返回产物", async () => {
    try {
      await buildSkeletonFromDescription({
        description: "机械臂",
        meshes: [humanoidMesh],
      });
      throw new Error("预期构建失败");
    } catch (error) {
      expect(error).toBeInstanceOf(SkeletonBuildError);
      const failure = error as SkeletonBuildError;
      expect(failure.report.validation.passed).toBe(false);
      expect(failure.report.validation.issues[0].code).toBe("TOPOLOGY_REJECTED");
    }
  });
});

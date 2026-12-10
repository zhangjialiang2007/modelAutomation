import { describe, expect, it } from "vitest";
import { analyzeGeometry } from "../geometry";
import { buildTopologyPrompt, RuleTopologyPlanner, TOPOLOGY_JSON_SCHEMA } from "../topology";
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

const planner = new RuleTopologyPlanner();

describe("RuleTopologyPlanner", () => {
  it("按人形描述生成完整层级且不含变换字段", async () => {
    const geometry = analyzeGeometry([humanoidMesh]);
    const plan = await planner.plan({ description: "人形", geometry });

    expect(plan.category).toBe("humanoid");
    expect(plan.conflicts).toHaveLength(0);
    expect(plan.tree.bones.map((bone) => bone.id)).toEqual([
      "root", "hips", "spine", "head",
      "leftClavicle", "leftUpperArm", "leftForearm", "leftHand",
      "rightClavicle", "rightUpperArm", "rightForearm", "rightHand",
      "leftThigh", "leftCalf", "leftFoot", "rightThigh", "rightCalf", "rightFoot",
    ]);
    expect(plan.tree.bones.find((bone) => bone.id === "hips")?.parentId).toBe("root");
    expect(plan.tree.bones.find((bone) => bone.id === "head")?.parentId).toBe("spine");
    expect(plan.tree.bones.find((bone) => bone.id === "leftHand")?.parentId).toBe("leftForearm");
    expect(plan.tree.bones.find((bone) => bone.id === "rightFoot")?.parentId).toBe("rightCalf");
    expect(JSON.stringify(plan.tree)).not.toMatch(/translation|rotation|scale/);
  });

  it("按机械臂描述生成基座到末端的层级", async () => {
    const geometry = analyzeGeometry([mechanicalMesh]);
    const plan = await planner.plan({ description: "机械臂", geometry });

    expect(plan.category).toBe("mechanical");
    expect(plan.tree.bones.map((bone) => bone.id)).toEqual(["base", "joint-1", "joint-2", "end"]);
    expect(plan.tree.bones[0].role).toBe("base");
    expect(plan.tree.bones[3].parentId).toBe("joint-2");
  });

  it("语义与几何冲突时返回报告且不生成骨架", async () => {
    const geometry = analyzeGeometry([humanoidMesh]);
    const plan = await planner.plan({ description: "机械臂", geometry });

    expect(plan.conflicts.length).toBeGreaterThan(0);
    expect(plan.tree.bones).toHaveLength(0);
    expect(plan.message).toContain("冲突");
  });

  it("无法识别的描述不生成骨架", async () => {
    const geometry = analyzeGeometry([{ name: "box", positions: [0, 0, 0, 1, 0, 0, 0, 1, 0] }]);
    const plan = await planner.plan({ description: "随便弄个架子", geometry });

    expect(plan.category).toBe("unknown");
    expect(plan.tree.bones).toHaveLength(0);
    expect(plan.conflicts.length).toBeGreaterThan(0);
  });
});

describe("buildTopologyPrompt", () => {
  it("注入 schema 与几何证据", () => {
    const geometry = analyzeGeometry([mechanicalMesh]);
    const prompt = buildTopologyPrompt({ description: "机械臂", geometry });

    expect(prompt).toContain(JSON.stringify(TOPOLOGY_JSON_SCHEMA));
    expect(prompt).toContain("boundingBox");
    expect(prompt).toContain("机械臂");
    expect(prompt).toContain("禁止输出 position");
  });
});

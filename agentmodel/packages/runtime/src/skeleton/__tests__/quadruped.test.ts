import { describe, expect, it } from "vitest";
import { analyzeGeometry } from "../geometry";
import { quadrupedTargetTree, pruneTreeToRoles } from "../quadruped";
import { detectCategory, RuleTopologyPlanner } from "../topology";
import type { SkeletonMeshInput } from "../types";

const catGeometry = analyzeGeometry([{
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
}]);

const mechanicalGeometry = analyzeGeometry([{
  name: "robot",
  positions: [0, 0, 0, 0, 1, 0, 0, 2, 0],
  groups: [
    { name: "link1", indices: [0] },
    { name: "axis1", indices: [1] },
    { name: "link2", indices: [2] },
  ],
} as SkeletonMeshInput]);

describe("quadruped topology", () => {
  it("猫狗四足描述不会误判为人形", () => {
    expect(detectCategory("猫，补全四肢和尾巴", catGeometry)).toBe("quadruped");
    expect(detectCategory("给猫补一根尾巴", catGeometry)).toBe("quadruped");
    expect(detectCategory("猫头", catGeometry)).toBe("quadruped");
  });

  it("目标拓扑包含完整四足父子关系", () => {
    const tree = quadrupedTargetTree();
    expect(tree.bones.map((bone) => bone.role)).toContain("frontLeft");
    expect(tree.bones.map((bone) => bone.role)).toContain("tailTip");
    const head = tree.bones.find((bone) => bone.role === "head")!;
    expect(head.parentId).toBe("neck");
    const tailTip = tree.bones.find((bone) => bone.role === "tailTip")!;
    expect(tailTip.parentId).toBe("tailBase");
  });

  it("只补尾尖时自动保留尾根祖先", () => {
    const tree = quadrupedTargetTree();
    const pruned = pruneTreeToRoles(tree, ["tailTip"]);
    expect(pruned.bones.map((bone) => bone.role)).toEqual(["tailBase", "tailTip"]);
    expect(pruned.rootId).toBe("tailBase");
  });

  it("规则规划器识别四足且机械几何冲突被拒绝", async () => {
    const planner = new RuleTopologyPlanner();
    const plan = await planner.plan({ description: "猫，补全四肢和尾巴", geometry: catGeometry });
    expect(plan.category).toBe("quadruped");
    expect(plan.tree.bones.length).toBe(12);

    const conflict = await planner.plan({ description: "猫", geometry: mechanicalGeometry });
    expect(conflict.conflicts.length).toBeGreaterThan(0);
    expect(conflict.tree.bones).toEqual([]);
  });
});

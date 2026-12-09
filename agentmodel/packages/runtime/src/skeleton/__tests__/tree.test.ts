import { describe, expect, it } from "vitest";
import { normalizeSkeletonTree } from "../tree";

describe("normalizeSkeletonTree", () => {
  it("剥离变换字段并确认根节点", () => {
    const result = normalizeSkeletonTree({
      rootId: "root",
      minBones: 2,
      maxBones: 64,
      bones: [
        {
          id: "root", name: "Root", role: "root", parentId: "ignored", expectedFunction: "根骨",
          translation: [1, 2, 3], rotation: [0, 0, 0, 1], scale: [1, 1, 1],
        },
        { id: "hips", name: "Hips", role: "hips", parentId: "root", expectedFunction: "骨盆" },
      ],
    });

    expect(result.rootId).toBe("root");
    expect(result.bones[0].parentId).toBeNull();
    expect(result.bones).toHaveLength(2);
    expect(JSON.stringify(result)).not.toMatch(/translation|rotation|scale/);
  });

  it("拒绝骨骼树成环", () => {
    expect(() => normalizeSkeletonTree({
      rootId: "root",
      bones: [
        { id: "root", name: "Root", role: "root", parentId: null, expectedFunction: "根骨" },
        { id: "a", name: "A", role: "joint", parentId: "b", expectedFunction: "关节 A" },
        { id: "b", name: "B", role: "joint", parentId: "a", expectedFunction: "关节 B" },
      ],
    })).toThrow(/环/);
  });

  it("拒绝超过可动画上限的骨骼树", () => {
    expect(() => normalizeSkeletonTree({
      rootId: "root",
      maxBones: 2,
      bones: [
        { id: "root", name: "Root", role: "root", parentId: null, expectedFunction: "根骨" },
        { id: "a", name: "A", role: "joint", parentId: "root", expectedFunction: "关节 A" },
        { id: "b", name: "B", role: "joint", parentId: "a", expectedFunction: "关节 B" },
      ],
    })).toThrow(/上限/);
  });

  it("拒绝重复骨骼 id", () => {
    expect(() => normalizeSkeletonTree({
      rootId: "root",
      bones: [
        { id: "root", name: "Root", role: "root", parentId: null, expectedFunction: "根骨" },
        { id: "root", name: "Duplicate", role: "joint", parentId: "root", expectedFunction: "重复" },
      ],
    })).toThrow(/重复/);
  });
});

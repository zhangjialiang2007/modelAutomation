import { describe, expect, it } from "vitest";
import { analyzeGeometry } from "../geometry";
import type { SkeletonMeshInput } from "../types";

function humanoidMesh(): SkeletonMeshInput {
  return {
    name: "humanoid",
    positions: [
      0, 5, 0,
      0, 2, 0,
      -2, 3, 0,
      2, 3, 0,
      -1, -2, 0,
      1, -2, 0,
    ],
    groups: [
      { name: "head", indices: [0] },
      { name: "torso", indices: [1] },
      { name: "leftArm", indices: [2] },
      { name: "rightArm", indices: [3] },
      { name: "leftLeg", indices: [4] },
      { name: "rightLeg", indices: [5] },
    ],
  };
}

function mechanicalMesh(named: boolean): SkeletonMeshInput {
  const names = named ? ["base", "link1", "axis1", "link2"] : [undefined, undefined, undefined, undefined];
  return {
    name: "robot",
    positions: [
      0, 0, 0,
      0, 1, 0,
      0, 2, 0,
      0, 3, 0,
    ],
    groups: names.map((name, index) => ({ name, indices: [index] })),
  };
}

describe("analyzeGeometry", () => {
  it("识别人形部件与语义锚点", () => {
    const analysis = analyzeGeometry([humanoidMesh()]);

    expect(analysis.parts).toHaveLength(6);
    expect(analysis.boundingBox.min[1]).toBe(-2);
    expect(analysis.boundingBox.max[1]).toBe(5);
    expect(analysis.biological.head).toBeDefined();
    expect(analysis.biological.leftArm).toBeDefined();
    expect(analysis.biological.rightLeg).toBeDefined();
    expect(analysis.sources.head).toBe("semantic");
    expect(analysis.sampleRate).toBe(1);
    expect(analysis.sampledVertices).toBe(6);
    expect(analysis.principalDirections.primary.some((value) => Number.isFinite(value))).toBe(true);
  });

  it("识别机械连杆与转轴", () => {
    const analysis = analyzeGeometry([mechanicalMesh(true)]);

    expect(analysis.parts).toHaveLength(4);
    expect(analysis.mechanical.links.length).toBeGreaterThanOrEqual(2);
    expect(analysis.mechanical.axes.length).toBeGreaterThanOrEqual(1);
    expect(analysis.sources["link-0"]).toBe("semantic");
    expect(analysis.sources["axis-0"]).toBe("semantic");
  });

  it("无语义名称时仍给出几何推断锚点", () => {
    const analysis = analyzeGeometry([mechanicalMesh(false)]);

    expect(analysis.biological.head).toBeDefined();
    expect(analysis.mechanical.links.length).toBe(4);
    expect(analysis.sources.head).toBe("geometry");
    expect(analysis.sources["link-0"]).toBe("geometry");
  });
});

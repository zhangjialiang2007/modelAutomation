import { describe, expect, it } from "vitest";
import { createBindPose } from "../binding";
import { analyzeGeometry } from "../geometry";
import { RuleTopologyPlanner } from "../topology";
import type { SkeletonMeshInput } from "../types";
import { buildWeightReport, createWeightAdapter } from "../weights";

const mechanicalMesh: SkeletonMeshInput = {
  name: "robot",
  positions: [
    0, 0, 0, 0, 1, 0, 0, 2, 0, 0, 3, 0,
    1, 0, 0, 1, 1, 0, 1, 2, 0, 1, 3, 0,
  ],
  indices: [0, 4, 1, 1, 4, 5, 1, 5, 2, 2, 5, 6, 2, 6, 3, 3, 6, 7],
  groups: [
    { name: "base", indices: [0, 4] },
    { name: "link1", indices: [1, 5] },
    { name: "axis1", indices: [2, 6] },
    { name: "link2", indices: [3, 7] },
  ],
};

async function setup() {
  const geometry = analyzeGeometry([mechanicalMesh]);
  const plan = await new RuleTopologyPlanner().plan({ description: "机械臂", geometry });
  const bindPose = createBindPose(plan.tree, geometry);
  return { geometry, plan, bindPose, input: { meshes: [mechanicalMesh], bindPose, tree: plan.tree, threshold: 0.01 } };
}

function expectNormalized(data: Awaited<ReturnType<ReturnType<typeof createWeightAdapter>["compute"]>>): void {
  expect(data.vertices).toHaveLength(8);
  data.vertices.forEach((vertex) => {
    expect(vertex.count).toBeGreaterThan(0);
    expect(vertex.count).toBeLessThanOrEqual(4);
    const sum = vertex.weights.slice(0, vertex.count).reduce((total, weight) => total + weight, 0);
    expect(Math.abs(sum - 1)).toBeLessThan(1e-6);
    vertex.weights.forEach((weight) => expect(Number.isFinite(weight)).toBe(true));
  });
}

describe("weight adapters", () => {
  it("几何距离法满足最多 4 影响且权重归一", async () => {
    const { input } = await setup();
    const data = await createWeightAdapter("distance").compute(input);

    expectNormalized(data);
    expect(data.vertices[0].indices[0]).toBe(0);
  });

  it("自动权重法满足权重约束", async () => {
    const { input } = await setup();
    const data = await createWeightAdapter("laplacian").compute(input);

    expectNormalized(data);
  });

  it("AI 权重经阈值剔除后重新归一", async () => {
    const { input } = await setup();
    const adapter = createWeightAdapter("ai", {
      predictor: async () => Array.from({ length: 8 }, () => [1, 0.5, 0.005, 0]),
    });
    const data = await adapter.compute(input);

    expectNormalized(data);
    expect(data.trimmedCount).toBe(8);
    const report = buildWeightReport(data, input.tree, "ai");
    expect(report.trimmed).toBe(8);
  });

  it("无有效权重时回退到最近骨骼并记录", async () => {
    const { input } = await setup();
    const adapter = createWeightAdapter("ai", {
      predictor: async () => Array.from({ length: 8 }, () => [0, 0, 0, 0]),
    });
    const data = await adapter.compute(input);

    expectNormalized(data);
    expect(data.fallbackCount).toBe(8);
    const report = buildWeightReport(data, input.tree, "ai");
    expect(report.fallbacks).toBe(8);
    expect(report.warnings.some((warning) => warning.includes("回退"))).toBe(true);
  });

  it("报告标记未使用骨骼", async () => {
    const { input } = await setup();
    const adapter = createWeightAdapter("ai", {
      predictor: async () => Array.from({ length: 8 }, () => [1, 0, 0, 0]),
    });
    const data = await adapter.compute(input);
    const report = buildWeightReport(data, input.tree, "ai");

    expect(report.unusedBones).toContain("joint-1");
    expect(report.warnings.some((warning) => warning.includes("未使用骨骼"))).toBe(true);
  });
});

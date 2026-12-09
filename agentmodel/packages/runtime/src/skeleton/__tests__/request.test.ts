import { describe, expect, it } from "vitest";
import { validateCompletionRequest } from "../request";
import type { ExistingSkeleton, SkeletonBuildRequest } from "../types";

const existing: ExistingSkeleton = { nodes: [], bones: [] };
const base: SkeletonBuildRequest = { description: "猫，补全四肢和尾巴", meshes: [] };

describe("validateCompletionRequest", () => {
  it("从零构建请求不需要源 glTF", () => {
    expect(validateCompletionRequest(base)).toEqual([]);
  });

  it("要求索引稳定时必须提供源 glTF", () => {
    const errors = validateCompletionRequest({ ...base, existingSkeleton: existing });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("sourceGltf");
  });

  it("显式放弃索引稳定后可继续", () => {
    const errors = validateCompletionRequest({
      ...base,
      existingSkeleton: existing,
      preserveNodeIndices: false,
    });
    expect(errors).toEqual([]);
  });

  it("提供源 GLB 后通过", () => {
    const errors = validateCompletionRequest({
      ...base,
      existingSkeleton: existing,
      sourceGltf: new Uint8Array([1, 2, 3]),
    });
    expect(errors).toEqual([]);
  });
});

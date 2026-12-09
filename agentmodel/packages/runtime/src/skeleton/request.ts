import type { SkeletonBuildRequest } from "./types";

/** 补全请求校验：只有放弃节点索引稳定时才允许不提供源 glTF。 */
export function validateCompletionRequest(request: SkeletonBuildRequest): string[] {
  if (!request.existingSkeleton) return [];
  const preserveIndices = request.preserveNodeIndices !== false;
  if (preserveIndices && !request.sourceGltf) {
    return [
      "补全模式需要源 glTF/GLB 才能保持已有节点索引不变；请提供 sourceGltf，或显式设置 preserveNodeIndices=false 放弃索引稳定约束",
    ];
  }
  return [];
}

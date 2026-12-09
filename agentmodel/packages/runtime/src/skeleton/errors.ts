import type { SkeletonBuildReport } from "./types";

/** 构建失败时携带完整报告，且不会返回半成品 glTF。 */
export class SkeletonBuildError extends Error {
  constructor(message: string, readonly report: SkeletonBuildReport) {
    super(message);
    this.name = "SkeletonBuildError";
  }
}

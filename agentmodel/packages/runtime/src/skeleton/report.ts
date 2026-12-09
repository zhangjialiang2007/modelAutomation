import type {
  BindPose,
  GeometryAnalysis,
  ModelCategory,
  OutputFormat,
  SkeletonBuildReport,
  TopologyPlan,
  ValidationReport,
  WeightReport,
} from "./types";

export interface BuildReportInput {
  category: ModelCategory;
  topology: TopologyPlan;
  geometry: GeometryAnalysis;
  bindPose: BindPose;
  weightReport: WeightReport;
  validation: ValidationReport;
  output: {
    format: OutputFormat;
    fileName?: string;
    size?: number;
    uri?: string;
  };
  completion?: SkeletonBuildReport["completion"];
}

/** 聚合各阶段结果，形成对调用方公开的结构化构建报告。 */
export function createBuildReport(input: BuildReportInput): SkeletonBuildReport {
  return {
    category: input.category,
    topologySources: input.topology.sources,
    geometry: {
      sampledVertices: input.geometry.sampledVertices,
      totalVertices: input.geometry.totalVertices,
      sampleRate: input.geometry.sampleRate,
      parts: input.geometry.parts.length,
    },
    bindPose: {
      reused: input.bindPose.reused,
      reason: input.bindPose.reason,
      boneCount: input.bindPose.bones.length,
    },
    weights: input.weightReport,
    validation: input.validation,
    output: input.output,
    completion: input.completion,
  };
}

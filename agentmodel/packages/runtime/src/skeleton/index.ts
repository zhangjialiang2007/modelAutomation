export type * from "./types";
export { analyzeGeometry } from "./geometry";
export { normalizeSkeletonTree } from "./tree";
export {
  anchorForRole,
  bindPoseDeformationMatrix,
  createBindPose,
  identityBindCheck,
} from "./binding";
export { identityMatrix, invertMatrix, multiplyMatrices, transformPoint } from "./matrix";
export {
  buildTopologyPrompt,
  detectCategory,
  LlmTopologyPlanner,
  RuleTopologyPlanner,
  TOPOLOGY_JSON_SCHEMA,
} from "./topology";
export {
  AiWeightAdapter,
  AutoWeightAdapter,
  buildWeightReport,
  createWeightAdapter,
  DistanceWeightAdapter,
} from "./weights";
export type { AiWeightPredictInput, WeightAdapterOptions } from "./weights";
export { assembleGltf } from "./gltf";
export type { AssembledGltf, AssembleGltfInput } from "./gltf";
export { createBuildReport } from "./report";
export type { BuildReportInput } from "./report";
export { validateSkeletonOutput } from "./validate";
export type { ValidateSkeletonOutputInput } from "./validate";
export { buildSkeletonFromDescription, SkeletonBuildError } from "./build";
export type { AgentRuntimeLike, BuildSkeletonOptions } from "./build";
export { roleFromNodeName, extractExistingSkeleton, readSourceDocument } from "./intake";
export { analyzeSkeletonGap } from "./gap";
export { pruneTreeToRoles, quadrupedTargetTree } from "./quadruped";
export { buildWeightMergeReport, mergeBindPose, mergeWeights } from "./merge";
export { assembleCompletionGltf } from "./assembleCompletion";
export type { AssembleCompletionInput, AssembledCompletion } from "./assembleCompletion";
export { validateCompletionOutput } from "./validateCompletion";
export type { ValidateCompletionInput } from "./validateCompletion";
export { buildCompletion } from "./buildCompletion";
export type { BuildCompletionOptions } from "./buildCompletion";
export { validateCompletionRequest } from "./request";

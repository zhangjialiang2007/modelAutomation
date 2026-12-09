export type {
  AgentConfig,
  AgentEvent,
  AgentUsage,
  ChatContent,
  ChatMessage,
  ContentPart,
  LlmConfig,
  Skill,
  SkillSummary,
  ToolCall,
} from "./types";
export { contentText } from "./types";
export { SkillRegistry } from "./skills/registry";
export { SessionStore } from "./session/store";
export { builtinTools, toolsToOpenAI } from "./tools/builtin";
export { AgentRuntime, normalizeOpenAiBaseUrl } from "./agent/loop";
export type { ChatImageInput } from "./agent/loop";
export {
  assertCaseName,
  normalizeCaseName,
  caseDir,
  createProject,
  deleteProject,
  purgeExpiredCases,
  resetModelingProgress,
  getContinueBundle,
  getImg2Status,
  detectBlockoutCameraUnlocked,
  evaluateBlockoutGeometryGate,
  BLOCKOUT_SILHOUETTE_HARD_GATE,
  inspectFactory,
  isPortOpen,
  listCases,
  readWorkflowMode,
  resolveWorkflowMode,
  setWorkflowMode,
  startEditor,
  beginCaseContinue,
  runGeometryHygiene,
  updateProjectReference,
} from "./img2thingjs/service";
export {
  addCampusUnitReferencesToDir,
  assertProjectKind,
  assertUnitId,
  listCampusUnitReferenceFilesFromDir,
  readCampusUnitsFromDir,
  readProjectKindFromDir,
  seedCampusCase,
  writeProjectKindToDir,
} from "./img2thingjs/campus";
export type {
  CampusUnit,
  CampusUnitsDoc,
  ProjectKind,
} from "./img2thingjs/campus";
export {
  EQUIPMENT_PARTS_REL,
  EQUIPMENT_MODE_REL,
  emptyEquipmentPartsDoc,
  equipmentContinuePromptBlock,
  equipmentStageLabelForPass,
  isEquipmentCase,
  isEquipmentKind,
  normalizeEquipmentSculptPassAlias,
  readEquipmentFamilyFromDir,
  readEquipmentPartsFromDir,
  writeEquipmentModeToDir,
  writeEquipmentPartsToDir,
} from "./img2thingjs/equipmentMode";
export type {
  EquipmentPartItem,
  EquipmentPartsDoc,
  EquipmentStageId,
} from "./img2thingjs/equipmentMode";
export {
  assessEquipmentScriptGate,
  assertEquipmentFamilyId,
  listEquipmentFamilies,
  resolveEquipmentFamily,
  PUMP_CENTRIFUGAL_PACK,
} from "./img2thingjs/equipmentFamilies";
export type {
  EquipmentFamilyId,
  EquipmentFamilyPack,
} from "./img2thingjs/equipmentFamilies";
export {
  afterBlenderScriptWrite,
  assertModelingBackend,
  blenderMandatorySteps,
  blenderPreviewRelUrl,
  detectBlenderExecutable,
  ensureBlenderPreviewArtifacts,
  inspectBlenderCase,
  isBlenderScriptPath,
  parseBlenderSculptPass,
  scriptUsesPrincipledBsdfByName,
  detectForeshorteningSteppedMassHeights,
  readBlenderBlockoutLikeness,
  readModelingBackendFromDir,
  runBlenderCaseBuild,
  runBlenderPaintFacade,
  scoreBlenderBlockoutLikeness,
  writeModelingBackendToDir,
} from "./img2thingjs/blender";
export type {
  BlenderBuildResult,
  BlenderInspect,
  BlenderPassId,
  ModelingBackend,
} from "./img2thingjs/blender";
export {
  assertModelingDetailLevel,
  assessHighDetailFormCraft,
  hasAroundBuildingCraft,
  countPaintTextureMarks,
  countPaintWindowMarks,
  detectWeakDetailPaint,
  hasHighDetailFormCraft,
  modelingDetailContinueBlock,
  modelingDetailPolicy,
  paintCanvasShortSide,
  readModelingDetailFromDir,
  writeModelingDetailToDir,
  MODELING_DETAIL_REL,
} from "./img2thingjs/modelingDetail";
export type {
  HighDetailFormAssessment,
  ModelingDetailLevel,
  ModelingDetailPolicy,
} from "./img2thingjs/modelingDetail";
export {
  DEFAULT_PIPELINE_STAGES,
  normalizePipelineStages,
  parsePipelineStagesFromForm,
  pipelineStagesContinueBlock,
  pipelineStagesLabel,
  readPipelineStagesFromDir,
  stageEnabled,
  writePipelineStagesToDir,
  PIPELINE_STAGES_REL,
} from "./img2thingjs/pipelineStages";
export type { PipelineStages } from "./img2thingjs/pipelineStages";
export {
  img2blenderTools,
  IMG2_BLENDER_TOOL_NAMES,
  THINGJS_ONLY_TOOL_NAMES,
} from "./img2thingjs/blenderTools";
export {
  CAD_GATE_REL,
  CAD_MANIFEST_REL,
  CAD_CLUSTERS_REL,
  CAD_SEMANTICS_REL,
  cadPreviewPng,
  continueCadExterior,
  inspectCadCase,
  isCadCase,
  readCadManifest,
  runCadPipeline,
} from "./img2thingjs/cad2blender";
export {
  CAD2BLENDER_TOOL_NAMES,
  cad2blenderTools,
} from "./img2thingjs/cad2blenderTools";
export {
  deriveCadSemanticsWithLlm,
  readCadClusters,
  readCadSemantics,
  writeCadSemantics,
} from "./img2thingjs/cadSemantics";
export {
  CAD_ANALYSIS_REL,
  deriveCadAnalysisWithLlm,
  readCadAnalysis,
  writeCadAnalysis,
} from "./img2thingjs/cadAnalysis";
export {
  USER_MODELING_PROMPT_REL,
  formatUserModelingPromptForAgent,
  readUserModelingPrompt,
  writeUserModelingPromptToDir,
} from "./img2thingjs/userPrompt";
export {
  DEFAULT_IMG2THINGJS_REL,
  IMG2_EDITOR_PUBLIC_BASE,
  editorBackendOrigin,
  publicCasePreviewUrl,
  publicEditorHome,
  resolveImg2ThingjsRoot,
} from "./img2thingjs/paths";
export type {
  CaseSummary,
  FactoryInspect,
  Img2ThingjsConfig,
  PurgeExpiredCasesResult,
  WorkflowMode,
  WorkflowModeState,
} from "./img2thingjs/service";
export {
  analyzeRooftopAntennasWithLlm,
  normalizeDevices,
  ruleFallbackDevices,
  saveRooftopAntennasDoc,
  uvToRoofLocal,
  ROOFTOP_ANTENNAS_SCHEMA,
} from "./img2thingjs/rooftopAntennas";
export type {
  RoofMeta,
  RooftopAntennaDevice,
  RooftopAntennasDoc,
} from "./img2thingjs/rooftopAntennas";
export {
  CLIENT_CAPTURE_REL,
  CLIENT_CAPTURE_SCHEMA,
  CLIENT_CAPTURE_WAIT_MS,
  CLIENT_PREVIEW_ALIVE_REL,
  ORBIT_CAPTURE_FILES,
  ORBIT_CAPTURE_VIEWS,
  completeClientCapture,
  failClientCapture,
  isClientPreviewAlive,
  loadClientCaptureRequest,
  peekPendingClientCapture,
  touchClientPreviewAlive,
} from "./img2thingjs/clientCapture";
export type {
  ClientCaptureMode,
  ClientCaptureRequest,
} from "./img2thingjs/clientCapture";
export type * from "./skeleton";
export {
  AiWeightAdapter,
  analyzeGeometry,
  analyzeSkeletonGap,
  anchorForRole,
  assembleCompletionGltf,
  assembleGltf,
  buildCompletion,
  buildSkeletonFromDescription,
  buildTopologyPrompt,
  buildWeightMergeReport,
  buildWeightReport,
  createBindPose,
  createBuildReport,
  createWeightAdapter,
  detectCategory,
  DistanceWeightAdapter,
  extractExistingSkeleton,
  identityBindCheck,
  identityMatrix,
  invertMatrix,
  LlmTopologyPlanner,
  mergeBindPose,
  mergeWeights,
  multiplyMatrices,
  normalizeSkeletonTree,
  pruneTreeToRoles,
  quadrupedTargetTree,
  readSourceDocument,
  roleFromNodeName,
  RuleTopologyPlanner,
  SkeletonBuildError,
  TOPOLOGY_JSON_SCHEMA,
  transformPoint,
  validateCompletionOutput,
  validateCompletionRequest,
  validateSkeletonOutput,
} from "./skeleton";
export type {
  AgentRuntimeLike,
  AiWeightPredictInput,
  AssembledCompletion,
  AssembledGltf,
  AssembleCompletionInput,
  AssembleGltfInput,
  BuildCompletionOptions,
  BuildReportInput,
  BuildSkeletonOptions,
  ValidateCompletionInput,
  ValidateSkeletonOutputInput,
  WeightAdapterOptions,
} from "./skeleton";

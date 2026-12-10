import { parsePrompt, parseSkeletonDescription } from './animation';
import type {
  AnimationAction,
  AnimationMode,
  AnimationPlan,
  ModelInfo,
  SkeletonPlan,
  SkeletonRole,
  SkeletonStructure,
} from './types';

const VALID_ACTIONS: AnimationAction[] = ['wave', 'walk', 'run', 'jump', 'turn', 'idle', 'stop'];
const VALID_MODES: AnimationMode[] = ['skeleton', 'node', 'transform'];
const VALID_ROLES: SkeletonRole[] = [
  'hips',
  'spine',
  'head',
  'leftClavicle',
  'rightClavicle',
  'leftUpperArm',
  'rightUpperArm',
  'leftForearm',
  'rightForearm',
  'leftHand',
  'rightHand',
  'leftThigh',
  'rightThigh',
  'leftCalf',
  'rightCalf',
  'leftFoot',
  'rightFoot',
  'leftArm',
  'rightArm',
  'leftLeg',
  'rightLeg',
];

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    window.clearTimeout(timer);
  }
}

/** 第一步：请求骨架构建计划，后端不可用时按本地规则兜底。 */
export async function requestSkeletonPlan(
  description: string,
  info: ModelInfo,
): Promise<SkeletonPlan> {
  const fallback: SkeletonPlan = {
    ...parseSkeletonDescription(description),
    source: 'local',
  };

  try {
    const response = await fetchWithTimeout(
      '/api/skeleton-plan',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ description, bones: info.bones }),
      },
      1500,
    );
    if (!response.ok) throw new Error(`HTTP ${response.status}`);

    const data = (await response.json()) as Partial<SkeletonPlan>;
    return {
      roles: Array.isArray(data.roles) ? data.roles.filter((role): role is SkeletonRole => VALID_ROLES.includes(role)) : fallback.roles,
      boneKeywords: Array.isArray(data.boneKeywords) ? data.boneKeywords : fallback.boneKeywords,
      constraints: data.constraints ?? fallback.constraints,
      bindPose: data.bindPose === 'A' ? 'A' : data.bindPose === 'T' ? 'T' : fallback.bindPose,
      message: data.message ?? fallback.message,
      source: 'remote',
    };
  } catch {
    return fallback;
  }
}

/** 第二步：请求动画计划，携带第一步产出的骨架结构摘要。 */
export async function requestAnimationPlan(
  prompt: string,
  info: ModelInfo,
  structure?: SkeletonStructure,
): Promise<AnimationPlan> {
  const fallback: AnimationPlan = {
    ...parsePrompt(prompt),
    structureVersion: structure?.version,
    source: 'local',
  };

  try {
    const response = await fetchWithTimeout(
      '/api/animation-plan',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt,
          bones: info.bones,
          clips: info.clips,
          nodes: info.nodes,
          boneDetails: info.boneDetails,
          skins: info.skins,
          animations: info.animations,
          structure,
        }),
      },
      1500,
    );
    if (!response.ok) throw new Error(`HTTP ${response.status}`);

    const data = (await response.json()) as Partial<AnimationPlan>;
    return {
      ...fallback,
      ...(data.action && VALID_ACTIONS.includes(data.action) ? { action: data.action } : {}),
      ...(data.mode && VALID_MODES.includes(data.mode) ? { mode: data.mode } : {}),
      ...(typeof data.duration === 'number' ? { duration: data.duration } : {}),
      ...(typeof data.loop === 'boolean' ? { loop: data.loop } : {}),
      ...(typeof data.speed === 'number' ? { speed: data.speed } : {}),
      ...(Array.isArray(data.boneKeywords) ? { boneKeywords: data.boneKeywords } : {}),
      ...(Array.isArray(data.nodeKeywords) ? { nodeKeywords: data.nodeKeywords } : {}),
      ...(data.message ? { message: data.message } : {}),
      structureVersion: structure?.version,
      source: 'remote',
    };
  } catch {
    return fallback;
  }
}

export interface SkeletonBuildMeshPayload {
  name: string;
  positions: number[];
  groups?: Array<{ name?: string; indices: number[] }>;
  indices?: number[];
}

export interface SkeletonBuildResultPayload {
  glb: Uint8Array;
  report: Record<string, unknown>;
  message: string;
}

export interface SkeletonCompletionPayload {
  sourceGltfBase64?: string;
  existingSkeleton?: Record<string, unknown>;
  preserveNodeIndices?: boolean;
}

/** 可选验证入口：把当前模型几何与已有骨架交给正式构建接口并取回 GLB。 */
export async function requestSkeletonBuild(
  description: string,
  meshes: SkeletonBuildMeshPayload[],
  completion?: SkeletonCompletionPayload,
): Promise<SkeletonBuildResultPayload> {
  const response = await fetchWithTimeout(
    '/api/skeleton-build',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        description,
        meshes,
        strategy: 'distance',
        outputFormat: 'glb',
        ...completion,
      }),
    },
    120000,
  );
  if (!response.ok) throw new Error(`骨骼构建接口失败：HTTP ${response.status}`);

  const data = (await response.json()) as { glb_base64: string; report: Record<string, unknown>; message?: string };
  const binary = atob(data.glb_base64);
  const glb = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) glb[index] = binary.charCodeAt(index);
  return { glb, report: data.report, message: data.message ?? '骨骼构建完成' };
}

export async function checkBackend(): Promise<boolean> {
  try {
    const response = await fetchWithTimeout('/api/health', {}, 1200);
    return response.ok;
  } catch {
    return false;
  }
}

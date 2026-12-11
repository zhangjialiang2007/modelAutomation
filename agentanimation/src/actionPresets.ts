import * as THREE from 'three';
import { createGeneratedClip, type ClipContext } from './animation';
import { roleForBone } from './boneRoles';
import {
  createDefaultTuning,
  type ActionPreset,
  type AnimationChannel,
  type AnimationPlan,
  type AnimationTransformType,
  type AnimationTuning,
  type PresetApplyResult,
  type SkeletonRole,
  type SkeletonStructure,
} from './types';

/** 首期内置的人形动作预设。 */
export const ACTION_PRESETS: ActionPreset[] = [
  {
    id: 'idle',
    label: '站立',
    action: 'idle',
    duration: 4,
    loop: true,
    description: '轻微呼吸与重心摆动，适合作为默认站立循环。',
  },
  {
    id: 'walk',
    label: '走路',
    action: 'walk',
    duration: 2,
    loop: true,
    description: '四肢交替摆动，左右腿反相，可作为位移动画的基础。',
  },
  {
    id: 'run',
    label: '跑步',
    action: 'run',
    duration: 1.2,
    loop: true,
    description: '更大步幅与更高频率的奔跑循环。',
  },
  {
    id: 'wave',
    label: '挥手',
    action: 'wave',
    duration: 2,
    loop: false,
    description: '单侧手臂反复摆动，可在参数中切换左右手。',
  },
  {
    id: 'jump',
    label: '跳跃',
    action: 'jump',
    duration: 1.2,
    loop: false,
    description: '根骨骼上下位移的单次跳跃。',
  },
  {
    id: 'turn',
    label: '转身',
    action: 'turn',
    duration: 1.5,
    loop: false,
    description: '根节点绕 Y 轴旋转一周的转身动作。',
  },
];

export function presetById(id: string): ActionPreset | undefined {
  return ACTION_PRESETS.find((preset) => preset.id === id);
}

const WALK_ROLES: SkeletonRole[] = ['leftThigh', 'rightThigh', 'leftCalf', 'rightCalf'];
const ARM_ROLES: SkeletonRole[] = [
  'leftUpperArm',
  'rightUpperArm',
  'leftArm',
  'rightArm',
  'leftForearm',
  'rightForearm',
];

/** 有些骨架用旧版 leftArm/rightArm 角色，这里做兼容判断。 */
function missingRoles(preset: ActionPreset, structure: SkeletonStructure): string[] {
  const roles = new Set(structure.roles);
  if (preset.action === 'wave') {
    return ARM_ROLES.some((role) => roles.has(role)) ? [] : ['手臂'];
  }
  if (preset.action === 'walk' || preset.action === 'run') {
    return WALK_ROLES.filter((role) => !roles.has(role));
  }
  if (preset.action === 'idle') {
    return (['hips', 'spine'] as SkeletonRole[]).filter((role) => !roles.has(role));
  }
  return [];
}

function transformTypeOf(propertyName: string): AnimationTransformType {
  if (propertyName === 'position') return 'translation';
  if (propertyName === 'scale') return 'scale';
  return 'rotation';
}

/** 把 THREE.AnimationClip 的轨道转换成可编辑的动画通道。 */
export function channelsFromGeneratedClip(
  clip: THREE.AnimationClip,
  context: ClipContext,
): AnimationChannel[] {
  const boneByUuid = new Map(context.bones.map((bone) => [bone.uuid, bone]));
  const channels: AnimationChannel[] = [];
  const seen = new Set<string>();

  for (const track of clip.tracks) {
    const parsed = THREE.PropertyBinding.parseTrackName(track.name);
    const nodeId = parsed.nodeName;
    if (!nodeId) continue;
    const transformType = transformTypeOf(parsed.propertyName);
    const key = `${nodeId}:${transformType}`;
    if (seen.has(key)) continue;
    seen.add(key);

    const stride = transformType === 'rotation' ? 4 : 3;
    const times = Array.from(track.times);
    const values = Array.from(track.values);
    if (!times.length || values.length < times.length * stride) continue;

    const bone = boneByUuid.get(nodeId);
    const role = bone ? roleForBone(bone.name) : null;
    const nodeName = bone?.name
      ?? (nodeId === context.root.uuid ? context.root.name || '根节点' : '(节点)');

    channels.push({
      nodeId,
      nodeName,
      ...(role ? { role } : {}),
      transformType,
      keyframes: times.map((time, index) => ({
        time,
        value: values.slice(index * stride, (index + 1) * stride),
        easing: 'linear',
      })),
    });
  }
  return channels;
}

export interface PresetContext {
  clipContext: ClipContext;
  structure: SkeletonStructure;
  tuning?: AnimationTuning;
  /** 覆盖预设默认时长。 */
  duration?: number;
  /** 覆盖预设默认循环设置。 */
  loop?: boolean;
}

/**
 * 按人形角色映射生成预设动作的关键帧通道草稿。
 * 复用 animation.ts 的程序化波形，产物是可继续编辑的通道数据。
 */
export function buildPresetChannels(
  preset: ActionPreset,
  context: PresetContext,
): PresetApplyResult {
  const tuning = context.tuning ?? createDefaultTuning();
  const missing = missingRoles(preset, context.structure);
  const warnings: string[] = [];
  if (missing.length) {
    const names = missing.every((role) => role === '手臂') ? '手臂骨骼' : missing.join('、');
    warnings.push(`当前骨架缺少 ${names}，预设「${preset.label}」已降级套用`);
  }

  const plan: AnimationPlan = {
    action: preset.action,
    mode: 'skeleton',
    duration: context.duration ?? preset.duration,
    loop: context.loop ?? preset.loop,
    speed: 1,
    boneKeywords: [],
  };
  const generated = createGeneratedClip(plan, context.clipContext, tuning);
  if (!generated || !generated.tracks.length) {
    warnings.push(`预设「${preset.label}」未匹配到可用骨骼`);
    return { channels: [], warnings };
  }

  return { channels: channelsFromGeneratedClip(generated, context.clipContext), warnings };
}

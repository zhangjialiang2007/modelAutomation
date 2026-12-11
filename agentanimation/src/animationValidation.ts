import * as THREE from 'three';
import { evaluateChannel } from './animationModel';
import type {
  AnimationChannel,
  AnimationClipData,
  ValidationIssue,
  ValidationReport,
} from './types';

export interface WeightScan {
  meshes: number;
  vertices: number;
  /** 权重和偏离 1 的顶点数。 */
  badSum: number;
  /** 关节索引越界的顶点数。 */
  badIndex: number;
  maxJointIndex: number;
  maxJoints: number;
}

export interface ValidationContext {
  clips: AnimationClipData[];
  /** 模型包围盒最长边，用于根位移阈值。 */
  modelSize: number;
  /** 骨骼 uuid → 绑定姿态四元数。 */
  boneRest: Map<string, [number, number, number, number]>;
  weights?: WeightScan | null;
}

const FRAME_SAMPLES = 12;
const RAD_TO_DEG = 180 / Math.PI;

function isRootChannel(channel: AnimationChannel): boolean {
  if (channel.transformType !== 'translation') return false;
  if (channel.role === 'hips') return true;
  return /hips|root|骨盆|根/i.test(channel.nodeName);
}

function distance(a: number[], b: number[]): number {
  const dx = (a[0] ?? 0) - (b[0] ?? 0);
  const dy = (a[1] ?? 0) - (b[1] ?? 0);
  const dz = (a[2] ?? 0) - (b[2] ?? 0);
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

function validateRootMotion(
  clip: AnimationClipData,
  modelSize: number,
  issues: ValidationIssue[],
): void {
  const size = Math.max(0.001, modelSize);
  for (const channel of clip.channels.filter(isRootChannel)) {
    const keys = channel.keyframes;
    if (keys.length < 2) continue;

    if (clip.loop) {
      const gap = distance(keys[0].value, keys[keys.length - 1].value);
      if (gap > size * 0.02) {
        issues.push({
          severity: 'warning',
          code: 'root-motion-loop',
          message: `循环片段「${clip.name}」根骨骼首尾位移相差 ${gap.toFixed(3)}，可能出现跳变`,
          clipId: clip.id,
          clipName: clip.name,
          nodeName: channel.nodeName,
        });
      }
    }

    let maxDistance = 0;
    for (const key of keys) maxDistance = Math.max(maxDistance, distance(keys[0].value, key.value));
    if (maxDistance > size * 1.2) {
      issues.push({
        severity: 'warning',
        code: 'root-motion-range',
        message: `片段「${clip.name}」根骨骼位移 ${maxDistance.toFixed(3)}，相对角色尺寸 ${size.toFixed(3)} 偏大`,
        clipId: clip.id,
        clipName: clip.name,
        nodeName: channel.nodeName,
      });
    }
  }
}

function validatePose(
  clip: AnimationClipData,
  boneRest: Map<string, [number, number, number, number]>,
  issues: ValidationIssue[],
): void {
  const reported = new Set<string>();
  for (let frame = 0; frame <= FRAME_SAMPLES; frame += 1) {
    const time = (clip.duration * frame) / FRAME_SAMPLES;
    for (const channel of clip.channels) {
      if (channel.transformType === 'rotation') {
        const rest = boneRest.get(channel.nodeId);
        if (!rest) continue;
        const value = evaluateChannel(channel, time);
        if (!value) continue;
        const current = new THREE.Quaternion(value[0], value[1], value[2], value[3]).normalize();
        const base = new THREE.Quaternion(rest[0], rest[1], rest[2], rest[3]).normalize();
        const angle = current.angleTo(base) * RAD_TO_DEG;
        if (angle > 150 && !reported.has(`${channel.nodeId}:rot`)) {
          reported.add(`${channel.nodeId}:rot`);
          issues.push({
            severity: 'warning',
            code: 'pose-rotation',
            message: `「${channel.nodeName}」旋转 ${angle.toFixed(0)}°，可能出现姿势扭曲`,
            clipId: clip.id,
            clipName: clip.name,
            nodeName: channel.nodeName,
            frame,
          });
        }
      } else if (channel.transformType === 'scale') {
        const value = evaluateChannel(channel, time);
        if (!value) continue;
        const stretch = Math.max(...value.map((item) => Math.abs(item)));
        const squash = Math.min(...value.map((item) => Math.abs(item)));
        if ((stretch > 2.5 || squash < 0.4) && !reported.has(`${channel.nodeId}:scale`)) {
          reported.add(`${channel.nodeId}:scale`);
          issues.push({
            severity: 'warning',
            code: 'pose-scale',
            message: `「${channel.nodeName}」缩放 ${squash.toFixed(2)}~${stretch.toFixed(2)}，拉伸异常`,
            clipId: clip.id,
            clipName: clip.name,
            nodeName: channel.nodeName,
            frame,
          });
        }
      }
    }
  }
}

function validateNames(clips: AnimationClipData[], issues: ValidationIssue[]): void {
  const counts = new Map<string, number>();
  for (const clip of clips) {
    const name = clip.name.trim();
    if (!name) {
      issues.push({
        severity: 'error',
        code: 'name-empty',
        message: '存在未命名的动画片段，导出前必须命名',
        clipId: clip.id,
        clipName: clip.name,
      });
      continue;
    }
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  for (const [name, count] of counts) {
    if (count > 1) {
      const clip = clips.find((item) => item.name.trim() === name);
      issues.push({
        severity: 'warning',
        code: 'name-duplicate',
        message: `动画名称「${name}」重复 ${count} 次，程序切换播放时可能混淆`,
        clipId: clip?.id ?? '',
        clipName: name,
      });
    }
  }
}

function validateWeights(scan: WeightScan | null | undefined, issues: ValidationIssue[]): void {
  if (!scan) return;
  if (scan.badSum > 0) {
    issues.push({
      severity: 'error',
      code: 'weight-sum',
      message: `${scan.badSum}/${scan.vertices} 个顶点权重和不等于 1，蒙皮会崩溃`,
      clipId: '',
      clipName: '(蒙皮)',
    });
  }
  if (scan.badIndex > 0) {
    issues.push({
      severity: 'error',
      code: 'weight-index',
      message: `${scan.badIndex} 个顶点关节索引越界（骨骼数 ${scan.maxJoints}）`,
      clipId: '',
      clipName: '(蒙皮)',
    });
  }
}

/** 校验全部片段：根运动、姿势、权重与命名。无 error 即允许导出。 */
export function validateClips(context: ValidationContext): ValidationReport {
  const issues: ValidationIssue[] = [];
  for (const clip of context.clips) {
    validateRootMotion(clip, context.modelSize, issues);
    validatePose(clip, context.boneRest, issues);
  }
  validateNames(context.clips, issues);
  validateWeights(context.weights, issues);
  return {
    issues,
    ready: !issues.some((issue) => issue.severity === 'error'),
  };
}

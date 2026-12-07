import * as THREE from 'three';
import type { AnimationAction, AnimationPlan } from './types';

export const ACTION_LABELS: Record<AnimationAction, string> = {
  wave: '挥手',
  walk: '行走',
  run: '跑步',
  jump: '跳跃',
  turn: '转身',
  idle: '待机',
  stop: '停止',
};

function detectAction(text: string): AnimationAction {
  if (/停止|暂停|reset|stop/i.test(text)) return 'stop';
  if (/跑|奔|run|sprint/i.test(text)) return 'run';
  if (/走|步行|walk/i.test(text)) return 'walk';
  if (/挥手|招手|摆手|wave/i.test(text)) return 'wave';
  if (/跳|jump|hop/i.test(text)) return 'jump';
  if (/转身|旋转|转一圈|turn|rotate/i.test(text)) return 'turn';
  return 'idle';
}

function keywordsFor(action: AnimationAction): string[] {
  switch (action) {
    case 'wave':
      return ['arm', 'hand', 'shoulder', '臂', '手', '肩'];
    case 'walk':
    case 'run':
      return ['leg', 'thigh', 'calf', 'foot', 'arm', '腿', '脚', '臂'];
    case 'jump':
      return ['leg', 'foot', 'root', '腿', '脚'];
    case 'turn':
      return ['root', 'spine', '躯干'];
    default:
      return [];
  }
}

export function parsePrompt(prompt: string): AnimationPlan {
  const text = prompt.trim().toLowerCase();
  const action = detectAction(text);

  const durationMatch = text.match(/(\d+(?:\.\d+)?)\s*(?:秒|s\b)/);
  const duration = Math.min(30, Math.max(0.5, durationMatch ? Number(durationMatch[1]) : 4));

  const speedMatch = text.match(/(\d+(?:\.\d+)?)\s*倍/);
  let speed = speedMatch ? Number(speedMatch[1]) : 1;
  if (/很快|飞快|快一点|快些|fast|quick/i.test(text)) speed = Math.max(speed, 1.5);
  if (/很慢|慢一点|慢些|slow/i.test(text)) speed = Math.min(speed, 0.6);

  const loop = /循环|一直|重复|loop|repeat/i.test(text) || action === 'walk' || action === 'run';

  return {
    action,
    duration,
    loop,
    speed,
    boneKeywords: keywordsFor(action),
    message: `已识别动作：${ACTION_LABELS[action]}`,
  };
}

function sanitizeNodeName(name: string): string {
  return name.replace(/[\[\]\.:/]/g, '_');
}

function quaternionValues(x: number, y: number, z: number): number[] {
  const quaternion = new THREE.Quaternion().setFromEuler(new THREE.Euler(x, y, z, 'XYZ'));
  return [quaternion.x, quaternion.y, quaternion.z, quaternion.w];
}

function makeTimes(duration: number): number[] {
  const segments = 16;
  return Array.from({ length: segments + 1 }, (_, index) => (duration * index) / segments);
}

/**
 * 根据动画计划生成 Three.js 动画片段。
 * 骨骼名称匹配失败时退化为根节点动画，保证任意模型都能看到反馈。
 */
export function createGeneratedClip(
  plan: AnimationPlan,
  root: THREE.Object3D,
  bones: THREE.Bone[],
): THREE.AnimationClip | null {
  if (plan.action === 'stop') return null;

  const times = makeTimes(plan.duration);
  const tracks: THREE.KeyframeTrack[] = [];
  const usedNames = new Set<string>();

  const addTrack = (track: THREE.KeyframeTrack): void => {
    if (usedNames.has(track.name)) return;
    usedNames.add(track.name);
    tracks.push(track);
  };

  // 不同模型骨骼轴向差异较大，因此使用小幅度旋转降低穿模概率。
  const addBoneRotation = (bone: THREE.Bone, getRotation: (t: number) => number[]): void => {
    const values = times.flatMap((time) => getRotation(time));
    addTrack(new THREE.QuaternionKeyframeTrack(`${sanitizeNodeName(bone.name)}.quaternion`, times, values));
  };

  const rootName = sanitizeNodeName(root.name || 'AgentAnimationRoot');
  const addRootRotation = (getRotation: (t: number) => number[]): void => {
    const values = times.flatMap((time) => getRotation(time));
    addTrack(new THREE.QuaternionKeyframeTrack(`${rootName}.quaternion`, times, values));
  };

  const addRootPosition = (getPosition: (t: number) => number[]): void => {
    const values = times.flatMap((time) => getPosition(time));
    addTrack(new THREE.VectorKeyframeTrack(`${rootName}.position`, times, values));
  };

  const progress = (time: number): number => time / plan.duration;

  switch (plan.action) {
    case 'wave': {
      const arm =
        bones.find((bone) => /arm|shoulder|upperarm|臂|肩/i.test(bone.name)) ??
        bones.find((bone) => /hand|手/i.test(bone.name));
      if (arm) {
        addBoneRotation(arm, (time) =>
          quaternionValues(0, 0, Math.sin(progress(time) * Math.PI * 4) * 0.5),
        );
      } else {
        addRootRotation((time) =>
          quaternionValues(0, Math.sin(progress(time) * Math.PI * 4) * 0.12, 0),
        );
      }
      break;
    }
    case 'walk':
    case 'run': {
      const amplitude = plan.action === 'run' ? 0.55 : 0.35;
      const frequency = Math.PI * (plan.action === 'run' ? 6 : 4);
      const legBones = bones
        .filter((bone) => /leg|thigh|calf|foot|腿|脚/i.test(bone.name))
        .slice(0, 4);
      const armBones = bones
        .filter((bone) => /arm|shoulder|臂|肩/i.test(bone.name))
        .slice(0, 4);

      legBones.forEach((bone, index) => {
        addBoneRotation(bone, (time) =>
          quaternionValues(Math.sin(progress(time) * frequency + index * Math.PI) * amplitude, 0, 0),
        );
      });
      armBones.forEach((bone, index) => {
        addBoneRotation(bone, (time) =>
          quaternionValues(-Math.sin(progress(time) * frequency + index * Math.PI) * amplitude * 0.7, 0, 0),
        );
      });

      if (tracks.length === 0) {
        addRootPosition((time) => [
          root.position.x,
          root.position.y + Math.abs(Math.sin(progress(time) * frequency)) * 0.06,
          root.position.z,
        ]);
      }
      break;
    }
    case 'jump': {
      addRootPosition((time) => [
        root.position.x,
        root.position.y + Math.sin(progress(time) * Math.PI) * 0.7,
        root.position.z,
      ]);
      break;
    }
    case 'turn': {
      addRootRotation((time) => quaternionValues(0, progress(time) * Math.PI * 2, 0));
      break;
    }
    case 'idle': {
      addRootRotation((time) => quaternionValues(0, Math.sin(progress(time) * Math.PI * 2) * 0.05, 0));
      break;
    }
  }

  if (tracks.length === 0) return null;
  return new THREE.AnimationClip(`nl-${plan.action}`, plan.duration, tracks);
}

import * as THREE from 'three';
import type {
  AnimationChannel,
  AnimationClipData,
  AnimationTransformType,
  Keyframe,
  KeyframeEasing,
  SkeletonRole,
} from './types';

const TIME_EPSILON = 1e-4;

export interface ChannelTarget {
  nodeId: string;
  nodeName: string;
  role?: SkeletonRole;
  transformType: AnimationTransformType;
}

let clipCounter = 0;

/** 新建一个空片段。 */
export function createClip(name: string, duration = 4, loop = true): AnimationClipData {
  clipCounter += 1;
  return {
    id: `clip-${Date.now()}-${clipCounter}`,
    name,
    duration,
    loop,
    channels: [],
  };
}

/** 复制片段并赋予新 id，避免片段之间共享引用。 */
export function cloneClip(clip: AnimationClipData, name = clip.name): AnimationClipData {
  clipCounter += 1;
  return {
    id: `clip-${Date.now()}-${clipCounter}`,
    name,
    duration: clip.duration,
    loop: clip.loop,
    channels: clip.channels.map((channel) => ({
      ...channel,
      keyframes: channel.keyframes.map((key) => ({ ...key, value: [...key.value] })),
    })),
  };
}

export function findChannel(
  clip: AnimationClipData,
  nodeId: string,
  transformType: AnimationTransformType,
): AnimationChannel | undefined {
  return clip.channels.find(
    (channel) => channel.nodeId === nodeId && channel.transformType === transformType,
  );
}

function sortKeyframes(keyframes: Keyframe[]): Keyframe[] {
  return [...keyframes].sort((a, b) => a.time - b.time);
}

/** 同帧覆盖：插入或替换目标通道上的关键帧，返回新片段。 */
export function upsertKeyframe(
  clip: AnimationClipData,
  target: ChannelTarget,
  keyframe: Keyframe,
): AnimationClipData {
  const channels = clip.channels.map((channel) => ({ ...channel, keyframes: [...channel.keyframes] }));
  let channel = channels.find(
    (item) => item.nodeId === target.nodeId && item.transformType === target.transformType,
  );
  if (!channel) {
    channel = {
      nodeId: target.nodeId,
      nodeName: target.nodeName,
      ...(target.role ? { role: target.role } : {}),
      transformType: target.transformType,
      keyframes: [],
    };
    channels.push(channel);
  }
  const time = Math.max(0, Math.min(clip.duration, keyframe.time));
  const next: Keyframe = { time, value: [...keyframe.value], easing: keyframe.easing };
  channel.keyframes = sortKeyframes(
    channel.keyframes.filter((item) => Math.abs(item.time - time) > TIME_EPSILON).concat(next),
  );
  return { ...clip, channels };
}

/** 删除目标通道上指定时间的关键帧。 */
export function removeKeyframe(
  clip: AnimationClipData,
  nodeId: string,
  transformType: AnimationTransformType,
  time: number,
): AnimationClipData {
  const channels = clip.channels
    .map((channel) => {
      if (channel.nodeId !== nodeId || channel.transformType !== transformType) return channel;
      return {
        ...channel,
        keyframes: channel.keyframes.filter((item) => Math.abs(item.time - time) > TIME_EPSILON),
      };
    })
    .filter((channel) => channel.keyframes.length > 0);
  return { ...clip, channels };
}

export function removeChannel(
  clip: AnimationClipData,
  nodeId: string,
  transformType: AnimationTransformType,
): AnimationClipData {
  return {
    ...clip,
    channels: clip.channels.filter(
      (channel) => !(channel.nodeId === nodeId && channel.transformType === transformType),
    ),
  };
}

/** 修改片段时长，关键帧时间保持在 [0, duration] 内（超出部分被裁剪）。 */
export function setClipDuration(clip: AnimationClipData, duration: number): AnimationClipData {
  const nextDuration = Math.max(0.1, duration);
  return {
    ...clip,
    duration: nextDuration,
    channels: clip.channels
      .map((channel) => ({
        ...channel,
        keyframes: channel.keyframes
          .filter((key) => key.time <= nextDuration + TIME_EPSILON)
          .map((key) => ({ ...key, time: Math.min(key.time, nextDuration) })),
      }))
      .filter((channel) => channel.keyframes.length > 0),
  };
}

/** 片段内所有关键帧的最大时间，用于提示超出时长的关键帧。 */
export function maxKeyframeTime(clip: AnimationClipData): number {
  let max = 0;
  for (const channel of clip.channels) {
    for (const key of channel.keyframes) max = Math.max(max, key.time);
  }
  return max;
}

function ease(value: number, easing: KeyframeEasing): number {
  if (easing !== 'easeInOut') return value;
  return value * value * (3 - 2 * value);
}

function lerpValues(a: number[], b: number[], ratio: number): number[] {
  return a.map((value, index) => value + ((b[index] ?? value) - value) * ratio);
}

function slerpValues(a: number[], b: number[], ratio: number): number[] {
  const qa = new THREE.Quaternion(a[0], a[1], a[2], a[3]).normalize();
  const qb = new THREE.Quaternion(b[0], b[1], b[2], b[3]).normalize();
  qa.slerp(qb, ratio);
  return qa.toArray();
}

function interpolate(
  from: Keyframe,
  to: Keyframe,
  time: number,
  isRotation: boolean,
): number[] {
  const span = to.time - from.time;
  const raw = span <= 0 ? 1 : (time - from.time) / span;
  const ratio = ease(Math.max(0, Math.min(1, raw)), from.easing);
  return isRotation ? slerpValues(from.value, to.value, ratio) : lerpValues(from.value, to.value, ratio);
}

/** 在任意时间求值单个通道；无关键帧返回 null。 */
export function evaluateChannel(channel: AnimationChannel, time: number): number[] | null {
  const keys = channel.keyframes;
  if (!keys.length) return null;
  if (keys.length === 1) return [...keys[0].value];
  if (time <= keys[0].time) return [...keys[0].value];
  if (time >= keys[keys.length - 1].time) return [...keys[keys.length - 1].value];

  for (let index = 0; index < keys.length - 1; index += 1) {
    const from = keys[index];
    const to = keys[index + 1];
    if (time >= from.time && time <= to.time) {
      return interpolate(from, to, time, channel.transformType === 'rotation');
    }
  }
  return [...keys[keys.length - 1].value];
}

export interface ChannelSample {
  nodeId: string;
  nodeName: string;
  role?: SkeletonRole;
  transformType: AnimationTransformType;
  value: number[];
}

/** 对片段在指定时间求值，返回所有通道的当前值。 */
export function evaluateClipAtTime(clip: AnimationClipData, time: number): ChannelSample[] {
  const clamped = Math.max(0, Math.min(clip.duration, time));
  const samples: ChannelSample[] = [];
  for (const channel of clip.channels) {
    const value = evaluateChannel(channel, clamped);
    if (!value) continue;
    samples.push({
      nodeId: channel.nodeId,
      nodeName: channel.nodeName,
      ...(channel.role ? { role: channel.role } : {}),
      transformType: channel.transformType,
      value,
    });
  }
  return samples;
}

/** 按固定帧率采样通道，供导出时烘焙缓动曲线使用。 */
export function sampleChannel(
  channel: AnimationChannel,
  duration: number,
  fps: number,
): Array<{ time: number; value: number[] }> {
  const frames = Math.max(1, Math.ceil(duration * fps));
  const result: Array<{ time: number; value: number[] }> = [];
  for (let frame = 0; frame <= frames; frame += 1) {
    const time = Math.min(duration, frame / fps);
    const value = evaluateChannel(channel, time);
    if (value) result.push({ time, value });
  }
  return result;
}

/** 通道是否含缓动曲线；含缓动时导出需烘焙。 */
export function channelHasEasing(channel: AnimationChannel): boolean {
  return channel.keyframes.some((key) => key.easing !== 'linear');
}

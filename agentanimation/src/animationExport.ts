import * as THREE from 'three';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { channelHasEasing, sampleChannel } from './animationModel';
import type { AnimationChannel, AnimationClipData } from './types';

export const EXPORT_FPS = 30;

interface BakePoint {
  time: number;
  value: number[];
}

/** 取通道的采样点：含缓动的通道按帧率烘焙，其余保留原始关键帧。 */
function pointsFor(channel: AnimationChannel, duration: number): BakePoint[] {
  if (channelHasEasing(channel)) {
    return sampleChannel(channel, duration, EXPORT_FPS);
  }
  return channel.keyframes.map((key) => ({ time: key.time, value: [...key.value] }));
}

/** 把编辑器的通道数据转换成 THREE.AnimationClip，供 GLTFExporter 使用。 */
export function clipDataToThree(clip: AnimationClipData): THREE.AnimationClip {
  const tracks: THREE.KeyframeTrack[] = [];
  for (const channel of clip.channels) {
    const points = pointsFor(channel, clip.duration);
    if (!points.length) continue;
    const times = points.map((point) => point.time);
    const values = points.flatMap((point) => point.value);

    if (channel.transformType === 'rotation') {
      // 归一化四元数，避免插值漂移被导出器拒绝。
      const normalized: number[] = [];
      for (let index = 0; index < values.length; index += 4) {
        const q = new THREE.Quaternion(
          values[index],
          values[index + 1],
          values[index + 2],
          values[index + 3],
        ).normalize();
        normalized.push(q.x, q.y, q.z, q.w);
      }
      tracks.push(
        new THREE.QuaternionKeyframeTrack(`${channel.nodeId}.quaternion`, times, normalized),
      );
    } else if (channel.transformType === 'translation') {
      tracks.push(new THREE.VectorKeyframeTrack(`${channel.nodeId}.position`, times, values));
    } else {
      tracks.push(new THREE.VectorKeyframeTrack(`${channel.nodeId}.scale`, times, values));
    }
  }
  return new THREE.AnimationClip(clip.name, clip.duration, tracks);
}

export interface ExportOptions {
  binary: boolean;
}

/** 导出模型与全部片段为 .glb（binary=true）或内嵌 .gltf（binary=false）。 */
export async function exportModelWithClips(
  root: THREE.Object3D,
  clips: AnimationClipData[],
  options: ExportOptions,
): Promise<ArrayBuffer | string> {
  const animations = clips.map((clip) => clipDataToThree(clip));
  const exporter = new GLTFExporter();
  return new Promise<ArrayBuffer | string>((resolve, reject) => {
    exporter.parse(
      root,
      (output) => {
        if (options.binary) {
          resolve(output as ArrayBuffer);
        } else if (typeof output === 'string') {
          resolve(output);
        } else {
          resolve(JSON.stringify(output));
        }
      },
      (error) => reject(error instanceof Error ? error : new Error('导出失败')),
      { binary: options.binary, onlyVisible: false, animations, embedImages: true },
    );
  });
}

export interface AnimationReadback {
  animations: Array<{
    name: string;
    duration: number;
    channels: Array<{ target: string; path: string; times: number[] }>;
  }>;
  boneCount: number;
  hasSkin: boolean;
}

/** 用 GLTFLoader 回读导出的数据，核对动画数量、通道目标与采样器时间序列。 */
export async function readbackAnimations(data: ArrayBuffer | string): Promise<AnimationReadback> {
  const loader = new GLTFLoader();
  const gltf = await new Promise<{ scene: THREE.Group; animations: THREE.AnimationClip[] }>(
    (resolve, reject) => {
      loader.parse(data, '', (result) => resolve(result), reject);
    },
  );
  let boneCount = 0;
  let hasSkin = false;
  gltf.scene.traverse((object) => {
    if ((object as THREE.Bone).isBone) boneCount += 1;
    if ((object as THREE.SkinnedMesh).isSkinnedMesh) hasSkin = true;
  });

  return {
    boneCount,
    hasSkin,
    animations: gltf.animations.map((clip) => ({
      name: clip.name,
      duration: clip.duration,
      channels: clip.tracks.map((track) => {
        const parsed = THREE.PropertyBinding.parseTrackName(track.name);
        return {
          target: parsed.nodeName ?? '(根节点)',
          path: parsed.propertyName,
          times: Array.from(track.times),
        };
      }),
    })),
  };
}

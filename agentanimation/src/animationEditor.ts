import {
  cloneClip,
  createClip,
  removeKeyframe,
  setClipDuration,
  upsertKeyframe,
  type ChannelTarget,
} from './animationModel';
import {
  createDefaultTuning,
  type AnimationChannel,
  type AnimationClipData,
  type AnimationTransformType,
  type AnimationTuning,
  type Keyframe,
  type KeyframeEasing,
  type ValidationReport,
} from './types';

export interface AnimationEditorState {
  clips: AnimationClipData[];
  currentClipId: string | null;
  playhead: number;
  selectedTargetId: string | null;
  selectedTransform: AnimationTransformType;
  tuning: AnimationTuning;
  presetId: string | null;
  warnings: string[];
  validation: ValidationReport | null;
  dirty: boolean;
}

type Listener = (state: AnimationEditorState) => void;

function createInitialState(): AnimationEditorState {
  const idle = createClip('idle', 4, true);
  const walk = createClip('walk', 2, true);
  const run = createClip('run', 1.2, true);
  const jump = createClip('jump', 1.2, false);
  return {
    clips: [idle, walk, run, jump],
    currentClipId: idle.id,
    playhead: 0,
    selectedTargetId: null,
    selectedTransform: 'rotation',
    tuning: createDefaultTuning(),
    presetId: null,
    warnings: [],
    validation: null,
    dirty: false,
  };
}

/** 模块级动画编辑 store：跨 Tab 切换保留片段、播放头与选中状态。 */
class AnimationEditorStore {
  private state: AnimationEditorState = createInitialState();
  private listeners = new Set<Listener>();

  getState(): AnimationEditorState {
    return this.state;
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private commit(patch: Partial<AnimationEditorState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener(this.state);
  }

  getCurrentClip(): AnimationClipData | null {
    return this.state.clips.find((clip) => clip.id === this.state.currentClipId) ?? null;
  }

  setCurrentClip(clipId: string): void {
    if (!this.state.clips.some((clip) => clip.id === clipId)) return;
    this.commit({ currentClipId: clipId, playhead: 0, dirty: true });
  }

  setPlayhead(time: number): void {
    this.commit({ playhead: Math.max(0, time) });
  }

  setSelectedTarget(targetId: string | null): void {
    this.commit({ selectedTargetId: targetId });
  }

  setSelectedTransform(transformType: AnimationTransformType): void {
    this.commit({ selectedTransform: transformType });
  }

  setTuning(patch: Partial<AnimationTuning>): void {
    this.commit({ tuning: { ...this.state.tuning, ...patch } });
  }

  setPresetId(presetId: string | null): void {
    this.commit({ presetId });
  }

  setWarnings(warnings: string[]): void {
    this.commit({ warnings });
  }

  setValidation(validation: ValidationReport | null): void {
    this.commit({ validation });
  }

  addClip(name = '新片段'): AnimationClipData {
    const clip = createClip(name, 2, true);
    this.commit({
      clips: [...this.state.clips, clip],
      currentClipId: clip.id,
      playhead: 0,
      dirty: true,
    });
    return clip;
  }

  duplicateCurrentClip(): AnimationClipData | null {
    const current = this.getCurrentClip();
    if (!current) return null;
    const copy = cloneClip(current, `${current.name} 副本`);
    this.commit({
      clips: [...this.state.clips, copy],
      currentClipId: copy.id,
      playhead: 0,
      dirty: true,
    });
    return copy;
  }

  renameClip(clipId: string, name: string): void {
    this.commit({
      clips: this.state.clips.map((clip) =>
        clip.id === clipId ? { ...clip, name } : clip,
      ),
      dirty: true,
    });
  }

  setClipDuration(clipId: string, duration: number): void {
    this.commit({
      clips: this.state.clips.map((clip) =>
        clip.id === clipId ? setClipDuration(clip, duration) : clip,
      ),
      playhead: Math.min(this.state.playhead, duration),
      dirty: true,
    });
  }

  setClipLoop(clipId: string, loop: boolean): void {
    this.commit({
      clips: this.state.clips.map((clip) => (clip.id === clipId ? { ...clip, loop } : clip)),
      dirty: true,
    });
  }

  removeClip(clipId: string): void {
    if (this.state.clips.length <= 1) return;
    const clips = this.state.clips.filter((clip) => clip.id !== clipId);
    const currentClipId =
      this.state.currentClipId === clipId ? clips[0].id : this.state.currentClipId;
    this.commit({ clips, currentClipId, playhead: 0, dirty: true });
  }

  /** 替换当前片段的关键帧通道（预设套用）。 */
  replaceChannels(clipId: string, channels: AnimationChannel[]): void {
    this.commit({
      clips: this.state.clips.map((clip) =>
        clip.id === clipId ? { ...clip, channels: channels.map(cloneChannel) } : clip,
      ),
      dirty: true,
    });
  }

  insertKeyframe(
    target: ChannelTarget,
    time: number,
    value: number[],
    easing: KeyframeEasing = 'linear',
  ): boolean {
    const current = this.getCurrentClip();
    if (!current || !this.state.selectedTargetId) return false;
    const keyframe: Keyframe = { time, value: [...value], easing };
    const next = upsertKeyframe(current, target, keyframe);
    this.commit({
      clips: this.state.clips.map((clip) => (clip.id === current.id ? next : clip)),
      dirty: true,
    });
    return true;
  }

  deleteKeyframe(nodeId: string, transformType: AnimationTransformType, time: number): void {
    const current = this.getCurrentClip();
    if (!current) return;
    const next = removeKeyframe(current, nodeId, transformType, time);
    this.commit({
      clips: this.state.clips.map((clip) => (clip.id === current.id ? next : clip)),
      dirty: true,
    });
  }
}

function cloneChannel(channel: AnimationChannel): AnimationChannel {
  return {
    ...channel,
    keyframes: channel.keyframes.map((key) => ({ ...key, value: [...key.value] })),
  };
}

export const animationEditor = new AnimationEditorStore();

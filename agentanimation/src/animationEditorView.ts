import { ACTION_PRESETS, buildPresetChannels, channelsFromGeneratedClip, presetById } from './actionPresets';
import { ACTION_LABELS, createGeneratedClip } from './animation';
import { animationEditor } from './animationEditor';
import { validateClips } from './animationValidation';
import { requestAnimationPlan } from './api';
import type {
  ActionPreset,
  AnimationClipData,
  AnimationTarget,
  AnimationTransformType,
  KeyframeEasing,
  ValidationReport,
} from './types';
import type { ModelViewer } from './viewer';

interface Hooks {
  setStatus: (message: string, isError?: boolean) => void;
}

function query<T extends HTMLElement>(selector: string): T {
  const element = document.querySelector<T>(selector);
  if (!element) throw new Error(`缺少页面元素：${selector}`);
  return element;
}

const el = {
  presetGrid: query<HTMLDivElement>('#presetGrid'),
  presetState: query('#presetState'),
  presetAmplitude: query<HTMLInputElement>('#presetAmplitude'),
  presetLift: query<HTMLInputElement>('#presetLift'),
  presetArmSide: query<HTMLSelectElement>('#presetArmSide'),
  presetDuration: query<HTMLInputElement>('#presetDuration'),
  presetLoop: query<HTMLInputElement>('#presetLoop'),
  presetHint: query('#presetHint'),
  applyPresetBtn: query<HTMLButtonElement>('#applyPresetBtn'),
  quickGenerateBtn: query<HTMLButtonElement>('#quickGenerateBtn'),

  clipState: query('#clipState'),
  clipListEditor: query<HTMLDivElement>('#clipListEditor'),
  addClipBtn: query<HTMLButtonElement>('#addClipBtn'),
  duplicateClipBtn: query<HTMLButtonElement>('#duplicateClipBtn'),
  removeClipBtn: query<HTMLButtonElement>('#removeClipBtn'),
  clipNameInput: query<HTMLInputElement>('#clipNameInput'),
  clipDurationInput: query<HTMLInputElement>('#clipDurationInput'),
  clipLoopInput: query<HTMLInputElement>('#clipLoopInput'),

  timelineState: query('#timelineState'),
  timelineTrack: query<HTMLDivElement>('#timelineTrack'),
  timelineRuler: query<HTMLDivElement>('#timelineRuler'),
  timelinePlayhead: query<HTMLDivElement>('#timelinePlayhead'),
  timelineKeys: query<HTMLDivElement>('#timelineKeys'),
  frameInput: query<HTMLInputElement>('#frameInput'),
  timeInput: query<HTMLInputElement>('#timeInput'),
  targetSelect: query<HTMLSelectElement>('#targetSelect'),
  transformSelect: query<HTMLSelectElement>('#transformSelect'),
  easingSelect: query<HTMLSelectElement>('#easingSelect'),
  insertKeyBtn: query<HTMLButtonElement>('#insertKeyBtn'),
  deleteKeyBtn: query<HTMLButtonElement>('#deleteKeyBtn'),
  keyframeHint: query('#keyframeHint'),

  validationState: query('#validationState'),
  issueList: query<HTMLUListElement>('#issueList'),
  validateBtn: query<HTMLButtonElement>('#validateBtn'),

  exportFormatSelect: query<HTMLSelectElement>('#exportFormatSelect'),
  exportBtn: query<HTMLButtonElement>('#animationSaveBtn'),
  readbackBtn: query<HTMLButtonElement>('#readbackBtn'),
  saveHint: query('#animationSaveHint'),
};

let viewerRef: ModelViewer | null = null;
let hooks: Hooks = { setStatus: () => undefined };
let dragging = false;
let exporting = false;
let lastExport: ArrayBuffer | string | null = null;

function notify(message: string, isError = false): void {
  hooks.setStatus(message, isError);
}

function currentClip(): AnimationClipData | null {
  return animationEditor.getCurrentClip();
}

function targetList(): AnimationTarget[] {
  return viewerRef?.getAnimationTargets() ?? [];
}

function selectedTarget(): AnimationTarget | undefined {
  const id = animationEditor.getState().selectedTargetId;
  return targetList().find((target) => target.id === id);
}

function formatTime(value: number): string {
  return Number.isInteger(value) ? `${value}` : value.toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
}

function applyPreview(): void {
  const clip = currentClip();
  if (!clip || !viewerRef?.getStructure()) return;
  viewerRef.applyClipAtTime(clip, animationEditor.getState().playhead);
}

/** 套用预设/生成草稿后直接播放片段，否则定格在 0 帧看起来像没变化。 */
function playCurrentClip(): void {
  const clip = currentClip();
  if (!clip || !viewerRef) return;
  if (!viewerRef.playClipData(clip)) applyPreview();
}

function renderPresets(): void {
  const state = animationEditor.getState();
  if (!el.presetGrid.dataset.ready) {
    el.presetGrid.innerHTML = '';
    for (const preset of ACTION_PRESETS) {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'preset-card';
      card.dataset.preset = preset.id;
      card.innerHTML = `<strong>${preset.label}</strong><span>${preset.description}</span>`;
      card.addEventListener('click', () => {
        animationEditor.setPresetId(preset.id);
        el.presetDuration.value = String(preset.duration);
        el.presetLoop.checked = preset.loop;
        el.presetState.textContent = `已选择 · ${preset.label}`;
        // 同步到「生成动画」表单输入框，否则空描述会让构建按钮点击后无动作
        const descriptionInput = query<HTMLTextAreaElement>('#animationInput');
        descriptionInput.value = `${preset.label} ${preset.duration} 秒`;
        descriptionInput.dispatchEvent(new Event('input', { bubbles: true }));
        renderPresets();
      });
      el.presetGrid.append(card);
    }
    el.presetGrid.dataset.ready = '1';
  }
  for (const card of Array.from(el.presetGrid.querySelectorAll<HTMLButtonElement>('.preset-card'))) {
    card.classList.toggle('active', card.dataset.preset === state.presetId);
  }
  if (state.warnings.length) {
    el.presetHint.textContent = state.warnings.join('；');
  }
}

function renderClips(): void {
  const state = animationEditor.getState();
  el.clipState.textContent = `${state.clips.length} 片段`;
  el.clipListEditor.innerHTML = '';
  for (const clip of state.clips) {
    const item = document.createElement('button');
    item.type = 'button';
    item.className = `clip-item${clip.id === state.currentClipId ? ' active' : ''}`;
    item.innerHTML = `<span>${clip.name || '(未命名)'}</span><small>${clip.duration.toFixed(2)}s · ${clip.channels.length} 通道</small>`;
    item.addEventListener('click', () => {
      animationEditor.setCurrentClip(clip.id);
    });
    el.clipListEditor.append(item);
  }

  const clip = currentClip();
  el.clipNameInput.value = clip?.name ?? '';
  el.clipDurationInput.value = clip ? String(clip.duration) : '';
  el.clipLoopInput.checked = clip?.loop ?? false;
  el.removeClipBtn.disabled = state.clips.length <= 1;
  el.duplicateClipBtn.disabled = !clip;
}

function renderTargets(): void {
  const state = animationEditor.getState();
  const targets = targetList();
  el.targetSelect.innerHTML = targets.length
    ? ''
    : '<option value="">当前没有可选目标</option>';
  for (const target of targets) {
    const option = document.createElement('option');
    option.value = target.id;
    option.textContent = `${target.name}${target.isBone ? ' · 骨骼' : ' · 节点'}`;
    el.targetSelect.append(option);
  }
  const exists = targets.some((target) => target.id === state.selectedTargetId);
  if (!exists) {
    const firstBone = targets.find((target) => target.isBone) ?? targets[0];
    const nextId = firstBone?.id ?? null;
    if (nextId !== state.selectedTargetId) animationEditor.setSelectedTarget(nextId);
  } else {
    el.targetSelect.value = state.selectedTargetId ?? '';
  }
  el.transformSelect.value = state.selectedTransform;
}

function renderTimeline(): void {
  const clip = currentClip();
  const duration = clip?.duration ?? 1;
  const playhead = Math.min(animationEditor.getState().playhead, duration);
  el.timelineState.textContent = clip ? `${clip.duration.toFixed(2)}s · ${clip.channels.length} 通道` : '无片段';
  el.timelinePlayhead.style.left = `${(playhead / duration) * 100}%`;

  el.timelineRuler.innerHTML = '';
  const step = duration <= 2 ? 0.25 : duration <= 4 ? 0.5 : 1;
  const count = Math.floor(duration / step + 1e-6);
  for (let index = 0; index <= count; index += 1) {
    const time = index * step;
    const left = (time / duration) * 100;
    const tick = document.createElement('div');
    tick.className = 'tick';
    tick.style.left = `${left}%`;
    el.timelineRuler.append(tick);
    const label = document.createElement('span');
    label.className = 'tick-label';
    label.style.left = `${left}%`;
    label.textContent = formatTime(time);
    el.timelineRuler.append(label);
  }

  el.timelineKeys.innerHTML = '';
  if (clip) {
    const selectedId = animationEditor.getState().selectedTargetId;
    const times = new Set<number>();
    for (const channel of clip.channels) {
      if (selectedId && channel.nodeId !== selectedId) continue;
      for (const key of channel.keyframes) times.add(Number(key.time.toFixed(4)));
    }
    for (const time of Array.from(times).sort((a, b) => a - b)) {
      const dot = document.createElement('div');
      dot.className = 'keyframe-dot';
      dot.style.left = `${(time / duration) * 100}%`;
      el.timelineKeys.append(dot);
    }
  }

  el.frameInput.value = String(Math.round(playhead * 30));
  el.timeInput.value = playhead.toFixed(2);
}

function renderValidation(report: ValidationReport | null): void {
  if (!report) {
    el.validationState.textContent = '未校验';
    return;
  }
  const errors = report.issues.filter((issue) => issue.severity === 'error').length;
  const warnings = report.issues.filter((issue) => issue.severity === 'warning').length;
  el.validationState.textContent = report.ready
    ? warnings
      ? `${warnings} 警告`
      : '通过'
    : `${errors} 错误`;
  el.issueList.innerHTML = report.issues.length
    ? report.issues
        .map((issue) => `<li class="issue-item ${issue.severity}">${issue.message}</li>`)
        .join('')
    : '<li class="issue-item pass">全部检查通过，可以导出</li>';
}

function renderGating(): void {
  const state = animationEditor.getState();
  const ready = Boolean(viewerRef?.getStructure());
  const clip = currentClip();
  el.applyPresetBtn.disabled = !ready;
  el.quickGenerateBtn.disabled = !ready;
  el.insertKeyBtn.disabled = !ready || !state.selectedTargetId || !clip;
  el.deleteKeyBtn.disabled = !ready || !state.selectedTargetId || !clip;
  el.validateBtn.disabled = !ready || !state.clips.length;
  el.exportBtn.disabled = !ready || !state.clips.length || exporting;
  el.readbackBtn.disabled = !lastExport || exporting;
  el.addClipBtn.disabled = !ready;
  el.duplicateClipBtn.disabled = !ready || !clip;
  el.removeClipBtn.disabled = !ready || state.clips.length <= 1;
  el.saveHint.textContent = ready
    ? '导出前会自动运行校验；error 会阻断，warning 需确认。'
    : '请先接收骨架页结果或载入带骨架的模型。';
  if (!state.selectedTargetId) {
    el.keyframeHint.textContent = '先在目标下拉框选择骨骼。';
  } else {
    const target = selectedTarget();
    el.keyframeHint.textContent = `当前目标：${target?.name ?? '—'} · 通道 ${state.selectedTransform}`;
  }
}

function renderAll(): void {
  renderPresets();
  renderClips();
  renderTargets();
  renderTimeline();
  renderValidation(animationEditor.getState().validation);
  renderGating();
}

function timeFromEvent(event: PointerEvent): number {
  const clip = currentClip();
  const duration = clip?.duration ?? 1;
  const rect = el.timelineTrack.getBoundingClientRect();
  if (!rect.width) return 0;
  const ratio = (event.clientX - rect.left) / rect.width;
  return Math.max(0, Math.min(1, ratio)) * duration;
}

function scrubTo(time: number): void {
  animationEditor.setPlayhead(time);
  applyPreview();
  renderTimeline();
}

function readTransformValue(targetId: string, transformType: AnimationTransformType): number[] | null {
  const current = viewerRef?.getLocalTransform(targetId);
  if (!current) return null;
  if (transformType === 'translation') return [...current.position];
  if (transformType === 'scale') return [...current.scale];
  return [...current.quaternion];
}

function applyPreset(preset: ActionPreset, duration?: number): void {
  const viewer = viewerRef;
  if (!viewer) return;
  const structure = viewer.getStructure();
  const clipContext = viewer.getClipContext();
  if (!structure || !clipContext) {
    notify('请先完成骨架构建', true);
    return;
  }
  const state = animationEditor.getState();
  const tuning = {
    ...state.tuning,
    amplitude: Number(el.presetAmplitude.value) || 1,
    armSide: el.presetArmSide.value as 'auto' | 'left' | 'right',
    lift: (Number(el.presetLift.value) || 0) * (Math.PI / 180),
  };
  const targetDuration = duration ?? (Number(el.presetDuration.value) || preset.duration);
  const result = buildPresetChannels(preset, {
    clipContext,
    structure,
    tuning,
    duration: targetDuration,
    loop: el.presetLoop.checked,
  });
  if (!result.channels.length) {
    notify(result.warnings[0] ?? `预设「${preset.label}」未生成关键帧`, true);
    return;
  }
  let clip = currentClip();
  if (!clip) clip = animationEditor.addClip(preset.label);
  animationEditor.setClipDuration(clip.id, targetDuration);
  animationEditor.replaceChannels(clip.id, result.channels);
  animationEditor.setClipLoop(clip.id, el.presetLoop.checked);
  animationEditor.setTuning(tuning);
  animationEditor.setPresetId(preset.id);
  animationEditor.setWarnings(result.warnings);
  el.presetState.textContent = `已套用 · ${preset.label}`;
  playCurrentClip();
  notify(
    result.warnings.length
      ? `已套用「${preset.label}」：${result.warnings.join('；')}`
      : `已套用预设「${preset.label}」，可继续在时间线微调`,
    result.warnings.length > 0,
  );
}

const PRESET_KEYWORDS: Record<string, string[]> = {
  idle: ['站立', '待机', 'idle', '呼吸'],
  walk: ['走路', '行走', 'walk'],
  run: ['跑步', '奔跑', 'run'],
  wave: ['挥手', '招手', 'wave'],
  jump: ['跳跃', 'jump'],
  turn: ['转身', '旋转', 'turn'],
};

function matchPreset(text: string): ActionPreset | null {
  const lower = text.toLowerCase();
  for (const preset of ACTION_PRESETS) {
    const keywords = PRESET_KEYWORDS[preset.id] ?? [];
    if (keywords.some((keyword) => lower.includes(keyword.toLowerCase()))) return preset;
  }
  return null;
}

function durationFromText(text: string): number | undefined {
  const match = text.match(/(\d+(?:\.\d+)?)\s*(?:秒|s\b)/i);
  return match ? Number(match[1]) : undefined;
}

async function quickGenerate(): Promise<void> {
  const viewer = viewerRef;
  if (!viewer) return;
  const state = animationEditor.getState();
  const structure = viewer.getStructure();
  const clipContext = viewer.getClipContext();
  const info = viewer.getInfo();
  if (!structure || !clipContext || !info) {
    notify('请先完成骨架构建', true);
    return;
  }
  const text = query<HTMLTextAreaElement>('#animationInput').value.trim();
  if (!text) {
    notify('请输入动作描述', true);
    return;
  }
  const preset = matchPreset(text);
  if (preset) {
    applyPreset(preset, durationFromText(text) ?? preset.duration);
    return;
  }
  const plan = await requestAnimationPlan(text, info, structure);
  plan.structureVersion = structure.version;
  const generated = createGeneratedClip(plan, clipContext, state.tuning);
  if (!generated) {
    notify('描述未匹配到任何预设或骨骼', true);
    return;
  }
  const channels = channelsFromGeneratedClip(generated, clipContext);
  let clip = currentClip();
  if (!clip) clip = animationEditor.addClip(ACTION_LABELS[plan.action]);
  animationEditor.setClipDuration(clip.id, plan.duration);
  animationEditor.replaceChannels(clip.id, channels);
  animationEditor.setClipLoop(clip.id, plan.loop);
  animationEditor.setWarnings(['未命中内置预设，已回退通用程序化规则']);
  playCurrentClip();
  notify(`未命中预设，已回退通用规则生成「${ACTION_LABELS[plan.action]}」草稿`);
}

function validateAll(): ValidationReport {
  const viewer = viewerRef;
  const state = animationEditor.getState();
  const report = validateClips({
    clips: state.clips,
    modelSize: viewer?.getModelSize() ?? 1,
    boneRest: viewer?.getBoneRestQuaternions() ?? new Map(),
    weights: viewer?.getWeightScan() ?? null,
  });
  animationEditor.setValidation(report);
  renderValidation(report);
  return report;
}

async function handleExport(): Promise<void> {
  const viewer = viewerRef;
  if (!viewer) return;
  const report = validateAll();
  if (!report.ready) {
    notify('校验未通过，已阻断导出', true);
    return;
  }
  if (report.issues.some((issue) => issue.severity === 'warning')) {
    if (!window.confirm('存在校验警告，仍要导出吗？')) return;
  }
  exporting = true;
  renderGating();
  try {
    const state = animationEditor.getState();
    const binary = el.exportFormatSelect.value !== 'gltf';
    const data = await viewer.exportClips(state.clips, binary);
    lastExport = data;
    const extension = binary ? 'glb' : 'gltf';
    const mime = binary ? 'model/gltf-binary' : 'model/gltf+json';
    const name = currentClip()?.name ?? 'animation';
    const url = URL.createObjectURL(new Blob([data], { type: mime }));
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `${name}.${extension}`;
    anchor.click();
    URL.revokeObjectURL(url);
    notify(`已导出 ${name}.${extension}（${state.clips.length} 段动画）`);
  } finally {
    exporting = false;
    renderGating();
  }
}

async function handleReadback(): Promise<void> {
  if (!viewerRef || !lastExport) return;
  const readback = await viewerRef.readback(lastExport);
  const summary = readback.animations
    .map((clip) => `${clip.name}(${clip.channels.length}通道)`)
    .join('、');
  notify(
    `回读：${readback.animations.length} 段动画，${readback.boneCount} 骨骼，蒙皮：${readback.hasSkin ? '是' : '否'}${summary ? `；${summary}` : ''}`,
  );
}

function bindEvents(): void {
  el.applyPresetBtn.addEventListener('click', () => {
    const preset = presetById(animationEditor.getState().presetId ?? '') ?? ACTION_PRESETS[0];
    applyPreset(preset);
  });
  el.quickGenerateBtn.addEventListener('click', () => {
    void quickGenerate().catch((error) => notify(error instanceof Error ? error.message : '生成失败', true));
  });

  el.addClipBtn.addEventListener('click', () => {
    const clip = animationEditor.addClip(`clip${animationEditor.getState().clips.length + 1}`);
    notify(`已新建片段「${clip.name}」`);
  });
  el.duplicateClipBtn.addEventListener('click', () => {
    const copy = animationEditor.duplicateCurrentClip();
    if (copy) notify(`已复制为「${copy.name}」`);
  });
  el.removeClipBtn.addEventListener('click', () => {
    const clip = currentClip();
    if (!clip) return;
    animationEditor.removeClip(clip.id);
    notify(`已删除片段「${clip.name}」`);
  });
  el.clipNameInput.addEventListener('change', () => {
    const clip = currentClip();
    if (!clip) return;
    animationEditor.renameClip(clip.id, el.clipNameInput.value.trim());
  });
  el.clipDurationInput.addEventListener('change', () => {
    const clip = currentClip();
    if (!clip) return;
    animationEditor.setClipDuration(clip.id, Number(el.clipDurationInput.value) || clip.duration);
    applyPreview();
  });
  el.clipLoopInput.addEventListener('change', () => {
    const clip = currentClip();
    if (clip) animationEditor.setClipLoop(clip.id, el.clipLoopInput.checked);
  });

  el.targetSelect.addEventListener('change', () => {
    animationEditor.setSelectedTarget(el.targetSelect.value || null);
    renderTimeline();
  });
  el.transformSelect.addEventListener('change', () => {
    animationEditor.setSelectedTransform(el.transformSelect.value as AnimationTransformType);
    renderTimeline();
    renderGating();
  });
  el.easingSelect.addEventListener('change', () => undefined);

  el.timeInput.addEventListener('change', () => {
    scrubTo(Number(el.timeInput.value) || 0);
  });
  el.frameInput.addEventListener('change', () => {
    const clip = currentClip();
    scrubTo(Math.min(clip?.duration ?? 0, (Number(el.frameInput.value) || 0) / 30));
  });

  el.timelineTrack.addEventListener('pointerdown', (event) => {
    dragging = true;
    el.timelineTrack.setPointerCapture(event.pointerId);
    scrubTo(timeFromEvent(event));
  });
  el.timelineTrack.addEventListener('pointermove', (event) => {
    if (dragging) scrubTo(timeFromEvent(event));
  });
  el.timelineTrack.addEventListener('pointerup', (event) => {
    dragging = false;
    el.timelineTrack.releasePointerCapture(event.pointerId);
  });

  el.insertKeyBtn.addEventListener('click', () => {
    const state = animationEditor.getState();
    const target = selectedTarget();
    const clip = currentClip();
    if (!target || !clip) {
      notify('请先选择一个骨骼目标', true);
      return;
    }
    const transformType = state.selectedTransform;
    const value = readTransformValue(target.id, transformType);
    if (!value) {
      notify('读取骨骼姿态失败', true);
      return;
    }
    animationEditor.insertKeyframe(
      {
        nodeId: target.id,
        nodeName: target.name,
        ...(target.role ? { role: target.role } : {}),
        transformType,
      },
      state.playhead,
      value,
      el.easingSelect.value as KeyframeEasing,
    );
    notify(`已在 ${state.playhead.toFixed(2)}s 为「${target.name}」插入关键帧`);
  });

  el.deleteKeyBtn.addEventListener('click', () => {
    const state = animationEditor.getState();
    const target = selectedTarget();
    if (!target) {
      notify('请先选择一个骨骼目标', true);
      return;
    }
    animationEditor.deleteKeyframe(target.id, state.selectedTransform, state.playhead);
    notify(`已删除「${target.name}」在 ${state.playhead.toFixed(2)}s 的关键帧`);
  });

  el.validateBtn.addEventListener('click', () => {
    const report = validateAll();
    notify(report.ready ? '校验通过' : '校验发现错误，导出会被阻断', !report.ready);
  });
  el.exportBtn.addEventListener('click', () => {
    void handleExport().catch((error) => notify(error instanceof Error ? error.message : '导出失败', true));
  });
  el.readbackBtn.addEventListener('click', () => {
    void handleReadback().catch((error) => notify(error instanceof Error ? error.message : '回读失败', true));
  });
}

/** 初始化动画编辑器视图；模型载入后调用 refreshAnimationEditor 同步目标。 */
export function initAnimationEditorView(viewer: ModelViewer, viewHooks: Hooks): void {
  viewerRef = viewer;
  hooks = viewHooks;
  animationEditor.subscribe(() => renderAll());
  bindEvents();
  renderAll();
}

/** 模型载入/切换后刷新可编辑目标与时间线。 */
export function refreshAnimationEditor(): void {
  renderAll();
  applyPreview();
}

/** 复位导出状态（切换模型时调用）。 */
export function resetAnimationEditorExport(): void {
  lastExport = null;
  renderGating();
}

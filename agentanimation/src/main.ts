import './styles.css';
import { checkBackend, requestAnimationPlan, requestSkeletonBuild, requestSkeletonPlan } from './api';
import {
  ACTION_LABELS,
  applyFeedback,
  describeRoles,
  isActionRequest,
} from './animation';
import {
  createDefaultTuning,
  HUMANOID_SKELETON_ROLES,
  type AnimationPlan,
  type AnimationStageResult,
  type AnimationTuning,
  type ModelInfo,
  type SkeletonPlan,
  type SkeletonStructure,
} from './types';
import { ModelViewer } from './viewer';
import {
  initAnimationEditorView,
  refreshAnimationEditor,
  resetAnimationEditorExport,
} from './animationEditorView';

type TabName = 'skeleton' | 'animation';

/** 追加 ?skeletonValidation=0 可关闭骨架页的正式接口验证按钮。 */
const ENABLE_SKELETON_BUILD_VALIDATION =
  new URLSearchParams(window.location.search).get('skeletonValidation') !== '0';

function query<T extends HTMLElement>(selector: string): T {
  const element = document.querySelector<T>(selector);
  if (!element) throw new Error(`缺少页面元素：${selector}`);
  return element;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>'"]/g, (character) => {
    const entities: Record<string, string> = {
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      "'": '&#39;',
      '"': '&quot;',
    };
    return entities[character] ?? character;
  });
}

interface TabElements {
  modelState: HTMLElement;
  fileInput: HTMLInputElement;
  dropZone: HTMLElement;
  panel: HTMLElement;
  saveState: HTMLElement;
  saveBtn: HTMLButtonElement;
  saveHint: HTMLElement;
  form: HTMLFormElement;
  input: HTMLTextAreaElement;
  actionBtn: HTMLButtonElement;
  resetBtn: HTMLButtonElement;
  state: HTMLElement;
  status: HTMLElement;
  progress: HTMLElement;
  progressStep: HTMLElement;
  progressPercent: HTMLElement;
  progressFill: HTMLElement;
}

const skeletonElements: TabElements & {
  verifyBtn: HTMLButtonElement;
  poseSelect: HTMLSelectElement;
} = {
  modelState: query('#skeletonModelState'),
  fileInput: query<HTMLInputElement>('#skeletonFileInput'),
  dropZone: query('#skeletonDropZone'),
  panel: query('#skeletonPanel'),
  saveState: query('#skeletonSaveState'),
  saveBtn: query<HTMLButtonElement>('#skeletonSaveBtn'),
  saveHint: query('#skeletonSaveHint'),
  form: query<HTMLFormElement>('#skeletonForm'),
  input: query<HTMLTextAreaElement>('#skeletonInput'),
  poseSelect: query<HTMLSelectElement>('#skeletonPoseSelect'),
  actionBtn: query<HTMLButtonElement>('#skeletonBtn'),
  resetBtn: query<HTMLButtonElement>('#resetStructureBtn'),
  verifyBtn: query<HTMLButtonElement>('#verifyBuildBtn'),
  state: query('#structureState'),
  status: query('#structureStatus'),
  progress: query('#skeletonProgress'),
  progressStep: query('#skeletonProgressStep'),
  progressPercent: query('#skeletonProgressPercent'),
  progressFill: query('#skeletonProgressFill'),
};

const animationElements: TabElements & {
  useSkeletonResultBtn: HTMLButtonElement;
  nodeTargetSelect: HTMLSelectElement;
} = {
  modelState: query('#animationModelState'),
  fileInput: query<HTMLInputElement>('#animationFileInput'),
  dropZone: query('#animationDropZone'),
  panel: query('#animationPanel'),
  saveState: query('#animationSaveState'),
  saveBtn: query<HTMLButtonElement>('#animationSaveBtn'),
  saveHint: query('#animationSaveHint'),
  form: query<HTMLFormElement>('#animationForm'),
  input: query<HTMLTextAreaElement>('#animationInput'),
  actionBtn: query<HTMLButtonElement>('#animationBtn'),
  resetBtn: query<HTMLButtonElement>('#resetTuningBtn'),
  useSkeletonResultBtn: query<HTMLButtonElement>('#useSkeletonResultBtn'),
  nodeTargetSelect: query<HTMLSelectElement>('#nodeTargetSelect'),
  state: query('#animationState'),
  status: query('#animationStatus'),
  progress: query('#animationProgress'),
  progressStep: query('#animationProgressStep'),
  progressPercent: query('#animationProgressPercent'),
  progressFill: query('#animationProgressFill'),
};

const elements: Record<TabName, TabElements> = {
  skeleton: skeletonElements,
  animation: animationElements,
};

const viewport = query('#viewport');
const viewportHint = query('#viewportHint');
const statusText = query('#statusText');
const backendStatus = query('#backendStatus');
const startBtn = query<HTMLButtonElement>('#startBtn');
const pauseBtn = query<HTMLButtonElement>('#pauseBtn');
const stopBtn = query<HTMLButtonElement>('#stopBtn');
const resetBtn = query<HTMLButtonElement>('#resetBtn');
const tabButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('.tab'));
const modelName = query('#modelName');
const boneCount = query('#boneCount');
const nodeCount = query('#nodeCount');
const skinCount = query('#skinCount');
const nodeList = query('#nodeList');
const boneList = query('#boneList');
const skinList = query('#skinList');
const clipList = query('#clipList');
const currentAction = query('#currentAction');

interface WorkflowState {
  modelName: string;
  sourceBytes: ArrayBuffer | null;
  processedBytes: ArrayBuffer | null;
  modelInfo: ModelInfo | null;
  structure: SkeletonStructure | null;
  skeletonPlan: SkeletonPlan | null;
  /** 上一次实际提交的骨骼描述，用于识别描述是否被修改。 */
  lastSkeletonDescription: string;
  animationResult: AnimationStageResult | null;
  tuning: AnimationTuning;
  savedName: string;
}

function createWorkflow(): WorkflowState {
  return {
    modelName: '',
    sourceBytes: null,
    processedBytes: null,
    modelInfo: null,
    structure: null,
    skeletonPlan: null,
    lastSkeletonDescription: '',
    animationResult: null,
    tuning: createDefaultTuning(),
    savedName: '',
  };
}

const states: Record<TabName, WorkflowState> = {
  skeleton: createWorkflow(),
  animation: createWorkflow(),
};

const viewer = new ModelViewer(viewport);
let activeTab: TabName = 'skeleton';
let busy = false;

function currentState(): WorkflowState {
  return states[activeTab];
}

function setStatus(message: string, isError = false): void {
  statusText.textContent = message;
  statusText.dataset.error = String(isError);
}

function setProgress(which: TabName, step: string, percent: number): void {
  const el = elements[which];
  el.progressStep.textContent = step;
  el.progressPercent.textContent = `${percent}%`;
  el.progressFill.style.width = `${percent}%`;
  el.progress.hidden = false;
}

const SKELETON_REFINEMENT_PATTERN =
  /增加|添加|再加|补充|补上|高一点|低一点|抬高|放低|向外|向内|收拢|分开|优先|重置|恢复默认|换.*手|腿.*(变短|缩短|变长|加长|短一点|长一点)/;

/** 是否是针对已构建骨架的局部调整，而不是重新构建。 */
function isSkeletonRefinementRequest(text: string): boolean {
  return SKELETON_REFINEMENT_PATTERN.test(text);
}

/** 从描述中读取显式绑定的 T/A 姿势，未写明时返回 null。 */
function poseFromSkeletonDescription(text: string): 'T' | 'A' | null {
  if (/a\s*姿|a\s*pose/i.test(text)) return 'A';
  if (/t\s*姿|t\s*pose/i.test(text)) return 'T';
  return null;
}

/** 骨架步骤的输入分类：明确的改进词走增量，其余含结构意图的描述走构建。 */
function isSkeletonBuildRequest(text: string): boolean {
  if (isSkeletonRefinementRequest(text)) return false;
  return isActionRequest(text) || /构建|创建|生成|建立|骨骼|骨架|头|手|臂|腿|脚|肩|腰/.test(text);
}

function saveBadge(state: WorkflowState): string {
  if (state.savedName) return '已保存';
  return state.processedBytes ? '可保存' : '未保存';
}

function updateUI(): void {
  const skeleton = states.skeleton;
  skeletonElements.modelState.textContent = skeleton.sourceBytes ? '已就绪' : '等待文件';
  skeletonElements.state.textContent = skeleton.structure
    ? `v${skeleton.structure.version} · ${skeleton.structure.bones.length} 骨骼`
    : '未构建';
  skeletonElements.status.textContent = skeleton.structure
    ? `结构 v${skeleton.structure.version}：${describeRoles(skeleton.structure.roles)} · ${skeleton.structure.message} · ${skeleton.structure.createdBy === 'auto' ? '自动构建' : '模型自带'}`
    : '载入模型后输入骨骼结构描述';
  skeletonElements.input.disabled = !skeleton.modelInfo || busy;
  skeletonElements.poseSelect.disabled = !skeleton.modelInfo || busy;
  skeletonElements.actionBtn.disabled = !skeleton.modelInfo || busy;
  skeletonElements.actionBtn.textContent = skeleton.structure ? '应用改进' : '构建骨架';
  skeletonElements.resetBtn.disabled = !skeleton.structure || busy;
  skeletonElements.verifyBtn.hidden = !ENABLE_SKELETON_BUILD_VALIDATION;
  skeletonElements.verifyBtn.disabled = !ENABLE_SKELETON_BUILD_VALIDATION || !skeleton.modelInfo || busy;
  skeletonElements.saveState.textContent = saveBadge(skeleton);
  skeletonElements.saveBtn.disabled = !skeleton.processedBytes || busy;
  skeletonElements.saveHint.textContent = skeleton.structure
    ? `骨架 v${skeleton.structure.version} 已就绪，可下载带骨骼、无动画的 GLB。`
    : '骨架结构就绪后，可下载带骨骼、无动画的 GLB。';

  const animation = states.animation;
  const canAnimate = Boolean(animation.modelInfo && animation.structure);
  animationElements.modelState.textContent = animation.sourceBytes ? '已就绪' : '等待文件';
  animationElements.useSkeletonResultBtn.disabled = !states.skeleton.processedBytes || busy;
  animationElements.input.disabled = !canAnimate || busy;
  animationElements.nodeTargetSelect.disabled = !canAnimate || busy;
  animationElements.actionBtn.disabled = !canAnimate || busy;
  animationElements.actionBtn.textContent = animation.animationResult ? '应用改进' : '生成动画';
  animationElements.resetBtn.disabled = !animation.animationResult || busy;
  if (!animation.structure) {
    animationElements.state.textContent = '等待模型';
  } else if (animation.animationResult?.stale) {
    animationElements.state.textContent = '模型已变更';
  } else if (animation.animationResult) {
    animationElements.state.textContent = `v${animation.animationResult.structureVersion}`;
  } else {
    animationElements.state.textContent = '就绪';
  }
  const bits: string[] = [];
  if (animation.animationResult) {
    bits.push(
      `幅度 ${animation.tuning.amplitude.toFixed(2)}×`,
      animation.tuning.armSide === 'auto' ? '自动选骨' : animation.tuning.armSide === 'left' ? '优先左手' : '优先右手',
      `抬升 ${animation.tuning.lift.toFixed(2)} rad`,
      `速度 ${animation.animationResult.plan.speed.toFixed(2)}×`,
    );
    if (animation.animationResult.stale) bits.push('模型已变更，请重新生成');
  }
  animationElements.status.textContent = bits.length ? bits.join(' · ') : '载入带骨架的模型后输入动作描述';
  animationElements.saveState.textContent = saveBadge(animation);
  animationElements.saveBtn.disabled = !animation.structure || busy;
  animationElements.saveHint.textContent = animation.animationResult
    ? '动画已生成，可下载包含动画的 GLB。'
    : '动画生成后，可下载包含动画的 GLB。';

  syncPlaybackButtons();
}

/** 同步三维演示场景的播放按钮：动画页有动作时才可操作，暂停中按钮显示「继续」。 */
function syncPlaybackButtons(): void {
  const hasAction = activeTab === 'animation' && Boolean(states.animation.animationResult);
  const disabled = !hasAction || busy;
  startBtn.disabled = disabled;
  pauseBtn.disabled = disabled;
  stopBtn.disabled = disabled;
  resetBtn.disabled = disabled;
  pauseBtn.textContent = viewer.isPaused() ? '继续' : '暂停';
}

function renderModelInfo(info: ModelInfo | null): void {
  if (!info) {
    modelName.textContent = '—';
    boneCount.textContent = '0 骨骼';
    nodeCount.textContent = '0 / 0';
    skinCount.textContent = '0 / 0';
    currentAction.textContent = '—';
    nodeList.innerHTML = '<li>载入后显示</li>';
    boneList.innerHTML = '<li>载入后显示</li>';
    skinList.innerHTML = '<li>载入后显示</li>';
    clipList.innerHTML = '<li>载入后显示</li>';
    return;
  }
  modelName.textContent = info.name;
  boneCount.textContent = `${info.bones.length} 骨骼`;
  nodeCount.textContent = `${info.nodes.length} / ${info.bones.length}`;
  skinCount.textContent = `${info.skins.length} / ${info.animations.length}`;
  nodeList.innerHTML = info.nodes.length
    ? info.nodes.map((node) => `<li>${escapeHtml(node.name)} · ${escapeHtml(node.type)}</li>`).join('')
    : '<li>模型没有节点</li>';
  boneList.innerHTML = info.boneDetails.length
    ? info.boneDetails
        .map((bone) => {
          const parts = [escapeHtml(bone.name)];
          if (bone.skinned) parts.push('蒙皮');
          if (bone.parent) parts.push(`父：${escapeHtml(bone.parent)}`);
          return `<li>${parts.join(' · ')}</li>`;
        })
        .join('')
    : '<li>模型没有骨骼</li>';
  skinList.innerHTML = info.skins.length
    ? info.skins
        .map((skin) => `<li>${escapeHtml(skin.mesh)} · 根：${escapeHtml(skin.root ?? '—')} · ${skin.bones.length} 骨骼</li>`)
        .join('')
    : '<li>模型没有蒙皮</li>';
  clipList.innerHTML = info.animations.length
    ? info.animations
        .map((clip) => `<li>${escapeHtml(clip.name)} · ${clip.duration.toFixed(2)}s · ${clip.tracks} 轨道</li>`)
        .join('')
    : '<li>模型没有内置动画</li>';
}

function renderActiveInfo(): void {
  renderModelInfo(currentState().modelInfo);
}

function renderNodeTargets(): void {
  const info = states.animation.modelInfo;
  animationElements.nodeTargetSelect.innerHTML = '<option value="">自动匹配节点名称</option>';
  if (!info) return;
  for (const node of info.nodes) {
    const option = document.createElement('option');
    option.value = node.id;
    option.textContent = `${node.name} · ${node.type}`;
    animationElements.nodeTargetSelect.append(option);
  }
}

async function loadModelIntoViewer(tab: TabName): Promise<void> {
  const state = states[tab];
  const bytes = state.processedBytes ?? state.sourceBytes;
  if (!bytes) {
    viewer.clear();
    viewportHint.hidden = false;
    renderActiveInfo();
    updateUI();
    return;
  }
  const file = new File([bytes], state.modelName || 'model.glb', { type: 'model/gltf-binary' });
  await viewer.loadFromFile(file);
  state.modelInfo = viewer.getInfo();
  state.structure = viewer.getStructure();
  if (tab === 'animation') renderNodeTargets();
  viewportHint.hidden = true;
  viewer.showSkeleton(tab === 'skeleton');
  renderActiveInfo();
  refreshAnimationEditor();
  updateUI();
}

async function switchTab(tab: TabName): Promise<void> {
  if (busy || tab === activeTab) return;
  activeTab = tab;
  tabButtons.forEach((button) => {
    const active = button.dataset.tab === tab;
    button.classList.toggle('active', active);
    button.setAttribute('aria-selected', String(active));
  });
  skeletonElements.panel.hidden = tab !== 'skeleton';
  animationElements.panel.hidden = tab !== 'animation';
  await loadModelIntoViewer(tab);
  setStatus(tab === 'skeleton' ? '已切换到创建骨骼结构页' : '已切换到生成骨骼动画页');
}

async function loadFile(file: File, tab: TabName): Promise<void> {
  if (busy) return;
  setStatus(`正在载入 ${file.name}…`);
  elements[tab].modelState.textContent = '载入中';
  try {
    const bytes = await file.arrayBuffer();
    const state = states[tab];
    state.modelName = file.name;
    state.sourceBytes = bytes;
    state.processedBytes = null;
    state.structure = null;
    state.skeletonPlan = null;
    state.lastSkeletonDescription = '';
    state.animationResult = null;
    state.tuning = createDefaultTuning();
    state.savedName = '';
    elements[tab].input.value = '';
    resetAnimationEditorExport();
    if (tab === 'skeleton') syncSkeletonDescriptionWithPose();
    currentAction.textContent = '—';
    activeTab = tab;
    tabButtons.forEach((button) => {
      const active = button.dataset.tab === tab;
      button.classList.toggle('active', active);
      button.setAttribute('aria-selected', String(active));
    });
    skeletonElements.panel.hidden = tab !== 'skeleton';
    animationElements.panel.hidden = tab !== 'animation';
    await loadModelIntoViewer(tab);
    setStatus(
      state.modelInfo?.skeletonReady
        ? `${tab === 'skeleton' ? '骨架页' : '动画页'}已载入带骨架模型，可以继续处理`
        : `${tab === 'skeleton' ? '骨架页' : '动画页'}已载入模型；骨架页可以先创建骨骼结构`,
    );
  } catch (error) {
    elements[tab].modelState.textContent = '载入失败';
    setStatus(error instanceof Error ? error.message : '模型载入失败', true);
  }
}

async function captureProcessed(tab: TabName, includeAnimation: boolean): Promise<void> {
  const state = states[tab];
  state.processedBytes = await viewer.exportGlb(includeAnimation);
  state.modelInfo = viewer.getInfo();
  state.savedName = '';
  renderActiveInfo();
  updateUI();
}

function downloadModel(tab: TabName): void {
  const state = states[tab];
  if (!state.processedBytes) return;
  const baseName = state.modelName.replace(/\.(glb|gltf)$/i, '') || 'model';
  const suffix = tab === 'skeleton' ? 'skeleton' : 'animation';
  const fileName = `${baseName}-${suffix}.glb`;
  const url = URL.createObjectURL(new Blob([state.processedBytes], { type: 'model/gltf-binary' }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  anchor.click();
  URL.revokeObjectURL(url);
  state.savedName = fileName;
  updateUI();
  setStatus(`已保存新模型：${fileName}`);
}

async function runTask(task: () => Promise<void>): Promise<void> {
  if (busy) return;
  busy = true;
  updateUI();
  try {
    await task();
  } catch (error) {
    setStatus(error instanceof Error ? error.message : '操作失败', true);
  } finally {
    busy = false;
    updateUI();
  }
}

async function updateBackendStatus(): Promise<void> {
  const online = await checkBackend();
  backendStatus.textContent = online ? '后端已连接 · 在线解析' : '后端未连接 · 使用本地解析';
  backendStatus.dataset.online = String(online);
}

for (const tab of ['skeleton', 'animation'] as TabName[]) {
  const el = elements[tab];
  el.fileInput.addEventListener('change', () => {
    const file = el.fileInput.files?.[0];
    if (!file) return;
    void loadFile(file, tab).finally(() => {
      el.fileInput.value = '';
    });
  });
  for (const eventType of ['dragenter', 'dragover']) {
    el.dropZone.addEventListener(eventType, (event) => {
      event.preventDefault();
      el.dropZone.classList.add('dragging');
    });
  }
  for (const eventType of ['dragleave', 'drop']) {
    el.dropZone.addEventListener(eventType, (event) => {
      event.preventDefault();
      el.dropZone.classList.remove('dragging');
    });
  }
  el.dropZone.addEventListener('drop', (event) => {
    const file = event.dataTransfer?.files[0];
    if (file) void loadFile(file, tab);
  });
  if (tab === 'skeleton') el.saveBtn.addEventListener('click', () => downloadModel(tab));
}

tabButtons.forEach((button) => {
  button.addEventListener('click', () => {
    const tab = button.dataset.tab as TabName | undefined;
    if (tab) void switchTab(tab);
  });
});

/** 绑定姿态变化时同步刷新骨骼描述，保持对话内容与实际绑定基准一致。 */
function syncSkeletonDescriptionWithPose(): void {
  const pose = skeletonElements.poseSelect.value === 'A' ? 'A' : 'T';
  skeletonElements.input.value = `人形，${pose} 姿势`;
}

skeletonElements.poseSelect.addEventListener('change', syncSkeletonDescriptionWithPose);
syncSkeletonDescriptionWithPose();

skeletonElements.form.addEventListener('submit', (event) => {
  event.preventDefault();
  const text = skeletonElements.input.value.trim();
  const state = states.skeleton;
  if (!text || !state.modelInfo) return;
  const info = state.modelInfo;
  const textPose = poseFromSkeletonDescription(text);
  const bindPose = textPose ?? (skeletonElements.poseSelect.value === 'A' ? 'A' : 'T');
  if (textPose) skeletonElements.poseSelect.value = textPose;

  void runTask(async () => {
    setProgress('skeleton', `准备 ${bindPose} 姿势绑定基准`, 8);
    const descriptionChanged = Boolean(
      state.structure && state.lastSkeletonDescription && state.lastSkeletonDescription !== text,
    );
    const isNew =
      !state.structure ||
      isSkeletonBuildRequest(text) ||
      Boolean(state.skeletonPlan && state.skeletonPlan.bindPose !== bindPose) ||
      (descriptionChanged && !isSkeletonRefinementRequest(text));
    if (isNew) {
      const plan = await requestSkeletonPlan(text, info);
      plan.bindPose = bindPose;
      plan.roles = [...HUMANOID_SKELETON_ROLES];
      plan.constraints = { keepHeadOnSpine: true, preferFullSkeleton: true };
      state.skeletonPlan = plan;
      const result = await viewer.buildSkeleton(
        plan,
        (step, percent) => setProgress('skeleton', step, percent),
        Boolean(state.structure),
      );
      state.structure = result.structure;
      if (state.structure) state.lastSkeletonDescription = text;
      setStatus(
        state.structure ? `骨架结构已构建：${state.structure.message}` : result.reason ?? '骨架构建失败',
        !state.structure,
      );
    } else {
      const result = await viewer.refineSkeleton(text, (step, percent) => setProgress('skeleton', step, percent));
      state.structure = result.structure;
      if (result.changed) state.lastSkeletonDescription = text;
      setStatus(
        result.reason ?? (result.changed ? `${result.message}；已更新骨架结构` : result.message),
        Boolean(result.reason),
      );
    }
    if (state.structure) {
      await captureProcessed('skeleton', false);
      states.animation.animationResult = states.animation.animationResult
        ? { ...states.animation.animationResult, stale: true }
        : null;
      viewer.showSkeleton(true);
    }
  });
});

skeletonElements.resetBtn.addEventListener('click', () => {
  const state = states.skeleton;
  if (!state.modelInfo) return;
  const text = skeletonElements.input.value.trim() || '人形，T 姿势';
  const textPose = poseFromSkeletonDescription(text);
  const bindPose = textPose ?? (skeletonElements.poseSelect.value === 'A' ? 'A' : 'T');
  if (textPose) skeletonElements.poseSelect.value = textPose;
  void runTask(async () => {
    setProgress('skeleton', '按当前描述重建骨架结构', 8);
    // 重建时重新读取对话框，确保修改后的描述真正生效。
    const plan = await requestSkeletonPlan(text, state.modelInfo!);
    plan.bindPose = bindPose;
    plan.roles = [...HUMANOID_SKELETON_ROLES];
    plan.constraints = { keepHeadOnSpine: true, preferFullSkeleton: true };
    state.skeletonPlan = plan;
    const result = await viewer.buildSkeleton(
      plan,
      (step, percent) => setProgress('skeleton', step, percent),
      true,
    );
    state.structure = result.structure;
    if (state.structure) state.lastSkeletonDescription = text;
    setStatus(
      state.structure ? `骨架已重建：v${state.structure.version}` : result.reason ?? '骨架构建失败',
      !state.structure,
    );
    if (state.structure) await captureProcessed('skeleton', false);
  });
});

skeletonElements.verifyBtn.addEventListener('click', () => {
  if (!ENABLE_SKELETON_BUILD_VALIDATION) return;
  void runTask(async () => {
    setProgress('skeleton', '调用正式骨骼构建接口', 20);
    setStatus('正在调用正式骨骼构建接口…');
    const meshes = viewer.getMeshInputs();
    if (!meshes.length) throw new Error('当前模型没有可导出的网格');
    const description = skeletonElements.input.value.trim() || '人形，T 姿势';
    const textPose = poseFromSkeletonDescription(description);
    if (textPose) skeletonElements.poseSelect.value = textPose;
    const result = await requestSkeletonBuild(description, meshes, viewer.getCompletionPayload());
    const report = result.report as { validation?: { passed?: boolean } };
    if (!report.validation?.passed) throw new Error('正式接口校验未通过，未返回可渲染的 GLB');

    const buffer = new ArrayBuffer(result.glb.byteLength);
    new Uint8Array(buffer).set(result.glb);
    const state = states.skeleton;
    state.processedBytes = buffer;
    state.modelName = 'skeleton-verify.glb';
    await loadModelIntoViewer('skeleton');
    state.structure = viewer.getStructure();
    if (state.structure) state.lastSkeletonDescription = description;
    await captureProcessed('skeleton', false);
    setStatus(`${result.message}；已载入 ${state.modelInfo?.bones.length ?? 0} 根骨骼，可直接检查绑定姿态`);
  });
});

animationElements.useSkeletonResultBtn.addEventListener('click', () => {
  const skeleton = states.skeleton;
  if (!skeleton.processedBytes) return;
  void runTask(async () => {
    const state = states.animation;
    state.modelName = `${skeleton.modelName.replace(/\.(glb|gltf)$/i, '')}-skeleton.glb`;
    state.sourceBytes = skeleton.processedBytes;
    state.processedBytes = null;
    state.structure = null;
    state.skeletonPlan = null;
    state.lastSkeletonDescription = '';
    state.animationResult = null;
    state.tuning = createDefaultTuning();
    state.savedName = '';
    animationElements.input.value = '';
    await loadModelIntoViewer('animation');
    setStatus('已接收骨架页输出，可继续生成动画');
  });
});

animationElements.form.addEventListener('submit', (event) => {
  event.preventDefault();
  const text = animationElements.input.value.trim();
  const state = states.animation;
  if (!text || !state.modelInfo || !state.structure) return;
  const info = state.modelInfo;
  const structure = state.structure;

  void runTask(async () => {
    setProgress('animation', '解析动画需求', 8);
    let plan: AnimationPlan;
    let feedback = '';
    if (!state.animationResult || isActionRequest(text)) {
      plan = await requestAnimationPlan(text, info, structure);
      state.tuning = createDefaultTuning();
    } else {
      const outcome = applyFeedback(state.animationResult.plan, state.tuning, text);
      plan = outcome.plan;
      state.tuning = outcome.tuning;
      if (!outcome.message.startsWith('未识别')) feedback = outcome.message;
    }
    const selectedNodeId = animationElements.nodeTargetSelect.value;
    if (selectedNodeId) {
      plan.mode = 'node';
      plan.targetNodeId = selectedNodeId;
      plan.nodeKeywords = [];
    }
    plan.structureVersion = structure.version;

    const result = await viewer.generateAnimation(plan, state.tuning, (step, percent) =>
      setProgress('animation', step, percent),
    );
    if (result.played) {
      state.animationResult = {
        plan,
        tuning: state.tuning,
        structureVersion: structure.version,
        stale: false,
      };
      const kind = plan.mode === 'skeleton' ? '骨骼动画' : plan.mode === 'node' ? '节点动画' : '整体变换';
      currentAction.textContent = `${ACTION_LABELS[plan.action]} · ${plan.duration} 秒 · ${kind}`;
      await captureProcessed('animation', true);
      setStatus(
        feedback
          ? `${feedback}；已重新生成（骨架 v${structure.version}）`
          : `已生成：${plan.message ?? ACTION_LABELS[plan.action]}（骨架 v${structure.version}）`,
      );
    } else {
      setStatus(result.reason ?? '动画生成失败', true);
    }
  });
});

animationElements.resetBtn.addEventListener('click', () => {
  const state = states.animation;
  if (!state.animationResult || !state.structure) return;
  const structure = state.structure;
  const previous = state.animationResult;
  void runTask(async () => {
    setProgress('animation', '重置动画改进', 8);
    state.tuning = createDefaultTuning();
    const plan: AnimationPlan = { ...previous.plan, structureVersion: structure.version };
    const result = await viewer.generateAnimation(plan, state.tuning, (step, percent) =>
      setProgress('animation', step, percent),
    );
    if (result.played) {
      state.animationResult = {
        plan,
        tuning: state.tuning,
        structureVersion: structure.version,
        stale: false,
      };
      await captureProcessed('animation', true);
      setStatus(`动画改进已重置（骨架 v${structure.version}）`);
    } else {
      setStatus(result.reason ?? '动画生成失败', true);
    }
  });
});

startBtn.addEventListener('click', () => {
  if (!viewer.start()) {
    setStatus('当前没有可播放的动作', true);
    return;
  }
  syncPlaybackButtons();
  setStatus('动画已开始播放');
});

// 暂停与继续复用同一个按钮：暂停后文案变为「继续」。
pauseBtn.addEventListener('click', () => {
  if (viewer.isPaused()) {
    viewer.resume();
    setStatus('动画继续播放');
  } else {
    viewer.pause();
    setStatus('动画已暂停');
  }
  syncPlaybackButtons();
});

stopBtn.addEventListener('click', () => {
  viewer.stop();
  syncPlaybackButtons();
  setStatus('动画已停止，定格在当前动作第一帧');
});

resetBtn.addEventListener('click', () => {
  viewer.reset();
  syncPlaybackButtons();
  setStatus('动画已复位为模型默认姿态');
});

initAnimationEditorView(viewer, { setStatus });
renderActiveInfo();
updateUI();
void updateBackendStatus();

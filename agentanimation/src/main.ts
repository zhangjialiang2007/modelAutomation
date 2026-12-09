import './styles.css';
import { checkBackend, requestAnimationPlan, requestSkeletonBuild, requestSkeletonPlan } from './api';
import {
  ACTION_LABELS,
  applyFeedback,
  describeRoles,
  isActionRequest,
  parseSkeletonDescription,
} from './animation';
import {
  createDefaultTuning,
  type AnimationPlan,
  type AnimationStageResult,
  type AnimationTuning,
  type ModelInfo,
  type SkeletonPlan,
  type SkeletonStructure,
} from './types';
import { ModelViewer } from './viewer';

type TabName = 'skeleton' | 'animation';

/** 追加 ?skeletonValidation=0 可关闭可选验证入口，恢复原双 Tab 流程。 */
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

const viewport = query('#viewport');
const fileInput = query<HTMLInputElement>('#fileInput');
const dropZone = query('#dropZone');
const modelState = query('#modelState');
const modelName = query('#modelName');
const boneCount = query('#boneCount');
const nodeCount = query('#nodeCount');
const skinCount = query('#skinCount');
const nodeList = query('#nodeList');
const boneList = query('#boneList');
const skinList = query('#skinList');
const clipList = query('#clipList');
const currentAction = query('#currentAction');
const viewportHint = query('#viewportHint');
const statusText = query('#statusText');
const backendStatus = query('#backendStatus');
const pauseBtn = query<HTMLButtonElement>('#pauseBtn');
const resumeBtn = query<HTMLButtonElement>('#resumeBtn');
const resetBtn = query<HTMLButtonElement>('#resetBtn');

const tabButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('.tab'));
const skeletonPanel = query('#skeletonPanel');
const animationPanel = query('#animationPanel');
const skeletonForm = query<HTMLFormElement>('#skeletonForm');
const skeletonInput = query<HTMLTextAreaElement>('#skeletonInput');
const skeletonBtn = query<HTMLButtonElement>('#skeletonBtn');
const resetStructureBtn = query<HTMLButtonElement>('#resetStructureBtn');
const verifyBuildBtn = query<HTMLButtonElement>('#verifyBuildBtn');
const structureState = query('#structureState');
const structureStatus = query('#structureStatus');
const skeletonProgress = query('#skeletonProgress');
const skeletonProgressStep = query('#skeletonProgressStep');
const skeletonProgressPercent = query('#skeletonProgressPercent');
const skeletonProgressFill = query('#skeletonProgressFill');

const animationForm = query<HTMLFormElement>('#animationForm');
const animationInput = query<HTMLTextAreaElement>('#animationInput');
const animationBtn = query<HTMLButtonElement>('#animationBtn');
const resetTuningBtn = query<HTMLButtonElement>('#resetTuningBtn');
const animationState = query('#animationState');
const animationStatus = query('#animationStatus');
const animationProgress = query('#animationProgress');
const animationProgressStep = query('#animationProgressStep');
const animationProgressPercent = query('#animationProgressPercent');
const animationProgressFill = query('#animationProgressFill');

const viewer = new ModelViewer(viewport);
let modelInfo: ModelInfo | null = null;
let structure: SkeletonStructure | null = null;
let skeletonPlan: SkeletonPlan | null = null;
let animationResult: AnimationStageResult | null = null;
let tuning: AnimationTuning = createDefaultTuning();
let busy = false;

function setStatus(message: string, isError = false): void {
  statusText.textContent = message;
  statusText.dataset.error = String(isError);
}

function setProgress(which: TabName, step: string, percent: number): void {
  const stepNode = which === 'skeleton' ? skeletonProgressStep : animationProgressStep;
  const percentNode = which === 'skeleton' ? skeletonProgressPercent : animationProgressPercent;
  const fillNode = which === 'skeleton' ? skeletonProgressFill : animationProgressFill;
  stepNode.textContent = step;
  percentNode.textContent = `${percent}%`;
  fillNode.style.width = `${percent}%`;
  (which === 'skeleton' ? skeletonProgress : animationProgress).hidden = false;
}

/** 骨架步骤的输入分类：明确的改进词走增量，其余含结构意图的描述走构建。 */
function isSkeletonBuildRequest(text: string): boolean {
  const refinement = /增加|添加|再加|补充|补上|高一点|低一点|抬高|放低|向外|向内|收拢|分开|优先|重置|恢复默认|换.*手/.test(
    text,
  );
  if (refinement) return false;
  return (
    isActionRequest(text) ||
    /构建|创建|生成|建立|骨骼|骨架|头|手|臂|腿|脚|肩|腰/.test(text)
  );
}

function markAnimationStale(): void {
  if (animationResult && structure && animationResult.structureVersion !== structure.version) {
    animationResult = { ...animationResult, stale: true };
  }
}

function updateStageUI(): void {
  structureState.textContent = structure
    ? `v${structure.version} · ${structure.bones.length} 骨骼`
    : '未构建';
  structureStatus.textContent = structure
    ? `结构 v${structure.version}：${describeRoles(structure.roles)} · ${structure.message} · ${structure.createdBy === 'auto' ? '自动构建' : '模型自带'}`
    : '描述动作或骨骼位置，系统会先构建骨架并可视化';
  skeletonInput.disabled = !modelInfo;
  skeletonBtn.disabled = !modelInfo || busy;
  skeletonBtn.textContent = structure ? '应用改进' : '构建骨架';
  resetStructureBtn.disabled = !structure || busy;
  verifyBuildBtn.hidden = !ENABLE_SKELETON_BUILD_VALIDATION;
  verifyBuildBtn.disabled = !ENABLE_SKELETON_BUILD_VALIDATION || !modelInfo || busy;

  const canAnimate = Boolean(modelInfo && structure);
  animationInput.disabled = !canAnimate;
  animationBtn.disabled = !canAnimate || busy;
  animationBtn.textContent = animationResult ? '应用改进' : '生成动画';
  resetTuningBtn.disabled = !animationResult || busy;

  if (!structure) {
    animationState.textContent = '等待骨架';
  } else if (animationResult?.stale) {
    animationState.textContent = '结构已变更';
  } else if (animationResult) {
    animationState.textContent = `v${animationResult.structureVersion}`;
  } else {
    animationState.textContent = '就绪';
  }

  const bits: string[] = [];
  if (animationResult) {
    bits.push(
      `幅度 ${tuning.amplitude.toFixed(2)}×`,
      tuning.armSide === 'auto' ? '自动选骨' : tuning.armSide === 'left' ? '优先左手' : '优先右手',
      `抬升 ${tuning.lift.toFixed(2)} rad`,
      `速度 ${animationResult.plan.speed.toFixed(2)}×`,
    );
    if (animationResult.stale) bits.push('骨架已变更，请重新生成');
  }
  animationStatus.textContent = bits.length ? bits.join(' · ') : '需要先完成骨架结构构建';

  pauseBtn.disabled = !animationResult;
  resumeBtn.disabled = !animationResult;
  resetBtn.disabled = !animationResult;
}

function setTab(tab: TabName): void {
  tabButtons.forEach((button) => {
    const active = button.dataset.tab === tab;
    button.classList.toggle('active', active);
    button.setAttribute('aria-selected', String(active));
  });
  skeletonPanel.hidden = tab !== 'skeleton';
  animationPanel.hidden = tab !== 'animation';
  viewer.showSkeleton(tab === 'skeleton');
}

async function runTask(task: () => Promise<void>): Promise<void> {
  if (busy) return;
  busy = true;
  skeletonBtn.disabled = true;
  animationBtn.disabled = true;
  resetStructureBtn.disabled = true;
  resetTuningBtn.disabled = true;
  verifyBuildBtn.disabled = true;
  try {
    await task();
  } catch (error) {
    setStatus(error instanceof Error ? error.message : '操作失败', true);
  } finally {
    busy = false;
    updateStageUI();
  }
}

async function updateBackendStatus(): Promise<void> {
  const online = await checkBackend();
  backendStatus.textContent = online ? '后端已连接 · 在线解析' : '后端未连接 · 使用本地解析';
  backendStatus.dataset.online = String(online);
}

function renderModelInfo(info: ModelInfo): void {
  modelName.textContent = info.name;
  boneCount.textContent = `${info.bones.length} 骨骼`;
  nodeCount.textContent = `${info.nodes.length} / ${info.bones.length}`;
  skinCount.textContent = `${info.skins.length} / ${info.animations.length}`;

  nodeList.innerHTML = info.nodes.length
    ? info.nodes
        .map((node) => `<li>${escapeHtml(node.name)} · ${escapeHtml(node.type)}</li>`)
        .join('')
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
        .map(
          (skin) =>
            `<li>${escapeHtml(skin.mesh)} · 根：${escapeHtml(skin.root ?? '—')} · ${skin.bones.length} 骨骼</li>`,
        )
        .join('')
    : '<li>模型没有蒙皮</li>';
  clipList.innerHTML = info.animations.length
    ? info.animations
        .map(
          (clip) =>
            `<li>${escapeHtml(clip.name)} · ${clip.duration.toFixed(2)}s · ${clip.tracks} 轨道 · ${clip.targets.length} 目标</li>`,
        )
        .join('')
    : '<li>模型没有内置动画</li>';
}

async function loadFile(file: File): Promise<void> {
  setStatus(`正在载入 ${file.name}…`);
  modelState.textContent = '载入中';

  try {
    await viewer.loadFromFile(file);
    modelInfo = viewer.getInfo();
    structure = null;
    skeletonPlan = null;
    animationResult = null;
    tuning = createDefaultTuning();
    skeletonInput.value = '';
    animationInput.value = '';
    currentAction.textContent = '—';
    renderModelInfo(modelInfo);
    updateStageUI();
    setTab('skeleton');

    modelState.textContent = '已就绪';
    viewportHint.hidden = true;
    setStatus(
      modelInfo.skeletonReady
        ? '模型已载入，可以输入描述构建骨架结构'
        : '模型已载入；第一步会按描述与外形创建骨骼结构',
    );
  } catch (error) {
    modelState.textContent = '载入失败';
    setStatus(error instanceof Error ? error.message : '模型载入失败', true);
  }
}

fileInput.addEventListener('change', () => {
  const file = fileInput.files?.[0];
  if (!file) return;
  void loadFile(file).finally(() => {
    fileInput.value = '';
  });
});

for (const eventType of ['dragenter', 'dragover']) {
  dropZone.addEventListener(eventType, (event) => {
    event.preventDefault();
    dropZone.classList.add('dragging');
  });
}

for (const eventType of ['dragleave', 'drop']) {
  dropZone.addEventListener(eventType, (event) => {
    event.preventDefault();
    dropZone.classList.remove('dragging');
  });
}

dropZone.addEventListener('drop', (event) => {
  const file = event.dataTransfer?.files[0];
  if (file) void loadFile(file);
});

tabButtons.forEach((button) => {
  button.addEventListener('click', () => {
    const tab = button.dataset.tab as TabName | undefined;
    if (tab) setTab(tab);
  });
});

skeletonForm.addEventListener('submit', (event) => {
  event.preventDefault();
  const text = skeletonInput.value.trim();
  const info = modelInfo;
  if (!text || !info) return;

  void runTask(async () => {
    setProgress('skeleton', '解析骨架需求', 8);
    const isNew = !structure || isSkeletonBuildRequest(text);

    if (isNew) {
      const plan = await requestSkeletonPlan(text, info);
      skeletonPlan = plan;
      const result = await viewer.buildSkeleton(plan, (step, percent) =>
        setProgress('skeleton', step, percent),
      );
      structure = result.structure;
      setStatus(
        structure ? `骨架结构已构建：${structure.message}` : result.reason ?? '骨架构建失败',
        !structure,
      );
    } else {
      const result = await viewer.refineSkeleton(text, (step, percent) =>
        setProgress('skeleton', step, percent),
      );
      structure = result.structure;
      setStatus(
        result.reason ?? (result.changed ? `${result.message}；已更新骨架结构` : result.message),
        Boolean(result.reason),
      );
    }

    if (structure) {
      modelInfo = viewer.getInfo();
      renderModelInfo(modelInfo);
      markAnimationStale();
      viewer.showSkeleton(true);
    }
  });
});

resetStructureBtn.addEventListener('click', () => {
  const info = modelInfo;
  if (!info) return;

  void runTask(async () => {
    setProgress('skeleton', '重建骨架结构', 8);
    const plan = skeletonPlan ?? parseSkeletonDescription('构建完整骨架');
    const result = await viewer.buildSkeleton(plan, (step, percent) =>
      setProgress('skeleton', step, percent),
    );
    structure = result.structure;
    setStatus(
      structure ? `骨架已重建：v${structure.version}` : result.reason ?? '骨架构建失败',
      !structure,
    );
    if (structure) {
      modelInfo = viewer.getInfo();
      renderModelInfo(modelInfo);
      markAnimationStale();
      viewer.showSkeleton(true);
    }
  });
});

verifyBuildBtn.addEventListener('click', () => {
  if (!ENABLE_SKELETON_BUILD_VALIDATION) return;
  void runTask(async () => {
    setProgress('skeleton', '调用正式骨骼构建接口', 20);
    setStatus('正在调用正式骨骼构建接口…');
    const meshes = viewer.getMeshInputs();
    if (!meshes.length) throw new Error('当前模型没有可导出的网格');
    const description = skeletonInput.value.trim() || '人形';
    const completion = viewer.getCompletionPayload();
    const result = await requestSkeletonBuild(description, meshes, completion);
    const report = result.report as { validation?: { passed?: boolean } };
    if (!report.validation?.passed) throw new Error('正式接口校验未通过，未返回可渲染的 GLB');

    const buffer = new ArrayBuffer(result.glb.byteLength);
    new Uint8Array(buffer).set(result.glb);
    const file = new File([buffer], 'skeleton-verify.glb', {
      type: 'model/gltf-binary',
    });
    await viewer.loadFromFile(file);
    modelInfo = viewer.getInfo();
    structure = null;
    skeletonPlan = null;
    animationResult = null;
    tuning = createDefaultTuning();
    renderModelInfo(modelInfo);
    setTab('skeleton');
    viewer.showSkeleton(true);
    setStatus(`${result.message}；已载入 ${modelInfo.bones.length} 根骨骼，可直接检查绑定姿态`);
  });
});

animationForm.addEventListener('submit', (event) => {
  event.preventDefault();
  const text = animationInput.value.trim();
  const info = modelInfo;
  const currentStructure = structure;
  if (!text || !info || !currentStructure) return;

  void runTask(async () => {
    setProgress('animation', '解析动画需求', 8);
    let plan: AnimationPlan;
    let feedback = '';

    if (!animationResult || isActionRequest(text)) {
      plan = await requestAnimationPlan(text, info, currentStructure);
      tuning = createDefaultTuning();
    } else {
      const outcome = applyFeedback(animationResult.plan, tuning, text);
      plan = outcome.plan;
      tuning = outcome.tuning;
      if (!outcome.message.startsWith('未识别')) feedback = outcome.message;
    }
    plan.structureVersion = currentStructure.version;

    const result = await viewer.generateAnimation(plan, tuning, (step, percent) =>
      setProgress('animation', step, percent),
    );
    if (result.played) {
      animationResult = {
        plan,
        tuning,
        structureVersion: currentStructure.version,
        stale: false,
      };
      const kind = plan.mode === 'skeleton' ? '骨骼动画' : '整体变换';
      currentAction.textContent = `${ACTION_LABELS[plan.action]} · ${plan.duration} 秒 · ${kind}`;
      setStatus(
        feedback
          ? `${feedback}；已重新生成（骨架 v${currentStructure.version}）`
          : `已生成：${plan.message ?? ACTION_LABELS[plan.action]}（骨架 v${currentStructure.version}）`,
      );
    } else {
      setStatus(result.reason ?? '动画生成失败', true);
    }
  });
});

resetTuningBtn.addEventListener('click', () => {
  const currentStructure = structure;
  if (!animationResult || !currentStructure) return;

  void runTask(async () => {
    setProgress('animation', '重置动画改进', 8);
    tuning = createDefaultTuning();
    const plan: AnimationPlan = {
      ...animationResult!.plan,
      structureVersion: currentStructure.version,
    };
    const result = await viewer.generateAnimation(plan, tuning, (step, percent) =>
      setProgress('animation', step, percent),
    );
    if (result.played) {
      animationResult = {
        plan,
        tuning,
        structureVersion: currentStructure.version,
        stale: false,
      };
      setStatus(`动画改进已重置（骨架 v${currentStructure.version}）`);
    } else {
      setStatus(result.reason ?? '动画生成失败', true);
    }
  });
});

pauseBtn.addEventListener('click', () => {
  viewer.pause();
  setStatus('动画已暂停');
});

resumeBtn.addEventListener('click', () => {
  viewer.resume();
  setStatus('动画继续播放');
});

resetBtn.addEventListener('click', () => {
  viewer.reset();
  currentAction.textContent = '—';
  setStatus('动画已复位');
});

void updateBackendStatus();

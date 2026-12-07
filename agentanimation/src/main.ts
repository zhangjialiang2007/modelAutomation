import './styles.css';
import { requestAnimationPlan, checkBackend } from './api';
import { ACTION_LABELS } from './animation';
import type { ModelInfo } from './types';
import { ModelViewer } from './viewer';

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
const promptForm = query<HTMLFormElement>('#promptForm');
const promptInput = query<HTMLTextAreaElement>('#promptInput');
const generateBtn = query<HTMLButtonElement>('#generateBtn');
const pauseBtn = query<HTMLButtonElement>('#pauseBtn');
const resumeBtn = query<HTMLButtonElement>('#resumeBtn');
const resetBtn = query<HTMLButtonElement>('#resetBtn');
const examples = query('#examples');
const statusText = query('#statusText');
const backendStatus = query('#backendStatus');
const modelState = query('#modelState');
const modelName = query('#modelName');
const boneCount = query('#boneCount');
const clipCount = query('#clipCount');
const boneList = query('#boneList');
const currentAction = query('#currentAction');
const viewportHint = query('#viewportHint');

const viewer = new ModelViewer(viewport);
let modelInfo: ModelInfo | null = null;

function setStatus(message: string, isError = false): void {
  statusText.textContent = message;
  statusText.dataset.error = String(isError);
}

async function updateBackendStatus(): Promise<void> {
  const online = await checkBackend();
  backendStatus.textContent = online ? '后端已连接 · 在线解析' : '后端未连接 · 使用本地解析';
  backendStatus.dataset.online = String(online);
}

async function loadFile(file: File): Promise<void> {
  setStatus(`正在载入 ${file.name}…`);
  modelState.textContent = '载入中';

  try {
    await viewer.loadFromFile(file);
    modelInfo = viewer.getInfo();

    modelName.textContent = file.name;
    boneCount.textContent = `${modelInfo.bones.length} 骨骼`;
    clipCount.textContent = String(modelInfo.clips.length);
    boneList.innerHTML = modelInfo.bones.length
      ? modelInfo.bones.map((bone) => `<li>${escapeHtml(bone)}</li>`).join('')
      : '<li>模型没有骨骼</li>';

    promptInput.disabled = false;
    generateBtn.disabled = false;
    pauseBtn.disabled = false;
    resumeBtn.disabled = false;
    resetBtn.disabled = false;
    modelState.textContent = '已就绪';
    viewportHint.hidden = true;

    setStatus(
      modelInfo.bones.length
        ? '模型已载入，可以输入动作描述'
        : '模型已载入，但未检测到骨骼；将使用根节点动画',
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

examples.addEventListener('click', (event) => {
  const button = (event.target as HTMLElement).closest<HTMLButtonElement>('button[data-prompt]');
  if (!button) return;
  promptInput.value = button.dataset.prompt ?? '';
  promptInput.focus();
});

promptForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const prompt = promptInput.value.trim();
  if (!prompt || !modelInfo) return;

  generateBtn.disabled = true;
  setStatus('正在生成动画…');

  try {
    const plan = await requestAnimationPlan(prompt, modelInfo);
    const played = viewer.playPlan(plan);
    currentAction.textContent = `${ACTION_LABELS[plan.action]} · ${plan.duration} 秒`;

    const source = plan.source === 'remote' ? '后端解析' : '本地解析';
    setStatus(
      played
        ? `已生成：${plan.message ?? ACTION_LABELS[plan.action]}（${source}）`
        : '当前动作无需播放或没有可动画骨骼',
    );
  } catch (error) {
    setStatus(error instanceof Error ? error.message : '动画生成失败', true);
  } finally {
    generateBtn.disabled = false;
  }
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

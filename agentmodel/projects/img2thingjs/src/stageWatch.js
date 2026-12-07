/**
 * Stage watch helpers for img2thingjs preview.
 * Polls pipeline-status.json so humans can watch pass-by-pass rebuild.
 */

export const DEFAULT_PASS_ORDER = [
  'blockout',
  'structural-pass',
  'form-refinement',
  'material-pass',
  'surface-pass',
  'lighting-pass',
  'interaction-pass',
  'optimization-pass',
];

export const PASS_LABELS = {
  blockout: '体块',
  'structural-pass': '结构',
  'form-refinement': '造型',
  'material-pass': '材质',
  'surface-pass': '表面',
  'lighting-pass': '光照',
  'interaction-pass': '交互',
  'optimization-pass': '优化',
  complete: '完成',
};

const TASK_STATE_CLASS = {
  building: 'task-pending',
  modifying: 'task-pending',
  camera_aligning: 'task-active',
  built: 'task-done',
  reviewing: 'task-active',
  review_failed: 'task-fail',
  review_passed: 'task-pass',
};

/**
 * @param {string} [url]
 * @returns {Promise<object|null>}
 */
export async function fetchPipelineStatus(url = './pipeline-status.json') {
  try {
    const res = await fetch(`${url}${url.includes('?') ? '&' : '?'}t=${Date.now()}`, {
      cache: 'no-store',
    });
    if (!res.ok) return null;
    return await res.json();
  } catch (_) {
    return null;
  }
}

/**
 * @param {string} [url]
 * @returns {Promise<object|null>}
 */
export async function fetchTaskStatus(url = './task-status.json') {
  try {
    const res = await fetch(`${url}${url.includes('?') ? '&' : '?'}t=${Date.now()}`, {
      cache: 'no-store',
    });
    if (!res.ok) return null;
    return await res.json();
  } catch (_) {
    return null;
  }
}

/**
 * @param {object|null} status
 */
export function taskStatusFingerprint(status) {
  if (!status) return '';
  const cur = status.current || {};
  const tail = (status.timeline || []).slice(-8);
  const msgs = (status.messages || []).slice(-8);
  return JSON.stringify({
    updatedAt: status.updatedAt ?? '',
    current: cur,
    tail,
    msgs,
  });
}

/**
 * Escape text for HUD HTML.
 * @param {unknown} value
 */
function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * @param {HTMLElement} el
 * @param {object|null} status
 */
export function renderTaskStatusHud(el, status) {
  if (!el) return;
  ensureTaskHudCollapseStyles();

  const timeline = Array.isArray(status?.timeline) ? status.timeline : [];
  const messages = Array.isArray(status?.messages) ? status.messages : [];
  if (!timeline.length && !messages.length) {
    el.innerHTML = '<div class="task-empty">等待任务状态…</div>';
    el.classList.remove('task-hud-collapsed');
    return;
  }

  // Default collapsed; remember user toggle across poll re-renders
  if (el.dataset.taskHudCollapsed == null) {
    el.dataset.taskHudCollapsed = '1';
  }
  const collapsed = el.dataset.taskHudCollapsed !== '0';
  el.classList.toggle('task-hud-collapsed', collapsed);

  const items = timeline.slice(-12);
  const currentKey = status?.current
    ? `${status.current.state}|${status.current.round}|${status.current.passId}|${status.current.label}`
    : '';

  const rows = items.map((ev, idx) => {
    const cls = TASK_STATE_CLASS[ev.state] || 'task-pending';
    const key = `${ev.state}|${ev.round}|${ev.passId}|${ev.label}`;
    const isCurrent = key === currentKey || (idx === items.length - 1 && !currentKey);
    const score = ev.score != null ? ` · ${Number(ev.score).toFixed(2)}` : '';
    const time = ev.at ? `<span class="task-time">${esc(ev.at.slice(11, 16))}</span>` : '';
    return `
      <li class="task-item ${cls}${isCurrent ? ' current' : ''}">
        <span class="task-dot"></span>
        <span class="task-label">${esc(ev.label || ev.state)}${score}</span>
        ${time}
      </li>`;
  }).join('');

  const cur = status?.current;
  const headline = cur?.label
    ? `<div class="task-headline">${esc(cur.label)}${cur.score != null ? ` · ${Number(cur.score).toFixed(2)}` : ''}</div>`
    : '';

  const msgItems = messages.slice(-40);
  const msgRows = msgItems.map((m) => {
    const kind = m.kind || 'note';
    const time = m.at ? `<span class="agent-msg-time">${esc(m.at.slice(11, 16))}</span>` : '';
    const title = m.title
      ? `<div class="agent-msg-title">${esc(m.title)}</div>`
      : '';
    const body = esc(m.body || '').replace(/\n/g, '<br/>');
    return `
      <div class="agent-msg agent-msg-${esc(kind)}">
        <div class="agent-msg-head">
          <span class="agent-msg-kind">${esc(kind)}</span>
          ${time}
        </div>
        ${title}
        <div class="agent-msg-body">${body}</div>
      </div>`;
  }).join('');

  const msgBlock = messages.length
    ? `<div class="agent-log-title">代理消息</div>
       <div class="agent-log" id="agent-log">${msgRows || '<div class="task-empty">暂无消息</div>'}</div>`
    : '';

  const summary = esc(
    (cur?.label || items[items.length - 1]?.label || '任务状态').slice(0, 42),
  );

  el.innerHTML = `
    <button type="button" class="task-title-btn" aria-expanded="${collapsed ? 'false' : 'true'}">
      <span class="task-title">任务状态</span>
      <span class="task-chevron" aria-hidden="true">${collapsed ? '▸' : '▾'}</span>
      ${collapsed ? `<span class="task-summary">${summary}</span>` : ''}
    </button>
    <div class="task-hud-body">
      ${headline}
      ${items.length ? `<ol class="task-timeline">${rows}</ol>` : ''}
      ${msgBlock}
    </div>
  `;

  const btn = el.querySelector('.task-title-btn');
  if (btn) {
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const next = el.dataset.taskHudCollapsed === '0' ? '1' : '0';
      el.dataset.taskHudCollapsed = next;
      // Re-render from last status if available on element
      const cached = el.__lastTaskStatus;
      if (cached) renderTaskStatusHud(el, cached);
      else {
        el.classList.toggle('task-hud-collapsed', next === '1');
      }
    });
  }

  el.__lastTaskStatus = status;

  const log = el.querySelector('#agent-log');
  if (log && !collapsed) {
    log.scrollTop = log.scrollHeight;
  }
}

let taskHudStylesInjected = false;
function ensureTaskHudCollapseStyles() {
  if (taskHudStylesInjected || typeof document === 'undefined') return;
  taskHudStylesInjected = true;
  const style = document.createElement('style');
  style.textContent = `
    #task-hud .task-title-btn {
      display: flex; align-items: center; gap: 6px; width: 100%;
      margin: 0 0 4px; padding: 0; border: 0; background: transparent;
      color: inherit; font: inherit; cursor: pointer; text-align: left;
      pointer-events: auto;
    }
    #task-hud .task-title-btn .task-title {
      margin: 0; font-size: 11px; color: rgba(255,255,255,.55);
      letter-spacing: .04em;
    }
    #task-hud .task-chevron {
      color: rgba(255,255,255,.4); font-size: 10px; line-height: 1;
    }
    #task-hud .task-summary {
      flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
      color: rgba(255,210,120,.9); font-size: 11px; font-weight: 600;
    }
    #task-hud.task-hud-collapsed .task-hud-body { display: none; }
    #task-hud:not(.task-hud-collapsed) .task-summary { display: none; }
  `;
  document.head.appendChild(style);
}

/**
 * @param {object|null} status
 * @param {string|null} urlPass
 */
export function resolveActivePass(status, urlPass) {
  if (urlPass) return urlPass;
  if (status?.previewPass) return status.previewPass;
  if (status?.currentPass && status.currentPass !== 'complete') return status.currentPass;
  if (status?.lastCompletedPass) return status.lastCompletedPass;
  return null;
}

/**
 * Furthest pass index the human may jump to (completed ∪ pipeline current ∪ viewing).
 * @param {string[]} order
 * @param {string} current
 * @param {Set<string>} completed
 * @param {string} [viewing]
 */
function maxReachableIndex(order, current, completed, viewing) {
  let maxIdx = 0;
  const consider = (id) => {
    const i = order.indexOf(id);
    if (i > maxIdx) maxIdx = i;
  };
  if (current === 'complete') return order.length - 1;
  consider(current);
  consider(viewing);
  for (const id of completed) consider(id);
  return maxIdx;
}

/**
 * @param {HTMLElement} el
 * @param {{ passOrder: string[], currentPass: string, viewingPass?: string, completedPasses?: string[], version?: string|number, watching?: boolean, cameraLocked?: boolean }} info
 */
export function renderStageHud(el, info) {
  if (!el) return;
  const order = info.passOrder?.length ? info.passOrder : DEFAULT_PASS_ORDER;
  const completed = new Set(info.completedPasses || []);
  const current = info.currentPass || 'blockout';
  const viewing = info.viewingPass || current;
  const maxIdx = maxReachableIndex(order, current, completed, viewing);
  const chips = order.map((id, idx) => {
    let cls = 'stage-chip';
    if (completed.has(id) || current === 'complete') cls += ' done';
    if (id === viewing) cls += ' current';
    const reachable = idx <= maxIdx;
    if (reachable) cls += ' clickable';
    else cls += ' locked';
    const label = PASS_LABELS[id] || id;
    const tab = reachable ? '0' : '-1';
    const aria = reachable
      ? `role="button" tabindex="${tab}" title="查看${label}"`
      : `role="button" tabindex="-1" aria-disabled="true" title="尚未到达"`;
    return `<span class="${cls}" data-pass="${id}" ${aria}>${label}</span>`;
  }).join('');
  const watch = info.watching ? ' · 自动刷新' : '';
  const ver = info.version != null ? ` · v${info.version}` : '';
  const viewLabel = PASS_LABELS[viewing] || viewing;
  const freeze = info.cameraLocked && viewing === 'blockout'
    ? '<div class="camera-freeze-banner">相机对齐中 · <b>EXT 冻结</b> — 只调 REF_CAM</div>'
    : '';
  el.innerHTML = `
    <div class="stage-row">${chips}</div>
    ${freeze}
    <div class="stage-meta">阶段 <b>${viewLabel}</b>${watch}${ver} · 点击芯片切换</div>
  `;
}

/**
 * Poll status; call onChange when version / pass fingerprint changes.
 * @param {{ intervalMs?: number, onChange: (status: object, prev: object|null) => void, getStatus?: () => Promise<object|null> }} opts
 */
export function startStageWatch(opts = {}) {
  const intervalMs = opts.intervalMs ?? 1500;
  const getStatus = opts.getStatus || (() => fetchPipelineStatus());
  let prevKey = null;
  let timer = null;
  let stopped = false;

  const tick = async () => {
    if (stopped) return;
    const status = await getStatus();
    if (!status) return;
    const key = [
      status.factoryRevision ?? '',
      status.currentPass ?? '',
      (status.completedPasses || []).join(','),
      status.previewPass ?? '',
      status.cameraLocked ? '1' : '0',
    ].join('|');
    if (prevKey == null) {
      prevKey = key;
      opts.onChange?.(status, null);
      return;
    }
    if (key !== prevKey) {
      const prev = { key: prevKey };
      prevKey = key;
      opts.onChange?.(status, prev);
    }
  };

  tick();
  timer = setInterval(tick, intervalMs);
  return () => {
    stopped = true;
    if (timer) clearInterval(timer);
  };
}

/**
 * Poll task-status.json; update HUD without full page reload.
 * @param {{ intervalMs?: number, onUpdate: (status: object|null) => void, getStatus?: () => Promise<object|null> }} opts
 */
export function startTaskWatch(opts = {}) {
  const intervalMs = opts.intervalMs ?? 1500;
  const getStatus = opts.getStatus || (() => fetchTaskStatus());
  let prevKey = null;
  let timer = null;
  let stopped = false;

  const tick = async () => {
    if (stopped) return;
    const status = await getStatus();
    const key = taskStatusFingerprint(status);
    if (prevKey == null || key !== prevKey) {
      prevKey = key;
      opts.onUpdate?.(status);
    }
  };

  tick();
  timer = setInterval(tick, intervalMs);
  return () => {
    stopped = true;
    if (timer) clearInterval(timer);
  };
}

/**
 * Soft-destroy a ThingJS subtree before rebuilding at another pass.
 * @param {object|null} root
 */
export function disposeModelRoot(root) {
  if (!root) return;
  try {
    if (typeof root.destroy === 'function') root.destroy();
    else if (root.parent && typeof root.parent.remove === 'function') root.parent.remove(root);
  } catch (_) {}
}

/**
 * Walk completed / ordered passes with rebuildFn; shows reconstruction process.
 * @param {{ passOrder: string[], upToPass?: string, delayMs?: number, rebuildFn: (passId: string) => void|Promise<void>, onStep?: (passId: string, index: number) => void }} opts
 */
export async function playStageProcess(opts) {
  const order = opts.passOrder?.length ? opts.passOrder : DEFAULT_PASS_ORDER;
  const upTo = opts.upToPass;
  const delayMs = opts.delayMs ?? 1200;
  const endIdx = upTo && order.includes(upTo) ? order.indexOf(upTo) : order.length - 1;
  const steps = order.slice(0, endIdx + 1);
  for (let i = 0; i < steps.length; i += 1) {
    const passId = steps[i];
    opts.onStep?.(passId, i);
    await opts.rebuildFn(passId);
    if (i < steps.length - 1) {
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }
}

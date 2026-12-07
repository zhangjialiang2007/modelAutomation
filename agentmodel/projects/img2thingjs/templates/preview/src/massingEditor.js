/**
 * Human massing editor (Step A MVP).
 * Named boxes only: site-pad, mass-main, mass-pavilion.
 * Confirm → POST /api/confirmed-massing (requires scripts/serve_case.py).
 */

const ALLOWED_IDS = ['site-pad', 'mass-main', 'mass-pavilion'];
const CLAY = '#FFFFFF';
const PAD_COLOR = '#5FA84A';
const STEP = 1;
const STEP_FINE = 0.25;

function num(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function readVec3(obj, key) {
  const v = obj?.[key];
  if (Array.isArray(v) && v.length >= 3) return [num(v[0]), num(v[1]), num(v[2])];
  if (v && typeof v === 'object') return [num(v.x), num(v.y), num(v.z)];
  return [0, 0, 0];
}

function setVec3(obj, key, xyz) {
  try {
    obj[key] = xyz;
  } catch (_) {
    try {
      if (obj[key]) {
        obj[key].x = xyz[0];
        obj[key].y = xyz[1];
        obj[key].z = xyz[2];
      }
    } catch (_) {}
  }
}

function deriveExtFromBoxes(boxes, jointKind = 'side-l') {
  const byId = Object.fromEntries(boxes.map((b) => [b.id, b]));
  const pad = byId['site-pad'];
  const main = byId['mass-main'];
  const pav = byId['mass-pavilion'];
  const out = {
    jointKind: jointKind || 'side-l',
    mainW: main ? num(main.w, 24) : 24,
    mainH: main ? num(main.h, 36) : 36,
    mainD: main ? num(main.d, 12) : 12,
    pavW: pav ? num(pav.w, 12) : 12,
    pavH: pav ? num(pav.h, 6) : 6,
    pavD: pav ? num(pav.d, 10) : 10,
    pavFrontProud: 1,
    towerCx: main ? num(main.cx) : 0,
    towerCz: main ? num(main.cz) : 0,
  };
  if (main && pav) {
    const mainFront = out.towerCz + out.mainD * 0.5;
    const pavFront = num(pav.cz) + out.pavD * 0.5;
    out.pavFrontProud = Math.max(0, Math.round((pavFront - mainFront) * 100) / 100);
  }
  const padOut = pad
    ? {
        padW: num(pad.w, 70),
        padH: num(pad.h, 0.4),
        padD: num(pad.d, 70),
        padCx: num(pad.cx),
        padCz: num(pad.cz),
      }
    : { padW: 70, padH: 0.4, padD: 70, padCx: 0, padCz: 0 };
  const nodes = [];
  if (main) nodes.push('mass-main');
  if (pav) nodes.push('mass-pavilion');
  return {
    pad: padOut,
    ext: out,
    primaryMassing: { count: nodes.length, nodes },
  };
}

function boxStyle(id) {
  if (id === 'site-pad') {
    return { color: PAD_COLOR, roughness: 0.9, metalness: 0.0, opacity: 0.45 };
  }
  return { color: CLAY, roughness: 0.82, metalness: 0.02, opacity: 0.78 };
}

function defaultSize(id) {
  if (id === 'site-pad') return { w: 70, h: 0.4, d: 70, cx: 0, cy: 0.2, cz: 0 };
  if (id === 'mass-main') return { w: 24, h: 36, d: 20, cx: -8, cy: 18, cz: -8 };
  return { w: 32, h: 18, d: 16, cx: 12, cy: 9, cz: 4 };
}

/**
 * @param {object} opts
 * @param {any} opts.app
 * @param {any} opts.parent
 * @param {() => any} opts.getRoot
 * @param {(root: any) => void} opts.setRoot
 * @param {HTMLElement} opts.toolbar
 * @param {HTMLElement} [opts.statusEl]
 * @param {boolean} [opts.enabled]
 */
export function createMassingEditor(opts) {
  const {
    app,
    parent,
    getRoot,
    setRoot,
    toolbar,
    statusEl,
    enabled: startEnabled = false,
  } = opts;

  const THING =
    typeof window !== 'undefined' && window.THING ? window.THING : globalThis.THING;
  if (!THING) throw new Error('THING runtime missing');

  let enabled = !!startEnabled;
  let selectedId = null;
  let jointKind = 'side-l';
  let suppressWatch = enabled;
  let draftTimer = null;

  const nodes = () => getRoot()?.userData?.sculptRuntime?.nodes || {};

  function findByName(name) {
    return nodes()[name] || null;
  }

  function ensureRuntime() {
    let root = getRoot();
    if (!root) {
      root = new THING.Object3D({ name: 'massing-root', parent });
      root.userData = root.userData || {};
      root.userData.sculptRuntime = {
        passId: 'blockout',
        nodes: {},
        humanMassing: true,
      };
      setRoot(root);
    }
    root.userData = root.userData || {};
    root.userData.sculptRuntime = root.userData.sculptRuntime || { nodes: {} };
    root.userData.sculptRuntime.nodes = root.userData.sculptRuntime.nodes || {};
    return root;
  }

  function readBox(obj, id) {
    const pos = readVec3(obj, 'position');
    // ThingJS Box(w,h,d) — prefer stored userData.massingSize
    const stored = obj.userData?.massingSize;
    let w; let h; let d;
    if (stored) {
      w = num(stored.w, 1);
      h = num(stored.h, 1);
      d = num(stored.d, 1);
    } else {
      const sc = readVec3(obj, 'scale');
      w = Math.abs(sc[0]) || 1;
      h = Math.abs(sc[1]) || 1;
      d = Math.abs(sc[2]) || 1;
    }
    return { id, w, h, d, cx: pos[0], cy: pos[1], cz: pos[2] };
  }

  function applyBox(obj, box) {
    const w = Math.max(0.05, num(box.w, 1));
    const h = Math.max(0.05, num(box.h, 1));
    const d = Math.max(0.05, num(box.d, 1));
    const cx = num(box.cx);
    const cy = num(box.cy, h * 0.5);
    const cz = num(box.cz);
    obj.userData = obj.userData || {};
    obj.userData.massingSize = { w, h, d };
    setVec3(obj, 'position', [cx, cy, cz]);
    // Prefer scale if constructor size is fixed; many runtimes keep local scale as size.
    try {
      if (typeof obj.scale !== 'undefined') setVec3(obj, 'scale', [1, 1, 1]);
    } catch (_) {}
    // Re-create if API exposes width/height/depth setters poorly — use destroy+create.
    return { w, h, d, cx, cy, cz };
  }

  function recreateBox(id, box) {
    const root = ensureRuntime();
    const map = root.userData.sculptRuntime.nodes;
    const prev = map[id];
    if (prev) {
      try {
        if (typeof prev.destroy === 'function') prev.destroy();
        else if (prev.parent) prev.parent = null;
      } catch (_) {}
      delete map[id];
    }
    const w = Math.max(0.05, num(box.w, 1));
    const h = Math.max(0.05, num(box.h, 1));
    const d = Math.max(0.05, num(box.d, 1));
    const cx = num(box.cx);
    const cy = id === 'site-pad' ? num(box.cy, h * 0.5) : num(box.cy, h * 0.5);
    const cz = num(box.cz);
    const style = boxStyle(id);
    const obj = new THING.Box(w, h, d, {
      name: id,
      parent: root,
      position: [cx, cy, cz],
      style,
    });
    obj.userData = obj.userData || {};
    obj.userData.massingSize = { w, h, d };
    obj.userData.massingId = id;
    try {
      obj.on?.('click', () => {
        if (!enabled) return;
        select(id);
      });
    } catch (_) {}
    map[id] = obj;
    if (!root.name) root.name = 'massing-root';
    return obj;
  }

  function getBoxes() {
    const out = [];
    for (const id of ALLOWED_IDS) {
      const obj = findByName(id);
      if (obj) out.push(readBox(obj, id));
    }
    return out;
  }

  function select(id) {
    selectedId = id && findByName(id) ? id : null;
    syncPanel();
    highlight();
  }

  function highlight() {
    for (const id of ALLOWED_IDS) {
      const obj = findByName(id);
      if (!obj?.style) continue;
      try {
        const base = boxStyle(id);
        obj.style.color = id === selectedId ? '#FFE082' : base.color;
        if (base.opacity != null) obj.style.opacity = base.opacity;
      } catch (_) {}
    }
  }

  function addBox(id) {
    if (!ALLOWED_IDS.includes(id)) return;
    if (findByName(id)) {
      select(id);
      setStatus(`已有 ${id}，已选中`);
      return;
    }
    recreateBox(id, defaultSize(id));
    select(id);
    setStatus(`已添加 ${id}`);
    scheduleDraft();
  }

  function deleteSelected() {
    if (!selectedId) return;
    const root = getRoot();
    const map = root?.userData?.sculptRuntime?.nodes || {};
    const obj = map[selectedId];
    if (obj) {
      try {
        if (typeof obj.destroy === 'function') obj.destroy();
        else if (obj.parent) obj.parent = null;
      } catch (_) {}
      delete map[selectedId];
    }
    selectedId = null;
    syncPanel();
    setStatus('已删除');
    scheduleDraft();
  }

  function updateSelectedFromInputs() {
    if (!selectedId || !panel) return;
    const box = {
      id: selectedId,
      w: num(panel.querySelector('[data-k=w]')?.value, 1),
      h: num(panel.querySelector('[data-k=h]')?.value, 1),
      d: num(panel.querySelector('[data-k=d]')?.value, 1),
      cx: num(panel.querySelector('[data-k=cx]')?.value),
      cy: num(panel.querySelector('[data-k=cy]')?.value),
      cz: num(panel.querySelector('[data-k=cz]')?.value),
    };
    recreateBox(selectedId, box);
    select(selectedId);
    scheduleDraft();
  }

  function nudge(dx, dy, dz, sw, sh, sd) {
    if (!selectedId) return;
    const obj = findByName(selectedId);
    if (!obj) return;
    const box = readBox(obj, selectedId);
    box.cx += dx;
    box.cy += dy;
    box.cz += dz;
    box.w = Math.max(0.05, box.w + sw);
    box.h = Math.max(0.05, box.h + sh);
    box.d = Math.max(0.05, box.d + sd);
    recreateBox(selectedId, box);
    select(selectedId);
    scheduleDraft();
  }

  function buildPayload(confirmed) {
    const boxes = getBoxes();
    const jk = panel?.querySelector('[data-k=jointKind]')?.value || jointKind;
    jointKind = jk;
    const derived = deriveExtFromBoxes(boxes, jk);
    const payload = {
      schema: confirmed ? 'img2thingjs.confirmed-massing.v1' : 'img2thingjs.massing-draft.v1',
      primaryMassing: derived.primaryMassing,
      pad: derived.pad,
      ext: derived.ext,
      boxes,
      jointKind: jk,
    };
    if (confirmed) payload.confirmedAt = new Date().toISOString();
    return payload;
  }

  async function postJson(url, body) {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.ok === false) {
      throw new Error(data.error || `HTTP ${res.status}`);
    }
    return data;
  }

  async function confirmMassing() {
    const payload = buildPayload(true);
    if (!payload.boxes.some((b) => b.id === 'site-pad')) {
      setStatus('确认失败：需要 site-pad');
      return;
    }
    if (!payload.boxes.some((b) => b.id.startsWith('mass-'))) {
      setStatus('确认失败：至少加一个主楼或附属');
      return;
    }
    try {
      await postJson('/api/confirmed-massing', payload);
      setStatus('已确认体块 → reviews/confirmed-massing.json');
      flashConfirm();
    } catch (err) {
      console.error(err);
      setStatus(
        '确认失败：请用 python scripts/serve_case.py 打开预览（' +
          (err?.message || err) +
          '）',
      );
    }
  }

  function scheduleDraft() {
    if (!enabled) return;
    clearTimeout(draftTimer);
    draftTimer = setTimeout(async () => {
      try {
        await postJson('/api/massing-draft', buildPayload(false));
      } catch (_) {
        /* draft optional when not on serve_case */
      }
    }, 800);
  }

  async function loadDraft() {
    try {
      const res = await fetch('/api/massing-draft');
      if (!res.ok) return false;
      const data = await res.json();
      const boxes = data.boxes || data.data?.boxes;
      if (!Array.isArray(boxes) || !boxes.length) return false;
      if (data.jointKind) jointKind = data.jointKind;
      if (data.ext?.jointKind) jointKind = data.ext.jointKind;
      ensureRuntime();
      for (const id of ALLOWED_IDS) {
        const existing = findByName(id);
        if (existing && !boxes.find((b) => b.id === id)) {
          /* keep factory pads if draft omitted — skip */
        }
      }
      for (const box of boxes) {
        if (ALLOWED_IDS.includes(box.id)) recreateBox(box.id, box);
      }
      syncPanel();
      setStatus('已加载 massing-draft');
      return true;
    } catch (_) {
      return false;
    }
  }

  function syncFromFactoryNodes() {
    // Factory already built named nodes — register sizes from geometry if missing.
    for (const id of ALLOWED_IDS) {
      const obj = findByName(id);
      if (!obj) continue;
      if (!obj.userData?.massingSize) {
        const b = readBox(obj, id);
        obj.userData = obj.userData || {};
        obj.userData.massingSize = { w: b.w, h: b.h, d: b.d };
        obj.userData.massingId = id;
      }
      try {
        obj.on?.('click', () => {
          if (!enabled) return;
          select(id);
        });
      } catch (_) {}
    }
  }

  function setStatus(msg) {
    if (statusEl) statusEl.textContent = msg;
  }

  function flashConfirm() {
    if (!btnConfirm) return;
    btnConfirm.classList.add('active');
    setTimeout(() => btnConfirm.classList.remove('active'), 1200);
  }

  // —— UI ——
  const editBtn = document.createElement('button');
  editBtn.type = 'button';
  editBtn.id = 'btn-massing-edit';
  editBtn.textContent = '体块编辑';
  editBtn.title = '人对着底图加减/调 primary Box';

  const btnPad = document.createElement('button');
  btnPad.type = 'button';
  btnPad.textContent = '加底板';
  const btnMain = document.createElement('button');
  btnMain.type = 'button';
  btnMain.textContent = '加主楼';
  const btnPav = document.createElement('button');
  btnPav.type = 'button';
  btnPav.textContent = '加附属';
  const btnDel = document.createElement('button');
  btnDel.type = 'button';
  btnDel.textContent = '删除选中';
  const btnConfirm = document.createElement('button');
  btnConfirm.type = 'button';
  btnConfirm.id = 'btn-massing-confirm';
  btnConfirm.textContent = '确认体块';
  btnConfirm.title = '写入 reviews/confirmed-massing.json';

  const massingBtns = [btnPad, btnMain, btnPav, btnDel, btnConfirm];

  const panel = document.createElement('div');
  panel.id = 'massing-panel';
  panel.innerHTML = `
    <div class="massing-title">体块属性</div>
    <label>选中 <select data-k="sel">
      <option value="">（无）</option>
      <option value="site-pad">site-pad</option>
      <option value="mass-main">mass-main</option>
      <option value="mass-pavilion">mass-pavilion</option>
    </select></label>
    <label>jointKind
      <select data-k="jointKind">
        <option value="side-l">side-l</option>
        <option value="front-podium">front-podium</option>
        <option value="side-pier">side-pier</option>
        <option value="t-plan">t-plan</option>
        <option value="none">none</option>
      </select>
    </label>
    <div class="massing-grid">
      <label>W <input data-k="w" type="number" step="0.5" /></label>
      <label>H <input data-k="h" type="number" step="0.5" /></label>
      <label>D <input data-k="d" type="number" step="0.5" /></label>
      <label>cx <input data-k="cx" type="number" step="0.5" /></label>
      <label>cy <input data-k="cy" type="number" step="0.5" /></label>
      <label>cz <input data-k="cz" type="number" step="0.5" /></label>
    </div>
    <div class="massing-hint">方向键平移 XZ · [ ] 调高 · Shift+方向键调宽深 · 步长 ${STEP}</div>
  `;

  function syncPanel() {
    const sel = panel.querySelector('[data-k=sel]');
    const jk = panel.querySelector('[data-k=jointKind]');
    if (jk) jk.value = jointKind;
    if (sel) sel.value = selectedId || '';
    const obj = selectedId ? findByName(selectedId) : null;
    const box = obj ? readBox(obj, selectedId) : null;
    for (const k of ['w', 'h', 'd', 'cx', 'cy', 'cz']) {
      const input = panel.querySelector(`[data-k=${k}]`);
      if (!input) continue;
      input.disabled = !box;
      input.value = box ? String(box[k]) : '';
    }
    highlight();
  }

  function setEnabled(on) {
    enabled = !!on;
    suppressWatch = enabled;
    editBtn.classList.toggle('active', enabled);
    panel.style.display = enabled ? 'block' : 'none';
    for (const b of massingBtns) b.style.display = enabled ? '' : 'none';
    document.body.classList.toggle('massing-edit', enabled);
    if (enabled) {
      ensureRuntime();
      syncFromFactoryNodes();
      syncPanel();
      setStatus('体块编辑 ON · 底图对边 · 确认后 skill 继续');
    } else {
      selectedId = null;
      highlight();
      setStatus('体块编辑 OFF');
    }
    const url = new URL(location.href);
    if (enabled) url.searchParams.set('massing', '1');
    else url.searchParams.delete('massing');
    history.replaceState(null, '', url);
  }

  function mount() {
    if (toolbar) {
      toolbar.appendChild(editBtn);
      for (const b of massingBtns) {
        b.style.display = 'none';
        toolbar.appendChild(b);
      }
    }
    document.body.appendChild(panel);
    panel.style.display = 'none';

    editBtn.addEventListener('click', () => setEnabled(!enabled));
    btnPad.addEventListener('click', () => addBox('site-pad'));
    btnMain.addEventListener('click', () => addBox('mass-main'));
    btnPav.addEventListener('click', () => addBox('mass-pavilion'));
    btnDel.addEventListener('click', () => deleteSelected());
    btnConfirm.addEventListener('click', () => confirmMassing());

    panel.querySelector('[data-k=sel]')?.addEventListener('change', (e) => {
      select(e.target.value || null);
    });
    panel.querySelector('[data-k=jointKind]')?.addEventListener('change', (e) => {
      jointKind = e.target.value || 'side-l';
      scheduleDraft();
    });
    for (const k of ['w', 'h', 'd', 'cx', 'cy', 'cz']) {
      panel.querySelector(`[data-k=${k}]`)?.addEventListener('change', updateSelectedFromInputs);
    }

    window.addEventListener('keydown', (ev) => {
      if (!enabled || !selectedId) return;
      const tag = (ev.target && ev.target.tagName) || '';
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
      const fine = ev.altKey ? STEP_FINE : STEP;
      const shift = ev.shiftKey;
      let handled = true;
      if (ev.key === 'ArrowLeft') {
        if (shift) nudge(0, 0, 0, -fine, 0, 0);
        else nudge(-fine, 0, 0, 0, 0, 0);
      } else if (ev.key === 'ArrowRight') {
        if (shift) nudge(0, 0, 0, fine, 0, 0);
        else nudge(fine, 0, 0, 0, 0, 0);
      } else if (ev.key === 'ArrowUp') {
        if (shift) nudge(0, 0, 0, 0, 0, fine);
        else nudge(0, 0, -fine, 0, 0, 0);
      } else if (ev.key === 'ArrowDown') {
        if (shift) nudge(0, 0, 0, 0, 0, -fine);
        else nudge(0, 0, fine, 0, 0, 0);
      } else if (ev.key === '[') {
        nudge(0, 0, 0, 0, -fine, 0);
      } else if (ev.key === ']') {
        nudge(0, 0, 0, 0, fine, 0);
      } else if (ev.key === 'Delete' || ev.key === 'Backspace') {
        deleteSelected();
      } else {
        handled = false;
      }
      if (handled) ev.preventDefault();
    });
  }

  mount();
  if (startEnabled) setEnabled(true);

  return {
    getBoxes,
    loadDraft,
    setEnabled,
    isEnabled: () => enabled,
    shouldSuppressWatch: () => suppressWatch,
    syncFromFactoryNodes,
    select,
    deriveExtFromBoxes: () => deriveExtFromBoxes(getBoxes(), jointKind),
  };
}

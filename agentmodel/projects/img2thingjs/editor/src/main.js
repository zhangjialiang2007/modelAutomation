/**
 * ThingJS massing editor — main UI + tools.
 */

import { createThingApp, resolveSceneParent, applyEditorDefaults } from './runtime.mjs';
import { createSceneStore, num, readVec3, uid } from './primitives.js';
import { downloadSceneJson, exportRootGlb, handoffToImg2thingjs } from './export.js';
import { createAxisGizmo } from './axisGizmo.js';
import { createTransformGizmo, resetScreenSpaceCalibration } from './transformGizmo.js';
import { createEditMode } from './editMode.js';
import { groundHit } from './pick.js';

const TRANSFORM_MODES = new Set(['translate', 'rotate', 'scale']);

const $ = (sel) => document.querySelector(sel);

function setStatus(msg) {
  const el = $('#status');
  if (el) el.textContent = msg;
}

function setupLights(THING, parent) {
  try {
    if (typeof THING.AmbientLight === 'function') {
      new THING.AmbientLight(0xffffff, 0.45, { parent });
    }
  } catch (_) {}
  try {
    if (typeof THING.DirectionalLight === 'function') {
      new THING.DirectionalLight(0xffffff, 0.75, {
        parent,
        position: [40, 80, 30],
      });
    }
  } catch (_) {}
}

function setupGround(THING, parent) {
  const pad = new THING.Box(120, 0.05, 120, {
    name: 'editor-ground',
    parent,
    position: [0, -0.025, 0],
    style: { color: '#2a3038', roughness: 1, metalness: 0, opacity: 0.95 },
  });
  pad.userData = { editorHelper: true };
  // Grid ticks as thin boxes
  for (let i = -5; i <= 5; i += 1) {
    if (i === 0) continue;
    const gx = new THING.Box(120, 0.02, 0.08, {
      name: `grid-z-${i}`,
      parent,
      position: [0, 0.01, i * 10],
      style: { color: '#3a4250', opacity: 0.5 },
    });
    gx.userData = { editorHelper: true };
    const gz = new THING.Box(0.08, 0.02, 120, {
      name: `grid-x-${i}`,
      parent,
      position: [i * 10, 0.01, 0],
      style: { color: '#3a4250', opacity: 0.5 },
    });
    gz.userData = { editorHelper: true };
  }
  return pad;
}

function frameCamera(app) {
  const cam = app?.camera;
  if (!cam) return;
  try {
    if (typeof cam.flyTo === 'function') {
      cam.flyTo({
        position: [48, 36, 48],
        target: [0, 6, 0],
        time: 0,
      });
      return;
    }
  } catch (_) {}
  try {
    cam.position = [48, 36, 48];
    if (typeof cam.lookAt === 'function') cam.lookAt([0, 6, 0]);
  } catch (_) {}
}

export async function bootEditor() {
  const THING = window.THING;
  if (!THING?.App) {
    setStatus('ThingJS 未加载');
    throw new Error('THING missing');
  }

  const app = createThingApp({ containerId: 'div3d' });
  applyEditorDefaults(app, { background: '#14181f' });
  const parent = resolveSceneParent(app);
  const root = new THING.Object3D({ name: 'mass-editor-root', parent });
  setupLights(THING, root);
  setupGround(THING, root);
  frameCamera(app);

  const gizmoMount = document.getElementById('axis-gizmo-mount');
  const axisGizmo = createAxisGizmo({
    app,
    mount: gizmoMount,
    getTarget: () => {
      const t = app?.camera?.target;
      if (!t) return [0, 6, 0];
      if (Array.isArray(t)) return t.slice(0, 3);
      return [num(t.x), num(t.y, 6), num(t.z)];
    },
    getDistance: () => {
      const cam = app?.camera;
      const ortho = Number(cam?.orthoDistance);
      if (ortho > 0) return ortho;
      const pos = readVec3(cam, 'position');
      const tgt = cam?.target ? readVec3(cam, 'target') : [0, 6, 0];
      return Math.hypot(pos[0] - tgt[0], pos[1] - tgt[1], pos[2] - tgt[2]) || 60;
    },
    onSnap: (axisId) => {
      resetScreenSpaceCalibration();
      setStatus(`视角对齐 ${axisId}`);
    },
  });

  // Reduce continuous micro-jitter from orbit damping
  try {
    const ctrl = app.camera?.control || app.camera?.controller || app.camera?.controls;
    if (ctrl) {
      if ('enableDamping' in ctrl) ctrl.enableDamping = false;
      if ('dampingFactor' in ctrl) ctrl.dampingFactor = 0;
    }
  } catch (_) {}

  /** @type {'translate'|'rotate'|'scale'|'box'|'cylinder'|'draw'} */
  let mode = 'translate';
  /** @type {number[][]} */
  let draftPoints = [];
  /** @type {any[]} */
  let draftMarkers = [];

  // forward decls filled after panel helpers exist
  let syncPanel = () => {};
  let xformGizmo = null;

  const store = createSceneStore(THING, root, {
    onPick: (id) => {
      if (xformGizmo?.isDragging?.()) return;
      if (!TRANSFORM_MODES.has(mode) && mode !== 'box' && mode !== 'cylinder') {
        /* draw mode: ignore object pick */
        if (mode === 'draw') return;
      }
      if (mode === 'box' || mode === 'cylinder' || mode === 'draw') return;
      store.select(id);
      syncPanel();
      xformGizmo?.refresh?.();
      setStatus(`选中 ${id}`);
    },
  });

  xformGizmo = createTransformGizmo({
    app,
    THING,
    parent: root,
    canvasEl: document.getElementById('div3d'),
    getTarget: () => store.getSelected(),
    onTransform: (patch) => {
      const id = store.getSelectedId();
      if (!id) return;
      store.applyLive(id, patch);
      syncPanel();
      xformGizmo?.refresh?.();
    },
    onCommit: () => {
      const id = store.getSelectedId();
      if (!id) return;
      store.commitLiveScale(id);
      syncPanel();
      xformGizmo?.refresh?.();
      setStatus(`已变换 ${id}`);
    },
  });
  xformGizmo.setTool('translate');
  xformGizmo.setVisible(true);

  let editModeApi = null;
  editModeApi = createEditMode({
    app,
    canvasEl: document.getElementById('div3d'),
    getTarget: () => store.getSelected(),
    onPatch: (patch) => {
      const id = store.getSelectedId();
      if (!id) return;
      // Size / points need rebuild
      store.update(id, patch);
      syncPanel();
      xformGizmo?.refresh?.();
    },
    onCommit: () => {
      syncPanel();
      editModeApi?.refresh?.();
      setStatus('组件编辑已应用');
    },
    onActiveChange: (on) => {
      document.body.classList.toggle('edit-mode', on);
      const bar = $('#edit-bar');
      const btn = $('#btn-edit-mode');
      if (bar) bar.classList.toggle('visible', on);
      if (btn) btn.textContent = on ? '编辑中…' : '进入编辑';
      if (on) {
        xformGizmo?.setVisible(false);
        setStatus('编辑模式：1 顶点 · 2 边 · 3 面 · Tab/Esc 退出');
      } else if (TRANSFORM_MODES.has(mode)) {
        xformGizmo?.setVisible(true);
        xformGizmo?.setTool(mode);
        setStatus('已退出编辑模式');
      }
      syncEditSelButtons();
    },
  });

  function syncEditSelButtons() {
    const m = editModeApi?.getSelectMode?.() || 'face';
    document.querySelectorAll('[data-edit-sel]').forEach((b) => {
      b.classList.toggle('active', b.getAttribute('data-edit-sel') === m);
    });
  }

  function enterEditMode() {
    if (!store.getSelectedId()) {
      setStatus('请先选中一个体块');
      return;
    }
    editModeApi?.setSelectMode('face');
    editModeApi?.setActive(true);
    syncEditSelButtons();
  }

  function exitEditMode() {
    editModeApi?.setActive(false);
  }

  const panel = {
    type: $('#prop-type'),
    id: $('#prop-id'),
    w: $('#prop-w'),
    h: $('#prop-h'),
    d: $('#prop-d'),
    radius: $('#prop-radius'),
    cylH: $('#prop-cyl-h'),
    extH: $('#prop-ext-h'),
    cx: $('#prop-cx'),
    cy: $('#prop-cy'),
    cz: $('#prop-cz'),
    yaw: $('#prop-yaw'),
    color: $('#prop-color'),
    boxFields: $('#fields-box'),
    cylFields: $('#fields-cyl'),
    extFields: $('#fields-ext'),
  };

  function clearDraftMarkers() {
    for (const m of draftMarkers) {
      try {
        if (typeof m.destroy === 'function') m.destroy();
        else if (m.parent) m.parent = null;
      } catch (_) {}
    }
    draftMarkers = [];
  }

  function addDraftMarker(xyz) {
    const m = new THING.Box(0.4, 0.4, 0.4, {
      name: `draft-pt-${draftMarkers.length}`,
      parent: root,
      position: [xyz[0], 0.2, xyz[2]],
      style: { color: '#4FC3F7', opacity: 0.95 },
    });
    m.userData = { editorHelper: true };
    draftMarkers.push(m);
  }

  function setMode(next) {
    mode = next;
    document.querySelectorAll('[data-mode]').forEach((btn) => {
      btn.classList.toggle('active', btn.getAttribute('data-mode') === mode);
    });
    if (mode !== 'draw') {
      draftPoints = [];
      clearDraftMarkers();
    }

    if (TRANSFORM_MODES.has(mode)) {
      if (!editModeApi?.isActive?.()) {
        xformGizmo?.setTool(mode);
        xformGizmo?.setVisible(true);
      }
    } else {
      xformGizmo?.setVisible(false);
      if (editModeApi?.isActive?.()) exitEditMode();
    }

    const tips = {
      translate: '移动：拖拽红/绿/蓝轴（或平面片）',
      rotate: '旋转：拖拽轴向环（Shift 吸附 5°）',
      scale: '缩放：拖拽轴向端点或中心白块',
      box: '点击地面放置立方体',
      cylinder: '点击地面放置圆柱',
      draw: '轮廓模式：地面加点，Enter / 双击完成拉升',
    };
    setStatus(tips[mode] || mode);
  }

  function syncPanelImpl() {
    const obj = store.getSelected();
    const empty = !obj;
    $('#props').classList.toggle('disabled', empty);
    if (empty) {
      panel.type.textContent = '—';
      panel.id.textContent = '—';
      return;
    }
    const ud = obj.userData || {};
    const type = ud.editorType;
    const pos = readVec3(obj, 'position');
    panel.type.textContent = type;
    panel.id.textContent = ud.editorId || obj.name;
    panel.cx.value = pos[0].toFixed(2);
    panel.cy.value = pos[1].toFixed(2);
    panel.cz.value = pos[2].toFixed(2);
    panel.yaw.value = num(ud.yaw, 0).toFixed(1);
    panel.color.value = ud.color || '#F2F2F0';

    panel.boxFields.hidden = type !== 'box';
    panel.cylFields.hidden = type !== 'cylinder';
    panel.extFields.hidden = type !== 'extrude';

    if (type === 'box') {
      panel.w.value = num(ud.size?.w, 1);
      panel.h.value = num(ud.size?.h, 1);
      panel.d.value = num(ud.size?.d, 1);
    } else if (type === 'cylinder') {
      panel.radius.value = num(ud.size?.radius, 1);
      panel.cylH.value = num(ud.size?.height, 1);
    } else if (type === 'extrude') {
      panel.extH.value = num(ud.size?.height, 1);
    }
  }
  syncPanel = syncPanelImpl;

  function applyPanel() {
    const id = store.getSelectedId();
    if (!id) return;
    const obj = store.get(id);
    if (!obj) return;
    const type = obj.userData?.editorType;
    const patch = {
      position: [num(panel.cx.value), num(panel.cy.value), num(panel.cz.value)],
      yaw: num(panel.yaw.value),
      angles: [
        num(obj.userData?.angles?.[0], 0),
        num(panel.yaw.value),
        num(obj.userData?.angles?.[2], 0),
      ],
      color: panel.color.value || '#F2F2F0',
    };
    if (type === 'box') {
      patch.w = Math.max(0.05, num(panel.w.value, 1));
      patch.h = Math.max(0.05, num(panel.h.value, 1));
      patch.d = Math.max(0.05, num(panel.d.value, 1));
    } else if (type === 'cylinder') {
      patch.radius = Math.max(0.05, num(panel.radius.value, 1));
      patch.height = Math.max(0.05, num(panel.cylH.value, 1));
    } else if (type === 'extrude') {
      patch.height = Math.max(0.05, num(panel.extH.value, 1));
    }
    store.update(id, patch);
    syncPanel();
    xformGizmo?.refresh?.();
    setStatus(`已更新 ${id}`);
  }

  function placeAt(type, worldXZ) {
    const [x, , z] = worldXZ;
    if (type === 'box') {
      const h = 18;
      const obj = store.add({
        type: 'box',
        id: uid('box'),
        w: 12,
        h,
        d: 10,
        position: [x, h * 0.5, z],
      });
      store.select(obj.userData.editorId);
    } else if (type === 'cylinder') {
      const h = 16;
      const obj = store.add({
        type: 'cylinder',
        id: uid('cyl'),
        radius: 4,
        height: h,
        position: [x, h * 0.5, z],
      });
      store.select(obj.userData.editorId);
    }
    syncPanel();
    setMode('translate');
  }

  function finishExtrude() {
    if (draftPoints.length < 3) {
      setStatus('至少需要 3 个轮廓点');
      return;
    }
    const hInput = window.prompt('拉升高度', '10');
    if (hInput == null) return;
    const height = Math.max(0.05, num(hInput, 10));
    // Convert world XZ points → local plan relative to centroid
    let cx = 0;
    let cz = 0;
    for (const p of draftPoints) {
      cx += p[0];
      cz += p[1];
    }
    cx /= draftPoints.length;
    cz /= draftPoints.length;
    const points = draftPoints.map((p) => [p[0] - cx, p[1] - cz]);
    try {
      const obj = store.add({
        type: 'extrude',
        id: uid('ext'),
        points,
        height,
        position: [cx, 0, cz],
      });
      store.select(obj.userData.editorId);
      syncPanel();
      setStatus(`已创建轮廓拉升 ${obj.userData.editorId}`);
    } catch (err) {
      console.error(err);
      setStatus(`Extrude 失败：${err?.message || err}`);
    }
    draftPoints = [];
    clearDraftMarkers();
    setMode('translate');
  }

  function onCanvasClick(ev) {
    if (ev.button !== 0) return;
    if (xformGizmo?.isDragging?.()) return;

    const hit = groundHit(app, ev.clientX, ev.clientY);

    let pickedId = null;
    try {
      if (typeof app.camera?.pick === 'function') {
        const r = app.camera.pick(ev.clientX, ev.clientY);
        const o = r?.object || r;
        if (o?.userData?.transformHandle || o?.userData?.transformGizmo) return;
        const id = o?.userData?.editorId;
        if (id) pickedId = id;
      }
    } catch (_) {}

    try {
      const obj = ev.object || ev.target;
      if (obj?.userData?.transformHandle) return;
      if (obj?.userData?.editorId) pickedId = obj.userData.editorId;
    } catch (_) {}

    if (TRANSFORM_MODES.has(mode)) {
      if (pickedId) {
        store.select(pickedId);
        syncPanel();
        xformGizmo?.refresh?.();
        setStatus(`选中 ${pickedId}`);
      }
      return;
    }

    if (mode === 'box' || mode === 'cylinder') {
      if (!hit) {
        setStatus('未点到地面，请点击网格平面');
        return;
      }
      placeAt(mode, hit);
      return;
    }

    if (mode === 'draw') {
      if (!hit) {
        setStatus('未点到地面');
        return;
      }
      draftPoints.push([hit[0], hit[2]]);
      addDraftMarker(hit);
      setStatus(`轮廓点 ${draftPoints.length}（Enter 完成）`);
    }
  }

  function onDblClick(ev) {
    if (mode === 'draw' && draftPoints.length >= 3) {
      ev.preventDefault();
      finishExtrude();
    }
  }

  // Bind object click when created — also listen at app level
  const canvas = document.getElementById('div3d');
  canvas.addEventListener('click', onCanvasClick);
  canvas.addEventListener('dblclick', onDblClick);

  try {
    app.on?.('click', (ev) => {
      const obj = ev?.object;
      if (obj?.userData?.transformHandle || obj?.userData?.transformGizmo) return;
      const id = obj?.userData?.editorId;
      if (!id) return;
      if (!TRANSFORM_MODES.has(mode)) return;
      store.select(id);
      syncPanel();
      xformGizmo?.refresh?.();
      setStatus(`选中 ${id}`);
    });
  } catch (_) {}

  window.addEventListener('keydown', (ev) => {
    if (ev.target && /INPUT|TEXTAREA|SELECT/.test(ev.target.tagName)) return;
    const key = ev.key.length === 1 ? ev.key.toLowerCase() : ev.key;

    if (key === 'g') {
      if (editModeApi?.isActive?.()) exitEditMode();
      setMode('translate');
      return;
    }
    if (key === 'r') {
      if (editModeApi?.isActive?.()) exitEditMode();
      setMode('rotate');
      return;
    }
    if (key === 's' && !ev.ctrlKey && !ev.metaKey) {
      if (editModeApi?.isActive?.()) exitEditMode();
      setMode('scale');
      return;
    }
    if (key === 'tab' || ev.key === 'Tab') {
      ev.preventDefault();
      if (editModeApi?.isActive?.()) exitEditMode();
      else enterEditMode();
      return;
    }
    if (editModeApi?.isActive?.()) {
      if (key === '1') {
        editModeApi.setSelectMode('vert');
        syncEditSelButtons();
        setStatus('选择模式：顶点');
        return;
      }
      if (key === '2') {
        editModeApi.setSelectMode('edge');
        syncEditSelButtons();
        setStatus('选择模式：边');
        return;
      }
      if (key === '3') {
        editModeApi.setSelectMode('face');
        syncEditSelButtons();
        setStatus('选择模式：面');
        return;
      }
    }

    if (ev.key === 'Enter' && mode === 'draw') {
      finishExtrude();
      return;
    }
    if (ev.key === 'Escape') {
      if (editModeApi?.isActive?.()) {
        exitEditMode();
        return;
      }
      draftPoints = [];
      clearDraftMarkers();
      setMode('translate');
      return;
    }
    if ((ev.key === 'Delete' || ev.key === 'Backspace') && store.getSelectedId()) {
      const id = store.getSelectedId();
      store.remove(id);
      syncPanel();
      xformGizmo?.refresh?.();
      setStatus(`已删除 ${id}`);
      return;
    }
    // nudge
    const step = ev.shiftKey ? 0.25 : 1;
    const id = store.getSelectedId();
    if (!id) return;
    const obj = store.get(id);
    if (!obj) return;
    const pos = readVec3(obj, 'position');
    let moved = false;
    if (ev.key === 'ArrowLeft') {
      pos[0] -= step;
      moved = true;
    }
    if (ev.key === 'ArrowRight') {
      pos[0] += step;
      moved = true;
    }
    if (ev.key === 'ArrowUp') {
      pos[2] -= step;
      moved = true;
    }
    if (ev.key === 'ArrowDown') {
      pos[2] += step;
      moved = true;
    }
    if (ev.key === 'PageUp') {
      pos[1] += step;
      moved = true;
    }
    if (ev.key === 'PageDown') {
      pos[1] -= step;
      moved = true;
    }
    if (moved) {
      ev.preventDefault();
      store.applyLive(id, { position: pos });
      syncPanel();
      xformGizmo?.refresh?.();
    }
  });

  // Toolbar
  document.querySelectorAll('[data-mode]').forEach((btn) => {
    btn.addEventListener('click', () => setMode(btn.getAttribute('data-mode')));
  });

  $('#btn-apply')?.addEventListener('click', applyPanel);
  $('#btn-edit-mode')?.addEventListener('click', () => {
    if (editModeApi?.isActive?.()) exitEditMode();
    else enterEditMode();
  });
  $('#btn-edit-exit')?.addEventListener('click', () => exitEditMode());
  document.querySelectorAll('[data-edit-sel]').forEach((btn) => {
    btn.addEventListener('click', () => {
      editModeApi?.setSelectMode(btn.getAttribute('data-edit-sel'));
      syncEditSelButtons();
    });
  });
  $('#btn-delete')?.addEventListener('click', () => {
    const id = store.getSelectedId();
    if (!id) return;
    store.remove(id);
    syncPanel();
    xformGizmo?.refresh?.();
    setStatus(`已删除 ${id}`);
  });

  $('#btn-export-json')?.addEventListener('click', () => {
    downloadSceneJson(store.toJSON());
    setStatus('已下载 mass-scene.json');
  });

  $('#btn-export-glb')?.addEventListener('click', async () => {
    try {
      await exportRootGlb(app, root, 'mass-model.glb');
      setStatus('已导出 GLB');
    } catch (err) {
      console.error(err);
      setStatus(`GLB 失败：${err?.message || err}`);
    }
  });

  const handoffModal = $('#handoff-modal');
  const REF_VIEWPOINTS = [
    { value: '', label: '自动' },
    { value: 'front', label: '正立面' },
    { value: 'rear', label: '背立面' },
    { value: 'left', label: '左立面' },
    { value: 'right', label: '右立面' },
    { value: 'side', label: '侧立面' },
    { value: 'iso', label: '轴测/斜视' },
    { value: 'plan', label: '平面' },
    { value: 'detail', label: '细部' },
  ];
  const VP_RANK = { front: 0, iso: 1, side: 2, left: 3, right: 4, rear: 5, plan: 6, detail: 7 };
  let handoffRefObjectUrls = [];

  function guessViewpointFromName(name) {
    const stem = String(name || '').replace(/\.[^.]+$/, '').toLowerCase();
    const tokens = new Set(stem.split(/[^a-z0-9]+/).filter(Boolean));
    const rules = [
      ['rear', ['rear', 'back', 'hou', 'bei']],
      ['left', ['left', 'zuo']],
      ['right', ['right', 'you']],
      ['side', ['side', 'end', 'ce']],
      ['front', ['front', 'zheng']],
      ['iso', ['iso', 'axon', 'oblique']],
      ['plan', ['plan', 'top']],
      ['detail', ['detail', 'close', 'zoom']],
    ];
    for (const [label, keys] of rules) {
      for (const k of keys) {
        if (tokens.has(k) || stem === k || stem.startsWith(`${k}-`) || stem.endsWith(`-${k}`)) {
          return label;
        }
      }
    }
    return '';
  }

  function revokeHandoffThumbs() {
    for (const u of handoffRefObjectUrls) {
      try { URL.revokeObjectURL(u); } catch (_) {}
    }
    handoffRefObjectUrls = [];
  }

  function sortReferenceFiles(files) {
    return [...files].sort((a, b) => {
      const va = guessViewpointFromName(a.name);
      const vb = guessViewpointFromName(b.name);
      const ra = va in VP_RANK ? VP_RANK[va] : 50;
      const rb = vb in VP_RANK ? VP_RANK[vb] : 50;
      if (ra !== rb) return ra - rb;
      return String(a.name).localeCompare(String(b.name));
    });
  }

  function assignHandoffFiles(files) {
    const input = $('#handoff-ref');
    if (!input) return;
    const dt = new DataTransfer();
    for (const f of files) dt.items.add(f);
    input.files = dt.files;
  }

  function renderHandoffRefList() {
    const input = $('#handoff-ref');
    const list = $('#handoff-ref-list');
    if (!list) return;
    revokeHandoffThumbs();
    list.innerHTML = '';
    let files = input?.files ? Array.from(input.files) : [];
    if (files.length > 1) {
      const sorted = sortReferenceFiles(files);
      const sameOrder = sorted.every((f, i) => f === files[i]);
      if (!sameOrder) {
        assignHandoffFiles(sorted);
        files = sorted;
      }
    }
    files.forEach((file, i) => {
      const li = document.createElement('li');
      const idx = document.createElement('span');
      idx.className = 'idx';
      idx.textContent = String(i + 1);

      const thumb = document.createElement('img');
      thumb.className = 'thumb';
      thumb.alt = '';
      const url = URL.createObjectURL(file);
      handoffRefObjectUrls.push(url);
      thumb.src = url;

      const name = document.createElement('span');
      name.className = 'name';
      name.title = file.name;
      name.appendChild(document.createTextNode(file.name));
      if (i === 0) {
        const badge = document.createElement('span');
        badge.className = 'badge';
        badge.textContent = '主图';
        name.appendChild(badge);
      }

      const guessed = guessViewpointFromName(file.name);
      const sel = document.createElement('select');
      sel.setAttribute('data-ref-i', String(i));
      sel.setAttribute('aria-label', `视角 ${file.name}`);
      for (const opt of REF_VIEWPOINTS) {
        const o = document.createElement('option');
        o.value = opt.value;
        o.textContent = opt.label;
        if (guessed && opt.value === guessed) o.selected = true;
        sel.appendChild(o);
      }
      // Prefer explicit guess over blank "自动" so backend gets viewpoint tags
      if (guessed) sel.value = guessed;

      li.append(idx, thumb, name, sel);
      list.appendChild(li);
    });
  }

  function collectHandoffReferences() {
    const input = $('#handoff-ref');
    const files = input?.files ? Array.from(input.files) : [];
    return files.map((file, i) => {
      const sel = $(`#handoff-ref-list select[data-ref-i="${i}"]`);
      let viewpoint = (sel?.value || '').trim();
      if (!viewpoint) viewpoint = guessViewpointFromName(file.name);
      return { file, viewpoint };
    });
  }

  $('#handoff-ref')?.addEventListener('change', () => renderHandoffRefList());

  function syncHandoffModalForProject() {
    const locked = window.__lockedProjectCase;
    const hasRef = Boolean(window.__projectHasReference);
    const caseRow = $('#handoff-case-row');
    const refBlock = $('#handoff-ref-block');
    const forceRow = $('#handoff-force-row');
    const summary = $('#handoff-locked-summary');
    const desc = $('#handoff-desc');
    const caseLabel = $('#handoff-locked-case-label');
    const refLabel = $('#handoff-locked-ref-label');
    const title = $('#handoff-title');

    if (locked) {
      if (caseRow) caseRow.style.display = 'none';
      if (forceRow) forceRow.style.display = 'none';
      // 项目管理已建项目：不再要求填个案名/传参考图
      if (refBlock) refBlock.style.display = 'none';
      if (summary) {
        summary.removeAttribute('hidden');
        if (caseLabel) caseLabel.textContent = locked;
        if (refLabel) {
          refLabel.textContent = hasRef
            ? '参考图已在项目管理中上传，将直接沿用，无需再传。'
            : '将沿用项目管理中的参考图；若列表里还没有图，请先回项目页补传后再交接。';
        }
      }
      if (desc) {
        desc.innerHTML =
          `确认将当前体块交接并冻结到 <code>workspace/${locked}</code>。Agent 从 <b>structural-pass</b> 起做结构 → 造型 → 材质。`;
      }
      if (title) title.textContent = '确认交接 · 生成三维';
    } else {
      if (caseRow) caseRow.style.display = '';
      if (refBlock) refBlock.style.display = '';
      if (forceRow) forceRow.style.display = 'flex';
      summary?.setAttribute('hidden', '');
      if (desc) {
        desc.innerHTML =
          '体块将冻结并写入 <code>workspace/&lt;case&gt;</code>。Cursor Agent 从 <b>structural-pass</b> 开始做结构 → 造型 → 材质（跳过体块阶段）。';
      }
      if (title) title.textContent = '下一步 · 接入 img2thingjs';
    }
  }

  async function probeProjectReference(caseName) {
    const params = new URLSearchParams(window.location.search);
    const user =
      (params.get('user') || window.__lockedProjectUser || 'admin').trim().toLowerCase() ||
      'admin';
    const urls = [
      `/case/${encodeURIComponent(user)}/${encodeURIComponent(caseName)}/reference.png`,
      `/img2-editor/case/${encodeURIComponent(user)}/${encodeURIComponent(caseName)}/reference.png`,
      // legacy flat paths (serve.py tries admin then test)
      `/case/${encodeURIComponent(caseName)}/reference.png`,
      `/img2-editor/case/${encodeURIComponent(caseName)}/reference.png`,
    ];
    for (const url of urls) {
      try {
        let r = await fetch(url, { method: 'HEAD', cache: 'no-store' });
        if (r.ok) return true;
      } catch (_) {}
      try {
        // serve.py 原先可能不支持 HEAD；用 GET 探测
        const r = await fetch(url, {
          method: 'GET',
          cache: 'no-store',
          headers: { Range: 'bytes=0-16' },
        });
        if (r.ok || r.status === 206) return true;
      } catch (_) {}
    }
    return false;
  }

  async function applyLockedProjectCase() {
    const params = new URLSearchParams(window.location.search);
    const locked = (params.get('case') || params.get('project') || '').trim();
    let lockedUser = (params.get('user') || '').trim().toLowerCase();
    const isAllowedUser = (id) =>
      id === 'admin' ||
      id === 'test' ||
      id === 'opc' ||
      /^opc-u-[a-f0-9]{12}$/.test(id);
    if (!isAllowedUser(lockedUser)) {
      try {
        const r = await fetch('/api/auth', { credentials: 'include', cache: 'no-store' });
        const j = await r.json();
        const id = j?.user?.id;
        if (isAllowedUser(id)) lockedUser = id;
      } catch (_) {}
    }
    if (isAllowedUser(lockedUser)) {
      window.__lockedProjectUser = lockedUser;
    }
    if (!locked) return;
    window.__lockedProjectCase = locked;
    const caseInput = $('#handoff-case');
    if (caseInput) {
      caseInput.value = locked;
      caseInput.readOnly = true;
      caseInput.title = '项目名已由项目管理锁定';
    }
    const force = $('#handoff-force');
    if (force) force.checked = false;
    window.__projectHasReference = await probeProjectReference(locked);
    syncHandoffModalForProject();
    const nextBtn = $('#btn-next');
    if (nextBtn) {
      nextBtn.textContent = '下一步 · 生成三维';
      nextBtn.title = '交接体块并直接进入工作流（沿用项目主参考图）';
    }
    setStatus(`已锁定项目 ${locked}`);
  }
  void applyLockedProjectCase();

  function openHandoffWorkflow(url) {
    const caseName = (
      $('#handoff-case')?.value ||
      window.__lockedProjectCase ||
      ''
    ).trim();
    try {
      if (window.top && window.top !== window && caseName) {
        window.top.location.href = `/work?case=${encodeURIComponent(caseName)}&autoContinue=1`;
        return;
      }
    } catch (_) {}
    const target = url || window.__handoffPreviewUrl;
    if (!target) {
      setStatus('尚无工作流地址');
      return;
    }
    window.location.href = target;
  }
  $('#handoff-open')?.addEventListener('click', () => openHandoffWorkflow());

  async function runHandoff(opts = {}) {
    const silent = !!opts.silent;
    const locked = window.__lockedProjectCase;
    const caseName = ($('#handoff-case')?.value || locked || '').trim();
    if (!caseName) {
      setStatus('请填写个案名');
      return false;
    }
    if (locked && caseName !== locked) {
      setStatus(`个案名已锁定为 ${locked}`);
      return false;
    }
    const referenceFiles = collectHandoffReferences();
    // 从项目管理进入：沿用 workspace 已有 reference.png（用户上传的第一张主参考）
    const allowReuseRef = Boolean(locked);
    if (!referenceFiles.length && !allowReuseRef) {
      setStatus('请先选择参考图（至少一张立面/效果图），否则预览只能显示占位色块');
      return false;
    }
    const force = locked ? false : !!$('#handoff-force')?.checked;
    const autoOpen =
      opts.autoOpen != null
        ? !!opts.autoOpen
        : !!$('#handoff-auto-open')?.checked;
    const btn = $('#handoff-run');
    const nextBtn = $('#btn-next');
    if (btn) btn.disabled = true;
    if (nextBtn) nextBtn.disabled = true;
    setStatus(
      referenceFiles.length
        ? `正在交接 img2thingjs（${referenceFiles.length} 张参考图）…`
        : `正在交接并进入工作流（沿用项目主参考图）…`,
    );
    try {
      const data = await handoffToImg2thingjs({
        app,
        root,
        scene: store.toJSON(),
        caseName,
        user: window.__lockedProjectUser || undefined,
        referenceFiles,
        force,
      });
      const promptEl = $('#handoff-prompt');
      const resultBox = $('#handoff-result');
      if (promptEl) promptEl.value = data.prompt || data.agentContinue || '';
      if (!silent) {
        resultBox?.removeAttribute('hidden');
        $('#handoff-copy')?.removeAttribute('hidden');
      }
      const handoffUser = data.user || window.__lockedProjectUser || 'admin';
      const previewUrl =
        data.previewUrl ||
        (data.case
          ? `/img2-editor/case/${encodeURIComponent(handoffUser)}/${encodeURIComponent(data.case)}/preview.html?pass=structural-pass&from=editor`
          : '');
      window.__handoffPreviewUrl = previewUrl;
      const openBtn = $('#handoff-open');
      const hint = $('#handoff-preview-hint');
      if (!silent && previewUrl && data.previewReady !== false) {
        openBtn?.removeAttribute('hidden');
        if (hint) {
          hint.removeAttribute('hidden');
          hint.innerHTML = `工作流页：<a href="${previewUrl}" style="color:var(--accent-hi)">${previewUrl}</a>（体块已冻结 · 从 structural-pass 继续）`;
        }
      }
      try {
        await navigator.clipboard.writeText(promptEl?.value || '');
      } catch (_) {}
      if (autoOpen) {
        setStatus(`交接成功 → 正在进入工作流 ${data.workspace || caseName}…`);
        // 项目管理锁定：直接进 Agent 工作流，不再停在确认弹窗
        setTimeout(() => openHandoffWorkflow(previewUrl), silent ? 200 : 600);
      } else if (!silent) {
        setStatus(
          `交接成功 → ${data.workspace}（可点「进入工作流」或复制提示词给 Cursor）`,
        );
      }
      return true;
    } catch (err) {
      console.error(err);
      const msg = String(err?.message || err);
      if (/failed to fetch/i.test(msg)) {
        setStatus(
          '交接失败：无法连接编辑器服务 — 请确认已启动 python editor/serve.py --port 8787 后刷新重试',
        );
      } else {
        setStatus(`交接失败：${msg}`);
      }
      return false;
    } finally {
      if (btn) btn.disabled = false;
      if (nextBtn) nextBtn.disabled = false;
    }
  }

  $('#btn-next')?.addEventListener('click', async () => {
    if (editModeApi?.isActive?.()) exitEditMode();
    const locked = window.__lockedProjectCase;
    // 项目管理进入：点下一步直接交接并进入工作流，无需确认弹窗
    if (locked) {
      const caseInput = $('#handoff-case');
      if (caseInput) {
        caseInput.value = locked;
        caseInput.readOnly = true;
      }
      await runHandoff({ silent: true, autoOpen: true });
      return;
    }
    const def = `editor-mass-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}`;
    const caseInput = $('#handoff-case');
    if (caseInput && !caseInput.value) caseInput.value = def;
    $('#handoff-result')?.setAttribute('hidden', '');
    $('#handoff-copy')?.setAttribute('hidden', '');
    $('#handoff-open')?.setAttribute('hidden', '');
    const hint = $('#handoff-preview-hint');
    if (hint) {
      hint.setAttribute('hidden', '');
      hint.textContent = '';
    }
    window.__handoffPreviewUrl = '';
    syncHandoffModalForProject();
    renderHandoffRefList();
    handoffModal?.classList.add('open');
    handoffModal?.setAttribute('aria-hidden', 'false');
  });
  $('#handoff-cancel')?.addEventListener('click', () => {
    handoffModal?.classList.remove('open');
    handoffModal?.setAttribute('aria-hidden', 'true');
  });
  $('#handoff-copy')?.addEventListener('click', async () => {
    const text = $('#handoff-prompt')?.value || '';
    try {
      await navigator.clipboard.writeText(text);
      setStatus('接续提示词已复制');
    } catch (_) {
      setStatus('复制失败，请手动全选 textarea');
    }
  });

  $('#handoff-run')?.addEventListener('click', async () => {
    await runHandoff({ silent: false });
  });

  $('#btn-save')?.addEventListener('click', async () => {
    try {
      const res = await fetch('/api/scene', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(store.toJSON()),
      });
      const data = await res.json();
      if (!res.ok || data.ok === false) throw new Error(data.error || res.status);
      setStatus(`已保存 → scenes/latest.json`);
    } catch (err) {
      setStatus(`保存失败：${err?.message || err}`);
    }
  });

  $('#btn-load')?.addEventListener('click', async () => {
    try {
      const res = await fetch('/api/scene');
      const data = await res.json();
      if (!data.scene) {
        setStatus('没有已保存场景');
        return;
      }
      store.fromJSON(data.scene);
      if (store.list().length) store.select(store.list()[0]);
      syncPanel();
      xformGizmo?.refresh?.();
      setStatus(`已加载 ${data.scene.objects?.length || 0} 个体块`);
    } catch (err) {
      setStatus(`加载失败：${err?.message || err}`);
    }
  });

  $('#btn-import-json')?.addEventListener('change', async (ev) => {
    const file = ev.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const doc = JSON.parse(text);
      store.fromJSON(doc);
      if (store.list().length) store.select(store.list()[0]);
      syncPanel();
      xformGizmo?.refresh?.();
      setStatus(`已导入 ${doc.objects?.length || 0} 个体块`);
    } catch (err) {
      setStatus(`导入失败：${err?.message || err}`);
    }
    ev.target.value = '';
  });

  // Seed demo box so the page isn't empty
  store.add({
    type: 'box',
    id: 'box-demo',
    w: 12,
    h: 18,
    d: 10,
    position: [0, 9, 0],
  });
  store.select('box-demo');
  syncPanel();
  setMode('translate');
  setStatus('就绪 — G/R/S 切换移动/旋转/缩放');

  window.__MASS_EDITOR = {
    app,
    root,
    store,
    setMode,
    axisGizmo,
    xformGizmo,
    editMode: editModeApi,
  };
}

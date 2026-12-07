/**
 * Preview rooftop-antenna controller: roof plane, place/clear, click fallback, persist.
 */

import { createRooftopAntenna, transformRooftopAntenna } from './antennaTemplate.js';

function num(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function readVec3(obj, key = 'position') {
  const v = obj?.[key];
  if (Array.isArray(v) && v.length >= 3) return [num(v[0]), num(v[1]), num(v[2])];
  if (v && typeof v === 'object') return [num(v.x), num(v.y), num(v.z)];
  return [0, 0, 0];
}

function readSize(obj) {
  const stored = obj?.userData?.massingSize;
  if (stored) {
    return {
      w: Math.abs(num(stored.w, 1)),
      h: Math.abs(num(stored.h, 1)),
      d: Math.abs(num(stored.d, 1)),
    };
  }
  try {
    const bb = obj?.boundingBox || obj?.getBoundingBox?.();
    if (bb) {
      const min = bb.min || bb[0];
      const max = bb.max || bb[1];
      if (min && max) {
        const mn = Array.isArray(min) ? min : [min.x, min.y, min.z];
        const mx = Array.isArray(max) ? max : [max.x, max.y, max.z];
        return {
          w: Math.abs(num(mx[0]) - num(mn[0])) || 1,
          h: Math.abs(num(mx[1]) - num(mn[1])) || 1,
          d: Math.abs(num(mx[2]) - num(mn[2])) || 1,
        };
      }
    }
  } catch (_) {}
  const sc = readVec3(obj, 'scale');
  return {
    w: Math.abs(sc[0]) || 1,
    h: Math.abs(sc[1]) || 1,
    d: Math.abs(sc[2]) || 1,
  };
}

/**
 * Resolve roof deck from factory nodes (floor footprint + tallest mass top).
 */
export function resolveRoofPlane(root) {
  const nodes = root?.userData?.sculptRuntime?.nodes || {};
  const floor = nodes.floor;
  const masses = Object.entries(nodes).filter(([k]) =>
    /^(mass-|box-)/i.test(k) && !/facade|relief|cue|floor/i.test(k),
  );

  let centerX = 0;
  let centerZ = 0;
  let width = 20;
  let depth = 16;
  let roofY = 20;

  if (floor) {
    const pos = readVec3(floor, 'position');
    const size = readSize(floor);
    centerX = pos[0];
    centerZ = pos[2];
    width = Math.max(4, size.w);
    depth = Math.max(4, size.d);
  }

  let maxTop = 0;
  for (const [, obj] of masses) {
    const pos = readVec3(obj, 'position');
    const size = readSize(obj);
    const top = pos[1] + size.h * 0.5;
    if (top > maxTop) maxTop = top;
    if (!floor && /mass-tower|mass-main|box-demo/i.test(obj?.name || '')) {
      centerX = pos[0];
      centerZ = pos[2];
      width = Math.max(4, size.w);
      depth = Math.max(4, size.d);
    }
  }
  if (maxTop > 0.5) roofY = maxTop;
  else if (floor) {
    const pos = readVec3(floor, 'position');
    const size = readSize(floor);
    roofY = pos[1] + size.h * 0.5 + 18;
  }

  return {
    width,
    depth,
    centerX,
    centerZ,
    roofY,
  };
}

function nextId(devices) {
  let max = 0;
  for (const d of devices) {
    const m = String(d.id || '').match(/(\d+)$/);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `A-${String(max + 1).padStart(2, '0')}`;
}

function disposeGroup(group) {
  if (!group) return;
  try {
    if (typeof group.traverse === 'function') {
      group.traverse((o) => {
        if (o?.geometry?.dispose) o.geometry.dispose();
        if (o?.material?.dispose) o.material.dispose();
      });
    }
  } catch (_) {}
  try {
    if (typeof group.destroy === 'function') group.destroy();
    else if (group.parent) group.parent = null;
  } catch (_) {}
}

function getTHREE() {
  return window.THREE || window.THING?.THREE || null;
}

function getThreeCamera(app) {
  const cam = app?.camera;
  const candidates = [
    cam,
    cam?.camera,
    cam?._camera,
    cam?.threeCamera,
    cam?.base,
    app?.view?.camera,
  ];
  for (const c of candidates) {
    if (!c) continue;
    if (c.isPerspectiveCamera || c.isOrthographicCamera) return c;
    if (c.projectionMatrix && (c.matrixWorldInverse || c.matrixWorld)) return c;
  }
  return null;
}

function getViewportRect(app) {
  const host =
    app?.container ||
    document.getElementById('thingjs-container') ||
    document.body;
  try {
    const canvas = host?.querySelector?.('canvas') || (host?.tagName === 'CANVAS' ? host : null);
    if (canvas?.getBoundingClientRect) {
      const r = canvas.getBoundingClientRect();
      if (r.width > 2 && r.height > 2) return r;
    }
  } catch (_) {}
  return host?.getBoundingClientRect?.() || null;
}

function intersectRoofPlane(app, clientX, clientY, roofY) {
  const THREE = getTHREE();
  const camera = getThreeCamera(app);
  const rect = getViewportRect(app);
  if (!THREE || !camera || !rect) return null;
  const ndcX = ((clientX - rect.left) / rect.width) * 2 - 1;
  const ndcY = -((clientY - rect.top) / rect.height) * 2 + 1;
  const origin = new THREE.Vector3();
  const direction = new THREE.Vector3();
  if (camera.isOrthographicCamera) {
    origin.set(ndcX, ndcY, -1).unproject(camera);
    direction.set(0, 0, -1).transformDirection(camera.matrixWorld);
  } else {
    origin.setFromMatrixPosition(camera.matrixWorld);
    direction.set(ndcX, ndcY, 0.5).unproject(camera).sub(origin).normalize();
  }
  if (Math.abs(direction.y) < 1e-8) return null;
  const t = (roofY - origin.y) / direction.y;
  if (t < 0 || t > 1e6) return null;
  return {
    x: origin.x + direction.x * t,
    y: roofY,
    z: origin.z + direction.z * t,
  };
}

/**
 * @param {{
 *   app: object,
 *   getRoot: () => object,
 *   THING?: object,
 *   statusEl?: HTMLElement|null,
 *   onChange?: (doc: object) => void,
 * }} opts
 */
export function createRooftopAntennaController(opts) {
  const app = opts.app;
  const getRoot = opts.getRoot;
  const THING = opts.THING || window.THING;
  const statusEl = opts.statusEl || null;
  const groupMap = new Map();
  let devices = [];
  let docMeta = { schema: 'img2thingjs.rooftop-antennas.v1', devices: [] };
  let clickMode = false;
  let clickHandler = null;

  function setStatus(msg) {
    if (statusEl) statusEl.textContent = msg;
  }

  function clearMeshes() {
    const root = getRoot();
    const nodes = root?.userData?.sculptRuntime?.nodes;
    for (const [id, g] of groupMap) {
      disposeGroup(g);
      if (nodes && nodes[id]) delete nodes[id];
    }
    groupMap.clear();
  }

  function rebuild() {
    clearMeshes();
    const root = getRoot();
    if (!root || !THING) return;
    const roof = resolveRoofPlane(root);
    root.userData = root.userData || {};
    root.userData.sculptRuntime = root.userData.sculptRuntime || { nodes: {} };
    root.userData.sculptRuntime.nodes = root.userData.sculptRuntime.nodes || {};
    for (const d of devices) {
      const group = createRooftopAntenna(THING, { id: d.id, parent: root, scale: 1 });
      transformRooftopAntenna(group, {
        x: roof.centerX + d.x,
        y: roof.roofY,
        z: roof.centerZ + d.z,
        azimuth: d.azimuth,
        tilt: d.tilt,
      });
      groupMap.set(d.id, group);
      root.userData.sculptRuntime.nodes[d.id] = group;
    }
    docMeta = {
      ...docMeta,
      roof: {
        width: roof.width,
        depth: roof.depth,
        centerX: roof.centerX,
        centerZ: roof.centerZ,
        roofY: roof.roofY,
      },
      devices: devices.map((d) => ({ ...d })),
      updatedAt: new Date().toISOString(),
    };
    opts.onChange?.(docMeta);
  }

  function setDevices(next, meta = {}) {
    devices = Array.isArray(next) ? next.map((d) => ({ ...d })) : [];
    docMeta = { ...docMeta, ...meta, devices };
    rebuild();
  }

  function addManualAtClient(clientX, clientY) {
    const root = getRoot();
    const roof = resolveRoofPlane(root);
    const hit = intersectRoofPlane(app, clientX, clientY, roof.roofY);
    if (!hit) {
      setStatus('手点失败：未点到楼顶平面，请换个角度再点');
      return null;
    }
    const lx = hit.x - roof.centerX;
    const lz = hit.z - roof.centerZ;
    const halfW = roof.width / 2 - 0.6;
    const halfD = roof.depth / 2 - 0.6;
    if (Math.abs(lx) > halfW || Math.abs(lz) > halfD) {
      setStatus('手点失败：落点超出屋顶范围');
      return null;
    }
    const d = {
      id: nextId(devices),
      x: Math.round(lx * 100) / 100,
      z: Math.round(lz * 100) / 100,
      azimuth: 0,
      tilt: 6,
      source: 'manual',
    };
    devices = [...devices, d];
    rebuild();
    setStatus(`已手点放置 ${d.id} · 共 ${devices.length} 台`);
    return d;
  }

  function setClickMode(on) {
    clickMode = !!on;
    if (clickHandler) {
      window.removeEventListener('click', clickHandler, true);
      clickHandler = null;
    }
    if (!clickMode) return;
    clickHandler = (ev) => {
      const t = ev.target;
      if (t?.closest?.('button,a,input,label,.toolbar,.hud,.ref-panel')) return;
      ev.preventDefault();
      ev.stopPropagation();
      addManualAtClient(ev.clientX, ev.clientY);
    };
    window.addEventListener('click', clickHandler, true);
  }

  async function loadSaved() {
    try {
      const res = await fetch(`./rooftop-antennas.json?t=${Date.now()}`, { cache: 'no-store' });
      if (!res.ok) return false;
      const data = await res.json();
      if (!data || !Array.isArray(data.devices)) return false;
      setDevices(data.devices, data);
      setStatus(`已加载楼顶基站 ${data.devices.length} 台`);
      return true;
    } catch (_) {
      return false;
    }
  }

  return {
    getDevices: () => devices.slice(),
    getDoc: () => ({ ...docMeta, devices: devices.slice() }),
    getRoof: () => resolveRoofPlane(getRoot()),
    setDevices,
    rebuild,
    clear() {
      devices = [];
      rebuild();
      setStatus('已清除楼顶基站');
    },
    setClickMode,
    isClickMode: () => clickMode,
    addManualAtClient,
    loadSaved,
    dispose() {
      setClickMode(false);
      clearMeshes();
    },
  };
}

export function fileToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('读图失败'));
    reader.readAsDataURL(file);
  });
}

export function inferCaseFromLocation(loc = location) {
  const path = loc.pathname || '';
  const m = path.match(/\/case\/(admin|test)\/([^/?#]+)/);
  if (m) {
    try {
      return { userId: m[1], caseName: decodeURIComponent(m[2]) };
    } catch (_) {
      return { userId: m[1], caseName: m[2] };
    }
  }
  const parts = path.split('/').filter(Boolean);
  const idx = parts.indexOf('case');
  if (idx >= 0 && parts[idx + 1]) {
    return { userId: 'admin', caseName: parts[idx + 1] };
  }
  return { userId: '', caseName: '' };
}

/**
 * Read sidebar LLM prefs from localStorage (same origin as ChatApp).
 */
export function readBrowserLlm(userId, caseName) {
  const uid = String(userId || 'admin').trim().toLowerCase() || 'admin';
  const suffix = uid === 'admin' || uid === 'test' ? `.${uid}` : '';
  const pickCreds = (o) => {
    if (!o || typeof o !== 'object') return null;
    const apiKey = String(o.apiKey || '').trim();
    const baseURL = String(o.baseURL || '').trim();
    const model = String(o.model || '').trim();
    if (!apiKey && !model) return null;
    return { apiKey, baseURL, model };
  };
  try {
    if (caseName) {
      const rawMap = localStorage.getItem(`skillagent.llmByCase${suffix}`);
      if (rawMap) {
        const map = JSON.parse(rawMap);
        const fromCase = pickCreds(map?.[caseName]);
        if (fromCase) return fromCase;
      }
    }
    const raw = localStorage.getItem(`skillagent.llm${suffix}`);
    if (raw) {
      const fromGlobal = pickCreds(JSON.parse(raw));
      if (fromGlobal) return fromGlobal;
    }
  } catch (_) {}
  return null;
}

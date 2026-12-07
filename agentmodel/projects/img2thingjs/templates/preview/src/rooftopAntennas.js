/**
 * Preview rooftop-antenna controller: roof plane, place/clear, click fallback, persist.
 */

import { createRooftopAntenna, transformRooftopAntenna } from './antennaTemplate.js';

function num(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function getTHREE() {
  return window.THREE || window.THING?.THREE || null;
}

function readVec3(obj, key = 'position') {
  const v = obj?.[key];
  if (Array.isArray(v) && v.length >= 3) return [num(v[0]), num(v[1]), num(v[2])];
  if (v && typeof v === 'object') return [num(v.x), num(v.y), num(v.z)];
  return [0, 0, 0];
}

function nativeNode(obj) {
  return obj?.node?._node || obj?._node || obj?.object3D || obj || null;
}

function readWorldAabb(obj) {
  const THREE = getTHREE();
  const native = nativeNode(obj);
  if (THREE?.Box3 && native) {
    try {
      const box = new THREE.Box3().setFromObject(native);
      if (box && !box.isEmpty?.()) {
        const { min, max } = box;
        const w = Math.abs(max.x - min.x);
        const h = Math.abs(max.y - min.y);
        const d = Math.abs(max.z - min.z);
        if (w > 0.05 && h > 0.05 && d > 0.05) {
          return {
            w,
            h,
            d,
            cx: (min.x + max.x) * 0.5,
            cy: (min.y + max.y) * 0.5,
            cz: (min.z + max.z) * 0.5,
            top: max.y,
            minX: min.x,
            maxX: max.x,
            minZ: min.z,
            maxZ: max.z,
          };
        }
      }
    } catch (_) {}
  }
  const stored = obj?.userData?.massingSize;
  const pos = readVec3(obj, 'position');
  if (stored) {
    const w = Math.abs(num(stored.w, 1));
    const h = Math.abs(num(stored.h, 1));
    const d = Math.abs(num(stored.d, 1));
    return {
      w,
      h,
      d,
      cx: pos[0],
      cy: pos[1],
      cz: pos[2],
      top: pos[1] + h * 0.5,
      minX: pos[0] - w * 0.5,
      maxX: pos[0] + w * 0.5,
      minZ: pos[2] - d * 0.5,
      maxZ: pos[2] + d * 0.5,
    };
  }
  // Last resort: ThingJS often keeps constructor size on these fields
  const w = Math.abs(num(obj?.width ?? obj?.scale?.x, 1));
  const h = Math.abs(num(obj?.height ?? obj?.scale?.y, 1));
  const d = Math.abs(num(obj?.depth ?? obj?.scale?.z, 1));
  return {
    w: w || 1,
    h: h || 1,
    d: d || 1,
    cx: pos[0],
    cy: pos[1],
    cz: pos[2],
    top: pos[1] + (h || 1) * 0.5,
    minX: pos[0] - (w || 1) * 0.5,
    maxX: pos[0] + (w || 1) * 0.5,
    minZ: pos[2] - (d || 1) * 0.5,
    maxZ: pos[2] + (d || 1) * 0.5,
  };
}

function readSize(obj) {
  const aabb = readWorldAabb(obj);
  return { w: aabb.w, h: aabb.h, d: aabb.d };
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
  let minX = -10;
  let maxX = 10;
  let minZ = -8;
  let maxZ = 8;

  if (floor) {
    const aabb = readWorldAabb(floor);
    centerX = aabb.cx;
    centerZ = aabb.cz;
    width = Math.max(4, aabb.w);
    depth = Math.max(4, aabb.d);
    minX = aabb.minX;
    maxX = aabb.maxX;
    minZ = aabb.minZ;
    maxZ = aabb.maxZ;
  }

  let maxTop = 0;
  for (const [, obj] of masses) {
    const aabb = readWorldAabb(obj);
    if (aabb.top > maxTop) maxTop = aabb.top;
    if (!floor && /mass-tower|mass-main|box-demo/i.test(obj?.name || '')) {
      centerX = aabb.cx;
      centerZ = aabb.cz;
      width = Math.max(4, aabb.w);
      depth = Math.max(4, aabb.d);
      minX = aabb.minX;
      maxX = aabb.maxX;
      minZ = aabb.minZ;
      maxZ = aabb.maxZ;
    }
  }

  // Whole-root AABB fallback (most reliable for ThingJS factories)
  try {
    const rootAabb = readWorldAabb(root);
    if (rootAabb.w > 2 && rootAabb.d > 2) {
      if (!floor) {
        centerX = rootAabb.cx;
        centerZ = rootAabb.cz;
        width = Math.max(width, rootAabb.w);
        depth = Math.max(depth, rootAabb.d);
        minX = rootAabb.minX;
        maxX = rootAabb.maxX;
        minZ = rootAabb.minZ;
        maxZ = rootAabb.maxZ;
      }
      if (rootAabb.top > maxTop) maxTop = rootAabb.top;
    }
  } catch (_) {}

  if (maxTop > 0.5) roofY = maxTop;
  else if (floor) {
    const aabb = readWorldAabb(floor);
    roofY = aabb.top + 18;
  }

  return {
    width,
    depth,
    centerX,
    centerZ,
    roofY,
    minX,
    maxX,
    minZ,
    maxZ,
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

function asXYZ(p) {
  if (!p) return null;
  if (Array.isArray(p) && p.length >= 3) return [num(p[0]), num(p[1]), num(p[2])];
  if (typeof p === 'object') {
    if (Number.isFinite(p.x) || Number.isFinite(p.y) || Number.isFinite(p.z)) {
      return [num(p.x), num(p.y), num(p.z)];
    }
  }
  return null;
}

function getViewportRect(app) {
  const host =
    app?.container ||
    app?.domElement ||
    document.getElementById('thingjs-container') ||
    document.body;
  try {
    const canvas =
      (host?.tagName === 'CANVAS' ? host : null) ||
      host?.querySelector?.('canvas');
    if (canvas?.getBoundingClientRect) {
      const r = canvas.getBoundingClientRect();
      if (r.width > 2 && r.height > 2) return r;
    }
  } catch (_) {}
  return host?.getBoundingClientRect?.() || null;
}

function toLocalXY(app, clientX, clientY) {
  const rect = getViewportRect(app);
  if (!rect) return { x: clientX, y: clientY, rect: null };
  return { x: clientX - rect.left, y: clientY - rect.top, rect };
}

function intersectYPlane(ox, oy, oz, dx, dy, dz, y) {
  if (Math.abs(dy) < 1e-8) return null;
  const t = (y - oy) / dy;
  if (t < -1e-3 || t > 1e6) return null;
  return { x: ox + dx * t, y, z: oz + dz * t, t };
}

/**
 * ThingJS Camera.screenToWorld(screen, out) writes into `out`.
 * Use near/far unproject then intersect y = roofY.
 */
function thingScreenToRoof(app, clientX, clientY, roofY) {
  const cam = app?.camera;
  if (!cam || typeof cam.screenToWorld !== 'function') return null;
  const { x, y, rect } = toLocalXY(app, clientX, clientY);
  if (!rect || x < -2 || y < -2 || x > rect.width + 2 || y > rect.height + 2) return null;

  const tryPair = (sx, sy) => {
    const near = [];
    const far = [];
    try {
      cam.screenToWorld([sx, sy, -1], near);
      cam.screenToWorld([sx, sy, 1], far);
    } catch (_) {
      try {
        cam.screenToWorld([sx, sy], near);
        // single point: cast from camera position through it
        const pos = asXYZ(cam.position) || [0, roofY + 50, 0];
        if (near.length < 3) return null;
        const dx = near[0] - pos[0];
        const dy = near[1] - pos[1];
        const dz = near[2] - pos[2];
        return intersectYPlane(pos[0], pos[1], pos[2], dx, dy, dz, roofY);
      } catch (_) {
        return null;
      }
    }
    if (near.length < 3 || far.length < 3) return null;
    const dx = far[0] - near[0];
    const dy = far[1] - near[1];
    const dz = far[2] - near[2];
    return intersectYPlane(near[0], near[1], near[2], dx, dy, dz, roofY);
  };

  // ThingJS pick often wants container-local; also try client as fallback
  return tryPair(x, y) || tryPair(clientX, clientY);
}

/** ThingJS camera.pick → hit point on any mesh, project to roof Y. */
function thingPickToRoof(app, clientX, clientY, roofY) {
  const cam = app?.camera;
  if (!cam || typeof cam.pick !== 'function') return null;
  const { x, y } = toLocalXY(app, clientX, clientY);
  const attempts = [
    () => cam.pick(x, y),
    () => cam.pick([x, y]),
    () => cam.pick(clientX, clientY),
    () => cam.pick([clientX, clientY]),
  ];
  for (const fn of attempts) {
    try {
      const r = fn();
      if (!r) continue;
      const pt =
        asXYZ(r.point) ||
        asXYZ(r.position) ||
        asXYZ(r.worldPosition) ||
        asXYZ(r.coords) ||
        asXYZ(r);
      if (!pt) continue;
      // Prefer hits near the building; always flatten to roof deck
      return { x: pt[0], y: roofY, z: pt[2], fromPick: true };
    } catch (_) {}
  }
  return null;
}

function intersectRoofPlane(app, clientX, clientY, roofY) {
  // ThingJS-first (this project is ThingJS, not raw Three)
  return (
    thingScreenToRoof(app, clientX, clientY, roofY) ||
    thingPickToRoof(app, clientX, clientY, roofY)
  );
}

/**
 * Invisible roof deck for ThingJS pick — most reliable for 手点.
 */
function ensurePickPlane(THING, root, roof) {
  const name = '__rooftop_pick_plane__';
  const nodes = root?.userData?.sculptRuntime?.nodes || {};
  let plane = nodes[name];
  const w = Math.max(4, roof.width + 2);
  const d = Math.max(4, roof.depth + 2);
  const y = roof.roofY + 0.05;
  if (plane) {
    try {
      plane.position = [roof.centerX, y, roof.centerZ];
    } catch (_) {}
    return plane;
  }
  plane = new THING.Box(w, 0.08, d, {
    name,
    parent: root,
    position: [roof.centerX, y, roof.centerZ],
    style: {
      color: '#2e9f87',
      opacity: 0.18,
      transparent: true,
      roughness: 1,
      metalness: 0,
    },
  });
  try {
    if (plane.style) {
      plane.style.opacity = 0.18;
      plane.style.transparent = true;
    }
  } catch (_) {}
  plane.userData = plane.userData || {};
  plane.userData.rooftopPickPlane = true;
  plane.userData.editorHelper = true;
  nodes[name] = plane;
  return plane;
}

function destroyPickPlane(root) {
  const nodes = root?.userData?.sculptRuntime?.nodes;
  if (!nodes) return;
  const name = '__rooftop_pick_plane__';
  const plane = nodes[name];
  if (!plane) return;
  try {
    if (typeof plane.destroy === 'function') plane.destroy();
    else if (plane.parent) plane.parent = null;
  } catch (_) {}
  delete nodes[name];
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
  let canvasClickHandler = null;
  let lastPlaceMs = 0;

  function setStatus(msg) {
    if (statusEl) statusEl.textContent = msg;
  }

  function placeFromWorldHit(hit, roof) {
    if (!hit) return null;
    const now = Date.now();
    // Guard: one physical click must not create two devices
    if (now - lastPlaceMs < 400) return null;
    const lx = hit.x - roof.centerX;
    const lz = hit.z - roof.centerZ;
    const pad = 0.5;
    const inAabb =
      hit.x >= (roof.minX ?? roof.centerX - roof.width / 2) - pad &&
      hit.x <= (roof.maxX ?? roof.centerX + roof.width / 2) + pad &&
      hit.z >= (roof.minZ ?? roof.centerZ - roof.depth / 2) - pad &&
      hit.z <= (roof.maxZ ?? roof.centerZ + roof.depth / 2) + pad;
    const halfW = Math.max(0.5, roof.width / 2 + pad);
    const halfD = Math.max(0.5, roof.depth / 2 + pad);
    if (!inAabb && (Math.abs(lx) > halfW || Math.abs(lz) > halfD)) {
      setStatus(
        `手点失败：落点在屋顶外 (局部位移 ${lx.toFixed(1)}, ${lz.toFixed(1)} m)`,
      );
      return null;
    }
    lastPlaceMs = now;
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
    // keep pick plane after rebuild
    if (clickMode) {
      const root = getRoot();
      ensurePickPlane(THING, root, resolveRoofPlane(root));
    }
    setStatus(`已手点放置 ${d.id} · 共 ${devices.length} 台`);
    return d;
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
    if (clickMode) ensurePickPlane(THING, root, roof);

    const yCandidates = [roof.roofY + 0.05, roof.roofY, roof.roofY + 0.2, roof.roofY - 0.2];
    let hit = null;
    for (const y of yCandidates) {
      hit = intersectRoofPlane(app, clientX, clientY, y);
      if (hit) {
        hit = { ...hit, y: roof.roofY };
        break;
      }
    }
    if (!hit) {
      setStatus('手点失败：ThingJS 未拾取到楼顶，请点半透明拾取板/建筑顶面');
      return null;
    }
    return placeFromWorldHit(hit, roof);
  }

  function setClickMode(on) {
    clickMode = !!on;
    const root = getRoot();

    if (clickHandler) {
      window.removeEventListener('click', clickHandler, true);
      clickHandler = null;
    }
    if (canvasClickHandler) {
      const host = document.getElementById('thingjs-container');
      host?.removeEventListener('pointerup', canvasClickHandler);
      canvasClickHandler = null;
    }
    destroyPickPlane(root);

    if (!clickMode) return;

    ensurePickPlane(THING, root, resolveRoofPlane(root));

    // Single path only — do not also bind app.on('click') (that double-fires with pointerup)
    canvasClickHandler = (ev) => {
      if (!clickMode || ev.button !== 0) return;
      if (ev.target?.closest?.('button,a,input,label,.toolbar,.hud,.ref-panel')) return;
      addManualAtClient(ev.clientX, ev.clientY);
    };
    document.getElementById('thingjs-container')?.addEventListener('pointerup', canvasClickHandler);

    setStatus('手点模式：请点击楼顶拾取板（ThingJS 拾取）');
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
      destroyPickPlane(getRoot());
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

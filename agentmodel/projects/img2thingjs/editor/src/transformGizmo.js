/**
 * Blender-style transform gizmo as a screen-space overlay.
 * Drawn at the selected object's geometric center; always on top.
 * Drag axis / plane / ring handles with LMB.
 */

import { num, readVec3 } from './primitives.js';
import { getViewportRect } from './pick.js';

const COLORS = {
  x: '#E74C3C',
  y: '#2ECC71',
  z: '#3498DB',
  uni: '#F0F0F0',
  hot: '#FFD54F',
};

function asVec3(v) {
  if (!v) return [0, 0, 0];
  if (Array.isArray(v)) return [num(v[0]), num(v[1]), num(v[2])];
  return [num(v.x), num(v.y), num(v.z)];
}

function add(a, b) {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

function sub(a, b) {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function scaleV(a, s) {
  return [a[0] * s, a[1] * s, a[2] * s];
}

function len(a) {
  return Math.hypot(a[0], a[1], a[2]) || 1e-8;
}

function norm(a) {
  const L = len(a);
  return [a[0] / L, a[1] / L, a[2] / L];
}

function cross(a, b) {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function dot(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function setOrbitEnabled(app, enabled) {
  const cam = app?.camera;
  const ctrls = [
    cam?.control,
    cam?.controller,
    cam?.controls,
    app?.controls,
    app?.view?.controls,
  ].filter(Boolean);
  for (const ctrl of ctrls) {
    try {
      ctrl.enabled = enabled;
    } catch (_) {}
    try {
      ctrl.enable = enabled;
    } catch (_) {}
    for (const k of ['enableRotate', 'enablePan', 'enableZoom']) {
      try {
        if (k in ctrl) ctrl[k] = enabled;
      } catch (_) {}
    }
    // Keep damping off — turning it back on feels like “stuck / jitter”
    try {
      if ('enableDamping' in ctrl) ctrl.enableDamping = false;
    } catch (_) {}
  }
}

/** Geometric center of an editor mass (not foot pivot). */
export function objectCenter(obj) {
  if (!obj) return [0, 0, 0];
  const pos = readVec3(obj, 'position');
  const type = obj.userData?.editorType;
  const size = obj.userData?.size || {};
  if (type === 'extrude') {
    return [pos[0], pos[1] + num(size.height, 0) * 0.5, pos[2]];
  }
  return pos;
}

function getThreeCamera(app) {
  const cam = app?.camera;
  const candidates = [
    cam,
    cam?.camera,
    cam?._camera,
    cam?.threeCamera,
    cam?.base,
    cam?.baseCamera,
    cam?.node,
    cam?.object3D,
    app?.view?.camera,
    app?.view?._camera,
    app?.renderer?.camera,
  ];
  for (const c of candidates) {
    if (!c) continue;
    if (c.isPerspectiveCamera || c.isOrthographicCamera) return c;
    if (c.projectionMatrix && (c.matrixWorldInverse || c.matrixWorld)) return c;
  }
  // Deep search common wrappers
  try {
    for (const key of Object.keys(cam || {})) {
      const v = cam[key];
      if (v && v.projectionMatrix && (v.isCamera || v.matrixWorldInverse)) return v;
    }
  } catch (_) {}
  return null;
}

function getTHREE() {
  return window.THREE || window.THING?.THREE || null;
}

/** Detect once: does ThingJS worldToScreen return canvas-local or page-client coords? */
let _w2sSpace = null; // 'local' | 'client'

export function resetScreenSpaceCalibration() {
  _w2sSpace = null;
}

function detectWorldToScreenSpace(app, rawX, rawY) {
  if (_w2sSpace) return _w2sSpace;
  const rect = getViewportRect(app);
  if (!rect) return 'local';
  const cx = rect.width * 0.5;
  const cy = rect.height * 0.5;
  const dLocal = Math.hypot(rawX - cx, rawY - cy);
  const dClient = Math.hypot(rawX - (rect.left + cx), rawY - (rect.top + cy));
  // Prefer the interpretation that puts a looked-at point nearer the view center
  _w2sSpace = dClient + 1 < dLocal ? 'client' : 'local';
  return _w2sSpace;
}

function tryThingWorldToScreenLocal(app, world) {
  const cam = app?.camera;
  const rect = getViewportRect(app);
  if (!cam || !rect) return null;
  const w = asVec3(world);
  let raw = null;
  try {
    if (typeof cam.worldToScreen === 'function') raw = cam.worldToScreen(w);
  } catch (_) {}
  if (!raw) {
    try {
      if (typeof app.view?.worldToScreen === 'function') raw = app.view.worldToScreen(w);
    } catch (_) {}
  }
  if (!raw) return null;
  let sx;
  let sy;
  if (Array.isArray(raw)) {
    sx = num(raw[0]);
    sy = num(raw[1]);
  } else {
    sx = num(raw.x);
    sy = num(raw.y);
  }
  if (!Number.isFinite(sx) || !Number.isFinite(sy)) return null;

  // Calibrate using camera target (should sit near view center)
  if (!_w2sSpace) {
    try {
      const tgt = cam.target ? asVec3(cam.target) : w;
      const tr = cam.worldToScreen?.(tgt);
      if (tr) {
        const tx = Array.isArray(tr) ? num(tr[0]) : num(tr.x);
        const ty = Array.isArray(tr) ? num(tr[1]) : num(tr.y);
        detectWorldToScreenSpace(app, tx, ty);
      }
    } catch (_) {
      detectWorldToScreenSpace(app, sx, sy);
    }
  }

  if (_w2sSpace === 'client') {
    sx -= rect.left;
    sy -= rect.top;
  }
  return [sx, sy];
}

function tryThreeProjectLocal(app, world) {
  const threeCam = getThreeCamera(app);
  const THREE = getTHREE();
  const rect = getViewportRect(app);
  if (!threeCam || !rect) return null;

  const w = asVec3(world);

  // Prefer THREE.Vector3.project
  if (THREE?.Vector3 && typeof threeCam.updateMatrixWorld === 'function') {
    try {
      threeCam.updateMatrixWorld?.(true);
      threeCam.updateProjectionMatrix?.();
      const v = new THREE.Vector3(w[0], w[1], w[2]);
      v.project(threeCam);
      if (!Number.isFinite(v.x) || !Number.isFinite(v.y)) return null;
      const sx = (v.x * 0.5 + 0.5) * rect.width;
      const sy = (-v.y * 0.5 + 0.5) * rect.height;
      return [sx, sy];
    } catch (_) {}
  }

  // Manual project with matrices if present
  try {
    const pm = threeCam.projectionMatrix?.elements;
    const vm = threeCam.matrixWorldInverse?.elements;
    if (!pm || !vm) return null;
    // clip = P * V * world
    const x = w[0];
    const y = w[1];
    const z = w[2];
    const m = vm;
    const ex = m[0] * x + m[4] * y + m[8] * z + m[12];
    const ey = m[1] * x + m[5] * y + m[9] * z + m[13];
    const ez = m[2] * x + m[6] * y + m[10] * z + m[14];
    const ew = m[3] * x + m[7] * y + m[11] * z + m[15];
    const p = pm;
    const cx = p[0] * ex + p[4] * ey + p[8] * ez + p[12] * ew;
    const cy = p[1] * ex + p[5] * ey + p[9] * ez + p[13] * ew;
    const cw = p[3] * ex + p[7] * ey + p[11] * ez + p[15] * ew;
    if (Math.abs(cw) < 1e-8) return null;
    const ndcX = cx / cw;
    const ndcY = cy / cw;
    return [(ndcX * 0.5 + 0.5) * rect.width, (-ndcY * 0.5 + 0.5) * rect.height];
  } catch (_) {
    return null;
  }
}

/**
 * World → canvas-local pixels. Prefer engine matrices so overlay stays glued
 * to meshes under ortho top-view pan (manual pos/target basis drifts).
 */
export function worldToScreenLocal(app, world) {
  const rect = getViewportRect(app);
  if (!rect || rect.width <= 0 || rect.height <= 0) return [0, 0];

  let pt =
    tryThreeProjectLocal(app, world) ||
    tryThingWorldToScreenLocal(app, world);

  if (!pt) {
    // Last-resort fallback (may drift in top ortho — only if APIs missing)
    pt = fallbackProjectLocal(app, world);
  }
  if (!pt) return [0, 0];
  return [Math.round(pt[0]), Math.round(pt[1])];
}

function fallbackProjectLocal(app, world) {
  const cam = app?.camera;
  const rect = getViewportRect(app);
  if (!cam || !rect) return null;
  const w = asVec3(world);
  const pos = asVec3(cam.position);
  const tgt = cam.target ? asVec3(cam.target) : [0, 0, 0];
  const forward = norm(sub(tgt, pos));
  // Use camera.up when available (critical for top view roll)
  let worldUp = [0, 1, 0];
  try {
    const u = cam.up || getThreeCamera(app)?.up;
    if (u) worldUp = asVec3(u);
  } catch (_) {}
  let right = cross(forward, worldUp);
  if (len(right) < 1e-5) right = cross(forward, [0, 0, 1]);
  right = norm(right);
  const up = norm(cross(right, forward));
  const rel = sub(w, pos);
  const z = dot(rel, forward);
  if (z < 0.05) return [-9999, -9999];
  const x = dot(rel, right);
  const y = dot(rel, up);
  const proj = String(cam.projectionType || cam.projection || '');
  const isOrtho = /ortho/i.test(proj) || !!cam.isOrthographicCamera;
  if (isOrtho) {
    const threeCam = getThreeCamera(app);
    let halfH = 0;
    if (threeCam && num(threeCam.top, 0) !== num(threeCam.bottom, 0)) {
      halfH = Math.abs(num(threeCam.top) - num(threeCam.bottom)) * 0.5;
      const zoom = num(threeCam.zoom, 1) || 1;
      halfH /= zoom;
    }
    if (!(halfH > 0)) {
      halfH = Math.max(1, (num(cam.orthoDistance, 0) || len(sub(pos, tgt))) * 0.5);
    }
    const halfW = halfH * (rect.width / rect.height);
    return [
      rect.width * 0.5 + (x / halfW) * (rect.width * 0.5),
      rect.height * 0.5 - (y / halfH) * (rect.height * 0.5),
    ];
  }
  let fovDeg = num(cam.fov, 0) || 60;
  if (fovDeg > 0 && fovDeg < Math.PI) fovDeg = (fovDeg * 180) / Math.PI;
  const tanHalf = Math.tan((fovDeg * Math.PI) / 180 / 2) || 0.5;
  const aspect = rect.width / rect.height;
  return [
    rect.width * 0.5 + (x / (z * tanHalf * aspect)) * (rect.width * 0.5),
    rect.height * 0.5 - (y / (z * tanHalf)) * (rect.height * 0.5),
  ];
}

function worldToScreen(app, world) {
  const rect = getViewportRect(app);
  const local = worldToScreenLocal(app, world);
  if (!rect) return local;
  return [local[0] + rect.left, local[1] + rect.top];
}

function screenDeltaAlongAxis(app, origin, axisDir, startClient, curClient) {
  const o = worldToScreen(app, origin);
  const tip = worldToScreen(app, add(origin, norm(axisDir)));
  const ax = tip[0] - o[0];
  const ay = tip[1] - o[1];
  const aLen = Math.hypot(ax, ay) || 1;
  const nx = ax / aLen;
  const ny = ay / aLen;
  const dx = curClient[0] - startClient[0];
  const dy = curClient[1] - startClient[1];
  return (dx * nx + dy * ny) / aLen;
}

function screenAngleAround(app, origin, client) {
  const o = worldToScreen(app, origin);
  return Math.atan2(client[1] - o[1], client[0] - o[0]);
}

function axisScreen(app, origin, dir, pixelLen) {
  const o = worldToScreenLocal(app, origin);
  const tipW = add(origin, norm(dir));
  const t = worldToScreenLocal(app, tipW);
  let vx = t[0] - o[0];
  let vy = t[1] - o[1];
  const L = Math.hypot(vx, vy) || 1;
  vx = (vx / L) * pixelLen;
  vy = (vy / L) * pixelLen;
  return {
    o,
    tip: [Math.round(o[0] + vx), Math.round(o[1] + vy)],
    vx: Math.round(vx),
    vy: Math.round(vy),
    visible: L > 2,
  };
}

/**
 * @param {object} opts
 */
export function createTransformGizmo(opts) {
  const { app, getTarget, onTransform, onCommit, canvasEl } = opts;

  const host = canvasEl?.parentElement || document.getElementById('viewport-wrap');
  const wrap = document.createElement('div');
  wrap.className = 'xform-gizmo-overlay';
  wrap.style.cssText = [
    'position:absolute',
    'inset:0',
    'z-index:5',
    'pointer-events:none',
    'overflow:hidden',
  ].join(';');
  const canvas = document.createElement('canvas');
  // Visual only — never capture pointer (otherwise LMB orbit dies after gizmo drag)
  canvas.style.cssText =
    'position:absolute;inset:0;width:100%;height:100%;pointer-events:none;';
  wrap.appendChild(canvas);
  host.appendChild(wrap);
  const ctx = canvas.getContext('2d');

  /** @type {'translate'|'rotate'|'scale'|null} */
  let tool = 'translate';
  let visible = true;
  let raf = 0;
  let drag = null;
  let hover = null;
  let suppressClickUntil = 0;
  /** @type {Array<object>} */
  let hitPads = [];

  const AXIS_LEN = 72; // px
  const HIT_AXIS = 14;
  const HIT_PLANE = 16;
  const HIT_RING = 12;

  let lastCssW = 0;
  let lastCssH = 0;
  let lastDpr = 0;

  function resize() {
    const rect = host.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cssW = Math.max(1, Math.round(rect.width));
    const cssH = Math.max(1, Math.round(rect.height));
    // Resetting canvas.width every frame clears & jitters — only when size changes
    if (cssW === lastCssW && cssH === lastCssH && dpr === lastDpr) return;
    lastCssW = cssW;
    lastCssH = cssH;
    lastDpr = dpr;
    canvas.width = Math.max(1, Math.floor(cssW * dpr));
    canvas.height = Math.max(1, Math.floor(cssH * dpr));
    canvas.style.width = `${cssW}px`;
    canvas.style.height = `${cssH}px`;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function toLocal(clientX, clientY) {
    const rect = canvas.getBoundingClientRect();
    return [clientX - rect.left, clientY - rect.top];
  }

  function drawArrow(x0, y0, x1, y1, color, hot) {
    ctx.strokeStyle = hot ? COLORS.hot : color;
    ctx.fillStyle = hot ? COLORS.hot : color;
    ctx.lineWidth = hot ? 4 : 3;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.stroke();
    const ang = Math.atan2(y1 - y0, x1 - x0);
    const ah = 12;
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x1 - ah * Math.cos(ang - 0.4), y1 - ah * Math.sin(ang - 0.4));
    ctx.lineTo(x1 - ah * Math.cos(ang + 0.4), y1 - ah * Math.sin(ang + 0.4));
    ctx.closePath();
    ctx.fill();
  }

  function draw() {
    if (!ctx) return;
    ctx.clearRect(0, 0, lastCssW || canvas.width, lastCssH || canvas.height);
    hitPads = [];
    if (!visible || !tool) return;
    const target = typeof getTarget === 'function' ? getTarget() : null;
    if (!target) return;

    const origin = objectCenter(target);
    const axes = [
      { id: 'x', dir: [1, 0, 0], color: COLORS.x },
      { id: 'y', dir: [0, 1, 0], color: COLORS.y },
      { id: 'z', dir: [0, 0, 1], color: COLORS.z },
    ].map((a) => {
      const scr = axisScreen(app, origin, a.dir, AXIS_LEN);
      return { ...a, ...scr };
    });

    // Already canvas-local (stable)
    const center = worldToScreenLocal(app, origin);
    if (center[0] < -500) return;

    if (tool === 'translate') {
      // plane handles first (under)
      const planeDefs = [
        { id: 'txy', a: 'x', b: 'y', color: COLORS.z },
        { id: 'txz', a: 'x', b: 'z', color: COLORS.y },
        { id: 'tyz', a: 'y', b: 'z', color: COLORS.x },
      ];
      for (const p of planeDefs) {
        const A = axes.find((x) => x.id === p.a);
        const B = axes.find((x) => x.id === p.b);
        if (!A?.visible || !B?.visible) continue;
        const s = 0.35;
        const p0 = center;
        const p1 = [center[0] + A.vx * s, center[1] + A.vy * s];
        const p2 = [center[0] + A.vx * s + B.vx * s, center[1] + A.vy * s + B.vy * s];
        const p3 = [center[0] + B.vx * s, center[1] + B.vy * s];
        const hot = hover === p.id || drag?.handle === p.id;
        ctx.beginPath();
        ctx.moveTo(p0[0], p0[1]);
        ctx.lineTo(p1[0], p1[1]);
        ctx.lineTo(p2[0], p2[1]);
        ctx.lineTo(p3[0], p3[1]);
        ctx.closePath();
        ctx.fillStyle = hot ? 'rgba(255,213,79,.45)' : hexAlpha(p.color, 0.28);
        ctx.fill();
        ctx.strokeStyle = hot ? COLORS.hot : p.color;
        ctx.lineWidth = 1.5;
        ctx.stroke();
        hitPads.push({
          id: p.id,
          kind: 'plane',
          poly: [p0, p1, p2, p3],
        });
      }

      for (const a of axes) {
        if (!a.visible) continue;
        const tip = a.tip;
        const hot = hover === `t${a.id}` || drag?.handle === `t${a.id}`;
        drawArrow(center[0], center[1], tip[0], tip[1], a.color, hot);
        hitPads.push({
          id: `t${a.id}`,
          kind: 'axis',
          x0: center[0],
          y0: center[1],
          x1: tip[0],
          y1: tip[1],
          dir: a.dir,
        });
      }

      // center
      ctx.beginPath();
      ctx.fillStyle = hover === 'tcenter' ? COLORS.hot : '#fff';
      ctx.strokeStyle = '#222';
      ctx.lineWidth = 1.5;
      ctx.arc(center[0], center[1], 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    } else if (tool === 'rotate') {
      const camPos = asVec3(app?.camera?.position);
      const view = norm(sub(origin, camPos));
      // Draw most edge-on rings last (on top)
      const ranked = [...axes].sort(
        (a, b) => Math.abs(dot(a.dir, view)) - Math.abs(dot(b.dir, view)),
      );
      for (const a of ranked) {
        if (!a.visible) continue;
        const facing = Math.abs(dot(a.dir, view));
        if (facing > 0.97) continue; // looking down the axis — skip
        const hot = hover === `r${a.id}` || drag?.handle === `r${a.id}`;
        const radius = AXIS_LEN * 0.9;
        // Approximate ellipse: squash by how face-on the axis is
        const squash = Math.max(0.2, Math.sqrt(1 - facing * facing));
        // Ellipse orientation from a screen-perpendicular to projected axis
        const tip = a.tip;
        const ax = tip[0] - center[0];
        const ay = tip[1] - center[1];
        const aLen = Math.hypot(ax, ay) || 1;
        const nx = -ay / aLen;
        const ny = ax / aLen;
        ctx.beginPath();
        ctx.strokeStyle = hot ? COLORS.hot : a.color;
        ctx.lineWidth = hot ? 4.5 : 3.5;
        ctx.globalAlpha = 0.92;
        for (let i = 0; i <= 64; i += 1) {
          const t = (i / 64) * Math.PI * 2;
          const cu = Math.cos(t) * radius;
          const cv = Math.sin(t) * radius * squash;
          // basis: along screen-projected axis × perpendicular
          const px = center[0] + (ax / aLen) * cu + nx * cv;
          const py = center[1] + (ay / aLen) * cu + ny * cv;
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.stroke();
        ctx.globalAlpha = 1;
        hitPads.push({
          id: `r${a.id}`,
          kind: 'ring',
          cx: center[0],
          cy: center[1],
          radius,
          squash,
          ax: ax / aLen,
          ay: ay / aLen,
          nx,
          ny,
          dir: a.dir,
          color: a.color,
        });
      }
      ctx.beginPath();
      ctx.fillStyle = '#fff';
      ctx.strokeStyle = '#222';
      ctx.lineWidth = 1;
      ctx.arc(center[0], center[1], 4, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    } else if (tool === 'scale') {
      for (const a of axes) {
        if (!a.visible) continue;
        const tip = a.tip;
        const hot = hover === `s${a.id}` || drag?.handle === `s${a.id}`;
        ctx.strokeStyle = hot ? COLORS.hot : a.color;
        ctx.fillStyle = hot ? COLORS.hot : a.color;
        ctx.lineWidth = hot ? 4 : 3;
        ctx.beginPath();
        ctx.moveTo(center[0], center[1]);
        ctx.lineTo(tip[0], tip[1]);
        ctx.stroke();
        const s = 8;
        ctx.fillRect(tip[0] - s * 0.5, tip[1] - s * 0.5, s, s);
        hitPads.push({
          id: `s${a.id}`,
          kind: 'scale',
          x: tip[0],
          y: tip[1],
          dir: a.dir,
        });
      }
      const hotU = hover === 'suni' || drag?.handle === 'suni';
      ctx.fillStyle = hotU ? COLORS.hot : COLORS.uni;
      ctx.strokeStyle = '#333';
      ctx.lineWidth = 1.5;
      ctx.fillRect(center[0] - 7, center[1] - 7, 14, 14);
      ctx.strokeRect(center[0] - 7, center[1] - 7, 14, 14);
      hitPads.push({ id: 'suni', kind: 'uniform', x: center[0], y: center[1] });
    }
  }

  function hexAlpha(hex, a) {
    const h = hex.replace('#', '');
    const r = parseInt(h.slice(0, 2), 16);
    const g = parseInt(h.slice(2, 4), 16);
    const b = parseInt(h.slice(4, 6), 16);
    return `rgba(${r},${g},${b},${a})`;
  }

  function distToSegment(px, py, x0, y0, x1, y1) {
    const dx = x1 - x0;
    const dy = y1 - y0;
    const L2 = dx * dx + dy * dy || 1;
    let t = ((px - x0) * dx + (py - y0) * dy) / L2;
    t = Math.max(0, Math.min(1, t));
    return Math.hypot(px - (x0 + t * dx), py - (y0 + t * dy));
  }

  function pointInPoly(px, py, poly) {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const xi = poly[i][0];
      const yi = poly[i][1];
      const xj = poly[j][0];
      const yj = poly[j][1];
      const intersect =
        yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-8) + xi;
      if (intersect) inside = !inside;
    }
    return inside;
  }

  function pickLocal(lx, ly) {
    // Prefer axis tips / scale cubes, then planes, then rings
    let best = null;
    let bestD = Infinity;
    for (const h of hitPads) {
      if (h.kind === 'axis') {
        const d = distToSegment(lx, ly, h.x0, h.y0, h.x1, h.y1);
        if (d <= HIT_AXIS && d < bestD) {
          best = h;
          bestD = d;
        }
      } else if (h.kind === 'scale' || h.kind === 'uniform') {
        const d = Math.hypot(lx - h.x, ly - h.y);
        if (d <= HIT_AXIS && d < bestD) {
          best = h;
          bestD = d;
        }
      } else if (h.kind === 'plane') {
        if (pointInPoly(lx, ly, h.poly)) {
          return h;
        }
      } else if (h.kind === 'ring') {
        // Distance to ellipse in local (u,v)
        const lx2 = lx - h.cx;
        const ly2 = ly - h.cy;
        const u = lx2 * h.ax + ly2 * h.ay;
        const v = (lx2 * h.nx + ly2 * h.ny) / (h.squash || 1);
        const d = Math.abs(Math.hypot(u, v) - h.radius);
        if (d <= HIT_RING && d < bestD) {
          best = h;
          bestD = d;
        }
      }
    }
    return best;
  }

  function axisForHandle(handle) {
    if (handle === 'tx' || handle === 'rx' || handle === 'sx') return [1, 0, 0];
    if (handle === 'ty' || handle === 'ry' || handle === 'sy') return [0, 1, 0];
    if (handle === 'tz' || handle === 'rz' || handle === 'sz') return [0, 0, 1];
    return null;
  }

  function beginDrag(handle, ev) {
    const target = getTarget?.();
    if (!target || !handle) return;
    const origin = objectCenter(target);
    const ud = target.userData || {};
    const yaw = num(ud.yaw, 0);
    const angles = ud.angles
      ? [num(ud.angles[0]), num(ud.angles[1]), num(ud.angles[2])]
      : [0, yaw, 0];
    drag = {
      handle,
      startClient: [ev.clientX, ev.clientY],
      origin: origin.slice(),
      basePos: readVec3(target, 'position'),
      angles: angles.slice(),
      size: { ...(ud.size || {}) },
      type: ud.editorType,
      points: ud.points ? ud.points.map((p) => [num(p[0]), num(p[1])]) : null,
      startAngle: screenAngleAround(app, origin, [ev.clientX, ev.clientY]),
    };
    setOrbitEnabled(app, false);
    if (viewEl) viewEl.style.cursor = 'grabbing';
  }

  function applyDrag(ev) {
    if (!drag) return;
    const cur = [ev.clientX, ev.clientY];
    const { handle, startClient, origin, basePos, angles, size, type, points, startAngle } = drag;
    const axis = axisForHandle(handle);

    if (handle.startsWith('t') && axis && handle.length === 2) {
      const delta = screenDeltaAlongAxis(app, origin, axis, startClient, cur);
      // Move object position (not just center): same delta
      onTransform?.({ position: add(basePos, scaleV(axis, delta)) });
      return;
    }
    if (handle === 'txy' || handle === 'txz' || handle === 'tyz') {
      let axA;
      let axB;
      if (handle === 'txy') {
        axA = [1, 0, 0];
        axB = [0, 1, 0];
      } else if (handle === 'txz') {
        axA = [1, 0, 0];
        axB = [0, 0, 1];
      } else {
        axA = [0, 1, 0];
        axB = [0, 0, 1];
      }
      const dA = screenDeltaAlongAxis(app, origin, axA, startClient, cur);
      const dB = screenDeltaAlongAxis(app, origin, axB, startClient, cur);
      onTransform?.({ position: add(add(basePos, scaleV(axA, dA)), scaleV(axB, dB)) });
      return;
    }
    if (handle.startsWith('r') && axis) {
      const ang = screenAngleAround(app, origin, cur);
      let deg = ((ang - startAngle) * 180) / Math.PI;
      if (ev.shiftKey) deg = Math.round(deg / 5) * 5;
      const next = angles.slice();
      if (handle === 'rx') next[0] = angles[0] + deg;
      if (handle === 'ry') next[1] = angles[1] + deg;
      if (handle === 'rz') next[2] = angles[2] + deg;
      onTransform?.({ angles: next, yaw: next[1] });
      return;
    }
    if (handle.startsWith('s')) {
      let factor = 1;
      if (handle === 'suni') {
        const dy = startClient[1] - cur[1];
        factor = Math.max(0.05, 1 + dy * 0.01);
      } else if (axis) {
        const delta = screenDeltaAlongAxis(app, origin, axis, startClient, cur);
        factor = Math.max(0.05, 1 + delta * 0.12);
      }
      let sx = 1;
      let sy = 1;
      let sz = 1;
      if (handle === 'suni') sx = sy = sz = factor;
      else if (handle === 'sx') sx = factor;
      else if (handle === 'sy') sy = factor;
      else if (handle === 'sz') sz = factor;

      const patch = { liveScale: [sx, sy, sz] };
      if (type === 'box') {
        patch.w = Math.max(0.05, num(size.w, 1) * sx);
        patch.h = Math.max(0.05, num(size.h, 1) * sy);
        patch.d = Math.max(0.05, num(size.d, 1) * sz);
      } else if (type === 'cylinder') {
        const rFactor = handle === 'sy' ? 1 : Math.max(sx, sz);
        patch.radius = Math.max(0.05, num(size.radius, 1) * rFactor);
        patch.height = Math.max(0.05, num(size.height, 1) * sy);
      } else if (type === 'extrude') {
        patch.height = Math.max(0.05, num(size.height, 1) * sy);
        if (points && (sx !== 1 || sz !== 1)) {
          patch.points = points.map((p) => [p[0] * sx, p[1] * sz]);
        }
      }
      onTransform?.(patch);
    }
  }

  function endDrag() {
    if (!drag) {
      setOrbitEnabled(app, true);
      return;
    }
    drag = null;
    suppressClickUntil = performance.now() + 280;
    setOrbitEnabled(app, true);
    if (viewEl) viewEl.style.cursor = hover ? 'grab' : '';
    onCommit?.();
  }

  const viewEl = canvasEl || document.getElementById('div3d');

  function onPointerMove(ev) {
    // Don't change cursors / state while orbit pan with RMB/MMB
    if (ev.buttons === 2 || ev.buttons === 4 || ev.buttons === 3) {
      return;
    }
    // Lost pointerup (e.g. outside window) — force release so orbit works again
    if (drag && ev.buttons === 0) {
      endDrag();
      return;
    }
    if (drag) {
      applyDrag(ev);
      return;
    }
    if (!visible || !tool || !getTarget?.()) {
      hover = null;
      if (viewEl) viewEl.style.cursor = '';
      return;
    }
    const [lx, ly] = toLocal(ev.clientX, ev.clientY);
    const hit = pickLocal(lx, ly);
    hover = hit?.id || null;
    if (viewEl) viewEl.style.cursor = hit ? 'grab' : '';
  }

  function onPointerUp(ev) {
    if (ev && ev.button !== 0 && !drag) return;
    endDrag();
  }

  /**
   * Capture on the 3D view only when the pointer is on a gizmo handle.
   * Overlay canvas stays pointer-events:none so empty-space LMB always orbits.
   */
  function onViewDown(ev) {
    if (ev.button !== 0 || !visible || !tool || drag) return;
    if (!getTarget?.()) return;
    const [lx, ly] = toLocal(ev.clientX, ev.clientY);
    draw();
    const hit = pickLocal(lx, ly);
    if (!hit) return; // let ThingJS orbit handle LMB
    ev.preventDefault();
    ev.stopPropagation();
    beginDrag(hit.id, ev);
  }

  // Ensure orbit is on at startup
  setOrbitEnabled(app, true);

  window.addEventListener('pointermove', onPointerMove, true);
  window.addEventListener('pointerup', onPointerUp, true);
  window.addEventListener('pointercancel', onPointerUp, true);
  viewEl?.addEventListener('pointerdown', onViewDown, true);

  function loop() {
    resize();
    draw();
    raf = requestAnimationFrame(loop);
  }
  window.addEventListener('resize', () => {
    lastCssW = 0;
    lastCssH = 0;
    resize();
  });
  resize();
  raf = requestAnimationFrame(loop);

  return {
    setTool(next) {
      tool = next || null;
    },
    getTool: () => tool,
    setVisible(v) {
      visible = !!v;
      wrap.style.display = visible ? 'block' : 'none';
    },
    isDragging: () => !!drag || performance.now() < suppressClickUntil,
    refresh() {
      draw();
    },
    dispose() {
      cancelAnimationFrame(raf);
      window.removeEventListener('pointermove', onPointerMove, true);
      window.removeEventListener('pointerup', onPointerUp, true);
      window.removeEventListener('pointercancel', onPointerUp, true);
      viewEl?.removeEventListener('pointerdown', onViewDown, true);
      wrap.remove();
      setOrbitEnabled(app, true);
    },
  };
}

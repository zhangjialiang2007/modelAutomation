/**
 * Blender-like mesh edit mode: vertex / edge / face select + drag.
 * Screen overlay; Tab toggles; 1/2/3 switch select mode.
 */

import { buildTopology, applyComponentDrag } from './meshTopology.js';
import { getViewportRect } from './pick.js';
import { num, readVec3 } from './primitives.js';
import { worldToScreenLocal } from './transformGizmo.js';

function asVec3(v) {
  if (!v) return [0, 0, 0];
  if (Array.isArray(v)) return [num(v[0]), num(v[1]), num(v[2])];
  return [num(v.x), num(v.y), num(v.z)];
}

function sub(a, b) {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function add(a, b) {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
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
  const ctrls = [cam?.control, cam?.controller, cam?.controls, app?.controls].filter(Boolean);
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
  }
}

function screenDeltaToWorld(app, origin, startClient, curClient) {
  const rect = getViewportRect(app);
  const cam = app?.camera;
  if (!cam || !rect) return [0, 0, 0];
  const pos = asVec3(cam.position);
  const tgt = cam.target ? asVec3(cam.target) : origin.slice();
  const forward = norm(sub(tgt, pos));
  let right = cross(forward, [0, 1, 0]);
  if (len(right) < 1e-5) right = cross(forward, [0, 0, 1]);
  right = norm(right);
  const up = norm(cross(right, forward));
  const dist = Math.max(0.5, len(sub(origin, pos)));
  let fovDeg = num(cam.fov, 60) || 60;
  if (fovDeg > 0 && fovDeg < Math.PI) fovDeg = (fovDeg * 180) / Math.PI;
  const proj = String(cam.projectionType || cam.projection || '');
  const isOrtho = /ortho/i.test(proj);
  let worldPerPx;
  if (isOrtho) {
    const halfH = Math.max(1, (num(cam.orthoDistance, 0) || dist) * 0.5);
    worldPerPx = (halfH * 2) / rect.height;
  } else {
    const tanHalf = Math.tan((fovDeg * Math.PI) / 180 / 2) || 0.5;
    worldPerPx = (2 * dist * tanHalf) / rect.height;
  }
  const dx = (curClient[0] - startClient[0]) * worldPerPx;
  const dy = -(curClient[1] - startClient[1]) * worldPerPx;
  return add(scaleV(right, dx), scaleV(up, dy));
}

function screenDeltaAlongNormal(app, origin, normal, startClient, curClient) {
  const n = norm(normal);
  const tip = add(origin, n);
  const o = worldToScreenLocal(app, origin);
  const t = worldToScreenLocal(app, tip);
  let ax = t[0] - o[0];
  let ay = t[1] - o[1];
  const aLen = Math.hypot(ax, ay) || 1;
  ax /= aLen;
  ay /= aLen;
  const rect = getViewportRect(app);
  const lx0 = startClient[0] - (rect?.left || 0);
  const ly0 = startClient[1] - (rect?.top || 0);
  const lx1 = curClient[0] - (rect?.left || 0);
  const ly1 = curClient[1] - (rect?.top || 0);
  const pixels = (lx1 - lx0) * ax + (ly1 - ly0) * ay;
  return pixels / aLen;
}

/**
 * @param {object} opts
 */
export function createEditMode(opts) {
  const { app, getTarget, onPatch, onCommit, canvasEl, onActiveChange } = opts;

  const host = canvasEl?.parentElement || document.getElementById('viewport-wrap');
  const wrap = document.createElement('div');
  wrap.className = 'edit-mode-overlay';
  wrap.style.cssText = 'position:absolute;inset:0;z-index:4;pointer-events:none;';
  const canvas = document.createElement('canvas');
  canvas.style.cssText =
    'position:absolute;inset:0;width:100%;height:100%;pointer-events:none;';
  wrap.appendChild(canvas);
  host.appendChild(wrap);
  const ctx = canvas.getContext('2d');
  const viewEl = canvasEl || document.getElementById('div3d');

  let active = false;
  /** @type {'vert'|'edge'|'face'} */
  let selectMode = 'face';
  let topology = null;
  let selected = null; // { kind, index?, face?, verts? }
  let hover = null;
  let drag = null;
  let raf = 0;
  let lastCssW = 0;
  let lastCssH = 0;
  let lastDpr = 0;
  let hitPads = [];

  function resize() {
    const rect = host.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cssW = Math.max(1, Math.round(rect.width));
    const cssH = Math.max(1, Math.round(rect.height));
    if (cssW === lastCssW && cssH === lastCssH && dpr === lastDpr) return;
    lastCssW = cssW;
    lastCssH = cssH;
    lastDpr = dpr;
    canvas.width = Math.floor(cssW * dpr);
    canvas.height = Math.floor(cssH * dpr);
    canvas.style.width = `${cssW}px`;
    canvas.style.height = `${cssH}px`;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function toLocal(clientX, clientY) {
    const rect = canvas.getBoundingClientRect();
    return [clientX - rect.left, clientY - rect.top];
  }

  function refreshTopology() {
    const obj = getTarget?.();
    topology = obj ? buildTopology(obj) : null;
    if (!topology) selected = null;
  }

  function faceCenter(face) {
    if (!topology) return [0, 0, 0];
    const pts = face.verts.map((i) => topology.verts[i]).filter(Boolean);
    if (!pts.length) return [0, 0, 0];
    const s = pts.reduce((a, p) => add(a, p), [0, 0, 0]);
    return scaleV(s, 1 / pts.length);
  }

  function edgeMid(ei) {
    const e = topology.edges[ei];
    const a = topology.verts[e[0]];
    const b = topology.verts[e[1]];
    return scaleV(add(a, b), 0.5);
  }

  function draw() {
    ctx.clearRect(0, 0, lastCssW || 1, lastCssH || 1);
    hitPads = [];
    if (!active || !topology) return;

    // Edges
    if (selectMode === 'edge' || selectMode === 'vert') {
      topology.edges.forEach((e, ei) => {
        const a = worldToScreenLocal(app, topology.verts[e[0]]);
        const b = worldToScreenLocal(app, topology.verts[e[1]]);
        const isSel = selected?.kind === 'edge' && selected.index === ei;
        const isHot = hover?.kind === 'edge' && hover.index === ei;
        ctx.beginPath();
        ctx.strokeStyle = isSel || isHot ? '#FF9800' : 'rgba(255,200,80,.55)';
        ctx.lineWidth = isSel || isHot ? 3 : 1.5;
        ctx.moveTo(a[0], a[1]);
        ctx.lineTo(b[0], b[1]);
        ctx.stroke();
        if (selectMode === 'edge') {
          hitPads.push({ kind: 'edge', index: ei, x0: a[0], y0: a[1], x1: b[0], y1: b[1] });
        }
      });
    }

    // Faces (fill) — front faces only for picking; draw backfaces dimmed underneath
    if (selectMode === 'face') {
      const camPos = asVec3(app?.camera?.position);
      const faceDraw = topology.faces.map((face, fi) => {
        const center = faceCenter(face);
        const view = norm(sub(camPos, center)); // camera ← face
        const n = face.normal ? norm(face.normal) : null;
        // Front if normal points toward camera (dot > 0)
        const facing = n ? dot(n, view) : 1;
        const depth = len(sub(center, camPos));
        const pts = face.verts
          .map((i) => worldToScreenLocal(app, topology.verts[i]))
          .filter((p) => p[0] > -500);
        return { face, fi, center, facing, depth, pts, front: facing > 0.05 };
      });
      // Painter: farther first
      faceDraw.sort((a, b) => b.depth - a.depth);

      for (const item of faceDraw) {
        const { face, fi, pts, front, depth, facing } = item;
        if (pts.length < 3) continue;
        const isSel = selected?.kind === 'face' && selected.index === fi;
        const isHot = hover?.kind === 'face' && hover.index === fi;
        ctx.beginPath();
        ctx.moveTo(pts[0][0], pts[0][1]);
        for (let i = 1; i < pts.length; i += 1) ctx.lineTo(pts[i][0], pts[i][1]);
        ctx.closePath();
        if (!front) {
          // Backface: very faint, not pickable
          ctx.fillStyle = 'rgba(80,80,90,.06)';
          ctx.fill();
          continue;
        }
        ctx.fillStyle = isSel
          ? 'rgba(255,152,0,.35)'
          : isHot
            ? 'rgba(100,180,255,.28)'
            : 'rgba(80,160,255,.14)';
        ctx.fill();
        ctx.strokeStyle = isSel ? '#FF9800' : 'rgba(120,190,255,.75)';
        ctx.lineWidth = isSel ? 2.5 : 1;
        ctx.stroke();
        hitPads.push({
          kind: 'face',
          index: fi,
          poly: pts,
          face,
          depth,
          facing,
        });
      }
    }

    // Verts
    if (selectMode === 'vert') {
      topology.verts.forEach((v, vi) => {
        const p = worldToScreenLocal(app, v);
        const isSel = selected?.kind === 'vert' && selected.index === vi;
        const isHot = hover?.kind === 'vert' && hover.index === vi;
        ctx.beginPath();
        ctx.fillStyle = isSel || isHot ? '#FF9800' : '#fff';
        ctx.strokeStyle = '#222';
        ctx.lineWidth = 1.5;
        ctx.arc(p[0], p[1], isSel || isHot ? 7 : 5, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        hitPads.push({ kind: 'vert', index: vi, x: p[0], y: p[1] });
      });
    }

    // Mode badge
    ctx.fillStyle = 'rgba(0,0,0,.55)';
    ctx.fillRect(10, 10, 168, 28);
    ctx.fillStyle = '#FFE082';
    ctx.font = '12px Segoe UI, PingFang SC, sans-serif';
    const label =
      selectMode === 'vert' ? '编辑 · 顶点 (1)' : selectMode === 'edge' ? '编辑 · 边 (2)' : '编辑 · 面 (3)';
    ctx.fillText(label, 18, 28);
  }

  function distSeg(px, py, x0, y0, x1, y1) {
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
      const inter =
        yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-8) + xi;
      if (inter) inside = !inside;
    }
    return inside;
  }

  function pick(lx, ly) {
    let best = null;
    let bestD = Infinity;
    let bestFaceDepth = Infinity;
    for (const h of hitPads) {
      if (h.kind === 'vert') {
        const d = Math.hypot(lx - h.x, ly - h.y);
        if (d <= 10 && d < bestD) {
          best = h;
          bestD = d;
          bestFaceDepth = -1;
        }
      } else if (h.kind === 'edge') {
        const d = distSeg(lx, ly, h.x0, h.y0, h.x1, h.y1);
        if (d <= 8 && d < bestD) {
          best = h;
          bestD = d;
          bestFaceDepth = -1;
        }
      } else if (h.kind === 'face') {
        // Only front faces are in hitPads; among overlaps pick closest to camera
        if (!pointInPoly(lx, ly, h.poly)) continue;
        const depth = h.depth ?? Infinity;
        if (depth < bestFaceDepth) {
          best = h;
          bestFaceDepth = depth;
          bestD = 0;
        }
      }
    }
    return best;
  }

  function beginDrag(comp, ev) {
    const obj = getTarget?.();
    if (!obj || !comp) return;
    refreshTopology();
    drag = {
      comp,
      startClient: [ev.clientX, ev.clientY],
      origin:
        comp.kind === 'vert'
          ? topology.verts[comp.index].slice()
          : comp.kind === 'edge'
            ? edgeMid(comp.index)
            : faceCenter(comp.face || topology.faces[comp.index]),
    };
    setOrbitEnabled(app, false);
    if (viewEl) viewEl.style.cursor = 'grabbing';
  }

  function applyDrag(ev) {
    if (!drag) return;
    const obj = getTarget?.();
    if (!obj) return;
    const cur = [ev.clientX, ev.clientY];
    const { comp, startClient, origin } = drag;

    let patch = null;
    if (!drag.baseSnapshot) {
      drag.baseSnapshot = {
        size: { ...(obj.userData.size || {}) },
        position: readVec3(obj, 'position'),
        points: obj.userData.points
          ? obj.userData.points.map((p) => [num(p[0]), num(p[1])])
          : null,
      };
    }
    const snap = drag.baseSnapshot;
    const baseObj = {
      userData: {
        editorType: obj.userData.editorType,
        size: { ...snap.size },
        points: snap.points ? snap.points.map((p) => p.slice()) : null,
        yaw: obj.userData.yaw,
        angles: obj.userData.angles,
      },
      position: snap.position.slice(),
    };

    if (comp.kind === 'face') {
      const face = comp.face || topology.faces[comp.index];
      let delta = 0;
      if (face.normal) {
        delta = screenDeltaAlongNormal(app, origin, face.normal, startClient, cur);
      } else {
        const wdelta = screenDeltaToWorld(app, origin, startClient, cur);
        delta = len([wdelta[0], 0, wdelta[2]]) * Math.sign(wdelta[0] + wdelta[2] || 1);
      }
      patch = applyComponentDrag(baseObj, { kind: 'face', face }, delta, {
        mode: selectMode,
      });
    } else if (comp.kind === 'vert') {
      const wdelta = screenDeltaToWorld(app, origin, startClient, cur);
      patch = applyComponentDrag(
        baseObj,
        { kind: 'vert', index: comp.index },
        wdelta,
        { mode: selectMode },
      );
    } else if (comp.kind === 'edge') {
      const wdelta = screenDeltaToWorld(app, origin, startClient, cur);
      const edge = topology.edges[comp.index];
      patch = applyComponentDrag(
        baseObj,
        { kind: 'edge', index: comp.index, verts: edge },
        wdelta,
        { mode: selectMode },
      );
    }

    if (patch) {
      onPatch?.(patch);
      refreshTopology();
    }
  }

  function endDrag() {
    if (!drag) {
      setOrbitEnabled(app, true);
      return;
    }
    drag = null;
    setOrbitEnabled(app, true);
    if (viewEl) viewEl.style.cursor = hover ? 'grab' : '';
    onCommit?.();
    refreshTopology();
  }

  function onViewDown(ev) {
    if (!active || ev.button !== 0 || drag) return;
    if (!getTarget?.()) return;
    refreshTopology();
    draw();
    const [lx, ly] = toLocal(ev.clientX, ev.clientY);
    const hit = pick(lx, ly);
    if (!hit) return;
    ev.preventDefault();
    ev.stopPropagation();
    selected =
      hit.kind === 'face'
        ? { kind: 'face', index: hit.index, face: hit.face }
        : hit.kind === 'edge'
          ? { kind: 'edge', index: hit.index, verts: topology.edges[hit.index] }
          : { kind: 'vert', index: hit.index };
    beginDrag(selected, ev);
  }

  function onPointerMove(ev) {
    if (ev.buttons === 2 || ev.buttons === 4) return;
    if (drag && ev.buttons === 0) {
      endDrag();
      return;
    }
    if (drag) {
      applyDrag(ev);
      return;
    }
    if (!active) return;
    const [lx, ly] = toLocal(ev.clientX, ev.clientY);
    hover = pick(lx, ly);
    if (viewEl) viewEl.style.cursor = hover ? 'grab' : '';
  }

  function onPointerUp(ev) {
    if (ev && ev.button !== 0 && !drag) return;
    endDrag();
  }

  function loop() {
    resize();
    if (active) {
      refreshTopology();
      draw();
    } else {
      ctx.clearRect(0, 0, lastCssW || 1, lastCssH || 1);
    }
    raf = requestAnimationFrame(loop);
  }

  window.addEventListener('pointermove', onPointerMove, true);
  window.addEventListener('pointerup', onPointerUp, true);
  window.addEventListener('pointercancel', onPointerUp, true);
  viewEl?.addEventListener('pointerdown', onViewDown, true);
  resize();
  raf = requestAnimationFrame(loop);

  function setActive(v) {
    active = !!v;
    selected = null;
    hover = null;
    drag = null;
    setOrbitEnabled(app, true);
    wrap.style.display = active ? 'block' : 'none';
    if (active) refreshTopology();
    onActiveChange?.(active);
  }

  function setSelectMode(m) {
    if (m === 'vert' || m === 'edge' || m === 'face') {
      selectMode = m;
      selected = null;
    }
  }

  return {
    isActive: () => active,
    setActive,
    toggle() {
      setActive(!active);
      return active;
    },
    getSelectMode: () => selectMode,
    setSelectMode,
    refresh: refreshTopology,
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


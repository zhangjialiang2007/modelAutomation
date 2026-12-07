/**
 * Blender-style viewport axis gizmo (Y-up / ThingJS).
 * Click ±X/±Y/±Z to snap orthographic look-at; rotates with the camera.
 */

function asVec3(v) {
  if (!v) return [0, 0, 0];
  if (Array.isArray(v)) return [Number(v[0]) || 0, Number(v[1]) || 0, Number(v[2]) || 0];
  return [Number(v.x) || 0, Number(v.y) || 0, Number(v.z) || 0];
}

function sub(a, b) {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function add(a, b) {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

function scale(a, s) {
  return [a[0] * s, a[1] * s, a[2] * s];
}

function len(a) {
  return Math.hypot(a[0], a[1], a[2]) || 1;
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

const AXIS_DEFS = [
  { id: '+X', dir: [1, 0, 0], color: '#E74C3C', letter: 'X', solid: true },
  { id: '-X', dir: [-1, 0, 0], color: '#E74C3C', letter: '', solid: false },
  { id: '+Y', dir: [0, 1, 0], color: '#2ECC71', letter: 'Y', solid: true },
  { id: '-Y', dir: [0, -1, 0], color: '#2ECC71', letter: '', solid: false },
  { id: '+Z', dir: [0, 0, 1], color: '#5B8DEF', letter: 'Z', solid: true },
  { id: '-Z', dir: [0, 0, -1], color: '#5B8DEF', letter: '', solid: false },
];

/** Fixed elevation ↔ world axis (do not remap per case). */
export const FIXED_ELEVATION_AXES = Object.freeze({
  正面: '+Z',
  背面: '-Z',
  左面: '-X',
  右面: '+X',
});

export const FIXED_AXIS_LABELS = Object.freeze({
  '+Z': '正面',
  '-Z': '背面',
  '-X': '左面',
  '+X': '右面',
  '+Y': '顶',
  '-Y': '底',
});

function cameraBasis(cam) {
  const pos = asVec3(cam.position);
  const tgt = asVec3(cam.target);
  const forward = norm(sub(tgt, pos));
  const worldUp = [0, 1, 0];
  let right = cross(forward, worldUp);
  if (len(right) < 1e-5) {
    right = cross(forward, [0, 0, 1]);
  }
  right = norm(right);
  const up = norm(cross(right, forward));
  return { pos, tgt, forward, right, up };
}

function snapCamera(app, axisId, { distance, target } = {}) {
  const cam = app?.camera;
  if (!cam) return;
  const def = AXIS_DEFS.find((a) => a.id === axisId);
  if (!def) return;
  const tgt = target ? asVec3(target) : asVec3(cam.target);
  let dist = distance;
  if (!(dist > 0)) {
    dist = Number(cam.orthoDistance) || len(sub(asVec3(cam.position), tgt)) || 4.2;
  }
  const position = add(tgt, scale(def.dir, dist));
  const proj = 'Orthographic';
  cam.setProjectionType?.(proj);
  try {
    cam.position = position;
    cam.target = tgt;
  } catch (_) {}
  if (typeof cam.flyTo === 'function') {
    cam.flyTo({ position, target: tgt, duration: 0, time: 0 });
  }
  try {
    cam.position = position;
    cam.target = tgt;
  } catch (_) {}
  cam.orthoDistance = dist;
  cam.setProjectionType?.(proj);
  const ctrl = cam.control || cam.controller;
  if (ctrl && ctrl.target !== undefined) {
    try { ctrl.target = tgt; } catch (_) {}
  }
}

/**
 * @param {object} opts
 * @param {any} opts.app
 * @param {HTMLElement} opts.mount
 * @param {() => number[] | null} [opts.getTarget]
 * @param {() => number | null} [opts.getDistance]
 * @param {(axisId: string) => void} [opts.onSnap]
 * @param {Record<string, string>} [opts.labels]
 */
export function createAxisGizmo({
  app,
  mount,
  getTarget,
  getDistance,
  onSnap,
  labels = FIXED_AXIS_LABELS,
} = {}) {
  if (!mount) return { dispose() {}, setLabels() {}, redraw() {} };

  const wrap = document.createElement('div');
  wrap.className = 'axis-gizmo';
  wrap.title = '方向 · 正面=+Z 背面=-Z 左面=-X 右面=+X';
  const canvas = document.createElement('canvas');
  canvas.width = 176;
  canvas.height = 176;
  canvas.setAttribute('aria-label', '坐标轴方向控件');
  wrap.appendChild(canvas);
  const tip = document.createElement('div');
  tip.className = 'axis-gizmo-tip';
  wrap.appendChild(tip);
  mount.appendChild(wrap);

  const ctx = canvas.getContext('2d');
  let raf = 0;
  let disposed = false;
  // Always merge onto fixed elevation labels — case manifests cannot flip them.
  let labelMap = { ...FIXED_AXIS_LABELS, ...labels, ...FIXED_AXIS_LABELS };
  let hitPads = [];

  function setLabels(next) {
    labelMap = { ...FIXED_AXIS_LABELS, ...(next || {}), ...FIXED_AXIS_LABELS };
  }

  function labelFor(id) {
    return labelMap[id] || id;
  }

  function projectAxes() {
    const cam = app?.camera;
    if (!cam) return [];
    const { right, up, forward } = cameraBasis(cam);
    const cx = canvas.width * 0.5;
    const cy = canvas.height * 0.5;
    const R = Math.min(cx, cy) * 0.62;
    const rSolid = 18;
    const rHollow = 14;
    return AXIS_DEFS.map((a) => {
      const sx = cx + dot(a.dir, right) * R;
      const sy = cy - dot(a.dir, up) * R;
      const depth = -dot(a.dir, forward);
      return {
        ...a,
        sx,
        sy,
        depth,
        radius: a.solid ? rSolid : rHollow,
        label: labelFor(a.id),
      };
    }).sort((p, q) => p.depth - q.depth);
  }

  function draw() {
    if (!ctx || disposed) return;
    const W = canvas.width;
    const H = canvas.height;
    ctx.clearRect(0, 0, W, H);
    const cam = app?.camera;
    if (!cam) return;
    const pads = projectAxes();
    hitPads = pads;
    const cx = W * 0.5;
    const cy = H * 0.5;

    for (const a of pads) {
      if (!a.solid) continue;
      ctx.beginPath();
      ctx.strokeStyle = a.color;
      ctx.lineWidth = 3.5;
      ctx.lineCap = 'round';
      ctx.moveTo(cx, cy);
      ctx.lineTo(a.sx, a.sy);
      ctx.stroke();
    }

    for (const a of pads) {
      ctx.beginPath();
      if (a.solid) {
        ctx.fillStyle = a.color;
        ctx.arc(a.sx, a.sy, a.radius, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#fff';
        ctx.font = 'bold 16px Segoe UI, PingFang SC, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(a.letter, a.sx, a.sy + 0.5);
      } else {
        ctx.fillStyle = 'rgba(20,20,20,.35)';
        ctx.arc(a.sx, a.sy, a.radius, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = a.color;
        ctx.globalAlpha = 0.55;
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.globalAlpha = 1;
      }
    }

    ctx.beginPath();
    ctx.fillStyle = 'rgba(255,255,255,.85)';
    ctx.arc(cx, cy, 3, 0, Math.PI * 2);
    ctx.fill();
  }

  function loop() {
    if (disposed) return;
    draw();
    raf = requestAnimationFrame(loop);
  }

  function pick(ev) {
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / rect.width;
    const scaleY = canvas.height / rect.height;
    const x = (ev.clientX - rect.left) * scaleX;
    const y = (ev.clientY - rect.top) * scaleY;
    const ordered = [...hitPads].sort((a, b) => b.depth - a.depth);
    for (const a of ordered) {
      const d = Math.hypot(x - a.sx, y - a.sy);
      if (d <= a.radius + 4) return a;
    }
    return null;
  }

  function onMove(ev) {
    const hit = pick(ev);
    if (hit) {
      tip.textContent = `${hit.id}${hit.label && hit.label !== hit.id ? ` · ${hit.label}` : ''}`;
      tip.classList.add('visible');
      canvas.style.cursor = 'pointer';
    } else {
      tip.classList.remove('visible');
      tip.textContent = '';
      canvas.style.cursor = 'default';
    }
  }

  function onClick(ev) {
    const hit = pick(ev);
    if (!hit) return;
    ev.preventDefault();
    ev.stopPropagation();
    const target = typeof getTarget === 'function' ? getTarget() : null;
    const distance = typeof getDistance === 'function' ? getDistance() : null;
    snapCamera(app, hit.id, { target, distance });
    onSnap?.(hit.id);
    tip.textContent = `对齐 ${hit.id}${hit.label && hit.label !== hit.id ? ` · ${hit.label}` : ''}`;
    tip.classList.add('visible');
  }

  canvas.addEventListener('pointermove', onMove);
  canvas.addEventListener('pointerleave', () => {
    tip.classList.remove('visible');
  });
  canvas.addEventListener('click', onClick);

  raf = requestAnimationFrame(loop);

  return {
    setLabels,
    redraw: draw,
    dispose() {
      disposed = true;
      cancelAnimationFrame(raf);
      canvas.removeEventListener('pointermove', onMove);
      canvas.removeEventListener('click', onClick);
      wrap.remove();
    },
  };
}

/** Stage-review / capture orbit views (Y-up). front=+Z rear=-Z right=+X top=+Y. */
export const ORBIT_VIEW_DIRS = Object.freeze({
  front: [0, 0, 1],
  rear: [0, 0, -1],
  right: [1, 0, 0],
  left: [-1, 0, 0],
  top: [0, 1, 0],
  'corner-front-right': norm([1, 0, 1]),
  'corner-front-left': norm([-1, 0, 1]),
});

/**
 * Snap orthographic camera to a named orbit elevation for multi-angle review.
 * @param {any} app
 * @param {string} view front|rear|right|left|top|corner-front-right|corner-front-left
 * @param {{ distance?: number, target?: number[] }} [opts]
 */
export function snapOrbitView(app, view, { distance, target } = {}) {
  const cam = app?.camera;
  if (!cam) return false;
  const dir = ORBIT_VIEW_DIRS[view];
  if (!dir) return false;
  const tgt = target ? asVec3(target) : asVec3(cam.target);
  let dist = distance;
  if (!(dist > 0)) {
    dist = Number(cam.orthoDistance) || len(sub(asVec3(cam.position), tgt)) || 4.2;
  }
  // Top: pull back a bit more so plan footprint reads clearly.
  if (view === 'top') dist = Math.max(dist * 1.15, dist);
  const position = add(tgt, scale(dir, dist));
  const proj = 'Orthographic';
  cam.setProjectionType?.(proj);
  try {
    cam.position = position;
    cam.target = tgt;
  } catch (_) {}
  if (typeof cam.flyTo === 'function') {
    cam.flyTo({ position, target: tgt, duration: 0, time: 0 });
  }
  try {
    cam.position = position;
    cam.target = tgt;
  } catch (_) {}
  cam.orthoDistance = dist;
  cam.setProjectionType?.(proj);
  const ctrl = cam.control || cam.controller;
  if (ctrl && ctrl.target !== undefined) {
    try { ctrl.target = tgt; } catch (_) {}
  }
  return true;
}

export { AXIS_DEFS, snapCamera };

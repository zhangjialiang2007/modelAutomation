/**
 * Screen ↔ ground picking helpers.
 * ThingJS APIs usually want coords relative to the App container,
 * NOT document clientX/clientY (layout chrome causes placement offset).
 *
 * Prefer the same THREE camera matrices used by the transform gizmo —
 * manual FOV/basis unproject drifts badly at oblique view angles.
 */

import { num, readVec3 } from './primitives.js';

function asVec3(v) {
  if (!v) return null;
  if (Array.isArray(v) && v.length >= 3) return [num(v[0]), num(v[1]), num(v[2])];
  if (typeof v === 'object') return [num(v.x), num(v.y), num(v.z)];
  return null;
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
  try {
    for (const key of Object.keys(cam || {})) {
      const v = cam[key];
      if (v && v.projectionMatrix && (v.isCamera || v.matrixWorldInverse)) return v;
    }
  } catch (_) {}
  return null;
}

export function getViewportRect(app) {
  const host =
    app?.container ||
    app?.domElement ||
    document.getElementById('div3d');
  if (!host?.getBoundingClientRect) return null;
  // Prefer the live WebGL canvas — ThingJS may letterbox inside the host.
  try {
    const canvas =
      (host.tagName === 'CANVAS' ? host : null) ||
      host.querySelector?.('canvas');
    if (canvas?.getBoundingClientRect) {
      const r = canvas.getBoundingClientRect();
      if (r.width > 2 && r.height > 2) return r;
    }
  } catch (_) {}
  return host.getBoundingClientRect();
}

/** Convert page client coords → canvas-local pixels. */
export function toLocalPoint(app, clientX, clientY) {
  const rect = getViewportRect(app);
  if (!rect) return { x: clientX, y: clientY, rect: null };
  return {
    x: clientX - rect.left,
    y: clientY - rect.top,
    rect,
  };
}

function intersectYPlane(origin, direction, y = 0) {
  const dy = direction[1];
  if (Math.abs(dy) < 1e-8) return null;
  const t = (y - origin[1]) / dy;
  // Reject hits behind camera or extremely far (grazing ray → infinity)
  if (t < 0 || t > 1e6) return null;
  const pt = [origin[0] + direction[0] * t, y, origin[2] + direction[2] * t];
  if (!Number.isFinite(pt[0]) || !Number.isFinite(pt[2])) return null;
  if (Math.hypot(pt[0], pt[2]) > 5e4) return null;
  return pt;
}

/**
 * Reproject world → local screen and measure distance to the click.
 * Rejects bad engine picks / drifted FOV math at oblique angles.
 */
function screenErrorPx(app, world, localX, localY) {
  const rect = getViewportRect(app);
  const threeCam = getThreeCamera(app);
  const THREE = getTHREE();
  if (!rect || !threeCam || !THREE?.Vector3) return 0;
  try {
    threeCam.updateMatrixWorld?.(true);
    threeCam.updateProjectionMatrix?.();
    const v = new THREE.Vector3(world[0], world[1], world[2]);
    v.project(threeCam);
    if (!Number.isFinite(v.x) || !Number.isFinite(v.y) || v.z > 1) return 1e9;
    const sx = (v.x * 0.5 + 0.5) * rect.width;
    const sy = (-v.y * 0.5 + 0.5) * rect.height;
    return Math.hypot(sx - localX, sy - localY);
  } catch (_) {
    return 0;
  }
}

function acceptHit(app, hit, localX, localY, maxErrPx = 28) {
  if (!hit) return null;
  const err = screenErrorPx(app, hit, localX, localY);
  if (err > maxErrPx) return null;
  return hit;
}

function cameraBasis(cam, app) {
  const pos = readVec3(cam, 'position');
  const tgt = cam.target ? readVec3(cam, 'target') : [0, 0, 0];
  const forward = norm(sub(tgt, pos));
  let worldUp = [0, 1, 0];
  try {
    const u = cam.up || getThreeCamera(app)?.up;
    if (u) worldUp = asVec3(u) || worldUp;
  } catch (_) {}
  let right = cross(forward, worldUp);
  if (len(right) < 1e-5) right = cross(forward, [0, 0, 1]);
  right = norm(right);
  const up = norm(cross(right, forward));
  return { pos, tgt, forward, right, up };
}

function isOrthographic(cam) {
  try {
    const t = cam.projectionType || cam.projection || cam.type;
    if (typeof t === 'string' && /ortho/i.test(t)) return true;
  } catch (_) {}
  try {
    if (cam.isOrthographicCamera) return true;
  } catch (_) {}
  return false;
}

/** Primary: THREE Raycaster ↔ y=planeY (matches gizmo projection). */
function threeUnprojectToGround(app, localX, localY, planeY = 0) {
  const threeCam = getThreeCamera(app);
  const THREE = getTHREE();
  const rect = getViewportRect(app);
  if (!threeCam || !THREE?.Vector2 || !THREE?.Raycaster || !rect) return null;
  if (rect.width <= 0 || rect.height <= 0) return null;

  try {
    threeCam.updateMatrixWorld?.(true);
    threeCam.updateProjectionMatrix?.();
    const ndcX = (localX / rect.width) * 2 - 1;
    const ndcY = -((localY / rect.height) * 2 - 1);
    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(new THREE.Vector2(ndcX, ndcY), threeCam);
    const o = raycaster.ray.origin;
    const d = raycaster.ray.direction;
    return intersectYPlane([o.x, o.y, o.z], [d.x, d.y, d.z], planeY);
  } catch (_) {
    return null;
  }
}

/**
 * Manual FOV/basis unproject (fallback when THREE camera is unavailable).
 */
export function unprojectToGround(app, localX, localY, planeY = 0) {
  const cam = app?.camera;
  const rect = getViewportRect(app);
  if (!cam || !rect || rect.width <= 0 || rect.height <= 0) return null;

  const ndcX = (localX / rect.width) * 2 - 1;
  const ndcY = -((localY / rect.height) * 2 - 1);
  const { pos, forward, right, up } = cameraBasis(cam, app);
  const aspect = rect.width / rect.height;

  if (isOrthographic(cam) || getThreeCamera(app)?.isOrthographicCamera) {
    let halfW = 0;
    let halfH = 0;
    const raw = getThreeCamera(app) || cam.camera || cam._camera || cam.threeCamera || cam;
    const left = num(raw.left, NaN);
    const rightBound = num(raw.right, NaN);
    const top = num(raw.top, NaN);
    const bottom = num(raw.bottom, NaN);
    if (
      Number.isFinite(left) &&
      Number.isFinite(rightBound) &&
      Number.isFinite(top) &&
      Number.isFinite(bottom)
    ) {
      halfW = Math.abs(rightBound - left) * 0.5;
      halfH = Math.abs(top - bottom) * 0.5;
    }
    if (!(halfH > 0)) {
      halfH =
        num(cam.orthographicSize, 0) ||
        num(cam.orthoSize, 0) ||
        num(cam.frustumSize, 0) * 0.5;
    }
    if (!(halfH > 0)) {
      const eyeDist =
        num(cam.orthoDistance, 0) ||
        len(sub(pos, cam.target ? readVec3(cam, 'target') : [0, 0, 0]));
      halfH = Math.max(1, eyeDist * 0.5);
    }
    if (!(halfW > 0)) halfW = halfH * aspect;
    const zoom = num(raw.zoom, 1) || 1;
    halfW /= zoom;
    halfH /= zoom;
    const origin = add(
      add(pos, scale(right, ndcX * halfW)),
      scale(up, ndcY * halfH),
    );
    return intersectYPlane(origin, forward, planeY);
  }

  let fovDeg = num(cam.fov, 0) || num(cam.fieldOfView, 0) || 60;
  try {
    const tc = getThreeCamera(app);
    if (tc?.isPerspectiveCamera && Number.isFinite(tc.fov)) fovDeg = tc.fov;
  } catch (_) {}
  if (fovDeg > Math.PI) {
    /* already degrees */
  } else if (fovDeg > 0 && fovDeg < Math.PI) {
    fovDeg = (fovDeg * 180) / Math.PI;
  }
  const tanHalf = Math.tan(((fovDeg * Math.PI) / 180) * 0.5);
  const dir = norm(
    add(
      add(forward, scale(right, ndcX * tanHalf * aspect)),
      scale(up, ndcY * tanHalf),
    ),
  );
  return intersectYPlane(pos, dir, planeY);
}

function tryCapture(app, x, y, planeY) {
  const cam = app?.camera;
  if (!cam) return null;
  const fns = [
    () => cam.captureWorldPosition?.([x, y], planeY),
    () => cam.captureWorldPosition?.({ x, y }, planeY),
    () => cam.screenToWorld?.([x, y], planeY),
    () => cam.screenToWorld?.(x, y, planeY),
    () => app.view?.screenToWorld?.([x, y], planeY),
  ];
  for (const fn of fns) {
    try {
      const p = fn?.();
      const v = asVec3(p);
      if (v) return [v[0], planeY, v[2]];
    } catch (_) {}
  }
  return null;
}

function tryPickGround(app, x, y, planeY) {
  const cam = app?.camera;
  if (!cam || typeof cam.pick !== 'function') return null;
  // Only local coords — clientX/Y against local APIs causes bottom/side drift.
  const attempts = [() => cam.pick(x, y), () => cam.pick([x, y]), () => cam.pick({ x, y })];
  for (const fn of attempts) {
    try {
      const r = fn();
      if (!r) continue;
      const obj = r.object || r.obj || r;
      const hit =
        asVec3(r.point) ||
        asVec3(r.position) ||
        asVec3(r.worldPosition) ||
        asVec3(obj?.position);
      if (!hit) continue;
      const isGround =
        obj?.name === 'editor-ground' ||
        obj?.userData?.editorHelper ||
        Math.abs(hit[1] - planeY) < 1.5;
      if (!isGround) continue;
      return [hit[0], planeY, hit[2]];
    } catch (_) {}
  }
  return null;
}

/**
 * Map a mouse click to a point on the ground plane (y = planeY).
 * @returns {[number, number, number] | null}
 */
export function groundHit(app, clientX, clientY, planeY = 0) {
  const { x, y, rect } = toLocalPoint(app, clientX, clientY);
  if (rect && (x < -2 || y < -2 || x > rect.width + 2 || y > rect.height + 2)) {
    return null;
  }

  // 1) THREE ray ↔ ground (accurate at oblique angles)
  let hit = acceptHit(app, threeUnprojectToGround(app, x, y, planeY), x, y, 36);
  if (hit) return hit;

  // 2) Geometric fallback (uses camera.up + real FOV when possible)
  hit = acceptHit(app, unprojectToGround(app, x, y, planeY), x, y, 36);
  if (hit) return hit;

  // 3) Engine capture / pick — only if round-trip reproject matches click
  hit = acceptHit(app, tryCapture(app, x, y, planeY), x, y, 36);
  if (hit) return hit;

  hit = acceptHit(app, tryPickGround(app, x, y, planeY), x, y, 36);
  if (hit) return hit;

  // 4) Last resort without validation (no THREE to validate against)
  hit = threeUnprojectToGround(app, x, y, planeY) || unprojectToGround(app, x, y, planeY);
  return hit;
}

/**
 * Build editable topology (verts / edges / faces) for mass primitives.
 * World-space coordinates for overlay editing.
 */

import { num, readVec3 } from './primitives.js';

function yawRotate(x, z, yawDeg) {
  const r = (yawDeg * Math.PI) / 180;
  const c = Math.cos(r);
  const s = Math.sin(r);
  return [x * c - z * s, x * s + z * c];
}

function addAngles(local, angles, origin) {
  // Apply yaw (Y) only for now — matches editor primarily
  const yaw = num(angles?.[1], 0);
  const [lx, ly, lz] = local;
  const [rx, rz] = yawRotate(lx, lz, yaw);
  return [origin[0] + rx, origin[1] + ly, origin[2] + rz];
}

/** @returns {{ verts: number[][], edges: number[][], faces: object[], kind: string }} */
export function buildTopology(obj) {
  if (!obj?.userData) return null;
  const type = obj.userData.editorType;
  const pos = readVec3(obj, 'position');
  const angles = obj.userData.angles || [0, num(obj.userData.yaw, 0), 0];
  const size = obj.userData.size || {};

  if (type === 'box') {
    const w = num(size.w, 1);
    const h = num(size.h, 1);
    const d = num(size.d, 1);
    const hx = w * 0.5;
    const hy = h * 0.5;
    const hz = d * 0.5;
    // local corners (center at origin)
    const local = [
      [-hx, -hy, -hz],
      [hx, -hy, -hz],
      [hx, -hy, hz],
      [-hx, -hy, hz],
      [-hx, hy, -hz],
      [hx, hy, -hz],
      [hx, hy, hz],
      [-hx, hy, hz],
    ];
    const verts = local.map((p) => addAngles(p, angles, pos));
    const edges = [
      [0, 1], [1, 2], [2, 3], [3, 0],
      [4, 5], [5, 6], [6, 7], [7, 4],
      [0, 4], [1, 5], [2, 6], [3, 7],
    ];
    const faces = [
      { id: 'x+', axis: 'x', sign: 1, verts: [1, 2, 6, 5], normal: rotateNormal([1, 0, 0], angles) },
      { id: 'x-', axis: 'x', sign: -1, verts: [0, 3, 7, 4], normal: rotateNormal([-1, 0, 0], angles) },
      { id: 'y+', axis: 'y', sign: 1, verts: [4, 5, 6, 7], normal: rotateNormal([0, 1, 0], angles) },
      { id: 'y-', axis: 'y', sign: -1, verts: [0, 1, 2, 3], normal: rotateNormal([0, -1, 0], angles) },
      { id: 'z+', axis: 'z', sign: 1, verts: [3, 2, 6, 7], normal: rotateNormal([0, 0, 1], angles) },
      { id: 'z-', axis: 'z', sign: -1, verts: [0, 1, 5, 4], normal: rotateNormal([0, 0, -1], angles) },
    ];
    return { kind: 'box', verts, edges, faces, meta: { w, h, d, pos, angles } };
  }

  if (type === 'cylinder') {
    const radius = num(size.radius, 1);
    const height = num(size.height, 1);
    const n = 12;
    const hy = height * 0.5;
    const local = [];
    for (let i = 0; i < n; i += 1) {
      const a = (i / n) * Math.PI * 2;
      local.push([Math.cos(a) * radius, -hy, Math.sin(a) * radius]);
    }
    for (let i = 0; i < n; i += 1) {
      const a = (i / n) * Math.PI * 2;
      local.push([Math.cos(a) * radius, hy, Math.sin(a) * radius]);
    }
    const verts = local.map((p) => addAngles(p, angles, pos));
    const edges = [];
    for (let i = 0; i < n; i += 1) {
      edges.push([i, (i + 1) % n]);
      edges.push([n + i, n + ((i + 1) % n)]);
      edges.push([i, n + i]);
    }
    const bottom = [...Array(n).keys()];
    const top = [...Array(n).keys()].map((i) => i + n);
    const faces = [
      { id: 'y+', axis: 'y', sign: 1, verts: top, normal: rotateNormal([0, 1, 0], angles) },
      { id: 'y-', axis: 'y', sign: -1, verts: bottom, normal: rotateNormal([0, -1, 0], angles) },
      { id: 'side', axis: 'radial', sign: 1, verts: bottom.concat(top), normal: null },
    ];
    return { kind: 'cylinder', verts, edges, faces, meta: { radius, height, pos, angles, segments: n } };
  }

  if (type === 'extrude') {
    const points = (obj.userData.points || []).map((p) => [num(p[0]), num(p[1])]);
    const height = num(size.height, 1);
    const n = points.length;
    if (n < 3) return null;
    const local = [];
    for (const p of points) local.push([p[0], 0, p[1]]);
    for (const p of points) local.push([p[0], height, p[1]]);
    // Extrude position is base center
    const verts = local.map((p) => addAngles(p, angles, pos));
    const edges = [];
    for (let i = 0; i < n; i += 1) {
      edges.push([i, (i + 1) % n]);
      edges.push([n + i, n + ((i + 1) % n)]);
      edges.push([i, n + i]);
    }
    const bottom = [...Array(n).keys()];
    const top = [...Array(n).keys()].map((i) => i + n);
    const faces = [
      { id: 'y+', axis: 'y', sign: 1, verts: top, normal: rotateNormal([0, 1, 0], angles) },
      { id: 'y-', axis: 'y', sign: -1, verts: bottom, normal: rotateNormal([0, -1, 0], angles) },
    ];
    for (let i = 0; i < n; i += 1) {
      const j = (i + 1) % n;
      const a = points[i];
      const b = points[j];
      const dx = b[0] - a[0];
      const dz = b[1] - a[1];
      const len = Math.hypot(dx, dz) || 1;
      // outward-ish normal in XZ (perp)
      const nx = dz / len;
      const nz = -dx / len;
      faces.push({
        id: `side-${i}`,
        axis: 'side',
        sign: 1,
        verts: [i, j, n + j, n + i],
        normal: rotateNormal([nx, 0, nz], angles),
        planEdge: i,
      });
    }
    return {
      kind: 'extrude',
      verts,
      edges,
      faces,
      meta: { points, height, pos, angles, count: n },
    };
  }

  return null;
}

function rotateNormal(n, angles) {
  const yaw = num(angles?.[1], 0);
  const [x, , z] = n;
  const [rx, rz] = yawRotate(x, z, yaw);
  return [rx, n[1], rz];
}

/**
 * Apply component drag delta (world units along drag axis) → patch for store.applyLive/update.
 */
export function applyComponentDrag(obj, component, deltaWorld, { mode }) {
  if (!obj?.userData) return null;
  const type = obj.userData.editorType;
  const pos = readVec3(obj, 'position');
  const size = { ...(obj.userData.size || {}) };
  const yaw = num(obj.userData.yaw, 0);

  if (component.kind === 'face') {
    const face = component.face;
    if (type === 'box') {
      const patch = { position: pos.slice() };
      // deltaWorld is already along the face's *outward* normal — do NOT multiply by sign again
      const d = deltaWorld;
      if (face.axis === 'x') {
        const nw = Math.max(0.05, num(size.w, 1) + d);
        const dw = nw - num(size.w, 1);
        patch.w = nw;
        const moved = yawRotate(dw * 0.5 * face.sign, 0, yaw);
        patch.position[0] = pos[0] + moved[0];
        patch.position[2] = pos[2] + moved[1];
      } else if (face.axis === 'y') {
        const nh = Math.max(0.05, num(size.h, 1) + d);
        const dh = nh - num(size.h, 1);
        patch.h = nh;
        patch.position[1] = pos[1] + dh * 0.5 * face.sign;
      } else if (face.axis === 'z') {
        const nd = Math.max(0.05, num(size.d, 1) + d);
        const dd = nd - num(size.d, 1);
        patch.d = nd;
        const moved = yawRotate(0, dd * 0.5 * face.sign, yaw);
        patch.position[0] = pos[0] + moved[0];
        patch.position[2] = pos[2] + moved[1];
      }
      return patch;
    }
    if (type === 'cylinder') {
      const patch = { position: pos.slice() };
      if (face.axis === 'y') {
        const d = deltaWorld;
        const nh = Math.max(0.05, num(size.height, 1) + d);
        const dh = nh - num(size.height, 1);
        patch.height = nh;
        patch.position[1] = pos[1] + dh * 0.5 * face.sign;
      } else if (face.axis === 'radial') {
        patch.radius = Math.max(0.05, num(size.radius, 1) + deltaWorld);
      }
      return patch;
    }
    if (type === 'extrude') {
      const patch = { position: pos.slice() };
      if (face.axis === 'y') {
        // delta along outward normal: +Y grows height; -Y moves base outward
        const d = deltaWorld;
        if (face.sign > 0) {
          patch.height = Math.max(0.05, num(size.height, 1) + d);
        } else {
          const nh = Math.max(0.05, num(size.height, 1) + d);
          const used = nh - num(size.height, 1);
          patch.height = nh;
          patch.position[1] = pos[1] - used;
        }
      } else if (face.axis === 'side' && face.planEdge != null) {
        // Push plan edge along its normal in local XZ
        const points = (obj.userData.points || []).map((p) => [num(p[0]), num(p[1])]);
        const i = face.planEdge;
        const j = (i + 1) % points.length;
        const n = face.normal;
        // inverse yaw to local
        const inv = yawRotate(n[0], n[2], -yaw);
        const lx = inv[0] * deltaWorld;
        const lz = inv[1] * deltaWorld;
        points[i][0] += lx;
        points[i][1] += lz;
        points[j][0] += lx;
        points[j][1] += lz;
        patch.points = points;
      }
      return patch;
    }
  }

  if (component.kind === 'vert') {
    const vi = component.index;
    if (type === 'extrude') {
      const points = (obj.userData.points || []).map((p) => [num(p[0]), num(p[1])]);
      const n = points.length;
      const height = num(size.height, 1);
      // deltaWorld is [dx,dy,dz] for vertex drag
      const d = deltaWorld;
      if (Array.isArray(d) && d.length >= 3) {
        const inv = yawRotate(d[0], d[2], -yaw);
        if (vi < n) {
          points[vi][0] += inv[0];
          points[vi][1] += inv[1];
          // also move linked top conceptually — same plan point
        } else {
          const bi = vi - n;
          points[bi][0] += inv[0];
          points[bi][1] += inv[1];
          // Y drag on top vert → height
          if (Math.abs(d[1]) > 1e-6) {
            return {
              points,
              height: Math.max(0.05, height + d[1]),
              position: pos.slice(),
            };
          }
        }
        if (Math.abs(d[1]) > 1e-6 && vi < n) {
          // bottom vert Y → move base
          return {
            points,
            height,
            position: [pos[0], pos[1] + d[1], pos[2]],
          };
        }
        return { points, position: pos.slice() };
      }
    }
    if (type === 'box') {
      // Convert-like: adjust size from corner pull along axes (Blender-ish box)
      const d = deltaWorld;
      if (!Array.isArray(d)) return null;
      const corners = [
        [-1, -1, -1], [1, -1, -1], [1, -1, 1], [-1, -1, 1],
        [-1, 1, -1], [1, 1, -1], [1, 1, 1], [-1, 1, 1],
      ];
      const c = corners[vi];
      if (!c) return null;
      const inv = yawRotate(d[0], d[2], -yaw);
      const patch = {
        w: Math.max(0.05, num(size.w, 1) + inv[0] * c[0]),
        h: Math.max(0.05, num(size.h, 1) + d[1] * c[1]),
        d: Math.max(0.05, num(size.d, 1) + inv[1] * c[2]),
        position: pos.slice(),
      };
      const dw = patch.w - num(size.w, 1);
      const dh = patch.h - num(size.h, 1);
      const dd = patch.d - num(size.d, 1);
      const moved = yawRotate(dw * 0.5 * c[0], dd * 0.5 * c[2], yaw);
      patch.position[0] += moved[0];
      patch.position[1] += dh * 0.5 * c[1];
      patch.position[2] += moved[1];
      return patch;
    }
  }

  if (component.kind === 'edge') {
    const [a, b] = component.verts || [];
    // Average of moving both endpoints as verts — reuse vert logic twice is hard;
    // treat as face-adjacent mid drag along shared direction
    if (type === 'box' && mode === 'edge') {
      const d = deltaWorld;
      if (!Array.isArray(d)) return null;
      // Determine dominant axis of edge in local space
      const corners = [
        [-1, -1, -1], [1, -1, -1], [1, -1, 1], [-1, -1, 1],
        [-1, 1, -1], [1, 1, -1], [1, 1, 1], [-1, 1, 1],
      ];
      const ca = corners[a];
      const cb = corners[b];
      if (!ca || !cb) return null;
      const shared = [ca[0] === cb[0] ? ca[0] : 0, ca[1] === cb[1] ? ca[1] : 0, ca[2] === cb[2] ? ca[2] : 0];
      const inv = yawRotate(d[0], d[2], -yaw);
      const patch = {
        w: Math.max(0.05, num(size.w, 1) + (shared[0] ? inv[0] * shared[0] : 0)),
        h: Math.max(0.05, num(size.h, 1) + (shared[1] ? d[1] * shared[1] : 0)),
        d: Math.max(0.05, num(size.d, 1) + (shared[2] ? inv[1] * shared[2] : 0)),
        position: pos.slice(),
      };
      const dw = patch.w - num(size.w, 1);
      const dh = patch.h - num(size.h, 1);
      const dd = patch.d - num(size.d, 1);
      const moved = yawRotate(dw * 0.5 * (shared[0] || 0), dd * 0.5 * (shared[2] || 0), yaw);
      patch.position[0] += moved[0];
      patch.position[1] += dh * 0.5 * (shared[1] || 0);
      patch.position[2] += moved[1];
      return patch;
    }
    if (type === 'extrude') {
      // Move both plan verts of an edge
      const points = (obj.userData.points || []).map((p) => [num(p[0]), num(p[1])]);
      const n = points.length;
      const d = deltaWorld;
      if (!Array.isArray(d)) return null;
      const inv = yawRotate(d[0], d[2], -yaw);
      const indices = [a, b].map((i) => (i >= n ? i - n : i));
      const uniq = [...new Set(indices)];
      for (const i of uniq) {
        if (points[i]) {
          points[i][0] += inv[0];
          points[i][1] += inv[1];
        }
      }
      const patch = { points, position: pos.slice() };
      if (Math.abs(d[1]) > 1e-6 && a >= n && b >= n) {
        patch.height = Math.max(0.05, num(size.height, 1) + d[1]);
      }
      return patch;
    }
  }

  return null;
}

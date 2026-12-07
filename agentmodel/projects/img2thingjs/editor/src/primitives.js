/**
 * Scene document helpers + ThingJS primitive create/destroy.
 * schema: thingjs-mass-editor.v1
 */

export const SCHEMA = 'thingjs-mass-editor.v1';
export const CLAY = '#F2F2F0';

export function num(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

export function readVec3(obj, key) {
  const v = obj?.[key];
  if (Array.isArray(v) && v.length >= 3) return [num(v[0]), num(v[1]), num(v[2])];
  if (v && typeof v === 'object') return [num(v.x), num(v.y), num(v.z)];
  return [0, 0, 0];
}

export function setVec3(obj, key, xyz) {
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

export function uid(prefix) {
  return `${prefix}-${Math.random().toString(36).slice(2, 8)}`;
}

function destroyObj(obj) {
  if (!obj) return;
  try {
    if (typeof obj.destroy === 'function') obj.destroy();
    else if (obj.parent) obj.parent = null;
  } catch (_) {}
}

function defaultSpec(type) {
  if (type === 'box') {
    return {
      type: 'box',
      w: 12,
      h: 18,
      d: 10,
      position: [0, 9, 0],
      yaw: 0,
      color: CLAY,
    };
  }
  if (type === 'cylinder') {
    return {
      type: 'cylinder',
      radius: 4,
      height: 16,
      position: [0, 8, 0],
      yaw: 0,
      color: CLAY,
    };
  }
  return {
    type: 'extrude',
    points: [
      [-6, -4],
      [6, -4],
      [6, 4],
      [-6, 4],
    ],
    height: 10,
    position: [0, 0, 0],
    yaw: 0,
    color: CLAY,
  };
}

/**
 * @param {typeof window.THING} THING
 * @param {any} parent
 * @param {object} spec
 */
export function createPrimitive(THING, parent, spec) {
  const id = spec.id || uid(spec.type || 'mesh');
  const color = spec.color || CLAY;
  const style = { color, roughness: 0.85, metalness: 0.02, opacity: 0.92 };
  const yaw = num(spec.yaw, 0);
  const angles = Array.isArray(spec.angles)
    ? [num(spec.angles[0]), num(spec.angles[1]), num(spec.angles[2])]
    : [0, yaw, 0];
  let obj = null;

  if (spec.type === 'box') {
    const w = Math.max(0.05, num(spec.w, 1));
    const h = Math.max(0.05, num(spec.h, 1));
    const d = Math.max(0.05, num(spec.d, 1));
    const pos = spec.position || [0, h * 0.5, 0];
    obj = new THING.Box(w, h, d, {
      name: id,
      parent,
      position: pos,
      style,
    });
    obj.userData = {
      editorId: id,
      editorType: 'box',
      size: { w, h, d },
      color,
      yaw: angles[1],
      angles,
    };
  } else if (spec.type === 'cylinder') {
    const radius = Math.max(0.05, num(spec.radius, 1));
    const height = Math.max(0.05, num(spec.height, 1));
    const pos = spec.position || [0, height * 0.5, 0];
    const opts = {
      name: id,
      parent,
      radiusTop: radius,
      radiusBottom: radius,
      height,
      position: pos,
      style,
    };
    try {
      obj = new THING.Cylinder(opts);
    } catch (_) {
      obj = new THING.Cylinder(radius, radius, height, {
        name: id,
        parent,
        position: pos,
        style,
      });
    }
    obj.userData = {
      editorId: id,
      editorType: 'cylinder',
      size: { radius, height },
      color,
      yaw: angles[1],
      angles,
    };
  } else if (spec.type === 'extrude') {
    const points = Array.isArray(spec.points) && spec.points.length >= 3
      ? spec.points.map((p) => [num(p[0]), num(p[1])])
      : defaultSpec('extrude').points;
    const height = Math.max(0.05, num(spec.height, 1));
    const pos = spec.position || [0, 0, 0];
    if (typeof THING.ExtrudeShape !== 'function') {
      throw new Error('THING.ExtrudeShape unavailable in this runtime');
    }
    obj = new THING.ExtrudeShape({
      name: id,
      parent,
      selfPlanePoints: points,
      height,
      position: pos,
      style,
    });
    obj.userData = {
      editorId: id,
      editorType: 'extrude',
      size: { height },
      points,
      color,
      yaw: angles[1],
      angles,
    };
  } else {
    throw new Error(`unknown type: ${spec.type}`);
  }

  if (angles[0] || angles[1] || angles[2]) {
    try {
      obj.angles = angles;
    } catch (_) {
      try {
        obj.rotation = angles;
      } catch (_) {}
    }
  }

  return obj;
}

export function serializeObject(obj) {
  const ud = obj?.userData || {};
  const id = ud.editorId || obj.name;
  const type = ud.editorType;
  const pos = readVec3(obj, 'position');
  const angles = ud.angles
    ? [num(ud.angles[0]), num(ud.angles[1]), num(ud.angles[2])]
    : [0, num(ud.yaw, 0), 0];
  const yaw = angles[1];
  const color = ud.color || CLAY;
  if (type === 'box') {
    const s = ud.size || {};
    return {
      id,
      type,
      w: num(s.w, 1),
      h: num(s.h, 1),
      d: num(s.d, 1),
      position: pos,
      yaw,
      angles,
      color,
    };
  }
  if (type === 'cylinder') {
    const s = ud.size || {};
    return {
      id,
      type,
      radius: num(s.radius, 1),
      height: num(s.height, 1),
      position: pos,
      yaw,
      angles,
      color,
    };
  }
  if (type === 'extrude') {
    return {
      id,
      type,
      points: (ud.points || []).map((p) => [num(p[0]), num(p[1])]),
      height: num(ud.size?.height, 1),
      position: pos,
      yaw,
      angles,
      color,
    };
  }
  return null;
}

export function createSceneStore(THING, parent, { onPick } = {}) {
  /** @type {Map<string, any>} */
  const nodes = new Map();
  let selectedId = null;

  function clear() {
    for (const obj of nodes.values()) destroyObj(obj);
    nodes.clear();
    selectedId = null;
  }

  function add(spec) {
    const full = { ...defaultSpec(spec.type || 'box'), ...spec };
    full.id = full.id || uid(full.type);
    if (nodes.has(full.id)) {
      remove(full.id);
    }
    const obj = createPrimitive(THING, parent, full);
    try {
      obj.on?.('click', () => {
        if (typeof onPick === 'function') onPick(full.id);
      });
    } catch (_) {}
    nodes.set(full.id, obj);
    return obj;
  }

  function remove(id) {
    const obj = nodes.get(id);
    if (!obj) return;
    destroyObj(obj);
    nodes.delete(id);
    if (selectedId === id) selectedId = null;
  }

  function get(id) {
    return nodes.get(id) || null;
  }

  function list() {
    return [...nodes.keys()];
  }

  function select(id) {
    selectedId = id && nodes.has(id) ? id : null;
    for (const [nid, obj] of nodes) {
      if (!obj?.style) continue;
      const base = obj.userData?.color || CLAY;
      try {
        obj.style.color = nid === selectedId ? '#FFE082' : base;
      } catch (_) {}
    }
    return selectedId;
  }

  function getSelected() {
    return selectedId ? nodes.get(selectedId) : null;
  }

  function getSelectedId() {
    return selectedId;
  }

  /** Recreate selected with new params (Box/Cylinder/Extrude size changes). */
  function update(id, patch) {
    const obj = nodes.get(id);
    if (!obj) return null;
    const prev = serializeObject(obj);
    if (!prev) return null;
    const next = { ...prev, ...patch, id, type: prev.type };
    if (patch.position) next.position = patch.position;
    if (patch.angles) next.angles = patch.angles;
    remove(id);
    const created = add(next);
    select(id);
    return created;
  }

  /** Live drag: mutate position / angles / temp scale. Size bake via update(). */
  function applyLive(id, patch) {
    const obj = nodes.get(id);
    if (!obj) return null;

    if (patch.liveScale) {
      setVec3(obj, 'scale', patch.liveScale);
      obj.userData._pendingSize = {
        w: patch.w,
        h: patch.h,
        d: patch.d,
        radius: patch.radius,
        height: patch.height,
        points: patch.points,
      };
      return obj;
    }

    if (patch.position) {
      setVec3(obj, 'position', patch.position);
    }
    if (patch.angles || patch.yaw != null) {
      const yaw = patch.yaw != null ? num(patch.yaw) : num(patch.angles?.[1], obj.userData?.yaw);
      const angles = patch.angles || [0, yaw, 0];
      obj.userData.yaw = yaw;
      obj.userData.angles = angles;
      try {
        obj.angles = angles;
      } catch (_) {
        try {
          obj.rotation = angles;
        } catch (_) {}
      }
    }
    if (patch.color) {
      obj.userData.color = patch.color;
      try {
        obj.style.color = id === selectedId ? '#FFE082' : patch.color;
      } catch (_) {}
    }
    return obj;
  }

  function commitLiveScale(id) {
    const obj = nodes.get(id);
    if (!obj) return null;
    const pending = obj.userData?._pendingSize;
    setVec3(obj, 'scale', [1, 1, 1]);
    if (!pending) return obj;
    delete obj.userData._pendingSize;
    const patch = {};
    if (pending.w != null) patch.w = pending.w;
    if (pending.h != null) patch.h = pending.h;
    if (pending.d != null) patch.d = pending.d;
    if (pending.radius != null) patch.radius = pending.radius;
    if (pending.height != null) patch.height = pending.height;
    if (pending.points) patch.points = pending.points;
    if (!Object.keys(patch).length) return obj;
    return update(id, patch);
  }

  function toJSON() {
    const objects = [];
    for (const obj of nodes.values()) {
      const s = serializeObject(obj);
      if (s) objects.push(s);
    }
    return { schema: SCHEMA, objects };
  }

  function fromJSON(doc) {
    clear();
    const objects = doc?.objects;
    if (!Array.isArray(objects)) return;
    for (const spec of objects) {
      if (!spec?.type) continue;
      try {
        add(spec);
      } catch (err) {
        console.warn('skip object', spec?.id, err);
      }
    }
  }

  return {
    clear,
    add,
    remove,
    get,
    list,
    select,
    getSelected,
    getSelectedId,
    update,
    applyLive,
    commitLiveScale,
    toJSON,
    fromJSON,
    nodes,
  };
}

export { defaultSpec, destroyObj };

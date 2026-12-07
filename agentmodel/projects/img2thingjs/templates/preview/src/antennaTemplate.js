/**
 * Prefab rooftop panel-antenna for ThingJS preview.
 * Fixed look (base / mast / RRU / white panel) — reuse per device instance.
 */

const STEEL = { color: '#A5AFB0', roughness: 0.41, metalness: 0.55 };
const CONCRETE = { color: '#A7A99F', roughness: 0.92, metalness: 0.02 };
const ANTENNA = { color: '#F4F3ED', roughness: 0.33, metalness: 0.08 };
const RUBBER = { color: '#293438', roughness: 0.94, metalness: 0.02 };

function addBox(THING, parent, name, w, h, d, position, style) {
  return new THING.Box(w, h, d, {
    name,
    parent,
    position,
    style: { ...style },
  });
}

/**
 * @param {typeof window.THING} THING
 * @param {{ parent?: object, id?: string, scale?: number }} [opts]
 */
export function createRooftopAntenna(THING, opts = {}) {
  if (!THING?.Box) throw new Error('THING.Box unavailable');
  const id = String(opts.id || 'antenna').trim() || 'antenna';
  const s = Number.isFinite(opts.scale) ? opts.scale : 1;
  const root = new THING.Object3D({
    name: id,
    parent: opts.parent || undefined,
  });
  root.userData = root.userData || {};
  root.userData.rooftopAntenna = true;
  root.userData.deviceId = id;

  // Concrete pad + steel plate
  addBox(THING, root, `${id}__pad`, 1.25 * s, 0.3 * s, 1.35 * s, [0, 0.15 * s, 0], CONCRETE);
  addBox(THING, root, `${id}__plate`, 0.49 * s, 0.055 * s, 0.49 * s, [0, 0.325 * s, 0], STEEL);

  // Mast (cylinder if available, else thin box)
  const mastH = 4.5 * s;
  const mastY = 0.35 * s + mastH * 0.5;
  if (typeof THING.Cylinder === 'function') {
    new THING.Cylinder({
      name: `${id}__mast`,
      parent: root,
      radiusTop: 0.065 * s,
      radiusBottom: 0.065 * s,
      height: mastH,
      position: [0, mastY, 0.07 * s],
      style: { ...STEEL },
    });
  } else {
    addBox(THING, root, `${id}__mast`, 0.13 * s, mastH, 0.13 * s, [0, mastY, 0.07 * s], STEEL);
  }

  // Braces
  for (const x of [-0.47 * s, 0.47 * s]) {
    addBox(THING, root, `${id}__brace-${x}`, 0.06 * s, 1.35 * s, 0.06 * s, [x * 0.55, 1.0 * s, 0.22 * s], STEEL);
    addBox(THING, root, `${id}__foot-${x}`, 0.16 * s, 0.035 * s, 0.18 * s, [x, 0.34 * s, 0.44 * s], STEEL);
  }

  // Clamps
  for (const y of [2.68 * s, 4.11 * s]) {
    addBox(THING, root, `${id}__clamp-${y}`, 0.24 * s, 0.11 * s, 0.45 * s, [0, y, -0.12 * s], STEEL);
  }

  // RRU
  addBox(THING, root, `${id}__rru`, 0.67 * s, 0.99 * s, 0.23 * s, [0, 1.82 * s, 0.34 * s], STEEL);
  for (let i = 0; i < 7; i += 1) {
    addBox(
      THING,
      root,
      `${id}__fin-${i}`,
      0.022 * s,
      0.88 * s,
      0.08 * s,
      [-0.24 * s + i * 0.08 * s, 1.82 * s, 0.48 * s],
      STEEL,
    );
  }

  // Panel group (tiltable)
  const panel = new THING.Object3D({ name: 'panel', parent: root });
  panel.position = [0, 3.38 * s, -0.39 * s];
  addBox(THING, panel, `${id}__panel`, 0.7 * s, 2.62 * s, 0.3 * s, [0, 0, 0], ANTENNA);
  addBox(THING, panel, `${id}__panel-rail`, 0.47 * s, 0.035 * s, 0.16 * s, [0, -1.28 * s, 0.02 * s], STEEL);

  // Dummy cable stubs
  addBox(THING, root, `${id}__cable`, 0.12 * s, 0.9 * s, 0.06 * s, [0.12 * s, 1.5 * s, 0.12 * s], RUBBER);

  root.userData.footprintRadius = 0.96 * s;
  root.userData.defaultHeight = 4.82 * s;
  return root;
}

/**
 * Apply pose: world position on roof + azimuth/tilt.
 * @param {object} group
 * @param {{ x:number, y:number, z:number, azimuth?:number, tilt?:number }} pose
 */
export function transformRooftopAntenna(group, pose) {
  if (!group || !pose) return;
  try {
    group.position = [pose.x, pose.y, pose.z];
  } catch (_) {
    try {
      group.position.x = pose.x;
      group.position.y = pose.y;
      group.position.z = pose.z;
    } catch (_) {}
  }
  const az = Number(pose.azimuth) || 0;
  const tilt = Number(pose.tilt) || 0;
  const yaw = (-az * Math.PI) / 180;
  try {
    if (group.rotation) {
      if (Array.isArray(group.rotation)) group.rotation = [0, yaw, 0];
      else group.rotation.y = yaw;
    }
  } catch (_) {}
  try {
    const panel = typeof group.getObjectByName === 'function'
      ? group.getObjectByName('panel')
      : null;
    if (panel?.rotation != null) {
      const rx = (-tilt * Math.PI) / 180;
      if (Array.isArray(panel.rotation)) panel.rotation = [rx, 0, 0];
      else panel.rotation.x = rx;
    }
  } catch (_) {}
}

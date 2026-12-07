/**
 * Campus-mode stub factory: site pad + labeled building masses.
 * Hover / right-click pick uses mass names matching reviews/campus-units.json.
 */
const PASS_ORDER = [
  "blockout",
  "structural-pass",
  "form-refinement",
  "material-pass",
  "surface-pass",
  "lighting-pass",
  "interaction-pass",
  "optimization-pass",
];

const REF_CAM = {
  projection: "Orthographic",
  elevDeg: 42,
  azimDeg: 38,
  side: 1,
  target: [0, 12, 0],
  orthoDistance: 220,
  eyeDist: 220,
  fovDeg: 28,
  massingAuthority: "campus-aerial",
};

/** Default campus layout (rough courtyard campus — agent may refine). */
const BUILDINGS = [
  { name: "bldg-A1", w: 36, h: 22, d: 18, x: -48, y: 11, z: 42 },
  { name: "bldg-A2", w: 40, h: 24, d: 18, x: 0, y: 12, z: 44 },
  { name: "bldg-A3", w: 32, h: 20, d: 16, x: 48, y: 10, z: 40 },
  { name: "bldg-B1", w: 34, h: 18, d: 16, x: -50, y: 9, z: -38 },
  { name: "bldg-B2", w: 38, h: 20, d: 16, x: -8, y: 10, z: -40 },
  { name: "bldg-B3", w: 30, h: 18, d: 14, x: 42, y: 9, z: -36 },
  { name: "bldg-C1", w: 28, h: 16, d: 28, x: 8, y: 8, z: 4 },
  { name: "link-AB", w: 8, h: 4, d: 56, x: -20, y: 14, z: 2 },
];

export function createThingModel(app, options = {}) {
  const THING =
    typeof window !== "undefined" && window.THING
      ? window.THING
      : globalThis.THING;
  if (!THING) throw new Error("THING runtime missing");
  const parent = options.parent;
  if (!parent) throw new Error("createThingModel requires options.parent");

  const passId = options.passId || "blockout";
  const root = new THING.Object3D({ parent, name: "campus-root" });
  const nodes = {};

  const box = (name, w, h, d, x, y, z, color = "#d8d6d0") => {
    const obj = new THING.Box({
      name,
      parent: root,
      width: w,
      height: h,
      depth: d,
      position: [x, y, z],
      style: { color, roughness: 0.85, metalness: 0.05 },
    });
    nodes[name] = obj;
    try {
      const ud = obj.userData || {};
      ud.campusUnit = true;
      ud.unitId = name;
      ud.pickable = true;
      obj.userData = ud;
    } catch (_) {}
    return obj;
  };

  // Site pad — matches aerial planning envelope (agent should resize to underlay)
  box("mass-campus-ground", 160, 0.35, 140, 0, 0.175, 0, "#9aa396");

  for (const b of BUILDINGS) {
    box(b.name, b.w, b.h, b.d, b.x, b.y, b.z, "#c9c4bb");
  }

  const rootUd = root.userData || {};
  rootUd.sculptPass = "blockout";
  rootUd.sculptRuntime = {
      passId,
      passOrder: PASS_ORDER,
      camera: { ...REF_CAM },
      REF_CAM: { ...REF_CAM },
      nodes,
      campus: true,
      note: "园区白模：场地底座 + 楼栋单元。右键楼栋上传实拍后细修该单元。",
  };
  root.userData = rootUd;
  return root;
}

function normalizeProjection(raw) {
  const p = String(raw || "Orthographic").trim();
  if (p === "Perspective" || p.toLowerCase() === "perspective") return "Perspective";
  return "Orthographic";
}

export function frameThingModelCamera(app, root, options = {}) {
  const cam = app?.camera;
  if (!cam) return;
  const lock =
    options.camera ||
    root?.userData?.sculptRuntime?.camera ||
    root?.userData?.sculptRuntime?.REF_CAM ||
    REF_CAM;
  const target = lock.target || [0, 12, 0];
  const dist = Number(lock.orthoDistance || lock.eyeDist || 220);
  const elev = ((Number(lock.elevDeg) || 42) * Math.PI) / 180;
  const azim = ((Number(lock.azimDeg) || 38) * Math.PI) / 180;
  const side = Number(lock.side) || 1;
  const y = target[1] + Math.sin(elev) * dist;
  const hz = Math.cos(elev) * dist;
  const x = target[0] + Math.sin(azim) * hz * side;
  const z = target[2] + Math.cos(azim) * hz;
  const position = [x, y, z];
  const projection = normalizeProjection(
    options.projection || lock.projection || "Orthographic",
  );
  const fov = Number(options.fovDeg ?? lock.fovDeg ?? 28);

  try {
    if (typeof cam.setProjectionType === "function") {
      cam.setProjectionType(projection);
    }
  } catch (_) {}

  try {
    if (typeof cam.flyTo === "function") {
      cam.flyTo({ position, target, time: 0, duration: 0 });
    } else {
      cam.position = position;
      if (typeof cam.lookAt === "function") cam.lookAt(target);
      else cam.target = target;
    }
  } catch (_) {
    try {
      cam.position = position;
    } catch (__) {}
  }

  try {
    if (typeof cam.setProjectionType === "function") {
      cam.setProjectionType(projection);
    }
  } catch (_) {}
  try {
    if (projection === "Orthographic") cam.orthoDistance = dist;
    else cam.fov = fov;
  } catch (_) {}

  app.userData = app.userData || {};
  app.userData.refCamera = {
    ...lock,
    projection,
    position,
    target,
    eyeDist: dist,
    orthoDistance: dist,
    fovDeg: fov,
  };
}

export default createThingModel;

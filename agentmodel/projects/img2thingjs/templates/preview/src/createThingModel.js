/**
 * Stub factory for freshly initialized cases (before editor handoff / agent write).
 * Preview can boot and show multi-view references without a real massing yet.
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
  elevDeg: 28,
  azimDeg: 42,
  side: 1,
  target: [0, 8, 0],
  orthoDistance: 48,
  eyeDist: 48,
  fovDeg: 28,
  massingAuthority: "stub",
};

export function createThingModel(app, options = {}) {
  const THING =
    typeof window !== "undefined" && window.THING
      ? window.THING
      : globalThis.THING;
  if (!THING) throw new Error("THING runtime missing");
  const parent = options.parent;
  if (!parent) throw new Error("createThingModel requires options.parent");

  const passId = options.passId || "blockout";
  const root = new THING.Object3D({ parent, name: "img2thingjs-stub-root" });

  // Tiny orientation marker — not real massing
  try {
    new THING.Box(2, 0.2, 2, {
      parent: root,
      name: "stub-ground-marker",
      position: [0, 0.1, 0],
      style: { color: "#3a4555", roughness: 1, metalness: 0 },
    });
  } catch (_) {}

  root.userData = {
    ...(root.userData || {}),
    sculptRuntime: {
      passId,
      passOrder: PASS_ORDER,
      camera: { ...REF_CAM },
      REF_CAM: { ...REF_CAM },
      stub: true,
      note: "占位工厂：请在体块编辑器交接，或由 Agent 写入真实 createThingModel.js",
    },
  };
  return root;
}

function normalizeProjection(raw) {
  const p = String(raw || "Orthographic").trim();
  if (p === "Perspective" || p.toLowerCase() === "perspective") return "Perspective";
  return "Orthographic";
}

/**
 * Lock preview / capture camera.
 * options.projection / options.fovDeg override factory REF_CAM (from reviews/camera-projection.json).
 */
export function frameThingModelCamera(app, root, options = {}) {
  const cam = app?.camera;
  if (!cam) return;
  const lock =
    options.camera ||
    root?.userData?.sculptRuntime?.camera ||
    root?.userData?.sculptRuntime?.REF_CAM ||
    REF_CAM;
  const projection = normalizeProjection(
    options.projection || lock.projection || "Orthographic",
  );
  const target = Array.isArray(lock.target) ? lock.target.slice() : [0, 8, 0];
  const dist = Number(
    projection === "Perspective"
      ? lock.eyeDist || lock.orthoDistance || 48
      : lock.orthoDistance || lock.eyeDist || 48,
  );
  const fovDeg = Number(options.fovDeg || lock.fovDeg || 28);
  const elev = ((Number(lock.elevDeg) || 28) * Math.PI) / 180;
  const azim = ((Number(lock.azimDeg) || 42) * Math.PI) / 180;
  const side = Number(lock.side) || 1;
  const y = target[1] + Math.sin(elev) * dist;
  const hz = Math.cos(elev) * dist;
  const x = target[0] + Math.sin(azim) * hz * side;
  const z = target[2] + Math.cos(azim) * hz;
  const position = [x, y, z];

  const applyProjection = () => {
    try {
      if (typeof cam.setProjectionType === "function") {
        cam.setProjectionType(projection);
      }
    } catch (_) {}
    try {
      cam.fov = fovDeg;
    } catch (_) {}
    if (projection === "Orthographic") {
      try {
        cam.orthoDistance = dist;
      } catch (_) {}
    }
  };

  applyProjection();
  try {
    if (typeof cam.flyTo === "function") {
      cam.flyTo({ position, target, time: 0, duration: 0 });
    } else {
      cam.position = position;
      if (typeof cam.lookAt === "function") cam.lookAt(target);
      else if (cam.target != null) cam.target = target;
    }
  } catch (_) {
    try {
      cam.position = position;
      if (cam.target != null) cam.target = target;
    } catch (__) {}
  }
  // flyTo can reset projection — re-apply
  applyProjection();
  requestAnimationFrame(applyProjection);

  const resolved = {
    ...lock,
    projection,
    fovDeg,
    eyeDist: dist,
    orthoDistance: dist,
    target,
    position,
  };
  try {
    app.userData = app.userData || {};
    app.userData.refCamera = resolved;
  } catch (_) {}
  try {
    root.userData = root.userData || {};
    root.userData.sculptRuntime = {
      ...(root.userData.sculptRuntime || {}),
      camera: resolved,
      REF_CAM: resolved,
    };
  } catch (_) {}

  if (options.lockControls) {
    try {
      if (cam.enablePan != null) cam.enablePan = false;
      if (cam.enableRotate != null) cam.enableRotate = false;
      if (cam.enableZoom != null) cam.enableZoom = false;
    } catch (_) {}
  }
}

export default createThingModel;

/**
 * Campus building pick: hover highlight + right-click add reference images.
 * Works with stub bldg-/link- names and agent mass- groups under campus root.
 * Uses screen-AABB picking (ThingJS has no reliable queryByEvent).
 */

const HIGHLIGHT = "#3d8bfd";
const SKIP_NAMES = new Set([
  "floor",
  "mass-campus-ground",
  "stub-ground-marker",
  "campus-root",
  "campus-blockout",
  "campus-material-root",
  "img2thingjs-stub-root",
]);

function nameOf(obj) {
  try {
    return String(obj?.name || "").trim();
  } catch (_) {
    return "";
  }
}

function asVec3(v) {
  if (!v) return null;
  if (Array.isArray(v) && v.length >= 3) {
    return [Number(v[0]) || 0, Number(v[1]) || 0, Number(v[2]) || 0];
  }
  if (typeof v === "object") {
    return [Number(v.x) || 0, Number(v.y) || 0, Number(v.z) || 0];
  }
  return null;
}

function childList(obj) {
  const kids = obj && obj.children;
  if (!kids || typeof kids.length !== "number") return [];
  const n = Math.min(kids.length, 256);
  const list = [];
  for (let i = 0; i < n; i += 1) {
    const c = kids[i];
    if (c && c !== obj) list.push(c);
  }
  return list;
}

function isUnitCandidateName(n) {
  if (!n || SKIP_NAMES.has(n)) return false;
  if (n.startsWith("facade-") || n.startsWith("cue-")) return false;
  if (n.startsWith("bldg-") || n.startsWith("link-")) return true;
  if (n.startsWith("mass-")) return true;
  return false;
}

function unitIdOf(obj, knownIds) {
  if (!obj) return null;
  try {
    const ud = obj.userData || {};
    if (ud.unitId) return String(ud.unitId);
    if (ud.campusUnit && obj.name) return String(obj.name);
  } catch (_) {}
  const n = nameOf(obj);
  if (!n) return null;
  if (knownIds && knownIds.has(n)) return n;
  if (isUnitCandidateName(n)) return n;
  return null;
}

function resolveUnitRoot(hit, knownIds) {
  let cur = hit;
  for (let i = 0; i < 12 && cur; i += 1) {
    const id = unitIdOf(cur, knownIds);
    if (id) return { obj: cur, id };
    cur = cur.parent;
  }
  return null;
}

function readBoxHalf(obj) {
  try {
    const stored = obj.userData?.massingSize;
    if (stored) {
      const w = Number(stored.w);
      const h = Number(stored.h);
      const d = Number(stored.d);
      if ([w, h, d].every((x) => Number.isFinite(x) && x > 0)) {
        return [w * 0.5, h * 0.5, d * 0.5];
      }
    }
  } catch (_) {}
  const w = Number(obj.width);
  const h = Number(obj.height);
  const d = Number(obj.depth);
  if ([w, h, d].every((x) => Number.isFinite(x) && x > 0)) {
    return [w * 0.5, h * 0.5, d * 0.5];
  }
  const sc = asVec3(obj.scale);
  if (sc && sc.every((x) => Number.isFinite(x) && Math.abs(x) > 1e-4)) {
    // Many ThingJS boxes keep constructor size in scale.
    return [Math.abs(sc[0]) * 0.5, Math.abs(sc[1]) * 0.5, Math.abs(sc[2]) * 0.5];
  }
  return null;
}

function worldPos(obj) {
  try {
    if (typeof obj.getWorldPosition === "function") {
      const p = obj.getWorldPosition();
      const v = asVec3(p);
      if (v) return v;
    }
  } catch (_) {}
  return asVec3(obj.position) || [0, 0, 0];
}

/** Expand aabb with local-axis box at world position (ignores rotation — good enough for massing). */
function expandAabb(aabb, cx, cy, cz, hx, hy, hz) {
  aabb[0] = Math.min(aabb[0], cx - hx);
  aabb[1] = Math.min(aabb[1], cy - hy);
  aabb[2] = Math.min(aabb[2], cz - hz);
  aabb[3] = Math.max(aabb[3], cx + hx);
  aabb[4] = Math.max(aabb[4], cy + hy);
  aabb[5] = Math.max(aabb[5], cz + hz);
}

function computeAabb(root) {
  const aabb = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  let found = false;
  const walk = (obj, seen) => {
    if (!obj || seen.has(obj)) return;
    seen.add(obj);
    const half = readBoxHalf(obj);
    if (half) {
      const p = worldPos(obj);
      expandAabb(aabb, p[0], p[1], p[2], half[0], half[1], half[2]);
      found = true;
    }
    for (const c of childList(obj)) walk(c, seen);
  };
  walk(root, new Set());
  if (!found) return null;
  return aabb;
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
    app?.view?.camera,
  ];
  for (const c of candidates) {
    if (!c) continue;
    if (c.isPerspectiveCamera || c.isOrthographicCamera) return c;
    if (c.projectionMatrix && (c.matrixWorldInverse || c.matrixWorld)) return c;
  }
  return null;
}

function getViewportRect(app, container) {
  try {
    const host = container || app?.container || app?.domElement;
    const canvas =
      (host?.tagName === "CANVAS" ? host : null) ||
      host?.querySelector?.("canvas");
    if (canvas?.getBoundingClientRect) {
      const r = canvas.getBoundingClientRect();
      if (r.width > 2 && r.height > 2) return r;
    }
    if (host?.getBoundingClientRect) return host.getBoundingClientRect();
  } catch (_) {}
  return null;
}

function projectWorld(app, container, x, y, z) {
  const THREE = getTHREE();
  const cam = getThreeCamera(app);
  const rect = getViewportRect(app, container);
  if (!THREE?.Vector3 || !cam || !rect) return null;
  try {
    cam.updateMatrixWorld?.(true);
    cam.updateProjectionMatrix?.();
    const v = new THREE.Vector3(x, y, z);
    v.project(cam);
    if (!Number.isFinite(v.x) || !Number.isFinite(v.y)) return null;
    return {
      x: (v.x * 0.5 + 0.5) * rect.width + rect.left,
      y: (-v.y * 0.5 + 0.5) * rect.height + rect.top,
      z: v.z,
    };
  } catch (_) {
    return null;
  }
}

function screenBoundsFromAabb(app, container, aabb) {
  const corners = [
    [aabb[0], aabb[1], aabb[2]],
    [aabb[0], aabb[1], aabb[5]],
    [aabb[0], aabb[4], aabb[2]],
    [aabb[0], aabb[4], aabb[5]],
    [aabb[3], aabb[1], aabb[2]],
    [aabb[3], aabb[1], aabb[5]],
    [aabb[3], aabb[4], aabb[2]],
    [aabb[3], aabb[4], aabb[5]],
  ];
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let minZ = Infinity;
  let any = false;
  for (const c of corners) {
    const p = projectWorld(app, container, c[0], c[1], c[2]);
    if (!p || p.z > 1.2 || p.z < -1.2) continue;
    any = true;
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
    minZ = Math.min(minZ, p.z);
  }
  if (!any) return null;
  return { minX, minY, maxX, maxY, minZ, area: (maxX - minX) * (maxY - minY) };
}

function collectUnits(root, knownIds) {
  const out = [];
  const seen = new Set();
  const push = (obj, id) => {
    if (!obj || !id || seen.has(id) || SKIP_NAMES.has(id)) return;
    seen.add(id);
    try {
      const ud = obj.userData || {};
      ud.campusUnit = true;
      ud.unitId = id;
      obj.userData = ud;
    } catch (_) {}
    out.push({ obj, id });
  };

  // Prefer explicit campus-units massName matches anywhere under root.
  const walkKnown = (obj, visited) => {
    if (!obj || visited.has(obj)) return;
    visited.add(obj);
    const n = nameOf(obj);
    if (n && knownIds.has(n)) push(obj, n);
    for (const c of childList(obj)) walkKnown(c, visited);
  };
  if (knownIds.size) walkKnown(root, new Set());

  // Always include direct children that look like building groups.
  for (const c of childList(root)) {
    const n = nameOf(c);
    if (isUnitCandidateName(n)) push(c, n);
  }

  // Stub: bldg/link may be direct Box children of root.
  for (const c of childList(root)) {
    const n = nameOf(c);
    if (n.startsWith("bldg-") || n.startsWith("link-")) push(c, n);
  }

  return out;
}

function setTint(obj, color) {
  try {
    if (obj.style) obj.style.color = color;
  } catch (_) {}
}

function snapshotColors(root, baseMap) {
  const walk = (obj, seen) => {
    if (!obj || seen.has(obj)) return;
    seen.add(obj);
    if (readBoxHalf(obj) && !baseMap.has(obj)) {
      let c = "#c9c4bb";
      try {
        c = obj.style?.color || c;
      } catch (_) {}
      baseMap.set(obj, c);
    }
    for (const c of childList(obj)) walk(c, seen);
  };
  walk(root, new Set());
}

function tintTree(root, color, baseMap) {
  const walk = (obj, seen) => {
    if (!obj || seen.has(obj)) return;
    seen.add(obj);
    if (readBoxHalf(obj)) {
      if (baseMap && !baseMap.has(obj)) {
        let c = "#c9c4bb";
        try {
          c = obj.style?.color || c;
        } catch (_) {}
        baseMap.set(obj, c);
      }
      setTint(obj, color);
    }
    for (const c of childList(obj)) walk(c, seen);
  };
  walk(root, new Set());
}

function restoreTree(root, baseMap) {
  const walk = (obj, seen) => {
    if (!obj || seen.has(obj)) return;
    seen.add(obj);
    if (baseMap.has(obj)) setTint(obj, baseMap.get(obj));
    for (const c of childList(obj)) walk(c, seen);
  };
  walk(root, new Set());
}

export function createCampusPicker({
  app,
  root,
  container,
  onAddReferences,
  statusEl,
  knownUnitIds = [],
}) {
  if (!app || !root || !container) {
    return { dispose() {}, getSelected: () => null, unitCount: 0 };
  }

  const knownIds = new Set(
    (knownUnitIds || []).map((x) => String(x || "").trim()).filter(Boolean),
  );
  const units = collectUnits(root, knownIds);
  const baseColors = new Map();
  for (const u of units) snapshotColors(u.obj, baseColors);

  let hover = null;
  let menuEl = null;
  let selected = null;

  function clearHover() {
    if (hover) restoreTree(hover.obj, baseColors);
    hover = null;
  }

  function hideMenu() {
    if (menuEl) {
      menuEl.remove();
      menuEl = null;
    }
  }

  function showMenu(clientX, clientY, unit) {
    hideMenu();
    if (!unit) return;
    selected = unit;
    menuEl = document.createElement("div");
    menuEl.className = "campus-ctx-menu";
    menuEl.style.cssText = [
      "position:fixed",
      `left:${Math.min(clientX, window.innerWidth - 180)}px`,
      `top:${Math.min(clientY, window.innerHeight - 80)}px`,
      "z-index:40",
      "background:rgba(20,24,28,.94)",
      "border:1px solid rgba(255,255,255,.18)",
      "border-radius:10px",
      "padding:6px",
      "min-width:160px",
      "box-shadow:0 8px 28px rgba(0,0,0,.45)",
      "font:13px/1.4 Segoe UI,PingFang SC,sans-serif",
      "color:#eee",
    ].join(";");
    const label = document.createElement("div");
    label.textContent = `建筑单元 · ${unit.id}`;
    label.style.cssText =
      "padding:6px 10px 4px;font-size:11px;color:rgba(255,255,255,.55)";
    const btn = document.createElement("button");
    btn.type = "button";
    btn.textContent = "添加参考图";
    btn.style.cssText = [
      "display:block",
      "width:100%",
      "border:0",
      "border-radius:8px",
      "padding:10px 12px",
      "background:#0f6b5c",
      "color:#fff",
      "cursor:pointer",
      "font:inherit",
      "text-align:left",
    ].join(";");
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      hideMenu();
      onAddReferences?.(unit.id, unit.obj);
    });
    menuEl.appendChild(label);
    menuEl.appendChild(btn);
    document.body.appendChild(menuEl);
  }

  function pickFromEvent(ev) {
    // Prefer engine hit if present, then climb to unit root.
    try {
      const hitters = [
        () => app.queryByEvent?.(ev),
        () => app.pick?.(ev.clientX, ev.clientY),
        () => app.camera?.pick?.(ev.clientX, ev.clientY),
      ];
      for (const fn of hitters) {
        let hit = null;
        try {
          hit = fn();
        } catch (_) {}
        if (!hit) continue;
        if (hit.object) hit = hit.object;
        const resolved = resolveUnitRoot(hit, knownIds);
        if (resolved) {
          const match = units.find((u) => u.id === resolved.id);
          if (match) return match;
          return resolved;
        }
      }
    } catch (_) {}

    // Screen AABB: smallest containing rect wins (then nearest depth).
    let best = null;
    for (const u of units) {
      const aabb = computeAabb(u.obj);
      if (!aabb) continue;
      const sb = screenBoundsFromAabb(app, container, aabb);
      if (!sb) continue;
      const pad = 4;
      if (
        ev.clientX < sb.minX - pad ||
        ev.clientX > sb.maxX + pad ||
        ev.clientY < sb.minY - pad ||
        ev.clientY > sb.maxY + pad
      ) {
        continue;
      }
      if (
        !best ||
        sb.area < best.area - 1 ||
        (Math.abs(sb.area - best.area) < 1 && sb.minZ < best.minZ)
      ) {
        best = { unit: u, area: sb.area, minZ: sb.minZ };
      }
    }
    return best?.unit || null;
  }

  function onMove(ev) {
    const hit = pickFromEvent(ev);
    if (hit === hover || (hit && hover && hit.id === hover.id)) return;
    clearHover();
    if (hit) {
      hover = hit;
      tintTree(hit.obj, HIGHLIGHT, baseColors);
      if (statusEl) {
        statusEl.textContent = `园区 · 悬停 ${hit.id}（右键添加参考图）`;
      }
    }
  }

  function onContext(ev) {
    ev.preventDefault();
    ev.stopPropagation();
    const hit = pickFromEvent(ev) || hover;
    if (!hit) {
      hideMenu();
      return;
    }
    showMenu(ev.clientX, ev.clientY, hit);
  }

  function onDown(ev) {
    if (ev.button === 0) hideMenu();
  }

  container.addEventListener("pointermove", onMove);
  container.addEventListener("contextmenu", onContext);
  window.addEventListener("pointerdown", onDown);

  if (statusEl && units.length) {
    statusEl.textContent = `园区 · 可拾取 ${units.length} 栋（悬停高亮，右键添加参考图）`;
  } else if (statusEl) {
    statusEl.textContent = "园区 · 未找到可拾取楼栋分组（需 mass-/bldg-/link-）";
  }

  return {
    dispose() {
      clearHover();
      hideMenu();
      container.removeEventListener("pointermove", onMove);
      container.removeEventListener("contextmenu", onContext);
      window.removeEventListener("pointerdown", onDown);
      selected = null;
    },
    getSelected: () => selected,
    unitCount: units.length,
    units: units.map((u) => u.id),
  };
}

export default createCampusPicker;

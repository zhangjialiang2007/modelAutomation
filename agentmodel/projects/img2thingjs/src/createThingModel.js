/**
 * img2thingjs factory — Modern Office Building (v4)
 * Refined proportions, camera, and details to match reference image
 * Layout: tower RIGHT, glass pavilion LEFT, guard house bottom-right
 */

function boxAt(THING, parent, name, sx, sy, sz, cx, cy, cz, color, nodes, opts = {}) {
  const obj = new THING.Box(sx, sy, sz, {
    parent,
    name,
    position: [cx, cy, cz],
    style: {
      color,
      roughness: opts.roughness ?? 0.85,
      metalness: opts.metalness ?? 0,
      opacity: opts.opacity ?? 1,
      transparent: opts.transparent ?? false,
    },
  });
  if (nodes) nodes[name] = obj;
  return obj;
}

function extrudeAt(THING, parent, name, points, height, cx, cy, cz, color, nodes, opts = {}) {
  if (typeof THING.ExtrudeShape !== 'function') {
    return boxAt(THING, parent, name, 10, height, 10, cx, cy + height / 2, cz, color, nodes);
  }
  const obj = new THING.ExtrudeShape({
    parent,
    name,
    selfPlanePoints: points,
    height,
    position: [cx, cy, cz],
    style: {
      color,
      roughness: opts.roughness ?? 0.85,
      metalness: opts.metalness ?? 0,
    },
  });
  if (nodes) nodes[name] = obj;
  return obj;
}

export function createThingModel(app, options = {}) {
  const THING = (typeof window !== 'undefined' && window.THING) ? window.THING : globalThis.THING;
  if (!THING) throw new Error('THING runtime missing');
  const parent = options.parent;
  if (!parent) throw new Error('createThingModel requires options.parent');

  const nodes = {};
  const root = new THING.Object3D({ parent, name: 'ModernOfficeBuilding' });

  // ============================================================
  // Color palette (matched to reference)
  // ============================================================
  const C = {
    towerFront:    '#555555',   // dark charcoal - front face
    towerSide:     '#D5CFC4',   // cream/beige - right side wall
    towerSideWin:  '#2A2A2A',   // dark window glass on side
    finDark:       '#3A3A3A',   // vertical fins (darker)
    finLight:      '#606060',   // horizontal band lines
    glassPavilion: '#A8C8DC',   // glass curtain wall (light blue-tinted)
    glassFrame:    '#707070',   // glass frame/mullion
    roofGarden:    '#4A7C59',   // green vegetation
    trellis:       '#888888',   // roof trellis/pergola
    ground:        '#D0D0D0',   // ground plaza
    guardWall:     '#C0C0C0',   // guard house walls
    guardDoor:     '#4A7A9A',   // blue door
    canopy:        '#505050',   // entrance canopy
    penthouse:     '#686868',   // roof penthouse
    windowGlass:   '#253040',   // general window glass
    white:         '#E8E8E8',   // accent white/roof edges
    parapet:       '#B0AAA0',   // parapet/roof edge
  };

  // ============================================================
  // Dimensions (refined to match reference proportions)
  // Tower: tall narrow slab, ~11 stories
  // Pavilion: 2-story glass box, ~40% of tower width
  // ============================================================
  const STOREY_H = 3.8;
  const TOWER_FLOORS = 11;
  const TOWER_W = 28;    // front face width (narrower)
  const TOWER_D = 22;    // depth
  const TOWER_H = STOREY_H * TOWER_FLOORS; // ~41.8

  const PAV_W = 12;      // pavilion width (~43% of tower)
  const PAV_D = 10;
  const PAV_FLOORS = 2;
  const PAV_H = STOREY_H * PAV_FLOORS; // ~7.6

  const GUARD_W = 5;
  const GUARD_D = 4;
  const GUARD_H = 2.8;

  // ============================================================
  // LAYOUT: Tower at x=0..TOWER_W, Pavilion at x=-PAV_W..0
  // Reference: pavilion LEFT, tower RIGHT
  // ============================================================

  // 1. Ground plaza
  boxAt(THING, root, 'ground', 52, 0.25, 34, 5, 0.125, 9, C.ground, nodes);

  // 2. Main tower body (dark charcoal front)
  const towerFootprint = [
    [0, 0], [0, TOWER_D], [TOWER_W, TOWER_D], [TOWER_W, 0]
  ];
  extrudeAt(THING, root, 'towerBody', towerFootprint, TOWER_H, 0, 0, 0, C.towerFront, nodes);

  // 3. Tower side face overlay (cream color on right side)
  boxAt(THING, root, 'towerSideFace', 0.35, TOWER_H, TOWER_D,
    TOWER_W + 0.175, TOWER_H / 2, TOWER_D / 2, C.towerSide, nodes);

  // 4. Tower parapet (roof edge)
  boxAt(THING, root, 'towerParapet', TOWER_W + 0.6, 0.8, 0.3,
    TOWER_W / 2, TOWER_H + 0.4, -0.15, C.parapet, null);
  boxAt(THING, root, 'towerParapetSide', 0.3, 0.8, TOWER_D + 0.6,
    TOWER_W + 0.15, TOWER_H + 0.4, TOWER_D / 2, C.parapet, null);

  // 5. Vertical fins on front facade (dense, covering full height)
  const FIN_COUNT = 22;
  const FIN_SPACING = TOWER_W / FIN_COUNT;
  const FIN_W = 0.3;
  const FIN_D = 0.45;
  const FIN_H = TOWER_H - 1;

  for (let i = 0; i < FIN_COUNT; i++) {
    const fx = FIN_SPACING * i + FIN_SPACING / 2;
    boxAt(THING, root, `fin_${i}`, FIN_W, FIN_H, FIN_D,
      fx, FIN_H / 2 + 0.5, -0.22, C.finDark, null, { roughness: 0.65 });
  }

  // Horizontal band lines between floors
  for (let f = 1; f < TOWER_FLOORS; f++) {
    const by = f * STOREY_H;
    boxAt(THING, root, `hband_${f}`, TOWER_W + 0.3, 0.1, 0.5,
      TOWER_W / 2, by, -0.08, C.finLight, null);
  }

  // 6. Side face windows (punched windows on cream side)
  const SIDE_WIN_COLS = 3;
  const SIDE_WIN_ROWS = TOWER_FLOORS;
  const SIDE_WIN_W = 1.8;
  const SIDE_WIN_H = 1.6;
  const SIDE_WIN_D = 0.2;

  for (let row = 0; row < SIDE_WIN_ROWS; row++) {
    for (let col = 0; col < SIDE_WIN_COLS; col++) {
      const wy = 2.0 + row * STOREY_H + (STOREY_H - SIDE_WIN_H) / 2;
      const wz = 2.5 + col * (TOWER_D - 5) / Math.max(SIDE_WIN_COLS - 1, 1);
      boxAt(THING, root, `sideWin_r${row}_c${col}`, SIDE_WIN_D, SIDE_WIN_H, SIDE_WIN_W,
        TOWER_W + 0.35, wy, wz, C.towerSideWin, null, { roughness: 0.25, metalness: 0.15 });
    }
  }

  // 7. Ground floor storefront (tower base - glass panels)
  const SF_H = 4.0;
  const SF_PANELS = 10;
  const SF_SPACING = TOWER_W / SF_PANELS;

  for (let i = 0; i < SF_PANELS; i++) {
    const sx = SF_SPACING * i + SF_SPACING / 2;
    boxAt(THING, root, `storefront_${i}`, SF_SPACING - 0.25, SF_H, 0.2,
      sx, SF_H / 2, -0.35, C.glassPavilion, null,
      { opacity: 0.4, transparent: true, roughness: 0.15, metalness: 0.25 });
  }

  // Storefront frame
  boxAt(THING, root, 'storefrontFrame', TOWER_W + 0.3, 0.15, 0.5,
    TOWER_W / 2, SF_H, -0.12, C.finDark, null);

  // 8. Tower entrance canopy
  boxAt(THING, root, 'towerCanopy', 6, 0.18, 2.2,
    TOWER_W / 2 + 1, 3.3, -1.1, C.canopy, null);

  boxAt(THING, root, 'canopyCol1', 0.2, 3.3, 0.2,
    TOWER_W / 2 - 1.2, 1.65, -2.0, C.finDark, null);
  boxAt(THING, root, 'canopyCol2', 0.2, 3.3, 0.2,
    TOWER_W / 2 + 3.2, 1.65, -2.0, C.finDark, null);

  // 9. Glass entrance pavilion (LEFT side, 2 stories)
  const pavX = -PAV_W;
  const pavZ = 2;

  const pavilionFootprint = [
    [pavX, pavZ], [pavX, pavZ + PAV_D], [0, pavZ + PAV_D], [0, pavZ]
  ];
  extrudeAt(THING, root, 'pavilionBody', pavilionFootprint, PAV_H, 0, 0, 0, C.glassPavilion, nodes,
    { roughness: 0.15, metalness: 0.1 });

  // Pavilion glass panels (front face)
  const PAV_GLASS_COLS = 7;
  const PAV_GLASS_ROWS = 2;
  const PAV_GLASS_W = PAV_W / PAV_GLASS_COLS;
  const PAV_GLASS_H = PAV_H / PAV_GLASS_ROWS;

  for (let row = 0; row < PAV_GLASS_ROWS; row++) {
    for (let col = 0; col < PAV_GLASS_COLS; col++) {
      const gx = pavX + PAV_GLASS_W * col + PAV_GLASS_W / 2;
      const gy = row * PAV_GLASS_H + PAV_GLASS_H / 2;
      boxAt(THING, root, `pavGlass_r${row}_c${col}`,
        PAV_GLASS_W - 0.15, PAV_GLASS_H - 0.2, 0.1,
        gx, gy, pavZ - 0.06,
        C.glassPavilion, null,
        { opacity: 0.35, transparent: true, roughness: 0.1, metalness: 0.25 });
    }
  }

  // Pavilion glass panels (left face)
  const PAV_LEFT_COLS = 5;
  const PAV_LEFT_W = PAV_D / PAV_LEFT_COLS;
  for (let row = 0; row < PAV_GLASS_ROWS; row++) {
    for (let col = 0; col < PAV_LEFT_COLS; col++) {
      const gz = pavZ + PAV_LEFT_W * col + PAV_LEFT_W / 2;
      const gy = row * PAV_GLASS_H + PAV_GLASS_H / 2;
      boxAt(THING, root, `pavLeftGlass_r${row}_c${col}`,
        0.1, PAV_GLASS_H - 0.2, PAV_LEFT_W - 0.15,
        pavX + 0.06, gy, gz,
        C.glassPavilion, null,
        { opacity: 0.35, transparent: true, roughness: 0.1, metalness: 0.25 });
    }
  }

  // Pavilion frame/mullions (front)
  for (let col = 0; col <= PAV_GLASS_COLS; col++) {
    const gx = pavX + PAV_GLASS_W * col;
    boxAt(THING, root, `pavMullionF_${col}`, 0.08, PAV_H, 0.08,
      gx, PAV_H / 2, pavZ - 0.06, C.glassFrame, null);
  }
  for (let row = 0; row <= PAV_GLASS_ROWS; row++) {
    const gy = row * PAV_GLASS_H;
    boxAt(THING, root, `pavHMullionF_${row}`, PAV_W, 0.08, 0.08,
      pavX + PAV_W / 2, gy, pavZ - 0.06, C.glassFrame, null);
  }

  // Pavilion frame (left side)
  for (let col = 0; col <= PAV_LEFT_COLS; col++) {
    const gz = pavZ + PAV_LEFT_W * col;
    boxAt(THING, root, `pavMullionL_${col}`, 0.08, PAV_H, 0.08,
      pavX + 0.06, PAV_H / 2, gz, C.glassFrame, null);
  }

  // Pavilion roof slab (overhanging)
  boxAt(THING, root, 'pavilionRoof', PAV_W + 1.0, 0.2, PAV_D + 1.0,
    pavX + PAV_W / 2, PAV_H + 0.1, pavZ + PAV_D / 2, C.white, null);

  // 10. Pavilion roof trellis / grid structure
  const TRELLIS_H = 0.9;
  const TRELLIS_Y = PAV_H + 0.2;
  const TRELLIS_COLS = 9;
  const TRELLIS_ROWS = 5;
  const TRELLIS_SPX = PAV_W / TRELLIS_COLS;
  const TRELLIS_SPZ = PAV_D / TRELLIS_ROWS;

  for (let i = 0; i <= TRELLIS_ROWS; i++) {
    const tz = pavZ + TRELLIS_SPZ * i;
    boxAt(THING, root, `trellisX_${i}`, PAV_W - 0.5, 0.08, 0.1,
      pavX + PAV_W / 2, TRELLIS_Y + TRELLIS_H, tz, C.trellis, null);
  }
  for (let i = 0; i <= TRELLIS_COLS; i++) {
    const tx = pavX + TRELLIS_SPX * i;
    boxAt(THING, root, `trellisZ_${i}`, 0.1, 0.08, PAV_D - 0.5,
      tx, TRELLIS_Y + TRELLIS_H, pavZ + PAV_D / 2, C.trellis, null);
  }

  const postPositions = [
    [pavX + 0.8, pavZ + 0.8], [pavX + PAV_W - 0.8, pavZ + 0.8],
    [pavX + 0.8, pavZ + PAV_D - 0.8], [pavX + PAV_W - 0.8, pavZ + PAV_D - 0.8],
    [pavX + PAV_W / 2, pavZ + 0.8], [pavX + PAV_W / 2, pavZ + PAV_D - 0.8],
  ];
  for (const [px, pz] of postPositions) {
    boxAt(THING, root, `trellisPost_${px.toFixed(1)}_${pz.toFixed(1)}`, 0.15, TRELLIS_H, 0.15,
      px, TRELLIS_Y + TRELLIS_H / 2, pz, C.trellis, null);
  }

  // 11. Roof gardens (two green areas on tower roof)
  const GARDEN_Y = TOWER_H;
  const GARDEN_H = 1.4;

  const g1x = 3, g1z = 4, g1w = 10, g1d = 9;
  boxAt(THING, root, 'roofGardenLeft', g1w, GARDEN_H, g1d,
    g1x + g1w / 2, GARDEN_Y + GARDEN_H / 2, g1z + g1d / 2, C.roofGarden, nodes,
    { roughness: 0.95 });

  const pergH = 1.6;
  const pergY = GARDEN_Y + GARDEN_H;
  const pergPosts1 = [
    [g1x + 0.8, g1z + 0.8], [g1x + g1w - 0.8, g1z + 0.8],
    [g1x + 0.8, g1z + g1d - 0.8], [g1x + g1w - 0.8, g1z + g1d - 0.8],
    [g1x + g1w / 2, g1z + 0.8], [g1x + g1w / 2, g1z + g1d - 0.8],
  ];
  for (const [px, pz] of pergPosts1) {
    boxAt(THING, root, `perg1Post_${px.toFixed(1)}_${pz.toFixed(1)}`, 0.15, pergH, 0.15,
      px, pergY + pergH / 2, pz, C.trellis, null);
  }
  for (let i = 0; i <= 4; i++) {
    const pz = g1z + 0.8 + ((g1d - 1.6) / 4) * i;
    boxAt(THING, root, `perg1BeamX_${i}`, g1w - 1.6, 0.06, 0.08,
      g1x + g1w / 2, pergY + pergH, pz, C.trellis, null);
  }
  for (let i = 0; i <= 3; i++) {
    const px = g1x + 0.8 + ((g1w - 1.6) / 3) * i;
    boxAt(THING, root, `perg1BeamZ_${i}`, 0.08, 0.06, g1d - 1.6,
      px, pergY + pergH, g1z + g1d / 2, C.trellis, null);
  }

  const g2x = 15, g2z = 4, g2w = 9, g2d = 9;
  boxAt(THING, root, 'roofGardenRight', g2w, GARDEN_H, g2d,
    g2x + g2w / 2, GARDEN_Y + GARDEN_H / 2, g2z + g2d / 2, C.roofGarden, nodes,
    { roughness: 0.95 });

  const pergPosts2 = [
    [g2x + 0.8, g2z + 0.8], [g2x + g2w - 0.8, g2z + 0.8],
    [g2x + 0.8, g2z + g2d - 0.8], [g2x + g2w - 0.8, g2z + g2d - 0.8],
    [g2x + g2w / 2, g2z + 0.8], [g2x + g2w / 2, g2z + g2d - 0.8],
  ];
  for (const [px, pz] of pergPosts2) {
    boxAt(THING, root, `perg2Post_${px.toFixed(1)}_${pz.toFixed(1)}`, 0.15, pergH, 0.15,
      px, pergY + pergH / 2, pz, C.trellis, null);
  }
  for (let i = 0; i <= 4; i++) {
    const pz = g2z + 0.8 + ((g2d - 1.6) / 4) * i;
    boxAt(THING, root, `perg2BeamX_${i}`, g2w - 1.6, 0.06, 0.08,
      g2x + g2w / 2, pergY + pergH, pz, C.trellis, null);
  }
  for (let i = 0; i <= 3; i++) {
    const px = g2x + 0.8 + ((g2w - 1.6) / 3) * i;
    boxAt(THING, root, `perg2BeamZ_${i}`, 0.08, 0.06, g2d - 1.6,
      px, pergY + pergH, g2z + g2d / 2, C.trellis, null);
  }

  // 12. Roof penthouse / utility block (back-right of tower roof)
  const PH_W = 7, PH_D = 5, PH_H = 2.5;
  boxAt(THING, root, 'penthouse', PH_W, PH_H, PH_D,
    TOWER_W - PH_W / 2 - 1.5, TOWER_H + PH_H / 2, TOWER_D - PH_D / 2 - 1.5, C.penthouse, nodes);

  // 13. Guard house (bottom right, in front of tower)
  const guardX = TOWER_W + 1;
  const guardZ = -GUARD_D / 2 - 0.3;

  boxAt(THING, root, 'guardHouse', GUARD_W, GUARD_H, GUARD_D,
    guardX + GUARD_W / 2, GUARD_H / 2, guardZ + GUARD_D / 2, C.guardWall, nodes);

  boxAt(THING, root, 'guardRoof', GUARD_W + 0.4, 0.15, GUARD_D + 0.4,
    guardX + GUARD_W / 2, GUARD_H + 0.075, guardZ + GUARD_D / 2, C.white, null);

  boxAt(THING, root, 'guardDoor', 0.9, 1.8, 0.1,
    guardX + GUARD_W / 2, 0.9, guardZ - 0.06, C.guardDoor, null,
    { roughness: 0.55 });

  boxAt(THING, root, 'guardWin1', 1.1, 0.9, 0.1,
    guardX + 1.2, 1.7, guardZ - 0.06, C.windowGlass, null,
    { opacity: 0.45, transparent: true, roughness: 0.2, metalness: 0.25 });
  boxAt(THING, root, 'guardWin2', 1.1, 0.9, 0.1,
    guardX + GUARD_W - 1.2, 1.7, guardZ - 0.06, C.windowGlass, null,
    { opacity: 0.45, transparent: true, roughness: 0.2, metalness: 0.25 });

  // 14. Steps and planters at pavilion entrance
  for (let s = 0; s < 3; s++) {
    boxAt(THING, root, `step_${s}`, 4.5, 0.15, 0.9,
      -3, 0.075 + s * 0.15, pavZ - 0.7 - s * 0.9, C.white, null);
  }

  boxAt(THING, root, 'planter1', 1.5, 0.6, 1.1,
    -1, 0.3, pavZ - 1.5, C.roofGarden, null, { roughness: 0.95 });
  boxAt(THING, root, 'planter2', 1.5, 0.6, 1.1,
    2.2, 0.3, pavZ - 1.5, C.roofGarden, null, { roughness: 0.95 });

  // 15. Tower rear face windows (unseen elevation - mirror front language)
  for (let row = 0; row < TOWER_FLOORS; row++) {
    for (let col = 0; col < 4; col++) {
      const wy = 1.8 + row * STOREY_H + (STOREY_H - 1.6) / 2;
      const wx = 4 + col * 8;
      boxAt(THING, root, `backWin_r${row}_c${col}`, 2.0, 1.6, 0.15,
        wx, wy, TOWER_D + 0.2, C.windowGlass, null,
        { roughness: 0.25, metalness: 0.15 });
    }
  }

  // Store runtime data
  root.userData = root.userData || {};
  root.userData.sculptRuntime = {
    passId: "form-refinement",
    targetName: "ModernOfficeBuilding",
    nodes,
    materials: {},
    spec: {
      towerDimensions: { w: TOWER_W, d: TOWER_D, h: TOWER_H, floors: TOWER_FLOORS },
      pavilionDimensions: { w: PAV_W, d: PAV_D, h: PAV_H, floors: PAV_FLOORS },
      guardHouseDimensions: { w: GUARD_W, d: GUARD_D, h: GUARD_H },
      finCount: FIN_COUNT,
      cameraParams: { elevDeg: 34, azimDeg: 40, fov: 24, eyeDist: 68 },
    }
  };

  return root;
}

export function frameThingModelCamera(app, root) {
  const cam = app.camera;
  if (!cam) return;

  // Reference image: elevated front-right three-quarter view
  // Model bounds: x[-12, 34] z[-5, 22] y[0, 45]
  // Center approximately at (10, 20, 9)
  const REF_CAM = {
    side: +1,
    elevDeg: 34,
    azimDeg: 40,
    fov: 24,
    eyeDist: 68,
    target: [8, 18, 9],
  };

  const side = REF_CAM.side;
  const elev = (REF_CAM.elevDeg * Math.PI) / 180;
  const azim = (REF_CAM.azimDeg * Math.PI) / 180;
  const dist = REF_CAM.eyeDist;
  const target = REF_CAM.target.slice();

  const position = [
    target[0] + side * dist * Math.sin(azim),
    target[1] + dist * Math.sin(elev),
    target[2] + dist * Math.cos(azim),
  ];

  try {
    if (typeof cam.setProjectionType === 'function') {
      cam.setProjectionType('orthographic');
    }
  } catch (_) {}

  try {
    if (typeof cam.flyTo === 'function') {
      cam.flyTo({ position, target, duration: 0 });
    } else {
      cam.position = position;
      if (cam.lookAt) cam.lookAt(target);
    }
  } catch (_) {
    try { cam.position = position; } catch (__) {}
  }

  try { cam.fov = REF_CAM.fov; } catch (_) {}

  try {
    if (typeof cam.setProjectionType === 'function') {
      cam.setProjectionType('orthographic');
    }
  } catch (_) {}

  app.userData = app.userData || {};
  app.userData.refCamera = REF_CAM;
}

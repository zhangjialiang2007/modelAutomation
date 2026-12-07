# Reference camera match (hard — before massing AND before scoring)

**一定要先对齐相机，再去推敲体块结构。**

Camera alignment is **Priority −1**. It comes **before** massing proportion loops and before
likeness scoring. Wrong viewpoint invalidates scores **and** makes L-joints / wing / tower
depth look “scrambled” even when extents are fine.

Lesson sources: clay-villa v64–v71 (front-right ortho lock); **building2** (agents polished
L massing under the wrong side and kept “fixing” structure); **grey-louver-tower-glass-blockout-20260827**
(preview stayed default/low-angle while agent edited EXT — user stopped work; see skill § Camera lock before massing).

## Camera lock before massing (hard)

**相机不过，不动 EXT。** Until cmp landmark layout + preview initial view match the reference
(and user says 视角 OK when they speak up):

- **Allowed:** `REF_CAM` only — `side`, `elevDeg`, `azimDeg`, `eyeDist`=`orthoDistance`, `target`;
  optional `towerCx` / pavilion forward placement for silhouette (composition, not proportion contract).
- **Forbidden:** `mainW/H/D`, `pav*`, joint numbers, `MASSING_PHASE='detail'`, roof/pergola cues,
  `check_proportion_contract` driven EXT edits.

**Enforced (v0.2.49):** `reviews/camera-lock.json` (default locked) + `check_ext_frozen.py` +
iteration ledger massing-knob reject. Preview HUD: **相机对齐中 · EXT 冻结** while locked.
Unlock: QC blockout PASS + camera gate OK + red-box ok; re-lock: `--relock-camera`.

**Preview load:** `flyTo` overwrites the first pose — `preview.html` must re-lock on rAF + 200/800ms
on **every** load (not only `?clean`). See skill § Lock for deterministic capture.

**Landmark vs luminance:** pavilion frame-left + tower end frame-right often ⇒ **`side=+1`** even
when the luminance gate says `-1` — write OVERRIDE in the factory header.

## Build order (do not invert)

| Order | Gate | Fail action |
| --- | --- | --- |
| **−1** | **Default blockout camera** applied (`elev 32°` / `azim 45°` / ortho) + **`side` + framing** vs `reference.png` | Fix `side` / `target` / `orthoDistance` only — **not** elev/azim unless user override |
| **0** | Primary W×D×H at locked view | Edit extents only |
| 1+ | Outline → cues → facades | Only after −1 and 0 pass |

## Default blockout camera (hard — fixed before massing)

**默认正交视角（hard）。** Step A / blockout **必须** `projection: 'Orthographic'` +
`cam.setProjectionType('Orthographic')`（PascalCase；小写无效）。**禁止**默认透视。

**Apply before any EXT / proportion work.** Skill authority — do not copy sibling-case angles.

| Param | Default | Tunable? |
| --- | --- | --- |
| `projection` | Orthographic (PascalCase) | No |
| `elevDeg` | **32** | **No** (unless user 「视角不对」+ documented override) |
| `azimDeg` | **45** | **No** (same) |
| `rollDeg` | 0 | No |
| `fovDeg` | 40 | No |
| `eyeDist` | = `orthoDistance` | Must match |
| `orthoDistance` | 120 start | **Yes** — clip/zoom **and** pad scale vs underlay |
| `side` | landmarks ±1 | **Yes** — often `+1` for 馆左+塔端右 |
| `target` | `[cx, midH, cz]` | **Yes** — composition **and site-pad↔underlay 完全重叠**（边斜率已对时的整体平移） |

```js
export const DEFAULT_BLOCKOUT_CAM = {
  side: 1,
  projection: 'Orthographic',
```

**Recipe:** placeholders → `REF_CAM = { ...DEFAULT_BLOCKOUT_CAM, side, target }` → capture → cmp landmarks → **site-pad 完全重叠**（错位先 `target`）→ then building EXT.

Lesson (`charcoal-l-tower-wing-blockout-20260828`): pad size looked OK but underlay offset —
**`target` only**; do not thrash elev / only `padW` for pure translation.

**Restart rule:** if the user says viewpoint is wrong → stop massing edits → re-lock camera +
comparison sheet → then resume structure.

**Do not** stack detail masses while the comparison sheet angle is still wrong — scores and
structure edits will both be invalid.

## Staggered / U / offset plans — decide BEFORE side flips

When the reference is not a simple slab, lock **front topology** first, then **side**:

| Check | Question | Fail look |
| --- | --- | --- |
| **Front topology** | Does the camera look into a **concave** notch (U courtyard / mid recess) or at a **convex** corner (mid projects)? | Mid projects while ref shows a courtyard void (or vice versa) — fix bay depths, do not only flip `side` |
| **Visible end wall** | Which **long exterior** is in frame: building **+X (right)** or **−X (left)**? | Orange / end balconies on the wrong side of the sheet |
| **Tip proximity** | `worldToScreen`: for `side=+1`, **right** front tip has larger screen Y (closer); for `side=-1`, **left** tip closer. If an accent (e.g. orange niches) is on the **far** end of the frame, that tip is usually **not** the nearest — do not pick `side` that makes the accent bay nearest. | Tips order disagrees with `side` — camera or plan yaw is wrong |

**Order:** topology → visible end wall → `side` → elev/azim/ortho.  
If the sheet “looks mirrored”, first ask whether you are looking **into the U** from the wrong corner (`side` flip) vs whether the **U itself is inverted** (swap which bays use `deepD` vs `recessD`).

Do **not** thrash `side` every iteration based on vision “front-left/right” wording alone.

Vision models flip left/right wording. Prefer **landmark layout in the image**:

1. Find the **primary front** (portico / door / canopy / **wing tip ends**).
2. Find a **asymmetric side cue** (curved wing, stepped wing, tower, spine end).
3. Note where they sit in the frame:
   - Front mass toward bottom-left **and** distinctive right wing toward bottom-right → camera on
     **front-right** corner (model: `+X,+Z` if front = `+Z`, right = `+X`).
   - Mirror → **front-left** (`-X,+Z`).
   - **E / comb plans:** wing-tip short faces toward frame bottom-left + spine toward
     top-right → almost always **front-right** (`side=+1`). Courtyard voids must open
     toward the viewer, not away.
4. Confirm with `worldToScreen` probe (do this when user says angle is wrong):
   - Front-right (`side=+1`): **right** wing tip closest (largest screen Y among tips);
     right exterior long wall visible; spine farther than tips.
   - Front-left (`side=-1`): **left** wing tip closest; left exterior visible.
   - E/comb: courtyard voids open toward camera (tips nearer than spine).

**Landmarks + worldToScreen beat edge-luminance** when they disagree (cast shadows / dark
glass / bright end walls can flip `check_camera_family` sidePred). If the user says
viewpoint is wrong, treat as camera restart — re-probe tips vs spine, do **not** keep a
luminance-only PASS. Also check ortho framing:
`orthoDistance >= siteHalfExtent / tan(fovDeg/2)` — too-small ortho crops tips and looks
like a “wrong angle” even when `side` is correct.

Edge-luminance gate (`forge/stage4_review/check_camera_family.py`) is still **required** after
every Step A capture as a cross-check, but a FAIL/PASS that contradicts clear landmarks or the
user must be overridden with a landmark note in the factory header.
When clay shading is flat, pass `--factory .../createThingModel.js` so the gate can fall
back to `REF_CAM.side` and still compare against the reference's measured side.
Do **not** flip side every iteration after landmarks + user agree. Do **not** trust vision
“front-left/right” labels alone.

## Projection: default Orthographic (hard)

**默认正交。** Clay / isometric / axonometric refs → **`Orthographic`**.
ThingJS accepts **only** `'Orthographic'` | `'Perspective'` (PascalCase).
Lowercase `'orthographic'` is a **no-op** → stays perspective
(lesson: `charcoal-glass-l-office-20260828`).

```js
if (typeof cam.setProjectionType === 'function') {
  cam.setProjectionType('Orthographic'); // PascalCase — lowercase is a no-op in ThingJS
}
cam.fov = FOV;                 // still used to derive ortho frustum
cam.orthoDistance = ORTHO_DIST; // halfH ≈ ORTHO_DIST * tan(FOV/2)
```

`flyTo` / controller updates can reset projection — **re-apply Orthographic after every pose set**.

Perspective is a fallback **only when the user explicitly asks** — never the Step A default.

## Pose recipe (ThingJS Y-up)

Convention: building front faces `+Z`, right faces `+X`.

```js
const side = +1; // +1 front-right, -1 front-left
const elev = elevDeg * Math.PI / 180;
const azim = azimDeg * Math.PI / 180; // from +Z toward ±X
const position = [
  side * dist * Math.sin(azim),
  dist * Math.sin(elev),
  dist * Math.cos(azim),
];
const target = [0, midHeight, 0]; // site/building center, not a random corner
```

Starting ranges for architecture three-quarter clay shots:

| Param | Typical |
| --- | --- |
| `elevDeg` | 30–40 |
| `azimDeg` | 28–46 (raise → more side face; lower → more front) |
| `FOV` | 20–28 |
| `eyeDist` / `orthoDistance` | **Same value** — e.g. `105`; half-extent ≤ `ORTHO_DIST * tan(FOV/2)` |
| `dist` | Deprecated alias — use `eyeDist`; must match `orthoDistance` for iso framing |

Write solved params to `app.userData.refCamera` (position, target, fov, elevDeg, azimDeg, side,
projection, orthoDistance). Prefer locking them in the factory once validated.

## Preview defaults (interactive vs review)

**Everyday preview (human orbit):**

- Clear / background color: **black** (`#000000` or `#0a0a0a`) — never default white.
- Keep `enablePan` / `enableRotate` / `enableZoom` **true**.
- Moderate lighting (ambient ~0.45–0.65 + one directional). Do not crank ambient to “match”
  a white clay reference on a white plate — that overexposes the model.

**Review capture only** (`preview.html?clean` or `?review`):

1. Export `frameThingModelCamera(app, root, options?)` from the factory.
2. Call with `{ lockControls: true }` on load + `rAF` + delayed timeouts (200 / 800 / 1600 ms).
3. Disable pan / rotate / zoom **only in this mode**.
4. Capture path must call `lockCam({ lockControls: true })` again **immediately before**
   screenshot and log `refCamera` vs live `position` / `projection` / `orthoDistance`.

Pattern (preview):

```js
const params = new URLSearchParams(location.search);
const reviewMode = params.has('clean') || params.has('review');
const lockCam = (opts = {}) =>
  frameThingModelCamera?.(app, root, { lockControls: reviewMode, ...opts });
lockCam();
if (reviewMode) {
  requestAnimationFrame(lockCam);
  setTimeout(lockCam, 200);
  setTimeout(lockCam, 800);
}
window.__IMG2THING = { app, root, lockCam, refCamera: app.userData?.refCamera };
```

Bump `preview.html?v=` (or capture URL cache buster) after camera code changes.

## Compare only after same-canvas framing

Never apply the same %-crop boxes to raw `reference.png` and a differently framed render — that
looks like “wrong angle” even when the camera family is correct.

1. `ImageOps.pad` / letterbox both to one canvas (e.g. 960×640).
2. Then take fractional feature crops for the report.
3. Score geometry only after landmark sides match (curve on same image side as reference).

If crops still miss the gate / portico, adjust crop boxes for the current framing — do not
blame the camera until landmarks disagree.

## Spec / review fields

When authoring or updating `object-sculpt-spec.json`, prefer:

```json
"referenceCamera": {
  "solved": true,
  "side": "front-right",
  "projection": "orthographic",
  "elevDeg": 34,
  "azimDeg": 40,
  "fov": 24,
  "orthoDistance": 52,
  "dist": 48,
  "target": [0, 1.3, 0.2],
  "notes": "Landmarks: portico center-front; curve wing image-right; gate image-left."
}
```

On each visual review, record `cameraView` as the solved family (e.g. `front-right-ortho`) and
whether live capture matched `refCamera`.

## Anti-patterns

| Wrong | Right |
| --- | --- |
| Score likeness on a random orbit / default ThingJS view | Lock `frameThingModelCamera` to reference family |
| Flip left/right every iteration from vision captions | Landmark layout + optional edge sweep; lock side |
| Perspective wide FOV on clay iso reference | `setProjectionType('Orthographic')` + re-apply after `flyTo` |
| One-shot `flyTo` then capture | Re-lock on delays; `lockCam` before Playwright shot |
| %-crop feature report on unmatched framing | Pad/letterbox both images first |
| “Angle wrong” used to excuse bad canopy / windows | Fix camera, then score geometry honestly |

## Agent checklist (every visual pass)

1. [ ] Landmarks decide `side` (front-left vs front-right).
2. [ ] Clay/iso → orthographic locked; perspective only as fallback.
3. [ ] `elev` / `azim` / `orthoDistance` fill the site like the reference (not building-tight crop).
4. [ ] Orbit disabled; `lockCam` before capture; live pose ≈ `refCamera`.
5. [ ] Comparison sheet + feature crops use same-canvas framing.
6. [ ] Only then score identity features / fidelity gate.

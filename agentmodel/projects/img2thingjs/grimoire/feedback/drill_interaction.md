# Drill-down Interaction Protocol (ThingJS)

Use this when rebuilding a multi-floor building with **建筑 → 楼层展开 → 单层 → 房间 → 机柜** drill UX.
Companion to `workspace/*/src/drillController.js` patterns.

## Ask before building floors (hard)

After the **exterior** model is ready (likeness accepted / form gate), **ask the user**:

1. Whether they want drill interaction at all  
2. **How many drillable floors** (roof included or not; base is non-drillable)  
3. **How many rooms per floor** (uniform or per-floor list)

Do **not** invent floor/room counts. Do **not** carve the exterior into open-top shells.

## Exterior vs drill floors (hard)

| Building overview | Exploded / floor / room |
| --- | --- |
| Show `exterior-shell` only (mass + facades + roof cues) | Hide exterior; show independent `drill-floors` plates |
| Hide all rooms / racks / CCTV / AC | Show interiors on the active floor plate(s) |

Floor plates are **not** the building facade. Interior walls stay plain; facade maps stay on the exterior shell.

## Hard event rules (do not regress)

These bugs already shipped once; treat as redlines:

1. **Do not bind ThingJS `app.on('dblclick'|'DBClick'|'dblClick')` for enter/back.**  
   The runtime may synthesize dblclick for right-button sequences → **误进入**.
2. **Left enter / right back via DOM double-tap timers (`capture: true`).**  
   - Preferred when Orbit steals canvas `pointerdown`: document-capture **left `click`** double-tap = enter; **right `pointerup`** (`button === 2`) double-tap = back.  
   - Classic alternative: canvas `pointerdown` left/right timers (same semantics).  
   - Filter out `.toolbar` / HUD / buttons so UI clicks do not navigate.
3. **Swallow native `dblclick` and `contextmenu`** over the viewport (`preventDefault` + `stopPropagation`).  
   Interaction must not depend on ThingJS `dblclick` for navigation.
4. **After any right-button activity or successful `onBack`, set `suppressEnterUntil = now + ≥700ms`.**  
   Block all enter paths while suppressed.  
   Symptom if missing: 楼层右键返回时「建筑一闪又回到展开层」.
5. **Building level + right double-tap = no-op** (already top). Never map it to enter.
6. **Single action cooldown (~400ms)** shared by enter/back to prevent double-fire.
7. Prefer **ThingJS default orbit/zoom**; do not import `THREE.OrbitControls` unless user authorizes Three.js downgrade.
8. Ship a toolbar **进入楼层** fallback that calls the same `enterExploded` / `enterBuilding` path (Orbit can still block canvas taps).

## Level semantics

| Level id | HUD label | Hover | Left double-tap | Right double-tap |
| --- | --- | --- | --- | --- |
| `building` | 建筑 | Whole building emissive | → exploded floors | no-op |
| `exploded` | 楼层 | Active floor layer | → that single floor | → building |
| `floor` | 一层/二层/屋顶 | **Only** `roomFloor` meshes | → that room (fly camera) | → exploded |
| `room` | …-房间N | Rack group | Toggle rack door | → floor (restore pre-room camera) |

## Visual / pick rules

- Hover highlight via **`style.emissive`** (or documented fallback), **not** outline/edges.
- Skip highlight clones for thin rails, LEDs, scallops: `userData.skipHighlight === true`.
- Floor level: never emissive-highlight racks/walls on hover—**roomFloor only**.
- Building overview: hide room interiors/racks; show them from exploded/floor onward.
- Racks: door/handle are **siblings** on the layer (not nested under shell). Hover highlight must track `rack.parts[]` and clear that list — `clearEmissiveDeep(shellTop)` never reaches siblings, so highlight sticks.
- Door swing: on open, **live-capture** closed `getPos(door)` (post-FOCUS_Y space), orbit center around left hinge (`halfW`) + set `angles`. Never write creation-time layer-local coords (those drop doors into the void). Never rotate with `angles` alone around box center (hinge floats off the frame).

## Runtime contract

`root.userData.sculptRuntime` must expose:

- `exteriorShell` — Object3D for the full exterior (shown only in building mode)
- `drillFloors` — Object3D parent of independent floor plates
- `floorLayers[]`: `{ id, label, drillable, explodeOffsetY, object }`
- `rooms[]`: `{ id, label, object, roomFloor, racks, camera, airConditioner, floorLayer }`
- `racks[]`: `{ id, object, doorPivot, doorOpen, openAngle }`
- `cameras[]`: `{ id, roomId, object, parts, lookAt, position }` — one CCTV prop per room
- `airConditioners[]`: `{ id, roomId, object, parts, position }` — one wall AC per room

Layer groups carry `userData`: `kind:'floorLayer' | 'room' | 'roomFloor' | 'rack' | 'doorPivot'`, plus `floorLayer` / `roomId` / `rackId` / `drillable` / `explodeOffsetY` / `floorLabel` as applicable.

## Acceptance checks (manual)

1. Building overview matches exterior likeness — no interior leak.  
2. Building + left double-tap → exploded; exterior hidden; base (`drillable:false`) hidden.  
3. Building + right double-tap → **stays** building (no flash into exploded).  
4. Exploded + right double-tap → building and **stays** (no flash back to exploded).  
5. Floor + right double-tap → exploded.  
6. Room + right double-tap → floor with previous camera.  
7. Orbit drag / wheel still work; `?clean=1` hides HUD/reference.  
8. Toolbar **进入楼层** works even if canvas double-tap fails.


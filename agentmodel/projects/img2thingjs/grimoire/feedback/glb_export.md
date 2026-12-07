# Preview GLB export (default)

**最终生成的预览页面都要有 GLB 导出功能。**

Every img2thingjs case workspace interactive preview must let humans download the built model as `.glb`.

## Required artifacts

| Path | Role |
| --- | --- |
| `src/exportGlb.js` | `exportThingModelGlb(app, root, { filename })` — `app.view.exportGltf` → pack GLB → browser download |
| `preview.html` | Top-right **导出 GLB** button (interactive); hide under `?clean` / `?review` |
| `window.__IMG2THING.exportGlb` | Optional hook for scripts / debugging |

Templates: `templates/preview/preview.html` + `templates/preview/src/exportGlb.js`.
`scripts/init_workspace.py` copies both into new workspaces.

## Texture orientation (flipY)

ThingJS / WebGL often samples albedo with `flipY=true`. External glTF viewers (Babylon, Windows 3D Viewer) expect image V from the **top**. Raw `exportGltf` can therefore look correct in preview but **upside-down / blank** outside.

`exportGlb.js` defaults to `binary: false` → vertically flip embedded images → pack GLB. Opt out with `{ flipTextures: false }`.

Do **not** trust Windows 3D Viewer alone (deprecated banner); verify in [Babylon.js Sandbox](https://sandbox.babylonjs.com/).

## Defect

Shipping a case without GLB export on interactive preview is a **preview contract defect** — add it before claiming the workspace ready, independent of likeness score.

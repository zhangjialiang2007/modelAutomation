/**
 * Export ThingJS object tree to a downloadable .glb via app.view.exportGltf.
 *
 * WebGL textures often use flipY=true; glTF viewers expect V from the top of the
 * image. ThingJS/Three export sometimes leaves albedo upside-down in external
 * viewers (Windows 3D Viewer / Babylon). We vertically flip embedded images
 * before packing GLB so exterior maps read correctly outside the preview.
 */

function decodeDataUriToBytes(uri) {
  if (typeof uri !== 'string' || !uri.startsWith('data:')) {
    throw new Error('buffer uri is not a data: URI');
  }
  const comma = uri.indexOf(',');
  if (comma < 0) throw new Error('invalid data URI');
  const meta = uri.slice(0, comma);
  const data = uri.slice(comma + 1);
  if (meta.includes(';base64')) {
    const bin = atob(data);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
    return out;
  }
  const decoded = decodeURIComponent(data);
  const out = new Uint8Array(decoded.length);
  for (let i = 0; i < decoded.length; i += 1) out[i] = decoded.charCodeAt(i);
  return out;
}

function padTo4(n) {
  return (n + 3) & ~3;
}

function bytesToBase64(bytes) {
  let s = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    s += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(s);
}

/**
 * Vertically flip a raster image (data URI) → PNG data URI.
 * Fixes common WebGL flipY vs glTF UV mismatch on export.
 */
function flipImageVerticalFromDataUri(uri) {
  return new Promise((resolve, reject) => {
    if (typeof uri !== 'string' || !uri.startsWith('data:image')) {
      resolve(uri);
      return;
    }
    const img = new Image();
    img.onload = () => {
      try {
        const c = document.createElement('canvas');
        c.width = img.naturalWidth || img.width;
        c.height = img.naturalHeight || img.height;
        const ctx = c.getContext('2d');
        ctx.translate(0, c.height);
        ctx.scale(1, -1);
        ctx.drawImage(img, 0, 0);
        resolve(c.toDataURL('image/png'));
      } catch (err) {
        reject(err);
      }
    };
    img.onerror = () => reject(new Error('texture decode failed'));
    img.src = uri;
  });
}

function bufferViewToDataUri(gltf, bufferViewIndex, mimeType) {
  const bv = (gltf.bufferViews || [])[bufferViewIndex];
  const buffers = gltf.buffers || [];
  if (!bv || bv.buffer == null) return null;
  const buf = buffers[bv.buffer];
  if (!buf?.uri || !String(buf.uri).startsWith('data:')) return null;
  const all = decodeDataUriToBytes(buf.uri);
  const start = bv.byteOffset || 0;
  const len = bv.byteLength != null ? bv.byteLength : all.length - start;
  const slice = all.subarray(start, start + len);
  const mime = mimeType || 'image/png';
  return `data:${mime};base64,${bytesToBase64(slice)}`;
}

/**
 * Flip all embedded glTF images vertically in-place (async).
 * @param {object} gltf
 * @param {{ flipTextures?: boolean }} [options]
 */
export async function correctGltfTextureOrientation(gltf, options = {}) {
  if (options.flipTextures === false) return gltf;
  if (!gltf || !Array.isArray(gltf.images) || !gltf.images.length) return gltf;

  for (let i = 0; i < gltf.images.length; i += 1) {
    const image = gltf.images[i];
    let uri = image.uri;
    if ((!uri || !uri.startsWith('data:image')) && image.bufferView != null) {
      uri = bufferViewToDataUri(gltf, image.bufferView, image.mimeType);
      if (!uri) continue;
      delete image.bufferView;
      image.uri = uri;
    }
    if (typeof uri === 'string' && uri.startsWith('data:image')) {
      image.uri = await flipImageVerticalFromDataUri(uri);
      if (image.mimeType) image.mimeType = 'image/png';
    }
  }
  return gltf;
}

function isPlaceholderGltfName(n) {
  const s = String(n || "").trim();
  return !s || /^Node[_ .]?\d+$/i.test(s) || /^Mesh[_ .]?\d+$/i.test(s);
}

function semanticThingName(obj) {
  if (!obj) return "";
  const n = String(obj.name || obj.userData?.massingId || obj.userData?.name || "").trim();
  if (!n || isPlaceholderGltfName(n) || n === "Object3D" || n === "Box" || n === "Mesh") {
    return "";
  }
  return n;
}

function nativeThreeNode(obj) {
  if (!obj) return null;
  return obj.node?._node || obj._node || obj.node || null;
}

function thingChildren(obj) {
  if (!obj) return [];
  const c = obj.children;
  if (Array.isArray(c) && c.length) return c;
  if (c && typeof c.forEach === "function") {
    const a = [];
    try {
      c.forEach((x) => a.push(x));
    } catch (_) {
      /* ignore */
    }
    if (a.length) return a;
  }
  if (c && typeof c.length === "number" && c.length > 0) {
    try {
      return Array.from(c);
    } catch (_) {
      /* ignore */
    }
  }
  if (typeof obj.getChildren === "function") {
    try {
      const g = obj.getChildren();
      if (Array.isArray(g)) return g;
    } catch (_) {
      /* ignore */
    }
  }
  const native = nativeThreeNode(obj);
  if (native && Array.isArray(native.children)) return native.children;
  return [];
}

function stampThreeName(target, label) {
  if (!target || !label) return;
  try {
    target.name = label;
  } catch (_) {
    /* ignore */
  }
  try {
    target.userData = { ...(target.userData || {}), name: label, thingName: label };
  } catch (_) {
    /* ignore */
  }
}

function stampDeepNative(obj, label) {
  if (!obj || !label) return;
  stampThreeName(obj, label);
  const native = nativeThreeNode(obj);
  stampThreeName(native, label);
  if (native && typeof native.traverse === "function") {
    try {
      native.traverse((n) => {
        if (!n) return;
        stampThreeName(n, label);
      });
    } catch (_) {
      /* ignore */
    }
  }
}

function sculptNodesMap(root) {
  const map = root?.userData?.sculptRuntime?.nodes;
  if (map && typeof map === "object") return map;
  return {};
}

/**
 * ThingJS exportGltf parses `obj.node._node` (raw THREE), which has empty names.
 * Stamp factory names onto that native graph before parse().
 */
export function stampThingNamesForGltfExport(root) {
  const map = sculptNodesMap(root);
  for (const [name, obj] of Object.entries(map)) {
    if (!name || isPlaceholderGltfName(name)) continue;
    stampDeepNative(obj, name);
  }
  const visit = (obj) => {
    if (!obj) return;
    if (obj.userData?.editorHelper) return;
    const label = semanticThingName(obj);
    if (label) stampDeepNative(obj, label);
    for (const c of thingChildren(obj)) visit(c);
  };
  visit(root);
}

function collectExportNames(root) {
  const map = sculptNodesMap(root);
  const fromMap = Object.keys(map).filter((k) => k && !isPlaceholderGltfName(k));
  if (fromMap.length) return fromMap;
  const out = [];
  const visit = (obj) => {
    if (!obj || obj.userData?.editorHelper) return;
    const kids = thingChildren(obj);
    const namedKids = kids.filter((c) => semanticThingName(c));
    const label = semanticThingName(obj);
    if (label && namedKids.length === 0) out.push(label);
    for (const c of kids) visit(c);
  };
  visit(root);
  return out;
}

export function applyGltfSemanticNames(gltf, root) {
  if (!gltf || !Array.isArray(gltf.nodes)) return gltf;
  const wanted = collectExportNames(root);
  let wi = 0;
  for (const node of gltf.nodes) {
    const extra =
      node.extras?.thingName ||
      node.extras?.name ||
      (typeof node.extras === "object" && node.extras?.massingId);
    if (extra && isPlaceholderGltfName(node.name)) {
      node.name = String(extra);
    }
    const hasMesh = node.mesh != null;
    if (hasMesh && isPlaceholderGltfName(node.name) && wi < wanted.length) {
      node.name = wanted[wi];
      wi += 1;
    } else if (hasMesh && !isPlaceholderGltfName(node.name)) {
      const idx = wanted.indexOf(node.name, wi);
      if (idx >= wi) wi = idx + 1;
    }
    if (node.mesh != null && gltf.meshes && gltf.meshes[node.mesh]) {
      const mesh = gltf.meshes[node.mesh];
      if (isPlaceholderGltfName(mesh.name) && !isPlaceholderGltfName(node.name)) {
        mesh.name = node.name;
      }
    }
  }
  if (wanted.includes("floor")) {
    const hasFloor = (gltf.nodes || []).some((n) => n.name === "floor");
    if (!hasFloor) {
      const slab = (gltf.nodes || []).find(
        (n) => n.mesh != null && isPlaceholderGltfName(n.name),
      );
      if (slab) {
        slab.name = "floor";
        if (gltf.meshes && slab.mesh != null && gltf.meshes[slab.mesh]) {
          gltf.meshes[slab.mesh].name = "floor";
        }
      }
    }
  }
  return gltf;
}

function parseGlbToGltf(buffer) {
  const view = new DataView(buffer);
  const magic = view.getUint32(0, true);
  if (magic !== 0x46546c67) throw new Error("not a GLB");
  const jsonLen = view.getUint32(12, true);
  const jsonType = view.getUint32(16, true);
  if (jsonType !== 0x4e4f534a) throw new Error("GLB JSON chunk missing");
  const jsonBytes = new Uint8Array(buffer, 20, jsonLen);
  let jsonText = new TextDecoder().decode(jsonBytes);
  jsonText = jsonText.replace(/\0+$/g, "").replace(/ +$/g, "");
  const gltf = JSON.parse(jsonText);
  const binHeader = 20 + jsonLen;
  if (binHeader + 8 <= buffer.byteLength) {
    const binLen = view.getUint32(binHeader, true);
    const bin = new Uint8Array(buffer, binHeader + 8, binLen);
    if (!gltf.buffers || !gltf.buffers[0]) {
      gltf.buffers = [{ byteLength: bin.byteLength }];
    }
    gltf.buffers[0].byteLength = bin.byteLength;
    gltf.buffers[0].uri = `data:application/octet-stream;base64,${bytesToBase64(bin)}`;
  }
  return gltf;
}

/**
 * Pack a glTF JSON object (with data-URI buffers) into a binary GLB ArrayBuffer.
 */
export function gltfJsonToGlb(gltf) {
  if (!gltf || typeof gltf !== 'object') throw new Error('invalid glTF');
  const json = JSON.parse(JSON.stringify(gltf));

  const images = json.images || [];
  if (!json.buffers) json.buffers = [];
  if (!json.bufferViews) json.bufferViews = [];

  for (let i = 0; i < images.length; i += 1) {
    const image = images[i];
    if (typeof image.uri === 'string' && image.uri.startsWith('data:')) {
      const bytes = decodeDataUriToBytes(image.uri);
      const bufferIndex = json.buffers.length;
      json.buffers.push({
        byteLength: bytes.byteLength,
        uri: `data:application/octet-stream;base64,${bytesToBase64(bytes)}`,
      });
      const bvIndex = json.bufferViews.length;
      json.bufferViews.push({
        buffer: bufferIndex,
        byteOffset: 0,
        byteLength: bytes.byteLength,
      });
      delete image.uri;
      image.bufferView = bvIndex;
      image.mimeType = image.mimeType || 'image/png';
    }
  }

  const buffers = json.buffers || [];
  if (!buffers.length) throw new Error('glTF has no buffers');

  const parts = [];
  let total = 0;
  const offsets = [];
  for (let i = 0; i < buffers.length; i += 1) {
    const b = buffers[i];
    offsets.push(total);
    let bytes;
    if (typeof b.uri === 'string' && b.uri.startsWith('data:')) {
      bytes = decodeDataUriToBytes(b.uri);
    } else {
      throw new Error(`buffer[${i}] missing data: URI (got ${typeof b.uri})`);
    }
    parts.push(bytes);
    total += bytes.byteLength;
    delete b.uri;
  }

  if (buffers.length > 1) {
    for (const bv of json.bufferViews || []) {
      const bi = bv.buffer || 0;
      bv.byteOffset = (bv.byteOffset || 0) + offsets[bi];
      bv.buffer = 0;
    }
    json.buffers = [{ byteLength: total }];
  } else {
    json.buffers = [{ byteLength: total }];
  }

  const merged = new Uint8Array(total);
  let o = 0;
  for (const p of parts) {
    merged.set(p, o);
    o += p.byteLength;
  }

  const jsonText = JSON.stringify(json);
  const jsonBytes = new TextEncoder().encode(jsonText);
  const jsonPad = padTo4(jsonBytes.byteLength) - jsonBytes.byteLength;
  const binPad = padTo4(merged.byteLength) - merged.byteLength;

  const jsonChunkLen = jsonBytes.byteLength + jsonPad;
  const binChunkLen = merged.byteLength + binPad;
  const totalLen = 12 + 8 + jsonChunkLen + 8 + binChunkLen;
  const out = new ArrayBuffer(totalLen);
  const view = new DataView(out);
  const u8 = new Uint8Array(out);

  view.setUint32(0, 0x46546c67, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, totalLen, true);

  view.setUint32(12, jsonChunkLen, true);
  view.setUint32(16, 0x4e4f534a, true);
  u8.set(jsonBytes, 20);
  for (let i = 0; i < jsonPad; i += 1) u8[20 + jsonBytes.byteLength + i] = 0x20;

  const binHeader = 20 + jsonChunkLen;
  view.setUint32(binHeader, binChunkLen, true);
  view.setUint32(binHeader + 4, 0x004e4942, true);
  u8.set(merged, binHeader + 8);
  for (let i = 0; i < binPad; i += 1) u8[binHeader + 8 + merged.byteLength + i] = 0;

  return out;
}

function triggerDownload(buffer, filename) {
  const blob = new Blob([buffer], { type: 'model/gltf-binary' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

/**
 * @param {object} app ThingJS App
 * @param {object} root createThingModel root
 * @param {{ filename?: string, onlyVisible?: boolean, maxTextureSize?: number, flipTextures?: boolean }} [options]
 * @returns {Promise<{ byteLength: number, meshCount: number, nodeCount: number, hasTextures: boolean }>}
 */
export function exportThingModelGlb(app, root, options = {}) {
  return new Promise((resolve, reject) => {
    const view = app?.view;
    if (!view || typeof view.exportGltf !== 'function') {
      reject(new Error('app.view.exportGltf unavailable'));
      return;
    }
    if (!root) {
      reject(new Error('root object required'));
      return;
    }

    stampThingNamesForGltfExport(root);

    const filename = options.filename || 'model.glb';
    // Prefer JSON glTF so we can flip textures, then pack GLB ourselves.
    // binary:true returns ArrayBuffer and skips orientation correction.
    const opts = {
      binary: false,
      onlyVisible: options.onlyVisible !== false,
      animations: false,
      maxTextureSize: options.maxTextureSize ?? 2048,
      wrapRoot: options.wrapRoot,
    };

    const timer = setTimeout(() => reject(new Error('exportGltf timeout')), 30000);
    try {
      view.exportGltf(root, opts, (data) => {
        clearTimeout(timer);
        (async () => {
          try {
            if (typeof data === 'string') {
              reject(new Error(data));
              return;
            }
            let glb;
            let hasTextures = false;
            let meta = data;
            if (data instanceof ArrayBuffer) {
              try {
                const gltf = parseGlbToGltf(data);
                await correctGltfTextureOrientation(gltf, {
                  flipTextures: options.flipTextures !== false,
                });
                applyGltfSemanticNames(gltf, root);
                hasTextures = Array.isArray(gltf.images) && gltf.images.length > 0;
                meta = gltf;
                glb = gltfJsonToGlb(gltf);
              } catch (parseErr) {
                console.warn("GLB name rewrite skipped", parseErr);
                glb = data;
              }
            } else if (data && typeof data === "object") {
              await correctGltfTextureOrientation(data, {
                flipTextures: options.flipTextures !== false,
              });
              applyGltfSemanticNames(data, root);
              hasTextures = Array.isArray(data.images) && data.images.length > 0;
              glb = gltfJsonToGlb(data);
            } else {
              reject(new Error("unexpected exportGltf result"));
              return;
            }
            triggerDownload(glb, filename);
            resolve({
              byteLength: glb.byteLength,
              meshCount: Array.isArray(meta?.meshes) ? meta.meshes.length : null,
              nodeCount: Array.isArray(meta?.nodes) ? meta.nodes.length : null,
              hasTextures,
            });
          } catch (err) {
            reject(err);
          }
        })();
      });
    } catch (err) {
      clearTimeout(timer);
      reject(err);
    }
  });
}

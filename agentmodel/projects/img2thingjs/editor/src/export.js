/**
 * Thin GLB export wrapper around ThingJS app.view.exportGltf.
 */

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

function triggerJsonDownload(obj, filename) {
  const blob = new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export function downloadSceneJson(scene, filename = 'mass-scene.json') {
  triggerJsonDownload(scene, filename);
}

export function exportRootGlb(app, root, filename = 'mass-model.glb') {
  return exportRootGlbBuffer(app, root).then((buf) => {
    triggerDownload(buf, filename);
    return { byteLength: buf.byteLength };
  });
}

/** Export GLB as ArrayBuffer without downloading (for handoff upload). */
export function exportRootGlbBuffer(app, root) {
  return new Promise((resolve, reject) => {
    const view = app?.view;
    if (!view || typeof view.exportGltf !== 'function') {
      reject(new Error('app.view.exportGltf unavailable'));
      return;
    }
    if (!root) {
      reject(new Error('root required'));
      return;
    }
    const timer = setTimeout(() => reject(new Error('exportGltf timeout')), 30000);
    try {
      view.exportGltf(
        root,
        { binary: true, onlyVisible: true, animations: false },
        (data) => {
          clearTimeout(timer);
          if (typeof data === 'string') {
            reject(new Error(data));
            return;
          }
          if (data instanceof ArrayBuffer) {
            resolve(data);
            return;
          }
          reject(new Error('unexpected exportGltf result'));
        },
      );
    } catch (err) {
      clearTimeout(timer);
      reject(err);
    }
  });
}

function bufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export async function handoffToImg2thingjs({
  app,
  root,
  scene,
  caseName,
  user,
  referenceFile,
  referenceFiles,
  force = false,
}) {
  let userId = (user || "").trim().toLowerCase();
  const isAllowedUser = (id) =>
    id === "admin" ||
    id === "test" ||
    id === "opc" ||
    /^opc-u-[a-f0-9]{12}$/.test(id);
  if (!isAllowedUser(userId)) {
    userId = (new URLSearchParams(window.location.search).get("user") || "")
      .trim()
      .toLowerCase();
  }
  if (!isAllowedUser(userId)) {
    try {
      const r = await fetch("/api/auth", { credentials: "include", cache: "no-store" });
      const j = await r.json();
      const id = j?.user?.id;
      if (isAllowedUser(id)) userId = id;
    } catch (_) {}
  }
  if (!isAllowedUser(userId)) {
    throw new Error(
      "交接缺少用户身份（user=admin|test|opc|opc-u-*）。请从项目页进入编辑器，或刷新后再交接。",
    );
  }
  const payload = {
    case: caseName,
    user: userId,
    force: !!force,
    scene,
  };
  try {
    const buf = await exportRootGlbBuffer(app, root);
    payload.glbBase64 = bufferToBase64(buf);
  } catch (err) {
    console.warn('GLB export skipped', err);
  }

  const files = [];
  if (Array.isArray(referenceFiles) && referenceFiles.length) {
    for (const item of referenceFiles) {
      const file = item?.file || item;
      if (!file) continue;
      files.push({
        file,
        viewpoint: item?.viewpoint || '',
        name: file.name || 'reference.png',
      });
    }
  } else if (referenceFile) {
    files.push({ file: referenceFile, viewpoint: '', name: referenceFile.name || 'reference.png' });
  }

  if (files.length) {
    const encoded = [];
    for (const item of files) {
      const refBuf = await item.file.arrayBuffer();
      encoded.push({
        base64: bufferToBase64(refBuf),
        name: item.name,
        viewpoint: item.viewpoint || '',
      });
    }
    payload.references = encoded;
    // backward-compatible primary fields
    payload.referenceBase64 = encoded[0].base64;
    payload.referenceName = encoded[0].name;
    if (encoded[0].viewpoint) payload.primaryViewpoint = encoded[0].viewpoint;
  }

  const res = await fetch('/api/handoff', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  let data = {};
  try {
    data = await res.json();
  } catch (_) {
    data = {};
  }
  if (!res.ok || data.ok === false) {
    if (res.status === 404) {
      throw new Error('编辑器服务缺少 /api/handoff — 请从 TModel 打开 /img2-editor/（或 python editor/serve.py）');
    }
    if (res.status === 405) {
      throw new Error(
        'HTTP 405：当前页面不是 editor/serve.py（静态预览/Live Server 不支持 POST）。请打开 /img2-editor/'
      );
    }
    throw new Error(data.error || `HTTP ${res.status}`);
  }
  return data;
}

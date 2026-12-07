/**
 * Optional ghost white-massing GLB overlay (proportion reference only).
 * Not part of sculptRuntime nodes / gates. Hidden under ?clean.
 *
 * Tries ThingJS load APIs; on failure shows toolbar status only (degraded).
 */

export function createMassingGhost(opts) {
  const {
    app,
    parent,
    toolbar,
    statusEl,
    url = './massing.glb',
    enabled: startEnabled = true,
  } = opts;

  let enabled = false;
  let loaded = false;
  let loadError = '';
  let ghostRoot = null;
  let mode = 'missing'; // missing | loaded | degraded

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.id = 'btn-massing-ghost';
  btn.textContent = '白模参考';
  btn.title = '半透明 massing.glb 幽灵层（仅参考，不进截图）';

  async function fileExists() {
    try {
      const res = await fetch(url, { method: 'HEAD', cache: 'no-store' });
      if (res.ok) return true;
      // some servers reject HEAD
      const get = await fetch(url, { method: 'GET', cache: 'no-store' });
      return get.ok;
    } catch (_) {
      return false;
    }
  }

  function setStatus(msg) {
    if (statusEl) statusEl.textContent = msg;
  }

  function applyGhostStyle(obj) {
    if (!obj) return;
    try {
      if (obj.style) {
        obj.style.color = '#FFFFFF';
        obj.style.opacity = 0.28;
        obj.style.roughness = 0.9;
        obj.style.metalness = 0;
      }
    } catch (_) {}
    const kids = obj.children || obj.bodies || [];
    if (Array.isArray(kids)) {
      for (const c of kids) applyGhostStyle(c);
    }
  }

  async function tryLoad() {
    const THING =
      typeof window !== 'undefined' && window.THING ? window.THING : globalThis.THING;
    const candidates = [];

    if (typeof app?.load === 'function') {
      candidates.push(() =>
        Promise.resolve(app.load(url, { parent: parent || app })).then((r) => r),
      );
    }
    if (THING?.GLTFLoader && typeof THING.GLTFLoader.load === 'function') {
      candidates.push(
        () =>
          new Promise((resolve, reject) => {
            try {
              THING.GLTFLoader.load(url, (obj) => resolve(obj), undefined, reject);
            } catch (e) {
              reject(e);
            }
          }),
      );
    }
    if (typeof THING?.Entity === 'function') {
      candidates.push(() => {
        const ent = new THING.Entity({
          url,
          parent: parent || undefined,
          name: 'massing-ghost',
        });
        return ent;
      });
    }

    for (const tryOne of candidates) {
      try {
        const obj = await tryOne();
        if (!obj) continue;
        ghostRoot = obj;
        try {
          if (ghostRoot.name !== undefined) ghostRoot.name = 'massing-ghost';
          if (parent && ghostRoot.parent == null && typeof parent.add === 'function') {
            parent.add(ghostRoot);
          }
        } catch (_) {}
        applyGhostStyle(ghostRoot);
        loaded = true;
        mode = 'loaded';
        return true;
      } catch (e) {
        loadError = String(e?.message || e);
      }
    }
    mode = 'degraded';
    return false;
  }

  function setVisible(on) {
    enabled = !!on;
    btn.classList.toggle('active', enabled);
    if (ghostRoot) {
      try {
        if (ghostRoot.visible !== undefined) ghostRoot.visible = enabled;
        else if (ghostRoot.style) ghostRoot.style.opacity = enabled ? 0.28 : 0;
      } catch (_) {}
    }
    if (enabled && mode === 'degraded') {
      setStatus('白模参考：已检测到 massing.glb，当前运行时无法加载幽灵层（仅作文件参考）');
    } else if (enabled && mode === 'loaded') {
      setStatus('白模参考幽灵 ON · 半透明 · 不进 ?clean 截图');
    } else if (!enabled && mode !== 'missing') {
      setStatus('白模参考 OFF');
    }
  }

  async function init() {
    if (toolbar) toolbar.appendChild(btn);
    btn.style.display = 'none';

    const exists = await fileExists();
    if (!exists) {
      mode = 'missing';
      return { mode, loaded: false };
    }

    btn.style.display = '';
    const ok = await tryLoad();
    if (!ok) {
      btn.title =
        'massing.glb 已就绪，但 ThingJS 未能加载幽灵网格；比例请看 reviews/glb-massing-measure.json';
    }
    btn.addEventListener('click', () => setVisible(!enabled));
    if (startEnabled) setVisible(true);
    else setVisible(false);
    return { mode, loaded, loadError };
  }

  function dispose() {
    if (!ghostRoot) return;
    try {
      if (typeof ghostRoot.destroy === 'function') ghostRoot.destroy();
      else if (ghostRoot.parent) ghostRoot.parent = null;
    } catch (_) {}
    ghostRoot = null;
  }

  return {
    init,
    setVisible,
    isEnabled: () => enabled,
    getMode: () => mode,
    dispose,
  };
}

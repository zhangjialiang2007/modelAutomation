/**
 * ThingJS runtime helpers for img2thingjs preview / factories.
 */

export function ensureFullScreenContainer({ containerId = 'thingjs-container' } = {}) {
  let el = document.getElementById(containerId);
  if (!el) {
    el = document.createElement('div');
    el.id = containerId;
    el.style.cssText = 'position:fixed;inset:0;z-index:0;';
    document.body.appendChild(el);
  }
  return el;
}

export function createThingApp({ containerId = 'thingjs-container', container, appOptions } = {}) {
  const thing = window.THING;
  if (!thing?.App) throw new Error('window.THING.App missing — load ThingJS UMD first');
  const el = container || ensureFullScreenContainer({ containerId });
  const opts = { ...(appOptions || {}) };
  const attempts = [
    () => new thing.App({ ...opts, container: el }),
    () => new thing.App({ ...opts, domElement: el }),
    () => new thing.App(el),
    () => new thing.App(containerId),
    () => new thing.App({ ...opts, container: `#${containerId}` }),
  ];
  let lastErr;
  for (const fn of attempts) {
    try {
      return fn();
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr || new Error('THING.App construct failed');
}

/** Prefer a scene node with add(); matches openspec resolveObjectParent. */
export function resolveSceneParent(app) {
  const candidates = [app?.root, app?.scene, app?.world, app?.stage, app?.camera?.parent, app];
  for (const c of candidates) {
    if (c && typeof c.add === 'function') return c;
  }
  throw new Error('Cannot resolve scene parent for createThingModel');
}

/** Default preview plate: black. Do not use white — washes out clay and blinds the viewer. */
export function applyPreviewDefaults(app, { background = '#000000' } = {}) {
  const bg = background;
  try { if (typeof app?.setBackground === 'function') app.setBackground(bg); } catch (_) {}
  try { app.background = bg; } catch (_) {}
  try { if (app?.renderer?.setClearColor) app.renderer.setClearColor(bg); } catch (_) {}
}

/**
 * ThingJS App bootstrap helpers (standalone editor).
 */

export function createThingApp({ containerId = 'div3d', container, appOptions } = {}) {
  const thing = window.THING;
  if (!thing?.App) throw new Error('window.THING.App missing — load ThingJS UMD first');
  const el = container || document.getElementById(containerId);
  if (!el) throw new Error(`container #${containerId} not found`);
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

export function resolveSceneParent(app) {
  const candidates = [app?.root, app?.scene, app?.world, app?.stage, app?.camera?.parent, app];
  for (const c of candidates) {
    if (c && typeof c.add === 'function') return c;
  }
  throw new Error('Cannot resolve scene parent');
}

export function applyEditorDefaults(app, { background = '#1a1d24' } = {}) {
  const bg = background;
  try {
    if (typeof app?.setBackground === 'function') app.setBackground(bg);
  } catch (_) {}
  try {
    app.background = bg;
  } catch (_) {}
  try {
    if (app?.renderer?.setClearColor) app.renderer.setClearColor(bg);
  } catch (_) {}
}

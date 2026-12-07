/**
 * Purge idle img2thingjs workspace cases older than CASE_TTL_DAYS (default 3).
 * Started by dual-server; safe to call repeatedly.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function resolveWorkspaceRoot() {
  const env = String(process.env.IMG2THINGJS_ROOT || "").trim();
  const candidates = [
    env,
    path.resolve(__dirname, "../../../projects/img2thingjs"),
    path.resolve(process.cwd(), "../../projects/img2thingjs"),
    path.resolve(process.cwd(), "projects/img2thingjs"),
  ].filter(Boolean);
  for (const c of candidates) {
    const ws = path.join(c, "workspace");
    if (fs.existsSync(c) && (fs.existsSync(ws) || fs.existsSync(path.join(c, "scripts")))) {
      return path.resolve(c);
    }
  }
  return null;
}

function caseLastActivityMs(casePath) {
  let latest = 0;
  try {
    latest = Math.max(latest, fs.statSync(casePath).mtimeMs);
  } catch {
    return 0;
  }
  for (const rel of [
    "reference.png",
    "pipeline-status.json",
    "task-status.json",
    "reviews",
    "renders",
    "exports",
    "scripts",
    "src",
  ]) {
    const full = path.join(casePath, rel);
    if (!fs.existsSync(full)) continue;
    try {
      const st = fs.statSync(full);
      if (st.mtimeMs > latest) latest = st.mtimeMs;
      if (st.isDirectory()) {
        for (const name of fs.readdirSync(full).slice(0, 80)) {
          try {
            const m = fs.statSync(path.join(full, name)).mtimeMs;
            if (m > latest) latest = m;
          } catch {
            /* skip */
          }
        }
      }
    } catch {
      /* skip */
    }
  }
  return latest;
}

function trashDelete(casePath, trashRoot, label) {
  fs.mkdirSync(trashRoot, { recursive: true });
  const dest = path.join(
    trashRoot,
    `${label.replace(/[^\w.-]+/g, "_")}__${Date.now()}`,
  );
  try {
    fs.renameSync(casePath, dest);
  } catch {
    fs.rmSync(casePath, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    });
    return;
  }
  try {
    if (process.platform === "win32") {
      spawn("cmd", ["/c", "rd", "/s", "/q", dest], {
        detached: true,
        stdio: "ignore",
        windowsHide: true,
      }).unref();
    } else {
      spawn("rm", ["-rf", dest], { detached: true, stdio: "ignore" }).unref();
    }
  } catch {
    try {
      fs.rmSync(dest, { recursive: true, force: true });
    } catch {
      /* next pass */
    }
  }
}

function protectedCaseNames() {
  const set = new Set();
  try {
    const map = globalThis.__agentSchedulerActiveTasks;
    if (map && typeof map.keys === "function") {
      for (const taskId of map.keys()) {
        const id = String(taskId || "").trim();
        if (!id) continue;
        set.add(id);
        set.add(`opc-${id}`);
      }
    }
  } catch {
    /* ignore */
  }
  return set;
}

export function purgeExpiredCasesOnce(opts = {}) {
  const ttlDays = Math.max(
    1,
    Number(opts.ttlDays ?? process.env.CASE_TTL_DAYS ?? 3) || 3,
  );
  const root = opts.root || resolveWorkspaceRoot();
  const result = {
    ok: true,
    root,
    ttlDays,
    scanned: 0,
    deleted: [],
    skippedActive: [],
    errors: [],
    trashPurged: 0,
  };
  if (!root) {
    result.ok = false;
    result.errors.push("img2thingjs root not found");
    return result;
  }
  const wsRoot = path.join(root, "workspace");
  if (!fs.existsSync(wsRoot)) return result;

  const now = Date.now();
  const cutoff = now - ttlDays * 24 * 60 * 60_000;
  const protect = protectedCaseNames();
  const trashRoot = path.join(wsRoot, ".trash");

  if (fs.existsSync(trashRoot)) {
    const trashCutoff = now - 24 * 60 * 60_000;
    for (const name of fs.readdirSync(trashRoot)) {
      const full = path.join(trashRoot, name);
      try {
        if (fs.statSync(full).mtimeMs > trashCutoff) continue;
        fs.rmSync(full, { recursive: true, force: true, maxRetries: 3 });
        result.trashPurged += 1;
      } catch {
        /* next pass */
      }
    }
  }

  for (const ent of fs.readdirSync(wsRoot, { withFileTypes: true })) {
    if (!ent.isDirectory() || ent.name.startsWith(".")) continue;
    const userDir = path.join(wsRoot, ent.name);
    let cases = [];
    try {
      cases = fs
        .readdirSync(userDir, { withFileTypes: true })
        .filter(
          (d) =>
            d.isDirectory() &&
            !d.name.startsWith(".") &&
            !d.name.includes(".__trash_"),
        )
        .map((d) => d.name);
    } catch (err) {
      result.errors.push(`${ent.name}: ${err?.message || err}`);
      continue;
    }
    for (const caseName of cases) {
      result.scanned += 1;
      if (protect.has(caseName)) {
        result.skippedActive.push(`${ent.name}/${caseName}`);
        continue;
      }
      const casePath = path.join(userDir, caseName);
      const activity = caseLastActivityMs(casePath);
      if (!activity || activity > cutoff) continue;
      try {
        trashDelete(casePath, trashRoot, `${ent.name}__${caseName}`);
        result.deleted.push(`${ent.name}/${caseName}`);
      } catch (err) {
        result.errors.push(
          `${ent.name}/${caseName}: ${err?.message || err}`,
        );
      }
    }
  }
  return result;
}

export function ensureCasePurgeWorker() {
  const disabled = String(process.env.CASE_PURGE_ENABLED || "1")
    .trim()
    .toLowerCase();
  if (disabled === "0" || disabled === "false" || disabled === "off") {
    console.log("[case-purge] disabled (CASE_PURGE_ENABLED)");
    return;
  }
  if (globalThis.__agentCasePurgeTimer) return;

  const intervalMs = Math.max(
    60_000,
    Number(process.env.CASE_PURGE_INTERVAL_MS || 3_600_000) || 3_600_000,
  );

  const tick = () => {
    try {
      const r = purgeExpiredCasesOnce();
      if (r.deleted.length || r.trashPurged || r.errors.length) {
        console.log(
          `[case-purge] ttl=${r.ttlDays}d scanned=${r.scanned} deleted=${r.deleted.length} trash=${r.trashPurged}` +
            (r.deleted.length ? ` → ${r.deleted.slice(0, 8).join(", ")}` : "") +
            (r.errors.length ? ` errors=${r.errors.length}` : ""),
        );
      }
    } catch (err) {
      console.warn(
        "[case-purge] failed:",
        err instanceof Error ? err.message : err,
      );
    }
  };

  // Delay first pass so accept/modeling seats settle after boot.
  setTimeout(tick, 45_000);
  globalThis.__agentCasePurgeTimer = setInterval(tick, intervalMs);
  if (typeof globalThis.__agentCasePurgeTimer.unref === "function") {
    globalThis.__agentCasePurgeTimer.unref();
  }
  console.log(
    `[case-purge] armed · every ${Math.round(intervalMs / 60000)}min · TTL ${process.env.CASE_TTL_DAYS || 3}d`,
  );
}

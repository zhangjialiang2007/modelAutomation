import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import {
  publicCasePreviewUrl,
  publicEditorHome,
} from "./paths";
import { resolvePythonBin } from "./pythonBin";
import {
  loadStructuralParts,
  matchFactoryToParts,
  missingEvidenceFacades,
  missingEvidenceMaps,
  listEvidenceElevations,
  assessBlockoutMultiViewMass,
  blockoutStrategyCopy,
  filterBlockoutFixHintsForEvidence,
  loadCaseEnvelopeSummary,
  STRUCTURAL_PARTS_REL,
} from "./structuralParts";
import {
  detectCrossCaseFacadeReuse,
  paintIgnoresCaseFacadeParams,
} from "./facadeUniqueness";
import {
  blenderMandatorySteps,
  blenderPreviewRelUrl,
  inspectBlenderCase,
  readModelingBackendFromDir,
  runBlenderCaseBuild,
  type ModelingBackend,
} from "./blender";
import {
  assertModelingDetailLevel,
  modelingDetailContinueBlock,
  readModelingDetailFromDir,
  writeModelingDetailToDir,
  type ModelingDetailLevel,
} from "./modelingDetail";
import {
  normalizePipelineStages,
  pipelineStagesContinueBlock,
  readPipelineStagesFromDir,
  writePipelineStagesToDir,
  type PipelineStages,
} from "./pipelineStages";
import {
  assertProjectKind,
  readProjectKindFromDir,
  type ProjectKind,
} from "./campus";
import {
  equipmentContinuePromptBlock,
  isEquipmentCase,
  writeEquipmentModeToDir,
  writeEquipmentPartsToDir,
  emptyEquipmentPartsDoc,
  EQUIPMENT_PARTS_REL,
  readEquipmentFamilyFromDir,
  readEquipmentPartsFromDir,
} from "./equipmentMode";
import { formatUserModelingPromptForAgent } from "./userPrompt";

export type Img2ThingjsConfig = {
  root: string;
  editorPort: number;
  pythonBin?: string;
};

declare global {
  // eslint-disable-next-line no-var
  var __img2thingjsEditor: { pid: number; port: number } | undefined;
}

/** Desktop / Electron client build — skip floor slab + rooftop UI side-effects. */
export function isClientRuntime(): boolean {
  const v = String(
    process.env.SKILLAGENT_CLIENT_MODE || process.env.CLIENT_MODE || "",
  )
    .trim()
    .toLowerCase();
  return v === "1" || v === "true" || v === "yes";
}

function requireRoot(root?: string): string {
  if (!root?.trim()) {
    throw new Error(
      "未找到 img2thingjs 工程。请确保仓库内存在 projects/img2thingjs（含 editor/serve.py），或设置 IMG2THINGJS_ROOT",
    );
  }
  const resolved = path.resolve(root);
  if (!fs.existsSync(resolved)) {
    throw new Error(`img2thingjs 根目录不存在: ${resolved}`);
  }
  return resolved;
}

export function ensureInsideRoot(root: string, rel: string): string {
  const resolvedRoot = path.resolve(root);
  const full = path.resolve(resolvedRoot, rel);
  if (full !== resolvedRoot && !full.startsWith(resolvedRoot + path.sep)) {
    throw new Error(`路径越界: ${rel}`);
  }
  return full;
}

export function canonicalSkillPath(root: string): string {
  return path.join(root, ".cursor", "skills", "img2thingjs", "SKILL.md");
}

export const IMG2_BUILTIN_USER_IDS = ["admin", "test", "opc"] as const;
/** @deprecated 用 IMG2_BUILTIN_USER_IDS；OPC 真人另有 opc-u-<hash> */
export const IMG2_USER_IDS = IMG2_BUILTIN_USER_IDS;
export type Img2BuiltinUserId = (typeof IMG2_BUILTIN_USER_IDS)[number];
export type Img2UserId = Img2BuiltinUserId | `opc-u-${string}`;

const OPC_U_RE = /^opc-u-[a-f0-9]{12}$/;

export function assertUserId(userId: string): Img2UserId {
  const id = String(userId || "")
    .trim()
    .toLowerCase();
  if ((IMG2_BUILTIN_USER_IDS as readonly string[]).includes(id)) {
    return id as Img2BuiltinUserId;
  }
  if (OPC_U_RE.test(id)) {
    return id as `opc-u-${string}`;
  }
  throw new Error(
    `非法用户: ${userId}（仅 admin / test / opc / opc-u-<hash>）`,
  );
}

export function caseDir(root: string, caseName: string, userId: string): string {
  const user = assertUserId(userId);
  const name = assertCaseName(caseName);
  return path.join(root, "workspace", user, name);
}

/** Relative path used by CLI / manifests: workspace/<user>/<case> */
export function workspaceCaseRel(userId: string, caseName: string): string {
  return `workspace/${assertUserId(userId)}/${assertCaseName(caseName)}`;
}

export async function isPortOpen(port: number, host = "127.0.0.1"): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host }, () => {
      socket.end();
      resolve(true);
    });
    socket.on("error", () => resolve(false));
  });
}

function normPath(p: string): string {
  return path.resolve(p).replace(/\\/g, "/").toLowerCase();
}

async function fetchEditorMeta(
  port: number,
): Promise<{ repoRoot?: string } | null> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/meta`, {
      signal: AbortSignal.timeout(2000),
    });
    if (!res.ok) return null;
    return (await res.json()) as { repoRoot?: string };
  } catch {
    return null;
  }
}

async function killListenerOnPort(port: number): Promise<void> {
  if (process.platform === "win32") {
    await new Promise<void>((resolve) => {
      const ps = spawn(
        "powershell.exe",
        [
          "-NoProfile",
          "-Command",
          `Get-NetTCPConnection -LocalPort ${port} -State Listen -ErrorAction SilentlyContinue | ForEach-Object { Stop-Process -Id $_.OwningProcess -Force -ErrorAction SilentlyContinue }`,
        ],
        { windowsHide: true, stdio: "ignore" },
      );
      ps.on("close", () => resolve());
      ps.on("error", () => resolve());
    });
  } else {
    await new Promise<void>((resolve) => {
      const sh = spawn(
        "sh",
        ["-c", `fuser -k ${port}/tcp 2>/dev/null || true`],
        { stdio: "ignore" },
      );
      sh.on("close", () => resolve());
      sh.on("error", () => resolve());
    });
  }
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    if (!(await isPortOpen(port))) return;
    await new Promise((r) => setTimeout(r, 200));
  }
}

export async function startEditor(config: Img2ThingjsConfig): Promise<{
  url: string;
  port: number;
  alreadyRunning: boolean;
  restarted?: boolean;
  repoRoot: string;
  pid?: number;
}> {
  const root = requireRoot(config.root);
  const port = config.editorPort || 8787;
  const url = publicEditorHome();
  const want = normPath(root);
  let restarted = false;

  if (await isPortOpen(port)) {
    const meta = await fetchEditorMeta(port);
    const got = meta?.repoRoot ? normPath(meta.repoRoot) : null;
    if (got && got === want) {
      return {
        url,
        port,
        alreadyRunning: true,
        restarted: false,
        repoRoot: root,
        pid: globalThis.__img2thingjsEditor?.pid,
      };
    }
    // Wrong project (e.g. old E:\ path) or no /api/meta → replace listener
    await killListenerOnPort(port);
    restarted = true;
  }

  const servePy = path.join(root, "editor", "serve.py");
  if (!fs.existsSync(servePy)) {
    throw new Error(`找不到编辑器入口: ${servePy}`);
  }

  const python = resolvePythonBin(config.pythonBin);
  const child: ChildProcess = spawn(
    python,
    [servePy, "--port", String(port)],
    {
      cwd: root,
      detached: true,
      stdio: "ignore",
      windowsHide: true,
      env: {
        ...process.env,
        // Ensure desktop client flags reach editor/serve.py (hide rooftop toolbar).
        SKILLAGENT_CLIENT_MODE:
          process.env.SKILLAGENT_CLIENT_MODE || process.env.CLIENT_MODE || "",
        CLIENT_MODE: process.env.CLIENT_MODE || process.env.SKILLAGENT_CLIENT_MODE || "",
      },
    },
  );
  child.unref();

  if (child.pid) {
    globalThis.__img2thingjsEditor = { pid: child.pid, port };
  }

  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (await isPortOpen(port)) {
      const meta = await fetchEditorMeta(port);
      return {
        url,
        port,
        alreadyRunning: false,
        restarted,
        repoRoot: meta?.repoRoot || root,
        pid: child.pid,
      };
    }
    await new Promise((r) => setTimeout(r, 300));
  }

  throw new Error(
    `编辑器启动超时（${port}）。请手动: cd "${root}" && ${python} editor/serve.py --port ${port}`,
  );
}

export type CaseSummary = {
  name: string;
  hasHandoff: boolean;
  hasContinue: boolean;
  mtimeMs: number;
  previewHint?: string;
  /** 人话状态，供侧栏展示 */
  statusLabel?: string;
  currentPass?: string | null;
  hasReference?: boolean;
  /** 经 /img2-editor 代理的参考图 URL（主图） */
  referenceUrl?: string | null;
  /** 卡片封面：优先三维渲染截图，否则回退参考图 */
  thumbUrl?: string | null;
  thumbKind?: "render" | "reference" | null;
  thumbPass?: string | null;
  /** 全部参考图（主图 + references/*） */
  referenceUrls?: string[];
  referenceCount?: number;
  /** 工作流模式：ai=纯对话+预览；hybrid=AI+人工体块编辑器 */
  workflowMode?: WorkflowMode | null;
  /** 是否尚未选择模式（首次进工作区需弹窗） */
  needsWorkflowModeChoice?: boolean;
  /** building=单楼（默认）；campus=园区；equipment=工业设备；cad=CAD平面 */
  projectKind?: "building" | "campus" | "equipment" | "cad";
  /** thingjs（默认）| blender（本机 CLI → GLB） */
  modelingBackend?: "thingjs" | "blender";
  /** 生成细节预算：low | medium | high */
  modelingDetail?: "low" | "medium" | "high";
};

export type WorkflowMode = "ai" | "hybrid";

export type WorkflowModeState = {
  mode: WorkflowMode;
  chosenAt: string;
  chosenOnce: boolean;
  source?: "user" | "migrated-handoff";
};

function workflowModeRelPath(dir: string): string {
  return path.join(dir, "reviews", "workflow-mode.json");
}

export function readWorkflowMode(
  rootInput: string | undefined,
  caseName: string,
  userId: string,
): WorkflowModeState | null {
  const root = requireRoot(rootInput);
  const user = assertUserId(userId);
  const dir = caseDir(root, caseName, user);
  const full = workflowModeRelPath(dir);
  if (!fs.existsSync(full)) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(full, "utf8")) as Partial<WorkflowModeState>;
    if (raw.mode !== "ai" && raw.mode !== "hybrid") return null;
    return {
      mode: raw.mode,
      chosenAt: String(raw.chosenAt || ""),
      chosenOnce: raw.chosenOnce !== false,
      source: raw.source === "migrated-handoff" ? "migrated-handoff" : "user",
    };
  } catch {
    return null;
  }
}

/**
 * Resolve mode for a case.
 * Platform default is pure AI (chat + preview). Hybrid editor mode is hidden in UI;
 * existing explicit hybrid files are still honored if already written.
 */
export function resolveWorkflowMode(
  rootInput: string | undefined,
  caseName: string,
  userId: string,
): { state: WorkflowModeState | null; needsChoice: boolean } {
  const existing = readWorkflowMode(rootInput, caseName, userId);
  if (existing) return { state: existing, needsChoice: false };

  const root = requireRoot(rootInput);
  const user = assertUserId(userId);
  // No mode file yet → default to pure AI (do not prompt; hybrid entry is hidden).
  const migrated = setWorkflowMode({
    root,
    userId: user,
    caseName,
    mode: "ai",
    source: "user",
  });
  return { state: migrated, needsChoice: false };
}

export function setWorkflowMode(params: {
  root?: string;
  userId: string;
  caseName: string;
  mode: WorkflowMode;
  source?: "user" | "migrated-handoff";
}): WorkflowModeState {
  const root = requireRoot(params.root);
  const user = assertUserId(params.userId);
  const name = assertCaseName(params.caseName);
  if (params.mode !== "ai" && params.mode !== "hybrid") {
    throw new Error("非法模式（仅 ai / hybrid）");
  }
  const dir = caseDir(root, name, user);
  if (!fs.existsSync(dir)) throw new Error(`case 不存在: ${name}`);
  const reviews = path.join(dir, "reviews");
  fs.mkdirSync(reviews, { recursive: true });
  const state: WorkflowModeState = {
    mode: params.mode,
    chosenAt: new Date().toISOString(),
    chosenOnce: true,
    source: params.source || "user",
  };
  fs.writeFileSync(
    workflowModeRelPath(dir),
    `${JSON.stringify(state, null, 2)}\n`,
    "utf8",
  );
  return state;
}

function readCasePipelineHint(
  dir: string,
  caseName: string,
  userId: string,
): {
  statusLabel: string;
  currentPass: string | null;
  previewHint: string;
  hasReference: boolean;
} {
  const pipelinePath = path.join(dir, "pipeline-status.json");
  let currentPass: string | null = null;
  try {
    if (fs.existsSync(pipelinePath)) {
      const raw = JSON.parse(fs.readFileSync(pipelinePath, "utf8")) as {
        currentPass?: string;
        previewPass?: string;
      };
      currentPass = raw.currentPass || raw.previewPass || null;
    }
  } catch {
    currentPass = null;
  }

  const handoff = fs.existsSync(
    path.join(dir, "reviews", "editor-handoff.json"),
  );
  const pass = currentPass || (handoff ? "structural-pass" : "blockout");

  const refPath = path.join(dir, "reference.png");
  const hasReference =
    fs.existsSync(refPath) && fs.statSync(refPath).size >= 8_000;

  let statusLabel = hasReference ? "未交接 · 可编辑" : "草稿";
  if (handoff) {
    if (pass === "material-pass") statusLabel = "可继续 · 材质阶段";
    else if (pass === "form-refinement") statusLabel = "可继续 · 造型阶段";
    else if (pass === "structural-pass") statusLabel = "可继续 · 结构未完成";
    else statusLabel = "可继续 · 已交接";
  } else if (currentPass && currentPass !== "blockout") {
    statusLabel = `进行中 · ${pass}`;
  }

  return {
    statusLabel,
    currentPass: pass,
    previewHint: publicCasePreviewUrl(caseName, pass, userId),
    hasReference,
  };
}

const RESERVED_CASE_NAMES = new Set([
  "case",
  "vendor",
  "api",
  "admin",
  "test",
  "con",
  "prn",
  "aux",
  "nul",
]);

/** Normalize display/folder case names; keeps CJK, strips path-illegal chars. */
export function normalizeCaseName(raw: string): string {
  return String(raw || "")
    .trim()
    .replace(/[<>:"/\\|?*\u0000-\u001f]+/g, "-")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
}

export function assertCaseName(name: string): string {
  const n = normalizeCaseName(name).toLowerCase();
  // Letters/numbers (incl. CJK) at ends; middle may also use . _ -
  if (!/^[\p{L}\p{N}](?:[\p{L}\p{N}._-]{0,62}[\p{L}\p{N}])?$/u.test(n)) {
    throw new Error(
      "项目名须为 1–64 字：中文/字母/数字开头结尾，中间可含 . _ -，勿用空格与 \\ / : * ? \" < > |",
    );
  }
  if (RESERVED_CASE_NAMES.has(n) || /^com[1-9]$/.test(n) || /^lpt[1-9]$/.test(n)) {
    throw new Error(`保留名不可用: ${n}`);
  }
  return n;
}

function publicCaseFileUrl(
  userId: string,
  caseName: string,
  relWithinCase: string,
  mtimeMs: number,
): string {
  const rel = relWithinCase.replace(/\\/g, "/").replace(/^\//, "");
  const user = assertUserId(userId);
  // Served by Next (/api/img2thingjs?action=asset) — does NOT depend on Python
  // editor :8787. Project-list thumbs broke in desktop when :8787 pointed at a
  // different IMG2THINGJS_ROOT than the client's APPDATA workspace.
  const q = new URLSearchParams({
    action: "asset",
    user,
    case: caseName,
    path: rel,
    v: String(mtimeMs),
  });
  return `/api/img2thingjs?${q.toString()}`;
}

/**
 * Disk-cached JPEG for project cards. Full reference.png can be 10–20MB / 4K —
 * decoding dozens of those on scroll freezes the main thread.
 */
function ensureListThumbUrl(
  root: string,
  userId: string,
  caseName: string,
  srcRelWithinCase: string,
  maxEdge = 480,
): string | null {
  const dir = caseDir(root, caseName, userId);
  const srcRel = srcRelWithinCase.replace(/\\/g, "/").replace(/^\//, "");
  const srcFull = path.join(dir, ...srcRel.split("/"));
  if (!fs.existsSync(srcFull)) return null;
  const st = fs.statSync(srcFull);
  if (st.size < 500) return null;

  // Tiny assets: no need to recompress
  if (st.size < 80_000 && maxEdge >= 480) {
    return publicCaseFileUrl(userId, caseName, srcRel, st.mtimeMs);
  }

  const key = srcRel
    .replace(/[\\/]+/g, "__")
    .replace(/[^a-zA-Z0-9._-]+/g, "_")
    .slice(0, 120);
  const thumbRel = `.thumbs/${key}.jpg`;
  const thumbFull = path.join(dir, ".thumbs", `${key}.jpg`);
  const thumbOk =
    fs.existsSync(thumbFull) &&
    fs.statSync(thumbFull).size > 600 &&
    fs.statSync(thumbFull).mtimeMs + 1 >= st.mtimeMs;

  if (!thumbOk) {
    const script = path.join(root, "scripts", "make_list_thumb.py");
    if (!fs.existsSync(script)) {
      return publicCaseFileUrl(userId, caseName, srcRel, st.mtimeMs);
    }
    const python = resolvePythonBin();
    try {
      fs.mkdirSync(path.dirname(thumbFull), { recursive: true });
      const r = spawnSync(
        python,
        [
          script,
          "--src",
          srcFull,
          "--out",
          thumbFull,
          "--max",
          String(maxEdge),
        ],
        { timeout: 25_000, windowsHide: true, encoding: "utf8" },
      );
      if (r.status !== 0 || !fs.existsSync(thumbFull)) {
        return publicCaseFileUrl(userId, caseName, srcRel, st.mtimeMs);
      }
    } catch {
      return publicCaseFileUrl(userId, caseName, srcRel, st.mtimeMs);
    }
  }

  return publicCaseFileUrl(
    userId,
    caseName,
    thumbRel,
    fs.statSync(thumbFull).mtimeMs,
  );
}

/** Prefer latest 3D capture under renders/; fall back to reference.png.
 * Blender cases must NOT use ThingJS Playwright captures (wrong backend). */
function resolveCaseThumb(
  root: string,
  dir: string,
  userId: string,
  caseName: string,
  preferredPass: string | null,
  modelingBackend: ModelingBackend = "thingjs",
): {
  thumbUrl: string | null;
  thumbKind: "render" | "reference" | null;
  thumbPass: string | null;
} {
  if (modelingBackend === "blender") {
    const blenderStill = path.join(dir, "renders", "blender-preview.png");
    if (fs.existsSync(blenderStill) && fs.statSync(blenderStill).size > 4000) {
      return {
        thumbUrl: ensureListThumbUrl(
          root,
          userId,
          caseName,
          "renders/blender-preview.png",
          640,
        ),
        thumbKind: "render",
        thumbPass: "blender",
      };
    }
    const ref = path.join(dir, "reference.png");
    if (fs.existsSync(ref) && fs.statSync(ref).size > 500) {
      return {
        thumbUrl: ensureListThumbUrl(
          root,
          userId,
          caseName,
          "reference.png",
          640,
        ),
        thumbKind: "reference",
        thumbPass: null,
      };
    }
    return { thumbUrl: null, thumbKind: null, thumbPass: null };
  }

  const order = [
    preferredPass,
    "material-pass",
    "form-refinement",
    "structural-pass",
    "blockout",
  ].filter((p, i, arr): p is string => Boolean(p) && arr.indexOf(p) === i);

  for (const pass of order) {
    const full = path.join(dir, "renders", `${pass}.png`);
    if (fs.existsSync(full) && fs.statSync(full).size > 4000) {
      return {
        thumbUrl: ensureListThumbUrl(
          root,
          userId,
          caseName,
          `renders/${pass}.png`,
          640,
        ),
        thumbKind: "render",
        thumbPass: pass,
      };
    }
  }

  const rendersDir = path.join(dir, "renders");
  if (fs.existsSync(rendersDir)) {
    const pngs = fs
      .readdirSync(rendersDir)
      .filter((f) => /\.png$/i.test(f) && !/^cmp-/i.test(f))
      .map((f) => {
        const full = path.join(rendersDir, f);
        const st = fs.statSync(full);
        return { f, mtimeMs: st.mtimeMs, size: st.size };
      })
      .filter((x) => x.size > 4000)
      .sort((a, b) => b.mtimeMs - a.mtimeMs);
    if (pngs[0]) {
      return {
        thumbUrl: ensureListThumbUrl(
          root,
          userId,
          caseName,
          `renders/${pngs[0].f}`,
          640,
        ),
        thumbKind: "render",
        thumbPass: pngs[0].f.replace(/\.png$/i, ""),
      };
    }
  }

  const ref = path.join(dir, "reference.png");
  if (fs.existsSync(ref) && fs.statSync(ref).size > 500) {
    return {
      thumbUrl: ensureListThumbUrl(root, userId, caseName, "reference.png", 640),
      thumbKind: "reference",
      thumbPass: null,
    };
  }
  return { thumbUrl: null, thumbKind: null, thumbPass: null };
}

function listCaseReferenceUrls(
  root: string,
  dir: string,
  userId: string,
  caseName: string,
): string[] {
  const urls: string[] = [];
  const primary = path.join(dir, "reference.png");
  if (fs.existsSync(primary) && fs.statSync(primary).size > 500) {
    const u = ensureListThumbUrl(root, userId, caseName, "reference.png", 160);
    if (u) urls.push(u);
  }
  const refsDir = path.join(dir, "references");
  if (fs.existsSync(refsDir)) {
    for (const f of fs
      .readdirSync(refsDir)
      .filter((x) => /\.(png|jpe?g|webp)$/i.test(x))
      .sort()) {
      if (urls.length >= 4) break;
      const full = path.join(refsDir, f);
      if (fs.statSync(full).size > 500) {
        const u = ensureListThumbUrl(root, userId, caseName, `references/${f}`, 160);
        if (u) urls.push(u);
      }
    }
  }
  return urls;
}

function slugRefId(stem: string, used: Set<string>): string {
  let base =
    stem
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "ref";
  let id = base;
  let n = 2;
  while (used.has(id)) {
    id = `${base}-${n}`;
    n += 1;
  }
  used.add(id);
  return id;
}

/** Rewrite secondary references + primary viewpoint in manifest. */
function writeSecondaryReferences(
  dest: string,
  extras: Array<{ absPath: string; viewpoint?: string }>,
  primaryViewpoint = "iso",
): void {
  const refsDir = path.join(dest, "references");
  fs.mkdirSync(refsDir, { recursive: true });
  for (const f of fs.readdirSync(refsDir)) {
    if (/\.png$/i.test(f)) {
      try {
        fs.unlinkSync(path.join(refsDir, f));
      } catch {
        /* ignore */
      }
    }
  }

  const views: Array<Record<string, string>> = [];
  const used = new Set<string>(["primary"]);
  const primary = path.join(dest, "reference.png");
  if (fs.existsSync(primary)) {
    views.push({
      id: "primary",
      path: "reference.png",
      file: "reference.png",
      role: "primary",
      viewpoint: primaryViewpoint || "iso",
    });
  }

  for (const item of extras) {
    const abs = item.absPath;
    if (!fs.existsSync(abs)) continue;
    const stem = path.basename(abs, path.extname(abs));
    const id = slugRefId(stem, used);
    const rel = `references/${id}.png`;
    const outFull = path.join(dest, rel);
    // Same upload normalize as init_workspace.copy_as_png (cap long edge).
    // Never byte-copy JPEG as .png — forge stdlib PNG readers will crash.
    if (!normalizeReferencePng(abs, outFull)) {
      throw new Error(
        `辅参考图无法转为真正的 PNG: ${abs}（请安装 Pillow，或上传已是 PNG 的图）`,
      );
    }
    views.push({
      id,
      path: rel,
      file: rel,
      role: "secondary",
      viewpoint: item.viewpoint || "secondary",
    });
  }

  const payload = {
    schema: "img2thingjs.references.v1",
    primaryId: "primary",
    views,
    notes:
      "primary = captureView (locked camera for blockout). All views are equal reconstruction evidence.",
  };
  const text = `${JSON.stringify(payload, null, 2)}\n`;
  fs.writeFileSync(path.join(refsDir, "manifest.json"), text, "utf8");
  fs.writeFileSync(path.join(dest, "references.json"), text, "utf8");
}

/**
 * Persist uploaded refs as ≤1920-edge PNG (matches scripts/init_workspace.copy_as_png).
 * Prevents 4K phone photos from hanging divine_eye / likeness CLI.
 * Verifies PNG magic so JPEG-as-.png never lands on disk.
 */
function isRealPngFile(filePath: string): boolean {
  try {
    if (!fs.existsSync(filePath) || fs.statSync(filePath).size < 24) return false;
    const fd = fs.openSync(filePath, "r");
    const buf = Buffer.alloc(8);
    fs.readSync(fd, buf, 0, 8, 0);
    fs.closeSync(fd);
    return buf.equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  } catch {
    return false;
  }
}

/**
 * If reference.png is misnamed JPEG/WEBP, rewrite in place via Pillow/copy_as_png.
 * Returns true when file is a real PNG afterwards.
 */
function ensureReferenceRealPng(root: string, caseDirFull: string): boolean {
  const refFull = path.join(caseDirFull, "reference.png");
  if (!fs.existsSync(refFull)) return false;
  if (isRealPngFile(refFull)) return true;
  const tmpIn = path.join(
    os.tmpdir(),
    `img2-ref-fix-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.bin`,
  );
  try {
    fs.copyFileSync(refFull, tmpIn);
    if (!normalizeReferencePng(tmpIn, refFull)) return false;
    return isRealPngFile(refFull);
  } finally {
    try {
      fs.unlinkSync(tmpIn);
    } catch {
      /* ignore */
    }
  }
}

function normalizeReferencePng(srcFull: string, outFull: string): boolean {
  let initPy: string | null = null;
  let walk = path.resolve(outFull);
  for (let i = 0; i < 8; i++) {
    walk = path.dirname(walk);
    const candidate = path.join(walk, "scripts", "init_workspace.py");
    if (fs.existsSync(candidate)) {
      initPy = candidate;
      break;
    }
  }
  // Also try repo scripts next to known img2 root
  if (!initPy) {
    const cand2 = path.join(path.resolve(outFull, "../../.."), "scripts", "init_workspace.py");
    if (fs.existsSync(cand2)) initPy = cand2;
  }
  const python = resolvePythonBin();
  const initPyLit = (initPy || "").replace(/\\/g, "/");
  const script = initPy
    ? `
import sys
from pathlib import Path
import importlib.util
spec = importlib.util.spec_from_file_location("iw", r"${initPyLit}")
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
info = mod.copy_as_png(Path(sys.argv[1]), Path(sys.argv[2]))
print(info.get("compressed"), info.get("srcSize"), info.get("dstSize"), flush=True)
`
    : `
from pathlib import Path
from PIL import Image
import sys
src, dst, edge = Path(sys.argv[1]), Path(sys.argv[2]), 1920
dst.parent.mkdir(parents=True, exist_ok=True)
with Image.open(src) as im:
    w, h = im.size
    if max(w, h) > edge:
        s = edge / float(max(w, h))
        _r = getattr(getattr(Image, "Resampling", None), "LANCZOS", getattr(Image, "LANCZOS", 1))
        im = im.resize((max(1, int(round(w*s))), max(1, int(round(h*s)))), _r)
    if im.mode == "RGBA":
        bg = Image.new("RGB", im.size, (255, 255, 255))
        bg.paste(im, mask=im.split()[3])
        im = bg
    elif im.mode != "RGB":
        im = im.convert("RGB")
    im.save(dst, format="PNG", optimize=True)
print("ok", flush=True)
`;
  try {
    fs.mkdirSync(path.dirname(outFull), { recursive: true });
    const r = spawnSync(python, ["-c", script, srcFull, outFull], {
      timeout: 60_000,
      windowsHide: true,
      encoding: "utf8",
    });
    return (
      r.status === 0 &&
      fs.existsSync(outFull) &&
      fs.statSync(outFull).size > 800 &&
      isRealPngFile(outFull)
    );
  } catch {
    return false;
  }
}

export function listCases(rootInput: string | undefined, userId: string): CaseSummary[] {
  const root = requireRoot(rootInput);
  const user = assertUserId(userId);
  const ws = path.join(root, "workspace", user);
  if (!fs.existsSync(ws)) return [];

  return fs
    .readdirSync(ws, { withFileTypes: true })
    .filter(
      (d) =>
        d.isDirectory() &&
        !d.name.startsWith(".") &&
        !d.name.includes(".__trash_"),
    )
    .map((d) => {
      const dir = path.join(ws, d.name);
      const handoff = path.join(dir, "reviews", "editor-handoff.json");
      const cont = path.join(dir, "AGENT_CONTINUE.md");
      const st = fs.statSync(dir);
      const hasHandoff = fs.existsSync(handoff);
      const modelingBackend = readModelingBackendFromDir(dir);
      const modelingDetail = readModelingDetailFromDir(dir);
      const hint = readCasePipelineHint(dir, d.name, user);
      const refPath = path.join(dir, "reference.png");
      const refMtime = hint.hasReference
        ? fs.statSync(refPath).mtimeMs
        : 0;
      const thumb = resolveCaseThumb(
        root,
        dir,
        user,
        d.name,
        hint.currentPass,
        modelingBackend,
      );
      const referenceUrls = listCaseReferenceUrls(root, dir, user, d.name);
      const modeRes = resolveWorkflowMode(root, d.name, user);
      let projectKind: ProjectKind = "building";
      try {
        projectKind = readProjectKindFromDir(dir);
      } catch {
        projectKind = "building";
      }
      const blenderGlb = path.join(dir, "exports", "model.glb");
      const blenderHint =
        modelingBackend === "blender"
          ? blenderPreviewRelUrl(user, d.name, {
              mode: projectKind === "cad" ? "glb" : "still",
            })
          : undefined;
      let blenderStatusLabel: string | undefined;
      let blenderPass: string | null | undefined;
      if (modelingBackend === "blender" && projectKind === "cad") {
        const glbOk =
          fs.existsSync(blenderGlb) && fs.statSync(blenderGlb).size >= 200;
        const manPath = path.join(dir, "reviews", "cad-manifest.json");
        let walls = 0;
        try {
          if (fs.existsSync(manPath)) {
            walls = Number(
              (JSON.parse(fs.readFileSync(manPath, "utf8")) as { wallCount?: number })
                .wallCount || 0,
            );
          }
        } catch {
          walls = 0;
        }
        blenderStatusLabel = glbOk
          ? walls > 0
            ? `CAD · ${walls} 墙段`
            : "CAD · 已有 GLB"
          : "CAD · 待管线";
        blenderPass = "cad";
      } else if (modelingBackend === "blender") {
        try {
          const bi = inspectBlenderCase({
            caseDir: dir,
            userId: user,
            caseName: d.name,
          });
          blenderStatusLabel = bi.statusLabel;
          blenderPass = bi.previewPass;
        } catch {
          blenderStatusLabel = fs.existsSync(blenderGlb)
            ? "Blender · 已有 GLB"
            : "Blender · 待建模";
        }
      }
      return {
        name: d.name,
        hasHandoff,
        hasContinue: fs.existsSync(cont),
        mtimeMs: st.mtimeMs,
        previewHint: blenderHint || hint.previewHint,
        statusLabel: blenderStatusLabel || hint.statusLabel,
        currentPass: blenderPass || hint.currentPass,
        hasReference: hint.hasReference,
        referenceUrl: hint.hasReference
          ? ensureListThumbUrl(root, user, d.name, "reference.png", 320) ||
            publicCaseFileUrl(user, d.name, "reference.png", refMtime)
          : null,
        thumbUrl: thumb.thumbUrl,
        thumbKind: thumb.thumbKind,
        thumbPass: thumb.thumbPass,
        referenceUrls,
        referenceCount: referenceUrls.length,
        workflowMode: modeRes.state?.mode ?? null,
        needsWorkflowModeChoice: modeRes.needsChoice,
        projectKind,
        modelingBackend,
        modelingDetail,
      } satisfies CaseSummary;
    })
    .sort((a, b) => b.mtimeMs - a.mtimeMs);
}

/** 新建项目：主参考图 + 可选多张辅图（可带视角） */
export async function createProject(params: {
  root?: string;
  userId: string;
  name: string;
  referenceAbsPath: string;
  primaryViewpoint?: string;
  extraReferences?: Array<{ absPath: string; viewpoint?: string }>;
  /** @deprecated use extraReferences */
  extraReferenceAbsPaths?: string[];
  force?: boolean;
  /** building (default) | campus | equipment | cad */
  projectKind?: "building" | "campus" | "equipment" | "cad";
  /** thingjs (default) | blender */
  modelingBackend?: "thingjs" | "blender";
  /** low | medium | high — generation detail budget */
  modelingDetail?: ModelingDetailLevel | string;
  /** Optional stages; blockout always on. Default all-on. */
  pipelineStages?: Partial<PipelineStages> | Record<string, unknown> | null;
  /** CAD source (.dxf/.dwg) — when set with projectKind=cad, runs P0 pipeline after create */
  cadAbsPath?: string;
  /** Optional free-text hints from user (style / focus / do-not) */
  userPrompt?: string;
  /** Where the prompt came from (create form vs OPC draft) */
  userPromptSource?: string;
}): Promise<CaseSummary> {
  const root = requireRoot(params.root);
  const user = assertUserId(params.userId);
  const name = assertCaseName(params.name);
  if (!fs.existsSync(params.referenceAbsPath)) {
    throw new Error("参考图文件不存在");
  }
  const dest = caseDir(root, name, user);
  if (fs.existsSync(dest) && !params.force) {
    throw new Error(`项目已存在: ${name}`);
  }
  fs.mkdirSync(path.join(root, "workspace", user), { recursive: true });
  const primaryVp = (params.primaryViewpoint || "iso").trim() || "iso";
  const kind = assertProjectKind(String(params.projectKind || "building"));
  // Equipment + CAD always use Blender.
  const backend: ModelingBackend =
    kind === "equipment" || kind === "cad"
      ? "blender"
      : params.modelingBackend === "blender"
        ? "blender"
        : "thingjs";
  const detailLevel = assertModelingDetailLevel(
    String(params.modelingDetail || "medium"),
  );
  const args = [
    name,
    "--user",
    user,
    "--reference",
    params.referenceAbsPath,
    "--primary-viewpoint",
    primaryVp,
    "--kind",
    kind,
    "--backend",
    backend,
  ];
  // Avoid passing Windows abs paths via --extra-reference (drive "C:" was
  // historically parsed as viewpoint). Write secondaries after init instead.
  if (params.force) args.push("--force");
  const cli = await runCli({
    root,
    script: "scripts/init_workspace.py",
    args,
    timeoutMs: 60_000,
  });
  const exit = Number(cli.match(/^exit=(-?\d+)/m)?.[1] ?? 1);
  if (exit !== 0) {
    throw new Error(`创建项目失败 (exit=${exit}): ${cli.slice(0, 1500)}`);
  }
  const caseFull = caseDir(root, name, user);
  if (!ensureReferenceRealPng(root, caseFull)) {
    throw new Error(
      "创建项目后 reference.png 仍不是真正的 PNG（上传可能是 JPEG，且 Python 缺少 Pillow）。请安装 Pillow 或改传 PNG 后重试。",
    );
  }
  const extras =
    params.extraReferences ??
    (params.extraReferenceAbsPaths ?? []).map((absPath) => ({ absPath }));
  const existingExtras = extras.filter((e) => fs.existsSync(e.absPath));
  // Always rewrite manifest so primary viewpoint + extras stay consistent
  writeSecondaryReferences(caseDir(root, name, user), existingExtras, primaryVp);
  writeModelingDetailToDir(caseFull, detailLevel);
  const createUserPrompt = String(params.userPrompt || "");
  // Free-text "不要材质/白膜/简模" must shrink stages — toggles default all-on.
  writePipelineStagesToDir(
    caseFull,
    normalizePipelineStages(params.pipelineStages ?? null),
    { userPrompt: createUserPrompt },
  );
  try {
    const { writeUserModelingPromptToDir } = await import("./userPrompt");
    writeUserModelingPromptToDir(
      caseFull,
      createUserPrompt,
      params.userPromptSource || "create-form",
    );
  } catch {
    /* non-fatal */
  }
  if (kind === "equipment") {
    // P0: generic equipment — evidence-first; family soft hint only.
    const family = "generic";
    writeEquipmentModeToDir(caseFull, { enabled: true, family });
    writeEquipmentPartsToDir(caseFull, emptyEquipmentPartsDoc(name, family));
  }

  // CAD: durable-copy source first (temp upload is deleted by API finally),
  // then Analyze→Model→Verify pipeline (skip empty-scene seed).
  if (kind === "cad" && params.cadAbsPath && fs.existsSync(params.cadAbsPath)) {
    try {
      const cadDir = path.join(caseFull, "cad");
      fs.mkdirSync(cadDir, { recursive: true });
      const ext = path.extname(params.cadAbsPath).toLowerCase();
      const durable = path.join(
        cadDir,
        ext === ".dwg" ? "source.dwg" : "source.dxf",
      );
      if (path.resolve(params.cadAbsPath) !== path.resolve(durable)) {
        fs.copyFileSync(params.cadAbsPath, durable);
      }
      const { runCadPipeline } = await import("./cad2blender");
      // Analyze-only on create: parse/cluster/brief. LLM derive + model later.
      const cadResult = await runCadPipeline({
        img2Root: root,
        caseDir: caseFull,
        cadAbsPath: durable,
        runBlender: false,
      });
      if (cadResult.needsSemantics) {
        console.info(
          "[createProject] CAD Analyze done — awaiting derive_cad_semantics",
          cadResult.error?.slice(0, 200),
        );
      } else if (!cadResult.ok) {
        console.warn(
          "[createProject] cad pipeline incomplete",
          cadResult.error?.slice(0, 400),
        );
      }
    } catch (err) {
      console.warn(
        "[createProject] cad pipeline failed:",
        err instanceof Error ? err.message : String(err),
      );
    }
  } else if (backend === "blender") {
    // Blender: seed empty scene (camera+sun only) so Agent builds from blank.
    try {
      const built = await runBlenderCaseBuild({ caseDir: caseFull });
      if (!built.ok) {
        console.warn(
          "[createProject] blender empty-scene seed failed",
          built.exitCode,
          built.stderr.slice(0, 400),
        );
      }
    } catch (err) {
      console.warn(
        "[createProject] blender not run:",
        err instanceof Error ? err.message : String(err),
      );
    }
  }

  const found = listCases(root, user).find((c) => c.name === name);
  if (!found) throw new Error(`创建后未找到项目: ${name}`);
  return found;
}

/** 更新主参考图；若带辅图则整体替换 references/* */
export async function updateProjectReference(params: {
  root?: string;
  userId: string;
  name: string;
  referenceAbsPath: string;
  primaryViewpoint?: string;
  extraReferences?: Array<{ absPath: string; viewpoint?: string }>;
  extraReferenceAbsPaths?: string[];
}): Promise<CaseSummary> {
  const root = requireRoot(params.root);
  const user = assertUserId(params.userId);
  const name = assertCaseName(params.name);
  const dest = caseDir(root, name, user);
  if (!fs.existsSync(dest)) throw new Error(`项目不存在: ${name}`);
  if (!fs.existsSync(params.referenceAbsPath)) {
    throw new Error("参考图文件不存在");
  }
  const cli = await runCli({
    root,
    script: "scripts/init_workspace.py",
    args: [name, "--user", user, "--update-reference", params.referenceAbsPath],
    timeoutMs: 60_000,
  });
  const exit = Number(cli.match(/^exit=(-?\d+)/m)?.[1] ?? 1);
  if (exit !== 0) {
    throw new Error(`更新参考图失败 (exit=${exit}): ${cli.slice(0, 1500)}`);
  }
  if (!ensureReferenceRealPng(root, dest)) {
    throw new Error(
      "更新后 reference.png 仍不是真正的 PNG（需要 Pillow 转码，或请上传 PNG）。",
    );
  }
  const primaryVp = (params.primaryViewpoint || "iso").trim() || "iso";
  const extras =
    params.extraReferences ??
    (params.extraReferenceAbsPaths ?? []).map((absPath) => ({ absPath }));
  writeSecondaryReferences(
    dest,
    extras.filter((e) => fs.existsSync(e.absPath)),
    primaryVp,
  );
  const found = listCases(root, user).find((c) => c.name === name);
  if (!found) throw new Error(`更新后未找到项目: ${name}`);
  return found;
}

function emptyDirContents(dir: string): string[] {
  const removed: string[] = [];
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) return removed;
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name);
    try {
      fs.rmSync(full, { recursive: true, force: true });
      removed.push(name);
    } catch {
      /* ignore locked files */
    }
  }
  return removed;
}

/**
 * Restore a case to “just created / before Start AI modeling”:
 * keep reference + backend/mode metadata; wipe modeling outputs; reseed scripts.
 */
export async function resetModelingProgress(params: {
  root?: string;
  userId: string;
  name: string;
}): Promise<{
  case: string;
  backend: ModelingBackend;
  cleared: string[];
  previewUrl: string;
  stubBuildOk: boolean | null;
}> {
  const root = requireRoot(params.root);
  const user = assertUserId(params.userId);
  const name = assertCaseName(params.name);
  const dir = caseDir(root, name, user);
  if (!fs.existsSync(dir)) throw new Error(`项目不存在: ${name}`);

  const backend = readModelingBackendFromDir(dir);
  const cleared: string[] = [];
  const mark = (label: string) => {
    cleared.push(label);
  };

  for (const sub of ["exports", "renders", "assets"]) {
    const gone = emptyDirContents(path.join(dir, sub));
    if (gone.length) mark(`${sub}/ (${gone.length})`);
  }

  const paint = path.join(dir, "paint_facade_free.py");
  if (fs.existsSync(paint)) {
    fs.unlinkSync(paint);
    mark("paint_facade_free.py");
  }

  const keepReviews = new Set([
    "modeling-backend.json",
    "project-kind.json",
    "workflow-mode.json",
    "camera-lock.json",
    "campus-units.json",
  ]);
  const reviews = path.join(dir, "reviews");
  if (fs.existsSync(reviews)) {
    for (const f of fs.readdirSync(reviews)) {
      if (keepReviews.has(f)) continue;
      try {
        fs.rmSync(path.join(reviews, f), { recursive: true, force: true });
        mark(`reviews/${f}`);
      } catch {
        /* ignore */
      }
    }
  }

  const thumbs = path.join(dir, ".thumbs");
  if (fs.existsSync(thumbs)) {
    for (const f of fs.readdirSync(thumbs)) {
      if (/^reference/i.test(f)) continue;
      try {
        fs.rmSync(path.join(thumbs, f), { force: true });
        mark(`.thumbs/${f}`);
      } catch {
        /* ignore */
      }
    }
  }

  // Drop root pipeline/task status so UI shows pre-modeling again.
  for (const f of ["pipeline-status.json", "task-status.json"]) {
    const full = path.join(dir, f);
    if (fs.existsSync(full)) {
      try {
        fs.unlinkSync(full);
        mark(f);
      } catch {
        /* ignore */
      }
    }
  }

  const previewTmpl = path.join(root, "templates", "preview");
  const blenderTmpl = path.join(root, "templates", "blender");

  const copyIf = (src: string, dst: string, label: string) => {
    if (!fs.existsSync(src)) return;
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
    mark(`restore:${label}`);
  };

  copyIf(
    path.join(previewTmpl, "pipeline-status.json"),
    path.join(dir, "pipeline-status.json"),
    "pipeline-status.json",
  );
  copyIf(
    path.join(previewTmpl, "task-status.json"),
    path.join(dir, "task-status.json"),
    "task-status.json",
  );
  copyIf(
    path.join(previewTmpl, "src", "createThingModel.js"),
    path.join(dir, "src", "createThingModel.js"),
    "createThingModel.js",
  );

  if (backend === "blender") {
    fs.mkdirSync(path.join(dir, "scripts"), { recursive: true });
    fs.mkdirSync(path.join(dir, "exports"), { recursive: true });
    copyIf(
      path.join(blenderTmpl, "build_scene.py"),
      path.join(dir, "scripts", "build_scene.py"),
      "scripts/build_scene.py",
    );
    copyIf(
      path.join(blenderTmpl, "geom_ops.py"),
      path.join(dir, "scripts", "geom_ops.py"),
      "scripts/geom_ops.py",
    );
    copyIf(
      path.join(blenderTmpl, "preview-glb.html"),
      path.join(dir, "preview-glb.html"),
      "preview-glb.html",
    );
  }

  let stubBuildOk: boolean | null = null;
  if (backend === "blender") {
    try {
      const built = await runBlenderCaseBuild({ caseDir: dir });
      stubBuildOk = built.ok;
      if (built.ok) mark("stub-build");
    } catch {
      stubBuildOk = false;
    }
  }

  const previewUrl =
    backend === "blender"
      ? blenderPreviewRelUrl(user, name)
      : publicCasePreviewUrl(name, "blockout", user);

  return {
    case: name,
    backend,
    cleared,
    previewUrl,
    stubBuildOk,
  };
}

export function deleteProject(params: {
  root?: string;
  userId: string;
  name: string;
}): { deleted: string; path: string } {
  const root = requireRoot(params.root);
  const user = assertUserId(params.userId);
  const name = assertCaseName(params.name);
  const dest = caseDir(root, name, user);
  if (!fs.existsSync(dest)) throw new Error(`项目不存在: ${name}`);

  // Rename out of the live case tree first. Prefer a trash dir on the same
  // volume (Windows cannot rename across drives). Purge via detached process
  // so Next's watcher / AV never sees a long sync rm on the request thread.
  const trashRoot = path.join(root, "workspace", ".trash");
  fs.mkdirSync(trashRoot, { recursive: true });
  const trash = path.join(
    trashRoot,
    `${user}__${name.replace(/[^\w\u4e00-\u9fff.-]+/g, "_")}__${Date.now()}`,
  );
  try {
    fs.renameSync(dest, trash);
  } catch (err) {
    try {
      fs.rmSync(dest, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      return { deleted: name, path: workspaceCaseRel(user, name) };
    } catch (err2) {
      throw new Error(
        `删除失败: ${err2 instanceof Error ? err2.message : String(err2)}` +
          `（rename: ${err instanceof Error ? err.message : String(err)}）`,
      );
    }
  }

  setImmediate(() => {
    try {
      if (process.platform === "win32") {
        spawn("cmd", ["/c", "rd", "/s", "/q", trash], {
          detached: true,
          stdio: "ignore",
          windowsHide: true,
        }).unref();
      } else {
        spawn("rm", ["-rf", trash], { detached: true, stdio: "ignore" }).unref();
      }
    } catch {
      try {
        fs.rmSync(trash, { recursive: true, force: true });
      } catch {
        /* leave trash for later */
      }
    }
  });

  return { deleted: name, path: workspaceCaseRel(user, name) };
}

/** Sample recent activity without full-tree walk (cheap TTL check). */
function caseLastActivityMs(casePath: string): number {
  let latest = 0;
  try {
    latest = Math.max(latest, fs.statSync(casePath).mtimeMs);
  } catch {
    return 0;
  }
  const sampleRels = [
    "reference.png",
    "pipeline-status.json",
    "task-status.json",
    "reviews",
    "renders",
    "exports",
    "scripts",
    "src",
  ];
  for (const rel of sampleRels) {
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

export type PurgeExpiredCasesResult = {
  ttlDays: number;
  scanned: number;
  deleted: string[];
  skippedActive: string[];
  errors: string[];
  trashPurged: number;
};

/**
 * Delete workspace cases idle longer than ttlDays (default 3).
 * Skips names listed in protectCaseNames (e.g. currently open / modeling).
 * Also drains workspace/.trash older than 1 day.
 */
export function purgeExpiredCases(params?: {
  root?: string;
  ttlDays?: number;
  /** Case folder names that must not be deleted this pass */
  protectCaseNames?: Iterable<string>;
  nowMs?: number;
}): PurgeExpiredCasesResult {
  const ttlDays = Math.max(
    1,
    Number(
      params?.ttlDays ??
        process.env.CASE_TTL_DAYS ??
        3,
    ) || 3,
  );
  const now = params?.nowMs ?? Date.now();
  const cutoff = now - ttlDays * 24 * 60 * 60_000;
  const protect = new Set(
    [...(params?.protectCaseNames || [])]
      .map((s) => String(s || "").trim())
      .filter(Boolean),
  );
  const result: PurgeExpiredCasesResult = {
    ttlDays,
    scanned: 0,
    deleted: [],
    skippedActive: [],
    errors: [],
    trashPurged: 0,
  };

  let root: string;
  try {
    root = requireRoot(params?.root);
  } catch (err) {
    result.errors.push(err instanceof Error ? err.message : String(err));
    return result;
  }

  const wsRoot = path.join(root, "workspace");
  if (!fs.existsSync(wsRoot)) return result;

  // Purge stale trash first (best-effort).
  const trashRoot = path.join(wsRoot, ".trash");
  const trashCutoff = now - 24 * 60 * 60_000;
  if (fs.existsSync(trashRoot)) {
    for (const name of fs.readdirSync(trashRoot)) {
      const full = path.join(trashRoot, name);
      try {
        const st = fs.statSync(full);
        if (st.mtimeMs > trashCutoff) continue;
        fs.rmSync(full, { recursive: true, force: true, maxRetries: 3 });
        result.trashPurged += 1;
      } catch {
        /* leave for next pass */
      }
    }
  }

  for (const ent of fs.readdirSync(wsRoot, { withFileTypes: true })) {
    if (!ent.isDirectory()) continue;
    if (ent.name.startsWith(".")) continue; // .trash etc.
    const userDir = path.join(wsRoot, ent.name);
    let caseNames: string[] = [];
    try {
      caseNames = fs
        .readdirSync(userDir, { withFileTypes: true })
        .filter(
          (d) =>
            d.isDirectory() &&
            !d.name.startsWith(".") &&
            !d.name.includes(".__trash_"),
        )
        .map((d) => d.name);
    } catch (err) {
      result.errors.push(
        `${ent.name}: ${err instanceof Error ? err.message : String(err)}`,
      );
      continue;
    }

    for (const caseName of caseNames) {
      result.scanned += 1;
      if (protect.has(caseName)) {
        result.skippedActive.push(`${ent.name}/${caseName}`);
        continue;
      }
      const casePath = path.join(userDir, caseName);
      const activity = caseLastActivityMs(casePath);
      if (!activity || activity > cutoff) continue;
      try {
        deleteProject({ root, userId: ent.name, name: caseName });
        result.deleted.push(`${ent.name}/${caseName}`);
      } catch (err) {
        result.errors.push(
          `${ent.name}/${caseName}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
  }

  return result;
}

export function getContinueBundle(
  rootInput: string | undefined,
  caseName: string,
  userId: string,
) {
  const root = requireRoot(rootInput);
  const user = assertUserId(userId);
  const dir = caseDir(root, caseName, user);
  if (!fs.existsSync(dir)) {
    throw new Error(`case 不存在: ${caseName}`);
  }

  const readIf = (rel: string) => {
    const full = path.join(dir, rel);
    if (!fs.existsSync(full)) return null;
    return fs.readFileSync(full, "utf8");
  };

  const agentContinue = readIf("AGENT_CONTINUE.md");
  const handoffRaw = readIf("reviews/editor-handoff.json");
  const runReqRaw = readIf("reviews/agent-run-request.json");

  let handoff: unknown = null;
  let runRequest: unknown = null;
  try {
    handoff = handoffRaw ? JSON.parse(handoffRaw) : null;
  } catch {
    handoff = { raw: handoffRaw };
  }
  try {
    runRequest = runReqRaw ? JSON.parse(runReqRaw) : null;
  } catch {
    runRequest = { raw: runReqRaw };
  }

  const promptFromRequest =
    runRequest &&
    typeof runRequest === "object" &&
    runRequest !== null &&
    "prompt" in runRequest &&
    typeof (runRequest as { prompt: unknown }).prompt === "string"
      ? (runRequest as { prompt: string }).prompt
      : null;

  const caseDirPath = caseDir(root, caseName, user);
  const blockoutStrat = blockoutStrategyCopy(caseDirPath);
  const userModelingPromptBlock =
    formatUserModelingPromptForAgent(caseDirPath);
  const withUserModelingPrompt = (text: string): string => {
    if (!userModelingPromptBlock) return text;
    if (text.includes("【用户建模提示词】")) return text;
    return `${text}\n\n${userModelingPromptBlock}`;
  };
  const fallbackPrompt = withUserModelingPrompt(
    [
      `请继续 img2thingjs case：${workspaceCaseRel(user, caseName)}`,
      "若本轮尚未 load_skill(img2thingjs) 可加载一次；已加载过禁止重复。强制催写时禁止再 load_skill。",
      modelingDetailContinueBlock(caseDirPath),
      pipelineStagesContinueBlock(caseDirPath),
      `纯 AI 体块：${blockoutStrat.rule}`,
      "对称 wingH/wingW 仅当参考真是左右镜像。若 likeness 未过：按 cmp 改几何后重新 capture；禁止写 handoff。",
      "体块硬门禁=Orthographic 相机锁 + 几何规则（有效主体盒/非 stub/多视角进深）；剪影 likeness 仅软提示，不硬拦。",
      "若 factory 仍是 stub/弱体块：按参考补真实盒子；盒数≤4 不硬拦。boot 崩溃（TDZ/错误 API）须先修好。",
      "若 blockoutTodo：先 setProjectionType('Orthographic') 锁 REF_CAM，再改盒子；禁止透视下拧 H/W/D。",
      "若存在 editor-handoff 且体块已过：外包络 AABB 冻结；壳内 mass 拆分必须对照参考图。",
      "体块门禁一过（blockoutTodo=false）：禁止停在 read/inspect；立刻 write SCULPT_PASS=structural-pass + mass-*。",
      "结构=对照参考图做可见凹/凸：凹=真有退进/架空虚空；凸=出挑/外框贴 EXT 前皮/压檐/雨棚。禁止只把 blockout 改名 mass-*；禁止只凹不凸；禁止把参考里该凸的部位整段 inset 成凹。凹凸比例永不硬拦。",
      "密窗格、深色外框涂料感、层间线 → form 薄板 + material 贴图，不要在结构档假装做完。",
      "禁止发明参考图没有的大退台冠部。",
      "严格执行 AGENT_CONTINUE.md 与 canonical SKILL 硬规则。",
    ].join("\n"),
  );

  const backend = readModelingBackendFromDir(caseDirPath);
  const kindOnDisk = readProjectKindFromDir(caseDirPath);
  if (backend === "blender" && kindOnDisk === "cad") {
    const cadPrompt = withUserModelingPrompt(
      [
        `请继续 CAD 案：${workspaceCaseRel(user, caseName)}`,
        "projectKind=cad；【cad2blender P1】单户外立面：解析聚类 → LLM 语义 → mass-unit。",
        "必须 load_skill(cad2blender)；禁止 img2blender / 全图挤所有墙线交差。",
        "顺序：run_cad2blender_pipeline → derive_cad_semantics → continue_cad2blender_case → inspect_cad2blender_case。",
        "真源：cad-manifest + cad-clusters；语义：cad-semantics；平面尺寸不得改 CAD bbox。",
        "缺 CAD 文件时提示重传 DXF/DWG。",
      ].join("\n"),
    );
    const cadPreview = blenderPreviewRelUrl(user, caseName, { mode: "glb" });
    return {
      case: caseName,
      root,
      modelingBackend: "blender",
      projectKind: "cad" as const,
      equipmentMode: false,
      editorPreviewUrl: cadPreview,
      previewPass: "cad",
      hasHandoff: Boolean(handoffRaw),
      agentContinue,
      handoff,
      runRequest,
      continuePrompt: withUserModelingPrompt(
        promptFromRequest || agentContinue || cadPrompt,
      ),
      inspect: {
        needsStructuralWork: false,
        formTodo: false,
        materialTodo: false,
        hasMassDecomposition: false,
        thingConstructorCount: 0,
        previewPass: "cad",
        previewUrl: cadPreview,
        blockoutWeak: false,
        blockoutLikenessOk: true,
        blockoutLikenessRequired: false,
        blockoutLikenessReasons: [] as string[],
        blockoutLikenessFixHints: [] as string[],
        needsStructuralPartsManifest: false,
        cadMode: true,
      },
    };
  }
  if (backend === "blender") {
    const bi = inspectBlenderCase({
      caseDir: caseDirPath,
      userId: user,
      caseName,
    });
    const equipment = isEquipmentCase(caseDirPath);
    const eqFamily = equipment
      ? readEquipmentFamilyFromDir(caseDirPath)
      : null;
    const eqParts = equipment ? readEquipmentPartsFromDir(caseDirPath) : null;
    const hasEqParts =
      Boolean(eqParts) &&
      ((eqParts?.primaryList.length || 0) > 0 ||
        (eqParts?.midList.length || 0) > 0);
    const blenderPrompt = withUserModelingPrompt(
      (equipment
        ? [
            `请继续 Blender 设备案：${workspaceCaseRel(user, caseName)}`,
            equipmentContinuePromptBlock(caseName, eqFamily),
            modelingDetailContinueBlock(caseDirPath),
            pipelineStagesContinueBlock(caseDirPath),
            "写入：write_img2blender_scene → scripts/build_scene.py。",
            hasEqParts
              ? `零件清单已有（${EQUIPMENT_PARTS_REL}）。`
              : `主体过关后 derive_img2equipment_parts → ${EQUIPMENT_PARTS_REL}。`,
            bi.hint,
            "禁止跳档；禁止周边管廊/脚手架/钢梁；禁止内部叶轮/剖视；禁止建筑 facade/floor。",
          ]
        : [
            `请继续 Blender case：${workspaceCaseRel(user, caseName)}`,
            "建模后端=Blender CLI（不是 ThingJS）。禁止写 createThingModel.js / 禁止 run_img2thingjs_cli / capture。",
            "必须 load_skill(img2blender)；禁止 load_skill(img2thingjs)。",
            modelingDetailContinueBlock(caseDirPath),
            pipelineStagesContinueBlock(caseDirPath),
            "启用阶段按上列执行（体块须过 blender-blockout-likeness）；未启用档跳过。",
            "写入：write_img2blender_scene → scripts/build_scene.py。写后自动 CLI + 剪影评分；对照 renders/cmp-blockout.png。",
            `体块策略：${blockoutStrat.rule}`,
            Array.isArray(bi.evidenceElevations) && bi.evidenceElevations.length
              ? `证据面: ${bi.evidenceElevations.join("+")}`
              : "证据面: 单图（仅对齐视口）",
            bi.blockoutMultiViewOk === false
              ? `多视角体块未过: ${(bi.blockoutMultiViewIssues || []).slice(0, 2).join("；") || "须按侧立面定进深"}`
              : "",
            bi.blockoutTodo ? blockoutStrat.failNudge : "",
            Array.isArray(bi.missingEvidenceElevations) &&
              bi.missingEvidenceElevations.length
              ? `缺向: ${bi.missingEvidenceElevations.join(",")} — 立刻按对应视角图补开洞/窗套`
              : "",
            bi.hint,
            bi.blockoutTodo && bi.blockoutLikenessFixHints?.length
              ? `fixHints: ${bi.blockoutLikenessFixHints.slice(0, 3).join("；")}`
              : "",
            blockoutStrat.multiView
              ? "结构/造型：按视角图完成各向细节；材质分面覆盖各证据视角；禁止墙面 facade 贴纸。"
              : "结构/造型：单图看不见的立面按同风格补全；禁止墙面 facade 贴纸。",
            blockoutStrat.multiView
              ? "禁止跳档；体块未结合多视角不得进 structural。"
              : "禁止跳档；体块剪影（主体个数+高宽比）未过不得进 structural。",
          ]
      )
        .filter(Boolean)
        .join("\n"),
    );
    return {
      case: caseName,
      root,
      modelingBackend: "blender",
      projectKind: equipment ? "equipment" : readProjectKindFromDir(caseDirPath),
      equipmentMode: equipment,
      editorPreviewUrl: bi.previewUrl,
      previewPass: bi.previewPass,
      hasHandoff: Boolean(handoffRaw),
      agentContinue,
      handoff,
      runRequest,
      continuePrompt: withUserModelingPrompt(
        promptFromRequest || agentContinue || blenderPrompt,
      ),
      inspect: {
        ...bi,
        // Compat fields for ChatApp / agent forced-advance
        blockoutWeak: bi.isStub || bi.emptyScene,
        blockoutLikenessOk: bi.blockoutLikenessOk,
        blockoutLikenessRequired: true,
        blockoutLikenessReasons: bi.blockoutLikenessReasons,
        blockoutLikenessFixHints:
          bi.blockoutLikenessFixHints.length > 0
            ? bi.blockoutLikenessFixHints
            : [bi.hint],
        needsStructuralPartsManifest: equipment
          ? !hasEqParts && !bi.blockoutTodo
          : !bi.hasStructuralPartsManifest && !bi.blockoutTodo,
        hasEquipmentPartsManifest: equipment ? hasEqParts : undefined,
        equipmentPartsPath: equipment ? EQUIPMENT_PARTS_REL : undefined,
        previewUrl: bi.previewUrl,
        thingConstructorCount: bi.objectNames.length,
        hasMassDecomposition: equipment
          ? bi.objectNames.some((n) => /^mass-/i.test(n))
          : bi.hasTower && bi.hasPodium,
      },
    };
  }

  // Preview pass follows factory gates — never hardcode material-pass on handoff continue.
  const inspect = inspectFactory(root, caseName, user);
  const previewPass = inspect.previewPass || "structural-pass";

  return {
    case: caseName,
    root,
    modelingBackend: "thingjs",
    editorPreviewUrl: publicCasePreviewUrl(caseName, previewPass, user),
    previewPass,
    hasHandoff: Boolean(handoffRaw),
    agentContinue,
    handoff,
    runRequest,
    continuePrompt: withUserModelingPrompt(
      promptFromRequest || agentContinue || fallbackPrompt,
    ),
    inspect,
  };
}

const CLI_ALLOW: RegExp[] = [
  /^scripts\/[\w.-]+\.py$/,
  /^forge\/[\w./-]+\.py$/,
  /^workspace\/(admin|test|opc|opc-u-[a-f0-9]{12})\/[a-zA-Z0-9._-]+\/(intake|toolkit)\/capture_preview\.py$/,
  // Material free-paint (case-local); neighbor-case runs blocked in tools.ts.
  /^workspace\/(admin|test|opc|opc-u-[a-f0-9]{12})\/[a-zA-Z0-9._-]+\/paint_facade_free\.py$/,
];

export function assertAllowedCli(scriptRel: string): string {
  const normalized = scriptRel.replace(/\\/g, "/").replace(/^\.\//, "");
  if (!CLI_ALLOW.some((re) => re.test(normalized))) {
    throw new Error(
      `脚本不在白名单: ${normalized}。允许 scripts/*.py、forge/**/*.py、workspace/<user>/<case>/paint_facade_free.py、workspace/<user>/<case>/(intake|toolkit)/capture_preview.py`,
    );
  }
  return normalized;
}

/** Ensure case has capture_preview.py (prefer intake/, mirror template if missing). */
export function ensureCaptureScript(
  root: string,
  caseName: string,
  userId: string,
): string | null {
  const user = assertUserId(userId);
  const dir = caseDir(root, caseName, user);
  const intakeRel = `${workspaceCaseRel(user, caseName)}/intake/capture_preview.py`;
  const toolkitRel = `${workspaceCaseRel(user, caseName)}/toolkit/capture_preview.py`;
  const intakeFull = path.join(dir, "intake", "capture_preview.py");
  const toolkitFull = path.join(dir, "toolkit", "capture_preview.py");
  const template = path.join(
    root,
    "templates",
    "preview",
    "intake",
    "capture_preview.py",
  );

  if (fs.existsSync(template)) {
    // Always refresh from template so chdir/path bugs stay fixed across old cases.
    fs.mkdirSync(path.dirname(intakeFull), { recursive: true });
    fs.copyFileSync(template, intakeFull);
    return intakeRel;
  }
  if (fs.existsSync(intakeFull)) return intakeRel;
  if (fs.existsSync(toolkitFull)) return toolkitRel;
  return null;
}

export const BLOCKOUT_LIKENESS_REL = "reviews/blockout-likeness.json";

export type BlockoutLikenessReport = {
  ok: boolean;
  fidelity?: number;
  objectness?: number | null;
  aspectRatioDelta?: number;
  edgeOverlap?: number;
  silhouetteScore?: number;
  divineVerdict?: string;
  gateMode?: string;
  /** objectness+aspect+scale already pass — score may relax edge/Divine. */
  coreFamilyOk?: boolean;
  reasons?: string[];
  fixHints?: string[];
  notes?: string[];
  hint?: string;
  scoredAt?: string;
  render?: string;
  reference?: string;
};

/**
 * Silhouette likeness hard-gate (cmp objectness/edge).
 * Off by default: blockout pass uses Orthographic camera lock + geometry rules instead.
 * Likeness may still be scored as soft tips.
 */
export const BLOCKOUT_SILHOUETTE_HARD_GATE = false;

/** Pure-AI mode historically required likeness before handoff. Hybrid editor owns blockout. */
export function requiresBlockoutLikenessGate(
  rootInput: string | undefined,
  caseName: string,
  userId: string,
): boolean {
  if (!BLOCKOUT_SILHOUETTE_HARD_GATE) return false;
  const mode = readWorkflowMode(rootInput, caseName, userId);
  if (mode?.mode === "hybrid") return false;
  if (mode?.mode === "ai") return true;
  // Mode unset: still gate if handoff claims AI source / no editor authority.
  const root = requireRoot(rootInput);
  const user = assertUserId(userId);
  const handoffPath = path.join(
    caseDir(root, caseName, user),
    "reviews",
    "editor-handoff.json",
  );
  if (!fs.existsSync(handoffPath)) return true;
  try {
    const hj = JSON.parse(fs.readFileSync(handoffPath, "utf8")) as Record<
      string,
      unknown
    >;
    if (hj.massingAuthority === "editor-handoff") return false;
    if (hj.source === "ai" || hj.massingAuthority === "ai") return true;
  } catch {
    /* ignore */
  }
  return true;
}

export function readBlockoutLikeness(
  rootInput: string | undefined,
  caseName: string,
  userId: string,
  factoryMtimeMs?: number | null,
): {
  ok: boolean;
  reasons: string[];
  path: string | null;
  report: BlockoutLikenessReport | null;
} {
  const root = requireRoot(rootInput);
  const user = assertUserId(userId);
  const dir = caseDir(root, caseName, user);
  const full = path.join(dir, ...BLOCKOUT_LIKENESS_REL.split("/"));
  if (!fs.existsSync(full)) {
    return {
      ok: false,
      reasons: ["缺少 reviews/blockout-likeness.json（须先 capture blockout 对照参考评分）"],
      path: null,
      report: null,
    };
  }
  try {
    const report = JSON.parse(
      fs.readFileSync(full, "utf8"),
    ) as BlockoutLikenessReport;
    const scoreMtime = fs.statSync(full).mtimeMs;
    if (
      factoryMtimeMs != null &&
      Number.isFinite(factoryMtimeMs) &&
      scoreMtime + 50 < factoryMtimeMs
    ) {
      return {
        ok: false,
        reasons: [
          "blockout-likeness 早于 factory（改体块后须重新 capture blockout 再评分）",
        ],
        path: BLOCKOUT_LIKENESS_REL,
        report,
      };
    }
    const reasons = Array.isArray(report.reasons)
      ? report.reasons.map(String)
      : [];
    return {
      ok: Boolean(report.ok),
      reasons: report.ok
        ? []
        : reasons.length
          ? reasons
          : ["capture 对照参考不像（blockout-likeness ok=false）"],
      path: BLOCKOUT_LIKENESS_REL,
      report,
    };
  } catch {
    return {
      ok: false,
      reasons: ["blockout-likeness.json 无法解析"],
      path: BLOCKOUT_LIKENESS_REL,
      report: null,
    };
  }
}

/**
 * Score renders/<pass>.png (prefer blockout) vs reference.png → reviews/blockout-likeness.json.
 */
export async function scoreBlockoutLikeness(params: {
  root?: string;
  userId: string;
  caseName: string;
  renderPassId?: string;
}): Promise<BlockoutLikenessReport & { path: string; captureReport: string }> {
  const root = requireRoot(params.root);
  const user = assertUserId(params.userId);
  const caseName = params.caseName;
  const dir = caseDir(root, caseName, user);
  const passId = "blockout";
  if (params.renderPassId && params.renderPassId !== "blockout") {
    const fail: BlockoutLikenessReport = {
      ok: false,
      reasons: [
        `拒绝用 renders/${params.renderPassId}.png 做体块评分（必须 capture blockout）`,
      ],
      hint: "先 capture_img2thingjs_preview(pass=blockout) 再评分",
    };
    return {
      ...fail,
      path: BLOCKOUT_LIKENESS_REL,
      captureReport: `refuse non-blockout renderPassId=${params.renderPassId}`,
    };
  }
  const refRel = `${workspaceCaseRel(user, caseName)}/reference.png`;
  const refFull = path.join(dir, "reference.png");
  const renderRel = `${workspaceCaseRel(user, caseName)}/renders/${passId}.png`;
  const renderFull = path.join(root, ...renderRel.split("/"));
  const outRel = `${workspaceCaseRel(user, caseName)}/${BLOCKOUT_LIKENESS_REL}`;
  const outFull = path.join(dir, ...BLOCKOUT_LIKENESS_REL.split("/"));

  if (!fs.existsSync(refFull)) {
    const fail: BlockoutLikenessReport = {
      ok: false,
      reasons: ["缺少 reference.png，无法对照评分"],
      hint: "上传参考图后再 capture blockout",
    };
    fs.mkdirSync(path.dirname(outFull), { recursive: true });
    fs.writeFileSync(outFull, JSON.stringify(fail, null, 2), "utf8");
    return { ...fail, path: BLOCKOUT_LIKENESS_REL, captureReport: "no reference" };
  }
  if (!ensureReferenceRealPng(root, dir)) {
    const fail: BlockoutLikenessReport = {
      ok: false,
      reasons: [
        "reference.png 不是真正的 PNG（常见：JPEG 改后缀）。已尝试转码失败，请重传参考图或安装 Pillow 后「换参考图」。",
      ],
      hint: "桌面客户端需内嵌 Pillow；网页端请用本机已装 Pillow 的 Python",
    };
    fs.mkdirSync(path.dirname(outFull), { recursive: true });
    fs.writeFileSync(outFull, JSON.stringify(fail, null, 2), "utf8");
    return {
      ...fail,
      path: BLOCKOUT_LIKENESS_REL,
      captureReport: "reference.png not real PNG",
    };
  }
  if (!fs.existsSync(renderFull) || fs.statSync(renderFull).size <= 1_024) {
    const fail: BlockoutLikenessReport = {
      ok: false,
      reasons: [`缺少有效 renders/${passId}.png，须先 capture`],
      hint: "先 Playwright capture blockout，再评分",
    };
    fs.mkdirSync(path.dirname(outFull), { recursive: true });
    fs.writeFileSync(outFull, JSON.stringify(fail, null, 2), "utf8");
    return { ...fail, path: BLOCKOUT_LIKENESS_REL, captureReport: "no render" };
  }

  let captureReport = "";
  try {
    captureReport = await runCli({
      root,
      script: "forge/stage4_review/score_blockout_likeness.py",
      args: [
        "--reference",
        refRel,
        "--render",
        renderRel,
        "--out",
        outRel,
      ],
      timeoutMs: 120_000,
    });
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    const isTimeout = /CLI 超时|ETIMEDOUT|timeout/i.test(errMsg);
    const fail: BlockoutLikenessReport = {
      ok: false,
      reasons: [
        (
          isTimeout
            ? `评分脚本失败(基础设施超时，非体块几何判负): ${errMsg}`
            : `评分脚本失败: ${errMsg}`
        ).slice(0, 500),
      ],
      hint: isTimeout
        ? "评分基建超时（常见于超大 reference.png）。勿改 factory 空转 capture；修好 score_blockout_likeness / 降采样后再评。"
        : "检查 forge/stage4_review/score_blockout_likeness.py / divine_eye",
    };
    fs.mkdirSync(path.dirname(outFull), { recursive: true });
    fs.writeFileSync(outFull, JSON.stringify(fail, null, 2), "utf8");
    return {
      ...fail,
      path: BLOCKOUT_LIKENESS_REL,
      captureReport: String(err),
    };
  }

  const read = readBlockoutLikeness(root, caseName, user, null);
  return {
    ok: read.ok,
    reasons: read.reasons,
    fidelity: read.report?.fidelity,
    objectness: read.report?.objectness,
    aspectRatioDelta: read.report?.aspectRatioDelta,
    hint: read.report?.hint,
    scoredAt: read.report?.scoredAt,
    path: BLOCKOUT_LIKENESS_REL,
    captureReport: captureReport.slice(0, 2000),
  };
}

/**
 * Playwright capture of preview.html → renders/<pass>.png, then optional cmp sheet.
 * captureOk requires render file newer than factory (when factory exists).
 * For blockout (or when likeness gate applies), also scores vs reference.
 */
export async function captureCasePreview(params: {
  root?: string;
  userId: string;
  caseName: string;
  passId: string;
  factoryMtimeMs?: number | null;
  /** Force blockout likeness score even if passId is not blockout. */
  scoreBlockout?: boolean;
}): Promise<{
  captureOk: boolean;
  capturePass: string;
  capturePath: string | null;
  cmpPath: string | null;
  captureReport: string;
  blockoutLikenessOk?: boolean;
  blockoutLikenessReasons?: string[];
}> {
  const root = requireRoot(params.root);
  const user = assertUserId(params.userId);
  const caseName = params.caseName;
  const passId = params.passId || "structural-pass";
  const scriptRel = ensureCaptureScript(root, caseName, user);
  if (!scriptRel) {
    return {
      captureOk: false,
      capturePass: passId,
      capturePath: null,
      cmpPath: null,
      captureReport:
        "缺少 capture_preview.py（templates/preview/intake 也不存在）",
    };
  }

  const renderRel = `${workspaceCaseRel(user, caseName)}/renders/${passId}.png`;
  const renderFull = path.join(root, ...renderRel.split("/"));
  const caseFull = caseDir(root, caseName, user);
  const refFull = path.join(caseFull, "reference.png");
  const cmpRel = `${workspaceCaseRel(user, caseName)}/renders/cmp-${passId}.png`;
  const cmpFull = path.join(root, ...cmpRel.split("/"));

  // Absolute paths: capture_preview used to os.chdir for HTTP and race relative --out
  // into nested workspace/<case>/workspace/<case>/renders/.
  const nestedWrong = path.join(
    caseFull,
    "workspace",
    caseName,
    "renders",
    `${passId}.png`,
  );

  let captureReport = "";
  try {
    captureReport = await runCli({
      root,
      script: scriptRel,
      args: [
        "--workspace",
        caseFull,
        "--pass-id",
        passId,
        "--out",
        renderFull,
      ],
      timeoutMs: 180_000,
    });
  } catch (err) {
    return {
      captureOk: false,
      capturePass: passId,
      capturePath: null,
      cmpPath: null,
      captureReport: `capture 失败: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  if (!fs.existsSync(renderFull) && fs.existsSync(nestedWrong)) {
    fs.mkdirSync(path.dirname(renderFull), { recursive: true });
    fs.copyFileSync(nestedWrong, renderFull);
    captureReport += `\nrecovered nested mis-write → ${renderRel}`;
  }

  if (!fs.existsSync(renderFull)) {
    return {
      captureOk: false,
      capturePass: passId,
      capturePath: null,
      cmpPath: null,
      captureReport: `capture 未产出文件: ${renderRel}\n${captureReport.slice(0, 1500)}`,
    };
  }

  const renderMtime = fs.statSync(renderFull).mtimeMs;
  const factoryMtime = params.factoryMtimeMs ?? null;
  const freshEnough =
    factoryMtime == null || renderMtime + 50 >= factoryMtime; // allow tiny clock skew
  // Silhouette PNGs on black compress hard; 8KB falsely failed real captures (~6KB).
  const sizeOk = fs.statSync(renderFull).size > 1_024;

  let cmpPath: string | null = null;
  if (fs.existsSync(refFull) && sizeOk) {
    try {
      await runCli({
        root,
        script: "forge/stage4_review/make_comparison_sheet.py",
        args: [
          "--reference",
          `${workspaceCaseRel(user, caseName)}/reference.png`,
          "--render",
          renderRel,
          "--out",
          cmpRel,
        ],
        timeoutMs: 60_000,
      });
      if (fs.existsSync(cmpFull)) cmpPath = cmpRel;
    } catch (err) {
      captureReport += `\ncmp 警告: ${err instanceof Error ? err.message : String(err)}`;
    }
  }

  let blockoutLikenessOk: boolean | undefined;
  let blockoutLikenessReasons: string[] | undefined;
  // NEVER score structural/form captures into blockout-likeness — that falsely unlocks handoff.
  const shouldScore =
    passId === "blockout" &&
    (params.scoreBlockout === true ||
      requiresBlockoutLikenessGate(root, caseName, user));
  if (shouldScore && sizeOk && fs.existsSync(refFull)) {
    try {
      const scored = await scoreBlockoutLikeness({
        root,
        userId: user,
        caseName,
        renderPassId: "blockout",
      });
      blockoutLikenessOk = scored.ok;
      blockoutLikenessReasons = scored.reasons;
      captureReport += `\nblockoutLikeness ok=${scored.ok} reasons=${(scored.reasons || []).slice(0, 3).join("；") || "none"}`;
    } catch (err) {
      blockoutLikenessOk = false;
      blockoutLikenessReasons = [
        `likeness 评分异常: ${err instanceof Error ? err.message : String(err)}`,
      ];
      captureReport += `\nblockoutLikeness error: ${blockoutLikenessReasons[0]}`;
    }
  } else if (
    params.scoreBlockout === true &&
    passId !== "blockout"
  ) {
    captureReport += `\nskip blockoutLikeness: refuse scoring pass=${passId} (must capture blockout)`;
  }

  const captureOk = freshEnough && sizeOk;
  if (!captureOk) {
    captureReport += `\ncaptureOk=false: fresh=${freshEnough} sizeOk=${sizeOk} bytes=${fs.statSync(renderFull).size}`;
  } else {
    captureReport += `\ncaptureOk=true → ${renderRel}${cmpPath ? ` cmp=${cmpPath}` : ""}`;
  }

  // Refresh preview HUD so stale「体块未过」does not linger after likeness passes.
  if (shouldScore) {
    try {
      await syncBlockoutPassTaskStatus({
        root,
        userId: user,
        caseName,
        editorPort: 8787,
      });
    } catch {
      /* non-fatal */
    }
  }

  return {
    captureOk,
    capturePass: passId,
    capturePath: renderRel,
    cmpPath,
    captureReport: captureReport.slice(0, 4000),
    blockoutLikenessOk,
    blockoutLikenessReasons,
  };
}

/** Update task_status.json after blockout capture/score so UI matches gates. */
export async function syncBlockoutPassTaskStatus(params: {
  root?: string;
  userId: string;
  caseName: string;
  editorPort?: number;
}): Promise<void> {
  const root = requireRoot(params.root);
  const user = assertUserId(params.userId);
  const caseName = assertCaseName(params.caseName);
  const inspect = inspectFactory(
    root,
    caseName,
    user,
    params.editorPort ?? 8787,
  );
  const ws = workspaceCaseRel(user, caseName);
  if (inspect.blockoutTodo) {
    await runCli({
      root,
      script: "scripts/write_task_status.py",
      args: [
        "--workspace",
        ws,
        "--pass-id",
        "blockout",
        "--round",
        "1",
        "--state",
        "modifying",
        "--label",
        inspect.factoryBootBroken
          ? `体块未过：factory 无法启动预览 — ${(inspect.factoryBootBrokenReasons || []).slice(0, 1).join("")}`
          : `体块未过：${(inspect.blockoutLikenessReasons || []).slice(0, 1).join("") || "须 Orthographic + 有效几何"}`,
        "--message-kind",
        "action",
        "--message-title",
        "体块门禁",
        "--message",
        "硬门禁=Orthographic 相机 + 几何规则；剪影仅软提示。过关后再 handoff → structural。",
      ],
    });
    return;
  }
  // Never yank form/material back to 「请写 structural」after structure already cleared.
  let passId = "structural-pass";
  let label = "体块已过（相机+几何）→ 请写 structural-pass";
  let title = "下一档：structural-pass";
  let message =
    "blockoutTodo=false。立刻 write SCULPT_PASS=structural-pass + mass-*；禁止再停在体块 inspect。";
  if (inspect.needsStructuralWork) {
    /* keep structural */
  } else if (inspect.formTodo) {
    passId = "form-refinement";
    label = "结构已过 → 请写 form-refinement（facade-* 分面）";
    title = "下一档：form-refinement";
    message =
      "结构门禁已过。立刻 write SCULPT_PASS=form-refinement，建 facade-* 分面薄板；禁止再写 structural / 禁止只贴状态。";
  } else if (inspect.materialTodo) {
    passId = "material-pass";
    label = "造型已过 → 请写 material-pass（paint→assets）";
    title = "下一档：material-pass";
    message =
      "造型门禁已过。立刻 paint_facade_free.py → assets → 挂 facade-*；禁止 reference 直链。";
  } else if (inspect.floorTodo) {
    passId = "material-pass";
    label = "材质已过 → 追加 name:\"floor\" 贴地薄板";
    title = "下一档：floor";
    message =
      '立刻 write 追加 name:"floor"（主楼 W×D，厚≈0.2）；禁止重做结构/造型/贴图。';
  } else {
    passId = "material-pass";
    label = "主流程完成（结构+造型+材质）";
    title = "已完成";
    message = "主流程已完成；硬刷新预览核对。";
  }
  await runCli({
    root,
    script: "scripts/write_task_status.py",
    args: [
      "--workspace",
      ws,
      "--pass-id",
      passId,
      "--round",
      "1",
      "--state",
      "modifying",
      "--label",
      label,
      "--message-kind",
      "action",
      "--message-title",
      title,
      "--message",
      message,
    ],
  });
}

export function assertAiHandoffAllowed(params: {
  root?: string;
  userId: string;
  caseName: string;
  handoffContent: string;
}): void {
  const root = requireRoot(params.root);
  const user = assertUserId(params.userId);
  const name = assertCaseName(params.caseName);
  if (!requiresBlockoutLikenessGate(root, name, user)) return;

  let parsed: Record<string, unknown> = {};
  try {
    parsed = JSON.parse(params.handoffContent) as Record<string, unknown>;
  } catch {
    throw new Error("editor-handoff.json 必须是合法 JSON");
  }

  const skipTo = String(parsed.skipToPass || "");
  const wantsStructural =
    skipTo === "structural-pass" ||
    parsed.massingFrozen === true ||
    parsed.completedPass === "blockout";
  if (!wantsStructural) return;

  const inspect = inspectFactory(root, name, user);
  if (inspect.blockoutTodo) {
    const why = (inspect.blockoutLikenessReasons || []).slice(0, 3).join("；");
    throw new Error(
      `禁止写 handoff：体块未过（相机锁 / 几何规则）。${why || "须 Orthographic + 有效主体盒后再 skipToPass→structural"}。`,
    );
  }
  // Silhouette likeness / box-count soft tips never block handoff when hard gate is off.
}

export async function runCli(params: {
  root?: string;
  script: string;
  args?: string[];
  pythonBin?: string;
  timeoutMs?: number;
}): Promise<string> {
  const root = requireRoot(params.root);
  const scriptRel = assertAllowedCli(params.script);
  const scriptFull = ensureInsideRoot(root, scriptRel);
  if (!fs.existsSync(scriptFull)) {
    throw new Error(`脚本不存在: ${scriptRel}`);
  }

  const python = resolvePythonBin(params.pythonBin);
  const args = [scriptFull, ...(params.args ?? []).map(String)];
  const timeoutMs = params.timeoutMs ?? 120_000;

  return new Promise((resolve, reject) => {
    const child = spawn(python, args, {
      cwd: root,
      windowsHide: true,
      env: process.env,
    });

    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`CLI 超时 (${timeoutMs}ms): ${scriptRel}`));
    }, timeoutMs);

    child.stdout.on("data", (d) => {
      stdout += String(d);
      if (stdout.length > 200_000) stdout = stdout.slice(-200_000);
    });
    child.stderr.on("data", (d) => {
      stderr += String(d);
      if (stderr.length > 100_000) stderr = stderr.slice(-100_000);
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      const report = [
        `exit=${code}`,
        `script=${scriptRel}`,
        "--- stdout ---",
        stdout.trim() || "(empty)",
        "--- stderr ---",
        stderr.trim() || "(empty)",
      ].join("\n");
      if (code !== 0 && code !== null) {
        reject(new Error(`CLI 失败 (exit=${code}): ${scriptRel}\n${report.slice(0, 2500)}`));
        return;
      }
      resolve(report);
    });
  });
}

export function readCanonicalSkill(
  rootInput: string | undefined,
  opts?: { offset?: number; limit?: number },
): string {
  const root = requireRoot(rootInput);
  const full = canonicalSkillPath(root);
  if (!fs.existsSync(full)) {
    throw new Error(`找不到权威 SKILL: ${full}`);
  }
  const text = fs.readFileSync(full, "utf8");
  const offset = Math.max(0, opts?.offset ?? 0);
  const limit = Math.min(Math.max(1, opts?.limit ?? 12_000), 40_000);
  const slice = text.slice(offset, offset + limit);
  return JSON.stringify(
    {
      path: full,
      totalChars: text.length,
      offset,
      limit,
      nextOffset: offset + slice.length < text.length ? offset + slice.length : null,
      content: slice,
    },
    null,
    2,
  );
}

export function getImg2Status(config: {
  root?: string;
  editorPort?: number;
  userId?: string;
}) {
  const configured = Boolean(config.root?.trim());
  let rootExists = false;
  let canonicalExists = false;
  if (configured && config.root) {
    rootExists = fs.existsSync(path.resolve(config.root));
    if (rootExists) {
      canonicalExists = fs.existsSync(canonicalSkillPath(config.root));
    }
  }
  const userId = config.userId ? assertUserId(config.userId) : null;
  return {
    configured,
    root: config.root || null,
    rootExists,
    canonicalExists,
    editorPort: config.editorPort || 8787,
    userId,
    cases:
      configured && rootExists && userId ? listCases(config.root, userId) : [],
  };
}

export type FactoryInspect = {
  case: string;
  factoryPath: string;
  exists: boolean;
  bytes: number;
  mtimeMs: number | null;
  sculptPass: string | null;
  /** Pure-AI stub: 2–4 generic boxes / blockout-* only — silhouette not from reference. */
  blockoutWeak: boolean;
  /** Stay on blockout until silhouette is not a stub (hard gate before structural). */
  blockoutTodo: boolean;
  /** Likeness hard-fail + factory still looks like wrong silhouette family. */
  blockoutFamilyMismatch: boolean;
  blockoutFamilyMismatchReason: string | null;
  /** Factory cannot boot in preview (missing ESM export / wrong API). */
  factoryBootBroken: boolean;
  factoryBootBrokenReasons: string[];
  /** Left/right wing H (or W) differ — soft only; does not block advance/handoff. */
  blockoutWingAsymmetric: boolean;
  blockoutWingAsymmetryReason: string | null;
  /** Non-blocking blockout hints (e.g. optional wing parity). */
  blockoutSoftWarnings: string[];
  /** Non-blocking form hints (sparse mullion / zoning taxonomy). */
  formSoftWarnings: string[];
  /** Pure-AI: capture vs reference likeness scored (reviews/blockout-likeness.json). */
  blockoutLikenessRequired: boolean;
  blockoutLikenessOk: boolean;
  blockoutLikenessReasons: string[];
  blockoutLikenessFixHints: string[];
  blockoutLikenessPath: string | null;
  thingConstructorCount: number;
  structuralTodo: boolean;
  formTodo: boolean;
  materialTodo: boolean;
  /** After material-pass: missing name:'floor' ground slab under the main mass. */
  hasGroundFloor: boolean;
  floorTodo: boolean;
  usesReferenceAsMap: boolean;
  usesDataUrlAsMap: boolean;
  hasCanvasMaps: boolean;
  hasAssetsMaps: boolean;
  assetsMapsOnDisk: boolean;
  /** assets/*.png exist but factory does not hang them yet. */
  assetsPaintedButNotHung: boolean;
  /** Elevations with evidence photos but no matching facade-* panel. */
  missingEvidenceFacades: string[];
  /** Elevations with evidence photos but no hung elevation map. */
  missingEvidenceMaps: string[];
  /** Distinct front/rear/left/right evidence on disk. */
  evidenceElevations: string[];
  missingAssetMaps: string[];
  /** Tower PNGs / paint / factory clones of another case (blocking). */
  facadeMapsCollideWithSibling: boolean;
  facadeCollisionReasons: string[];
  /** Same reference photos as another case (allowed; informational only). */
  referenceCollidesWithSibling: boolean;
  /** createThingModel.js identity/recipe clone of a sibling. */
  factoryCollidesWithSibling: boolean;
  /** structural-parts copied from a different-ref sibling. */
  structuralPartsCollidesWithSibling: boolean;
  /** paint_facade_free.py ignores this case's facade-params front.wall RGB. */
  paintIgnoresFacadeParams: boolean;
  facadeSealsRecess: boolean;
  formLacksRelief: boolean;
  formSparseMullionNoise: boolean;
  formOccludesStructure: boolean;
  formReliefCount: number;
  hasFullSolidClay: boolean;
  likelyOccluded: boolean;
  needsStructuralWork: boolean;
  hasMassDecomposition: boolean;
  structuralFlatEnvelope: boolean;
  structuralBelowEStandard: boolean;
  structuralCueKinds: number;
  structuralCueMeshCount: number;
  structuralLayeredPodium: boolean;
  structuralCraftOk: boolean;
  shaftRecessRatio: number;
  /** Per-case parts list from reference (reviews/structural-parts.json). */
  hasStructuralPartsManifest: boolean;
  needsStructuralPartsManifest: boolean;
  structuralPartsMatchOk: boolean | null;
  structuralPartsReasons: string[];
  /** Soft checklist hints — do not block advance. */
  structuralPartsSoftWarnings: string[];
  formThingCount: number;
  materialStyleCount: number;
  materialImageCount: number;
  previewPass: string;
  previewUrl: string;
  factoryExcerpt: string;
  hygieneOk?: boolean;
  hygieneReport?: string;
  captureOk?: boolean;
  capturePass?: string | null;
  capturePath?: string | null;
  captureReport?: string;
  cmpPath?: string | null;
};

export async function runGeometryHygiene(
  rootInput: string | undefined,
  caseName: string,
  userId: string,
): Promise<{ ok: boolean; report: string }> {
  const root = requireRoot(rootInput);
  const user = assertUserId(userId);
  const factoryRel = `${workspaceCaseRel(user, caseName)}/src/createThingModel.js`;
  const full = path.join(root, ...factoryRel.split("/"));
  if (!fs.existsSync(full)) {
    return { ok: false, report: `factory missing: ${factoryRel}` };
  }
  const report = await runCli({
    root,
    script: "forge/stage4_review/check_geometry_hygiene.py",
    args: [factoryRel],
    timeoutMs: 60_000,
  });
  const exit = Number(report.match(/^exit=(-?\d+)/m)?.[1] ?? 1);
  return { ok: exit === 0, report };
}

/** Count clay volumes: direct `new THING.Box` and/or helpers `box`/`b`/`solid`. */
export function countFactoryBoxVolumes(content: string): number {
  const src = String(content || "");
  const direct = (src.match(/new\s+THING\.Box\s*\(/g) || []).length;
  const helperCalls = (
    src.match(
      /\b(?:box|b|solid)\s*\(\s*['"][a-zA-Z0-9._-]+['"]\s*,/g,
    ) || []
  ).length;
  // Named mass/blockout/cue literals (covers unusual helpers).
  const namedMass = (
    src.match(/['"](?:mass|blockout|cue)-[a-zA-Z0-9._-]+['"]/g) || []
  ).length;
  if (helperCalls >= 2) return helperCalls;
  if (namedMass >= 5 && direct >= 1) return Math.max(namedMass, direct);
  return Math.max(direct, helperCalls);
}

/**
 * Blockout camera hard lock: must set Orthographic in frameThingModelCamera / REF_CAM.
 * Perspective under silhouette iteration causes "越改越歪".
 */
export function detectBlockoutCameraUnlocked(content: string): {
  unlocked: boolean;
  reasons: string[];
} {
  const src = String(content || "");
  if (!src.trim()) {
    return { unlocked: true, reasons: ["工厂为空，无法锁相机"] };
  }
  const pass =
    src.match(/(?:export\s+)?const\s+SCULPT_PASS\s*=\s*['"]([^'"]+)['"]/)?.[1] ||
    null;
  if (pass && isPastBlockoutPass(pass)) {
    return { unlocked: false, reasons: [] };
  }
  const hasFrame =
    /export\s+function\s+frameThingModelCamera\s*\(/.test(src) ||
    /function\s+frameThingModelCamera\s*\(/.test(src);
  if (!hasFrame) {
    return {
      unlocked: true,
      reasons: ["缺少 frameThingModelCamera（体块须锁 Orthographic 相机）"],
    };
  }
  // Do NOT slice frame body with /}?/ — `options = {}` truncates and false-rejects.
  const hasOrthoCall =
    /setProjectionType\s*\(\s*['"]Orthographic['"]\s*\)/.test(src);
  const hasOrthoRefCam =
    /(?:REF_CAM|projection)\s*[:=]\s*['"]Orthographic['"]/.test(src) ||
    /projection\s*:\s*['"]Orthographic['"]/.test(src);
  const hasPerspectiveCall =
    /setProjectionType\s*\(\s*['"]Perspective['"]\s*\)/.test(src);
  // Accept: explicit Orthographic setProjectionType, or REF_CAM.projection + any setProjectionType(projection) using that lock.
  const usesProjectionVar =
    /setProjectionType\s*\(\s*projection\s*\)/.test(src) && hasOrthoRefCam;
  const hasOrtho = hasOrthoCall || usesProjectionVar;
  if (!hasOrtho) {
    return {
      unlocked: true,
      reasons: [
        '体块档须 cam.setProjectionType("Orthographic")（禁透视 lookAt-only）；先锁相机再改盒子',
      ],
    };
  }
  if (hasPerspectiveCall && !hasOrthoCall && !usesProjectionVar) {
    return {
      unlocked: true,
      reasons: ["体块档禁止 Perspective；须 Orthographic"],
    };
  }
  return { unlocked: false, reasons: [] };
}

/**
 * Blockout geometry hard gate (no silhouette): real volumes, not stub, not paper-thin needles.
 */
export function evaluateBlockoutGeometryGate(content: string): {
  ok: boolean;
  reasons: string[];
  fixHints: string[];
} {
  const src = String(content || "");
  const reasons: string[] = [];
  const fixHints: string[] = [];
  if (!src.trim()) {
    return {
      ok: false,
      reasons: ["工厂为空"],
      fixHints: ["按参考写主体 Box + Orthographic 相机"],
    };
  }
  const boot = detectFactoryBootBroken(src);
  if (boot.broken) {
    reasons.push(...(boot.reasons || ["工厂无法启动预览"]).slice(0, 2));
    fixHints.push("先修好 createThingModel / frameThingModelCamera 导出与 API");
  }
  if (/stub:\s*true|占位工厂|Abstract blockout/i.test(src) && countFactoryBoxVolumes(src) < 2) {
    reasons.push("仍是 stub/占位体块");
    fixHints.push("按参考图主体个数写真实粘土盒，禁止占位 stub");
  }
  const boxes = countFactoryBoxVolumes(src);
  if (boxes < 1) {
    reasons.push("无有效体块盒（THING.Box / box()）");
    fixHints.push("至少写 1 个主体盒子；多栋建筑按参考分盒");
  }

  // Helper form: box(name, x,y,z, w,h,d) — flag paper-thin depth vs width/height.
  const helperDims = [
    ...src.matchAll(
      /\b(?:box|b|solid)\s*\(\s*['"][^'"]+['"]\s*,\s*[^,]+,\s*[^,]+,\s*[^,]+,\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*\)/g,
    ),
  ];
  let thinCount = 0;
  for (const m of helperDims) {
    const w = Number(m[1]);
    const h = Number(m[2]);
    const d = Number(m[3]);
    if (![w, h, d].every((n) => Number.isFinite(n) && n > 0)) continue;
    const plan = Math.max(w, d);
    const thick = Math.min(w, d);
    if (plan >= 20 && thick / plan < 0.08 && h / plan > 0.35) thinCount += 1;
  }
  if (helperDims.length >= 2 && thinCount >= Math.ceil(helperDims.length * 0.6)) {
    reasons.push("多数主体过薄（卡片侧影），进深 D 相对面宽过小");
    fixHints.push("加厚主体 D，使俯视/转角下呈体量而非薄板侧边");
  }

  return {
    ok: reasons.length === 0,
    reasons,
    fixHints: fixHints.length
      ? fixHints
      : ["几何已过：可进结构；剪影评分仅软提示"],
  };
}

export function isWeakAiBlockoutFactory(content: string): boolean {
  const src = String(content || "");
  if (!src.trim()) return true;
  // Preview imports ESM export — CommonJS/app.create stubs never reach __REVIEW_READY.
  if (detectFactoryBootBroken(src).broken) return true;
  const hasRealMass =
    /name:\s*['"]mass-(tower|main|podium|pavilion|wing|base|atrium)/i.test(src) ||
    /['"]mass-(tower-shaft|tower-upper|main|podium|pavilion|wing|base|atrium|lower-wing)/i.test(
      src,
    ) ||
    /(?:box|b|solid)\s*\(\s*['"]mass-(tower|main|podium|pavilion|wing|base|atrium|lower)/i.test(
      src,
    );
  const hasStructuralGate =
    /passAtLeast\(\s*passId\s*,\s*['"]structural-pass['"]/.test(src) ||
    /SCULPT_PASS\s*=\s*['"]structural-pass['"]/.test(src);
  if (hasRealMass && hasStructuralGate) return false;

  const boxCount = countFactoryBoxVolumes(src);
  const namedBlockout = (src.match(/blockout-/g) || []).length;
  // Enough clay solids = not a stub (blockout-* names are OK in blockout stage).
  if (hasRealMass && boxCount >= 5) return false;
  if (boxCount >= 5) return false;
  if (boxCount > 0 && boxCount <= 4) return true;
  // Only treat blockout-* naming as weak when volume count is still stub-like.
  if (namedBlockout >= 2 && !hasRealMass && boxCount <= 4) return true;
  if (
    /Abstract blockout|粗盒|stub:\s*true|stage:\s*['"]blockout['"]/i.test(src) &&
    !hasRealMass &&
    boxCount <= 4
  ) {
    return true;
  }
  return false;
}

/**
 * When likeness fails, flag factories that still look like a canned recipe
 * (symmetric wings OR stacked tower-lower/upper/crown + stub pavilion).
 */
export function detectBlockoutFamilyMismatch(
  content: string,
  likenessReasons: string[],
): { mismatch: boolean; reason: string | null } {
  const reasons = likenessReasons || [];
  if (!reasons.length) return { mismatch: false, reason: null };
  const aspectHard = reasons.some((r) =>
    /高宽比严重偏离|aspectRatioDelta[^0-9]*[0-9.]+[^0-9]*>(?:0\.5|[1-9])/i.test(
      r,
    ),
  );
  const iouHard = reasons.some((r) => /silhouetteIoU|剪影重叠过低/i.test(r));
  const familyBad = reasons.some((r) =>
    /不像同一栋|objectness|整体剪影不像|家族不够像/i.test(r),
  );
  if (!aspectHard && !iouHard && !familyBad) {
    return { mismatch: false, reason: null };
  }

  const src = String(content || "");
  const hasLeftRightWing =
    /(?:blockout-|mass-)?(?:left-wing|wing-left|left_wing)/i.test(src) &&
    /(?:blockout-|mass-)?(?:right-wing|wing-right|right_wing)/i.test(src);
  const sharedWingConst =
    /const\s+wingH\s*=/.test(src) &&
    /wing-left|left-wing|wing-right|right-wing/i.test(src);
  if (hasLeftRightWing || sharedWingConst) {
    return {
      mismatch: true,
      reason:
        "剪影已挂但仍像左右对称翼配方；请丢掉配方，只按参考轮廓重写各主体尺寸与位置",
    };
  }

  // Common GPT default: stacked tower-base/lower/upper/crown + small pavilion.
  const towerStack =
    /blockout-tower-(?:base|lower|upper)|tower-lower|tower-upper/i.test(src) &&
    /(?:tower-crown|blockout-tower-crown)/i.test(src);
  const stubSide =
    /(?:low-pavilion|blockout-low-pavilion|blockout-pavilion|mass-pavilion)/i.test(
      src,
    );
  if (towerStack && (familyBad || aspectHard)) {
    return {
      mismatch: true,
      reason:
        "剪影已挂但仍像「塔身分段+侧廊」常用配方；请对照 reference/cmp 按图重写，不要沿用 tower-lower/upper/crown 套餐",
    };
  }
  if (towerStack && stubSide && (familyBad || iouHard)) {
    return {
      mismatch: true,
      reason:
        "剪影已挂但仍像「高塔+小裙房」常用配方；参考若是双塔/别种构图，须按图重分体，勿套此配方",
    };
  }
  if (aspectHard && iouHard) {
    return {
      mismatch: true,
      reason:
        "高宽比+剪影重叠双挂：白模轮廓与参考不符；对照 cmp 按参考重写，勿微调旧配方",
    };
  }
  return { mismatch: false, reason: null };
}

/**
 * Static check: preview.html does
 * `import { createThingModel, frameThingModelCamera } from './src/createThingModel.js'`.
 * Wrong API / missing ESM exports → page stuck on "loading…" → Playwright never gets __REVIEW_READY.
 */
export function detectFactoryBootBroken(content: string): {
  broken: boolean;
  reasons: string[];
} {
  const src = String(content || "");
  const reasons: string[] = [];
  if (!src.trim()) {
    return { broken: true, reasons: ["factory 为空"] };
  }
  if (/\bTHREE\.(Box|Mesh|Group|Scene)\b/.test(src) && !/new\s+THING\./.test(src)) {
    reasons.push("写成了 Three.js（THREE.*）；须用 ThingJS `new THING.Box`");
  }
  if (/new\s+THING\.Object\s*\(/.test(src)) {
    reasons.push(
      "使用了 `new THING.Object`（不是构造函数）；根节点须 `new THING.Object3D({parent,name})`",
    );
  }
  if (/new\s+THING\.Entity\s*\(/.test(src)) {
    reasons.push(
      "使用了 `new THING.Entity`；根节点须 `new THING.Object3D({parent,name})`",
    );
  }
  if (/new\s+THING\.Group\s*\(/.test(src)) {
    reasons.push(
      "使用了 `new THING.Group`（本预览 UMD 无 Group）；须 `new THING.Object3D`",
    );
  }
  const hasEsmExport =
    /export\s+function\s+createThingModel\s*\(/.test(src) ||
    /export\s*\{[^}]*\bcreateThingModel\b[^}]*\}/.test(src) ||
    /export\s+async\s+function\s+createThingModel\s*\(/.test(src);
  if (!hasEsmExport) {
    reasons.push(
      "缺少 ESM `export function createThingModel`（preview import 会失败，卡在 loading）",
    );
  }
  // preview calls createThingModel(app, { parent, passId })
  if (
    hasEsmExport &&
    /export\s+(?:async\s+)?function\s+createThingModel\s*\(\s*(?:options|opts)\s*=/.test(
      src,
    )
  ) {
    reasons.push(
      "createThingModel 签名须为 (app, options={})；preview 传入 app 为第一参",
    );
  }
  const hasFrameExport =
    /export\s+function\s+frameThingModelCamera\s*\(/.test(src) ||
    /export\s*\{[^}]*\bframeThingModelCamera\b[^}]*\}/.test(src);
  if (!hasFrameExport) {
    reasons.push(
      "缺少 ESM `export function frameThingModelCamera`（preview 同文件 import，缺则整页卡 loading）",
    );
  }
  if (/const\s+sixty\w*\s*=\s*sixty\w*\s*\(\)/i.test(src)) {
    reasons.push(
      "相机距离用了 sixty* const 链式初始化（TDZ：模块加载即 ReferenceError → 永远 loading）；frameThingModelCamera 须写字面量如 position=[x,y,60]",
    );
  }
  // Generic TDZ: const a = foo(); … function foo(){ return b } … const b = …
  if (
    /const\s+(\w+)\s*=\s*(\w+)\s*\(\)\s*;/.test(src) &&
    /function\s+\w+\s*\(\)\s*\{\s*return\s+(\w+)\s*;/.test(src)
  ) {
    const init = src.match(
      /const\s+(\w+)\s*=\s*(\w+)\s*\(\)\s*;[\s\S]{0,400}?const\s+(\w+)\s*=\s*[\d.]+/,
    );
    if (init) {
      reasons.push(
        `疑似模块顶层 const TDZ（${init[1]}=${init[2]}() 先于 const ${init[3]}）；会卡 loading，改成字面量或 function 返回常数`,
      );
    }
  }
  if (/app\.create\s*\(\s*\{[\s\S]*?type\s*:\s*['"]Box['"]/i.test(src)) {
    reasons.push(
      "使用了 ThingJS1 `app.create({type:'Box'})`；须用 `new THING.Box(w,h,d,{parent,name,…})`",
    );
  }
  if (
    hasEsmExport &&
    !/new\s+THING\.(Box|Object3D|Cylinder|Plane|Sphere)\s*\(/.test(src) &&
    !/(?:function|const)\s+(?:box|b|solid)\s*=/.test(src)
  ) {
    reasons.push("未见 THING.Box / box() 粘土创建（预览可能空场景）");
  }
  if (
    hasEsmExport &&
    !/\boptions\s*\.?\s*parent\b|\{\s*parent[\s,]|\bparent\s*=\s*options/i.test(
      src,
    )
  ) {
    reasons.push("createThingModel 须接收 options.parent 并挂到场景");
  }
  // Must return the Object3D root — returning {parts} breaks __IMG2THING.root.
  if (
    hasEsmExport &&
    /return\s*\{\s*parent\s*,\s*parts\s*\}/.test(src) &&
    !/return\s+root\s*;/.test(src)
  ) {
    reasons.push(
      "createThingModel 须 `return root`（Object3D），禁止 return {parent,parts}",
    );
  }
  return { broken: reasons.length > 0, reasons };
}

/**
 * Capture failed / stuck on loading → prefer factory boot diagnosis before
 * blaming Playwright or re-scoring likeness.
 */
export function diagnosePreviewCaptureFailure(params: {
  factoryContent: string;
  captureReport?: string | null;
  factoryBootBroken?: boolean;
  factoryBootBrokenReasons?: string[];
}): {
  suspectFactory: boolean;
  reasons: string[];
  nextAction: string;
} {
  const report = String(params.captureReport || "");
  const loadingStuck =
    /__REVIEW_READY|never became|status\/error:\s*loading|\bloading\.\.\./i.test(
      report,
    ) || /capture 失败[\s\S]{0,200}loading/i.test(report);
  const boot = detectFactoryBootBroken(params.factoryContent || "");
  const reasons = [
    ...(params.factoryBootBrokenReasons || []),
    ...boot.reasons,
  ].filter(Boolean);
  const uniq = [...new Set(reasons.map(String))];
  const suspectFactory = Boolean(
    params.factoryBootBroken || boot.broken || loadingStuck,
  );
  return {
    suspectFactory,
    reasons: uniq.slice(0, 6),
    nextAction: suspectFactory
      ? [
          "【优先自查 factory】截图卡 loading / 未 __REVIEW_READY 时，先假设 createThingModel.js 写坏。",
          "立刻 read → rewrite src/createThingModel.js：",
          "export function createThingModel(app, options={}) + export function frameThingModelCamera；",
          "根 new THING.Object3D({parent,name})；体块 new THING.Box(...)；return root；",
          "禁止 THING.Object/Entity/Group、THREE.*、app.create、sixty* const TDZ 链；相机距离用字面量。",
          "修好后再 capture；禁止连续空转 capture_img2thingjs_preview。",
        ].join("")
      : "factory 静态检查未见明显 boot 错误：再查 Playwright / 编辑器端口 / preview.html，然后重试 capture。",
  };
}

/**
 * When factory has a true bilateral pair (left-wing + right-wing, or twin pavilions)
 * with clearly different H (or W), treat as blockout proportion failure.
 *
 * Do NOT flag:
 * - unequal principal masses: left-tower/shaft vs right-wing (L-plan / tall+short)
 * - left/right named bits when a principal tower/main already exists (tower + lower
 *   block with incidental left/right protrusions — fix depth/inset via likeness, not wingH)
 */
export function detectPairedWingAsymmetry(
  content: string,
  maxRelDelta = 0.08,
): {
  asymmetric: boolean;
  leftH: number | null;
  rightH: number | null;
  leftW: number | null;
  rightW: number | null;
  relH: number | null;
  relW: number | null;
  reason: string | null;
} {
  const src = String(content || "");
  const none = {
    asymmetric: false as const,
    leftH: null as number | null,
    rightH: null as number | null,
    leftW: null as number | null,
    rightW: null as number | null,
    relH: null as number | null,
    relW: null as number | null,
    reason: null as string | null,
  };

  // High tower / main shaft present → left/right "wing" names are usually side masses,
  // not a mirrored campus pair. Depth inset vs reference is handled by likeness, not this gate.
  if (
    /['"][^'"]*(?:tower-shaft|tower-upper|tower-lower|main-tower|mass-tower|blockout-tower)[^'"]*['"]/i.test(
      src,
    ) ||
    /(?:box|b)\s*\(\s*['"][^'"]*(?:tower|shaft)[^'"]*['"]/i.test(src)
  ) {
    return none;
  }

  const evalDim = (raw: string): number | null => {
    const t = raw.replace(/\s+/g, "");
    if (/^[\d.]+$/.test(t)) return Number(t);
    if (/^[A-Za-z_][\w.]*$/.test(t)) return null; // same-id path below
    const m = t.match(
      /^([\d.]+)\s*\*\s*[A-Za-z_.]+$|^[A-Za-z_.]+\s*\*\s*([\d.]+)$/,
    );
    if (m) return Number(m[1] || m[2]);
    const m2 = t.match(/^\.(\d+)\s*\*\s*[A-Za-z_.]+$/);
    if (m2) return Number(`0.${m2[1]}`);
    return null;
  };

  /** Bilateral pair kind — only same-kind left/right pairs are gated. */
  const pairKind = (name: string): "wing" | "pavilion" | null => {
    const n = name.toLowerCase();
    if (!/(left|right)/.test(n)) return null;
    if (/connector|recess|pier|stair|cue-|shoulder|step|link|undercroft|support|ground|podium|base|canopy|roof|entry/.test(n)) {
      return null;
    }
    // Tower/shaft vs wing is an intentional unequal massing, not a mirrored pair.
    if (/(tower|shaft)/.test(n) && !/wing/.test(n)) return null;
    if (/pavilion|annex/.test(n) && !/tower|shaft/.test(n)) return "pavilion";
    // Strict mirrored wing ids only (avoid "left-end" / random left*right names).
    if (
      /(?:^|[-_])(?:left|right)[-_]?wing(?:[-_]|$)|(?:^|[-_])wing[-_]?(?:left|right)(?:[-_]|$)/.test(
        n,
      )
    ) {
      if (/(tower|shaft)/.test(n)) return null;
      return "wing";
    }
    return null;
  };

  type Side = {
    hRaw: string;
    wRaw: string;
    h: number | null;
    w: number | null;
    name: string;
    kind: "wing" | "pavilion";
  };
  const sides: { left: Side | null; right: Side | null } = {
    left: null,
    right: null,
  };

  const consider = (name: string, wRaw: string, hRaw: string) => {
    const kind = pairKind(name);
    if (!kind) return;
    const n = name.toLowerCase();
    const side: Side = {
      hRaw,
      wRaw,
      h: evalDim(hRaw),
      w: evalDim(wRaw),
      name: n,
      kind,
    };
    if (/left/.test(n) && !sides.left) sides.left = side;
    else if (/right/.test(n) && !sides.right) sides.right = side;
  };

  for (const m of src.matchAll(
    /new\s+THING\.Box\s*\(\s*([^,]+)\s*,\s*([^,]+)\s*,\s*([^,]+)[\s\S]{0,220}?name:\s*['"]([^'"]+)['"]/gi,
  )) {
    consider(String(m[4] || ""), String(m[1] || ""), String(m[2] || ""));
  }
  for (const m of src.matchAll(
    /\b(?:box|b)\s*\(\s*['"]([^'"]+)['"]\s*,\s*([^,]+)\s*,\s*([^,]+)/gi,
  )) {
    consider(String(m[1] || ""), String(m[2] || ""), String(m[3] || ""));
  }

  const left = sides.left;
  const right = sides.right;

  if (!left || !right || left.kind !== right.kind) {
    return {
      ...none,
      leftH: left?.h ?? null,
      rightH: right?.h ?? null,
      leftW: left?.w ?? null,
      rightW: right?.w ?? null,
    };
  }

  const sameHId =
    left.hRaw.replace(/\s+/g, "") === right.hRaw.replace(/\s+/g, "");
  const sameWId =
    left.wRaw.replace(/\s+/g, "") === right.wRaw.replace(/\s+/g, "");

  let relH: number | null = null;
  let relW: number | null = null;
  let hBad = false;
  let wBad = false;

  if (left.h != null && right.h != null) {
    relH = Math.abs(left.h - right.h) / Math.max(left.h, right.h, 1e-6);
    hBad = relH > maxRelDelta;
  } else if (!sameHId) {
    hBad = true;
    relH = 1;
  }

  if (left.w != null && right.w != null) {
    relW = Math.abs(left.w - right.w) / Math.max(left.w, right.w, 1e-6);
    wBad = relW > maxRelDelta * 1.5;
  } else if (!sameWId && left.w == null && right.w == null) {
    wBad = true;
  }

  if (!hBad && !wBad) {
    return {
      asymmetric: false,
      leftH: left.h,
      rightH: right.h,
      leftW: left.w,
      rightW: right.w,
      relH,
      relW,
      reason: null,
    };
  }
  return {
    asymmetric: true,
    leftH: left.h,
    rightH: right.h,
    leftW: left.w,
    rightW: right.w,
    relH,
    relW,
    reason: hBad
      ? `对称双翼高度不一致：${left.name} vs ${right.name}（仅真镜像双翼须共用 wingH；高塔+矮楼不走此门禁）。`
      : `对称双翼宽度不一致：${left.name} vs ${right.name}（仅真镜像双翼须共用 wingW）。`,
  };
}

/** SCULPT_PASS already left pure blockout — later writes must not reopen blockout gates. */
export function isPastBlockoutPass(sculptPass: string | null | undefined): boolean {
  if (!sculptPass) return false;
  const p = sculptPass.trim().toLowerCase();
  if (!p || p === "blockout" || p === "complete") return false;
  return /structural|form|material|surface|lighting|interaction|optimization/.test(
    p,
  );
}

/** structural already cleared / SCULPT_PASS at form+ — do not reopen structural gates. */
export function isPastStructuralPass(
  sculptPass: string | null | undefined,
): boolean {
  if (!sculptPass) return false;
  return /form|material|surface|lighting|interaction|optimization/i.test(
    sculptPass,
  );
}

/** form already cleared / SCULPT_PASS at material+ — do not reopen form gates. */
export function isPastFormPass(sculptPass: string | null | undefined): boolean {
  if (!sculptPass) return false;
  return /material|surface|lighting|interaction|optimization/i.test(sculptPass);
}

export function inspectFactory(
  rootInput: string | undefined,
  caseName: string,
  userId: string,
  editorPort = 8787,
): FactoryInspect {
  const root = requireRoot(rootInput);
  const user = assertUserId(userId);
  const dir = caseDir(root, caseName, user);
  const factoryPath = path.join(dir, "src", "createThingModel.js");
  const exists = fs.existsSync(factoryPath);
  const content = exists ? fs.readFileSync(factoryPath, "utf8") : "";
  const st = exists ? fs.statSync(factoryPath) : null;
  const sculptPass =
    content.match(/const\s+SCULPT_PASS\s*=\s*['"]([^'"]+)['"]/)?.[1] ?? null;
  const boot = detectFactoryBootBroken(content);
  const factoryBootBroken = exists ? boot.broken : true;
  const factoryBootBrokenReasons = exists
    ? boot.reasons
    : ["缺少 createThingModel.js"];
  const blockoutWeak = isWeakAiBlockoutFactory(content);
  const wingAsym = detectPairedWingAsymmetry(content);
  const blockoutWingAsymmetric = wingAsym.asymmetric;
  const blockoutWingAsymmetryReason = wingAsym.reason;
  const thingConstructorCount = (content.match(/new\s+THING\./g) || []).length;

  const formSectionMatched =
    content.match(
      /if\s*\(\s*passAtLeast\(\s*passId\s*,\s*['"]form-refinement['"]\s*\)\s*\)\s*\{([\s\S]*?)\r?\n  if\s*\(\s*passAtLeast/,
    )?.[1] ?? "";
  // Flat factories (no passAtLeast): when already on form/material, scan whole file.
  const formSection =
    formSectionMatched.trim() ||
    (/SCULPT_PASS\s*=\s*['"](?:form-refinement|material-pass)['"]/.test(content)
      ? content
      : "");
  const structuralSection =
    content.match(
      /if\s*\(\s*passAtLeast\(\s*passId\s*,\s*['"]structural-pass['"]\s*\)\s*\)\s*\{([\s\S]*?)(?:\r?\n  if\s*\(\s*passAtLeast\(\s*passId\s*,\s*['"]form-refinement|\r?\n  root\.userData)/,
    )?.[1] ??
    content.match(
      /\} else \{\s*([\s\S]*?)\r?\n  if\s*\(\s*passAtLeast\(\s*passId\s*,\s*['"]form-refinement/,
    )?.[1] ??
    (/SCULPT_PASS\s*=\s*['"](?:structural-pass|form-refinement|material-pass)['"]/.test(
      content,
    )
      ? content
      : "");
  const materialSectionMatched =
    content.match(
      /if\s*\(\s*passAtLeast\(\s*passId\s*,\s*['"]material-pass['"]\s*\)\s*\)\s*\{([\s\S]*?)\r?\n  root\.userData/,
    )?.[1] ?? "";
  // Flat factories: scan whole file once form exists (even if SCULPT still form-refinement).
  const materialSection =
    materialSectionMatched.trim() ||
    (/SCULPT_PASS\s*=\s*['"](?:form-refinement|material-pass)['"]/.test(content) &&
    /facade-/i.test(content)
      ? content
      : /SCULPT_PASS\s*=\s*['"]material-pass['"]/.test(content)
        ? content
        : "");

  const isEditorHandoff =
    /massingAuthority:\s*['"]editor-handoff['"]/.test(content) ||
    /editor-handoff/.test(content);
  // Pure-AI blockout / handoff — same parts-first gate as editor (no fixed E-disk 12% recess).
  const isAiMassing =
    /massingAuthority:\s*['"]ai['"]/.test(content) ||
    /"source"\s*:\s*['"]ai['"]/.test(content);
  const requiresPartsGate = isEditorHandoff || isAiMassing;

  const structuralTodo = /TODO\s+structural/i.test(content);

  // Structural rebuild: reference-driven mass-* inside envelope.
  // Do NOT require mass-tower-crown* — flat-roof continuous facades have no setback crown.
  // Accept both legacy ids (mass-wing) and descriptive ids (mass-upper-wing, mass-low-annex).
  const hasPrimaryMass =
    /mass-tower-shaft|mass-tower-upper|mass-main\b|mass-left-tower|['"]mass-tower-/i.test(
      content,
    );
  const hasSecondaryMass =
    /mass-podium-|mass-base|mass-atrium|mass-pavilion|mass-undercroft|mass-junction|mass-link|mass-connector|mass-recessed|mass-(?:upper-|lower-|right-|left-|raised-)?wing|mass-(?:low-)?annex/i.test(
      content,
    );
  // Parts-list match already proves reference-driven split; don't block on regex alone.
  const hasMassDecomposition =
    (hasPrimaryMass && hasSecondaryMass) ||
    (requiresPartsGate &&
      /mass-/i.test(content) &&
      (content.match(/['"]mass-[\w-]+['"]/gi) || []).length >= 3);
  const createsClayBoxDemo =
    /(?:new\s+THING\.Box\([^)]*['"]box-demo['"]|name:\s*['"]box-demo['"][\s\S]{0,80}(?:parent|style|position))/i.test(
      content,
    ) &&
    !/nodes\[['\"]box-demo['\"]\]\s*=\s*nodes\[['\"]mass-/i.test(content) &&
    !(requiresPartsGate && hasPrimaryMass);

  // E-disk buildStructural craft — scan full factory (helpers put cue-* outside pass blocks).
  const cueNameHits = content.match(/['"]cue-[a-z0-9-]+['"]/gi) || [];
  const structuralCueMeshCount = new Set(
    cueNameHits.map((s) => s.replace(/['"]/g, "").toLowerCase()),
  ).size;
  const hasCueSoffit = /['"]cue-soffit[^'"]*['"]/i.test(content);
  const hasCueColumn =
    /['"]cue-col(?:umn)?[^'"]*['"]/i.test(content) ||
    /colonnade|pilotis/i.test(content);
  const hasCueCanopy = /['"]cue-canopy[^'"]*['"]/i.test(content);
  const structuralCueKinds = [
    hasCueSoffit,
    hasCueColumn,
    hasCueCanopy,
    /['"]cue-glass[^'"]*['"]/i.test(content),
  ].filter(Boolean).length;

  const podiumMassHits =
    content.match(/['"]mass-podium-[\w-]+['"]/gi) || [];
  const uniquePodiumLayers = new Set(
    podiumMassHits.map((s) => s.replace(/['"]/g, "").toLowerCase()),
  );
  const structuralLayeredPodium =
    uniquePodiumLayers.size >= 2 ||
    /mass-podium-(?:low|mid|glass|upper)/i.test(content);

  const editorTowerD =
    Number(
      content.match(/towerD:\s*([\d.]+)/)?.[1] ||
        content.match(/mainD:\s*([\d.]+)/)?.[1] ||
        content.match(/tower:\s*\{[\s\S]*?\bd:\s*([\d.]+)/i)?.[1] ||
        content.match(
          /box-demo['"][\s\S]{0,120}new\s+THING\.Box\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/i,
        )?.[3] ||
        content.match(
          /new\s+THING\.Box\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*\{[\s\S]*?name:\s*['"]box-demo['"]/i,
        )?.[3],
    ) || 0;

  // Accept both `x * 0.18` and `0.18 * x` for recessFront/Rear.
  const recessFrontFrac = Math.max(
    Number(
      content.match(
        /recessFront\s*[:=]\s*(?:MASS\.tower\.d|EXT\.towerD|t\.d|[\w.]+)\s*\*\s*([\d.]+)/i,
      )?.[1] || 0,
    ),
    Number(
      content.match(
        /recessFront\s*[:=]\s*([\d.]+)\s*\*\s*(?:MASS\.tower\.d|EXT\.towerD|t\.d|[\w.]+)/i,
      )?.[1] || 0,
    ),
  );
  const recessRearFrac = Math.max(
    Number(
      content.match(
        /recessRear\s*[:=]\s*(?:MASS\.tower\.d|EXT\.towerD|t\.d|[\w.]+)\s*\*\s*([\d.]+)/i,
      )?.[1] || 0,
    ),
    Number(
      content.match(
        /recessRear\s*[:=]\s*([\d.]+)\s*\*\s*(?:MASS\.tower\.d|EXT\.towerD|t\.d|[\w.]+)/i,
      )?.[1] || 0,
    ),
  );
  const recessLit = Number(
    content.match(/\b(?:const|let)\s+RECESS(?:_[A-Z0-9]+)?\s*=\s*([\d.]+)/)?.[1] ||
      content.match(
        /\b(?:const|let)\s+(?:insetD|recessFront|frontRecess|porchRecess|recessZ|insetZ)\s*=\s*([\d.]+)/,
      )?.[1] ||
      0,
  );
  const recessFrac = Math.max(
    Number(
      content.match(
        /\b(?:const|let)\s+RECESS(?:_[A-Z0-9]+)?\s*=\s*EXT\.(?:towerD|mainD|D)\s*\*\s*([\d.]+)/,
      )?.[1] || 0,
    ),
    Number(
      content.match(
        /\b(?:const|let)\s+RECESS(?:_[A-Z0-9]+)?\s*=\s*([\d.]+)\s*\*\s*EXT\.(?:towerD|mainD|D)/,
      )?.[1] || 0,
    ),
    // EXT.D*.18 compact form
    Number(
      content.match(
        /\b(?:const|let)\s+RECESS(?:_[A-Z0-9]+)?\s*=\s*EXT\.D\s*\*\s*\.?([\d.]+)/,
      )?.[1] || 0,
    ),
  );
  // Normalize ".18" capture when pattern used \.? — already covered by [\d.]+
  const recessFracNorm = recessFrac > 1 ? recessFrac / 100 : recessFrac;
  const shaftDims =
    content.match(
      /mass-tower-shaft[\s\S]{0,120}new\s+THING\.Box\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/i,
    ) ||
    content.match(
      /new\s+THING\.Box\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*\{[\s\S]*?name:\s*['"]mass-tower-shaft['"]/i,
    );
  const shaftD = shaftDims ? Number(shaftDims[3]) : 0;
  // True inset often shows as shaft Z shift (not only smaller D).
  const shaftPosZ = Number(
    content.match(
      /mass-tower-shaft[\s\S]{0,220}?position:\s*\[\s*[-\d.]+\s*,\s*[-\d.]+\s*,\s*([-\d.]+)/i,
    )?.[1] ||
      content.match(
        /position:\s*\[\s*[-\d.]+\s*,\s*[-\d.]+\s*,\s*([-\d.]+)[\s\S]{0,160}?name:\s*['"]mass-tower-shaft['"]/i,
      )?.[1] ||
      0,
  );
  const shaftZInsetRatio =
    editorTowerD > 0 && Math.abs(shaftPosZ) > 0.05
      ? Math.min(0.5, Math.abs(shaftPosZ) / editorTowerD)
      : 0;

  let shaftRecessRatio = 0;
  if (recessFrontFrac > 0 || recessRearFrac > 0) {
    shaftRecessRatio = Math.max(recessFrontFrac, recessRearFrac);
  } else if (editorTowerD > 0 && shaftD > 0 && shaftD + 1e-6 < editorTowerD) {
    shaftRecessRatio = 1 - shaftD / editorTowerD;
  } else if (recessFracNorm > 0) {
    shaftRecessRatio = recessFracNorm;
  } else if (recessLit > 0 && editorTowerD > 0) {
    shaftRecessRatio = recessLit / editorTowerD;
  }
  // Pilotis / wing undercroft: RECESS used as depth on cue/podium (EXT.D - RECESS).
  if (shaftRecessRatio < 0.08) {
    const podiumRecess = Number(
      content.match(
        /mass-podium[\w-]*['"]\s*,\s*[^,]+,\s*[^,]+,\s*EXT\.D\s*-\s*RECESS/i,
      )
        ? recessFracNorm
        : 0,
    );
    const cueRecess =
      /cue-[\w-]*(?:recess|soffit|pilotis)/i.test(content) && recessFracNorm > 0
        ? recessFracNorm
        : 0;
    shaftRecessRatio = Math.max(shaftRecessRatio, podiumRecess, cueRecess);
  }
  if (shaftZInsetRatio > shaftRecessRatio) {
    shaftRecessRatio = shaftZInsetRatio;
  }
  const dualAxisRecess = recessFrontFrac >= 0.1 && recessRearFrac >= 0.1;

  // Soft legacy only when neither editor nor AI parts-gate applies.
  // Recess % is NEVER required — decomposition + ≥1 structural cue is enough.
  const legacyCraftOk = hasMassDecomposition && structuralCueMeshCount >= 1;

  const partsManifest = loadStructuralParts(dir);
  const hasStructuralPartsManifest = Boolean(partsManifest);
  const needsStructuralPartsManifest =
    requiresPartsGate && !hasStructuralPartsManifest;

  const partsMatch = partsManifest
    ? matchFactoryToParts(content, partsManifest, {
        shaftRecessRatio,
        dualAxisRecess,
        structuralLayeredPodium,
      })
    : null;
  const structuralPartsMatchOk = partsMatch ? partsMatch.ok : null;
  const structuralPartsReasons = partsMatch?.reasons ?? [];
  const structuralPartsSoftWarnings = partsMatch?.softWarnings ?? [];

  const structuralCraftOk = partsManifest
    ? Boolean(partsMatch?.ok)
    : requiresPartsGate
      ? false
      : legacyCraftOk;

  const structuralFlatEnvelope = requiresPartsGate && !structuralCraftOk;
  const structuralBelowEStandard = structuralFlatEnvelope;

  const formThingDirect = (formSection.match(/new\s+THING\./g) || []).length;
  // Helpers like box('facade-…') only contain one `new THING.Box` in the helper body.
  const formHelperFacades = (
    formSection.match(
      /\bbox\s*\(\s*['"](?:facade|form|relief|mullion|groove)-[^'"]+['"]/gi,
    ) || []
  ).length;
  const formNamedPanels = (
    formSection.match(/['"](?:facade|form)-[a-zA-Z0-9._-]+['"]/g) || []
  ).length;
  const formThingCount = Math.max(
    formThingDirect,
    formHelperFacades,
    Math.floor(formNamedPanels * 0.5),
  );
  const formHasFullFacades =
    /(facade-tower-|facade-podium-|facade-crown-|facade-base-|facade-pavilion-)/i.test(
      formSection,
    ) ||
    (/(facade-.*-front|facade-.*-rear|facade-.*-left|facade-.*-right)/i.test(
      formSection,
    ) &&
      formThingCount >= 6);
  // Zoning: tower + (podium|base|crown|pavilion) — crown not mandatory for flat roofs.
  const formHasFacadeZoning =
    /facade-tower-/i.test(formSection) &&
    /facade-(?:crown|podium|base|pavilion)-/i.test(formSection);
  // Dense punched-window towers: real grid belongs in material maps.
  // A handful of mullion/groove sticks is visual noise — soft warn only (not hard).
  const formReliefMatches = formSection.match(
    /name:\s*['"][^'"]*(?:groove|mullion|form-fin|relief-|bay-window|cornice|reveal|lintel|sill|fin-)[^'"]*['"]/gi,
  );
  const formReliefCount = formReliefMatches?.length ?? 0;
  const fakeWindowGridSticks = (
    formSection.match(
      /name:\s*['"][^'"]*(?:mullion-tower|groove-tower(?!-sill|-ledge|-band))[^'"]*['"]/gi,
    ) || []
  ).length;
  const formSparseMullionNoise =
    fakeWindowGridSticks >= 3 && fakeWindowGridSticks < 16;
  // Hard form fail only when almost no facade panels — not naming taxonomy / sparse-mullion quota.
  const formLacksRelief = !formHasFullFacades && formThingCount < 6;
  const formFacadeZoningMissing = !formHasFacadeZoning;
  const fullFacades = formHasFullFacades;
  const formHasEarlyMaps =
    /style\s*:\s*\{[^}]*image\s*:|\.style\.image\s*=/i.test(formSection);

  // Form must not bury structural setbacks with thick shells / tower-outer crown wraps.
  let formOccludesStructure = false;
  const formBoxRe =
    /new\s+THING\.Box\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*\{[\s\S]*?name:\s*['"]([^'"]+)['"]/gi;
  let boxMatch: RegExpExecArray | null;
  while ((boxMatch = formBoxRe.exec(formSection))) {
    const dims = [Number(boxMatch[1]), Number(boxMatch[2]), Number(boxMatch[3])].sort(
      (a, b) => a - b,
    );
    const n = boxMatch[4];
    if (!/^(?:facade|relief|mullion|groove|form-fin|cornice)/i.test(n)) continue;
    // Disguised solid mass (all axes thick)
    if (dims[0] > 0.5 && dims[1] > 2 && dims[2] > 2) {
      formOccludesStructure = true;
      break;
    }
    // "Panel" thicker than 0.15 spanning a full elevation (= covers structure)
    if (dims[0] > 0.15 && dims[1] > 4 && dims[2] > 4) {
      formOccludesStructure = true;
      break;
    }
  }
  const crown2Box = content.match(
    /mass-tower-crown2[\s\S]{0,80}new\s+THING\.Box\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/i,
  );
  const towerShaftBox = content.match(
    /mass-tower-shaft[\s\S]{0,80}new\s+THING\.Box\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/i,
  );
  const crownFacadeBox = formSection.match(
    /facade-crown-(?:front|rear)[\s\S]{0,40}new\s+THING\.Box\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/i,
  ) || formSection.match(
    /new\s+THING\.Box\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*\{[\s\S]*?name:\s*['"]facade-crown-(?:front|rear)['"]/i,
  );
  if (crown2Box && towerShaftBox && crownFacadeBox) {
    const c2w = Number(crown2Box[1]);
    const tw = Number(towerShaftBox[1]);
    const fw = Number(crownFacadeBox[1]);
    const fh = Number(crownFacadeBox[2]);
    // Crown skin still tower-wide while crown2 is set back, and tall enough to bury setback
    if (c2w < tw * 0.97 && fw >= tw * 0.95 && fh >= 2.2) {
      formOccludesStructure = true;
    }
  }

  // Hard: thin facade must not seal colonnade / front recess (E-disk visual rule).
  // Fail when cue-column/recess exist AND facade-podium-front sits on outer EXT front
  // (z ≈ cz+d/2) and/or full podium width without an inset/recess z.
  const hasColonnadeOrRecess =
    /cue-column|cue-soffit|colonnade|recessFront|insetD|insetCz|porchRecess|frontRecess/i.test(
      content,
    );
  const facadePodiumFrontBlock =
    content.match(
      /(?:name:\s*['"]facade-podium-front['"]|['"]facade-podium-front['"])[\s\S]{0,900}/i,
    )?.[0] ?? "";
  const podiumFrontOuterZ =
    /(?:p\.cz|pod\.cz)\s*\+\s*(?:p\.d|pod\.d|d)\s*\/\s*2|(?:p\.d|pod\.d)\s*\/\s*2\s*\+\s*q/i.test(
      facadePodiumFrontBlock,
    ) ||
    /(?:cz\s*\+\s*[^\n,]*(?:d\s*\/\s*2)|d\s*\/\s*2\s*\+\s*q)/i.test(
      facadePodiumFrontBlock,
    );
  const podiumFrontFullWidth =
    /width:\s*(?:p\.w|pod\.w)(?:\s*-\s*0\.[0-3])?/i.test(facadePodiumFrontBlock);
  const frontUsesInsetZ =
    /inset|recess|soffit|colonnadeZ|porchZ|-\s*(?:inset|recess)/i.test(
      facadePodiumFrontBlock,
    );
  const facadeSealsRecess =
    hasColonnadeOrRecess &&
    Boolean(facadePodiumFrontBlock) &&
    !frontUsesInsetZ &&
    (podiumFrontOuterZ || podiumFrontFullWidth);

  // Count threshold only when facade zoning/panels are still missing.
  const evidenceElevations = listEvidenceElevations(dir);
  const missingEvidenceFacadeList = missingEvidenceFacades(dir, content);
  const formTodoBase =
    /TODO\s+form/i.test(content) ||
    !formSection.trim() ||
    (!formHasFullFacades && formThingCount < 6) ||
    formHasEarlyMaps ||
    formLacksRelief ||
    formOccludesStructure ||
    facadeSealsRecess ||
    // Multi-view evidence: each evidence elevation needs a facade panel.
    (evidenceElevations.length >= 2 && missingEvidenceFacadeList.length > 0);

  const assetMapNames = [
    ...content.matchAll(/facade_[a-z0-9_]+\.png/gi),
  ].map((m) => m[0].toLowerCase());
  // Also accept ./assets/<any>.png hung on facade-* (gate/entrance cases often use gate-*.png).
  const genericAssetMaps = [
    ...content.matchAll(
      /(?:assets\/|\.\/assets\/)([a-z0-9_.-]+\.png)/gi,
    ),
  ].map((m) => String(m[1] || "").toLowerCase());
  const uniqueAssetMaps = [
    ...new Set([...assetMapNames, ...genericAssetMaps].filter(Boolean)),
  ];

  const materialStyleCount = Math.max(
    (
      materialSection.match(
        /\.style\.|setColor\(|image\s*:|style\.image\s*=/g,
      ) || []
    ).length,
    uniqueAssetMaps.length,
  );
  const materialImageAssignCount = (
    materialSection.match(/\.style\.image\s*=|style\.image\s*=|image\s*:/g) ||
    []
  ).length;
  // Flat helpers often assign style.image once; count hung assets/*.png as maps too.
  const materialImageCount = Math.max(
    materialImageAssignCount,
    uniqueAssetMaps.length,
  );
  // Hard: never paste reference.png / references/* as albedo.
  // Design: AI may Canvas-draw freely to match reference; must land ./assets/*.png
  // (ThingJS rewrites data: URLs → 404). Bare toDataURL without assets = not valid.
  // Optional helper: gen_facade_maps.py — not required.
  const usesReferenceAsMap =
    /(?:style\.image\s*=|image\s*:)\s*(?:['"`].*?(?:reference\.png|references\/)|assetUrl\([^)]*reference\.png|map\([^)]*reference\.png)/i.test(
      content,
    );
  const usesDataUrlAsMap =
    /(?:style\.image\s*=|image\s*:)\s*['"`]data:/i.test(content) ||
    /(?:style\.image\s*=|image\s*:)\s*[^\n;]*toDataURL\s*\(/i.test(content);
  const hasCanvasMaps =
    /createElement\(\s*['"]canvas['"]\)/i.test(content) &&
    /toDataURL\s*\(/i.test(content);
  const assetsDir = path.join(dir, "assets");
  const missingAssetMaps = uniqueAssetMaps.filter(
    (name) => !fs.existsSync(path.join(assetsDir, name)),
  );
  const assetsMapsOnDisk =
    uniqueAssetMaps.length >= 2 && missingAssetMaps.length === 0;
  const hasAssetsMaps = assetsMapsOnDisk;
  const assetsDirPngCount = fs.existsSync(assetsDir)
    ? fs
        .readdirSync(assetsDir)
        .filter((f) => /\.png$/i.test(f) && !/manifest/i.test(f)).length
    : 0;
  /** Paint CLI succeeded but factory still has no ./assets/ hang. */
  const assetsPaintedButNotHung =
    assetsDirPngCount >= 2 && uniqueAssetMaps.length < 2;
  const missingEvidenceMapList = missingEvidenceMaps(
    dir,
    content,
    uniqueAssetMaps,
  );
  // Procedural-only (gen_facade_maps) without case paint script = not done.
  const paintScriptPath = path.join(dir, "paint_facade_free.py");
  const hasCasePaintScript = fs.existsSync(paintScriptPath);
  let proceduralMapsOnly = false;
  const manPath = path.join(assetsDir, "facade-maps-manifest.json");
  if (fs.existsSync(manPath)) {
    try {
      const man = JSON.parse(fs.readFileSync(manPath, "utf8")) as {
        generator?: string;
        mode?: string;
      };
      const gen = String(man.generator || "");
      proceduralMapsOnly =
        /gen_facade_maps\.py/i.test(gen) &&
        !/paint_facade_free|free-canvas/i.test(String(man.mode || ""));
    } catch {
      proceduralMapsOnly = false;
    }
  }
  const userWorkspaceDir = path.dirname(dir);
  const collision = detectCrossCaseFacadeReuse({
    userWorkspaceDir,
    caseName,
    caseDir: dir,
    assetsDir,
    paintScriptPath,
  });
  const facadeMapsCollideWithSibling = collision.collisions.length > 0;
  const facadeCollisionReasons = collision.reasons;
  const referenceCollidesWithSibling = collision.referenceHits.length > 0;
  const factoryCollidesWithSibling = collision.factoryCollides;
  const structuralPartsCollidesWithSibling = collision.structuralPartsCollides;
  const formTodoRaw =
    formTodoBase ||
    factoryCollidesWithSibling ||
    collision.collisions.some((c) => c.kind === "factory-form-recipe");
  // Phase lock: material+ SCULPT_PASS must not reopen form gates.
  let formTodo = isPastFormPass(sculptPass) ? false : formTodoRaw;
  const paintSrc = hasCasePaintScript
    ? fs.readFileSync(paintScriptPath, "utf8")
    : "";
  // Case-dir paint is enough; sibling clone caught by facadeUniqueness. Embedding
  // caseName in paint source is optional (short free-paint scripts often omit it).
  const paintMentionsCase = !hasCasePaintScript || paintSrc.trim().length > 40;
  const paintIgnoresFacadeParams = hasCasePaintScript
    ? paintIgnoresCaseFacadeParams(
        paintSrc,
        path.join(dir, "reviews", "facade-params.json"),
      )
    : false;

  const hasValidMaterialMaps =
    !usesReferenceAsMap &&
    !usesDataUrlAsMap &&
    materialImageCount >= 2 &&
    assetsMapsOnDisk &&
    (!proceduralMapsOnly || hasCasePaintScript) &&
    !facadeMapsCollideWithSibling &&
    !paintIgnoresFacadeParams &&
    paintMentionsCase &&
    missingEvidenceMapList.length === 0;
  let materialTodo =
    /TODO\s+material/i.test(content) ||
    !materialSection.trim() ||
    materialStyleCount < 2 ||
    !hasValidMaterialMaps ||
    assetsPaintedButNotHung ||
    missingEvidenceMapList.length > 0;

  // Accept object form name:'floor' and flat helpers box('floor'|box(root,'floor').
  const hasGroundFloor =
    /name:\s*['"]floor['"]/.test(content) ||
    /\bbox\s*\(\s*['"]floor['"]/.test(content) ||
    /\bbox\s*\(\s*[^,)]+\s*,\s*['"]floor['"]/.test(content);

  const hasFullSolidClay =
    !isEditorHandoff &&
    /new\s+THING\.Box\(\s*12\s*,\s*18\s*,\s*10/.test(content) &&
    /name:\s*['"]box-demo['"]/.test(content) &&
    !hasMassDecomposition;
  const likelyOccluded =
    !structuralTodo && hasFullSolidClay && thingConstructorCount > 2;

  // This ThingJS UMD wants Cylinder({ radiusTop, radiusBottom, height, … }).
  // Positional Cylinder(r,…) throws / mis-parses → preview never __REVIEW_READY.
  const badCylinderCall =
    /new\s+THING\.Cylinder\(\s*([0-9.]+)\s*,/.test(content) ||
    /new\s+THING\.Cylinder\(\s*([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*(8|12|16|24|32|64)\s*,/.test(
      content,
    );
  // ThingJS UMD used here has Object3D, not Group — Group crashes preview → capture timeout.
  const badGroupCall = /new\s+THING\.Group\s*\(/.test(content);

  const volumeCount = countFactoryBoxVolumes(content);
  const pastStructural = isPastStructuralPass(sculptPass);
  const needsStructuralWorkRaw =
    !exists ||
    structuralTodo ||
    badCylinderCall ||
    badGroupCall ||
    needsStructuralPartsManifest ||
    structuralPartsCollidesWithSibling ||
    factoryCollidesWithSibling ||
    // Regex split is a fallback; parts-list match already proves decomposition.
    (!hasMassDecomposition && structuralPartsMatchOk !== true) ||
    createsClayBoxDemo ||
    structuralFlatEnvelope ||
    likelyOccluded ||
    // Soft: only require ≥2 volumes when no parts list and craft not proven.
    (structuralPartsMatchOk == null &&
      !legacyCraftOk &&
      volumeCount < 2);
  // Phase lock: form/material SCULPT_PASS must not reopen structural gates.
  const pipelineStages = readPipelineStagesFromDir(dir);
  let needsStructuralWork = pastStructural ? false : needsStructuralWorkRaw;
  if (!pipelineStages.structural) needsStructuralWork = false;
  if (!pipelineStages.form) formTodo = false;
  if (!pipelineStages.material) materialTodo = false;

  const floorTodo =
    !isClientRuntime() &&
    !needsStructuralWork &&
    !formTodo &&
    !materialTodo &&
    exists &&
    !hasGroundFloor;

  const blockoutLikenessRequired = requiresBlockoutLikenessGate(
    root,
    caseName,
    user,
  );
  const pastBlockout = isPastBlockoutPass(sculptPass);
  // Soft-read likeness even when hard gate is off (tips only).
  const likenessReadSoft = readBlockoutLikeness(
    root,
    caseName,
    user,
    pastBlockout ? null : (st?.mtimeMs ?? null),
  );
  // Past blockout: ignore factory-mtime stale check so structural/form writes
  // cannot flip likeness to false and yank the pipeline back to clay.
  const likenessRead = blockoutLikenessRequired
    ? likenessReadSoft
    : {
        ok: true,
        reasons: [] as string[],
        path: likenessReadSoft.path,
        report: likenessReadSoft.report,
      };
  const multiViewBlockout = evidenceElevations.length >= 2;
  let blockoutLikenessOk = pastBlockout
    ? Boolean(likenessReadSoft.report?.ok ?? likenessReadSoft.ok)
    : blockoutLikenessRequired
      ? likenessRead.ok
      : true;
  let blockoutLikenessReasons = pastBlockout
    ? ([] as string[])
    : blockoutLikenessRequired
      ? [...likenessRead.reasons]
      : ([] as string[]);
  let blockoutLikenessFixHints = filterBlockoutFixHintsForEvidence(
    dir,
    Array.isArray(likenessReadSoft.report?.fixHints)
      ? likenessReadSoft.report!.fixHints!.map(String)
      : [],
  );
  // Multi-view: capture-only bare silhouette pass is not enough when divine
  // rejects and edge barely clears — unless core family (obj/aspect/scale) already OK
  // (oblique refs often tank edge/IoU; score v3.1 already relaxes that path).
  if (
    blockoutLikenessRequired &&
    !pastBlockout &&
    multiViewBlockout &&
    blockoutLikenessOk &&
    likenessRead.report
  ) {
    const edge = Number(likenessRead.report.edgeOverlap ?? 1);
    const divine = String(likenessRead.report.divineVerdict || "");
    const coreOk = likenessRead.report.coreFamilyOk === true;
    if (divine === "reject" && edge < 0.18 && !coreOk) {
      blockoutLikenessOk = false;
      blockoutLikenessReasons = [
        `多视角案：对齐视口剪影仅擦线（edge=${edge.toFixed(3)}）且 divine reject — 须结合 front/rear/left/right 全部证据重做体块，禁止只摹第一张/capture`,
        ...blockoutLikenessReasons,
      ];
      blockoutLikenessFixHints = [
        "打开全部视角缩略图：正/背定宽与分段，左/右定进深与翼楼；改完重新 capture blockout。",
        ...blockoutLikenessFixHints,
      ];
    }
  }
  const envelopeSummary = loadCaseEnvelopeSummary(dir);
  const cameraGate = pastBlockout
    ? { unlocked: false, reasons: [] as string[] }
    : detectBlockoutCameraUnlocked(content);
  const geometryGate = pastBlockout
    ? { ok: true, reasons: [] as string[], fixHints: [] as string[] }
    : evaluateBlockoutGeometryGate(content);
  // Geometry rule: multi-view depth from side photos (always hard in AI blockout).
  const multiViewMass = pastBlockout
    ? { ok: true, issues: [] as string[], fixHints: [] as string[] }
    : assessBlockoutMultiViewMass({
        caseDirPath: dir,
        aabb: envelopeSummary?.aabb ?? null,
        scriptContent: content,
      });
  if (cameraGate.unlocked) {
    blockoutLikenessReasons = [
      ...cameraGate.reasons,
      ...blockoutLikenessReasons,
    ];
    blockoutLikenessFixHints = [
      "先锁 Orthographic + orthoDistance 对齐参考俯视/转角，禁止透视下拧盒子",
      ...blockoutLikenessFixHints,
    ];
  }
  if (!geometryGate.ok) {
    blockoutLikenessReasons = [
      ...geometryGate.reasons,
      ...blockoutLikenessReasons,
    ];
    blockoutLikenessFixHints = [
      ...geometryGate.fixHints,
      ...blockoutLikenessFixHints,
    ];
  }
  if (!multiViewMass.ok) {
    blockoutLikenessReasons = [
      ...multiViewMass.issues,
      ...blockoutLikenessReasons,
    ];
    blockoutLikenessFixHints = [
      ...multiViewMass.fixHints,
      ...blockoutLikenessFixHints,
    ];
  }
  const blockoutLikenessPath = likenessReadSoft.path;
  const familyMismatch =
    pastBlockout || !blockoutLikenessRequired
      ? { mismatch: false, reason: null as string | null }
      : detectBlockoutFamilyMismatch(content, blockoutLikenessReasons);
  const blockoutFamilyMismatch = familyMismatch.mismatch;
  const blockoutFamilyMismatchReason = familyMismatch.reason;
  // Phase lock: once SCULPT_PASS left blockout, blockoutTodo stays false (no reverse).
  // Hard gate = Orthographic camera + geometry (+ optional silhouette if flag on).
  const blockoutTodo = pastBlockout
    ? false
    : Boolean(
        factoryBootBroken ||
          cameraGate.unlocked ||
          !geometryGate.ok ||
          blockoutFamilyMismatch ||
          (blockoutLikenessRequired && !blockoutLikenessOk) ||
          !multiViewMass.ok,
      );

  const blockoutSoftWarnings: string[] = [];
  if (
    !pastBlockout &&
    !blockoutLikenessRequired &&
    likenessReadSoft.report &&
    likenessReadSoft.ok === false
  ) {
    blockoutSoftWarnings.push(
      `软提示（剪影不硬拦）：${(likenessReadSoft.reasons || []).slice(0, 2).join("；") || "cmp 剪影偏差"}；过关看相机 Orthographic + 几何规则`,
    );
  }
  if (
    blockoutWeak &&
    !factoryBootBroken &&
    !(blockoutLikenessRequired && blockoutLikenessOk)
  ) {
    blockoutSoftWarnings.push(
      "软提示（不拦）：盒数偏少/命名仍像 stub；以相机锁与几何规则为准，勿为凑 ≥5 盒空加无关竖条",
    );
  }
  if (blockoutWingAsymmetric && blockoutWingAsymmetryReason) {
    blockoutSoftWarnings.push(
      `软提示（不拦）：${blockoutWingAsymmetryReason}；高塔+矮楼请按 cmp 改进深，勿被同高误导`,
    );
  }
  if (pastBlockout && multiViewBlockout && blockoutLikenessRequired) {
    const lateMass = assessBlockoutMultiViewMass({
      caseDirPath: dir,
      aabb: envelopeSummary?.aabb ?? null,
      scriptContent: content,
    });
    if (!lateMass.ok) {
      blockoutSoftWarnings.push(
        `软提示（体块已过但多视角进深可疑）：${lateMass.issues.slice(0, 2).join("；")}；建议回体块按侧立面加厚后再推进`,
      );
    }
  }

  const formSoftWarnings: string[] = [];
  if (formSparseMullionNoise) {
    formSoftWarnings.push(
      "软提示（不拦）：稀疏 mullion/groove 像假窗格噪声；密网格留给材质，造型保留 tower/crown/podium 分面即可",
    );
  }
  if (formFacadeZoningMissing && !fullFacades) {
    formSoftWarnings.push(
      "软提示（不拦）：建议 facade-tower + facade-podium/base/crown 分区命名；不因缺分区硬拦",
    );
  }
  if (formLacksRelief) {
    formSoftWarnings.push(
      "软提示（不拦）：facade/form 分面偏少；对照参考补分区，勿空加无关竖条凑数",
    );
  }
  if (evidenceElevations.length >= 2 && missingEvidenceFacadeList.length) {
    formSoftWarnings.push(
      `多视角证据：缺 facade 分面 ${missingEvidenceFacadeList.join(",")}（须按证据图补齐）`,
    );
  }

  let previewPass = "structural-pass";
  if (blockoutTodo) {
    previewPass = "blockout";
  } else if (!needsStructuralWork && !formTodo && !materialTodo) {
    previewPass = "material-pass";
  } else if (!needsStructuralWork && !formTodo) {
    previewPass = "form-refinement";
  } else if (!needsStructuralWork) {
    previewPass = "form-refinement";
  }

  return {
    case: caseName,
    factoryPath: `${workspaceCaseRel(user, caseName)}/src/createThingModel.js`,
    exists,
    bytes: content.length,
    mtimeMs: st?.mtimeMs ?? null,
    sculptPass,
    blockoutWeak,
    blockoutTodo,
    blockoutFamilyMismatch,
    blockoutFamilyMismatchReason,
    factoryBootBroken,
    factoryBootBrokenReasons,
    blockoutWingAsymmetric,
    blockoutWingAsymmetryReason,
    blockoutSoftWarnings,
    formSoftWarnings,
    blockoutLikenessRequired,
    blockoutLikenessOk,
    blockoutLikenessReasons,
    blockoutLikenessFixHints,
    blockoutLikenessPath,
    thingConstructorCount,
    structuralTodo,
    formTodo,
    materialTodo,
    hasGroundFloor,
    floorTodo,
    usesReferenceAsMap,
    usesDataUrlAsMap,
    hasCanvasMaps,
    hasAssetsMaps,
    assetsMapsOnDisk,
    assetsPaintedButNotHung,
    missingEvidenceFacades: missingEvidenceFacadeList,
    missingEvidenceMaps: missingEvidenceMapList,
    evidenceElevations,
    missingAssetMaps,
    facadeMapsCollideWithSibling,
    facadeCollisionReasons,
    referenceCollidesWithSibling,
    factoryCollidesWithSibling,
    structuralPartsCollidesWithSibling,
    paintIgnoresFacadeParams,
    facadeSealsRecess,
    formLacksRelief,
    formSparseMullionNoise,
    formOccludesStructure,
    formReliefCount,
    hasFullSolidClay,
    likelyOccluded,
    needsStructuralWork,
    hasMassDecomposition,
    structuralFlatEnvelope,
    structuralBelowEStandard,
    structuralCueKinds,
    structuralCueMeshCount,
    structuralLayeredPodium,
    structuralCraftOk,
    shaftRecessRatio,
    hasStructuralPartsManifest,
    needsStructuralPartsManifest,
    structuralPartsMatchOk,
    structuralPartsReasons,
    structuralPartsSoftWarnings,
    formThingCount,
    materialStyleCount,
    materialImageCount,
    previewPass,
    previewUrl: publicCasePreviewUrl(caseName, previewPass, user),
    factoryExcerpt: content.slice(0, 3500),
  };
}

export async function beginCaseContinue(params: {
  root?: string;
  userId: string;
  caseName: string;
  editorPort?: number;
}): Promise<Record<string, unknown>> {
  const root = requireRoot(params.root);
  const user = assertUserId(params.userId);
  const caseName = params.caseName;
  const editorPort = params.editorPort ?? 8787;
  const bundle = getContinueBundle(root, caseName, user);

  const caseFull = caseDir(root, caseName, user);
  // CAD: deterministic pipeline (do not inject img2blender mandatory steps).
  if (
    readModelingBackendFromDir(caseFull) === "blender" &&
    readProjectKindFromDir(caseFull) === "cad"
  ) {
    return {
      ...bundle,
      modelingBackend: "blender",
      projectKind: "cad",
      equipmentMode: false,
      hint: "CAD P1：run_cad2blender_pipeline → derive_cad_semantics → continue_cad2blender_case",
      mandatory: {
        mustWriteFactory: false,
        mustWriteScript: false,
        mustCapture: false,
        mustReview: false,
        nextTool: "derive_cad_semantics",
        skill: "cad2blender",
      },
    };
  }

  // Blender backend: four-pass CLI pipeline (no ThingJS factory / Playwright).
  if (readModelingBackendFromDir(caseFull) === "blender") {
    const bi = inspectBlenderCase({
      caseDir: caseFull,
      userId: user,
      caseName,
    });
    const mandatory = blenderMandatorySteps(bi, caseFull);
    const equipment = isEquipmentCase(caseFull);
    const eqParts = equipment ? readEquipmentPartsFromDir(caseFull) : null;
    const hasEqParts =
      Boolean(eqParts) &&
      ((eqParts?.primaryList.length || 0) > 0 ||
        (eqParts?.midList.length || 0) > 0);
    return {
      ...bundle,
      modelingBackend: "blender",
      projectKind: equipment ? "equipment" : readProjectKindFromDir(caseFull),
      equipmentMode: equipment,
      editorPreviewUrl: bi.previewUrl,
      previewPass: bi.previewPass,
      inspect: {
        ...(typeof bundle.inspect === "object" && bundle.inspect
          ? bundle.inspect
          : {}),
        ...bi,
      },
      needsStageReview: bi.needsStageReview,
      stageReviewPending: bi.stageReviewPending,
      gateFailed: bi.gateFailed,
      nextPass: bi.nextPass,
      hint: bi.hint,
      mandatory: {
        ...mandatory,
        mustWriteFactory: mandatory.mustWriteScript,
        structuralPartsPath: equipment
          ? EQUIPMENT_PARTS_REL
          : STRUCTURAL_PARTS_REL,
        hasStructuralPartsManifest: equipment
          ? hasEqParts
          : bi.hasStructuralPartsManifest,
        equipmentPartsPath: equipment ? EQUIPMENT_PARTS_REL : undefined,
        hasEquipmentPartsManifest: equipment ? hasEqParts : undefined,
        needsStageReview: bi.needsStageReview,
        stageReviewPending: bi.stageReviewPending,
      },
    };
  }

  const inspect = (bundle.inspect as ReturnType<typeof inspectFactory>) ??
    inspectFactory(root, caseName, user, editorPort);

  // Fix stale handoff copy that still says「尚无 reference」after project-create upload.
  const refFull = path.join(caseDir(root, caseName, user), "reference.png");
  const diskHasRef =
    fs.existsSync(refFull) && fs.statSync(refFull).size >= 8_000;
  if (diskHasRef) {
    const contPath = path.join(caseDir(root, caseName, user), "AGENT_CONTINUE.md");
    const handoffPath = path.join(
      caseDir(root, caseName, user),
      "reviews",
      "editor-handoff.json",
    );
    if (fs.existsSync(contPath)) {
      const md = fs.readFileSync(contPath, "utf8");
      if (/尚无\s*`?reference\.png`?/.test(md)) {
        fs.writeFileSync(
          contPath,
          md
            .replace(
              /⚠️\s*尚无\s*`reference\.png`[^\n]*/g,
              "参考图已就位：`reference.png` + 可选 `references/*`（壳内拆分要对照图）。",
            )
            .replace(
              /尚无\s*`reference\.png`[^\n]*/g,
              "参考图已就位：`reference.png` + 可选 `references/*`（壳内拆分要对照图）。",
            ),
          "utf8",
        );
      }
    }
    if (fs.existsSync(handoffPath)) {
      try {
        const hj = JSON.parse(fs.readFileSync(handoffPath, "utf8")) as Record<
          string,
          unknown
        >;
        if (hj.hasReference === false) {
          hj.hasReference = true;
          const instr = String(hj.agentInstructions || "");
          hj.agentInstructions = instr.includes("Internal mass split must follow")
            ? instr
            : `Continue ${workspaceCaseRel(user, caseName)}. Envelope frozen from editor (overall W·D·H). Internal mass split must follow reference.png / references. Start at structural-pass; then form-refinement; then material-pass.`;
          fs.writeFileSync(
            handoffPath,
            `${JSON.stringify(hj, null, 2)}\n`,
            "utf8",
          );
        }
      } catch {
        /* ignore */
      }
    }
  }

  // Correct misleading status when still on weak blockout / camera-geometry fail
  if (inspect.blockoutTodo) {
    const likenessHint = inspect.factoryBootBroken
      ? `factory 无法启动预览：${(inspect.factoryBootBrokenReasons || []).slice(0, 2).join("；")}`
      : `体块未过：${(inspect.blockoutLikenessReasons || []).slice(0, 2).join("；") || "须 Orthographic + 有效几何"}。fixHints：${(inspect.blockoutLikenessFixHints || []).slice(0, 2).join("；") || "先锁相机再改盒子"}。禁止写 handoff。`;
    await runCli({
      root,
      script: "scripts/write_task_status.py",
      args: [
        "--workspace",
        workspaceCaseRel(user, caseName),
        "--pass-id",
        "blockout",
        "--round",
        "1",
        "--state",
        "modifying",
        "--label",
        inspect.factoryBootBroken
          ? `体块未过：factory 无法启动预览 — ${(inspect.factoryBootBrokenReasons || []).slice(0, 1).join("")}`
          : "体块未过：剪影对照不像（按 fixHints / cmp 改，禁止手写 fidelity）",
        "--message-kind",
        "action",
        "--message-title",
        "TModel 续做",
        "--message",
        `${likenessHint} 打开 cmp-blockout → 抬高翼/塔、缩底盘、入口凹进 → write → capture blockout。`,
      ],
    });
  } else if (inspect.needsStructuralWork) {
    await runCli({
      root,
      script: "scripts/write_task_status.py",
      args: [
        "--workspace",
        workspaceCaseRel(user, caseName),
        "--pass-id",
        "structural-pass",
        "--round",
        "1",
        "--state",
        "modifying",
        "--label",
        "结构修改中（等待写入 factory）",
        "--message-kind",
        "action",
        "--message-title",
        "TModel 续做",
        "--message",
        "handoff 后结构未达标。须改 createThingModel.js：先 derive（凹凸按参考图，无百分比硬指标），再按清单建 mass/cue；禁止只 inset；禁止把该凸做成凹。",
      ],
    });
  }

  return {
    ...bundle,
    editorPreviewUrl: inspect.previewUrl,
    previewPass: inspect.previewPass,
    inspect,
    mandatory: {
      autoPipeline: true,
      mustWriteFactory:
        inspect.needsStructuralWork ||
        inspect.formTodo ||
        inspect.materialTodo ||
        inspect.floorTodo,
      forbidden: [
        "只更新 task-status / pipeline-status 却不改 createThingModel.js",
        "只口头描述而不调用 write_img2thingjs_case_file",
        "保留 box-demo 实心粘土 + 表面 cue 就宣称结构完成",
        "无参考图依据却发明 mass-tower-crown1/2 大退台 / 独立侧栋（套固定配方）",
        "new THING.Group（用 Object3D）；Cylinder 须对象参数 {radiusTop,radiusBottom,height,…}，禁止 Cylinder(r,h,{…})",
        "无 reviews/structural-parts.json 就写结构/冲材质（须先 derive 看图清单）",
        "structural-parts 写了 present:false 的 crown/侧栋却仍建出来",
        "结构阶段按材质/颜色拆 mass 或写配色进清单（只看凹凸/剪影/cue）",
        "structural 另发明绝对尺寸重写外包络（须用编辑器盒子 W·H·D × 比例；凹进=壳内 inset）",
        "弄错 ThingJS 轴：Box(w,h,d) 为 X宽 Y高 Z深；禁止把高度写到 Z",
        "只把 box-demo/blockout-* 改名 mass-*、无可见架空/退进/分层就宣称结构过关",
        "只调 RECESS、无视参考图清单就宣称结构过关",
        "结构门禁未过就冲材质；或过关后死守「不改已过关的结构」",
        "hygieneOk=false / captureOk=false / facadeSealsRecess / formOccludesStructure / Todo 未清时进入下一档",
        "facade-podium-front 满宽贴在 EXT 外皮封死柱廊凹进",
        "造型薄板/relief 盖住结构退台：冠部仍按塔身外包络封壳，或 full-depth pilaster/厚壳",
        "密窗格楼用 3～15 根 mullion/groove 假窗格（视觉噪音）；或缺少 tower+crown/podium 分面分区",
        "用 reference.png / references/* 当 albedo",
        "复制邻案 createThingModel.js / structural-parts / paint / assets（同参考图也须独立编写；禁止只改 case 名）",
        "读/跑其它 case 的 factory、清单、paint、assets 来「参考效果」",
        "用最少装饰节点糊弄过关",
        "重做 Step A / 改动整体外包络 EXT（可壳内退台/分体）",
      ],
      steps: [
        "load_skill(img2thingjs) + 读 Envelope freeze / structural-parts（参考图清单）",
        "continue_img2thingjs_case",
        `若无 ${STRUCTURAL_PARTS_REL}：先 derive_img2thingjs_structural_parts（注入编辑器 envelope；只看结构几何）写出清单`,
        "structural：从编辑器盒子取 W·H·D，按清单比例做凹凸/分体/cue（Y-up）；禁止另写 20×19×10 这类绝对数 → write → 门禁",
        "交接多盒时对照参考图：并置中庭 ≠ 另一栋楼；清单 present:false 禁止发明",
        "结构对照清单 OK 之前禁止 material；form：薄板贴合各 mass → write → 门禁",
        "material：对照本 case 参考写 paint_facade_free.py（嵌入 facade-params 墙色）→ assets → 挂 facade-*；禁止 gen_facade_maps 终态；禁止复制邻案 paint/assets → write → capture+cmp",
        ...(isClientRuntime()
          ? ([
              "每档 write 后必须 captureOk + 对照 cmp；禁止问要不要做下一档",
              "材质门禁过关即完成（客户端不追加 name:'floor'）；完成给 ?pass=material-pass",
            ] as string[])
          : ([
              "材质门禁过关后立刻加底部楼板：read 当前 factory，若无 name:'floor' 则只追加一块贴地主楼底薄板（对齐主楼 W×D，厚≈0.2，y≈0.1），禁止重做结构/造型/贴图 → write",
              "每档 write 后必须 captureOk + 对照 cmp；禁止问要不要做下一档",
              "完成给 ?pass=material-pass（须已有 name:'floor'）",
            ] as string[])),
      ],
      structuralPartsPath: STRUCTURAL_PARTS_REL,
      hasStructuralPartsManifest: inspect.hasStructuralPartsManifest,
      structuralPartsReasons: inspect.structuralPartsReasons,
      structuralPartsSoftWarnings: inspect.structuralPartsSoftWarnings,
    },
  };
}

export async function afterFactoryWrite(params: {
  root?: string;
  userId: string;
  caseName: string;
  editorPort?: number;
  /** 关连跑局改：跳过截图门禁与下一档推进，避免「为过门禁」整案重写 */
  localPatch?: boolean;
}): Promise<
  FactoryInspect & {
    statusCli?: string;
    pipelineCli?: string;
    nextPass?: string | null;
    gateFailed?: boolean;
  }
> {
  const root = requireRoot(params.root);
  const user = assertUserId(params.userId);
  const localPatch = params.localPatch === true;
  let inspect = inspectFactory(
    root,
    params.caseName,
    user,
    params.editorPort ?? 8787,
  );

  const hygiene = await runGeometryHygiene(root, params.caseName, user);
  inspect = {
    ...inspect,
    hygieneOk: hygiene.ok,
    hygieneReport: hygiene.report.slice(0, 4000),
  };

  let passId = "structural-pass";
  let label = `factory 已更新（THING×${inspect.thingConstructorCount}）`;
  let nextPass: string | null = null;
  let state: "built" | "modifying" = "built";
  let currentPass = "structural-pass";
  let completedPasses = ["blockout"];
  let previewPass = "structural-pass";
  let gateFailed = false;
  let gateReasons: string[] = [];

  if (localPatch) {
    passId = "local-patch";
    state = "modifying";
    label = "局改已写入（不推进 form/material，不跑连跑截图）";
    nextPass = null;
    currentPass = "local-patch";
    completedPasses = ["blockout"];
    previewPass = "structural-pass";
    inspect = {
      ...inspect,
      captureOk: true,
      capturePass: "local-patch-skipped",
      capturePath: null,
      cmpPath: null,
      captureReport:
        "localPatch=true：跳过 Playwright 截图，避免门禁驱动整案重写",
    };
    const ws = workspaceCaseRel(user, params.caseName);
    const statusCli = await runCli({
      root,
      script: "scripts/write_task_status.py",
      args: [
        "--workspace",
        ws,
        "--pass-id",
        passId,
        "--round",
        "1",
        "--state",
        state,
        "--label",
        label,
        "--message-kind",
        "action",
        "--message-title",
        "局改已写入",
        "--message",
        `局改完成，不推进下一档。请硬刷新 ${inspect.previewUrl}`,
      ],
    });
    return {
      ...inspect,
      statusCli,
      nextPass: null,
      gateFailed: false,
      previewUrl: inspect.previewUrl,
    };
  }

  // Hard gate: camera unlock / geometry / boot broken cannot skip to structural.
  if (inspect.blockoutTodo) {
    passId = "blockout";
    state = "modifying";
    label = inspect.factoryBootBroken
      ? `体块未过：factory 无法启动预览（会卡 loading / capture 必败）— ${(inspect.factoryBootBrokenReasons || []).slice(0, 2).join("；")}`
      : inspect.blockoutFamilyMismatch
        ? `体块未过：与参考剪影不符 — ${inspect.blockoutFamilyMismatchReason || "对照 cmp 按参考重分体"}`
      : `体块未过：${(inspect.blockoutLikenessReasons || []).slice(0, 2).join("；") || "须 Orthographic + 有效几何"}；${(inspect.blockoutLikenessFixHints || []).slice(0, 1).join("") || "先锁相机再改盒子"}；禁止写 handoff`;
    nextPass = "blockout";
    currentPass = "blockout";
    completedPasses = [];
    previewPass = "blockout";
    gateFailed = true;
    gateReasons.push(
      inspect.factoryBootBroken
        ? "factoryBootBroken"
        : inspect.blockoutFamilyMismatch
          ? "blockoutFamilyMismatch"
          : "blockoutCameraOrGeometry",
    );
  } else if (inspect.needsStructuralWork || inspect.structuralTodo) {
    passId = "structural-pass";
    state = "modifying";
    const wingSoft =
      Array.isArray(inspect.blockoutSoftWarnings) &&
      inspect.blockoutSoftWarnings.length
        ? `（软提示不拦：${inspect.blockoutSoftWarnings[0]}）`
        : "";
    label = inspect.needsStructuralPartsManifest
      ? `结构未过：须先看参考图写出 ${STRUCTURAL_PARTS_REL}（derive_img2thingjs_structural_parts），再按清单建 mass/cue`
      : inspect.structuralPartsCollidesWithSibling
        ? `结构未过（禁止串案）：structural-parts 与不同参考图的邻案同构 — ${(inspect.facadeCollisionReasons || []).find((r) => r.includes("structural-parts")) || "请对本案参考重新 derive"}`
      : inspect.factoryCollidesWithSibling
        ? `结构未过（禁止串案）：${(inspect.facadeCollisionReasons || []).filter((r) => /createThingModel|structural-pass|form-refinement/.test(r)).slice(0, 2).join("；") || "factory 与邻案撞车，须本 case 独立重写"}`
      : inspect.structuralPartsMatchOk === false
        ? `结构未过（对照参考图清单）：${(inspect.structuralPartsReasons || []).slice(0, 3).join("；") || "parts mismatch"}`
        : inspect.structuralBelowEStandard || inspect.structuralFlatEnvelope
          ? `结构未过（缺清单匹配）：derive 后按 mass/cue 建；凹进比例不硬拦（现≈${(inspect.shaftRecessRatio * 100).toFixed(1)}% 仅提示）；凸按 protrusionHints；cue=${inspect.structuralCueMeshCount}`
          : `结构未过：须壳内按参考图重建 mass-*（主量+基座/中庭等）；禁止只留 box-demo+cue；禁止无图发明 crown 退台${wingSoft}`;
    nextPass = "structural-pass";
    currentPass = "structural-pass";
    completedPasses = ["blockout"];
    previewPass = "structural-pass";
  } else if (inspect.formTodo) {
    passId = "form-refinement";
    state = "modifying";
    const softBits = [
      ...(Array.isArray(inspect.structuralPartsSoftWarnings)
        ? inspect.structuralPartsSoftWarnings
        : []),
      ...(Array.isArray(inspect.formSoftWarnings) ? inspect.formSoftWarnings : []),
    ].slice(0, 2);
    const softNote = softBits.length
      ? `（${softBits.join("；")}）`
      : "";
    label = inspect.facadeSealsRecess
      ? "造型未过：facade-podium-front 封死柱廊/凹进，须退到 inset 深度或开洞"
      : inspect.formOccludesStructure
        ? "造型未过：薄板/relief 盖住结构退台——冠部跟 crown2 小体量贴皮，删除 full-depth pilaster/厚壳"
        : inspect.formLacksRelief
          ? `造型未过：facade/form 分面仍偏少（现≈${inspect.formThingCount}），对照参考补 tower/podium/crown 分区${softNote}`
          : Array.isArray(inspect.missingEvidenceFacades) &&
              inspect.missingEvidenceFacades.length
            ? `造型未过：多视角证据缺分面 ${inspect.missingEvidenceFacades.join(",")}；按 rear/left/right 证据图补 facade-*${softNote}`
          : `造型未过：须 facade-* 分面（tower/crown/podium）${softNote}`;
    nextPass = "form-refinement";
    currentPass = "form-refinement";
    completedPasses = ["blockout", "structural-pass"];
    previewPass = "form-refinement";
  } else if (inspect.materialTodo) {
    passId = "material-pass";
    state = "modifying";
    label = inspect.usesReferenceAsMap
      ? "材质未过：禁止 reference.png/references 直链；对照参考自绘 → assets → 挂 facade-*"
      : inspect.usesDataUrlAsMap
        ? "材质未过：禁止 data:/toDataURL 直挂；须写入 ./assets/*.png 再挂"
      : inspect.facadeMapsCollideWithSibling
        ? `材质未过（禁止串案）：${(inspect.facadeCollisionReasons || []).slice(0, 2).join("；") || "与邻案 reference/paint/assets 撞车"}`
        : inspect.paintIgnoresFacadeParams
          ? "材质未过：paint_facade_free.py 未嵌入本 case facade-params 的 front.wall RGB；禁止照搬邻案配方"
      : inspect.assetsPaintedButNotHung
        ? "材质未过：assets 已有贴图但 factory 未挂；立刻 write 挂 ./assets/… + SCULPT_PASS=material-pass；禁止只跑 CLI"
      : Array.isArray(inspect.missingEvidenceMaps) &&
          inspect.missingEvidenceMaps.length
        ? `材质未过：多视角证据缺分面贴图 ${inspect.missingEvidenceMaps.join(",")}；须按证据图分面自绘并挂到对应 facade-*，禁止四面共用一张正面图`
      : !inspect.assetsMapsOnDisk
        ? "材质未过：写 paint_facade_free.py 对照参考分面自绘 → ./assets/ → 挂 facade-*"
        : "造型完成 → 打磨材质（须 case 自绘；禁止 gen_facade_maps 冲孔终态 / 禁止搬邻案 assets）";
    nextPass = "material-pass";
    currentPass = "material-pass";
    completedPasses = ["blockout", "structural-pass", "form-refinement"];
    previewPass = "material-pass";
  } else if (inspect.floorTodo) {
    passId = "material-pass";
    state = "modifying";
    label =
      "材质已过：须在主楼底部追加 name:\"floor\" 薄板（贴地、对齐主楼外包络 W×D，厚≈0.2）；禁止重做结构/造型/贴图";
    nextPass = "material-pass";
    currentPass = "material-pass";
    completedPasses = ["blockout", "structural-pass", "form-refinement"];
    previewPass = "material-pass";
  } else {
    passId = "material-pass";
    state = "built";
    label = `主流程完成（结构+造型+材质）THING×${inspect.thingConstructorCount}`;
    nextPass = null;
    currentPass = "material-pass";
    completedPasses = [
      "blockout",
      "structural-pass",
      "form-refinement",
      "material-pass",
    ];
    previewPass = "material-pass";
  }

  // Capture the pass we claim to be on / just unlocked for QC (hard before advance).
  // Skip Playwright when factory cannot even boot — burns captureBlockHits otherwise.
  const capturePassId = previewPass;
  const cap = inspect.factoryBootBroken
    ? {
        captureOk: false,
        capturePass: capturePassId,
        capturePath: null as string | null,
        cmpPath: null as string | null,
        captureReport: `跳过 Playwright：factory 无法启动预览 — ${(inspect.factoryBootBrokenReasons || []).join("；")}`,
      }
    : await captureCasePreview({
        root,
        userId: user,
        caseName: params.caseName,
        passId: capturePassId,
        factoryMtimeMs: inspect.mtimeMs,
        scoreBlockout: capturePassId === "blockout",
      });

  // Re-inspect after capture so blockout-likeness.json is reflected.
  const post = inspectFactory(
    root,
    params.caseName,
    user,
    params.editorPort ?? 8787,
  );
  inspect = {
    ...post,
    hygieneOk: hygiene.ok,
    hygieneReport: hygiene.report.slice(0, 4000),
    captureOk: cap.captureOk,
    capturePass: cap.capturePass,
    capturePath: cap.capturePath,
    cmpPath: cap.cmpPath,
    captureReport: cap.captureReport,
  };

  // If camera/geometry still failing, pin status back to blockout.
  if (inspect.blockoutTodo) {
    passId = "blockout";
    state = "modifying";
    label = inspect.factoryBootBroken
      ? `体块未过：factory 无法启动预览 — ${(inspect.factoryBootBrokenReasons || []).slice(0, 2).join("；")}`
      : inspect.blockoutFamilyMismatch
        ? `体块未过：与参考剪影不符 — ${inspect.blockoutFamilyMismatchReason || "对照 cmp 按参考重分体"}`
      : `体块未过：${(inspect.blockoutLikenessReasons || []).slice(0, 2).join("；") || "须 Orthographic + 有效几何"}；${(inspect.blockoutLikenessFixHints || []).slice(0, 1).join("") || "先锁相机再改盒子"}；禁止写 handoff`;
    nextPass = "blockout";
    currentPass = "blockout";
    completedPasses = [];
    previewPass = "blockout";
    gateFailed = true;
    if (
      !gateReasons.includes("factoryBootBroken") &&
      !gateReasons.includes("blockoutFamilyMismatch") &&
      !gateReasons.includes("blockoutCameraOrGeometry")
    ) {
      gateReasons.push(
        inspect.factoryBootBroken
          ? "factoryBootBroken"
          : inspect.blockoutFamilyMismatch
            ? "blockoutFamilyMismatch"
            : "blockoutCameraOrGeometry",
      );
    }
  }

  // Hygiene failure blocks advancing / completion — stay on current pass
  if (!hygiene.ok) {
    gateFailed = true;
    gateReasons.push("hygieneOk=false");
    state = "modifying";
    if (nextPass === null) {
      nextPass = "material-pass";
      passId = "material-pass";
      currentPass = "material-pass";
      completedPasses = ["blockout", "structural-pass", "form-refinement"];
      previewPass = "material-pass";
    }
    label = `几何卫生未过，禁止进下一档：请按 hygiene 报告修正后重写 ${passId}`;
  }

  // Screenshot QC: cannot mark pass complete / advance without fresh render+cmp
  if (!cap.captureOk) {
    gateFailed = true;
    gateReasons.push(
      inspect.factoryBootBroken ? "factoryBootBroken" : "captureOk=false",
    );
    state = "modifying";
    // Roll back "completed" claim: stay on the pass we were validating
    if (inspect.blockoutTodo || inspect.factoryBootBroken) {
      nextPass = "blockout";
      passId = "blockout";
      currentPass = "blockout";
      completedPasses = [];
      previewPass = "blockout";
    } else if (inspect.needsStructuralWork) {
      nextPass = "structural-pass";
      passId = "structural-pass";
      currentPass = "structural-pass";
      completedPasses = ["blockout"];
      previewPass = "structural-pass";
    } else if (inspect.formTodo || inspect.facadeSealsRecess) {
      nextPass = "form-refinement";
      passId = "form-refinement";
      currentPass = "form-refinement";
      completedPasses = ["blockout", "structural-pass"];
      previewPass = "form-refinement";
    } else if (inspect.materialTodo) {
      nextPass = "material-pass";
      passId = "material-pass";
      currentPass = "material-pass";
      completedPasses = ["blockout", "structural-pass", "form-refinement"];
      previewPass = "material-pass";
    } else {
      // Would have completed — block until capture of material-pass succeeds
      nextPass = "material-pass";
      passId = "material-pass";
      currentPass = "material-pass";
      completedPasses = ["blockout", "structural-pass", "form-refinement"];
      previewPass = "material-pass";
    }
    label = inspect.factoryBootBroken
      ? `截图跳过（${capturePassId}）：factory 无法启动预览 — ${(inspect.factoryBootBrokenReasons || []).slice(0, 2).join("；")}。须 ESM export + new THING.Box(w,h,d,{parent}) 重写后再 capture`
      : `截图验收未过（${capturePassId}），禁止进下一档：需 Playwright 产出 renders/${capturePassId}.png 并对照 cmp`;
  }

  if (inspect.facadeSealsRecess) {
    gateFailed = true;
    gateReasons.push("facadeSealsRecess");
    state = "modifying";
    nextPass = "form-refinement";
    passId = "form-refinement";
    currentPass = "form-refinement";
    completedPasses = ["blockout", "structural-pass"];
    previewPass = "form-refinement";
    label =
      "薄板封死凹进：facade-podium-front 不可落在 EXT 外皮满宽；须退到柱廊 inset 或分段开洞";
  }

  if (inspect.formOccludesStructure) {
    gateFailed = true;
    gateReasons.push("formOccludesStructure");
    state = "modifying";
    nextPass = "form-refinement";
    passId = "form-refinement";
    currentPass = "form-refinement";
    completedPasses = ["blockout", "structural-pass"];
    previewPass = "form-refinement";
    label =
      "造型盖住结构：删除 full-depth relief/厚壳；冠部薄板须贴合 crown2 退台，禁止按塔身外包络封顶";
  }

  const ws = workspaceCaseRel(user, params.caseName);
  const gateMsg = gateReasons.length
    ? `门禁失败: ${gateReasons.join(", ")}。capture=${cap.capturePath ?? "无"} cmp=${cap.cmpPath ?? "无"}。预览 ${inspect.previewUrl}`
    : nextPass
      ? `本档门禁通过后请继续写 ${nextPass}（可多次打磨）。预览 ${inspect.previewUrl}`
      : `请硬刷新 ${inspect.previewUrl} 并对照 reference.png / renders/cmp-${previewPass}.png`;

  const statusCli = await runCli({
    root,
    script: "scripts/write_task_status.py",
    args: [
      "--workspace",
      ws,
      "--pass-id",
      passId,
      "--round",
      "1",
      "--state",
      state,
      "--label",
      label,
      "--message-kind",
      "action",
      "--message-title",
      gateFailed
        ? "质量门禁未过"
        : nextPass
          ? `下一档：${nextPass}`
          : "主流程完成",
      "--message",
      gateMsg,
    ],
  });

  const pipelineCli = await runCli({
    root,
    script: "scripts/write_pipeline_status.py",
    args: [
      "--workspace",
      ws,
      "--bump",
      "--current-pass",
      currentPass,
      "--completed-passes",
      completedPasses.join(","),
      "--preview-pass",
      previewPass,
    ],
  });

  return { ...inspect, statusCli, pipelineCli, nextPass, gateFailed };
}

/**
 * ThingJS stage-review orbit stills (front/rear). Blender cases use
 * ensureStageReviewOrbitRenders in blender.ts instead.
 */
export async function ensureThingJsStageReviewOrbitRenders(params: {
  root: string;
  userId: string;
  caseName: string;
  passId?: string;
}): Promise<{ ok: boolean; paths?: string[]; error?: string }> {
  const base = caseDir(params.root, params.caseName, params.userId);
  const renders = path.join(base, "renders");
  const candidates = ["review-front.png", "review-rear.png", "blockout.png", "blender-preview.png"]
    .map((n) => path.join(renders, n))
    .filter((p) => fs.existsSync(p) && fs.statSync(p).size > 2000);
  if (candidates.length >= 1) {
    return { ok: true, paths: candidates };
  }
  try {
    await captureCasePreview({
      root: params.root,
      userId: params.userId,
      caseName: params.caseName,
      passId: params.passId || "blockout",
    });
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
  const after = ["review-front.png", "review-rear.png", "blockout.png", "blender-preview.png"]
    .map((n) => path.join(renders, n))
    .filter((p) => fs.existsSync(p) && fs.statSync(p).size > 2000);
  if (!after.length) {
    return {
      ok: false,
      error: "ThingJS orbit 截图缺失（renders/ 无可用预览图）",
    };
  }
  return { ok: true, paths: after };
}

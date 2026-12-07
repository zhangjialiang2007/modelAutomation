import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  addCampusUnitReferencesToDir,
  analyzeRooftopAntennasWithLlm,
  beginCaseContinue,
  caseDir,
  completeClientCapture,
  cadPreviewPng,
  createProject,
  parsePipelineStagesFromForm,
  deleteProject,
  resetModelingProgress,
  detectBlenderExecutable,
  getImg2Status,
  isPortOpen,
  listCases,
  listCampusUnitReferenceFilesFromDir,
  peekPendingClientCapture,
  touchClientPreviewAlive,
  readCampusUnitsFromDir,
  readModelingBackendFromDir,
  readProjectKindFromDir,
  resolveWorkflowMode,
  runBlenderCaseBuild,
  saveRooftopAntennasDoc,
  setWorkflowMode,
  startEditor,
  updateProjectReference,
} from "@agent/runtime";
import type { LlmConfig, WorkflowMode } from "@agent/runtime";
import { getDefaultLlmForUser, getRuntime } from "@/lib/runtime";
import { requireApiUser } from "@/lib/requireApiUser";
import { assertUserId, isOpcWorkspaceUser } from "@/lib/auth";
import { getBinding } from "@/lib/opc/bindings";
import { readOpcSessionFromCookieHeader } from "@/lib/opc/session";

function pickLlmOverride(raw: unknown, userId: string): LlmConfig {
  const base = getDefaultLlmForUser(userId);
  // OPC：统一服务端 Key，忽略客户端覆盖
  if (isOpcWorkspaceUser(userId)) {
    return {
      apiKey: base.apiKey,
      baseURL: base.baseURL,
      model: base.model,
    };
  }
  if (!raw || typeof raw !== "object") {
    return {
      apiKey: base.apiKey,
      baseURL: base.baseURL,
      model: base.model,
    };
  }
  const o = raw as Record<string, unknown>;
  return {
    apiKey:
      typeof o.apiKey === "string" && o.apiKey.trim()
        ? o.apiKey.trim()
        : base.apiKey,
    baseURL:
      typeof o.baseURL === "string" && o.baseURL.trim()
        ? o.baseURL.trim()
        : base.baseURL,
    model:
      typeof o.model === "string" && o.model.trim()
        ? o.model.trim()
        : base.model,
  };
}

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function img2FromRuntime() {
  const agent = getRuntime();
  return agent.img2Config;
}

async function saveUploadToTemp(file: File): Promise<string> {
  const buf = Buffer.from(await file.arrayBuffer());
  if (buf.length < 32) throw new Error("参考图文件过小");
  if (buf.length > 25 * 1024 * 1024) throw new Error("参考图不能超过 25MB");
  const ext = path.extname(file.name || "").toLowerCase() || ".png";
  const safeExt = [".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp"].includes(
    ext,
  )
    ? ext
    : ".png";
  const tmp = path.join(
    os.tmpdir(),
    `img2-ref-${Date.now()}-${Math.random().toString(36).slice(2, 8)}${safeExt}`,
  );
  fs.writeFileSync(tmp, buf);
  return tmp;
}

async function saveCadUploadToTemp(file: File): Promise<string> {
  const buf = Buffer.from(await file.arrayBuffer());
  if (buf.length < 64) throw new Error("CAD 文件过小");
  if (buf.length > 80 * 1024 * 1024) throw new Error("CAD 不能超过 80MB");
  const ext = path.extname(file.name || "").toLowerCase();
  const safeExt = [".dxf", ".dwg"].includes(ext) ? ext : ".dxf";
  const tmp = path.join(
    os.tmpdir(),
    `img2-cad-${Date.now()}-${Math.random().toString(36).slice(2, 8)}${safeExt}`,
  );
  fs.writeFileSync(tmp, buf);
  return tmp;
}

function parseProjectKind(
  raw: string,
): "building" | "campus" | "equipment" | "cad" {
  const k = String(raw || "")
    .trim()
    .toLowerCase();
  if (k === "campus") return "campus";
  if (k === "equipment" || k === "device" || k === "industrial") {
    return "equipment";
  }
  if (k === "cad" || k === "cad2blender" || k === "dxf" || k === "dwg") {
    return "cad";
  }
  return "building";
}

async function saveAllReferenceUploads(form: FormData): Promise<string[]> {
  const raw = [
    ...form.getAll("reference"),
    ...form.getAll("references"),
  ].filter((x): x is File => x instanceof File && x.size > 0);
  if (!raw.length) {
    throw new Error("请至少上传一张参考图");
  }
  if (raw.length > 12) {
    throw new Error("一次最多 12 张参考图");
  }
  const tmps: string[] = [];
  try {
    for (const file of raw) {
      tmps.push(await saveUploadToTemp(file));
    }
    return tmps;
  } catch (err) {
    for (const t of tmps) {
      try {
        fs.unlinkSync(t);
      } catch {
        /* ignore */
      }
    }
    throw err;
  }
}

function parseViewpoints(form: FormData, count: number): string[] {
  const fromAll = form
    .getAll("viewpoint")
    .map((x) => String(x || "").trim());
  if (fromAll.length >= count) return fromAll.slice(0, count);
  const raw = String(form.get("viewpoints") || "").trim();
  if (raw) {
    try {
      const arr = JSON.parse(raw) as unknown;
      if (Array.isArray(arr)) {
        return Array.from({ length: count }, (_, i) =>
          String(arr[i] ?? "").trim(),
        );
      }
    } catch {
      /* ignore */
    }
  }
  return Array.from({ length: count }, () => "");
}

const ASSET_MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".bmp": "image/bmp",
  ".svg": "image/svg+xml",
  ".json": "application/json",
  ".glb": "model/gltf-binary",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
};

function resolveSafeCaseAsset(
  root: string,
  userId: string,
  caseName: string,
  relRaw: string,
): string {
  const user = assertUserId(userId);
  const caseSafe = String(caseName || "")
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .slice(0, 64);
  if (!caseSafe) throw new Error("非法 case");
  const rel = String(relRaw || "")
    .replace(/\\/g, "/")
    .replace(/^\/+/, "");
  if (!rel || rel.includes("..")) throw new Error("非法 path");
  const caseRoot = path.resolve(root, "workspace", user, caseSafe);
  const full = path.resolve(caseRoot, ...rel.split("/"));
  const rootWithSep = caseRoot.endsWith(path.sep)
    ? caseRoot
    : caseRoot + path.sep;
  if (full !== caseRoot && !full.startsWith(rootWithSep)) {
    throw new Error("非法 path");
  }
  return full;
}

export async function GET(req: Request) {
  try {
    const userId = await requireApiUser(req);
    const { searchParams } = new URL(req.url);
    const action = searchParams.get("action") || "status";
    const cfg = img2FromRuntime();

    if (action === "asset") {
      if (!cfg.root) {
        return Response.json(
          { error: "未配置 IMG2THINGJS_ROOT" },
          { status: 400 },
        );
      }
      const caseName = searchParams.get("case") || "";
      const rel = searchParams.get("path") || "";
      const owner = searchParams.get("user") || userId;
      // Only allow reading own workspace (client = admin)
      if (owner !== userId) {
        return Response.json({ error: "无权访问" }, { status: 403 });
      }
      let full: string;
      try {
        full = resolveSafeCaseAsset(cfg.root, owner, caseName, rel);
      } catch (err) {
        return Response.json(
          { error: err instanceof Error ? err.message : String(err) },
          { status: 400 },
        );
      }
      if (!fs.existsSync(full) || !fs.statSync(full).isFile()) {
        return Response.json({ error: "文件不存在" }, { status: 404 });
      }
      const ext = path.extname(full).toLowerCase();
      const mime = ASSET_MIME[ext] || "application/octet-stream";
      const buf = fs.readFileSync(full);
      return new Response(buf, {
        status: 200,
        headers: {
          "Content-Type": mime,
          "Cache-Control": "private, max-age=60",
        },
      });
    }

    if (action === "client-capture-pending") {
      if (!cfg.root) {
        return Response.json(
          { error: "未配置 IMG2THINGJS_ROOT" },
          { status: 400 },
        );
      }
      const caseName = String(searchParams.get("case") || "").trim();
      if (!caseName) {
        return Response.json({ error: "缺少 case" }, { status: 400 });
      }
      const dir = caseDir(cfg.root, caseName, userId);
      if (!fs.existsSync(dir)) {
        return Response.json({ ok: true, request: null });
      }
      // Any poll from an open preview = client is alive (skip Playwright wait).
      touchClientPreviewAlive(dir);
      const request = peekPendingClientCapture(dir);
      return Response.json({
        ok: true,
        request,
        views: request?.mode === "orbit"
          ? [
              "front",
              "rear",
              "right",
              "top",
              "corner-front-right",
              "corner-front-left",
            ]
          : undefined,
      });
    }

    if (action === "status") {
      const status = getImg2Status({
        root: cfg.root,
        editorPort: cfg.editorPort,
        userId,
      });
      let editorUp = await isPortOpen(cfg.editorPort);
      let editorError: string | undefined;
      // Keep :8787 on the same img2 root this app lists cases from.
      // A desktop install often leaves an APPDATA editor on this port, which
      // 404s repo cases (case file not found).
      if (cfg.root) {
        try {
          await startEditor({
            root: cfg.root,
            editorPort: cfg.editorPort,
            pythonBin: process.env.PYTHON,
          });
          editorUp = true;
        } catch (err) {
          editorUp = await isPortOpen(cfg.editorPort);
          editorError =
            err instanceof Error ? err.message : String(err);
        }
      }
      return Response.json({
        ...status,
        editorUp,
        userId,
        ...(editorError ? { editorError } : {}),
      });
    }

    if (action === "cases") {
      if (!cfg.root) {
        return Response.json(
          { error: "未配置 IMG2THINGJS_ROOT" },
          { status: 400 },
        );
      }
      let cases = listCases(cfg.root, userId);
      // 旧共享桶 `opc`：只露当前任务，避免多人互串。
      // `opc-u-*` 已按人隔离，列出该用户全部案，保证删除与磁盘一致。
      if (userId === "opc") {
        const session = readOpcSessionFromCookieHeader(
          req.headers.get("cookie"),
        );
        const binding = session ? getBinding(session.taskId) : null;
        if (binding?.caseName) {
          cases = cases.filter((c) => c.name === binding.caseName);
        } else {
          cases = [];
        }
      }
      return Response.json({ cases, userId });
    }

    if (action === "campus-units") {
      if (!cfg.root) {
        return Response.json(
          { error: "未配置 IMG2THINGJS_ROOT" },
          { status: 400 },
        );
      }
      const caseName = searchParams.get("case") || "";
      if (!caseName) {
        return Response.json({ error: "缺少 case" }, { status: 400 });
      }
      const dir = caseDir(cfg.root, caseName, userId);
      if (!fs.existsSync(dir)) {
        return Response.json({ error: "项目不存在" }, { status: 404 });
      }
      return Response.json({
        ok: true,
        userId,
        projectKind: readProjectKindFromDir(dir),
        units: readCampusUnitsFromDir(dir),
      });
    }

    if (action === "campus-unit-refs") {
      if (!cfg.root) {
        return Response.json(
          { error: "未配置 IMG2THINGJS_ROOT" },
          { status: 400 },
        );
      }
      const caseName = searchParams.get("case") || "";
      const unitId = searchParams.get("unit") || "";
      if (!caseName || !unitId) {
        return Response.json({ error: "缺少 case 或 unit" }, { status: 400 });
      }
      const dir = caseDir(cfg.root, caseName, userId);
      return Response.json({
        ok: true,
        userId,
        ...listCampusUnitReferenceFilesFromDir(dir, unitId),
      });
    }

    if (action === "blender-status") {
      if (!cfg.root) {
        return Response.json(
          { error: "未配置 IMG2THINGJS_ROOT" },
          { status: 400 },
        );
      }
      const caseName = searchParams.get("case") || "";
      const detected = detectBlenderExecutable();
      if (!caseName) {
        return Response.json({
          ok: true,
          userId,
          blender: { exe: detected.exe, tried: detected.tried.slice(0, 8) },
        });
      }
      const dir = caseDir(cfg.root, caseName, userId);
      if (!fs.existsSync(dir)) {
        return Response.json({ error: "项目不存在" }, { status: 404 });
      }
      const glb = path.join(dir, "exports", "model.glb");
      return Response.json({
        ok: true,
        userId,
        modelingBackend: readModelingBackendFromDir(dir),
        blender: { exe: detected.exe, tried: detected.tried.slice(0, 8) },
        glbExists: fs.existsSync(glb),
        glbMtimeMs: fs.existsSync(glb) ? fs.statSync(glb).mtimeMs : null,
      });
    }

    if (action === "continue") {
      const caseName = searchParams.get("case");
      if (!caseName) {
        return Response.json({ error: "缺少 case" }, { status: 400 });
      }
      const bundle = await beginCaseContinue({
        root: cfg.root,
        userId,
        caseName,
        editorPort: cfg.editorPort,
      });
      return Response.json({ ...bundle, userId });
    }

    if (action === "workflow-mode") {
      const caseName = searchParams.get("case");
      if (!caseName) {
        return Response.json({ error: "缺少 case" }, { status: 400 });
      }
      if (!cfg.root) {
        return Response.json(
          { error: "未配置 IMG2THINGJS_ROOT" },
          { status: 400 },
        );
      }
      const resolved = resolveWorkflowMode(cfg.root, caseName, userId);
      return Response.json({
        case: caseName,
        userId,
        mode: resolved.state?.mode ?? null,
        state: resolved.state,
        needsChoice: resolved.needsChoice,
      });
    }

    return Response.json({ error: `未知 action: ${action}` }, { status: 400 });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const status = message === "未登录" ? 401 : 500;
    return Response.json({ error: message }, { status });
  }
}

export async function POST(req: Request) {
  try {
    const userId = await requireApiUser(req);
    const cfg = img2FromRuntime();
    const contentType = req.headers.get("content-type") || "";

    if (contentType.includes("multipart/form-data")) {
      if (!cfg.root) {
        return Response.json(
          { error: "未配置 IMG2THINGJS_ROOT" },
          { status: 400 },
        );
      }
      const form = await req.formData();
      const action = String(form.get("action") || "");
      const name = String(form.get("name") || form.get("case") || "");
      const projectKindEarly = parseProjectKind(
        String(form.get("projectKind") || form.get("kind") || "building"),
      );

      // Local CAD P0: DXF/DWG → deterministic Blender walls (no OPC exposure required).
      if (action === "create-project" && projectKindEarly === "cad") {
        if (isOpcWorkspaceUser(userId)) {
          return Response.json(
            { error: "OPC 入口暂未开放 CAD；请用本机项目管理新建" },
            { status: 400 },
          );
        }
        const cadRaw = [
          ...form.getAll("cad"),
          ...form.getAll("cadFile"),
          ...form.getAll("reference"),
        ].filter((x): x is File => x instanceof File && x.size > 0);
        const cadFile = cadRaw.find((f) =>
          /\.(dxf|dwg)$/i.test(String(f.name || "")),
        );
        if (!cadFile) {
          return Response.json(
            { error: "请上传 DXF（推荐）或 DWG" },
            { status: 400 },
          );
        }
        const cadTmp = await saveCadUploadToTemp(cadFile);
        const previewTmp = path.join(
          os.tmpdir(),
          `img2-cad-prev-${Date.now()}.png`,
        );
        const tmps = [cadTmp, previewTmp];
        try {
          let force = String(form.get("force") || "") === "1";
          await cadPreviewPng({
            img2Root: cfg.root,
            cadAbsPath: cadTmp,
            outPng: previewTmp,
          });
          const modelingDetail = String(
            form.get("modelingDetail") || form.get("detail") || "medium",
          );
          const pipelineStages = parsePipelineStagesFromForm({
            stageStructural: form.get("stageStructural") as string | null,
            stageForm: form.get("stageForm") as string | null,
            stageMaterial: form.get("stageMaterial") as string | null,
            stages: form.get("stages") as string | null,
            pipelineStages: form.get("pipelineStages") as string | null,
          });
          const userPrompt = String(
            form.get("userPrompt") ||
              form.get("prompt") ||
              form.get("modelingPrompt") ||
              "",
          ).trim();
          const project = await createProject({
            root: cfg.root,
            userId,
            name,
            referenceAbsPath: previewTmp,
            primaryViewpoint: "plan",
            force,
            projectKind: "cad",
            modelingBackend: "blender",
            modelingDetail,
            pipelineStages,
            cadAbsPath: cadTmp,
            userPrompt,
          });
          return Response.json({ ok: true, project, userId });
        } finally {
          for (const t of tmps) {
            try {
              fs.unlinkSync(t);
            } catch {
              /* ignore */
            }
          }
        }
      }

      const tmps = await saveAllReferenceUploads(form);
      const viewpoints = parseViewpoints(form, tmps.length);
      try {
        const primary = tmps[0];
        const primaryViewpoint = viewpoints[0] || "iso";
        const extras = tmps.slice(1).map((absPath, i) => ({
          absPath,
          viewpoint: viewpoints[i + 1] || "secondary",
        }));
        if (action === "create-project") {
          let force = String(form.get("force") || "") === "1";
          // OPC 同任务重建：磁盘残留 / 删不全时允许覆盖，避免「项目已存在」卡死
          if (!force && isOpcWorkspaceUser(userId)) {
            const session = readOpcSessionFromCookieHeader(
              req.headers.get("cookie"),
            );
            const binding = session ? getBinding(session.taskId) : null;
            if (
              binding?.caseName &&
              binding.caseName.toLowerCase() === String(name || "").trim().toLowerCase()
            ) {
              force = true;
            }
          }
          const projectKind = parseProjectKind(
            String(form.get("projectKind") || form.get("kind") || "building"),
          );
          if (projectKind === "cad") {
            return Response.json(
              { error: "CAD 案请走 CAD 上传字段" },
              { status: 400 },
            );
          }
          const backendRaw = String(
            form.get("modelingBackend") || form.get("backend") || "blender",
          );
          // OPC 入口：暂禁 ThingJS，一律 Blender；设备模式也强制 Blender
          const modelingBackend =
            projectKind === "equipment" || isOpcWorkspaceUser(userId)
              ? "blender"
              : backendRaw.trim().toLowerCase() === "blender"
                ? "blender"
                : "thingjs";
          const modelingDetail = String(
            form.get("modelingDetail") || form.get("detail") || "medium",
          );
          const pipelineStages = parsePipelineStagesFromForm({
            stageStructural: form.get("stageStructural") as string | null,
            stageForm: form.get("stageForm") as string | null,
            stageMaterial: form.get("stageMaterial") as string | null,
            stages: form.get("stages") as string | null,
            pipelineStages: form.get("pipelineStages") as string | null,
          });
          const userPrompt = String(
            form.get("userPrompt") ||
              form.get("prompt") ||
              form.get("modelingPrompt") ||
              "",
          ).trim();
          const project = await createProject({
            root: cfg.root,
            userId,
            name,
            referenceAbsPath: primary,
            primaryViewpoint:
              projectKind === "campus"
                ? primaryViewpoint || "iso"
                : primaryViewpoint,
            extraReferences: extras,
            force,
            projectKind,
            modelingBackend,
            modelingDetail,
            pipelineStages,
            userPrompt,
          });
          return Response.json({ ok: true, project, userId });
        }
        if (action === "update-reference") {
          const project = await updateProjectReference({
            root: cfg.root,
            userId,
            name,
            referenceAbsPath: primary,
            primaryViewpoint,
            extraReferences: extras,
          });
          return Response.json({ ok: true, project, userId });
        }
        if (action === "upload-unit-reference") {
          const unitId = String(form.get("unit") || form.get("unitId") || "");
          if (!unitId) {
            return Response.json({ error: "缺少 unit" }, { status: 400 });
          }
          if (!tmps.length) {
            return Response.json({ error: "请上传至少一张参考图" }, { status: 400 });
          }
          const dir = caseDir(cfg.root, name, userId);
          const unit = addCampusUnitReferencesToDir({
            dir,
            unitId,
            absPaths: tmps,
          });
          return Response.json({
            ok: true,
            userId,
            unit,
            units: readCampusUnitsFromDir(dir),
          });
        }
        return Response.json({ error: `未知 action: ${action}` }, { status: 400 });
      } finally {
        for (const tmp of tmps) {
          try {
            fs.unlinkSync(tmp);
          } catch {
            /* ignore */
          }
        }
      }
    }

    const body = (await req.json()) as {
      action?: string;
      case?: string;
      name?: string;
      mode?: string;
      id?: string;
      requestId?: string;
      images?: Record<string, string>;
      imageDataUrl?: string;
      roof?: Record<string, unknown>;
      llm?: unknown;
      devices?: unknown;
      notes?: string;
    };

    if (body.action === "client-capture-complete") {
      if (!cfg.root) {
        return Response.json(
          { error: "未配置 IMG2THINGJS_ROOT" },
          { status: 400 },
        );
      }
      const caseName = String(body.case || body.name || "").trim();
      const requestId = String(body.id || body.requestId || "").trim();
      const images = body.images && typeof body.images === "object"
        ? body.images
        : null;
      if (!caseName || !requestId || !images) {
        return Response.json(
          { error: "需要 case、id、images" },
          { status: 400 },
        );
      }
      try {
        const dir = caseDir(cfg.root, caseName, userId);
        const done = completeClientCapture({
          caseDir: dir,
          requestId,
          images,
        });
        return Response.json({
          ok: true,
          request: done,
          source: "client",
          userId,
        });
      } catch (err) {
        return Response.json(
          {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          },
          { status: 400 },
        );
      }
    }

    if (body.action === "start-editor") {
      if (!cfg.root) {
        return Response.json(
          { error: "未配置 IMG2THINGJS_ROOT" },
          { status: 400 },
        );
      }
      const result = await startEditor({
        root: cfg.root,
        editorPort: cfg.editorPort,
      });
      return Response.json({ ...result, userId });
    }

    if (body.action === "set-workflow-mode") {
      if (!cfg.root) {
        return Response.json(
          { error: "未配置 IMG2THINGJS_ROOT" },
          { status: 400 },
        );
      }
      const name = String(body.case || body.name || "");
      const mode = String(body.mode || "") as WorkflowMode;
      if (mode !== "ai" && mode !== "hybrid") {
        return Response.json(
          { error: "mode 须为 ai 或 hybrid" },
          { status: 400 },
        );
      }
      const state = setWorkflowMode({
        root: cfg.root,
        userId,
        caseName: name,
        mode,
        source: "user",
      });
      return Response.json({ ok: true, case: name, state, userId });
    }

    if (body.action === "delete-project") {
      if (!cfg.root) {
        return Response.json(
          { error: "未配置 IMG2THINGJS_ROOT" },
          { status: 400 },
        );
      }
      const name = String(body.case || body.name || "");
      const result = deleteProject({ root: cfg.root, userId, name });
      try {
        const { releaseSlot } = await import("@/lib/modelingQueue");
        releaseSlot(result.deleted, userId);
      } catch {
        /* ignore */
      }
      try {
        const { cancelOpcJob } = await import("@/lib/opc/jobs");
        cancelOpcJob(result.deleted);
      } catch {
        /* ignore */
      }
      // Session cleanup must never take down the delete response: data/sessions.json
      // can be huge; getRuntime() also rehydrates the full agent.
      let sessionsRemoved = 0;
      try {
        sessionsRemoved = getRuntime().sessions.deleteByCase(
          `${userId}/${result.deleted}`,
        );
        if (!sessionsRemoved) {
          sessionsRemoved = getRuntime().sessions.deleteByCase(result.deleted);
        }
      } catch {
        sessionsRemoved = 0;
      }
      return Response.json({ ok: true, ...result, sessionsRemoved, userId });
    }

    if (body.action === "reset-modeling") {
      if (!cfg.root) {
        return Response.json(
          { error: "未配置 IMG2THINGJS_ROOT" },
          { status: 400 },
        );
      }
      const name = String(body.case || body.name || "").trim();
      if (!name) {
        return Response.json({ error: "缺少 case" }, { status: 400 });
      }
      const result = await resetModelingProgress({
        root: cfg.root,
        userId,
        name,
      });
      let sessionId: string | null = null;
      try {
        const session = getRuntime().sessions.resetForCase(
          `${userId}/${result.case}`,
        );
        sessionId = session.id;
      } catch {
        try {
          const session = getRuntime().sessions.resetForCase(result.case);
          sessionId = session.id;
        } catch {
          sessionId = null;
        }
      }
      return Response.json({
        ok: true,
        ...result,
        sessionId,
        userId,
        items: [],
      });
    }

    if (body.action === "blender-build") {
      if (!cfg.root) {
        return Response.json(
          { error: "未配置 IMG2THINGJS_ROOT" },
          { status: 400 },
        );
      }
      const name = String(body.case || body.name || "").trim();
      if (!name) {
        return Response.json({ error: "缺少 case" }, { status: 400 });
      }
      const dir = caseDir(cfg.root, name, userId);
      if (!fs.existsSync(dir)) {
        return Response.json({ error: "项目不存在" }, { status: 404 });
      }
      if (readModelingBackendFromDir(dir) !== "blender") {
        return Response.json(
          { error: "该项目不是 Blender 后端" },
          { status: 400 },
        );
      }
      try {
        const result = await runBlenderCaseBuild({
          caseDir: dir,
          blenderExe: process.env.BLENDER_PATH || null,
        });
        return Response.json({
          userId,
          case: name,
          ...result,
          previewUrl: `/img2-editor/case/${encodeURIComponent(userId)}/${encodeURIComponent(name)}/preview-glb.html`,
        });
      } catch (err) {
        return Response.json(
          {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          },
          { status: 500 },
        );
      }
    }

    if (body.action === "rooftop-analyze") {
      if (!cfg.root) {
        return Response.json(
          { error: "未配置 IMG2THINGJS_ROOT" },
          { status: 400 },
        );
      }
      const name = String(body.case || body.name || "").trim();
      if (!name) {
        return Response.json({ error: "缺少 case" }, { status: 400 });
      }
      const imageDataUrl = String(body.imageDataUrl || "").trim();
      const roofRaw = body.roof || {};
      const roof = {
        width: Number(roofRaw.width),
        depth: Number(roofRaw.depth),
        centerX: Number(roofRaw.centerX) || 0,
        centerZ: Number(roofRaw.centerZ) || 0,
        roofY: Number(roofRaw.roofY) || 0,
      };
      const llm = pickLlmOverride(body.llm, userId);
      const doc = await analyzeRooftopAntennasWithLlm({
        llm,
        caseName: name,
        imageDataUrl,
        roof,
      });
      const saved = saveRooftopAntennasDoc({
        root: cfg.root,
        userId,
        caseName: name,
        doc,
        imageDataUrl,
      });
      return Response.json({ ok: true, doc, saved, userId });
    }

    if (body.action === "rooftop-save") {
      if (!cfg.root) {
        return Response.json(
          { error: "未配置 IMG2THINGJS_ROOT" },
          { status: 400 },
        );
      }
      const name = String(body.case || body.name || "").trim();
      if (!name) {
        return Response.json({ error: "缺少 case" }, { status: 400 });
      }
      if (!Array.isArray(body.devices)) {
        return Response.json({ error: "devices 须为数组" }, { status: 400 });
      }
      const roofRaw = body.roof || {};
      const imageDataUrl = String(body.imageDataUrl || "").trim();
      const notes = String(body.notes || "").trim();
      const doc = {
        schema: "img2thingjs.rooftop-antennas.v1" as const,
        case: name,
        updatedAt: new Date().toISOString(),
        roof: {
          width: Number(roofRaw.width) || 20,
          depth: Number(roofRaw.depth) || 16,
          centerX: Number(roofRaw.centerX) || 0,
          centerZ: Number(roofRaw.centerZ) || 0,
          roofY: Number(roofRaw.roofY) || 0,
        },
        devices: body.devices as never[],
        ...(notes ? { notes } : {}),
      };
      const saved = saveRooftopAntennasDoc({
        root: cfg.root,
        userId,
        caseName: name,
        doc: doc as never,
        imageDataUrl: imageDataUrl || undefined,
      });
      return Response.json({ ok: true, saved, userId });
    }

    return Response.json({ error: "未知 action" }, { status: 400 });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const status = message === "未登录" ? 401 : 500;
    return Response.json({ error: message }, { status });
  }
}

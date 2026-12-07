import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHmac, createHash, timingSafeEqual, randomBytes } from "node:crypto";
import { caseDir, createProject } from "@agent/runtime";
import { mintAuthToken, OPC_DISPLAY_NAME } from "@/lib/auth";
import { resolveAgentRoot } from "@/lib/agentRoot";
import {
  caseNameForTaskId,
  isOpcLocalUserId,
  upsertBinding,
} from "@/lib/opc/bindings";
import { mintOpcSessionCookie } from "@/lib/opc/session";
import { ensureWorker } from "@/lib/opc/artifactSync";
import { ensureOpcJobsResumed } from "@/lib/opc/jobs";
import {
  ensureSchedulerWorker,
  fetchSchedulerDraftAsset,
  getSchedulerEnv,
  trackSchedulerTask,
  type SchedulerEnv,
} from "@/lib/opc/schedulerClient";
import { putSchedulerHandoff } from "@/lib/opc/schedulerHandoff";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function img2Root(): string {
  return (
    process.env.IMG2THINGJS_ROOT?.trim() ||
    path.join(resolveAgentRoot(), "projects", "img2thingjs")
  );
}

function caseExists(caseName: string, localUserId: string): boolean {
  try {
    if (!isOpcLocalUserId(localUserId)) return false;
    const dir = caseDir(img2Root(), caseName, localUserId);
    return fs.existsSync(dir);
  } catch {
    return false;
  }
}

function sha256Hex(s: string): string {
  return createHash("sha256").update(s, "utf8").digest("hex");
}

function verifySchedulerSig(params: {
  secret: string;
  timestamp: string;
  bodySha: string;
  signature: string;
  rawBody: string;
}): boolean {
  const ts = Number(params.timestamp);
  if (!Number.isFinite(ts)) return false;
  if (Math.abs(Date.now() - ts) > 5 * 60_000) return false;
  if (sha256Hex(params.rawBody) !== params.bodySha) return false;
  const expect = createHmac("sha256", params.secret)
    .update(`${params.timestamp}.${params.bodySha}`, "utf8")
    .digest("hex");
  const a = Buffer.from(expect);
  const b = Buffer.from(params.signature);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

type AcceptDraft = {
  projectKind?: string;
  modelingBackend?: string;
  modelingDetail?: string;
  stageStructural?: boolean;
  stageForm?: boolean;
  stageMaterial?: boolean;
  /** Optional user free-text modeling hints */
  userPrompt?: string;
  prompt?: string;
  modelingPrompt?: string;
  files?: Array<{ filename?: string; viewpoint?: string; base64?: string }>;
  cadFiles?: Array<{ filename?: string; base64?: string }>;
};

async function resolveDraftFileBytes(params: {
  env: SchedulerEnv;
  taskId: string;
  kind: "references" | "cad";
  filename: string;
  base64?: string;
}): Promise<Buffer> {
  const inline = String(params.base64 || "").trim();
  if (inline) {
    return Buffer.from(inline, "base64");
  }
  return fetchSchedulerDraftAsset({
    env: params.env,
    taskId: params.taskId,
    kind: params.kind,
    filename: params.filename,
  });
}

async function materializeDraftProject(params: {
  caseName: string;
  localUserId: string;
  taskId: string;
  env: SchedulerEnv;
  draft: AcceptDraft;
}): Promise<void> {
  const projectKindRaw = String(params.draft.projectKind || "building")
    .trim()
    .toLowerCase();
  const projectKind =
    projectKindRaw === "campus"
      ? "campus"
      : projectKindRaw === "equipment" ||
          projectKindRaw === "device" ||
          projectKindRaw === "industrial"
        ? "equipment"
        : projectKindRaw === "cad" ||
            projectKindRaw === "cad2blender" ||
            projectKindRaw === "dxf" ||
            projectKindRaw === "dwg"
          ? "cad"
          : "building";

  const fileEntries = (params.draft.files || []).filter((f) => {
    const name = String(f.filename || "").trim();
    const b64 = String(f.base64 || "").trim();
    return Boolean(name || b64);
  });
  const cadEntries = (params.draft.cadFiles || []).filter((f) => {
    const name = String(f.filename || "").trim();
    const b64 = String(f.base64 || "").trim();
    return Boolean(name || b64);
  });
  if (projectKind === "cad") {
    if (!cadEntries.length) throw new Error("草稿缺少 CAD 文件");
  } else if (!fileEntries.length) {
    throw new Error("草稿缺少参考图");
  }
  const tmpRoot = path.join(
    os.tmpdir(),
    `opc-draft-${randomBytes(8).toString("hex")}`,
  );
  fs.mkdirSync(tmpRoot, { recursive: true });
  try {
    const written: Array<{ absPath: string; viewpoint: string }> = [];
    // Pull refs in parallel (Father draft-asset API); keep order for primary.
    const refBuffers = await Promise.all(
      fileEntries.map(async (f, i) => {
        const rawName = String(f.filename || `ref-${i}.png`).trim() || `ref-${i}.png`;
        const buf = await resolveDraftFileBytes({
          env: params.env,
          taskId: params.taskId,
          kind: "references",
          filename: rawName,
          base64: f.base64,
        });
        return { f, i, rawName, buf };
      }),
    );
    for (const item of refBuffers) {
      const ext = path.extname(item.rawName).toLowerCase() || ".png";
      const safeExt = [".png", ".jpg", ".jpeg", ".webp"].includes(ext)
        ? ext
        : ".png";
      const abs = path.join(
        tmpRoot,
        `ref-${String(item.i).padStart(2, "0")}${safeExt}`,
      );
      fs.writeFileSync(abs, item.buf);
      written.push({
        absPath: abs,
        viewpoint:
          String(item.f.viewpoint || "").trim() ||
          (item.i === 0 ? "iso" : "secondary"),
      });
    }
    let cadAbsPath: string | undefined;
    if (cadEntries.length) {
      const cf = cadEntries[0]!;
      const rawName = String(cf.filename || "source.dxf").trim() || "source.dxf";
      const buf = await resolveDraftFileBytes({
        env: params.env,
        taskId: params.taskId,
        kind: "cad",
        filename: rawName,
        base64: cf.base64,
      });
      const ext = path.extname(rawName).toLowerCase();
      const safeExt = [".dxf", ".dwg"].includes(ext) ? ext : ".dxf";
      cadAbsPath = path.join(tmpRoot, `source${safeExt}`);
      fs.writeFileSync(cadAbsPath, buf);
    }
    // CAD without image: create tiny PNG placeholder
    if (projectKind === "cad" && !written.length) {
      const abs = path.join(tmpRoot, "ref-00.png");
      fs.writeFileSync(
        abs,
        Buffer.from(
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
          "base64",
        ),
      );
      written.push({ absPath: abs, viewpoint: "plan" });
    }
    const primary = written[0]!;
    const extras = written.slice(1);
    const modelingDetail = String(
      params.draft.modelingDetail || "medium",
    ).trim();
    const userPrompt = String(
      params.draft.userPrompt ||
        params.draft.prompt ||
        params.draft.modelingPrompt ||
        "",
    ).trim();
    await createProject({
      root: img2Root(),
      userId: params.localUserId,
      name: params.caseName,
      referenceAbsPath: primary.absPath,
      primaryViewpoint: primary.viewpoint || "iso",
      extraReferences: extras,
      force: true,
      projectKind,
      modelingBackend: "blender",
      modelingDetail,
      pipelineStages: {
        structural: params.draft.stageStructural !== false,
        form: params.draft.stageForm !== false,
        material: params.draft.stageMaterial !== false,
      },
      cadAbsPath,
      userPrompt,
      userPromptSource: "opc-draft",
    });
  } finally {
    try {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
}

/**
 * Scheduler assigns this Agent worker a task.
 * Creates local OPC session without re-exchanging ticket (audience is scheduler).
 * Optional draft: materialize create-project on this machine before handoff.
 */
export async function POST(req: Request) {
  try {
    const env = getSchedulerEnv();
    if (!env) {
      return Response.json(
        { error: "本机未配置 SCHEDULER_ORIGIN / WORKER_SHARED_SECRET / WORKER_BASE_URL" },
        { status: 503 },
      );
    }

    const rawBody = await req.text();
    const timestamp = req.headers.get("x-scheduler-timestamp") || "";
    const bodySha = req.headers.get("x-scheduler-body-sha") || "";
    const signature = req.headers.get("x-scheduler-signature") || "";
    if (
      !verifySchedulerSig({
        secret: env.sharedSecret,
        timestamp,
        bodySha,
        signature,
        rawBody,
      })
    ) {
      return Response.json({ error: "scheduler 签名无效" }, { status: 401 });
    }

    const body = JSON.parse(rawBody || "{}") as {
      taskId?: string;
      taskTitle?: string;
      companyId?: string;
      opcUserId?: string;
      companyName?: string | null;
      caseName?: string;
      handoffToken?: string;
      schedulerOrigin?: string;
      /** Re-mint enter URL without bumping running capacity (Worker restart / stale handoff). */
      refreshOnly?: boolean;
      /** Config-only session: no modeling seat / no scheduler presence claim. */
      prepareOnly?: boolean;
      draft?: AcceptDraft;
    };

    const taskId = String(body.taskId || "").trim();
    const companyId = String(body.companyId || "").trim();
    const opcUserId = String(body.opcUserId || "").trim();
    if (!taskId || !companyId || !opcUserId) {
      return Response.json({ error: "缺少 taskId/companyId/opcUserId" }, { status: 400 });
    }

    const caseName =
      String(body.caseName || "").trim() || caseNameForTaskId(taskId);
    const binding = upsertBinding({
      taskId,
      companyId,
      opcUserId,
      companyName: body.companyName,
      audience: String(body.schedulerOrigin || env.schedulerOrigin),
      caseName,
      taskTitle: body.taskTitle ? String(body.taskTitle) : undefined,
    });

    try {
      if (binding.localUserId !== "opc") {
        const root = img2Root();
        const from = caseDir(root, binding.caseName, "opc");
        const to = caseDir(root, binding.caseName, binding.localUserId);
        if (fs.existsSync(from) && !fs.existsSync(to)) {
          fs.mkdirSync(path.dirname(to), { recursive: true });
          fs.renameSync(from, to);
        }
      }
    } catch {
      /* ignore */
    }

    let exists = caseExists(binding.caseName, binding.localUserId);
    const prepareOnly = Boolean(body.prepareOnly);

    // Father 草稿：本机尚无 case 时等价 create-project，再进 work+autostart
    // files 可仅含 filename（Worker 从调度拉取），兼容旧版 inline base64。
    if (
      !exists &&
      !prepareOnly &&
      body.draft &&
      Array.isArray(body.draft.files) &&
      body.draft.files.length > 0
    ) {
      await materializeDraftProject({
        caseName: binding.caseName,
        localUserId: binding.localUserId,
        taskId,
        env,
        draft: body.draft,
      });
      exists = caseExists(binding.caseName, binding.localUserId);
      if (!exists) {
        return Response.json(
          { error: "草稿落盘失败：本机 case 仍不存在" },
          { status: 500 },
        );
      }
    }

    const authToken = await mintAuthToken(binding.localUserId);
    const opc = mintOpcSessionCookie(binding);
    ensureWorker();
    ensureSchedulerWorker();
    ensureOpcJobsResumed();
    // 首次进工作区自动开跑：非 prepare 一律带 autostart（含 refresh 重签）。
    // ChatApp 仍会先打 Father start-modeling 占座；queued 则回 /waiting，禁止无座开跑。
    // prepareOnly 只配信息不带 autostart。
    // 无 case 且无草稿：降级到项目页弹配置（兜底）。
    const redirectTo = exists
      ? `/work?case=${encodeURIComponent(binding.caseName)}${
          prepareOnly ? "" : "&autostart=1"
        }`
      : `/?opcTask=${encodeURIComponent(binding.taskId)}`;

    // 只在进工作区时 track。配置页若 track 却无 presence，90s 后会 release →
    // Father 把任务打回 queued 再 assign，出现 assigning↔queued 来回跳。
    if (!prepareOnly && !body.refreshOnly && exists) {
      trackSchedulerTask(taskId);
    }

    const handoffToken = putSchedulerHandoff({
      taskId,
      redirectTo,
      authToken,
      opcSetCookie: opc.header,
    });

    return Response.json({
      ok: true,
      redirectTo: `/api/opc/scheduler/enter?h=${encodeURIComponent(handoffToken)}`,
      binding: { ...binding, caseExists: exists },
      user: { id: binding.localUserId, displayName: OPC_DISPLAY_NAME },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return Response.json({ error: message }, { status: 400 });
  }
}

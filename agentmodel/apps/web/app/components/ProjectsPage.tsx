"use client";

import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import {
  pingSchedulerPresence,
  suppressNextSchedulerLeave,
} from "../lib/opcSchedulerBrowser";
import { useAgentRuns } from "./AgentRunProvider";
import "../projects.css";

type OpcBindingView = {
  taskId: string;
  caseName: string;
  taskTitle?: string;
  caseExists?: boolean;
  lastSyncAt?: string | null;
  lastSyncError?: string | null;
  glbVersion?: number;
};

type CaseSummary = {
  name: string;
  hasHandoff: boolean;
  hasContinue: boolean;
  previewHint?: string;
  statusLabel?: string;
  currentPass?: string | null;
  hasReference?: boolean;
  referenceUrl?: string | null;
  thumbUrl?: string | null;
  thumbKind?: "render" | "reference" | null;
  thumbPass?: string | null;
  referenceUrls?: string[];
  referenceCount?: number;
  mtimeMs?: number;
  workflowMode?: "ai" | "hybrid" | null;
  needsWorkflowModeChoice?: boolean;
  projectKind?: "building" | "campus" | "equipment" | "cad";
  modelingBackend?: "thingjs" | "blender";
  modelingDetail?: "low" | "medium" | "high";
};

type Img2Status = {
  configured: boolean;
  root: string | null;
  rootExists: boolean;
  cases: CaseSummary[];
  editorUp?: boolean;
  userId?: string;
  error?: string;
};

type RefItem = {
  id: string;
  file: File;
  viewpoint: string;
};

const REF_VIEWPOINTS: Array<{ value: string; label: string }> = [
  { value: "", label: "自动" },
  { value: "front", label: "正立面" },
  { value: "rear", label: "背立面" },
  { value: "left", label: "左立面" },
  { value: "right", label: "右立面" },
  { value: "side", label: "侧立面" },
  { value: "iso", label: "轴测/斜视" },
  { value: "plan", label: "平面" },
  { value: "detail", label: "细部" },
];

function guessViewpointFromName(name: string): string {
  const stem = String(name || "")
    .replace(/\.[^.]+$/, "")
    .toLowerCase();
  const tokens = new Set(stem.split(/[^a-z0-9]+/).filter(Boolean));
  const rules: Array<[string, string[]]> = [
    ["rear", ["rear", "back", "hou", "bei"]],
    ["left", ["left", "zuo"]],
    ["right", ["right", "you"]],
    ["side", ["side", "end", "ce"]],
    ["front", ["front", "zheng"]],
    ["iso", ["iso", "axon", "oblique"]],
    ["plan", ["plan", "top"]],
    ["detail", ["detail", "close", "zoom"]],
  ];
  for (const [label, keys] of rules) {
    for (const k of keys) {
      if (
        tokens.has(k) ||
        stem === k ||
        stem.startsWith(`${k}-`) ||
        stem.endsWith(`-${k}`)
      ) {
        return label;
      }
    }
  }
  return "";
}

function suggestName() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `editor-mass-${y}${m}${day}`;
}

/** Keep CJK project names; strip path-illegal chars. */
function normalizeCaseName(raw: string) {
  return raw
    .trim()
    .replace(/[<>:"/\\|?*\u0000-\u001f]+/g, "-")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
}

export function ProjectsPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const opcTaskParam = (searchParams.get("opcTask") || "").trim();
  const { runs } = useAgentRuns();
  const [img2, setImg2] = useState<Img2Status | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [name, setName] = useState(suggestName);
  const [refItems, setRefItems] = useState<RefItem[]>([]);
  const [filePreviewUrls, setFilePreviewUrls] = useState<string[]>([]);
  const [creating, setCreating] = useState(false);
  const [replaceTarget, setReplaceTarget] = useState<string | null>(null);
  const [clientMode, setClientMode] = useState(false);
  const [opcBinding, setOpcBinding] = useState<OpcBindingView | null>(null);
  const [createKind, setCreateKind] = useState<
    "building" | "campus" | "equipment" | "cad"
  >("building");
  const [createBackend, setCreateBackend] = useState<"thingjs" | "blender">(
    "blender",
  );
  /** OPC 入口：暂只开放 Blender，禁用 ThingJS */
  const opcEntry = Boolean(opcBinding && !opcBinding.caseExists);
  const [createDetail, setCreateDetail] = useState<"low" | "medium" | "high">(
    "medium",
  );
  /** Blockout always on; optional stages default all-on. */
  const [stageStructural, setStageStructural] = useState(true);
  const [stageForm, setStageForm] = useState(true);
  const [stageMaterial, setStageMaterial] = useState(true);
  /** Optional free-text hints to guide Agent modeling after upload */
  const [userPrompt, setUserPrompt] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);
  const replaceFileRef = useRef<HTMLInputElement>(null);
  const opcCreateOpened = useRef(false);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/auth")
      .then(async (res) => {
        const data = await res.json();
        if (!cancelled && data?.clientMode) setClientMode(true);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/opc/session", { credentials: "same-origin" })
      .then(async (res) => {
        const data = await res.json();
        if (cancelled) return;
        if (data?.authenticated && data?.binding) {
          const binding = data.binding as OpcBindingView;
          setOpcBinding(binding);
          // OPC：有案 → 确保已入队/占座后再进工作区或排队页；无案只出配置弹窗。
          if (binding.caseExists) {
            try {
              const startRes = await fetch(
                "/api/opc/scheduler/start-modeling",
                {
                  method: "POST",
                  credentials: "same-origin",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({ taskId: binding.taskId }),
                },
              );
              const startData = (await startRes.json().catch(() => ({}))) as {
                state?: string;
                redirectUrl?: string;
                waitingUrl?: string;
              };
              if (startRes.ok) {
                if (
                  (startData.state === "assigned" ||
                    startData.state === "running") &&
                  startData.redirectUrl
                ) {
                  window.location.replace(startData.redirectUrl);
                  return;
                }
                if (startData.waitingUrl) {
                  suppressNextSchedulerLeave(binding.taskId);
                  void fetch("/api/opc/scheduler/untrack", {
                    method: "POST",
                    credentials: "same-origin",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ taskId: binding.taskId }),
                  }).catch(() => undefined);
                  window.location.replace(startData.waitingUrl);
                  return;
                }
              }
            } catch {
              /* fall through to work */
            }
            router.replace(
              `/work?case=${encodeURIComponent(binding.caseName)}`,
            );
            return;
          }
          setName(binding.caseName);
          if (!opcCreateOpened.current) {
            opcCreateOpened.current = true;
            setShowCreate(true);
          }
        } else if (opcTaskParam) {
          setError("OPC 会话无效或已过期，请从 OPC 任务重新打开");
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [opcTaskParam, router]);

  // OPC 会话且案未建好：始终钉住创建弹窗，禁止关掉露出列表；后端固定 Blender。
  useEffect(() => {
    if (!opcBinding || opcBinding.caseExists) return;
    setShowCreate(true);
    setName(opcBinding.caseName);
    setCreateBackend("blender");
  }, [opcBinding]);

  // 配置页一般不 track 座位；若会话已绑定任务则轻量 presence，避免 accept 后无 ping 被 reap。
  useEffect(() => {
    const taskId = String(opcBinding?.taskId || "").trim();
    if (!taskId) return;
    pingSchedulerPresence(taskId);
    const t = setInterval(() => pingSchedulerPresence(taskId), 20_000);
    return () => clearInterval(t);
  }, [opcBinding?.taskId]);

  function openCreateModal() {
    setReplaceTarget(null);
    setRefItems([]);
    setError(null);
    setName(opcBinding?.caseName || suggestName());
    setShowCreate(true);
  }

  const refresh = useCallback(() => {
    setBusy(true);
    fetch("/api/img2thingjs?action=status")
      .then(async (res) => {
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "加载失败");
        setImg2(data as Img2Status);
        setError(null);
      })
      .catch((err: Error) => {
        setError(err.message);
        setImg2(null);
      })
      .finally(() => setBusy(false));
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  // 有前台对话任务时定期刷新列表元数据（预览缩略图等）
  useEffect(() => {
    const anyBusy = Object.values(runs).some((r) => r.busy);
    if (!anyBusy) return;
    const t = setInterval(() => refresh(), 8000);
    return () => clearInterval(t);
  }, [runs, refresh]);

  useEffect(() => {
    const urls = refItems.map((item) => URL.createObjectURL(item.file));
    setFilePreviewUrls(urls);
    return () => {
      for (const u of urls) URL.revokeObjectURL(u);
    };
  }, [refItems]);

  const cases = img2?.cases ?? [];
  const userId = img2?.userId || "admin";
  /**
   * OPC 任务会话：主路径已在 Father 配置台建草稿并由 accept 落 case。
   * 此处弹窗仅作兜底（本机 case 仍不存在时）。admin/test 不受影响。
   */
  const opcSetupOnly = Boolean(opcBinding && !opcBinding.caseExists);

  async function logout() {
    try {
      await fetch("/api/auth", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "logout" }),
      });
    } catch {
      /* ignore */
    }
    router.replace("/login");
    router.refresh();
  }

  function appendFiles(list: FileList | File[] | null) {
    const files = list ? Array.from(list) : [];
    if (!files.length) return;
    setRefItems((prev) => {
      const added: RefItem[] = files.map((file) => ({
        id: `${file.name}-${file.size}-${file.lastModified}-${Math.random().toString(36).slice(2, 7)}`,
        file,
        viewpoint: guessViewpointFromName(file.name),
      }));
      return [...prev, ...added].slice(0, 12);
    });
  }

  /** Snapshot FileList before clearing input.value — live FileList becomes empty after reset. */
  function takeInputFiles(input: HTMLInputElement | null): File[] {
    const files = input?.files ? Array.from(input.files) : [];
    if (input) input.value = "";
    return files;
  }

  function setAsPrimary(id: string) {
    setRefItems((prev) => {
      const idx = prev.findIndex((x) => x.id === id);
      if (idx <= 0) return prev;
      const next = [...prev];
      const [item] = next.splice(idx, 1);
      next.unshift(item);
      return next;
    });
  }

  async function submitReferences(
    action: "create-project" | "update-reference",
    caseName: string,
    items: RefItem[],
    projectKind?: "building" | "campus" | "equipment" | "cad",
    modelingBackend?: "thingjs" | "blender",
    modelingDetail?: "low" | "medium" | "high",
    stages?: {
      structural: boolean;
      form: boolean;
      material: boolean;
    },
    userPromptText?: string,
  ) {
    const fd = new FormData();
    fd.set("action", action);
    fd.set("name", caseName);
    if (action === "create-project" && projectKind) {
      fd.set("projectKind", projectKind);
    }
    if (action === "create-project" && modelingBackend) {
      fd.set("modelingBackend", modelingBackend);
    }
    if (action === "create-project" && modelingDetail) {
      fd.set("modelingDetail", modelingDetail);
    }
    if (action === "create-project" && stages) {
      fd.set("stageStructural", stages.structural ? "1" : "0");
      fd.set("stageForm", stages.form ? "1" : "0");
      fd.set("stageMaterial", stages.material ? "1" : "0");
    }
    if (action === "create-project") {
      const tip = String(userPromptText || "").trim();
      if (tip) fd.set("userPrompt", tip.slice(0, 4000));
    }
    // OPC 绑定案名固定：重建时覆盖磁盘残留
    if (action === "create-project" && opcBinding) {
      fd.set("force", "1");
    }
    if (projectKind === "cad" && action === "create-project") {
      const cad = items[0]?.file;
      if (!cad) throw new Error("请上传 DXF 或 DWG");
      fd.append("cad", cad, cad.name);
    } else {
      items.forEach((item, i) => {
        fd.append("reference", item.file);
        const vp =
          item.viewpoint ||
          guessViewpointFromName(item.file.name) ||
          (projectKind === "campus" && i === 0
            ? "iso"
            : i === 0
              ? "iso"
              : "secondary");
        fd.append("viewpoint", vp);
      });
    }
    const res = await fetch("/api/img2thingjs", { method: "POST", body: fd });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "提交失败");
    return data;
  }

  async function onCreate(e: FormEvent) {
    e.preventDefault();
    const caseName = normalizeCaseName(name);
    if (!caseName) {
      setError("请填写有效项目名（可用中文；勿含 \\ / : * ? \" < > |）");
      return;
    }
    if (!refItems.length) {
      setError(
        createKind === "campus"
          ? "请至少上传一张园区鸟瞰/场地参考图"
          : createKind === "equipment"
            ? "请至少上传一张设备参考图（可多视角），并指定对齐视口"
            : createKind === "cad"
              ? "请上传一张平面 DXF（推荐）或 DWG"
              : "请至少上传一张证据图，并用「设为对齐视口」指定体块锁相机用的那一张",
      );
      return;
    }
    if (createKind === "cad") {
      const n = String(refItems[0]?.file.name || "").toLowerCase();
      if (!n.endsWith(".dxf") && !n.endsWith(".dwg")) {
        setError("CAD 模式仅支持 .dxf / .dwg");
        return;
      }
    }
    setCreating(true);
    setError(null);
    try {
      const createdName = opcBinding ? opcBinding.caseName : caseName;
      await submitReferences(
        "create-project",
        createdName,
        refItems,
        createKind,
        createKind === "equipment" ||
          createKind === "cad" ||
          opcBinding
          ? "blender"
          : createBackend,
        createDetail,
        {
          structural: stageStructural,
          form: stageForm,
          material: stageMaterial,
        },
        userPrompt,
      );
      setShowCreate(false);
      setRefItems([]);
      setUserPrompt("");
      setCreateKind("building");
      setCreateBackend("blender");
      setCreateDetail("medium");
      setStageStructural(true);
      setStageForm(true);
      setStageMaterial(true);
      setName(suggestName());
      refresh();
      if (opcBinding) {
        // 配置完成 → 真正入队；有空位则进工作区自动开跑，否则去 Father 排队页
        const startRes = await fetch("/api/opc/scheduler/start-modeling", {
          method: "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ taskId: opcBinding.taskId }),
        });
        const startData = (await startRes.json().catch(() => ({}))) as {
          error?: string;
          state?: string;
          redirectUrl?: string;
          waitingUrl?: string;
        };
        if (!startRes.ok) {
          throw new Error(startData.error || "开始建模排队失败");
        }
        if (
          (startData.state === "assigned" || startData.state === "running") &&
          startData.redirectUrl
        ) {
          // 座位在本机：直接进工作区（避免再走 enter 被当成无 case 又弹配置）
          try {
            const dest = new URL(
              startData.redirectUrl,
              window.location.origin,
            );
            if (dest.host === window.location.host) {
              router.replace(
                `/work?case=${encodeURIComponent(createdName)}&autostart=1`,
              );
              return;
            }
          } catch {
            /* fall through to redirectUrl */
          }
          window.location.replace(startData.redirectUrl);
          return;
        }
        if (startData.waitingUrl) {
          suppressNextSchedulerLeave(opcBinding.taskId);
          void fetch("/api/opc/scheduler/untrack", {
            method: "POST",
            credentials: "same-origin",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ taskId: opcBinding.taskId }),
          }).catch(() => undefined);
          window.location.replace(startData.waitingUrl);
          return;
        }
        router.replace(
          `/work?case=${encodeURIComponent(createdName)}&autostart=1`,
        );
        return;
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setCreating(false);
    }
  }

  async function onDelete(caseName: string) {
    if (
      !window.confirm(
        `确定删除项目「${caseName}」？\n将永久删除 workspace/${caseName}，不可恢复。`,
      )
    ) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/img2thingjs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "delete-project", case: caseName }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "删除失败");
      refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  }

  function beginReplace(caseName: string, files: File[]) {
    if (!files.length) return;
    setReplaceTarget(caseName);
    setShowCreate(false);
    setRefItems(
      files.slice(0, 12).map((file) => ({
        id: `${file.name}-${file.size}-${file.lastModified}-${Math.random().toString(36).slice(2, 7)}`,
        file,
        viewpoint: guessViewpointFromName(file.name),
      })),
    );
  }

  async function onConfirmReplace(e: FormEvent) {
    e.preventDefault();
    if (!replaceTarget || !refItems.length) return;
    setCreating(true);
    setError(null);
    try {
      await submitReferences("update-reference", replaceTarget, refItems);
      setReplaceTarget(null);
      setRefItems([]);
      refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setCreating(false);
    }
  }

  function goOpen(caseName: string, opts?: { resume?: boolean }) {
    // 运行中：只进工作区看进度，禁止 autoContinue（会 abort 当前流再开新的）
    // 未在跑且要续做：带 autoContinue=1，进入后自动点「继续生成三维」等价逻辑
    const q = new URLSearchParams({ case: caseName });
    if (opts?.resume) q.set("autoContinue", "1");
    router.push(`/work?${q.toString()}`);
  }

  return (
    <div className={`proj-shell${opcSetupOnly ? " opc-setup-only" : ""}`}>
      <header className="proj-hero">
        <div className="proj-brand">
          <div className="proj-mark">TM</div>
          <div>
            <h1>TModel</h1>
            <p>
              {opcSetupOnly
                ? "OPC 任务建模 · 先配置，再开始排队建模"
                : "项目管理 · 一个项目对应一个 workspace 个案"}
            </p>
          </div>
        </div>
        <div className="proj-hero-actions">
          <span className="proj-user" title={clientMode ? "本地客户端" : "当前登录账号"}>
            {clientMode ? "本地用户" : userId}
          </span>
          {!clientMode ? (
            <button type="button" className="ghost" onClick={() => void logout()}>
              退出
            </button>
          ) : null}
          {!opcSetupOnly ? (
            <>
              <button type="button" className="ghost" disabled={busy} onClick={refresh}>
                {busy ? "刷新中…" : "刷新"}
              </button>
              <button
                type="button"
                className="primary"
                onClick={() => openCreateModal()}
              >
                新建项目
              </button>
            </>
          ) : null}
        </div>
      </header>

      {error && <div className="proj-banner error">{error}</div>}
      {opcBinding && (
        <div className="proj-banner warn">
          OPC 任务建模：请上传参考图创建项目「{opcBinding.caseName}」
          {opcBinding.taskTitle ? `（${opcBinding.taskTitle}）` : ""}。
          首次跑完材质会自动回传产物并关闭建模页（不标完成）；之后再进可微调，看板标完成请点预览「提交 OPC」。
        </div>
      )}
      {img2 && !img2.configured && (
        <div className="proj-banner warn">工程未配置 IMG2THINGJS_ROOT</div>
      )}

      {!opcSetupOnly ? (
      <main className="proj-grid">
        {cases.length === 0 && !busy && (
          <div className="proj-empty">
            <h2>还没有项目</h2>
            <p>
              先新建项目并上传参考图（可多张），进入工作区后用对话生成体块并预览（默认纯 AI 模式）。
            </p>
            <button type="button" className="primary" onClick={() => openCreateModal()}>
              新建第一个项目
            </button>
          </div>
        )}

        {cases.map((c) => {
          const run = runs[c.name];
          const running = Boolean(run?.busy);
          const statusText = running
            ? `● 运行中 · ${run?.statusLine || "生成中…"}`
            : null;
          return (
          <article
            key={c.name}
            className={`proj-card${running ? " is-running" : ""}`}
          >
            <div className="proj-thumb">
              {c.thumbUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={c.thumbUrl}
                  alt={
                    c.thumbKind === "render"
                      ? `${c.name} 三维预览`
                      : `${c.name} 参考图（尚无渲染）`
                  }
                  loading="lazy"
                  decoding="async"
                />
              ) : (
                <div className="proj-thumb-empty">暂无预览</div>
              )}
              <span
                className={`proj-thumb-badge${c.thumbKind === "render" ? " render" : ""}${running ? " running" : ""}`}
              >
                {running
                  ? "运行中"
                  : c.thumbKind === "render"
                    ? c.modelingBackend === "blender"
                      ? `Blender · ${c.thumbPass || "GLB"}`
                      : `三维 · ${c.thumbPass || "render"}`
                    : c.thumbKind === "reference"
                      ? "暂用参考图"
                      : "无图"}
              </span>
            </div>
            <div className="proj-body">
              <h2>
                {c.name}
                {c.projectKind === "campus" ? (
                  <span className="proj-kind-pill">园区</span>
                ) : null}
                {c.projectKind === "cad" ? (
                  <span className="proj-badge kind">CAD</span>
                ) : null}
                {c.projectKind === "equipment" ? (
                  <span className="proj-kind-pill">设备</span>
                ) : null}
                {c.modelingBackend === "blender" ? (
                  <span className="proj-kind-pill blender">Blender</span>
                ) : null}
                <span className="proj-kind-pill">
                  精细度·
                  {c.modelingDetail === "high"
                    ? "高"
                    : c.modelingDetail === "low"
                      ? "低"
                      : "中"}
                </span>
              </h2>
              <p className={`proj-status${running ? " running" : ""}`}>
                {statusText
                  ? statusText
                  : c.statusLabel || "—"}
                {!running && !statusText && c.projectKind === "campus"
                  ? " · 园区白模"
                  : ""}
                {!running && !statusText && c.projectKind === "equipment"
                  ? " · 设备零件"
                  : ""}
                {!running && !statusText && (c.referenceCount ?? 0) > 0
                  ? ` · 参考图 ${c.referenceCount} 张`
                  : ""}
                {!running && !statusText && c.workflowMode === "ai"
                  ? " · 纯 AI"
                  : !running && !statusText && c.workflowMode === "hybrid"
                    ? " · AI+人工"
                    : !running && !statusText && c.needsWorkflowModeChoice
                      ? " · 待选模式"
                      : ""}
              </p>
              {(c.referenceUrls?.length ?? 0) > 0 && (
                <div className="proj-ref-strip" title="参考图">
                  {c.referenceUrls!.slice(0, 4).map((url) => (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      key={url}
                      src={url}
                      alt=""
                      loading="lazy"
                      decoding="async"
                    />
                  ))}
                </div>
              )}
              <div className="proj-ops">
                <button
                  type="button"
                  className="primary"
                  onClick={() =>
                    goOpen(c.name, {
                      // OPC 案进页不自动强制推进，避免关页再进叠催写
                      resume:
                        !c.name.startsWith("opc-") &&
                        !running &&
                        Boolean(c.hasHandoff),
                    })
                  }
                  title={
                    running
                      ? "进入查看实时进度（关页面会中断当前任务）"
                      : c.hasHandoff
                        ? "进入工作区并自动续跑剩余 pass（structural→form→material）"
                        : "进入工作区打开体块编辑器 / 开始建模"
                  }
                >
                  {running
                    ? "查看运行"
                    : c.hasHandoff
                      ? "继续生成"
                      : "进入编辑"}
                </button>
                <label className="ghost file-btn">
                  换参考图
                  <input
                    type="file"
                    accept="image/*,.heic,.heif,.webp"
                    multiple
                    hidden
                    onChange={(e) => {
                      const files = takeInputFiles(e.target);
                      beginReplace(c.name, files);
                    }}
                  />
                </label>
                <button
                  type="button"
                  className="danger"
                  onClick={() => void onDelete(c.name)}
                >
                  删除
                </button>
              </div>
            </div>
          </article>
          );
        })}
      </main>
      ) : null}

      {(showCreate || replaceTarget || opcSetupOnly) && (
        <div
          className={`proj-modal${opcSetupOnly ? " opc-locked" : ""}`}
          role="dialog"
          aria-modal="true"
        >
          <form
            className="proj-dialog"
            onSubmit={replaceTarget ? onConfirmReplace : onCreate}
          >
            <h2>
              {replaceTarget
                ? `换参考图 · ${replaceTarget}`
                : opcSetupOnly
                  ? "配置建模任务"
                  : "新建项目"}
            </h2>
            <p className="proj-hint">
              {replaceTarget ? (
                <>
                  可上传多张<strong>证据图</strong>（front/rear/left/right
                  等视角平等，共同还原建筑）。请为每张选择视角。其中一张作为
                  <strong>对齐视口</strong>
                  （写入 <code>reference.png</code>
                  ，仅用于体块截图锁相机，不是唯一真相）。
                </>
              ) : createKind === "campus" ? (
                <>
                  园区模式：先建鸟瞰白模与场地底座。上传<strong>园区鸟瞰/场地图</strong>
                  作为总图参考；进入预览后可对单栋悬停高亮、右键添加该楼参考图。
                </>
              ) : createKind === "equipment" ? (
                <>
                  通用设备模式（本机 Blender）：
                  <strong>主体 → 中部 → 细部 → 材质</strong>
                  ，零件<strong>以参考图为准</strong>
                  。只要主体设备外观；不建内部、不建管廊/构架等周边杂件。对齐视口写入{" "}
                  <code>reference.png</code>。
                </>
              ) : createKind === "cad" ? (
                <>
                  CAD P0（本机调试）：上传平面 <strong>DXF</strong>（推荐）或 DWG，
                  确定性挤出墙体 + 楼板 → <code>exports/model.glb</code>
                  。不走参考图自由雕刻。
                </>
              ) : (
                <>
                  可上传多张证据图并选视角；其中一张设为对齐视口（
                  <code>reference.png</code>
                  ）。
                </>
              )}
            </p>
            {!replaceTarget && (
              <div className="field">
                <span>项目类型</span>
                <div className="proj-mode" role="group" aria-label="项目类型">
                  <button
                    type="button"
                    className={createKind === "building" ? "is-on" : ""}
                    onClick={() => setCreateKind("building")}
                  >
                    单栋建筑
                  </button>
                  <button
                    type="button"
                    className={createKind === "equipment" ? "is-on" : ""}
                    onClick={() => {
                      setCreateKind("equipment");
                      setCreateBackend("blender");
                    }}
                  >
                    工业设备
                  </button>
                  {!opcBinding && (
                    <button
                      type="button"
                      className={createKind === "cad" ? "is-on" : ""}
                      onClick={() => {
                        setCreateKind("cad");
                        setCreateBackend("blender");
                        setRefItems([]);
                      }}
                    >
                      CAD
                    </button>
                  )}
                  {/* 园区 / 多栋：暂隐藏入口，后端 campus 逻辑保留 */}
                </div>
              </div>
            )}
            {!replaceTarget &&
              createKind !== "equipment" &&
              createKind !== "cad" && (
              <div className="field">
                <span>建模后端</span>
                <div className="proj-mode" role="group" aria-label="建模后端">
                  <button
                    type="button"
                    className={createBackend === "thingjs" ? "is-on" : ""}
                    disabled={opcEntry}
                    title={opcEntry ? "OPC 入口暂不开放 ThingJS" : undefined}
                    onClick={() => {
                      if (opcEntry) return;
                      setCreateBackend("thingjs");
                    }}
                  >
                    ThingJS
                  </button>
                  <button
                    type="button"
                    className={createBackend === "blender" ? "is-on" : ""}
                    onClick={() => setCreateBackend("blender")}
                  >
                    Blender
                  </button>
                </div>
                <p className="proj-mode-note">
                  {opcEntry
                    ? "OPC 入口当前仅 Blender（ThingJS 已禁用）"
                    : createBackend === "blender"
                      ? "本机 Blender CLI · 预览 model.glb"
                      : "浏览器 ThingJS 工厂预览"}
                </p>
              </div>
            )}
            {!replaceTarget && createKind === "equipment" && (
              <div className="field">
                <span>建模后端</span>
                <p className="proj-mode-note">
                  设备模式固定本机 Blender CLI · 预览 model.glb（不走 ThingJS）
                </p>
              </div>
            )}
            {!replaceTarget && createKind === "cad" && (
              <div className="field">
                <span>建模后端</span>
                <p className="proj-mode-note">
                  CAD 固定本机 Blender · 解析 DXF 后挤出墙体（本机调试入口）
                </p>
              </div>
            )}
            {!replaceTarget && (
              <label className="field">
                <span>项目名称</span>
                <input
                  value={name}
                  onChange={(e) => {
                    if (opcBinding) return;
                    setName(e.target.value);
                  }}
                  onBlur={() => {
                    if (opcBinding) {
                      setName(opcBinding.caseName);
                      return;
                    }
                    setName((v) => normalizeCaseName(v) || suggestName());
                  }}
                  placeholder={
                    createKind === "campus"
                      ? "如：某大学园区（可用中文）"
                      : createKind === "equipment"
                        ? "如：离心泵-A型（可用中文）"
                        : createKind === "cad"
                          ? "如：某总图平面（可用中文）"
                          : "如：办公楼一期（可用中文）"
                  }
                  autoComplete="off"
                  spellCheck={false}
                  required
                  readOnly={Boolean(opcBinding)}
                />
              </label>
            )}
            {!replaceTarget && createKind !== "cad" && (
              <div className="field">
                <span>模型精细度</span>
                <div className="proj-mode" role="group" aria-label="模型精细度">
                  <button
                    type="button"
                    className={createDetail === "low" ? "is-on" : ""}
                    onClick={() => setCreateDetail("low")}
                  >
                    低
                  </button>
                  <button
                    type="button"
                    className={createDetail === "medium" ? "is-on" : ""}
                    onClick={() => setCreateDetail("medium")}
                  >
                    中
                  </button>
                  <button
                    type="button"
                    className={createDetail === "high" ? "is-on" : ""}
                    onClick={() => setCreateDetail("high")}
                  >
                    高
                  </button>
                </div>
                <p className="proj-mode-note">
                  {createDetail === "low"
                    ? "少挖少画，生成更快"
                    : createDetail === "high"
                      ? "环楼真几何 + 密贴图（paint≥2048）"
                      : "对照参考完成结构/造型/材质"}
                </p>
              </div>
            )}
            {!replaceTarget && createKind !== "cad" && (
              <div className="field">
                <span>建模阶段</span>
                <div
                  className="proj-mode proj-stages"
                  role="group"
                  aria-label="建模阶段"
                >
                  <button
                    type="button"
                    className="is-on is-locked"
                    title={
                      createKind === "equipment"
                        ? "主体零件始终启用"
                        : "体块始终启用"
                    }
                    aria-pressed="true"
                    disabled
                  >
                    {createKind === "equipment" ? "主体零件" : "体块"}
                    <span className="proj-stage-tag">必选</span>
                  </button>
                  <button
                    type="button"
                    className={stageStructural ? "is-on" : ""}
                    aria-pressed={stageStructural}
                    onClick={() => setStageStructural((v) => !v)}
                  >
                    {createKind === "equipment" ? "中部零件" : "结构"}
                  </button>
                  <button
                    type="button"
                    className={stageForm ? "is-on" : ""}
                    aria-pressed={stageForm}
                    onClick={() => setStageForm((v) => !v)}
                  >
                    {createKind === "equipment" ? "细部零件" : "造型"}
                  </button>
                  <button
                    type="button"
                    className={stageMaterial ? "is-on" : ""}
                    aria-pressed={stageMaterial}
                    onClick={() => setStageMaterial((v) => !v)}
                  >
                    材质
                  </button>
                </div>
                <p className="proj-mode-note">
                  {createKind === "equipment"
                    ? "主体零件必选；未启用档会跳过"
                    : "体块必选；未启用档会跳过"}
                </p>
              </div>
            )}
            <div className="field">
              <span>
                {createKind === "campus" && !replaceTarget
                  ? "园区鸟瞰 / 场地参考图（可多选）"
                  : createKind === "cad" && !replaceTarget
                    ? "CAD 文件（DXF / DWG）"
                    : "参考图（可多选，最多 12 张）"}
              </span>
              <div className="proj-file-row">
                <button
                  type="button"
                  className="ghost file-pick"
                  onClick={() =>
                    (replaceTarget ? replaceFileRef : fileRef).current?.click()
                  }
                >
                  选择文件
                </button>
                <span className="proj-file-status">
                  {refItems.length > 0
                    ? createKind === "cad"
                      ? `已选 ${refItems[0]?.file.name || "CAD"}`
                      : `已选 ${refItems.length} 张证据图（第 1 张为对齐视口，可调整）`
                    : "未选择文件"}
                </span>
                <input
                  ref={replaceTarget ? replaceFileRef : fileRef}
                  type="file"
                  accept={
                    createKind === "cad" && !replaceTarget
                      ? ".dxf,.dwg,application/dxf,image/vnd.dxf"
                      : "image/*,.heic,.heif,.webp"
                  }
                  multiple={!(createKind === "cad" && !replaceTarget)}
                  hidden
                  onChange={(e) => {
                    const files = takeInputFiles(e.target);
                    if (createKind === "cad" && !replaceTarget) {
                      const cad = files.find((f) =>
                        /\.(dxf|dwg)$/i.test(f.name),
                      );
                      setRefItems(
                        cad
                          ? [
                              {
                                id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
                                file: cad,
                                viewpoint: "plan",
                              },
                            ]
                          : [],
                      );
                      return;
                    }
                    appendFiles(files);
                  }}
                />
              </div>
            </div>
            {refItems.length > 0 && (
              <div className="proj-create-strip">
                {refItems.map((item, i) => (
                  <div
                    key={item.id}
                    className={`proj-create-item${i === 0 ? " primary" : ""}`}
                  >
                    {createKind === "cad" ? (
                      <div
                        style={{
                          height: 96,
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "center",
                          background: "#0f172a",
                          color: "#94a3b8",
                          fontWeight: 700,
                          fontSize: 13,
                        }}
                      >
                        {(item.file.name.split(".").pop() || "CAD").toUpperCase()}
                      </div>
                    ) : (
                      /* eslint-disable-next-line @next/next/no-img-element */
                      <img
                        src={filePreviewUrls[i]}
                        alt={i === 0 ? "对齐视口" : `证据 ${i}`}
                      />
                    )}
                    <div className="proj-create-meta">
                      <span className="proj-create-role">
                        {i === 0 ? "对齐视口" : `证据 ${i}`}
                      </span>
                      <span className="proj-create-name" title={item.file.name}>
                        {item.file.name}
                      </span>
                      <label className="proj-vp">
                        <span>视角</span>
                        <select
                          value={item.viewpoint}
                          onChange={(e) => {
                            const v = e.target.value;
                            setRefItems((prev) =>
                              prev.map((x) =>
                                x.id === item.id ? { ...x, viewpoint: v } : x,
                              ),
                            );
                          }}
                        >
                          {REF_VIEWPOINTS.map((opt) => (
                            <option key={opt.value || "auto"} value={opt.value}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                      </label>
                    </div>
                    <div className="proj-create-actions">
                      {i !== 0 && (
                        <button
                          type="button"
                          className="ghost tiny primary-set"
                          onClick={() => setAsPrimary(item.id)}
                        >
                          设为对齐视口
                        </button>
                      )}
                      <button
                        type="button"
                        className="ghost tiny"
                        onClick={() =>
                          setRefItems((prev) =>
                            prev.filter((x) => x.id !== item.id),
                          )
                        }
                      >
                        移除
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
            {!replaceTarget && (
              <label className="field">
                <span>
                  建模提示词{" "}
                  <em className="proj-optional-tag">可选</em>
                </span>
                <textarea
                  className="proj-user-prompt"
                  value={userPrompt}
                  onChange={(e) => {
                    const next = e.target.value.slice(0, 4000);
                    setUserPrompt(next);
                    // 提示词与阶段开关对齐：写「不要材质/白膜/简模」时自动关掉材质档
                    const compact = next.replace(/\s+/g, "");
                    if (
                      /不要材质|无材质|别做材质|跳过材质|不要贴图|无贴图|白膜即可|只要白膜|只要白模|简模/.test(
                        compact,
                      )
                    ) {
                      setStageMaterial(false);
                    }
                    if (
                      /只要体块|仅体块|只要白膜|只要白模|不做造型|不要造型/.test(
                        compact,
                      )
                    ) {
                      setStageForm(false);
                      setStageMaterial(false);
                    }
                  }}
                  rows={3}
                  maxLength={4000}
                  placeholder={
                    createKind === "equipment"
                      ? "例如：只要泵体主体，不要底座管廊；金属拉丝银；忽略背景杂物…"
                      : createKind === "cad"
                        ? "例如：三层别墅南向入口；阳台在二层；不要室内隔墙…"
                        : "例如：白膜即可不要材质；浅色石材立面；忽略周边树木…"
                  }
                />
                <p className="proj-mode-note">
                  上传参考后可补充文字说明（风格、重点、勿建项）。写「白膜/简模/不要材质」会自动关闭材质档并跳过
                  material-pass；与参考图几何冲突时以图为准。
                  {userPrompt.trim()
                    ? ` 已输入 ${userPrompt.trim().length} 字`
                    : ""}
                </p>
              </label>
            )}
            <div className="proj-dialog-actions">
              {!opcSetupOnly ? (
                <button
                  type="button"
                  className="ghost"
                  disabled={creating}
                  onClick={() => {
                    setShowCreate(false);
                    setReplaceTarget(null);
                    setRefItems([]);
                    setUserPrompt("");
                    setCreateKind("building");
                    setCreateBackend("blender");
                  }}
                >
                  取消
                </button>
              ) : (
                <p className="proj-hint" style={{ margin: 0, flex: 1 }}>
                  配置完成后点「创建并开始建模」：有空位将自动开跑（无需再点开始），否则先排队
                </p>
              )}
              <button
                type="submit"
                className="primary"
                disabled={creating || refItems.length === 0}
              >
                {creating
                  ? replaceTarget
                    ? "更新中…"
                    : opcSetupOnly
                      ? "提交并排队…"
                      : "创建中…"
                  : replaceTarget
                    ? "保存参考图"
                    : opcSetupOnly
                      ? "创建并开始建模"
                      : "创建"}
              </button>
            </div>
          </form>
        </div>
      )}


    </div>
  );
}

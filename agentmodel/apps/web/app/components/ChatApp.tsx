"use client";

import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  useAgentRuns,
  type TimelineItem,
} from "./AgentRunProvider";
import {
  beaconSchedulerLeave,
  pingSchedulerPresence,
  suppressNextSchedulerLeave,
} from "../lib/opcSchedulerBrowser";

type SkillSummary = {
  name: string;
  description: string;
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
  workflowMode?: "ai" | "hybrid" | null;
  needsWorkflowModeChoice?: boolean;
  modelingBackend?: "thingjs" | "blender";
  projectKind?: "building" | "campus" | "equipment" | "cad";
};

type WorkflowMode = "ai" | "hybrid";

type Img2Status = {
  configured: boolean;
  root: string | null;
  rootExists: boolean;
  canonicalExists: boolean;
  editorPort: number;
  editorUp?: boolean;
  cases: CaseSummary[];
  userId?: string;
  error?: string;
};

type LlmSettings = {
  apiKey: string;
  baseURL: string;
  model: string;
};

type AgentEvent =
  | { type: "session"; sessionId: string }
  | { type: "text_delta"; text: string }
  | { type: "skill_loaded"; name: string }
  | { type: "tool_call"; id: string; name: string; arguments: string }
  | { type: "tool_result"; id: string; name: string; result: string }
  | { type: "status"; message: string }
  | { type: "done"; sessionId: string }
  | { type: "error"; message: string };

const LLM_STORAGE_KEY = "skillagent.llm";
/** 按项目隔离的模型配置：互不影响，可并行用不同模型跑不同 case */
const LLM_BY_CASE_KEY = "skillagent.llmByCase";
const AUTO_PIPELINE_KEY = "skillagent.autoPipeline";

const FALLBACK_LLM: LlmSettings = {
  apiKey: "",
  baseURL: "https://token.uino.com/v1",
  model: "gpt-6.2-astra",
};

const TEST_FALLBACK_LLM: LlmSettings = {
  apiKey: "",
  baseURL: "https://token.uino.com/v1",
  model: "gpt-6.2-astra",
};

function isWorkspaceUserId(id?: string | null): boolean {
  const u = String(id || "")
    .trim()
    .toLowerCase();
  return (
    u === "admin" ||
    u === "test" ||
    u === "opc" ||
    /^opc-u-[a-f0-9]{12}$/.test(u)
  );
}

function isOpcUserId(id?: string | null): boolean {
  const u = String(id || "")
    .trim()
    .toLowerCase();
  return u === "opc" || /^opc-u-[a-f0-9]{12}$/.test(u);
}

/** Busy footer: distinguish LLM think vs long Blender CLI / tool wait. */
function busyStatusLabel(items: TimelineItem[]): string {
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i];
    if (it.kind !== "tool" || it.result !== undefined) continue;
    const name = it.name || "";
    if (
      /write_img2blender_scene|run_img2blender_build|write_img2thingjs_case_file/i.test(
        name,
      )
    ) {
      return "Blender 构建中…（写后自动 CLI，密窗稿可能需数分钟）";
    }
    if (/review_img2blender_stage|review_img2thingjs/i.test(name)) {
      return "阶段验收中…";
    }
    if (/continue_img2/i.test(name)) return "连跑推进中…";
    if (/unstick_img2/i.test(name)) return "排障分析中…";
    if (/derive_img2/i.test(name)) return "分析参考中…";
    if (/paint_facade|run_img2blender_paint/i.test(name)) {
      return "绘制贴图中…";
    }
    return `执行中：${name}`;
  }
  return "思考中…";
}

function llmStorageKeys(userId?: string | null) {
  const u = String(userId || "")
    .trim()
    .toLowerCase();
  const suffix = isWorkspaceUserId(u) ? `.${u}` : "";
  return {
    global: `${LLM_STORAGE_KEY}${suffix}`,
    byCase: `${LLM_BY_CASE_KEY}${suffix}`,
  };
}

function fallbackLlmForUser(userId?: string | null): LlmSettings {
  return String(userId || "").trim().toLowerCase() === "test"
    ? { ...TEST_FALLBACK_LLM }
    : { ...FALLBACK_LLM };
}

/**
 * Kickoff / forced-advance / 系统催办 prompts go to the model but must not flood the chat UI.
 * 注意：JS `\b` 不认中文边界；另有一类以 `[系统催办` 开头、内嵌整段 `[强制推进` 的催办。
 */
function isInternalAgentPrompt(text: string): boolean {
  const t = String(text || "").trimStart();
  return (
    /^\[IMG2_CONTINUE\]/i.test(t) ||
    /^\[强制推进[\s\]]/i.test(t) ||
    /^\[系统催办[\s\]]/i.test(t) ||
    /^\[死循环排障/i.test(t) ||
    /^\[IMG2_AUTO_PIPELINE/i.test(t) ||
    /^\[IMG2_LOCAL_PATCH\]/i.test(t) ||
    /^请继续 Blender case：/i.test(t) ||
    /^请继续 img2thingjs case：/i.test(t) ||
    /主流程未完成，禁止结束/.test(t) ||
    /\[强制推进[\s\]]/.test(t)
  );
}

function displayUserPromptText(text: string): string {
  if (!isInternalAgentPrompt(text)) return text;
  const head = String(text || "");
  const force = head.match(/强制推进\s+(\w+)(?:\s+(\d+\/\d+))?/);
  if (force) {
    if (force[1] && force[2]) return `系统催写 · ${force[1]}（${force[2]}）`;
    if (force[1]) return `系统催写 · ${force[1]}`;
  }
  const urge = head.match(/系统催办\s+(\d+\/\d+)/);
  if (urge?.[1]) return `系统催办（${urge[1]}）`;
  if (/死循环排障/.test(head)) return "系统排障 · 已注入修复计划";
  return "已发起建模续做";
}

/** Always on — toggle is hidden from UI; keep helper for mount hydrate. */
function loadAutoPipelinePref(): boolean {
  if (typeof window === "undefined") return true;
  try {
    localStorage.setItem(AUTO_PIPELINE_KEY, "1");
  } catch {
    /* ignore */
  }
  return true;
}

function loadStoredLlm(userId?: string | null): Partial<LlmSettings> | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = localStorage.getItem(llmStorageKeys(userId).global);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<LlmSettings>;
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

function loadLlmByCaseMap(
  userId?: string | null,
): Record<string, Partial<LlmSettings>> {
  if (typeof window === "undefined") return {};
  try {
    const raw = localStorage.getItem(llmStorageKeys(userId).byCase);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, Partial<LlmSettings>>;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function saveLlmForScope(
  caseName: string | null | undefined,
  llm: LlmSettings,
  userId?: string | null,
) {
  if (typeof window === "undefined") return;
  try {
    const payload = {
      apiKey: llm.apiKey,
      baseURL: llm.baseURL,
      model: llm.model,
    };
    const keys = llmStorageKeys(userId);
    if (!caseName) {
      localStorage.setItem(keys.global, JSON.stringify(payload));
      return;
    }
    const map = loadLlmByCaseMap(userId);
    map[caseName] = payload;
    localStorage.setItem(keys.byCase, JSON.stringify(map));
  } catch {
    /* ignore quota */
  }
}

const TEST_CASES_EMPTY_API_KEY = new Set([
  "editor-mass-20268888888",
  "editor-mass-20260911gpt",
  "editor-mass-2026660909",
]);

/** 有 case 用该案专属配置；没有则用全局默认。案首次进入时继承全局并落盘锁定。 */
function loadLlmForScope(
  caseName: string | null | undefined,
  base: LlmSettings,
  userId?: string | null,
): LlmSettings {
  const owner = String(userId || "")
    .trim()
    .toLowerCase();
  let next: LlmSettings;
  if (!caseName) {
    next = mergeLlm(base, loadStoredLlm(userId));
  } else {
    const map = loadLlmByCaseMap(userId);
    if (map[caseName]) {
      next = mergeLlm(base, map[caseName]);
    } else {
      next = mergeLlm(base, loadStoredLlm(userId));
      saveLlmForScope(caseName, next, userId);
    }
  }
  // test 指定项目：API Key 强制为空（不沿用 admin/env 密钥）
  if (
    owner === "test" &&
    caseName &&
    TEST_CASES_EMPTY_API_KEY.has(caseName) &&
    next.apiKey
  ) {
    next = { ...next, apiKey: "" };
    saveLlmForScope(caseName, next, userId);
  }
  return next;
}

function mergeLlm(
  base: LlmSettings,
  override?: Partial<LlmSettings> | null,
): LlmSettings {
  return {
    apiKey: (override?.apiKey ?? base.apiKey ?? "").trim(),
    baseURL: (override?.baseURL ?? base.baseURL ?? FALLBACK_LLM.baseURL).trim(),
    model: (override?.model ?? base.model ?? FALLBACK_LLM.model).trim(),
  };
}

export function ChatApp(props: {
  initialCase?: string | null;
  autoContinue?: boolean;
  /**
   * Father 分配座位后带入：自动点「开始 AI 建模」。
   * 仍须走 Father start-modeling 占座；取消排队后重进不得跳过调度直接开跑。
   */
  autoStart?: boolean;
}) {
  const initialCase = props.initialCase?.trim() || null;
  const autoContinue = Boolean(props.autoContinue);
  const autoStart = Boolean(props.autoStart);
  const {
    runs,
    startChat,
    cancelRun,
    patchRunItems,
    setRunSession,
    setRunStatus,
  } = useAgentRuns();
  const [skills, setSkills] = useState<SkillSummary[]>([]);
  const [skillsError, setSkillsError] = useState<string | null>(null);
  const [img2, setImg2] = useState<Img2Status | null>(null);
  const [img2Busy, setImg2Busy] = useState(false);
  /** Logged-in workspace owner — never assume admin (test handoff would write to wrong tree). */
  const [authUserId, setAuthUserId] = useState<string | null>(null);
  /** 身份请求结束前不要先画 admin 侧栏，避免 OPC 入口闪一下模型配置 */
  const [authReady, setAuthReady] = useState(false);
  const [clientMode, setClientMode] = useState(false);
  const [workflowMode, setWorkflowMode] = useState<WorkflowMode | null>(null);
  const [showModePicker, setShowModePicker] = useState(false);
  const [modePickBusy, setModePickBusy] = useState(false);
  const [llm, setLlm] = useState<LlmSettings>(FALLBACK_LLM);
  const [llmReady, setLlmReady] = useState(false);
  const [autoPipeline, setAutoPipeline] = useState(true);
  const autoPipelineRef = useRef(true);
  const [showKey, setShowKey] = useState(false);
  const [input, setInput] = useState("");
  const [pendingImages, setPendingImages] = useState<string[]>([]);
  const [activeCase, setActiveCase] = useState<string | null>(initialCase);
  const [sessionId, setSessionId] = useState<string | undefined>();
  const activeCaseRef = useRef<string | null>(initialCase);
  const [items, setItems] = useState<TimelineItem[]>([]);
  const [busy, setBusy] = useState(false);
  const uiBusy = busy;
  /** 点击「开始 AI 建模」立刻锁住，避免 await 排队/blender-build 期间连点 */
  const [startAiLock, setStartAiLock] = useState(false);
  const startAiLockRef = useRef(false);
  const [opcSubmitMsg, setOpcSubmitMsg] = useState<string | null>(null);
  const [workspaceUrl, setWorkspaceUrl] = useState<string | null>(null);
  const [workspaceLabel, setWorkspaceLabel] = useState("工作区");
  const [iframeNonce, setIframeNonce] = useState(0);
  /** 全局建模排队蒙版：确认入队 / 等待中 */
  const [queueGate, setQueueGate] = useState<{
    phase: "confirm" | "waiting";
    caseName: string;
    ahead: number;
    etaMin: number;
  } | null>(null);
  const timelineRef = useRef<HTMLElement | null>(null);
  const sessionIdRef = useRef<string | undefined>(undefined);
  const llmRef = useRef(llm);
  const serverLlmRef = useRef<Partial<LlmSettings> | null>(null);
  const autoEmbedDone = useRef(false);
  const bootstrappedCase = useRef<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const pendingQueueJobRef = useRef<null | (() => Promise<void>)>(null);
  const queueTimersRef = useRef<{
    heartbeat?: ReturnType<typeof setInterval>;
    poll?: ReturnType<typeof setInterval>;
  }>({});
  const caseRunKey = activeCase || "__none__";
  const liveRun = runs[caseRunKey];

  function clearQueueTimers() {
    const t = queueTimersRef.current;
    if (t.heartbeat) clearInterval(t.heartbeat);
    if (t.poll) clearInterval(t.poll);
    queueTimersRef.current = {};
  }

  async function postQueue(
    action: string,
    caseName: string,
  ): Promise<{
    ok?: boolean;
    granted?: boolean;
    needConfirm?: boolean;
    state?: string;
    ahead?: number;
    etaMin?: number;
    error?: string;
  }> {
    const res = await fetch("/api/modeling-queue", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action, case: caseName }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(
        (data as { error?: string }).error || `队列请求失败 (${res.status})`,
      );
    }
    return data as {
      ok?: boolean;
      granted?: boolean;
      needConfirm?: boolean;
      state?: string;
      ahead?: number;
      etaMin?: number;
    };
  }

  function unlockStartAi() {
    startAiLockRef.current = false;
    setStartAiLock(false);
  }

  function stopQueueWait(opts?: { release?: boolean; caseName?: string }) {
    clearQueueTimers();
    const name = opts?.caseName || queueGate?.caseName || activeCaseRef.current;
    pendingQueueJobRef.current = null;
    setQueueGate(null);
    unlockStartAi();
    if (name) {
      void postQueue("cancel", name).catch(() => undefined);
      if (opts?.release) {
        void postQueue("release", name).catch(() => undefined);
      }
    }
  }

  function startQueueWatch(caseName: string) {
    clearQueueTimers();
    const tickHb = () => {
      void postQueue("heartbeat", caseName)
        .then((data) => {
          if (data.state === "waiting" || data.state === "need_confirm") {
            setQueueGate((prev) =>
              prev && prev.caseName === caseName
                ? {
                    ...prev,
                    phase: "waiting",
                    ahead: data.ahead ?? prev.ahead,
                    etaMin: data.etaMin ?? prev.etaMin,
                  }
                : prev,
            );
          }
        })
        .catch(() => undefined);
    };
    const tickPoll = async () => {
      try {
        const acq = await postQueue("acquire", caseName);
        if (acq.granted || acq.state === "granted" || acq.state === "running") {
          clearQueueTimers();
          setQueueGate(null);
          const job = pendingQueueJobRef.current;
          pendingQueueJobRef.current = null;
          if (job) await job();
        } else {
          setQueueGate((prev) =>
            prev && prev.caseName === caseName
              ? {
                  ...prev,
                  phase: "waiting",
                  ahead: acq.ahead ?? prev.ahead,
                  etaMin: acq.etaMin ?? prev.etaMin,
                }
              : prev,
          );
        }
      } catch {
        /* ignore transient */
      }
    };
    tickHb();
    void tickPoll();
    queueTimersRef.current.heartbeat = setInterval(tickHb, 8_000);
    queueTimersRef.current.poll = setInterval(() => void tickPoll(), 4_000);
  }

  /**
   * 全局最多 2 路：有空位直接跑；否则弹蒙版确认排队。
   * 返回 true 表示已立刻获得槽位并应继续执行；false 表示已转入排队 UI。
   */
  async function runWithModelingQueue(
    caseName: string,
    job: () => Promise<void>,
  ): Promise<boolean> {
    const view = await postQueue("request", caseName);
    if (view.granted || view.state === "granted" || view.state === "running") {
      await job();
      return true;
    }
    if (view.needConfirm || view.state === "need_confirm") {
      pendingQueueJobRef.current = job;
      setQueueGate({
        phase: "confirm",
        caseName,
        ahead: view.ahead ?? 0,
        etaMin: view.etaMin ?? (view.ahead ?? 0) * 15,
      });
      return false;
    }
    // 已在 waiting
    if (view.state === "waiting") {
      pendingQueueJobRef.current = job;
      setQueueGate({
        phase: "waiting",
        caseName,
        ahead: view.ahead ?? 0,
        etaMin: view.etaMin ?? (view.ahead ?? 0) * 15,
      });
      startQueueWatch(caseName);
      return false;
    }
    await job();
    return true;
  }

  async function onConfirmQueue() {
    const gate = queueGate;
    if (!gate) return;
    try {
      const view = await postQueue("confirm", gate.caseName);
      if (view.granted || view.state === "granted" || view.state === "running") {
        clearQueueTimers();
        setQueueGate(null);
        const job = pendingQueueJobRef.current;
        pendingQueueJobRef.current = null;
        if (job) await job();
        return;
      }
      setQueueGate({
        phase: "waiting",
        caseName: gate.caseName,
        ahead: view.ahead ?? gate.ahead,
        etaMin: view.etaMin ?? gate.etaMin,
      });
      startQueueWatch(gate.caseName);
    } catch (err) {
      setItems((prev) => [
        ...prev,
        {
          kind: "error",
          message: err instanceof Error ? err.message : String(err),
        },
      ]);
      stopQueueWait({ caseName: gate.caseName });
    }
  }

  function onCancelQueue() {
    stopQueueWait({ caseName: queueGate?.caseName });
  }

  // 关页：取消排队并释放本 case 槽位；有调度时一并释放 Father 槽位。
  // 只用 pagehide（避免与 beforeunload 双触发）；跳 waiting 时用 suppress 防误 release。
  const opcTaskIdRef = useRef<string | null>(null);
  const leaveBeaconSentRef = useRef(false);
  useEffect(() => {
    leaveBeaconSentRef.current = false;
    function onLeave() {
      if (leaveBeaconSentRef.current) return;
      leaveBeaconSentRef.current = true;
      const name = queueGate?.caseName || activeCaseRef.current;
      if (name) {
        const body = JSON.stringify({
          action: "release",
          case: name,
        });
        try {
          if (navigator.sendBeacon) {
            navigator.sendBeacon(
              "/api/modeling-queue",
              new Blob([body], { type: "application/json" }),
            );
          }
        } catch {
          /* ignore */
        }
        void postQueue("cancel", name).catch(() => undefined);
        void postQueue("release", name).catch(() => undefined);
      }
      beaconSchedulerLeave(opcTaskIdRef.current);
    }
    window.addEventListener("pagehide", onLeave);
    return () => {
      window.removeEventListener("pagehide", onLeave);
      clearQueueTimers();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queueGate?.caseName]);

  function openInWorkspace(url: string, label: string) {
    setWorkspaceUrl(toPublicEditorUrl(url));
    setWorkspaceLabel(label);
    setIframeNonce((n) => n + 1);
  }

  // Platform default is pure AI; treat unset as AI (hybrid entry is hidden).
  const isAiMode = workflowMode !== "hybrid";

  function openWorkspaceForMode(
    mode: WorkflowMode,
    caseName: string,
    meta?: {
      hasHandoff?: boolean;
      previewHint?: string;
      currentPass?: string | null;
    } | null,
  ) {
    if (mode === "ai") {
      openCasePreview(caseName, {
        pass: meta?.currentPass,
        hint: meta?.previewHint,
      });
      return;
    }
    if (meta?.hasHandoff) {
      openCasePreview(caseName, {
        pass: meta?.currentPass,
        hint: meta?.previewHint,
      });
    } else {
      openInWorkspace(editorHomeUrl(caseName), `编辑 · ${caseName}`);
    }
  }

  function currentUserId(): string | null {
    const fromAuth = (authUserId || "").trim();
    if (isWorkspaceUserId(fromAuth)) return fromAuth;
    const fromStatus = (img2?.userId || "").trim();
    if (isWorkspaceUserId(fromStatus)) return fromStatus;
    return null;
  }

  function editorHomeUrl(caseName?: string | null) {
    const c = caseName ?? activeCaseRef.current;
    const u = currentUserId();
    if (!u) return "/img2-editor/";
    if (c) {
      return `/img2-editor/?case=${encodeURIComponent(c)}&user=${encodeURIComponent(u)}`;
    }
    return `/img2-editor/?user=${encodeURIComponent(u)}`;
  }

  /** 当前场景预览（ThingJS preview.html），不是体块编辑器 */
  function casePreviewUrl(
    caseName: string,
    pass?: string | null,
    hint?: string | null,
  ) {
    const withClient = (url: string) => {
      if (!clientMode) return url;
      try {
        const u = new URL(url, "http://local.invalid");
        u.searchParams.set("client", "1");
        return `${u.pathname}${u.search}`;
      } catch {
        return url.includes("?") ? `${url}&client=1` : `${url}?client=1`;
      }
    };
    if (hint && (hint.includes("preview-glb.html") || hint.includes("preview.html"))) {
      const abs = toPublicEditorUrl(hint);
      try {
        const u = new URL(abs, "http://local.invalid");
        if (hint.includes("preview.html") && !hint.includes("preview-glb")) {
          if (pass) u.searchParams.set("pass", normalizePreviewPass(pass));
          u.searchParams.set("from", "editor");
          if (!u.searchParams.has("follow")) u.searchParams.set("follow", "1");
        }
        return withClient(`${u.pathname}${u.search}`);
      } catch {
        return withClient(abs);
      }
    }
    const meta = img2?.cases?.find((c) => c.name === caseName);
    const backend = meta?.modelingBackend;
    if (backend === "blender") {
      const user = currentUserId() || "admin";
      // CAD 已出墙体 GLB：直接三维；图生未完成仍用阶段截图。
      const mode = meta?.projectKind === "cad" ? "glb" : "still";
      return withClient(
        `/img2-editor/case/${encodeURIComponent(user)}/${encodeURIComponent(caseName)}/preview-glb.html?mode=${mode}`,
      );
    }
    const p = normalizePreviewPass(pass || "structural-pass");
    const user = currentUserId() || "admin";
    return withClient(
      `/img2-editor/case/${encodeURIComponent(user)}/${encodeURIComponent(caseName)}/preview.html?pass=${encodeURIComponent(p)}&from=editor&follow=1`,
    );
  }

  function normalizePreviewPass(pass: string) {
    const p = (pass || "").trim();
    if (!p || p === "complete") return "structural-pass";
    if (p === "local-patch") return "structural-pass";
    return p;
  }

  function openCasePreview(
    caseName: string,
    opts?: { pass?: string | null; hint?: string | null },
  ) {
    openInWorkspace(
      casePreviewUrl(caseName, opts?.pass, opts?.hint),
      `预览 · ${caseName}`,
    );
  }

  /** Normalize legacy :8787 links to same-origin /img2-editor */
  function toPublicEditorUrl(url: string) {
    let next = url
      .replace(/^https?:\/\/127\.0\.0\.1:\d+/i, "/img2-editor")
      .replace(/^https?:\/\/localhost:\d+/i, "/img2-editor");
    if (next === "/img2-editor") next = "/img2-editor/";
    return next;
  }

  useEffect(() => {
    sessionIdRef.current = sessionId;
  }, [sessionId]);

  useEffect(() => {
    activeCaseRef.current = activeCase;
  }, [activeCase]);

  useEffect(() => {
    llmRef.current = llm;
  }, [llm]);

  useEffect(() => {
    setAutoPipeline(loadAutoPipelinePref());
  }, []);

  // OPC：有会话时冲刷提交队列；并向调度报活（关页则释放槽位，再次进入需重新排队）
  useEffect(() => {
    if (!activeCase) return;
    let cancelled = false;
    let syncTimer: ReturnType<typeof setInterval> | undefined;
    let presenceTimer: ReturnType<typeof setInterval> | undefined;

    async function boot() {
      try {
        const data = await fetch("/api/opc/session", {
          credentials: "same-origin",
        }).then((r) => r.json());
        if (
          cancelled ||
          !data?.authenticated ||
          data?.binding?.caseName !== activeCase
        ) {
          return;
        }
        const taskId = String(data?.session?.taskId || data?.binding?.taskId || "").trim();
        if (taskId) {
          opcTaskIdRef.current = taskId;
          pingSchedulerPresence(taskId);
          presenceTimer = setInterval(() => {
            if (!cancelled) pingSchedulerPresence(taskId);
          }, 20_000);
        }
      } catch {
        return;
      }
      const tickSync = () => {
        if (cancelled) return;
        void fetch("/api/opc/sync", {
          method: "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "process" }),
        }).catch(() => undefined);
      };
      tickSync();
      syncTimer = setInterval(tickSync, 15_000);
    }

    void boot();
    return () => {
      cancelled = true;
      if (syncTimer) clearInterval(syncTimer);
      if (presenceTimer) clearInterval(presenceTimer);
    };
  }, [activeCase]);

  // 材质主流程完成后：自动 template-artifacts（不置 done）→ 仅首次关页。
  // 根因修复：
  // 1) 服务端 sweep 可能先回传 → 前端拿到 already-auto；用 shouldClose（未 ack 关页）仍关一次。
  // 2) img2 轮询会拆掉 effect；成功关页路径不再被 cancelled 吞掉。
  const opcAutoMaterialDoneRef = useRef<string | null>(null);
  const opcAutoMaterialInflightRef = useRef(false);
  useEffect(() => {
    if (!activeCase) return;
    const opcCase =
      isOpcUserId(authUserId) || /^opc-/i.test(String(activeCase).trim());
    if (!opcCase) return;
    const label = String(
      img2?.cases?.find((c) => c.name === activeCase)?.statusLabel || "",
    );
    if (!/主流程完成/.test(label)) return;
    const key = `${activeCase}:auto-close`;
    if (opcAutoMaterialDoneRef.current === key) return;
    if (opcAutoMaterialInflightRef.current) return;

    let stopped = false;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;

    const closeAfterAuto = (msg: string) => {
      opcAutoMaterialDoneRef.current = key;
      setOpcSubmitMsg(msg);
      setItems((prev) => [...prev, { kind: "status", message: msg }]);
      const taskId = opcTaskIdRef.current;
      // 先 ack，避免关页失败/再进又关
      try {
        const body = JSON.stringify({
          action: "auto-close-ack",
          case: activeCase,
          ...(taskId ? { taskId } : {}),
        });
        if (navigator.sendBeacon) {
          navigator.sendBeacon(
            "/api/opc/sync",
            new Blob([body], { type: "application/json" }),
          );
        } else {
          void fetch("/api/opc/sync", {
            method: "POST",
            credentials: "same-origin",
            headers: { "Content-Type": "application/json" },
            body,
            keepalive: true,
          }).catch(() => undefined);
        }
      } catch {
        /* ignore */
      }
      beaconSchedulerLeave(taskId);
      window.setTimeout(() => {
        try {
          window.close();
        } catch {
          /* ignore */
        }
        try {
          const u = new URL(window.location.href);
          u.pathname = "/task";
          u.search = "opc=material-done";
          u.hash = "";
          window.location.replace(u.toString());
        } catch {
          setOpcSubmitMsg(`${msg}。若页面未自动关闭，可直接关掉本标签页。`);
        }
      }, 800);
    };

    const run = async () => {
      if (opcAutoMaterialDoneRef.current === key) return;
      opcAutoMaterialInflightRef.current = true;
      try {
        const r = await fetch("/api/opc/sync", {
          method: "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "auto-material",
            case: activeCase,
          }),
        });
        const data = (await r.json().catch(() => ({}))) as {
          ok?: boolean;
          didPublish?: boolean;
          shouldClose?: boolean;
          reason?: string;
          filename?: string;
          previewFilename?: string;
        };
        if (!data?.ok) {
          if (!stopped) {
            retryTimer = setTimeout(() => {
              void run();
            }, 8_000);
          }
          return;
        }
        if (data.reason === "already-completed") {
          opcAutoMaterialDoneRef.current = key;
          if (!stopped) {
            setOpcSubmitMsg(
              "该任务已在 OPC 标为完成。可继续微调；无需再自动关页。",
            );
          }
          return;
        }
        // 首次回传（含 sweep 已回传但未关过页）→ 关页一次
        if (data.shouldClose || data.didPublish) {
          const pair = [data.filename, data.previewFilename]
            .filter(Boolean)
            .join(" + ");
          const msg = pair
            ? `材质已完成：已回传 ${pair} 到 OPC（任务未标完成），即将关闭页面`
            : "材质已完成：已回传产物到 OPC（任务未标完成），即将关闭页面";
          closeAfterAuto(msg);
          return;
        }
        // 已真实回传且已关过页：再进只提示，不关（早产空壳回传会被服务端作废并重推）
        opcAutoMaterialDoneRef.current = key;
        if (!stopped && data.reason === "already-auto") {
          setOpcSubmitMsg(
            "产物此前已自动回传过。可继续微调；看板标完成请点预览「提交 OPC」。",
          );
        }
      } catch {
        if (!stopped) {
          retryTimer = setTimeout(() => {
            void run();
          }, 8_000);
        }
      } finally {
        opcAutoMaterialInflightRef.current = false;
      }
    };

    void run();
    return () => {
      stopped = true;
      if (retryTimer) clearTimeout(retryTimer);
    };
  }, [activeCase, authUserId, img2?.cases]);

  // 挂载时检测 localStorage 是否有"上次失败的请求" → 顶部提示并提供重试
  const [retryPending, setRetryPending] = useState<{
    message: string;
    images: string[];
    caseName?: string | null;
    autoPipeline?: boolean;
  } | null>(null);
  useEffect(() => {
    try {
      const raw = localStorage.getItem("skillagent.lastFailedRequest");
      if (!raw) return;
      const j = JSON.parse(raw);
      if (Date.now() - (j.at || 0) > 30 * 60 * 1000) {
        localStorage.removeItem("skillagent.lastFailedRequest");
        return;
      }
      setRetryPending({
        message: String(j.message || ""),
        images: Array.isArray(j.images) ? j.images : [],
        caseName: j.caseName || null,
        autoPipeline: j.autoPipeline,
      });
    } catch {
      /* ignore */
    }
  }, []);

  async function retryLast() {
    if (!retryPending) return;
    const p = retryPending;
    setRetryPending(null);
    try {
      localStorage.removeItem("skillagent.lastFailedRequest");
    } catch {}
    if (p.caseName) setActiveCase(p.caseName);
    setAutoPipeline(true);
    await sendMessage(p.message, p.images);
  }

  useEffect(() => {
    autoPipelineRef.current = autoPipeline;
    try {
      localStorage.setItem(AUTO_PIPELINE_KEY, autoPipeline ? "1" : "0");
    } catch {
      /* ignore */
    }
  }, [autoPipeline]);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/auth")
      .then(async (res) => {
        const data = await res.json();
        const id = data?.user?.id;
        if (!cancelled && data?.clientMode) setClientMode(true);
        if (!cancelled && isWorkspaceUserId(id)) {
          setAuthUserId(id);
        }
      })
      .catch(() => undefined)
      .finally(() => {
        if (!cancelled) setAuthReady(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Desktop client: also persist LLM defaults to APPDATA config.json
  useEffect(() => {
    if (!clientMode || !llmReady) return;
    const t = window.setTimeout(() => {
      void fetch("/api/config", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          llm: {
            apiKey: llm.apiKey,
            baseURL: llm.baseURL,
            model: llm.model,
          },
        }),
      }).catch(() => undefined);
    }, 600);
    return () => window.clearTimeout(t);
  }, [clientMode, llmReady, llm.apiKey, llm.baseURL, llm.model]);

  useEffect(() => {
    // 一进 test 账号就把这三个项目在本地的 API Key 清掉（即使用户未打开过工作区）
    if (authUserId !== "test" || typeof window === "undefined") return;
    try {
      const keys = llmStorageKeys("test");
      const raw = localStorage.getItem(keys.byCase);
      const map = raw
        ? (JSON.parse(raw) as Record<string, Partial<LlmSettings>>)
        : {};
      let changed = false;
      for (const name of TEST_CASES_EMPTY_API_KEY) {
        const cur = map[name];
        if (!cur) {
          map[name] = {
            apiKey: "",
            baseURL: TEST_FALLBACK_LLM.baseURL,
            model: TEST_FALLBACK_LLM.model,
          };
          changed = true;
          continue;
        }
        if (cur.apiKey) {
          map[name] = { ...cur, apiKey: "" };
          changed = true;
        }
      }
      if (changed) {
        localStorage.setItem(keys.byCase, JSON.stringify(map));
      }
    } catch {
      /* ignore */
    }
  }, [authUserId]);

  useEffect(() => {
    let cancelled = false;
    // Wait for login identity so test gets its own defaults / localStorage scope
    const owner = authUserId;
    if (!owner) return;
    fetch("/api/config")
      .then(async (res) => {
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "加载配置失败");
        const server = data.llm as Partial<LlmSettings>;
        serverLlmRef.current = server;
        const base = mergeLlm(fallbackLlmForUser(owner), server);
        const next = loadLlmForScope(activeCaseRef.current, base, owner);
        if (!cancelled) {
          setLlm(next);
          setLlmReady(true);
        }
      })
      .catch(() => {
        if (!cancelled) {
          const next = loadLlmForScope(
            activeCaseRef.current,
            fallbackLlmForUser(owner),
            owner,
          );
          setLlm(next);
          setLlmReady(true);
        }
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authUserId]);

  // 切换项目时加载该项目专属模型配置（与其它项目互不影响）
  useEffect(() => {
    if (!llmReady) return;
    const owner = currentUserId();
    if (!owner) return;
    const base = mergeLlm(fallbackLlmForUser(owner), serverLlmRef.current);
    setLlm(loadLlmForScope(activeCase, base, owner));
  }, [activeCase, llmReady, authUserId, img2?.userId]);

  function updateLlm<K extends keyof LlmSettings>(key: K, value: LlmSettings[K]) {
    setLlm((prev) => {
      const next = { ...prev, [key]: value };
      saveLlmForScope(activeCaseRef.current, next, currentUserId());
      return next;
    });
  }

  function resetLlmToServerDefault() {
    fetch("/api/config")
      .then(async (res) => {
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "加载配置失败");
        const server = data.llm as Partial<LlmSettings>;
        serverLlmRef.current = server;
        const owner = currentUserId();
        const next = mergeLlm(fallbackLlmForUser(owner), server);
        setLlm(next);
        saveLlmForScope(activeCaseRef.current, next, owner);
      })
      .catch(() => undefined);
  }

  const refreshImg2 = useCallback(() => {
    fetch("/api/img2thingjs?action=status")
      .then(async (res) => {
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "img2thingjs 状态失败");
        setImg2(data);
        if (
          !autoEmbedDone.current &&
          data.editorUp &&
          typeof data.editorPort === "number" &&
          !initialCase
        ) {
          autoEmbedDone.current = true;
          setWorkspaceUrl("/img2-editor/");
          setWorkspaceLabel("体块编辑器");
        }
      })
      .catch((err: Error) =>
        setImg2({
          configured: false,
          root: null,
          rootExists: false,
          canonicalExists: false,
          editorPort: 8787,
          cases: [],
          error: err.message,
        }),
      );
  }, [initialCase]);

  // 对话流挂在 Provider：本页镜像 items/busy，跑完刷新预览
  const prevBusyRef = useRef(false);
  useEffect(() => {
    if (!liveRun) return;
    if (liveRun.items.length) setItems(liveRun.items);
    setBusy(liveRun.busy);
    if (liveRun.sessionId) {
      setSessionId(liveRun.sessionId);
      sessionIdRef.current = liveRun.sessionId;
    }
    if (prevBusyRef.current && !liveRun.busy) {
      refreshImg2();
      setWorkspaceUrl((url) => {
        if (
          url &&
          (url.includes("preview.html") || url.includes("preview-glb.html"))
        ) {
          setIframeNonce((n) => n + 1);
        }
        return url;
      });
    }
    prevBusyRef.current = liveRun.busy;
  }, [liveRun, refreshImg2]);

  useEffect(() => {
    fetch("/api/skills")
      .then(async (res) => {
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "加载 skills 失败");
        setSkills(data.skills ?? []);
      })
      .catch((err: Error) => setSkillsError(err.message));
    refreshImg2();
  }, [refreshImg2]);

  useEffect(() => {
    const el = timelineRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  }, [items, uiBusy]);

  const canSend = useMemo(
    () =>
      (input.trim().length > 0 || pendingImages.length > 0) &&
      !uiBusy &&
      llmReady &&
      (isOpcUserId(authUserId) || llm.apiKey.trim().length > 0) &&
      llm.model.trim().length > 0,
    [
      input,
      pendingImages.length,
      uiBusy,
      llmReady,
      llm.apiKey,
      llm.model,
      authUserId,
    ],
  );

  const currentCase =
    (activeCase && img2?.cases?.find((c) => c.name === activeCase)) ||
    null;
  const editorReady = Boolean(img2?.editorUp);
  const canContinueCurrent = Boolean(currentCase?.hasHandoff);

  function handleEvent(event: AgentEvent, markAssistant: () => void) {
    switch (event.type) {
      case "session":
        setSessionId(event.sessionId);
        sessionIdRef.current = event.sessionId;
        break;
      case "text_delta":
        markAssistant();
        setItems((prev) => {
          const next = [...prev];
          const last = next[next.length - 1];
          if (last?.kind === "text" && last.role === "assistant") {
            next[next.length - 1] = {
              ...last,
              text: last.text + event.text,
            };
            return next;
          }
          return [
            ...next,
            { kind: "text", role: "assistant", text: event.text },
          ];
        });
        break;
      case "skill_loaded":
        setItems((prev) => [...prev, { kind: "skill", name: event.name }]);
        break;
      case "tool_call":
        setItems((prev) => [
          ...prev,
          {
            kind: "tool",
            name: event.name,
            arguments: event.arguments,
          },
        ]);
        break;
      case "tool_result":
        setItems((prev) => {
          const next = [...prev];
          for (let i = next.length - 1; i >= 0; i--) {
            const item = next[i];
            if (
              item.kind === "tool" &&
              item.name === event.name &&
              item.result === undefined
            ) {
              next[i] = { ...item, result: event.result };
              break;
            }
          }
          return next;
        });
        break;
      case "error":
        setItems((prev) => [
          ...prev,
          { kind: "error", message: event.message },
        ]);
        break;
      case "status":
        setItems((prev) => [
          ...prev,
          { kind: "status", message: event.message },
        ]);
        break;
      case "done":
        break;
    }
  }

  async function fileToDataUrl(file: File): Promise<string> {
    const bitmap = await createImageBitmap(file);
    const maxSide = 1280;
    const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
    const w = Math.max(1, Math.round(bitmap.width * scale));
    const h = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("无法处理图片");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(bitmap, 0, 0, w, h);
    bitmap.close();
    const dataUrl = canvas.toDataURL("image/jpeg", 0.85);
    if (dataUrl.length > 5_000_000) {
      throw new Error("图片过大，请换更小的图");
    }
    return dataUrl;
  }

  async function addImageFiles(files: FileList | File[]) {
    const list = Array.from(files).filter((f) => f.type.startsWith("image/"));
    if (!list.length) return;
    const room = Math.max(0, 4 - pendingImages.length);
    if (room <= 0) {
      setItems((prev) => [
        ...prev,
        { kind: "status", message: "最多附加 4 张图片" },
      ]);
      return;
    }
    try {
      const urls: string[] = [];
      for (const file of list.slice(0, room)) {
        urls.push(await fileToDataUrl(file));
      }
      setPendingImages((prev) => [...prev, ...urls].slice(0, 4));
    } catch (err) {
      setItems((prev) => [
        ...prev,
        {
          kind: "error",
          message: err instanceof Error ? err.message : String(err),
        },
      ]);
    }
  }

  function removePendingImage(idx: number) {
    setPendingImages((prev) => prev.filter((_, i) => i !== idx));
  }

  async function loadCaseSession(caseName: string): Promise<{
    sessionId: string;
    items: TimelineItem[];
  }> {
    const res = await fetch("/api/session", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "ensure", case: caseName }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "加载会话失败");
    return {
      sessionId: String(data.sessionId),
      items: Array.isArray(data.items) ? (data.items as TimelineItem[]) : [],
    };
  }

  async function switchToCase(
    caseName: string,
    opts?: { preview?: boolean },
  ) {
    try {
      // 切 case 不中断旧 case 后台任务
      const existing = runs[caseName];
      setBusy(Boolean(existing?.busy));
      if (existing?.busy || (existing?.items?.length ?? 0) > 0) {
        setActiveCase(caseName);
        activeCaseRef.current = caseName;
        setSessionId(existing.sessionId);
        sessionIdRef.current = existing.sessionId;
        setItems(existing.items);
        setPendingImages([]);
        setInput("");
      } else {
        const { sessionId: sid, items: history } =
          await loadCaseSession(caseName);
        setActiveCase(caseName);
        activeCaseRef.current = caseName;
        setSessionId(sid);
        sessionIdRef.current = sid;
        setRunSession(caseName, sid);
        patchRunItems(caseName, history);
        setItems(history);
        setPendingImages([]);
        setInput("");
      }

      if (opts?.preview) {
        const c = img2?.cases?.find((x) => x.name === caseName);
        const url = casePreviewUrl(
          caseName,
          "structural-pass",
          c?.previewHint || null,
        );
        openInWorkspace(url, `预览 · ${caseName}`);
      }
    } catch (err) {
      setItems((prev) => [
        ...prev,
        {
          kind: "error",
          message: err instanceof Error ? err.message : String(err),
        },
      ]);
    }
  }

  async function sendMessage(message: string, images: string[] = []) {
    const trimmed = message.trim();
    const imgs = images.slice(0, 4);
    if ((!trimmed && imgs.length === 0) || uiBusy) return;

    const seedItems: TimelineItem[] = [
      ...items,
      {
        kind: "text",
        role: "user",
        // Keep full prompt in state (for the model path); UI shortens via displayUserPromptText.
        text: trimmed || "（图片）",
        images: imgs.length ? imgs : undefined,
      },
    ];
    setItems(seedItems);
    setBusy(true);

    const caseName = activeCaseRef.current || "";

    await startChat({
      caseName,
      message: trimmed || "请查看我发送的图片。",
      images: imgs,
      sessionId: sessionIdRef.current,
      llm: llmRef.current,
      autoPipeline: autoPipelineRef.current,
      seedItems,
    });
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (!canSend) return;
    const message = input.trim();
    const images = [...pendingImages];
    setInput("");
    setPendingImages([]);
    await sendMessage(message, images);
  }

  async function onOpenEditor() {
    if (workflowMode === "ai") {
      setItems((prev) => [
        ...prev,
        {
          kind: "text",
          role: "assistant",
          text: "当前为纯 AI 模式，不开放体块编辑器。请用「开始 AI 建模」或发指令生成体块。",
        },
      ]);
      return;
    }
    setImg2Busy(true);
    try {
      const res = await fetch("/api/img2thingjs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "start-editor" }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "启动编辑器失败");
      const url = editorHomeUrl(activeCaseRef.current);
      openInWorkspace(url, activeCaseRef.current ? `编辑 · ${activeCaseRef.current}` : "体块编辑器");
      autoEmbedDone.current = true;
      setItems((prev) => [
        ...prev,
        {
          kind: "text",
          role: "assistant",
          text: activeCaseRef.current
            ? data.alreadyRunning
              ? `体块编辑器已在右侧（项目 ${activeCaseRef.current}）。摆好体块后在编辑器里「生成交接」；交接成功后回项目列表点「继续生成」，或点侧栏「继续生成三维」。`
              : `体块编辑器已打开并锁定项目 ${activeCaseRef.current}。摆好体块 → 生成交接 → 回列表点「继续生成」。`
            : data.alreadyRunning
              ? `体块编辑器已在右侧。请从项目列表进入具体项目后再交接。`
              : `体块编辑器已打开。请从项目列表进入具体项目。`,
        },
      ]);
      refreshImg2();
    } catch (err) {
      setItems((prev) => [
        ...prev,
        {
          kind: "error",
          message: err instanceof Error ? err.message : String(err),
        },
      ]);
    } finally {
      setImg2Busy(false);
    }
  }

  async function onContinueCase(
    caseName: string,
    opts?: { alreadySwitched?: boolean; skipQueue?: boolean },
  ) {
    const run = async () => {
    try {
      if (!opts?.alreadySwitched) {
        const { sessionId: sid, items: history } =
          await loadCaseSession(caseName);
        setActiveCase(caseName);
        activeCaseRef.current = caseName;
        setSessionId(sid);
        sessionIdRef.current = sid;
        setItems(history);
        setPendingImages([]);
      }

      const res = await fetch(
        `/api/img2thingjs?action=continue&case=${encodeURIComponent(caseName)}`,
      );
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "读取续做失败");

      const inspect = data.inspect as
        | {
            needsStructuralWork?: boolean;
            formTodo?: boolean;
            materialTodo?: boolean;
            hasMassDecomposition?: boolean;
            thingConstructorCount?: number;
            previewPass?: string;
            previewUrl?: string;
          }
        | undefined;

      let resumeHint = "从 structural-pass 开始往下做";
      const isCad =
        data.projectKind === "cad" || currentCase?.projectKind === "cad";
      const isBlender =
        !isCad &&
        (data.modelingBackend === "blender" ||
          currentCase?.modelingBackend === "blender");
      if (isCad) {
        resumeHint =
          "CAD 确定性管线：run_cad2blender_pipeline → inspect_cad2blender_case；禁止图生雕刻。";
      } else if (inspect?.needsStructuralWork) {
        resumeHint = isBlender
          ? "当前卡在【结构】：只改 scripts/build_scene.py（SCULPT_PASS=structural-pass），入口/压檐/cue；写后自动 Blender CLI。"
          : "当前卡在【结构】：只打磨 structural-pass（壳内 mass 拆分），过门禁后再进造型；禁止无故重写已过关内容以外的大段。";
      } else if (inspect?.formTodo) {
        resumeHint = isBlender
          ? "结构已过。从【造型 form-refinement】接着做：build_scene.py 建 facade-*；禁贴图。"
          : "结构已过关。从【造型 form-refinement】接着做：整面 facade + 每立面 groove/mullion/form-fin/relief（≥4），禁只铺素色薄板，禁 style.image；对照参考密窗格做出可读竖挺节奏。不要重做 structural 体量。";
      } else if (inspect?.materialTodo) {
        resumeHint = isBlender
          ? "结构+造型已过。从【材质 material-pass】：paint→assets→build_scene.py 挂图。"
          : "结构+造型已过关。从【材质 material-pass】接着做（gen_img2thingjs_facade_maps → 挂 assets），不要重做结构/造型几何。";
      } else {
        resumeHint = isBlender
          ? "主流程门禁已过：硬刷新 preview-glb；不要整段重跑。"
          : "主流程门禁已过：仅对照预览做必要微调，或确认 ?pass=material-pass；不要整段重跑。";
      }

      const prompt = isCad
        ? [
            `[IMG2_CONTINUE] case=${caseName}`,
            `续做「${caseName}」（CAD→Blender）：${resumeHint}`,
            "硬规则：load_skill(cad2blender)；P1 单户外立面：pipeline → derive_cad_semantics → continue。",
            "禁止全图挤墙、img2blender、四阶段雕刻。",
            "1) load_skill(cad2blender)",
            "2) run_cad2blender_pipeline（聚类；needsSemantics 时不要挤全图）",
            "3) derive_cad_semantics（选 1 户）",
            "4) continue_cad2blender_case → inspect，ok 且 exterior-unit 即完成",
            data.editorPreviewUrl || inspect?.previewUrl
              ? `预览：${inspect?.previewUrl || data.editorPreviewUrl}`
              : "",
            "",
            "续做提示摘录：",
            String(data.continuePrompt || "").slice(0, 2000),
          ]
            .filter(Boolean)
            .join("\n")
        : isBlender
        ? [
            `[IMG2_CONTINUE] case=${caseName}`,
            `续做「${caseName}」（Blender 四阶段）：${resumeHint}`,
            "硬规则：load_skill(img2blender)；只用 write_img2blender_scene / continue_img2blender_case；禁止 img2thingjs 与 createThingModel.js。",
            "1) load_skill(img2blender) + continue_img2blender_case",
            "2) 体块→结构→造型→材质；用 bpy Boolean/Bevel（geom_ops）；每档自动 CLI→glb+blend",
            "3) 结构前 derive_img2blender_parts（无清单时）",
            "4) Todo 未清禁止进下一档；未完成看阶段截图，完成可开 model.blend",
            data.editorPreviewUrl || inspect?.previewUrl
              ? `预览：${inspect?.previewUrl || data.editorPreviewUrl}`
              : "",
            inspect
              ? `体检：needsStructuralWork=${inspect.needsStructuralWork} formTodo=${inspect.formTodo} materialTodo=${inspect.materialTodo} previewPass=${inspect.previewPass || ""}`
              : "",
            "",
            "续做提示摘录：",
            String(data.continuePrompt || "").slice(0, 2000),
          ]
            .filter(Boolean)
            .join("\n")
        : [
            `[IMG2_CONTINUE] case=${caseName}`,
            `续做「${caseName}」：${resumeHint}`,
            "硬规则：按体检 Todo 只做当前未完成档；已过关的 pass 禁止推倒重来（除非 hygiene/门禁明确失败）。",
            "1) load_skill + continue_img2thingjs_case + 看返回的 needsStructuralWork/formTodo/materialTodo",
            "2) 若结构未过：mass-tower-shaft/crown* + mass-podium-* → write → 门禁",
            "3) 若仅造型未过：整面 facade + groove/mullion/relief 立面深度（≥4），禁素板糊弄，禁贴图 → write → 门禁",
            "4) 若仅材质未过：gen_img2thingjs_facade_maps（密窗格调 cols/rows）→ 挂图（禁 reference.png）→ write → 门禁",
            "5) Todo 未清禁止进下一档；完成给 ?pass=material-pass",
            data.hasHandoff
              ? "已存在 editor-handoff；外包络冻结。"
              : "未检测到 editor-handoff，先确认 case。",
            data.editorPreviewUrl || inspect?.previewUrl
              ? `预览：${inspect?.previewUrl || data.editorPreviewUrl}`
              : "",
            inspect
              ? `体检：needsStructuralWork=${inspect.needsStructuralWork} formTodo=${inspect.formTodo} materialTodo=${inspect.materialTodo} massDecomp=${inspect.hasMassDecomposition} previewPass=${inspect.previewPass || ""} things=${inspect.thingConstructorCount}`
              : "",
            "",
            "续做提示摘录：",
            String(data.continuePrompt || "").slice(0, 2000),
          ]
            .filter(Boolean)
            .join("\n");

      const previewUrl = inspect?.previewUrl || data.editorPreviewUrl;
      if (previewUrl) {
        openInWorkspace(String(previewUrl), `预览 · ${caseName}`);
      }

      await sendMessage(prompt);
    } catch (err) {
      setItems((prev) => [
        ...prev,
        {
          kind: "error",
          message: err instanceof Error ? err.message : String(err),
        },
      ]);
      void postQueue("release", caseName).catch(() => undefined);
    }
    };

    if (opts?.skipQueue) {
      await run();
      return;
    }
    try {
      await runWithModelingQueue(caseName, run);
    } catch (err) {
      setItems((prev) => [
        ...prev,
        {
          kind: "error",
          message: err instanceof Error ? err.message : String(err),
        },
      ]);
    }
  }

  // 从项目管理页进入：先解析工作流模式；未选择则弹窗，选完再开预览/编辑器
  useEffect(() => {
    if (!initialCase) return;
    if (bootstrappedCase.current === initialCase) return;
    const owner = currentUserId();
    if (!owner) return;
    let cancelled = false;
    const existing = runs[initialCase];
    const preferPreview = Boolean(existing?.busy || autoContinue);

    void (async () => {
      try {
        setActiveCase(initialCase);
        activeCaseRef.current = initialCase;

        let modeInfo: {
          needsChoice?: boolean;
          mode?: WorkflowMode | null;
          state?: { mode: WorkflowMode } | null;
        } = {};
        try {
          const mr = await fetch(
            `/api/img2thingjs?action=workflow-mode&case=${encodeURIComponent(initialCase)}`,
          ).then((r) => r.json());
          if (!cancelled && !mr.error) modeInfo = mr;
        } catch {
          /* treat as needs choice below */
        }
        if (cancelled) return;

        // Platform default: pure AI only. Hybrid picker is hidden.
        if (modeInfo.needsChoice) {
          try {
            await fetch("/api/img2thingjs", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                action: "set-workflow-mode",
                case: initialCase,
                mode: "ai",
              }),
            });
          } catch {
            /* ignore */
          }
        }

        const mode: WorkflowMode =
          modeInfo.mode === "hybrid" || modeInfo.state?.mode === "hybrid"
            ? "hybrid"
            : "ai";
        setWorkflowMode(mode);
        setShowModePicker(false);

        if (existing?.busy) {
          setSessionId(existing.sessionId);
          sessionIdRef.current = existing.sessionId;
          setItems(existing.items);
          setBusy(true);
          setImg2Busy(true);
          try {
            await fetch("/api/img2thingjs", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ action: "start-editor" }),
            });
          } catch {
            /* editor may already be up */
          }
          if (cancelled) return;
          try {
            const st = await fetch("/api/img2thingjs?action=status").then((r) =>
              r.json(),
            );
            const c = (st.cases || []).find(
              (x: { name?: string }) => x.name === initialCase,
            );
            if (!cancelled) {
              openWorkspaceForMode(mode, initialCase, c);
            }
          } catch {
            openWorkspaceForMode(mode, initialCase, null);
          }
          refreshImg2();
          bootstrappedCase.current = initialCase;
          autoEmbedDone.current = true;
          return;
        }

        const { sessionId: sid, items: history } =
          await loadCaseSession(initialCase);
        if (cancelled) return;
        setSessionId(sid);
        sessionIdRef.current = sid;
        const cached =
          existing && existing.items.length > 0 ? existing.items : history;
        setItems(cached);
        setRunSession(initialCase, sid);
        patchRunItems(initialCase, cached);

        setImg2Busy(true);
        let caseMeta: {
          hasHandoff?: boolean;
          previewHint?: string;
          currentPass?: string | null;
        } | null = null;
        try {
          if (mode === "hybrid") {
            const res = await fetch("/api/img2thingjs", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ action: "start-editor" }),
            });
            const data = await res.json();
            if (!res.ok) throw new Error(data.error || "启动编辑器失败");
          }
          const st = await fetch("/api/img2thingjs?action=status").then((r) =>
            r.json(),
          );
          caseMeta =
            (st.cases || []).find(
              (x: { name?: string }) => x.name === initialCase,
            ) || null;
        } catch (err) {
          if (cancelled) return;
          setItems((prev) => [
            ...prev,
            {
              kind: "error",
              message: err instanceof Error ? err.message : String(err),
            },
          ]);
        }
        if (cancelled) return;

        const usePreview =
          preferPreview ||
          mode === "ai" ||
          Boolean(caseMeta?.hasHandoff);
        if (usePreview) {
          openCasePreview(initialCase, {
            pass: caseMeta?.currentPass,
            hint: caseMeta?.previewHint,
          });
        } else {
          openInWorkspace(
            editorHomeUrl(initialCase),
            `编辑 · ${initialCase}`,
          );
        }
        refreshImg2();
        bootstrappedCase.current = initialCase;
        autoEmbedDone.current = true;

        // 首次进项目自动「开始 AI 建模」：OPC / autostart=1；已过体块或正在跑则不重复开。
        const opcCase =
          isOpcUserId(authUserId) ||
          isOpcUserId(img2?.userId) ||
          /^opc-/i.test(initialCase);
        const passNow = String(caseMeta?.currentPass || "");
        const alreadyPastBlockout =
          Boolean(caseMeta?.hasHandoff) ||
          /structural|form|material/i.test(passNow);
        const historyStarted = cached.some(
          (it) =>
            it.kind === "tool" ||
            (it.kind === "text" &&
              it.role === "assistant" &&
              /开始|建模|continue|blender|结构|造型|材质/i.test(
                String((it as { text?: string }).text || ""),
              )),
        );
        const shouldAutoStart =
          !existing?.busy &&
          !alreadyPastBlockout &&
          !historyStarted &&
          (autoStart || opcCase);

        if (shouldAutoStart) {
          setItems((prev) => [
            ...prev,
            {
              kind: "text",
              role: "assistant",
              text: `正在自动开始「${initialCase}」建模…`,
            },
          ]);
          try {
            const u = new URL(window.location.href);
            if (u.searchParams.has("autostart")) {
              u.searchParams.delete("autostart");
              window.history.replaceState({}, "", u.pathname + u.search);
            }
          } catch {
            /* ignore */
          }
          // 禁止 skipQueue：OPC 必须先 Father 占座；取消排队后重进若没空位应回 /waiting。
          void onStartAiBlockout();
        } else if (autoContinue && !initialCase.startsWith("opc-")) {
          await onContinueCase(initialCase, { alreadySwitched: true });
        } else if (mode === "ai") {
          setItems((prev) => [
            ...prev,
            {
              kind: "text",
              role: "assistant",
              text: caseMeta?.hasHandoff
                ? `已进入项目「${initialCase}」（纯 AI 模式）。右侧为场景预览。点「继续生成三维」或直接发指令续做结构/造型/材质。`
                : alreadyPastBlockout || historyStarted
                  ? `已进入项目「${initialCase}」。可点「继续生成三维」或发指令续做。`
                  : `已进入项目「${initialCase}」（纯 AI 模式）。右侧为预览。点「开始 AI 建模」或输入指令，将按参考图剪影生成体块（须像参考建筑分体，不是随便几个竖盒）。`,
            },
          ]);
        } else if (!usePreview) {
          setItems((prev) => [
            ...prev,
            {
              kind: "text",
              role: "assistant",
              text: `已进入项目「${initialCase}」（AI+人工）。右侧为体块编辑器。摆好后交接，再点「继续生成三维」。`,
            },
          ]);
        } else {
          setItems((prev) => [
            ...prev,
            {
              kind: "text",
              role: "assistant",
              text: `已进入项目「${initialCase}」（AI+人工）。右侧为场景预览。需要续做时请点「继续生成三维」或直接输入指令。`,
            },
          ]);
        }
      } catch (err) {
        if (cancelled) return;
        setItems((prev) => [
          ...prev,
          {
            kind: "error",
            message: err instanceof Error ? err.message : String(err),
          },
        ]);
      } finally {
        if (!cancelled) setImg2Busy(false);
      }
    })();

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialCase, autoContinue, autoStart, authUserId, img2?.userId]);

  async function onChooseWorkflowMode(mode: WorkflowMode) {
    if (!initialCase && !activeCaseRef.current) return;
    const caseName = initialCase || activeCaseRef.current!;
    setModePickBusy(true);
    try {
      const res = await fetch("/api/img2thingjs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "set-workflow-mode",
          case: caseName,
          mode,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "保存模式失败");
      setWorkflowMode(mode);
      setShowModePicker(false);

      let caseMeta: {
        hasHandoff?: boolean;
        previewHint?: string;
        currentPass?: string | null;
      } | null = null;
      setImg2Busy(true);
      try {
        if (mode === "hybrid") {
          await fetch("/api/img2thingjs", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ action: "start-editor" }),
          });
        }
        const st = await fetch("/api/img2thingjs?action=status").then((r) =>
          r.json(),
        );
        setImg2(st);
        caseMeta =
          (st.cases || []).find(
            (x: { name?: string }) => x.name === caseName,
          ) || null;
      } catch {
        /* preview still ok */
      } finally {
        setImg2Busy(false);
      }

      openWorkspaceForMode(mode, caseName, caseMeta);
      autoEmbedDone.current = true;
      bootstrappedCase.current = caseName;

      setItems((prev) => [
        ...prev,
        {
          kind: "text",
          role: "assistant",
          text:
            mode === "ai"
              ? `已选择「纯 AI」：右侧仅预览。点「开始 AI 建模」或发指令，将按参考图剪影生成体块。`
              : `已选择「AI+人工」：可打开体块编辑器摆块并交接，再继续结构/造型/材质。`,
        },
      ]);
    } catch (err) {
      setItems((prev) => [
        ...prev,
        {
          kind: "error",
          message: err instanceof Error ? err.message : String(err),
        },
      ]);
    } finally {
      setModePickBusy(false);
    }
  }

  async function onStartAiBlockout(opts?: { skipQueue?: boolean }) {
    const caseName = activeCaseRef.current;
    if (!caseName) return;
    if (startAiLockRef.current || busy || queueGate) return;
    startAiLockRef.current = true;
    setStartAiLock(true);

    // OPC：无论手动/自动开跑，都必须先向 Father 入队/占座。
    // skipQueue 只表示「跳过本机 2 路蒙版」，不得跳过 Father（取消排队后重进会误开跑）。
    const opcCaseNow =
      isOpcUserId(authUserId) ||
      isOpcUserId(img2?.userId) ||
      /^opc-/i.test(caseName);
    try {
      const sess = await fetch("/api/opc/session", {
        credentials: "same-origin",
      }).then((r) => r.json());
      const taskId = String(sess?.binding?.taskId || "").trim();
      if (sess?.authenticated && taskId) {
        const startRes = await fetch("/api/opc/scheduler/start-modeling", {
          method: "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ taskId }),
        });
        const startData = (await startRes.json().catch(() => ({}))) as {
          error?: string;
          state?: string;
          waitingUrl?: string;
          redirectUrl?: string;
        };
        if (!startRes.ok) {
          throw new Error(
            startData.error || `调度排队失败 HTTP ${startRes.status}`,
          );
        }
        if (startData.state === "queued") {
          unlockStartAi();
          // Father 已判 queued：跳 waiting 时禁止 pagehide leave 再 release，
          // 否则会触发 queued→assigning→queued 抖动。
          suppressNextSchedulerLeave(taskId);
          void fetch("/api/opc/scheduler/untrack", {
            method: "POST",
            credentials: "same-origin",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ taskId }),
          }).catch(() => undefined);
          if (startData.waitingUrl) {
            window.location.replace(startData.waitingUrl);
            return;
          }
          setItems((prev) => [
            ...prev,
            {
              kind: "text",
              role: "assistant",
              text: "调度无空闲座位，已重新进入排队。请从 OPC 打开排队页或稍后再进。",
            },
          ]);
          return;
        }
        // assigned / running：Father 已占座 → 可跳过本机排队蒙版
        if (
          startData.state === "assigned" ||
          startData.state === "running"
        ) {
          // 若座位在别的 Worker，必须跟 redirectUrl 过去（否则本机开跑但 Father 记在他机）
          const redirectUrl = String(startData.redirectUrl || "").trim();
          if (redirectUrl) {
            try {
              const dest = new URL(redirectUrl, window.location.origin);
              if (dest.host !== window.location.host) {
                unlockStartAi();
                window.location.replace(dest.toString());
                return;
              }
            } catch {
              /* ignore bad url; stay and skipQueue */
            }
          }
          opts = { ...opts, skipQueue: true };
        } else {
          // preparing / cancelled / 未知：禁止当已占座直接开跑
          unlockStartAi();
          setItems((prev) => [
            ...prev,
            {
              kind: "error",
              message: `调度状态为 ${startData.state || "unknown"}，尚未占座，不能开始建模。请重新从 OPC 进入或点「开始 AI 建模」。`,
            },
          ]);
          return;
        }
      } else if (opcCaseNow) {
        unlockStartAi();
        setItems((prev) => [
          ...prev,
          {
            kind: "error",
            message:
              "OPC 会话无效或已取消排队，不能直接开跑。请从 OPC 重新打开任务并排队。",
          },
        ]);
        return;
      }
    } catch (err) {
      if (opcCaseNow) {
        unlockStartAi();
        setItems((prev) => [
          ...prev,
          {
            kind: "error",
            message: err instanceof Error ? err.message : String(err),
          },
        ]);
        return;
      }
      // 非 OPC：会话接口失败不挡本机排队开跑
    }

    const caseMeta = img2?.cases?.find((c) => c.name === caseName);
    const backend =
      caseMeta?.modelingBackend ||
      (caseName.startsWith("opc-") ? "blender" : "thingjs");
    const isCadCase = caseMeta?.projectKind === "cad";

    const job = async () => {
      try {
        if (isCadCase) {
          setItems((prev) => [
            ...prev,
            {
              kind: "text",
              role: "assistant",
              text: "CAD→Blender：确定性解析墙线并挤出（cad2blender），非图生雕刻…",
            },
          ]);
          try {
            await onContinueCase(caseName, {
              alreadySwitched: true,
              skipQueue: true,
            });
          } catch (err) {
            setItems((prev) => [
              ...prev,
              {
                kind: "error",
                message: err instanceof Error ? err.message : String(err),
              },
            ]);
            void postQueue("release", caseName).catch(() => undefined);
          }
          return;
        }
        if (backend === "blender") {
          setItems((prev) => [
            ...prev,
            {
              kind: "text",
              role: "assistant",
              text: "Blender 四阶段连跑：体块 → 结构 → 造型 → 材质（写 scripts/build_scene.py，每档自动 CLI）…",
            },
          ]);
          try {
            const res = await fetch("/api/img2thingjs", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ action: "blender-build", case: caseName }),
            });
            const data = await res.json();
            if (!res.ok || data.ok === false) {
              const base =
                data.error || `Blender 失败 exit=${data.exitCode ?? "?"}`;
              const missingExe =
                /未找到 Blender|无法启动 Blender|BLENDER_PATH|ENOENT/i.test(
                  String(base),
                );
              throw new Error(
                missingExe
                  ? `${base}。请确认已安装 Blender，并在 apps/web/.env.local 设置 BLENDER_PATH（当前常用：E:\\Blender43\\blender.exe），然后重启网页服务。`
                  : `${base}（脚本/导出失败，不一定是未安装 Blender）`,
              );
            }
            const previewUrl =
              data.previewUrl ||
              casePreviewUrl(caseName, null, `preview-glb.html`);
            openInWorkspace(previewUrl, `预览 · ${caseName}`);
            await onContinueCase(caseName, {
              alreadySwitched: true,
              skipQueue: true,
            });
          } catch (err) {
            setItems((prev) => [
              ...prev,
              {
                kind: "error",
                message: err instanceof Error ? err.message : String(err),
              },
            ]);
            void postQueue("release", caseName).catch(() => undefined);
          }
          return;
        }

        await sendMessage(
          [
            `[IMG2_CONTINUE] case=${caseName}`,
            `纯 AI 模式：按阶段推进，禁止空转复读。`,
            `若尚无 reviews/editor-handoff.json：只做 blockout。`,
            `唯一标准：白模整体剪影贴近 reference（高宽比、主体个数与相对位置）。先看附图/reference，按你看见的轮廓写盒子；不要套任何常见办公楼体块配方。`,
            `硬格式：export createThingModel(app,options={}) + frameThingModelCamera；new THING.Object3D 根；new THING.Box；options.parent；return root。写完立刻 capture → cmp + likeness；仅 ok 才可 handoff。`,
            `禁止：为凑数量乱加盒；只改 0.1 空转；跳过 capture。`,
            `若 handoff 已在但 factory 仍是弱体块（blockout-* / ≤4 Box 且无 mass-*）：禁止跳 structural；先按参考重写 blockout 剪影。`,
            `若 handoff 已在且体块剪影已可读、SCULPT_PASS 仍是 blockout：立刻 write structural-pass（SCULPT_PASS='structural-pass'，mass-* 壳内拆分对齐参考），再 form → material。`,
            `硬规则：每轮必须有 write_img2thingjs_case_file 或其它工具调用；禁止只贴状态摘要。`,
          ].join("\n"),
          [],
        );
      } finally {
        // 任务体结束：若已进入 chat busy 则由 uiBusy 继续灰显；否则恢复可点
        unlockStartAi();
      }
    };

    try {
      if (opts?.skipQueue) {
        await job();
        return;
      }
      const started = await runWithModelingQueue(caseName, job);
      // 转入排队蒙版时保持锁，取消排队时 unlock；已立刻开跑则由 job.finally 解锁
      if (!started) return;
    } catch (err) {
      unlockStartAi();
      setItems((prev) => [
        ...prev,
        {
          kind: "error",
          message: err instanceof Error ? err.message : String(err),
        },
      ]);
    }
  }

  // 兜底：有 case 但工作区空 → 按模式开预览/编辑器（未选模式时不抢开）
  useEffect(() => {
    if (!initialCase) return;
    if (workspaceUrl) return;
    if (!currentUserId()) return;
    if (showModePicker || !workflowMode) return;
    if (liveRun?.busy || autoContinue || workflowMode === "ai") {
      openCasePreview(initialCase);
    } else {
      openInWorkspace(editorHomeUrl(initialCase), `编辑 · ${initialCase}`);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    initialCase,
    workspaceUrl,
    liveRun?.busy,
    autoContinue,
    authUserId,
    img2?.userId,
    workflowMode,
    showModePicker,
  ]);

  // 生成过程中：若右侧还在编辑器页，自动切到预览（查看运行场景）
  useEffect(() => {
    if (!initialCase || !liveRun?.busy) return;
    if (
      workspaceUrl &&
      (workspaceUrl.includes("preview.html") ||
        workspaceUrl.includes("preview-glb.html"))
    )
      return;
    const hint = img2?.cases?.find((c) => c.name === initialCase)?.previewHint;
    const pass = img2?.cases?.find((c) => c.name === initialCase)?.currentPass;
    openCasePreview(initialCase, { pass, hint });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialCase, liveRun?.busy]);

  // 仅在运行中偶尔拉 status；Blender 截图页内 2s 自刷，父页不要定时整页重载 iframe
  useEffect(() => {
    if (!activeCase || !liveRun?.busy) return;
    const t = setInterval(() => refreshImg2(), 8000);
    return () => clearInterval(t);
  }, [activeCase, liveRun?.busy, refreshImg2]);

  // 预览 iframe「提交到 OPC」结果回传
  useEffect(() => {
    function onMsg(ev: MessageEvent) {
      const data = ev.data as {
        type?: string;
        ok?: boolean;
        message?: string;
        case?: string;
      };
      if (data?.type !== "opc-submit-result") return;
      if (data.case && activeCaseRef.current && data.case !== activeCaseRef.current) {
        return;
      }
      setOpcSubmitMsg(data.message || (data.ok ? "已提交到 OPC" : "提交失败"));
      if (data.ok) {
        setItems((prev) => [
          ...prev,
          {
            kind: "status",
            message: data.message || "已手动提交产出物到 OPC",
          },
        ]);
      }
    }
    window.addEventListener("message", onMsg);
    return () => window.removeEventListener("message", onMsg);
  }, []);

  // 只在 pipeline 阶段真的变了才改 iframe ?pass=（避免 2.5s 轮询触发无意义重挂载）
  // Blender：阶段变化时 bump nonce，强制截图页重读 blender-preview.png
  const lastSyncedPassRef = useRef<string | null>(null);
  useEffect(() => {
    if (!activeCase) return;
    const c = img2?.cases?.find((x) => x.name === activeCase);
    const nextPass = c?.currentPass;
    if (!nextPass) return;
    const normalized = normalizePreviewPass(nextPass);
    if (lastSyncedPassRef.current === normalized) return;

    if (workspaceUrl?.includes("preview-glb.html")) {
      lastSyncedPassRef.current = normalized;
      setIframeNonce((n) => n + 1);
      return;
    }

    if (!workspaceUrl?.includes("preview.html")) return;
    try {
      const u = new URL(workspaceUrl, "http://local.invalid");
      if (u.searchParams.get("follow") === "0") return;
      const cur = u.searchParams.get("pass");
      if (cur === normalized) {
        lastSyncedPassRef.current = normalized;
        return;
      }
      lastSyncedPassRef.current = normalized;
      openCasePreview(activeCase, {
        pass: normalized,
        hint: c?.previewHint,
      });
    } catch {
      /* ignore */
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [img2, activeCase, workspaceUrl]);

  function onCancel() {
    const key = activeCaseRef.current || "__none__";
    cancelRun(key === "__none__" ? "" : key);
  }

  function onReset() {
    const key = activeCaseRef.current || "";
    cancelRun(key);
    setSessionId(undefined);
    sessionIdRef.current = undefined;
    // 工作页保留 URL 上的 case 绑定，只清空对话
    const keep = initialCase || activeCaseRef.current;
    setActiveCase(keep);
    activeCaseRef.current = keep;
    setItems([]);
    setPendingImages([]);
    setInput("");
    setBusy(false);
    if (keep) {
      patchRunItems(keep, []);
      setRunSession(keep, undefined);
    }
    if (workflowMode === "ai") {
      if (keep) openCasePreview(keep);
    } else {
      openInWorkspace(editorHomeUrl(keep), keep ? `编辑 · ${keep}` : "体块编辑器");
    }
    autoEmbedDone.current = true;
    if (keep) {
      void loadCaseSession(keep).then(({ sessionId: sid, items: history }) => {
        setSessionId(sid);
        sessionIdRef.current = sid;
        setRunSession(keep, sid);
        patchRunItems(keep, history);
        setItems(history);
      });
    }
  }

  /** 恢复到「开始 AI 建模」之前：清对话 + 清建模产物 + 预览回到初始脚手架 */
  async function onResetModeling() {
    const keep = activeCaseRef.current || initialCase;
    if (!keep) return;
    const ok = window.confirm(
      `将项目「${keep}」恢复到开始 AI 建模之前？\n\n会清空对话、删除 exports/renders/结构造型材质产物，并还原脚手架脚本。参考图与工作流模式保留。`,
    );
    if (!ok) return;

    cancelRun(keep);
    setBusy(true);
    setImg2Busy(true);
    try {
      const res = await fetch("/api/img2thingjs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "reset-modeling", case: keep }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "重置失败");

      const sid =
        typeof data.sessionId === "string" && data.sessionId
          ? data.sessionId
          : undefined;
      setActiveCase(keep);
      activeCaseRef.current = keep;
      setSessionId(sid);
      sessionIdRef.current = sid;
      setItems([]);
      setPendingImages([]);
      setInput("");
      setBusy(false);
      patchRunItems(keep, []);
      setRunSession(keep, sid);

      const previewUrl =
        typeof data.previewUrl === "string" && data.previewUrl
          ? data.previewUrl
          : null;
      if (previewUrl) {
        openInWorkspace(previewUrl, `预览 · ${keep}`);
      } else if (workflowMode === "ai" || isAiMode) {
        openCasePreview(keep, { pass: "blockout" });
      } else {
        openInWorkspace(editorHomeUrl(keep), `编辑 · ${keep}`);
      }
      setIframeNonce((n) => n + 1);
      autoEmbedDone.current = true;
      refreshImg2();

      setItems([
        {
          kind: "text",
          role: "assistant",
          text:
            data.backend === "blender"
              ? `已重置「${keep}」到开始建模前（Blender 脚手架）。对话已清空，预览已复原。可再点「开始 AI 建模」。`
              : `已重置「${keep}」到开始建模前。对话已清空，预览已复原。可再点「开始 AI 建模」。`,
        },
      ]);
    } catch (err) {
      setItems((prev) => [
        ...prev,
        {
          kind: "error",
          message: err instanceof Error ? err.message : String(err),
        },
      ]);
    } finally {
      setBusy(false);
      setImg2Busy(false);
    }
  }

  // 案名 opc-* 即可先切 OPC 壳，等不到 /api/auth 回来再闪 admin 侧栏
  const opcCaseHint = /^opc-/i.test(
    String(activeCase || initialCase || "").trim(),
  );
  const opcRail = isOpcUserId(authUserId) || opcCaseHint;
  const showAdminRail = authReady && !opcRail;

  return (
    <div className={`shell${opcRail ? " opc-shell" : ""}`}>
      {opcRail ? (
        <header className="opc-topbar">
          <div className="opc-topbar-brand">
            <div className="brand-mark">TM</div>
            <div className="opc-topbar-titles">
              <div className="brand-name">TModel</div>
              <div className="brand-sub">OPC 任务工作区</div>
            </div>
          </div>
          <div className="opc-topbar-meta">
            {img2?.error ? (
              <span className="rail-error">{img2.error}</span>
            ) : activeCase ? (
              <>
                <code className="opc-topbar-case" title={activeCase}>
                  {activeCase}
                </code>
                <span className="opc-topbar-sep" aria-hidden>
                  ·
                </span>
                <span>
                  {currentCase?.statusLabel ||
                    (canContinueCurrent
                      ? "可继续"
                      : currentCase?.modelingBackend === "blender"
                        ? "Blender"
                        : "空场景")}
                </span>
                <span className="opc-topbar-sep" aria-hidden>
                  ·
                </span>
                <span>
                  {workflowMode === "ai"
                    ? "纯 AI"
                    : workflowMode === "hybrid"
                      ? "AI+人工"
                      : "待选模式"}
                </span>
                <span className="opc-topbar-sep" aria-hidden>
                  ·
                </span>
                <span>{editorReady ? "编辑器已连接" : "编辑器未启动"}</span>
              </>
            ) : (
              <span className="rail-muted">等待 OPC 任务项目…</span>
            )}
          </div>
          <div className="opc-topbar-actions">
            {activeCase ? (
              <>
                {canContinueCurrent ? (
                  <button
                    type="button"
                    className="opc-topbar-cta"
                    disabled={uiBusy || Boolean(queueGate)}
                    onClick={() => void onContinueCase(activeCase)}
                  >
                    继续生成
                  </button>
                ) : isAiMode ? (
                  <button
                    type="button"
                    className="opc-topbar-cta"
                    disabled={
                      uiBusy ||
                      startAiLock ||
                      showModePicker ||
                      Boolean(queueGate)
                    }
                    onClick={() => void onStartAiBlockout()}
                  >
                    {startAiLock || uiBusy ? "建模中…" : "开始 AI 建模"}
                  </button>
                ) : (
                  <button
                    type="button"
                    className="opc-topbar-cta"
                    disabled={img2Busy || showModePicker}
                    onClick={() => void onOpenEditor()}
                  >
                    {img2Busy ? "启动中…" : "打开编辑器"}
                  </button>
                )}
                <button
                  type="button"
                  className="ghost tiny"
                  disabled={!workspaceUrl}
                  title="刷新右侧预览"
                  onClick={() => setIframeNonce((n) => n + 1)}
                >
                  刷新预览
                </button>
                <button
                  type="button"
                  className="ghost tiny danger"
                  disabled={uiBusy || img2Busy}
                  title="恢复到开始 AI 建模之前"
                  onClick={() => void onResetModeling()}
                >
                  重置
                </button>
              </>
            ) : null}
          </div>
        </header>
      ) : null}

      {!authReady && !opcRail ? (
        <aside className="rail">
          <div className="brand">
            <div className="brand-mark">TM</div>
            <div>
              <div className="brand-name">TModel</div>
              <div className="brand-sub">加载工作区…</div>
            </div>
          </div>
          <p className="rail-muted">正在确认登录身份</p>
        </aside>
      ) : null}

      {showAdminRail ? (
      <aside className="rail">
            <div className="brand">
              <div className="brand-mark">TM</div>
              <div>
                <div className="brand-name">TModel</div>
                <div className="brand-sub">自建 Runtime · Skill 协议</div>
              </div>
            </div>
            <Link
              href="/"
              className="back-projects"
              title="返回列表不会主动取消任务；若卡片仍显示「运行中」说明还在跑。若已变「连接中断/已完成/空转停止」需再点「继续生成」。"
            >
              ← 返回项目列表
            </Link>

        <div className="rail-block">
          <div className="rail-title">模型配置</div>
          {clientMode ? (
            <p className="rail-muted">
              客户端模式：Key 写入本机配置文件，重启后仍保留。请自行配置可用的
              OpenAI 兼容接口。
            </p>
          ) : activeCase ? (
            <p className="rail-muted">
              仅绑定本项目 <code>{activeCase}</code>
              ；其它项目可各自用不同模型并行跑，互不影响。
            </p>
          ) : (
            <p className="rail-muted">未绑定项目时为全局默认；进入项目后会按项目单独保存。</p>
          )}
          <label className="field">
            <span>API Key</span>
            <div className="field-row">
              <input
                type={showKey ? "text" : "password"}
                value={llm.apiKey}
                onChange={(e) => updateLlm("apiKey", e.target.value)}
                placeholder="sk-..."
                autoComplete="off"
                spellCheck={false}
              />
              <button
                type="button"
                className="ghost tiny"
                onClick={() => setShowKey((v) => !v)}
              >
                {showKey ? "隐藏" : "显示"}
              </button>
            </div>
          </label>
          <label className="field">
            <span>Base URL</span>
            <input
              type="text"
              value={llm.baseURL}
              onChange={(e) => updateLlm("baseURL", e.target.value)}
              placeholder="https://www.wintoken.dev/v1（必须带 /v1）"
              onBlur={() => {
                const raw = llm.baseURL.trim().replace(/\/+$/, "");
                if (!raw) return;
                try {
                  const u = new URL(raw);
                  const path = (u.pathname || "/").replace(/\/+$/, "") || "/";
                  if (path === "/") {
                    u.pathname = "/v1";
                    updateLlm("baseURL", u.toString().replace(/\/+$/, ""));
                  }
                } catch {
                  /* ignore */
                }
              }}
              autoComplete="off"
              spellCheck={false}
            />
          </label>
          <label className="field">
            <span>Model</span>
            <input
              type="text"
              value={llm.model}
              onChange={(e) => updateLlm("model", e.target.value)}
              placeholder="gpt-6.2-astra"
              autoComplete="off"
              spellCheck={false}
            />
          </label>
          <div className="rail-actions">
            <button
              type="button"
              className="ghost"
              onClick={resetLlmToServerDefault}
            >
              恢复默认
            </button>
          </div>
          <p className="rail-muted">
            {activeCase
              ? "已按项目写入本机浏览器；后台开跑时用开跑瞬间的配置，中途改侧栏不影响已在跑的任务。"
              : "保存在本机浏览器；发送对话时使用当前值。"}
          </p>
        </div>

        <div className="rail-block">
          <div className="rail-title">当前项目</div>
          {img2?.error && <p className="rail-error">{img2.error}</p>}
          {!activeCase && (
            <p className="rail-muted">
              未指定项目。请从 <Link href="/">项目列表</Link> 进入。
            </p>
          )}
          {activeCase && (
            <>
              <p className="rail-status">
                <code>{activeCase}</code>
              </p>
              <p className="rail-flow">
                {currentCase?.statusLabel ||
                  (canContinueCurrent ? "可继续 · 已交接" : "未交接 · 先编辑体块")}
              </p>
              <p className="rail-muted">
                {workflowMode === "ai"
                  ? "模式 · 纯 AI"
                  : workflowMode === "hybrid"
                    ? "模式 · AI+人工"
                    : "模式 · 待选择"}
                {" · "}
                {editorReady ? "编辑器已连接" : "编辑器未启动"}
                {!img2?.canonicalExists ? " · 缺 SKILL" : ""}
              </p>
              <div className="rail-actions">
                {canContinueCurrent ? (
                  <button
                    type="button"
                    className="primary-cta"
                    disabled={uiBusy || Boolean(queueGate)}
                    onClick={() => void onContinueCase(activeCase)}
                    title="自动连跑剩余 pass"
                  >
                    继续生成三维
                  </button>
                ) : isAiMode ? (
                  <button
                    type="button"
                    className="primary-cta"
                    disabled={
                      uiBusy ||
                      startAiLock ||
                      showModePicker ||
                      Boolean(queueGate)
                    }
                    onClick={() => void onStartAiBlockout()}
                  >
                    {startAiLock || uiBusy ? "建模中…" : "开始 AI 建模"}
                    <span className="primary-cta-sub">
                      {startAiLock || uiBusy
                        ? "请勿重复点击"
                        : currentCase?.projectKind === "cad"
                          ? "CAD→Blender → exports/model.glb"
                          : currentCase?.modelingBackend === "blender"
                            ? "Blender 四阶段 → exports/model.glb"
                            : "根据参考图剪影生成体块（须分体对齐）"}
                    </span>
                  </button>
                ) : (
                  <button
                    type="button"
                    className="primary-cta"
                    disabled={img2Busy || showModePicker}
                    onClick={() => void onOpenEditor()}
                  >
                    {img2Busy ? "启动中…" : "打开体块编辑器"}
                    <span className="primary-cta-sub">
                      摆好后请在编辑器内「生成交接」
                    </span>
                  </button>
                )}
                <div className="rail-secondary">
                  {!isAiMode && (
                    <button
                      type="button"
                      className="linkish"
                      disabled={img2Busy}
                      onClick={() => void onOpenEditor()}
                    >
                      回到编辑器
                    </button>
                  )}
                  {currentCase?.previewHint && (
                    <button
                      type="button"
                      className="linkish"
                      disabled={uiBusy}
                      onClick={() =>
                        void switchToCase(activeCase, { preview: true })
                      }
                    >
                      预览
                    </button>
                  )}
                  <button
                    type="button"
                    className="linkish"
                    disabled={img2Busy}
                    onClick={refreshImg2}
                  >
                    刷新
                  </button>
                  <button
                    type="button"
                    className="linkish danger-text"
                    disabled={uiBusy || img2Busy}
                    title="清空对话，并恢复到开始 AI 建模之前的脚手架/预览"
                    onClick={() => void onResetModeling()}
                  >
                    重置建模
                  </button>
                </div>
              </div>
            </>
          )}
        </div>

            <div className="rail-block">
              <div className="rail-title">Skills</div>
              {skillsError && <p className="rail-error">{skillsError}</p>}
              {!skillsError && skills.length === 0 && (
                <p className="rail-muted">暂无 skill</p>
              )}
              <ul className="skill-list">
                {skills.map((s) => (
                  <li key={s.name}>
                    <div className="skill-name">{s.name}</div>
                    <div className="skill-desc">{s.description}</div>
                  </li>
                ))}
              </ul>
            </div>

            <div className="rail-foot">
              <button
                type="button"
                className="ghost"
                onClick={onReset}
                title="仅清空当前对话记录，不改模型文件"
              >
                清空对话
              </button>
              {activeCase && (
                <button
                  type="button"
                  className="ghost danger"
                  disabled={uiBusy || img2Busy}
                  title="恢复到开始 AI 建模之前：清空对话 + 还原预览/脚手架"
                  onClick={() => void onResetModeling()}
                >
                  重置建模
                </button>
              )}
              {sessionId && (
                <code className="session-id">{sessionId.slice(0, 8)}</code>
              )}
            </div>
      </aside>
      ) : null}

      <main className="stage">
        <header className="stage-head">
          <div className="stage-head-row">
            <div>
              <h1>
                {opcRail
                  ? "对话"
                  : `对话${activeCase ? ` · ${activeCase}` : ""}`}
              </h1>
              <p>
                {opcRail
                  ? `OPC 统一模型 ${llm.model || "gpt-6.2-astra"}`
                  : `模型 ${llm.model || "未设置"} · ${
                      llm.baseURL || "未设置 Base URL"
                    }${
                      activeCase
                        ? ` · 项目专属模型 ${llm.model}`
                        : " · 未绑定项目"
                    }`}
              </p>
            </div>
          </div>
        </header>

        <section className="timeline" ref={timelineRef}>
          {items.length === 0 && (
            <div className="empty">
              <p>
                流程：
                {isAiMode
                  ? "纯 AI → 对话生成体块 → 预览 → 继续结构/造型/材质。"
                  : "打开体块编辑器 → 摆好后交接 → 点「继续生成三维」→ 右侧看预览。"}
              </p>
            </div>
          )}

          {items.map((item, idx) => {
            if (item.kind === "text") {
              const internal =
                item.role === "user" && isInternalAgentPrompt(item.text);
              const shown =
                item.role === "user"
                  ? displayUserPromptText(item.text)
                  : item.text;
              // 内部催写/续做：收成一行状态，不展示证据附图与长指令
              if (internal) {
                return (
                  <div key={idx} className="event status">
                    {shown}
                  </div>
                );
              }
              return (
                <article
                  key={idx}
                  className={`bubble ${item.role === "user" ? "user" : "assistant"}`}
                >
                  <div className="bubble-role">
                    {item.role === "user" ? "你" : "Agent"}
                  </div>
                  {item.images && item.images.length > 0 && (
                    <div className="bubble-images">
                      {item.images.map((src, i) => (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img key={i} src={src} alt={`附件 ${i + 1}`} />
                      ))}
                    </div>
                  )}
                  <div className="bubble-text">{shown}</div>
                </article>
              );
            }
            if (item.kind === "skill") {
              return (
                <div key={idx} className="event skill">
                  已加载 skill · <strong>{item.name}</strong>
                </div>
              );
            }
            if (item.kind === "tool") {
              return (
                <details key={idx} className="event tool">
                  <summary>
                    tool · <strong>{item.name}</strong>
                  </summary>
                  <pre>{item.arguments}</pre>
                  {item.result !== undefined && (
                    <>
                      <div className="result-label">result</div>
                      <pre>{item.result}</pre>
                    </>
                  )}
                </details>
              );
            }
            if (item.kind === "status") {
              return (
                <div key={idx} className="event status">
                  {item.message}
                </div>
              );
            }
            return (
              <div key={idx} className="event error">
                {item.message}
              </div>
            );
          })}
          {uiBusy && (
            <div className="typing" aria-live="polite" aria-busy="true">
              <span className="typing-spinner" aria-hidden="true" />
              {busyStatusLabel(items)}
            </div>
          )}
          {retryPending && (
            <div
              className="event status"
              style={{
                display: "flex",
                gap: 8,
                alignItems: "center",
                flexWrap: "wrap",
                padding: "8px 10px",
                border: "1px solid #d4a373",
                background: "rgba(212,163,115,0.12)",
                borderRadius: 6,
              }}
            >
              <div style={{ flex: 1, minWidth: 0 }}>
                检测到上次未发出的请求：
                <span style={{ opacity: 0.8 }}>{retryPending.message}</span>
              </div>
              <button
                type="button"
                onClick={() => void retryLast()}
                disabled={uiBusy}
                style={{ padding: "4px 10px" }}
              >
                重试上次请求
              </button>
              <button
                type="button"
                onClick={() => {
                  setRetryPending(null);
                  try {
                    localStorage.removeItem("skillagent.lastFailedRequest");
                  } catch {}
                }}
                style={{ padding: "4px 10px" }}
              >
                忽略
              </button>
            </div>
          )}
        </section>

        <form
          className="composer"
          onSubmit={onSubmit}
          onDragOver={(e) => {
            e.preventDefault();
            e.dataTransfer.dropEffect = "copy";
          }}
          onDrop={(e) => {
            e.preventDefault();
            if (e.dataTransfer.files?.length) {
              void addImageFiles(e.dataTransfer.files);
            }
          }}
        >
          {pendingImages.length > 0 && (
            <div className="pending-images">
              {pendingImages.map((src, idx) => (
                <div key={idx} className="pending-thumb">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={src} alt={`待发送 ${idx + 1}`} />
                  <button
                    type="button"
                    className="pending-remove"
                    onClick={() => removePendingImage(idx)}
                    aria-label="移除图片"
                  >
                    ×
                  </button>
                </div>
              ))}
            </div>
          )}
          <textarea
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="输入消息，可粘贴/拖入图片；Enter 发送，Shift+Enter 换行"
            rows={3}
            onPaste={(e) => {
              const files = Array.from(e.clipboardData.items)
                .filter((it) => it.type.startsWith("image/"))
                .map((it) => it.getAsFile())
                .filter((f): f is File => Boolean(f));
              if (files.length) {
                e.preventDefault();
                void addImageFiles(files);
              }
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                if (canSend) {
                  void onSubmit(e as unknown as FormEvent);
                }
              }
            }}
          />
          <div className="composer-actions">
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              multiple
              hidden
              onChange={(e) => {
                if (e.target.files?.length) {
                  void addImageFiles(e.target.files);
                }
                e.target.value = "";
              }}
            />
            <button
              type="button"
              className="ghost tiny"
              disabled={uiBusy || pendingImages.length >= 4}
              onClick={() => fileInputRef.current?.click()}
            >
              图片
            </button>
            {uiBusy ? (
              <button type="button" className="secondary" onClick={onCancel}>
                取消
              </button>
            ) : (
              <button type="submit" disabled={!canSend}>
                发送
              </button>
            )}
          </div>
        </form>
      </main>

      <section className={`workspace${opcRail ? " opc-workspace" : ""}`}>
        <header className={`workspace-head${opcRail ? " opc-compact" : ""}`}>
          {opcRail ? (
            <div className="opc-workspace-title">
              <h2>模型预览</h2>
              <span className="opc-workspace-hint">
                首次跑完自动回传并关页；再进可微调，看板完成请点「提交 OPC」
              </span>
            </div>
          ) : (
            <>
              <div>
                <h2>{workspaceLabel}</h2>
                <p className="workspace-url" title={workspaceUrl || ""}>
                  {workspaceUrl || "尚未加载"}
                </p>
              </div>
              <div className="workspace-actions">
                {!isAiMode && (
                  <button
                    type="button"
                    className="ghost tiny"
                    disabled={img2Busy || showModePicker}
                    onClick={() => void onOpenEditor()}
                  >
                    编辑器
                  </button>
                )}
                {(currentCase?.previewHint || isAiMode) && (
                  <button
                    type="button"
                    className="ghost tiny"
                    onClick={() =>
                      openCasePreview(
                        currentCase?.name ||
                          activeCaseRef.current ||
                          initialCase ||
                          "",
                        {
                          pass: currentCase?.currentPass,
                          hint: currentCase?.previewHint,
                        },
                      )
                    }
                  >
                    预览
                  </button>
                )}
                <button
                  type="button"
                  className="ghost tiny"
                  disabled={!workspaceUrl}
                  onClick={() => setIframeNonce((n) => n + 1)}
                >
                  刷新
                </button>
              </div>
            </>
          )}
        </header>
        {opcSubmitMsg ? (
          <div className="opc-submit-toast" role="status">
            {opcSubmitMsg}
            <button
              type="button"
              className="ghost tiny"
              onClick={() => setOpcSubmitMsg(null)}
              aria-label="关闭提示"
            >
              ×
            </button>
          </div>
        ) : null}
        {workspaceUrl ? (
          <iframe
            key={`${workspaceUrl}#${iframeNonce}`}
            className="workspace-frame"
            src={workspaceUrl}
            title={workspaceLabel}
            allow="clipboard-read; clipboard-write"
          />
        ) : (
          <div className="workspace-empty">
            <p>
              {showModePicker
                ? "请先选择工作流模式"
                : isAiMode
                  ? "预览将显示在这里；点「开始 AI 建模」生成体块。"
                  : "编辑器与预览会显示在这里，无需新开标签页。"}
            </p>
            {!showModePicker && !isAiMode && (
              <button
                type="button"
                className="ghost"
                disabled={img2Busy}
                onClick={() => void onOpenEditor()}
              >
                打开体块编辑器
              </button>
            )}
            {!showModePicker && isAiMode && !canContinueCurrent && (
              <button
                type="button"
                className="ghost"
                disabled={uiBusy || startAiLock || Boolean(queueGate)}
                onClick={() => void onStartAiBlockout()}
              >
                {startAiLock || uiBusy ? "建模中…" : "开始 AI 建模"}
              </button>
            )}
          </div>
        )}
      </section>

      {queueGate ? (
        <div className="queue-mask" role="dialog" aria-modal="true">
          <div className="queue-card">
            <div className="queue-card-title">
              {queueGate.phase === "confirm" ? "需要排队" : "排队等待中"}
            </div>
            <p className="queue-card-body">
              前方剩余 <strong>{queueGate.ahead}</strong> 个任务
              <br />
              预计等待约 <strong>{queueGate.etaMin}</strong> 分钟
              <span className="queue-card-hint">（按每任务约 15 分钟估算）</span>
            </p>
            {queueGate.phase === "confirm" ? (
              <div className="queue-card-actions">
                <button
                  type="button"
                  className="primary"
                  onClick={() => void onConfirmQueue()}
                >
                  继续排队
                </button>
                <button
                  type="button"
                  className="ghost"
                  onClick={onCancelQueue}
                >
                  取消排队
                </button>
              </div>
            ) : (
              <div className="queue-card-actions">
                <button
                  type="button"
                  className="ghost"
                  onClick={onCancelQueue}
                >
                  取消排队
                </button>
              </div>
            )}
          </div>
        </div>
      ) : null}

      {/* Hybrid mode entry hidden — platform defaults to pure AI (chat + preview). */}

      <style jsx>{`
        .shell {
          display: grid;
          grid-template-columns: 260px minmax(320px, 1fr) minmax(420px, 1.15fr);
          grid-template-rows: 1fr;
          height: 100vh;
          height: 100dvh;
          max-width: none;
          margin: 0;
          overflow: hidden;
        }

        .queue-mask {
          position: fixed;
          inset: 0;
          z-index: 90;
          display: flex;
          align-items: center;
          justify-content: center;
          padding: 24px;
          background: rgba(12, 16, 22, 0.48);
          backdrop-filter: blur(3px);
          pointer-events: auto;
        }

        .queue-card {
          width: min(420px, calc(100% - 32px));
          padding: 22px 22px 18px;
          border-radius: 14px;
          background: rgba(255, 253, 248, 0.96);
          border: 1px solid var(--line);
          box-shadow: 0 12px 40px rgba(0, 0, 0, 0.22);
          color: var(--ink);
        }

        .queue-card-title {
          font-size: 1.05rem;
          font-weight: 650;
          margin-bottom: 10px;
        }

        .queue-card-body {
          margin: 0 0 16px;
          line-height: 1.55;
          font-size: 0.95rem;
        }

        .queue-card-hint {
          display: block;
          margin-top: 6px;
          font-size: 0.8rem;
          opacity: 0.7;
        }

        .queue-card-actions {
          display: flex;
          gap: 10px;
          flex-wrap: wrap;
        }

        .rail {
          display: flex;
          flex-direction: column;
          gap: 1.5rem;
          min-height: 0;
          overflow: auto;
          padding: 1.5rem 1.25rem;
          border-right: 1px solid var(--line);
          background: linear-gradient(
            180deg,
            rgba(255, 252, 245, 0.7),
            rgba(243, 239, 230, 0.35)
          );
          backdrop-filter: blur(8px);
        }

        /* OPC：取消空左栏 → 顶栏操作 + 对话|预览两栏 */
        .shell.opc-shell {
          grid-template-columns: minmax(360px, 1fr) minmax(480px, 1.25fr);
          grid-template-rows: auto minmax(0, 1fr);
        }
        .shell.opc-shell .opc-topbar {
          grid-column: 1 / -1;
        }
        .shell.opc-shell .stage,
        .shell.opc-shell .workspace {
          min-height: 0;
        }
        .opc-topbar {
          display: flex;
          align-items: center;
          gap: 1rem;
          padding: 0.7rem 1rem;
          border-bottom: 1px solid var(--line);
          background: rgba(255, 252, 245, 0.96);
        }
        .opc-topbar-brand {
          display: flex;
          align-items: center;
          gap: 0.7rem;
          flex: 0 0 auto;
        }
        .opc-topbar-brand .brand-mark {
          width: 36px;
          height: 36px;
          font-size: 0.85rem;
        }
        .opc-topbar-brand .brand-name {
          font-size: 1.05rem;
          line-height: 1.15;
        }
        .opc-topbar-brand .brand-sub {
          margin-top: 0.05rem;
          font-size: 0.72rem;
        }
        .opc-topbar-meta {
          flex: 1 1 auto;
          min-width: 0;
          display: flex;
          flex-wrap: wrap;
          align-items: center;
          gap: 0.25rem 0.35rem;
          color: var(--muted);
          font-size: 0.8rem;
          line-height: 1.35;
        }
        .opc-topbar-case {
          max-width: min(42vw, 360px);
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
          font-family: var(--font-mono), monospace;
          font-size: 0.74rem;
          color: var(--ink);
        }
        .opc-topbar-sep {
          opacity: 0.45;
        }
        .opc-topbar-actions {
          display: flex;
          align-items: center;
          gap: 0.45rem;
          flex: 0 0 auto;
        }
        .opc-topbar-cta {
          border: none;
          border-radius: 999px;
          padding: 0.55rem 1rem;
          background: var(--ink);
          color: #f7fffc;
          font-weight: 600;
          font-size: 0.86rem;
          cursor: pointer;
        }
        .opc-topbar-cta:disabled {
          opacity: 0.45;
          cursor: not-allowed;
        }

        .brand {
          display: flex;
          gap: 0.85rem;
          align-items: center;
        }

        .brand-mark {
          width: 44px;
          height: 44px;
          display: grid;
          place-items: center;
          border-radius: 12px;
          background: var(--ink);
          color: #f7f3eb;
          font-family: var(--font-mono), monospace;
          font-weight: 500;
          letter-spacing: 0.04em;
        }

        .brand-name {
          font-size: 1.25rem;
          font-weight: 600;
          letter-spacing: -0.02em;
        }

        .brand-sub {
          color: var(--muted);
          font-size: 0.8rem;
          margin-top: 0.15rem;
        }

        .back-projects {
          display: inline-flex;
          align-items: center;
          margin: 0 0 0.85rem;
          padding: 0.35rem 0.55rem;
          border-radius: 8px;
          border: 1px solid var(--line);
          background: rgba(255, 252, 245, 0.7);
          color: var(--accent);
          text-decoration: none;
          font-size: 0.82rem;
        }

        .back-projects:hover {
          background: var(--accent-soft);
        }

        .rail a {
          color: var(--accent);
        }

        .field {
          display: flex;
          flex-direction: column;
          gap: 0.3rem;
          margin-bottom: 0.65rem;
          font-size: 0.78rem;
          color: var(--muted);
        }

        .field input {
          width: 100%;
          border-radius: 10px;
          border: 1px solid var(--line);
          background: rgba(255, 252, 245, 0.9);
          padding: 0.45rem 0.55rem;
          color: var(--ink);
          font-family: var(--font-mono), monospace;
          font-size: 0.78rem;
          outline: none;
        }

        .field input:focus {
          border-color: var(--accent);
        }

        .field-row {
          display: grid;
          grid-template-columns: 1fr auto;
          gap: 0.4rem;
          align-items: center;
        }

        .rail-title {
          font-size: 0.75rem;
          text-transform: uppercase;
          letter-spacing: 0.08em;
          color: var(--muted);
          margin-bottom: 0.75rem;
        }

        .rail-actions {
          display: flex;
          flex-direction: column;
          gap: 0.45rem;
          margin: 0.75rem 0;
        }

        .rail-status {
          font-size: 0.85rem;
          color: var(--ink);
          margin: 0 0 0.35rem;
        }

        .rail-flow {
          font-size: 0.72rem;
          color: var(--muted);
          line-height: 1.4;
          margin: 0 0 0.5rem;
        }

        .primary-cta {
          width: 100%;
          display: flex;
          flex-direction: column;
          align-items: flex-start;
          gap: 0.2rem;
          border: none;
          border-radius: 12px;
          padding: 0.7rem 0.85rem;
          background: var(--ink);
          color: #f7f3eb;
          font-size: 0.92rem;
          font-weight: 600;
          cursor: pointer;
          text-align: left;
        }

        .primary-cta:hover:not(:disabled) {
          filter: brightness(1.08);
        }

        .primary-cta:disabled {
          opacity: 0.55;
          cursor: not-allowed;
        }

        .primary-cta-sub {
          font-size: 0.7rem;
          font-weight: 400;
          opacity: 0.75;
          font-family: var(--font-mono), monospace;
          word-break: break-all;
        }

        .rail-secondary {
          display: flex;
          gap: 0.85rem;
          align-items: center;
          padding: 0 0.15rem;
        }

        .linkish {
          border: none;
          background: transparent;
          padding: 0;
          color: var(--accent);
          font-size: 0.75rem;
          cursor: pointer;
          text-decoration: underline;
          text-underline-offset: 2px;
        }

        .linkish:disabled {
          opacity: 0.45;
          cursor: not-allowed;
        }

        .linkish.danger-text {
          color: var(--danger);
        }

        .ghost.danger {
          border-color: color-mix(in srgb, var(--danger) 35%, var(--line));
          color: var(--danger);
        }

        .mono-path {
          font-family: var(--font-mono), monospace;
          font-size: 0.7rem;
          word-break: break-all;
          line-height: 1.35;
        }

        .skill-list,
        .case-list {
          list-style: none;
          margin: 0;
          padding: 0;
          display: flex;
          flex-direction: column;
          gap: 0.85rem;
        }

        .case-list {
          gap: 0.4rem;
          max-height: 220px;
          overflow: auto;
          margin-top: 0.25rem;
        }

        .case-row {
          display: grid;
          grid-template-columns: 1fr auto;
          gap: 0.4rem;
          align-items: center;
          border: 1px solid var(--line);
          border-radius: 10px;
          padding: 0.45rem 0.5rem;
          background: rgba(255, 252, 245, 0.55);
        }

        .case-row.active {
          border-color: var(--accent);
          background: var(--accent-soft);
        }

        .case-meta {
          min-width: 0;
        }

        .case-ops {
          display: flex;
          gap: 0.25rem;
          flex-shrink: 0;
        }

        .case-op {
          border: 1px solid var(--line);
          border-radius: 8px;
          background: transparent;
          padding: 0.25rem 0.45rem;
          font-size: 0.72rem;
          color: var(--ink);
          cursor: pointer;
        }

        .case-op:hover:not(:disabled) {
          border-color: var(--accent);
          color: var(--accent);
        }

        .case-op:disabled {
          opacity: 0.4;
          cursor: not-allowed;
        }

        .case-btn {
          width: 100%;
          text-align: left;
          background: transparent;
          border: 1px solid var(--line);
          border-radius: 10px;
          padding: 0.45rem 0.55rem;
          color: inherit;
          cursor: pointer;
        }

        .case-btn:hover:not(:disabled) {
          border-color: var(--accent);
        }

        .case-btn:disabled {
          opacity: 0.5;
          cursor: not-allowed;
        }

        .case-preview-link {
          display: inline-block;
          margin: 0.15rem 0 0.35rem 0.15rem;
          padding: 0;
          border: none;
          background: transparent;
          font-size: 0.72rem;
          color: var(--accent);
          text-decoration: underline;
          cursor: pointer;
        }

        .case-preview-link:hover {
          transform: none;
        }

        .skill-name {
          font-family: var(--font-mono), monospace;
          font-size: 0.85rem;
          color: var(--accent);
        }

        .skill-desc {
          font-size: 0.82rem;
          color: var(--muted);
          line-height: 1.45;
          margin-top: 0.2rem;
        }

        .rail-muted,
        .rail-error {
          font-size: 0.85rem;
          color: var(--muted);
        }

        .rail-error {
          color: var(--danger);
        }

        .rail-foot {
          margin-top: auto;
          display: flex;
          align-items: center;
          gap: 0.75rem;
        }

        .session-id {
          font-family: var(--font-mono), monospace;
          font-size: 0.75rem;
          color: var(--muted);
        }

        .stage {
          display: grid;
          grid-template-rows: auto minmax(0, 1fr) auto;
          min-height: 0;
          height: 100%;
          overflow: hidden;
          padding: 1.1rem 1.25rem 1rem;
          border-right: 1px solid var(--line);
        }

        .stage-head h1 {
          margin: 0;
          font-size: 1.25rem;
          letter-spacing: -0.03em;
        }

        .stage-head p {
          margin: 0.35rem 0 0;
          color: var(--muted);
          font-size: 0.82rem;
        }

        .stage-head-row {
          display: flex;
          align-items: flex-start;
          justify-content: space-between;
          gap: 1rem;
        }

        .workspace {
          display: flex;
          flex-direction: column;
          min-height: 0;
          height: 100%;
          overflow: hidden;
          background: rgba(26, 31, 28, 0.03);
        }

        .opc-submit-toast {
          flex: 0 0 auto;
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          margin: 0;
          padding: 6px 12px;
          font-size: 12px;
          line-height: 1.4;
          color: var(--ink);
          background: rgba(15, 107, 92, 0.1);
          border-bottom: 1px solid rgba(15, 107, 92, 0.28);
        }

        .workspace-head {
          display: flex;
          align-items: flex-start;
          justify-content: space-between;
          gap: 0.75rem;
          padding: 0.85rem 1rem;
          border-bottom: 1px solid var(--line);
          background: rgba(255, 252, 245, 0.72);
        }

        .workspace-head h2 {
          margin: 0;
          font-size: 1rem;
          letter-spacing: -0.02em;
        }

        .workspace-url {
          margin: 0.25rem 0 0;
          max-width: 36rem;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
          font-family: var(--font-mono), monospace;
          font-size: 0.7rem;
          color: var(--muted);
        }

        .workspace-actions {
          display: flex;
          flex-wrap: wrap;
          gap: 0.35rem;
          justify-content: flex-end;
        }

        /* OPC：右侧去掉重复标题/路径/按钮，只留一行提示 */
        .workspace-head.opc-compact {
          align-items: center;
          padding: 0.55rem 0.9rem;
          background: rgba(248, 245, 238, 0.9);
        }
        .opc-workspace-title {
          display: flex;
          align-items: baseline;
          gap: 0.65rem;
          min-width: 0;
        }
        .opc-workspace-title h2 {
          font-size: 0.92rem;
          white-space: nowrap;
        }
        .opc-workspace-hint {
          color: var(--muted);
          font-size: 0.74rem;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }
        .workspace.opc-workspace .workspace-frame {
          background: #0b0d10;
        }

        .workspace-frame {
          flex: 1 1 auto;
          min-height: 0;
          width: 100%;
          border: 0;
          background: #111;
        }

        .workspace-empty {
          flex: 1 1 auto;
          min-height: 0;
          display: grid;
          place-content: center;
          gap: 0.85rem;
          padding: 2rem;
          text-align: center;
          color: var(--muted);
        }
        .mode-modal {
          position: fixed;
          inset: 0;
          z-index: 80;
          display: grid;
          place-items: center;
          background: rgba(12, 16, 22, 0.55);
          padding: 24px;
        }
        .mode-card {
          width: min(520px, 100%);
          background: #fff;
          border-radius: 16px;
          border: 1px solid #ddd7cc;
          padding: 22px 20px 18px;
          box-shadow: 0 18px 50px rgba(0, 0, 0, 0.18);
        }
        .mode-card h3 {
          margin: 0 0 8px;
          font-size: 1.15rem;
        }
        .mode-desc {
          margin: 0 0 16px;
          color: var(--muted);
          font-size: 0.9rem;
          line-height: 1.45;
        }
        .mode-options {
          display: grid;
          gap: 10px;
        }
        .mode-option {
          text-align: left;
          border: 1px solid #ddd7cc;
          border-radius: 12px;
          padding: 14px;
          background: #faf8f4;
          cursor: pointer;
          display: grid;
          gap: 6px;
        }
        .mode-option:hover:not(:disabled) {
          border-color: #0f6b5c;
          background: #f3faf7;
        }
        .mode-option strong {
          font-size: 1rem;
        }
        .mode-option span {
          color: var(--muted);
          font-size: 0.86rem;
          line-height: 1.4;
        }
        .mode-option:disabled {
          opacity: 0.65;
          cursor: wait;
        }
        .mode-busy {
          margin: 12px 0 0;
          color: var(--muted);
          font-size: 0.85rem;
        }

        .timeline {
          min-height: 0;
          overflow-y: auto;
          overflow-x: hidden;
          padding: 1.25rem 0;
          display: flex;
          flex-direction: column;
          gap: 0.85rem;
        }

        .empty {
          margin: auto;
          color: var(--muted);
          text-align: center;
          max-width: 28rem;
        }

        .bubble {
          max-width: 100%;
          padding: 0.85rem 0.95rem;
          border-radius: 16px;
          background: var(--panel);
          border: 1px solid var(--line);
          box-shadow: var(--shadow);
          animation: rise 220ms ease-out;
        }

        .bubble.user {
          margin-left: auto;
          background: #1f2a44;
          color: #f5f1e8;
          border-color: transparent;
        }

        .bubble-role {
          font-size: 0.72rem;
          letter-spacing: 0.06em;
          text-transform: uppercase;
          opacity: 0.7;
          margin-bottom: 0.35rem;
        }

        .bubble-text {
          white-space: pre-wrap;
          line-height: 1.55;
        }

        .bubble-images {
          display: flex;
          flex-wrap: wrap;
          gap: 0.4rem;
          margin: 0.35rem 0 0.55rem;
        }

        .bubble-images img {
          max-width: 160px;
          max-height: 120px;
          border-radius: 8px;
          object-fit: cover;
          border: 1px solid var(--line);
        }

        .pending-images {
          display: flex;
          flex-wrap: wrap;
          gap: 0.45rem;
          margin-bottom: 0.55rem;
        }

        .pending-thumb {
          position: relative;
          width: 64px;
          height: 64px;
        }

        .pending-thumb img {
          width: 100%;
          height: 100%;
          object-fit: cover;
          border-radius: 8px;
          border: 1px solid var(--line);
        }

        .pending-remove {
          position: absolute;
          top: -6px;
          right: -6px;
          width: 20px;
          height: 20px;
          border-radius: 999px;
          border: none;
          background: var(--ink);
          color: #fff;
          font-size: 12px;
          line-height: 1;
          cursor: pointer;
          padding: 0;
        }

        .event {
          max-width: 48rem;
          font-family: var(--font-mono), monospace;
          font-size: 0.8rem;
          padding: 0.65rem 0.85rem;
          border-radius: 10px;
          border: 1px dashed var(--line);
          background: rgba(255, 252, 245, 0.55);
          animation: rise 220ms ease-out;
        }

        .event.skill {
          border-color: var(--accent);
          background: var(--accent-soft);
          color: var(--accent);
        }

        .event.error {
          border-color: #e2b4b4;
          color: var(--danger);
          background: #f8eaea;
        }

        .event.status {
          border-color: #d2c4a4;
          color: var(--warn);
          background: #f7f0e2;
        }

        .event.tool pre {
          margin: 0.55rem 0 0;
          white-space: pre-wrap;
          word-break: break-word;
          color: var(--muted);
        }

        .result-label {
          margin-top: 0.65rem;
          color: var(--accent);
        }

        .typing {
          display: inline-flex;
          align-items: center;
          gap: 0.45rem;
          color: var(--muted);
          font-size: 0.9rem;
        }

        .typing-spinner {
          width: 0.85rem;
          height: 0.85rem;
          border: 2px solid rgba(120, 130, 140, 0.28);
          border-top-color: var(--accent, #5b8a7a);
          border-radius: 50%;
          animation: typing-spin 0.7s linear infinite;
          flex-shrink: 0;
        }

        @keyframes typing-spin {
          to {
            transform: rotate(360deg);
          }
        }

        .composer {
          display: grid;
          gap: 0.75rem;
          padding-top: 0.5rem;
        }

        textarea {
          width: 100%;
          resize: vertical;
          min-height: 88px;
          border-radius: 16px;
          border: 1px solid var(--line);
          background: rgba(255, 252, 245, 0.9);
          padding: 0.95rem 1rem;
          color: var(--ink);
          outline: none;
          box-shadow: var(--shadow);
        }

        textarea:focus {
          border-color: var(--accent);
        }

        .composer-actions {
          display: flex;
          justify-content: flex-end;
          align-items: center;
          gap: 0.6rem;
        }

        button {
          border: none;
          border-radius: 999px;
          padding: 0.65rem 1.25rem;
          background: var(--accent);
          color: #f7fffc;
          cursor: pointer;
          transition: transform 120ms ease, opacity 120ms ease;
        }

        button:hover:not(:disabled) {
          transform: translateY(-1px);
        }

        button:disabled {
          opacity: 0.45;
          cursor: not-allowed;
        }

        button.secondary {
          background: transparent;
          color: var(--warn);
          border: 1px solid #e0c29a;
        }

        button.ghost {
          background: transparent;
          color: var(--ink);
          border: 1px solid var(--line);
          border-radius: 10px;
          padding: 0.45rem 0.8rem;
          font-size: 0.85rem;
        }

        button.tiny {
          padding: 0.35rem 0.55rem;
          font-size: 0.72rem;
          white-space: nowrap;
        }

        @keyframes rise {
          from {
            opacity: 0;
            transform: translateY(6px);
          }
          to {
            opacity: 1;
            transform: translateY(0);
          }
        }

        @media (max-width: 1100px) {
          .shell {
            grid-template-columns: 220px minmax(280px, 1fr) minmax(360px, 1fr);
          }
          .shell.opc-shell {
            grid-template-columns: minmax(300px, 1fr) minmax(360px, 1.1fr);
          }
        }

        @media (max-width: 860px) {
          .shell {
            grid-template-columns: 1fr;
            grid-template-rows: auto minmax(0, 0.9fr) minmax(280px, 1fr);
          }

          .shell.opc-shell {
            grid-template-columns: 1fr;
            grid-template-rows: auto minmax(0, 0.85fr) minmax(280px, 1fr);
          }

          .opc-topbar {
            flex-wrap: wrap;
            align-items: flex-start;
          }

          .opc-topbar-actions {
            width: 100%;
            justify-content: flex-start;
          }

          .rail {
            border-right: none;
            border-bottom: 1px solid var(--line);
            max-height: 28vh;
          }

          .stage {
            padding: 0.85rem 1rem;
            border-right: none;
            border-bottom: 1px solid var(--line);
          }
        }
      `}</style>
    </div>
  );
}

import { createHash, createHmac, randomUUID } from "node:crypto";
import type { OpcConfig } from "./config";

export type OpcExchangeInput = {
  taskId: string;
  ticket: string;
  audience: string;
};

export type OpcExchangeResult = {
  taskId: string;
  companyId: string;
  companyName?: string | null;
  userId: string;
  audience: string;
  authentication: { verified: boolean };
};

function sha256Hex(bytes: Buffer | Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export async function exchangeTaskAccess(
  input: OpcExchangeInput,
  config: OpcConfig,
): Promise<OpcExchangeResult> {
  if (input.audience !== config.serviceOrigin) {
    throw new Error("Audience 不匹配");
  }
  const timestamp = String(Date.now());
  const signature = createHmac("sha256", config.accessSecret)
    .update(
      [timestamp, input.taskId, input.ticket, input.audience].join("."),
      "utf8",
    )
    .digest("hex");

  const response = await fetch(
    new URL("/api/opc/task-access-tickets/exchange", config.opcOrigin),
    {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
      headers: {
        "Content-Type": "application/json",
        Origin: config.serviceOrigin,
        "x-opc-timestamp": timestamp,
        "x-opc-signature": signature,
      },
      body: JSON.stringify({
        taskId: input.taskId,
        ticket: input.ticket,
        audience: input.audience,
      }),
    },
  );
  if (!response.ok) {
    throw new Error(`OPC 兑换失败：HTTP ${response.status}`);
  }
  const who = (await response.json()) as OpcExchangeResult;
  if (
    who.authentication?.verified !== true ||
    who.taskId !== input.taskId ||
    who.audience !== input.audience ||
    !who.companyId ||
    !who.userId
  ) {
    throw new Error("OPC 身份不匹配");
  }
  return who;
}

export type ArtifactFile = {
  key: string;
  version: number;
  filename: string;
  contentType: string;
  body: Uint8Array;
};

export type EncodedArtifactEvent = {
  key: string;
  contentType: string;
  body: Buffer;
};

async function encodeMultipart(
  files: ArtifactFile[],
  completionNote: string | null,
  key: string,
  opts?: { includeManifestField?: boolean },
): Promise<EncodedArtifactEvent> {
  const form = new FormData();
  // 非空 completionNote 会被 OPC 落成「完成说明.md」；产物只要模型/截图时不要传。
  // template-artifacts 则把 JSON manifest 放在 completionNote（OPC 按 key/version 覆盖）。
  if (completionNote != null && completionNote !== "") {
    form.append("completionNote", completionNote);
  }
  // completion 路径不能写 completionNote，另附 manifest 字段登记 logical key，便于日后覆盖。
  if (opts?.includeManifestField) {
    form.append(
      "manifest",
      JSON.stringify({
        files: files.map((file) => ({
          key: file.key,
          version: file.version,
          sha256: sha256Hex(Buffer.from(file.body)),
          filename: file.filename,
          contentType: file.contentType,
        })),
      }),
    );
  }
  for (const file of files) {
    const copy = Buffer.from(file.body);
    const ab = copy.buffer.slice(
      copy.byteOffset,
      copy.byteOffset + copy.byteLength,
    ) as ArrayBuffer;
    form.append(
      "files",
      new Blob([ab], { type: file.contentType }),
      file.filename,
    );
  }
  const encoded = new Response(form);
  const contentType = encoded.headers.get("content-type");
  if (!contentType) throw new Error("multipart Content-Type 缺失");
  return {
    key,
    contentType,
    body: Buffer.from(await encoded.arrayBuffer()),
  };
}

/** 仅同步产物，不改任务状态（template-artifacts）。 */
export async function encodeArtifactEvent(
  files: ArtifactFile[],
): Promise<EncodedArtifactEvent> {
  return encodeMultipart(
    files,
    JSON.stringify({
      files: files.map((file) => ({
        key: file.key,
        version: file.version,
        sha256: sha256Hex(Buffer.from(file.body)),
      })),
    }),
    `artifact-sync:${randomUUID()}`,
  );
}

/**
 * 提交并完成任务（template-completion）。
 * 默认不传 completionNote，避免 OPC 产出物多出「完成说明.md」。
 * 幂等键禁止以 artifact-sync: 开头。
 */
export async function encodeCompletionEvent(
  files: ArtifactFile[],
  note?: string | null,
): Promise<EncodedArtifactEvent> {
  const text = note == null ? null : String(note).trim() || null;
  return encodeMultipart(files, text, `task-completion:${randomUUID()}`, {
    includeManifestField: true,
  });
}

export type ArtifactSyncResult = {
  accepted: boolean;
  replayed?: boolean;
  status?: string;
  artifactCount?: number;
};

async function postSignedMultipart(
  taskId: string,
  event: EncodedArtifactEvent,
  config: OpcConfig,
  pathSuffix: "template-artifacts" | "template-completion",
): Promise<ArtifactSyncResult> {
  const timestamp = String(Date.now());
  const signature = createHmac("sha256", config.callbackSecret)
    .update(
      [
        timestamp,
        event.key,
        taskId,
        config.serviceOrigin,
        sha256Hex(event.body),
      ].join("."),
      "utf8",
    )
    .digest("hex");

  const url = new URL(
    `/api/opc/issues/${encodeURIComponent(taskId)}/${pathSuffix}`,
    config.opcOrigin,
  );
  const response = await fetch(url, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(30_000),
    body: new Uint8Array(event.body),
    headers: {
      "Content-Type": event.contentType,
      Origin: config.serviceOrigin,
      "x-opc-timestamp": timestamp,
      "x-opc-idempotency-key": event.key,
      "x-opc-signature": signature,
    },
  });
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error(
      `同步失败：HTTP ${response.status}${text ? ` ${text.slice(0, 200)}` : ""}`,
    );
  }
  const result = (await response.json()) as ArtifactSyncResult;
  if (result.accepted !== true) throw new Error("OPC 未确认接收");
  return result;
}

/** 只同步附件/产物，不改任务状态。 */
export async function sendArtifactEvent(
  taskId: string,
  event: EncodedArtifactEvent,
  config: OpcConfig,
): Promise<ArtifactSyncResult> {
  return postSignedMultipart(taskId, event, config, "template-artifacts");
}

/** 同步成果并把任务置为 done。 */
export async function sendCompletionEvent(
  taskId: string,
  event: EncodedArtifactEvent,
  config: OpcConfig,
): Promise<ArtifactSyncResult> {
  if (event.key.startsWith("artifact-sync:")) {
    throw new Error("完成接口幂等键不能以 artifact-sync: 开头");
  }
  return postSignedMultipart(taskId, event, config, "template-completion");
}

export function sha256File(bytes: Buffer | Uint8Array): string {
  return sha256Hex(Buffer.from(bytes));
}

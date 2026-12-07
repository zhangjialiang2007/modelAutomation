/**
 * Optional free-text modeling hints from the user at project create time.
 * Persisted under reviews/user-modeling-prompt.json and injected into Agent continue.
 */
import fs from "node:fs";
import path from "node:path";

export const USER_MODELING_PROMPT_REL = path.join(
  "reviews",
  "user-modeling-prompt.json",
);

export type UserModelingPromptDoc = {
  schema: "img2thingjs.user-modeling-prompt.v1";
  prompt: string;
  updatedAt: string;
  source?: "create-form" | "opc-draft" | string;
};

export function normalizeUserModelingPrompt(raw: unknown): string {
  return String(raw || "")
    .replace(/\r\n/g, "\n")
    .trim()
    .slice(0, 4000);
}

export function writeUserModelingPromptToDir(
  caseDirPath: string,
  prompt: string,
  source = "create-form",
): string | null {
  const text = normalizeUserModelingPrompt(prompt);
  if (!text) return null;
  const full = path.join(caseDirPath, USER_MODELING_PROMPT_REL);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  const doc: UserModelingPromptDoc = {
    schema: "img2thingjs.user-modeling-prompt.v1",
    prompt: text,
    updatedAt: new Date().toISOString(),
    source,
  };
  fs.writeFileSync(full, JSON.stringify(doc, null, 2) + "\n", "utf8");
  return USER_MODELING_PROMPT_REL;
}

export function readUserModelingPrompt(
  caseDirPath: string,
): UserModelingPromptDoc | null {
  const full = path.join(caseDirPath, USER_MODELING_PROMPT_REL);
  if (!fs.existsSync(full)) return null;
  try {
    const doc = JSON.parse(
      fs.readFileSync(full, "utf8"),
    ) as UserModelingPromptDoc;
    if (!normalizeUserModelingPrompt(doc.prompt)) return null;
    return doc;
  } catch {
    return null;
  }
}

/** One block for Agent system/continue injection. */
export function formatUserModelingPromptForAgent(
  caseDirPath: string,
): string {
  const doc = readUserModelingPrompt(caseDirPath);
  if (!doc?.prompt) return "";
  return [
    "【用户建模提示词】（建案时填写，须优先尊重；与参考图冲突时以参考图几何为准，提示词指导风格/重点/取舍）",
    "若提示要求白膜/简模/不要材质：禁止 paint、禁止挂贴图、禁止写 material-pass；体块/结构过关即可收工。",
    doc.prompt,
  ].join("\n");
}

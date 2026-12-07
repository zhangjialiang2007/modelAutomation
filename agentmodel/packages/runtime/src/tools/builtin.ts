import fs from "node:fs";
import path from "node:path";
import type { SkillRegistry } from "../skills/registry";

export type ToolContext = {
  skills: SkillRegistry;
  workspaceDir: string;
  img2thingjsRoot?: string;
  img2thingjsEditorPort?: number;
  /** Hard-isolated workspace owner (admin | test). */
  img2UserId?: string;
  onSkillLoaded?: (name: string) => void;
  /** Optional LLM creds for vision tools (derive structural parts). */
  llm?: {
    apiKey: string;
    baseURL?: string;
    model: string;
  };
  /**
   * When false (UI「自动连跑」关 / 局改模式)，拒绝整段 continue / 默认拒绝 derive。
   */
  autoPipelineAllowed?: boolean;
  /**
   * Active img2thingjs case for this chat turn — tools must not read/write
   * paint/assets/reference of a different case (防效果互串).
   */
  img2ActiveCase?: string;
  /** Skills already loaded this agent run — duplicate load_skill is rejected. */
  loadedSkills?: Set<string>;
  /** When set, load_skill must not stall the forced write phase. */
  forceWritePhase?: string | null;
};

export type ToolDefinition = {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  execute: (args: Record<string, unknown>, ctx: ToolContext) => Promise<string>;
};

function ensureInside(root: string, target: string): string {
  const resolvedRoot = path.resolve(root);
  const resolved = path.resolve(resolvedRoot, target);
  if (
    resolved !== resolvedRoot &&
    !resolved.startsWith(resolvedRoot + path.sep)
  ) {
    throw new Error(`路径越界: ${target}`);
  }
  return resolved;
}

export const builtinTools: ToolDefinition[] = [
  {
    name: "list_skills",
    description: "列出当前可用的全部 skill（名称与描述）。",
    parameters: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    async execute(_args, ctx) {
      const skills = ctx.skills.list();
      return JSON.stringify(skills, null, 2);
    },
  },
  {
    name: "load_skill",
    description:
      "加载某个 skill 的完整 SKILL.md。同一轮对话已加载过则禁止重复调用。强制推进 write 时禁止用本工具拖延。",
    parameters: {
      type: "object",
      properties: {
        name: {
          type: "string",
          description: "skill 的 name（与目录索引一致）",
        },
      },
      required: ["name"],
      additionalProperties: false,
    },
    async execute(args, ctx) {
      let name = String(args.name ?? "");
      // Blender cases must not load ThingJS skill (steers agent to createThingModel.js).
      // Equipment cases prefer img2equipment; fall back to img2blender if skill missing.
      if (
        (name === "img2thingjs" || name === "img2blender") &&
        ctx.img2thingjsRoot &&
        ctx.img2ActiveCase &&
        ctx.img2UserId
      ) {
        try {
          const { readModelingBackendFromDir } = await import(
            "../img2thingjs/blender"
          );
          const { caseDir } = await import("../img2thingjs/service");
          const { isEquipmentCase } = await import("../img2thingjs/equipmentMode");
          const dir = caseDir(
            ctx.img2thingjsRoot,
            ctx.img2ActiveCase,
            ctx.img2UserId,
          );
          const backend = readModelingBackendFromDir(dir);
          if (isEquipmentCase(dir) && (name === "img2thingjs" || name === "img2blender")) {
            if (ctx.skills.get("img2equipment")) {
              name = "img2equipment";
            } else if (backend === "blender") {
              name = "img2blender";
            }
          } else if (name === "img2thingjs" && backend === "blender") {
            name = "img2blender";
          }
        } catch {
          /* fall through */
        }
      }
      const skill = ctx.skills.get(name);
      if (!skill) {
        return `未找到 skill: ${name}`;
      }
      const already = ctx.loadedSkills?.has(skill.name);
      if (already || (ctx.forceWritePhase && ctx.loadedSkills && ctx.loadedSkills.size > 0)) {
        const phase = ctx.forceWritePhase || "当前未完成档";
        const writeHint =
          skill.name === "img2blender"
            ? `立刻唯一动作：write_img2thingjs_case_file → scripts/build_scene.py（强制档=${phase}）。`
            : `立刻唯一动作：write_img2thingjs_case_file → src/createThingModel.js（强制档=${phase}）。`;
        return [
          `skill「${skill.name}」本轮已加载过，禁止重复 load_skill。`,
          writeHint,
          "禁止 list_skills / inspect / read / derive 空转。",
        ].join("\n");
      }
      ctx.loadedSkills?.add(skill.name);
      ctx.onSkillLoaded?.(skill.name);
      const requested = String(args.name ?? "");
      const redirectNote =
        requested !== skill.name
          ? `（已自动改载 ${skill.name}` +
            (skill.name === "img2equipment"
              ? "：本案 projectKind=equipment）\n\n"
              : skill.name === "img2blender"
                ? "：本案 modeling-backend=blender）\n\n"
                : "）\n\n")
          : "";
      return [
        `# Skill: ${skill.name}`,
        "",
        redirectNote + `Description: ${skill.description}`,
        "",
        skill.body,
        "",
        "---",
        skill.name === "img2blender" || skill.name === "img2equipment"
          ? "已加载完毕。下一步直接 write scripts/build_scene.py，禁止再次 load_skill；禁止写 createThingModel.js。"
          : "已加载完毕。下一步直接按指引 write/capture，禁止再次 load_skill。",
      ].join("\n");
    },
  },
  {
    name: "read_workspace_file",
    description: "读取工作区（workspace）内的文本文件。",
    parameters: {
      type: "object",
      properties: {
        path: {
          type: "string",
          description: "相对 workspace 的路径",
        },
      },
      required: ["path"],
      additionalProperties: false,
    },
    async execute(args, ctx) {
      const rel = String(args.path ?? "");
      const full = ensureInside(ctx.workspaceDir, rel);
      if (!fs.existsSync(full)) return `文件不存在: ${rel}`;
      const stat = fs.statSync(full);
      if (!stat.isFile()) return `不是文件: ${rel}`;
      if (stat.size > 200_000) return `文件过大: ${rel}`;
      return fs.readFileSync(full, "utf8");
    },
  },
  {
    name: "write_workspace_file",
    description: "写入工作区（workspace）内的文本文件；必要时创建父目录。",
    parameters: {
      type: "object",
      properties: {
        path: {
          type: "string",
          description: "相对 workspace 的路径",
        },
        content: {
          type: "string",
          description: "要写入的文本内容",
        },
      },
      required: ["path", "content"],
      additionalProperties: false,
    },
    async execute(args, ctx) {
      const rel = String(args.path ?? "");
      const content = String(args.content ?? "");
      const full = ensureInside(ctx.workspaceDir, rel);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, content, "utf8");
      return `已写入: ${rel} (${content.length} chars)`;
    },
  },
  {
    name: "list_workspace",
    description: "列出工作区目录内容。",
    parameters: {
      type: "object",
      properties: {
        path: {
          type: "string",
          description: "相对 workspace 的目录，默认 .",
        },
      },
      additionalProperties: false,
    },
    async execute(args, ctx) {
      const rel = String(args.path ?? ".");
      const full = ensureInside(ctx.workspaceDir, rel);
      if (!fs.existsSync(full)) return `目录不存在: ${rel}`;
      const entries = fs.readdirSync(full, { withFileTypes: true });
      return entries
        .map((e) => `${e.isDirectory() ? "dir" : "file"}\t${e.name}`)
        .join("\n");
    },
  },
];

export function toolsToOpenAI(tools: ToolDefinition[]) {
  return tools.map((t) => ({
    type: "function" as const,
    function: {
      name: t.name,
      description: t.description,
      parameters: t.parameters,
    },
  }));
}

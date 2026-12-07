import fs from "node:fs";
import path from "node:path";
import { parse as parseYaml } from "yaml";
import type { Skill, SkillSummary } from "../types";

function splitFrontmatter(raw: string): {
  frontmatter: Record<string, unknown>;
  body: string;
} {
  if (!raw.startsWith("---")) {
    return { frontmatter: {}, body: raw.trim() };
  }
  const end = raw.indexOf("\n---", 3);
  if (end === -1) {
    return { frontmatter: {}, body: raw.trim() };
  }
  const yamlBlock = raw.slice(3, end).trim();
  const body = raw.slice(end + 4).replace(/^\r?\n/, "").trim();
  const frontmatter = (parseYaml(yamlBlock) ?? {}) as Record<string, unknown>;
  return { frontmatter, body };
}

export class SkillRegistry {
  constructor(private readonly skillsDir: string) {}

  list(): SkillSummary[] {
    if (!fs.existsSync(this.skillsDir)) return [];

    const entries = fs.readdirSync(this.skillsDir, { withFileTypes: true });
    const skills: SkillSummary[] = [];

    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const skillPath = path.join(this.skillsDir, entry.name, "SKILL.md");
      if (!fs.existsSync(skillPath)) continue;

      const raw = fs.readFileSync(skillPath, "utf8");
      const { frontmatter } = splitFrontmatter(raw);
      const name =
        typeof frontmatter.name === "string" ? frontmatter.name : entry.name;
      const description =
        typeof frontmatter.description === "string"
          ? frontmatter.description
          : "";

      skills.push({
        name,
        description,
        path: skillPath,
      });
    }

    return skills.sort((a, b) => a.name.localeCompare(b.name));
  }

  get(name: string): Skill | null {
    const summary = this.list().find((s) => s.name === name);
    if (!summary) return null;

    const raw = fs.readFileSync(summary.path, "utf8");
    const { frontmatter, body } = splitFrontmatter(raw);
    return {
      ...summary,
      frontmatter,
      body,
    };
  }

  catalogPrompt(): string {
    const skills = this.list();
    if (skills.length === 0) {
      return "当前没有已安装的 skill。";
    }
    return skills
      .map((s) => `- ${s.name}: ${s.description || "(无描述)"}`)
      .join("\n");
  }
}

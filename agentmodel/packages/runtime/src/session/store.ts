import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { ChatMessage } from "../types";

export type Session = {
  id: string;
  messages: ChatMessage[];
  createdAt: number;
  updatedAt: number;
  /** 绑定的 img2thingjs case；用于预览切换对话历史 */
  caseName?: string | null;
  /** Cumulative LLM tokens for this session (when providers report usage). */
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
};

export class SessionStore {
  private readonly filePath: string;
  private cache = new Map<string, Session>();

  constructor(dataDir: string) {
    fs.mkdirSync(dataDir, { recursive: true });
    this.filePath = path.join(dataDir, "sessions.json");
    this.load();
  }

  private load() {
    if (!fs.existsSync(this.filePath)) return;
    try {
      const raw = JSON.parse(fs.readFileSync(this.filePath, "utf8")) as Session[];
      for (const s of raw) this.cache.set(s.id, s);
    } catch {
      // ignore corrupt store on MVP
    }
  }

  private persist() {
    const all = [...this.cache.values()];
    fs.writeFileSync(this.filePath, JSON.stringify(all, null, 2), "utf8");
  }

  get(id: string): Session | undefined {
    return this.cache.get(id);
  }

  create(caseName?: string | null): Session {
    const now = Date.now();
    const session: Session = {
      id: randomUUID(),
      messages: [],
      createdAt: now,
      updatedAt: now,
      caseName: caseName || null,
    };
    this.cache.set(session.id, session);
    this.persist();
    return session;
  }

  save(session: Session) {
    session.updatedAt = Date.now();
    this.cache.set(session.id, session);
    this.persist();
  }

  bindCase(sessionId: string, caseName: string): Session | undefined {
    const s = this.cache.get(sessionId);
    if (!s) return undefined;
    s.caseName = caseName;
    this.save(s);
    return s;
  }

  /** 取该 case 最近更新的会话 */
  findByCase(caseName: string): Session | undefined {
    const name = caseName.trim();
    if (!name) return undefined;
    return [...this.cache.values()]
      .filter((s) => s.caseName === name)
      .sort((a, b) => b.updatedAt - a.updatedAt)[0];
  }

  /** 有则返回，无则新建并绑定 */
  ensureForCase(caseName: string): Session {
    const existing = this.findByCase(caseName);
    if (existing) return existing;
    return this.create(caseName);
  }

  /** 删除绑定到某 case 的全部会话（支持 case 与 user/case 两种写法） */
  deleteByCase(caseName: string): number {
    const name = caseName.trim();
    if (!name) return 0;
    const aliases = new Set([name]);
    const slash = name.indexOf("/");
    if (slash > 0) aliases.add(name.slice(slash + 1));
    let n = 0;
    for (const [id, s] of this.cache) {
      const cn = String(s.caseName || "").trim();
      if (!cn) continue;
      if (aliases.has(cn) || [...aliases].some((a) => cn.endsWith(`/${a}`))) {
        this.cache.delete(id);
        n += 1;
      }
    }
    // Do NOT persist here. data/sessions.json can be tens of MB (embedded
    // chat images); a sync rewrite after delete has taken down the Next
    // process. Memory is updated; the next normal save() rewrites disk.
    return n;
  }

  /** 清空该 case 对话并新建空会话（重置建模时用） */
  resetForCase(caseName: string): Session {
    this.deleteByCase(caseName);
    return this.create(caseName);
  }
}

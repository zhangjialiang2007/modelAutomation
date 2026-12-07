/**
 * Detect / reject / roll back broken Blender build_scene.py syntax
 * (IndentationError / SyntaxError / TabError) so unstick does not
 * mis-label them as cli_timeout and spin on Cycles strips.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { resolvePythonBin } from "./pythonBin";

export const BUILD_SCENE_LAST_GOOD_REL = "scripts/build_scene.py.last-good";

const SYNTAX_CLI_RE =
  /\b(?:IndentationError|SyntaxError|TabError|invalid syntax|unexpected indent|unindent does not match)\b/i;

export function detectScriptSyntaxFromCliError(error: string): {
  hit: boolean;
  kind: string;
  message: string;
} {
  const text = String(error || "");
  if (!text.trim()) {
    return { hit: false, kind: "", message: "" };
  }
  if (!SYNTAX_CLI_RE.test(text)) {
    return { hit: false, kind: "", message: "" };
  }
  const kindMatch = text.match(
    /\b(IndentationError|SyntaxError|TabError)\b/i,
  );
  const kind = kindMatch?.[1] || "SyntaxError";
  const lineMatch = text.match(/line\s+(\d+)/i);
  const line = lineMatch ? ` line ${lineMatch[1]}` : "";
  return {
    hit: true,
    kind,
    message: `${kind}${line}: ${text.replace(/\s+/g, " ").slice(0, 220)}`,
  };
}

/**
 * Strip lone UTF-16 surrogates (e.g. U+DC94) that LLM/patch merges sometimes
 * inject. Those crash Windows stdin pipes as UnicodeEncodeError and block
 * Blender writes forever (no CLI → no GLB → no screenshot).
 */
export function stripLoneUtf16Surrogates(source: string): {
  text: string;
  stripped: number;
} {
  const s = String(source ?? "");
  let stripped = 0;
  const text = s.replace(
    /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g,
    () => {
      stripped += 1;
      return "?";
    },
  );
  return { text, stripped };
}

/**
 * Parse-check Python source with the host interpreter (ast.parse).
 * Best-effort: if Python is missing, returns ok=true so we don't block writes.
 */
export function checkPythonSyntax(source: string): {
  ok: boolean;
  error?: string;
  skipped?: boolean;
  strippedSurrogates?: number;
} {
  const cleaned = stripLoneUtf16Surrogates(String(source ?? ""));
  const src = cleaned.text;
  if (!src.trim()) {
    return { ok: false, error: "empty script" };
  }
  const bin = resolvePythonBin();
  const args = ["-c", "import sys,ast; ast.parse(sys.stdin.buffer.read().decode('utf-8'))"];
  try {
    // Buffer input avoids Node re-encoding lone surrogates on Windows pipes.
    const r = spawnSync(bin, args, {
      input: Buffer.from(src, "utf8"),
      encoding: "utf8",
      timeout: 10_000,
      windowsHide: true,
      maxBuffer: 2 * 1024 * 1024,
      env: { ...process.env, PYTHONIOENCODING: "utf-8" },
    });
    if (r.error && (r.error as NodeJS.ErrnoException).code === "ENOENT") {
      return { ok: true, skipped: true, strippedSurrogates: cleaned.stripped };
    }
    if (r.status === 0) {
      return { ok: true, strippedSurrogates: cleaned.stripped };
    }
    const err = String(r.stderr || r.stdout || "syntax error")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 400);
    // Surrogate/encoding noise must not look like a permanent syntax brick.
    if (/UnicodeEncodeError|UnicodeDecodeError|surrogate/i.test(err)) {
      return {
        ok: true,
        skipped: true,
        strippedSurrogates: cleaned.stripped,
        error: err,
      };
    }
    return {
      ok: false,
      error: err || "Python syntax error",
      strippedSurrogates: cleaned.stripped,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/ENOENT|not found/i.test(msg)) {
      return { ok: true, skipped: true, strippedSurrogates: cleaned.stripped };
    }
    if (/UnicodeEncodeError|UnicodeDecodeError|surrogate/i.test(msg)) {
      return {
        ok: true,
        skipped: true,
        strippedSurrogates: cleaned.stripped,
        error: msg.slice(0, 400),
      };
    }
    return {
      ok: false,
      error: msg.slice(0, 400),
      strippedSurrogates: cleaned.stripped,
    };
  }
}

export function detectScriptSyntaxIssue(params: {
  cliError?: string;
  script?: string;
}): { hit: boolean; kind: string; message: string; fromCli: boolean } {
  const fromCli = detectScriptSyntaxFromCliError(params.cliError || "");
  if (fromCli.hit) {
    return { ...fromCli, fromCli: true };
  }
  if (params.script != null && params.script.length > 0) {
    const local = checkPythonSyntax(params.script);
    if (!local.ok && !local.skipped) {
      const kindMatch = (local.error || "").match(
        /\b(IndentationError|SyntaxError|TabError)\b/i,
      );
      return {
        hit: true,
        kind: kindMatch?.[1] || "SyntaxError",
        message: local.error || "Python syntax error",
        fromCli: false,
      };
    }
  }
  return { hit: false, kind: "", message: "", fromCli: false };
}

export function lastGoodBuildScenePath(caseDir: string): string {
  return path.join(caseDir, BUILD_SCENE_LAST_GOOD_REL);
}

export function saveLastGoodBuildScene(caseDir: string, source?: string): boolean {
  const scriptPath = path.join(caseDir, "scripts", "build_scene.py");
  const content =
    source != null
      ? source
      : fs.existsSync(scriptPath)
        ? fs.readFileSync(scriptPath, "utf8")
        : "";
  if (!content.trim()) return false;
  const syn = checkPythonSyntax(content);
  if (!syn.ok && !syn.skipped) return false;
  const dest = lastGoodBuildScenePath(caseDir);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, content.endsWith("\n") ? content : `${content}\n`, "utf8");
  return true;
}

/**
 * Before overwriting build_scene.py: if the current on-disk script compiles,
 * snapshot it as last-good so a later bad CLI can roll back.
 */
export function preserveLastGoodBeforeOverwrite(caseDir: string): void {
  const scriptPath = path.join(caseDir, "scripts", "build_scene.py");
  if (!fs.existsSync(scriptPath)) return;
  try {
    const cur = fs.readFileSync(scriptPath, "utf8");
    saveLastGoodBuildScene(caseDir, cur);
  } catch {
    /* best-effort */
  }
}

/**
 * Restore scripts/build_scene.py from last-good when current script is broken.
 */
export function tryMechanicalScriptSyntaxRepair(caseDirPath: string): {
  patched: boolean;
  detail: string;
} {
  const scriptPath = path.join(caseDirPath, "scripts", "build_scene.py");
  const lastGood = lastGoodBuildScenePath(caseDirPath);
  if (!fs.existsSync(scriptPath)) {
    return { patched: false, detail: "缺 build_scene.py" };
  }
  const current = fs.readFileSync(scriptPath, "utf8");
  const curSyn = checkPythonSyntax(current);
  if (curSyn.ok || curSyn.skipped) {
    return { patched: false, detail: "当前脚本语法已通过，无需回滚" };
  }
  if (!fs.existsSync(lastGood)) {
    return {
      patched: false,
      detail: `无 last-good 可回滚；当前语法错误：${(curSyn.error || "").slice(0, 160)}`,
    };
  }
  const good = fs.readFileSync(lastGood, "utf8");
  const goodSyn = checkPythonSyntax(good);
  if (!goodSyn.ok && !goodSyn.skipped) {
    return {
      patched: false,
      detail: `last-good 自身语法也坏：${(goodSyn.error || "").slice(0, 160)}`,
    };
  }
  if (good === current) {
    return { patched: false, detail: "last-good 与当前相同" };
  }
  fs.writeFileSync(
    scriptPath,
    good.endsWith("\n") ? good : `${good}\n`,
    "utf8",
  );
  return {
    patched: true,
    detail: `已从 ${BUILD_SCENE_LAST_GOOD_REL} 回滚坏脚本（原错：${(curSyn.error || "syntax").slice(0, 120)}）`,
  };
}

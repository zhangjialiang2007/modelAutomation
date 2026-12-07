import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

/** Tower maps that define the case's visual identity — must not be byte-clones of siblings. */
export const KEY_FACADE_ASSETS = [
  "facade_tower_front.png",
  "facade_tower_rear.png",
  "facade_tower_left.png",
  "facade_tower_right.png",
] as const;

export type FacadeCollisionKind =
  | "asset"
  | "paint-script"
  | "paint-recipe"
  | "reference"
  | "factory-identity"
  | "factory-structural-recipe"
  | "factory-form-recipe"
  | "structural-parts";

export type FacadeCollision = {
  siblingCase: string;
  file: string;
  kind: FacadeCollisionKind;
};

function sha256Buffer(buf: Buffer): string {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

export function sha256File(full: string): string | null {
  if (!fs.existsSync(full) || !fs.statSync(full).isFile()) return null;
  const buf = fs.readFileSync(full);
  if (buf.length < 256) return null;
  return sha256Buffer(buf);
}

/** Strip case-specific path/name so near-copies still collide. */
export function normalizePaintScript(src: string, caseName: string): string {
  return src
    .replaceAll(caseName, "<CASE>")
    .replace(/workspace\/[\w-]+\/[\w-]+/g, "workspace/<USER>/<CASE>")
    .replace(/editor-mass-[\w-]+/g, "<CASE>")
    .replace(/\r\n/g, "\n")
    .trim();
}

export function paintRecipeFingerprint(src: string, caseName: string): string {
  let s = normalizePaintScript(src, caseName);
  s = s.replace(/rgba\(\s*\d+\s*,\s*\d+\s*,\s*\d+(?:\s*,\s*\d+)?\s*\)/gi, "C");
  s = s.replace(/#[0-9a-fA-F]{3,8}\b/g, "C");
  s = s.replace(/\b\d+(\.\d+)?\b/g, "N");
  s = s.replace(/\s+/g, " ").trim();
  return sha256Buffer(Buffer.from(s, "utf8"));
}

/** Keep numbers — catches find-replace case-name clones. */
export function factoryIdentityFingerprint(
  src: string,
  caseName: string,
): string {
  const s = normalizePaintScript(src, caseName)
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/[^\n]*/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return sha256Buffer(Buffer.from(s, "utf8"));
}

export function extractFactoryPassSection(
  content: string,
  pass: "structural-pass" | "form-refinement",
): string {
  if (pass === "structural-pass") {
    return (
      content.match(
        /if\s*\(\s*passAtLeast\(\s*passId\s*,\s*['"]structural-pass['"]\s*\)\s*\)\s*\{([\s\S]*?)(?:\r?\n  if\s*\(\s*passAtLeast\(\s*passId\s*,\s*['"]form-refinement|\r?\n  root\.userData)/,
      )?.[1] ??
      content.match(
        /\} else \{\s*([\s\S]*?)\r?\n  if\s*\(\s*passAtLeast\(\s*passId\s*,\s*['"]form-refinement/,
      )?.[1] ??
      ""
    );
  }
  return (
    content.match(
      /if\s*\(\s*passAtLeast\(\s*passId\s*,\s*['"]form-refinement['"]\s*\)\s*\)\s*\{([\s\S]*?)\r?\n  if\s*\(\s*passAtLeast/,
    )?.[1] ?? ""
  );
}

/** Strip literals — catches tweaked-number clones of layout code. */
export function factorySectionRecipeFingerprint(
  section: string,
  caseName: string,
): string | null {
  const trimmed = section.trim();
  if (trimmed.length < 80) return null;
  let s = normalizePaintScript(trimmed, caseName);
  s = s.replace(/rgba\(\s*\d+\s*,\s*\d+\s*,\s*\d+(?:\s*,\s*\d+)?\s*\)/gi, "C");
  s = s.replace(/#[0-9a-fA-F]{3,8}\b/g, "C");
  s = s.replace(/['"`][^'"`]*\.(?:png|jpg|jpeg|webp)['"`]/gi, "'ASSET'");
  s = s.replace(/\b\d+(\.\d+)?\b/g, "N");
  s = s.replace(/\s+/g, " ").trim();
  if (s.length < 60) return null;
  return sha256Buffer(Buffer.from(s, "utf8"));
}

/** Stable parts list shape (ignore case name / notes / timestamps). */
export function structuralPartsFingerprint(
  raw: string,
  caseName: string,
): string | null {
  try {
    const j = JSON.parse(raw) as {
      massList?: Array<Record<string, unknown>>;
      cueOwnership?: Array<Record<string, unknown>>;
      recessHints?: Record<string, unknown>;
    };
    const massList = (j.massList || [])
      .map((m) => ({
        id: String(m.id || ""),
        kind: String(m.kind || ""),
        present: Boolean(m.present),
        required: m.required !== false,
        layered: Boolean(m.layered),
      }))
      .sort((a, b) => a.id.localeCompare(b.id));
    const cueOwnership = (j.cueOwnership || [])
      .map((c) => ({
        cueId: String(c.cueId || ""),
        axis: String(c.axis || ""),
        elevation: String(c.elevation || ""),
        required: Boolean(c.required),
      }))
      .sort((a, b) =>
        `${a.cueId}@${a.axis}`.localeCompare(`${b.cueId}@${b.axis}`),
      );
    const slim = {
      massList,
      cueOwnership,
      recessHints: j.recessHints || null,
    };
    const s = JSON.stringify(slim).replaceAll(caseName, "<CASE>");
    if (massList.length < 1) return null;
    return sha256Buffer(Buffer.from(s, "utf8"));
  } catch {
    return null;
  }
}

function listSiblingCaseDirs(
  userWorkspaceDir: string,
  caseName: string,
): string[] {
  if (!fs.existsSync(userWorkspaceDir)) return [];
  return fs
    .readdirSync(userWorkspaceDir, { withFileTypes: true })
    .filter(
      (d) => d.isDirectory() && d.name !== caseName && !d.name.startsWith("."),
    )
    .map((d) => d.name);
}

function collectCaseImageHashes(caseDirPath: string): Map<string, string> {
  const out = new Map<string, string>();
  const ref = path.join(caseDirPath, "reference.png");
  const rh = sha256File(ref);
  if (rh) out.set("reference.png", rh);

  const refsDir = path.join(caseDirPath, "references");
  if (fs.existsSync(refsDir)) {
    for (const name of fs.readdirSync(refsDir)) {
      if (!/\.(png|jpe?g|webp)$/i.test(name)) continue;
      if (name.startsWith(".")) continue;
      const h = sha256File(path.join(refsDir, name));
      if (h) out.set(`references/${name}`, h);
    }
  }
  return out;
}

function caseSharesReference(
  localRefHashes: Map<string, string>,
  sibDir: string,
): boolean {
  if (!localRefHashes.size) return false;
  const sibRefs = collectCaseImageHashes(sibDir);
  const sibSet = new Set(sibRefs.values());
  for (const h of localRefHashes.values()) {
    if (sibSet.has(h)) return true;
  }
  return false;
}

function summarizeBySibling(
  collisions: FacadeCollision[],
): Map<string, FacadeCollision[]> {
  const bySibling = new Map<string, FacadeCollision[]>();
  for (const c of collisions) {
    const list = bySibling.get(c.siblingCase) || [];
    list.push(c);
    bySibling.set(c.siblingCase, list);
  }
  return bySibling;
}

/**
 * Material + factory + parts cross-case reuse.
 *
 * Same reference photos ARE allowed. When refs are shared, only identity-level
 * factory clones are blocked (not recipe — independent rebuilds of the same
 * building look similar). When refs differ, recipe clones of structure/form
 * and identical structural-parts lists are blocked.
 */
export function detectCrossCaseFacadeReuse(params: {
  userWorkspaceDir: string;
  caseName: string;
  caseDir: string;
  assetsDir: string;
  paintScriptPath: string;
}): {
  collisions: FacadeCollision[];
  reasons: string[];
  referenceHits: FacadeCollision[];
  referenceNotes: string[];
  factoryCollides: boolean;
  structuralPartsCollides: boolean;
} {
  const collisions: FacadeCollision[] = [];
  const referenceHits: FacadeCollision[] = [];
  const siblings = listSiblingCaseDirs(params.userWorkspaceDir, params.caseName);

  const localHashes = new Map<string, string>();
  for (const name of KEY_FACADE_ASSETS) {
    const h = sha256File(path.join(params.assetsDir, name));
    if (h) localHashes.set(name, h);
  }

  const localRefHashes = collectCaseImageHashes(params.caseDir);

  let paintNormHash: string | null = null;
  let paintRecipeHash: string | null = null;
  if (fs.existsSync(params.paintScriptPath)) {
    const raw = fs.readFileSync(params.paintScriptPath, "utf8");
    paintNormHash = sha256Buffer(
      Buffer.from(normalizePaintScript(raw, params.caseName), "utf8"),
    );
    paintRecipeHash = paintRecipeFingerprint(raw, params.caseName);
  }

  const factoryPath = path.join(params.caseDir, "src", "createThingModel.js");
  let factoryId: string | null = null;
  let structuralRecipe: string | null = null;
  let formRecipe: string | null = null;
  if (fs.existsSync(factoryPath)) {
    const raw = fs.readFileSync(factoryPath, "utf8");
    if (raw.length >= 400) {
      factoryId = factoryIdentityFingerprint(raw, params.caseName);
      structuralRecipe = factorySectionRecipeFingerprint(
        extractFactoryPassSection(raw, "structural-pass"),
        params.caseName,
      );
      formRecipe = factorySectionRecipeFingerprint(
        extractFactoryPassSection(raw, "form-refinement"),
        params.caseName,
      );
    }
  }

  const partsPath = path.join(
    params.caseDir,
    "reviews",
    "structural-parts.json",
  );
  let partsFp: string | null = null;
  if (fs.existsSync(partsPath)) {
    partsFp = structuralPartsFingerprint(
      fs.readFileSync(partsPath, "utf8"),
      params.caseName,
    );
  }

  for (const sib of siblings) {
    const sibDir = path.join(params.userWorkspaceDir, sib);
    const sharesRef = caseSharesReference(localRefHashes, sibDir);

    for (const [name, hash] of localHashes) {
      const other = sha256File(path.join(sibDir, "assets", name));
      if (other && other === hash) {
        collisions.push({ siblingCase: sib, file: name, kind: "asset" });
      }
    }

    const sibRefs = collectCaseImageHashes(sibDir);
    const sibHashSet = new Set(sibRefs.values());
    for (const [rel, hash] of localRefHashes) {
      if (!sibHashSet.has(hash)) continue;
      let sibFile = rel;
      for (const [sRel, sHash] of sibRefs) {
        if (sHash === hash) {
          sibFile = sRel;
          break;
        }
      }
      referenceHits.push({
        siblingCase: sib,
        file: `${rel}≡${sibFile}`,
        kind: "reference",
      });
    }

    if (paintNormHash || paintRecipeHash) {
      const sibPaint = path.join(sibDir, "paint_facade_free.py");
      if (fs.existsSync(sibPaint)) {
        const sibRaw = fs.readFileSync(sibPaint, "utf8");
        const sibNormHash = sha256Buffer(
          Buffer.from(normalizePaintScript(sibRaw, sib), "utf8"),
        );
        if (paintNormHash && sibNormHash === paintNormHash) {
          collisions.push({
            siblingCase: sib,
            file: "paint_facade_free.py",
            kind: "paint-script",
          });
        } else if (
          paintRecipeHash &&
          paintRecipeFingerprint(sibRaw, sib) === paintRecipeHash
        ) {
          collisions.push({
            siblingCase: sib,
            file: "paint_facade_free.py",
            kind: "paint-recipe",
          });
        }
      }
    }

    const sibFactory = path.join(sibDir, "src", "createThingModel.js");
    if (fs.existsSync(sibFactory) && factoryId) {
      const sibRaw = fs.readFileSync(sibFactory, "utf8");
      if (sibRaw.length >= 400) {
        if (factoryIdentityFingerprint(sibRaw, sib) === factoryId) {
          collisions.push({
            siblingCase: sib,
            file: "src/createThingModel.js",
            kind: "factory-identity",
          });
        } else if (!sharesRef) {
          const sibStruct = factorySectionRecipeFingerprint(
            extractFactoryPassSection(sibRaw, "structural-pass"),
            sib,
          );
          const sibForm = factorySectionRecipeFingerprint(
            extractFactoryPassSection(sibRaw, "form-refinement"),
            sib,
          );
          if (
            structuralRecipe &&
            sibStruct &&
            structuralRecipe === sibStruct
          ) {
            collisions.push({
              siblingCase: sib,
              file: "structural-pass",
              kind: "factory-structural-recipe",
            });
          }
          if (formRecipe && sibForm && formRecipe === sibForm) {
            collisions.push({
              siblingCase: sib,
              file: "form-refinement",
              kind: "factory-form-recipe",
            });
          }
        }
      }
    }

    // Same-ref → similar parts lists are expected; only block when refs differ.
    if (partsFp && !sharesRef) {
      const sibParts = path.join(sibDir, "reviews", "structural-parts.json");
      if (fs.existsSync(sibParts)) {
        const sibFp = structuralPartsFingerprint(
          fs.readFileSync(sibParts, "utf8"),
          sib,
        );
        if (sibFp && sibFp === partsFp) {
          collisions.push({
            siblingCase: sib,
            file: "reviews/structural-parts.json",
            kind: "structural-parts",
          });
        }
      }
    }
  }

  const reasons: string[] = [];
  for (const [sib, list] of summarizeBySibling(collisions)) {
    const assets = list.filter((x) => x.kind === "asset").map((x) => x.file);
    const paintExact = list.some((x) => x.kind === "paint-script");
    const paintRecipe = list.some((x) => x.kind === "paint-recipe");
    const factoryIdHit = list.some((x) => x.kind === "factory-identity");
    const structRecipe = list.some(
      (x) => x.kind === "factory-structural-recipe",
    );
    const formRecipeHit = list.some((x) => x.kind === "factory-form-recipe");
    const partsHit = list.some((x) => x.kind === "structural-parts");
    if (factoryIdHit) {
      reasons.push(
        `createThingModel.js 与邻案 ${sib} 实质相同（仅改 case 名）。体块/结构/造型须本 case 独立编写`,
      );
    }
    if (structRecipe) {
      reasons.push(
        `structural-pass 配方与邻案 ${sib} 同构（不同参考图）。禁止抄邻案结构段`,
      );
    }
    if (formRecipeHit) {
      reasons.push(
        `form-refinement 配方与邻案 ${sib} 同构（不同参考图）。禁止抄邻案造型段`,
      );
    }
    if (partsHit) {
      reasons.push(
        `structural-parts.json 与邻案 ${sib} 清单同构且参考图不同 — 须对本 case 参考重新 derive`,
      );
    }
    if (assets.length >= 1) {
      reasons.push(
        `贴图与邻案 ${sib} 字节相同: ${assets.slice(0, 4).join(", ")}`,
      );
    }
    if (paintExact) {
      reasons.push(`paint_facade_free.py 与邻案 ${sib} 几乎相同`);
    } else if (paintRecipe) {
      reasons.push(`paint 配方与邻案 ${sib} 同构（改色/改格数仍算串用）`);
    }
  }

  const referenceNotes: string[] = [];
  const refSibs = [
    ...new Set(referenceHits.map((h) => h.siblingCase)),
  ].slice(0, 3);
  if (refSibs.length) {
    referenceNotes.push(
      `参考图与邻案相同（允许）：${refSibs.join("、")}。factory/paint/assets 仍须本 case 独立`,
    );
  }

  const factoryCollides = collisions.some((c) =>
    [
      "factory-identity",
      "factory-structural-recipe",
      "factory-form-recipe",
    ].includes(c.kind),
  );
  const structuralPartsCollides = collisions.some(
    (c) => c.kind === "structural-parts",
  );

  return {
    collisions,
    reasons,
    referenceHits,
    referenceNotes,
    factoryCollides,
    structuralPartsCollides,
  };
}

/** Write-time check for factory content before disk write. */
export function findFactorySiblingClone(
  userWorkspaceDir: string,
  caseName: string,
  factoryContent: string,
  localCaseDir: string,
): { siblingCase: string; kind: FacadeCollisionKind } | null {
  if (factoryContent.length < 400) return null;
  const localId = factoryIdentityFingerprint(factoryContent, caseName);
  const localStruct = factorySectionRecipeFingerprint(
    extractFactoryPassSection(factoryContent, "structural-pass"),
    caseName,
  );
  const localForm = factorySectionRecipeFingerprint(
    extractFactoryPassSection(factoryContent, "form-refinement"),
    caseName,
  );
  const localRefs = collectCaseImageHashes(localCaseDir);

  for (const sib of listSiblingCaseDirs(userWorkspaceDir, caseName)) {
    const sibDir = path.join(userWorkspaceDir, sib);
    const sibFactory = path.join(sibDir, "src", "createThingModel.js");
    if (!fs.existsSync(sibFactory)) continue;
    const sibRaw = fs.readFileSync(sibFactory, "utf8");
    if (sibRaw.length < 400) continue;
    if (factoryIdentityFingerprint(sibRaw, sib) === localId) {
      return { siblingCase: sib, kind: "factory-identity" };
    }
    const sharesRef = caseSharesReference(localRefs, sibDir);
    if (sharesRef) continue;
    const sibStruct = factorySectionRecipeFingerprint(
      extractFactoryPassSection(sibRaw, "structural-pass"),
      sib,
    );
    if (localStruct && sibStruct && localStruct === sibStruct) {
      return { siblingCase: sib, kind: "factory-structural-recipe" };
    }
    const sibForm = factorySectionRecipeFingerprint(
      extractFactoryPassSection(sibRaw, "form-refinement"),
      sib,
    );
    if (localForm && sibForm && localForm === sibForm) {
      return { siblingCase: sib, kind: "factory-form-recipe" };
    }
  }
  return null;
}

export function findStructuralPartsSiblingClone(
  userWorkspaceDir: string,
  caseName: string,
  partsContent: string,
  localCaseDir: string,
): string | null {
  const localFp = structuralPartsFingerprint(partsContent, caseName);
  if (!localFp) return null;
  const localRefs = collectCaseImageHashes(localCaseDir);
  for (const sib of listSiblingCaseDirs(userWorkspaceDir, caseName)) {
    const sibDir = path.join(userWorkspaceDir, sib);
    if (caseSharesReference(localRefs, sibDir)) continue;
    const sibParts = path.join(sibDir, "reviews", "structural-parts.json");
    if (!fs.existsSync(sibParts)) continue;
    const sibFp = structuralPartsFingerprint(
      fs.readFileSync(sibParts, "utf8"),
      sib,
    );
    if (sibFp && sibFp === localFp) return sib;
  }
  return null;
}

export function paintIgnoresCaseFacadeParams(
  paintScript: string,
  facadeParamsPath: string,
): boolean {
  if (!fs.existsSync(facadeParamsPath)) return false;
  try {
    const j = JSON.parse(fs.readFileSync(facadeParamsPath, "utf8")) as {
      faces?: { front?: { wall?: number[] } };
    };
    const wall = j.faces?.front?.wall;
    if (!Array.isArray(wall) || wall.length < 3) return false;
    const [r, g, b] = wall.map((n) => Math.round(Number(n)));
    if (![r, g, b].every((n) => Number.isFinite(n))) return false;
    const re = new RegExp(`${r}\\s*,\\s*${g}\\s*,\\s*${b}`);
    return !re.test(paintScript);
  } catch {
    return false;
  }
}

/**
 * Paths that must not be read/written across cases during an active session.
 * reference.png may be shared — still block factory/parts/paint/assets.
 */
export function isCrossCaseIsolationSensitiveRel(rel: string): boolean {
  const n = rel.replace(/\\/g, "/").replace(/^\.\//, "");
  return (
    n === "paint_facade_free.py" ||
    n.startsWith("assets/") ||
    n === "reviews/facade-params.json" ||
    n === "reviews/structural-parts.json" ||
    n === "src/createThingModel.js" ||
    n.endsWith("/createThingModel.js") ||
    n.endsWith("/structural-parts.json")
  );
}

/**
 * Equipment family packs — shared stage engine, per-family vocabulary + gates.
 * First gold pack: centrifugal pump. Unknown → generic (weak gates).
 */

export type EquipmentFamilyId =
  | "pump-centrifugal"
  | "generic";

export type FamilyPartSpec = {
  /** Preferred object id prefix or exact id */
  id: string;
  tier: "primary" | "mid" | "detail";
  kind: string;
  /** Soft label for prompts */
  label: string;
  /**
   * required: must appear when family is this pack (if evidence typically has it).
   * optional: may appear; never invent if not in photo.
   * forbidden: must NOT appear (internals / surroundings).
   */
  role: "required" | "optional" | "forbidden";
  /** Match script object names (regex source) */
  match: string;
};

export type EquipmentFamilyPack = {
  id: EquipmentFamilyId;
  label: string;
  aliases: string[];
  /** Hard product rules */
  exteriorOnly: true;
  excludeSurroundings: true;
  parts: FamilyPartSpec[];
  /** Object-name patterns that are always junk for this domain */
  forbiddenNamePatterns: RegExp[];
  /** Soft allow: equipment skid/base is OK; plant floor is not */
  allowedBasePatterns: RegExp[];
  deriveHints: string[];
  reviewHints: {
    primary: string;
    mid: string;
    detail: string;
    material: string;
  };
};

/** Names that scream plant scaffolding / pipe-rack / room clutter — never for OEM exterior. */
export const EQUIPMENT_SURROUNDING_NAME_RE =
  /scaffold|pipe[-_]?rack|hanger|strut|stanchion|upright|column[-_]?(?:steel|support)|support[-_]?(?:pole|rod|beam|post)|beam[-_]?(?:steel|i|h)|girder|catwalk|handrail|guardrail|ladder[-_]?cage|cable[-_]?tray|conduit[-_]?rack|wire[-_]?tray|site[-_]|ground[-_]?pad|plant[-_]?floor|room[-_]?wall|ceiling|hvac[-_]?duct|fence|barrier[-_]?rail|misc[-_]?pole|thin[-_]?pole|stand[-_]?pole/i;

/** Internal / cutaway / see-through guts — exterior product only. */
export const EQUIPMENT_INTERNAL_NAME_RE =
  /impeller|rotor[-_]?internal|internal[-_]?|cutaway|cross[-_]?section|see[-_]?through|casing[-_]?interior|volute[-_]?inside|shaft[-_]?internal|bearing[-_]?internal|guts|exploded[-_]?internal/i;

export const PUMP_CENTRIFUGAL_PACK: EquipmentFamilyPack = {
  id: "pump-centrifugal",
  label: "离心泵机组（外观）",
  aliases: [
    "pump",
    "centrifugal-pump",
    "pump-centrifugal",
    "离心泵",
    "水泵",
    "泵机组",
  ],
  exteriorOnly: true,
  excludeSurroundings: true,
  parts: [
    // —— 主体 ——
    {
      id: "mass-pump-volute",
      tier: "primary",
      kind: "volute",
      label: "泵蜗壳/泵体",
      role: "required",
      match: "mass-(?:pump-)?(?:volute|body|casing|housing)",
    },
    {
      id: "mass-motor",
      tier: "primary",
      kind: "motor",
      label: "电机外壳",
      role: "required",
      match: "mass-motor|cue-motor(?:$|-)|mass-drive",
    },
    {
      id: "mass-skid",
      tier: "primary",
      kind: "skid",
      label: "机组底座/橇座（属设备，不是厂房地面）",
      role: "optional",
      match: "mass-(?:skid|base|bedplate|frame-base|pump-base)",
    },
    // —— 中部 ——
    {
      id: "cue-flange-suction",
      tier: "mid",
      kind: "flange",
      label: "吸入法兰/接管",
      role: "required",
      match: "cue-flange(?:-|$)|cue-(?:suction|inlet|discharge|outlet)|mass-nozzle|cue-nozzle",
    },
    {
      id: "cue-coupling",
      tier: "mid",
      kind: "coupling",
      label: "联轴器/中间段",
      role: "optional",
      match: "cue-coupling|mass-coupling|cue-spacer",
    },
    {
      id: "cue-valve",
      tier: "mid",
      kind: "valve",
      label: "机组自带阀门（贴泵管段上的阀，非远处管廊阀）",
      role: "optional",
      match: "cue-valve|mass-valve|cue-handwheel",
    },
    {
      id: "cue-pipe-on-skid",
      tier: "mid",
      kind: "pipe",
      label: "橇上短管/弯头（属机组管段，非远处管廊）",
      role: "optional",
      match: "cue-pipe|mass-pipe|cue-elbow|mass-elbow",
    },
    {
      id: "cue-fan-cover",
      tier: "mid",
      kind: "guard",
      label: "电机风扇罩",
      role: "optional",
      match: "cue-(?:fan-?cover|end-cover|guard)|detail-fan",
    },
    // —— 细部（外观）——
    {
      id: "detail-cooling-fin",
      tier: "detail",
      kind: "fin",
      label: "电机散热片（外表面）",
      role: "optional",
      match: "detail-(?:fin|cooling)|cue-fin|relief-fin",
    },
    {
      id: "detail-bolt-ring",
      tier: "detail",
      kind: "bolts",
      label: "法兰螺栓圈",
      role: "optional",
      match: "detail-bolt|cue-bolt",
    },
    {
      id: "detail-nameplate",
      tier: "detail",
      kind: "nameplate",
      label: "铭牌",
      role: "optional",
      match: "detail-nameplate|cue-nameplate|detail-plate",
    },
    {
      id: "detail-terminal-box",
      tier: "detail",
      kind: "terminal",
      label: "接线盒外观",
      role: "optional",
      match: "detail-terminal|cue-terminal|mass-terminal",
    },
    // —— 明确禁止 ——
    {
      id: "forbid-scaffold",
      tier: "detail",
      kind: "surrounding",
      label: "脚手架/管廊立柱/厂房梁",
      role: "forbidden",
      match: "scaffold|pipe-rack|strut|stanchion|catwalk",
    },
    {
      id: "forbid-internal-impeller",
      tier: "detail",
      kind: "internal",
      label: "叶轮等内部结构",
      role: "forbidden",
      match: "impeller|cutaway|internal",
    },
  ],
  forbiddenNamePatterns: [
    EQUIPMENT_SURROUNDING_NAME_RE,
    EQUIPMENT_INTERNAL_NAME_RE,
  ],
  allowedBasePatterns: [
    /mass-(?:skid|base|bedplate|frame-base|pump-base)/i,
  ],
  deriveHints: [
    "Family=pump-centrifugal. Exterior product ONLY.",
    "INCLUDE: pump volute/casing, motor shell, skid/base of the unit, flanges/nozzles on the unit, coupling, valves and short pipes ON the skid, fan cover, cooling fins, nameplate, bolt rings.",
    "EXCLUDE surroundings: pipe-rack uprights, thin support poles, steel beams, catwalks, cable trays, distant piping, building columns, handrails, scaffolds — even if visible in the photo background.",
    "EXCLUDE internals: impeller, cutaway, hollow insides, exploded internal shafts.",
    "If dual pump package: duplicate unit parts (A/B) still only OEM equipment, not plant steel.",
    "Do NOT invent scaffold/pole/beam objects to pass gates.",
  ],
  reviewHints: {
    primary:
      "Judge pump+motor(+skid) envelope only. FAIL if model is dominated by pipe-rack poles/beams or missing main motor/pump hull. Ignore plant background in the photo.",
    mid: "Require flanges/nozzles and motor-related mid parts as real geometry. FAIL if thin scaffold poles or steel beams were added as 'structure'. Do not require internals.",
    detail:
      "Optional fins/bolts/nameplate on the equipment exterior only. FAIL if new surrounding poles/beams appear. Do not demand cutaways.",
    material:
      "Metal motor/pump body, painted pipes/valves on unit, rubber if visible. FAIL if whole model flat gray. Surroundings should be absent.",
  },
};

export const GENERIC_PACK: EquipmentFamilyPack = {
  id: "generic",
  label: "通用设备（弱约束）",
  aliases: ["generic", "equipment", "device", "工业设备"],
  exteriorOnly: true,
  excludeSurroundings: true,
  parts: [
    {
      id: "mass-body",
      tier: "primary",
      kind: "body",
      label: "主体外壳",
      role: "required",
      match: "mass-",
    },
    {
      id: "cue-feature",
      tier: "mid",
      kind: "feature",
      label: "中部功能件",
      role: "optional",
      match: "cue-",
    },
  ],
  forbiddenNamePatterns: [
    EQUIPMENT_SURROUNDING_NAME_RE,
    EQUIPMENT_INTERNAL_NAME_RE,
  ],
  allowedBasePatterns: [/mass-(?:skid|base|bedplate|frame)/i],
  deriveHints: [
    "Exterior of the MAIN equipment only.",
    "EXCLUDE plant scaffolds, pipe racks, thin poles, steel beams, distant pipes, building parts.",
    "EXCLUDE internal cutaways / impellers / guts.",
  ],
  reviewHints: {
    primary: "Main equipment envelope only; fail if surroundings dominate.",
    mid: "Functional exterior attachments only; fail on scaffold/pole spam.",
    detail: "Fine exterior parts only; no surroundings, no internals.",
    material: "Zoning on main equipment; no flat-gray-only when multi-material.",
  },
};

const PACKS: Record<EquipmentFamilyId, EquipmentFamilyPack> = {
  "pump-centrifugal": PUMP_CENTRIFUGAL_PACK,
  generic: GENERIC_PACK,
};

export function listEquipmentFamilies(): EquipmentFamilyPack[] {
  return Object.values(PACKS);
}

export function resolveEquipmentFamily(
  raw?: string | null,
): EquipmentFamilyPack {
  const s = String(raw || "")
    .trim()
    .toLowerCase();
  if (!s || s === "generic" || s === "default") return GENERIC_PACK;
  for (const pack of Object.values(PACKS)) {
    if (pack.id === s) return pack;
    if (pack.aliases.some((a) => a.toLowerCase() === s)) return pack;
  }
  if (/pump|离心|水泵/.test(s)) return PUMP_CENTRIFUGAL_PACK;
  return GENERIC_PACK;
}

export function assertEquipmentFamilyId(raw: string): EquipmentFamilyId {
  return resolveEquipmentFamily(raw).id;
}

/** Seed lists from family pack for empty case / soft template. */
export function seedPartsFromFamily(family: EquipmentFamilyPack): {
  primaryList: Array<{
    id: string;
    tier: "primary";
    kind: string;
    present: boolean;
    required: boolean;
    note: string;
  }>;
  midList: Array<{
    id: string;
    tier: "mid";
    kind: string;
    present: boolean;
    required: boolean;
    note: string;
  }>;
  detailList: Array<{
    id: string;
    tier: "detail";
    kind: string;
    present: boolean;
    required: boolean;
    note: string;
  }>;
} {
  const mapTier = <T extends "primary" | "mid" | "detail">(tier: T) =>
    family.parts
      .filter((p) => p.tier === tier && p.role !== "forbidden")
      .map((p) => ({
        id: p.id,
        tier,
        kind: p.kind,
        present: true,
        required: p.role === "required",
        note: p.label,
      }));
  return {
    primaryList: mapTier("primary"),
    midList: mapTier("mid"),
    detailList: mapTier("detail"),
  };
}

export type EquipmentGateResult = {
  ok: boolean;
  reasons: string[];
  hits: string[];
};

function collectNamedObjects(script: string): string[] {
  const names = new Set<string>();
  const patterns = [
    /\bname\s*=\s*['"]([a-zA-Z][\w.-]*)['"]/g,
    /\.name\s*=\s*['"]([a-zA-Z][\w.-]*)['"]/g,
    /objects\[['"]([a-zA-Z][\w.-]*)['"]\]/g,
  ];
  for (const re of patterns) {
    let m: RegExpExecArray | null;
    while ((m = re.exec(script)) !== null) {
      names.add(m[1]);
    }
  }
  return [...names];
}

/** Detect thin pole / beam spam even with vague names. */
function detectSurroundingSpam(script: string, names: string[]): string[] {
  const reasons: string[] = [];
  const badNames = names.filter((n) => EQUIPMENT_SURROUNDING_NAME_RE.test(n));
  if (badNames.length) {
    reasons.push(
      `含周边/厂房构件名：${badNames.slice(0, 6).join(", ")}（只保留主体设备外观，删管廊立柱/脚手架/钢梁等）`,
    );
  }
  const internal = names.filter((n) => EQUIPMENT_INTERNAL_NAME_RE.test(n));
  if (internal.length) {
    reasons.push(
      `含内部结构名：${internal.slice(0, 6).join(", ")}（只要外观，禁止叶轮/剖视/内部轴系）`,
    );
  }
  // Heuristic: many thin vertical boxes often named support/pole/col/rod
  const thinSupportOps =
    (script.match(/support|pole|strut|upright|stanchion|rack[-_]?leg/gi) || [])
      .length >= 4;
  if (thinSupportOps && badNames.length === 0) {
    reasons.push(
      "脚本多次出现 support/pole/strut 等周边支撑语义：禁止为管廊/钢架/构架加戏，只保留主体设备外观",
    );
  }
  return reasons;
}

export type CasePartEvidence = {
  id: string;
  tier: "primary" | "mid" | "detail";
  kind?: string;
  present?: boolean;
  required?: boolean;
  note?: string;
};

export type CasePartsEvidence = {
  family?: string;
  primaryList?: CasePartEvidence[];
  midList?: CasePartEvidence[];
  detailList?: CasePartEvidence[];
};

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Soft match: exact id, or stem without numeric suffix, or id substring in names. */
function evidencePartInScript(
  script: string,
  names: string[],
  item: CasePartEvidence,
): boolean {
  const id = String(item.id || "").trim();
  if (!id) return false;
  if (names.some((n) => n.toLowerCase() === id.toLowerCase())) return true;
  const stem = id.replace(/-\d+$/i, "");
  const re = new RegExp(
    `(?:^|[^a-z0-9])${escapeRegExp(stem)}(?:$|[^a-z0-9])`,
    "i",
  );
  if (names.some((n) => re.test(n))) return true;
  if (re.test(script)) return true;
  // kind hint e.g. flange / motor
  const kind = String(item.kind || "").trim();
  if (kind && kind.length >= 3) {
    const kre = new RegExp(escapeRegExp(kind), "i");
    if (names.some((n) => kre.test(n))) return true;
  }
  return false;
}

function tiersNeededForStage(stage: string): Set<"primary" | "mid" | "detail"> {
  const s = stage.toLowerCase();
  const out = new Set<"primary" | "mid" | "detail">();
  if (
    s === "blockout" ||
    s === "primary-parts" ||
    s === "structural-pass" ||
    s === "mid-parts" ||
    s === "form-refinement" ||
    s === "detail-parts" ||
    s === "material-pass"
  ) {
    out.add("primary");
  }
  if (
    s === "structural-pass" ||
    s === "mid-parts" ||
    s === "form-refinement" ||
    s === "detail-parts" ||
    s === "material-pass"
  ) {
    out.add("mid");
  }
  if (
    s === "form-refinement" ||
    s === "detail-parts" ||
    s === "material-pass"
  ) {
    out.add("detail");
  }
  return out;
}

/**
 * Evidence-first write gate.
 * L0: global surrounding/internal bans (hard).
 * L1: case equipment-parts.json required items (hard, from photo derive).
 * Family pack is NOT used as a mandatory checklist.
 */
export function assessEquipmentScriptGate(params: {
  script: string;
  familyId?: string | null;
  stage: string;
  /** Case-derived parts — source of truth for required checks */
  caseParts?: CasePartsEvidence | null;
}): EquipmentGateResult {
  const pack = resolveEquipmentFamily(params.familyId || "generic");
  const script = params.script || "";
  const names = collectNamedObjects(script);
  const reasons: string[] = [];
  const hits: string[] = [];

  // L0 — always
  reasons.push(...detectSurroundingSpam(script, names));
  for (const pat of [
    EQUIPMENT_SURROUNDING_NAME_RE,
    EQUIPMENT_INTERNAL_NAME_RE,
    ...pack.forbiddenNamePatterns,
  ]) {
    const bad = names.filter((n) => pat.test(n));
    for (const n of bad) {
      if (!reasons.some((r) => r.includes(n))) {
        reasons.push(`禁止对象 ${n}（只要主体设备外观，禁周边/内部）`);
      }
    }
  }

  const stage = String(params.stage || "").toLowerCase();
  const need = tiersNeededForStage(stage);
  const parts = params.caseParts;
  const primary = parts?.primaryList || [];
  const mid = parts?.midList || [];
  const detail = parts?.detailList || [];
  const hasEvidenceLists =
    primary.length > 0 || mid.length > 0 || detail.length > 0;

  // Weak floor when no derive yet
  if (!hasEvidenceLists) {
    if (need.has("primary")) {
      const hasMass =
        names.some((n) => /^mass-/i.test(n)) || /mass-/i.test(script);
      if (!hasMass) reasons.push("缺主体 mass-* 外壳（先按参考写主体，再 derive 清单）");
      else hits.push("mass-*");
    }
    if (need.has("mid") && stage !== "blockout" && stage !== "primary-parts") {
      // Mid without derive: require cue OR ask to derive first
      const hasCue =
        names.some((n) => /^cue-/i.test(n)) ||
        /cue-|boolean|BOOLEAN|primitive_cylinder/i.test(script);
      if (!hasCue) {
        reasons.push(
          "中部档：请先 derive_img2equipment_parts（按参考图列 required），或至少有 cue-* 功能件",
        );
      } else hits.push("cue-*");
    }
    const uniqEarly = [...new Set(reasons)];
    return { ok: uniqEarly.length === 0, reasons: uniqEarly.slice(0, 8), hits };
  }

  // L1 — evidence required items only
  const checkTier: Array<{
    tier: "primary" | "mid" | "detail";
    list: CasePartEvidence[];
  }> = [
    { tier: "primary", list: primary },
    { tier: "mid", list: mid },
    { tier: "detail", list: detail },
  ];
  for (const { tier, list } of checkTier) {
    if (!need.has(tier)) continue;
    for (const item of list) {
      if (item.present === false) continue;
      if (item.required !== true) continue;
      if (evidencePartInScript(script, names, item)) {
        hits.push(item.id);
      } else {
        const label = item.note || item.kind || item.id;
        reasons.push(
          `缺本案清单 required ${tier} 零件：${label}（id≈${item.id}，以参考图为准）`,
        );
      }
    }
  }

  // Detail stage without any required details: need at least one detail-* if list has any present details
  if (need.has("detail")) {
    const presentDetails = detail.filter((d) => d.present !== false);
    const requiredDetails = presentDetails.filter((d) => d.required === true);
    if (
      presentDetails.length > 0 &&
      requiredDetails.length === 0 &&
      (stage === "form-refinement" || stage === "detail-parts")
    ) {
      const anyDetailGeom =
        names.some((n) => /^detail-/i.test(n)) ||
        /detail-|nameplate|bolt|fin|handle|gauge/i.test(script);
      if (!anyDetailGeom) {
        reasons.push(
          "细部档：参考图有细部线索时须有 detail-*（或清单中的细部件）；禁止用周边杆件凑数",
        );
      }
    }
  }

  const uniq = [...new Set(reasons)];
  return { ok: uniq.length === 0, reasons: uniq.slice(0, 8), hits };
}

/** Evidence-first derive prompt; family is soft naming hint only. */
export function familyDeriveSystemPrompt(family?: string | null): string {
  const pack = resolveEquipmentFamily(family || "generic");
  const softHints =
    pack.id === "generic"
      ? [
          "Guess family only if clear: pump-centrifugal | generator-set | transformer-power | switchgear-cabinet | generic.",
          "Do NOT invent parts from a family template. Photo evidence only.",
        ]
      : [
          `Soft family hint=${pack.id} (${pack.label}) — use for naming suggestions only.`,
          "If the photo disagrees with the hint, follow the photo and set family accordingly.",
          ...pack.deriveHints.slice(0, 3),
        ];
  return [
    "You are an industrial EQUIPMENT parts analyst for img2equipment.",
    "Output JSON only. Evidence-first: list ONLY parts clearly visible on the MAIN equipment exterior.",
    "required=true ONLY when clearly visible; never invent flanges/motors/bushings not in the photo.",
    "Exterior of MAIN equipment ONLY.",
    "NEVER list scaffold/pipe-rack/pole/beam/catwalk/cable-tray/handrail/building/structure surroundings.",
    "NEVER list impeller/cutaway/internal guts/windings.",
    "ids: mass-* primary, cue-* mid, detail-* fine. kebab-case English.",
    ...softHints,
    "Always fill excludedSurroundings + excludedInternals from the photo background/context.",
    "JSON shape:",
    '{"family":"generic|pump-centrifugal|...","authority":"evidence:...","primaryList":[{"id":"mass-...","tier":"primary","kind":"...","present":true,"required":true,"note":"..."}],"midList":[...],"detailList":[...],"excludedSurroundings":["..."],"excludedInternals":["..."]}',
  ].join("\n");
}

export function familyContinueRules(family?: string | null): string[] {
  const pack = resolveEquipmentFamily(family || "generic");
  return [
    `品类提示=${pack.id}（${pack.label}，软先验；零件以参考图 derive 清单为准）`,
    "硬：只要主体设备外观；禁止内部结构（叶轮/剖视/内部轴系）。",
    "硬：禁止周边无关构件（管廊立柱、脚手架、细杆支撑、厂房钢梁、构架、远处管线、桥架、栏杆）。",
    "硬：验收跟本案 reviews/equipment-parts.json 的 required 走，不跟品类模板全集。",
    "可保留：设备本体底座/橇座及本体上可见功能件（以图为准）。",
  ];
}

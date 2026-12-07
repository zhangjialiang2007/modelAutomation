import fs from "node:fs";
import path from "node:path";

export type ProjectKind = "building" | "campus" | "equipment" | "cad";

export type CampusUnitStatus = "massing" | "detailing" | "done";

export type CampusUnit = {
  id: string;
  label: string;
  /** ThingJS object name — must match factory mass */
  massName: string;
  status: CampusUnitStatus;
  referenceCount: number;
};

export type CampusUnitsDoc = {
  schema: "img2thingjs.campus-units.v1";
  sitePad: string;
  units: CampusUnit[];
  updatedAt: string;
};

export const PROJECT_KIND_REL = path.join("reviews", "project-kind.json");
export const CAMPUS_UNITS_REL = path.join("reviews", "campus-units.json");

export const DEFAULT_CAMPUS_UNITS: Omit<CampusUnit, "referenceCount">[] = [
  { id: "bldg-A1", label: "A1", massName: "bldg-A1", status: "massing" },
  { id: "bldg-A2", label: "A2", massName: "bldg-A2", status: "massing" },
  { id: "bldg-A3", label: "A3", massName: "bldg-A3", status: "massing" },
  { id: "bldg-B1", label: "B1", massName: "bldg-B1", status: "massing" },
  { id: "bldg-B2", label: "B2", massName: "bldg-B2", status: "massing" },
  { id: "bldg-B3", label: "B3", massName: "bldg-B3", status: "massing" },
  { id: "bldg-C1", label: "C1", massName: "bldg-C1", status: "massing" },
  { id: "link-AB", label: "连廊 AB", massName: "link-AB", status: "massing" },
];

export function assertProjectKind(raw: string): ProjectKind {
  const k = String(raw || "")
    .trim()
    .toLowerCase();
  if (k === "campus") return "campus";
  if (k === "equipment" || k === "device" || k === "industrial") {
    return "equipment";
  }
  if (k === "cad" || k === "cad2blender" || k === "dxf" || k === "dwg") {
    return "cad";
  }
  if (k === "building" || k === "" || k === "default") return "building";
  throw new Error("项目类型须为 building、campus、equipment 或 cad");
}

export function assertUnitId(raw: string): string {
  const id = String(raw || "").trim();
  if (!/^[a-zA-Z][a-zA-Z0-9._-]{0,47}$/.test(id)) {
    throw new Error(`非法建筑单元 id: ${raw}`);
  }
  return id;
}

function countUnitRefs(dir: string, unitId: string): number {
  const refsDir = path.join(dir, "units", unitId, "references");
  if (!fs.existsSync(refsDir)) return 0;
  return fs
    .readdirSync(refsDir)
    .filter((f) => /\.(png|jpe?g|webp)$/i.test(f)).length;
}

export function readProjectKindFromDir(dir: string): ProjectKind {
  const full = path.join(dir, PROJECT_KIND_REL);
  if (!fs.existsSync(full)) return "building";
  try {
    const raw = JSON.parse(fs.readFileSync(full, "utf8")) as { kind?: string };
    return assertProjectKind(String(raw.kind || "building"));
  } catch {
    return "building";
  }
}

export function writeProjectKindToDir(dir: string, kind: ProjectKind): void {
  fs.mkdirSync(path.join(dir, "reviews"), { recursive: true });
  const doc = {
    schema: "img2thingjs.project-kind.v1",
    kind: assertProjectKind(kind),
    updatedAt: new Date().toISOString(),
  };
  fs.writeFileSync(
    path.join(dir, PROJECT_KIND_REL),
    `${JSON.stringify(doc, null, 2)}\n`,
    "utf8",
  );
}

export function readCampusUnitsFromDir(dir: string): CampusUnitsDoc | null {
  const full = path.join(dir, CAMPUS_UNITS_REL);
  if (!fs.existsSync(full)) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(full, "utf8")) as CampusUnitsDoc;
    const units = (raw.units || []).map((u) => ({
      ...u,
      referenceCount: countUnitRefs(dir, u.id),
    }));
    return {
      schema: "img2thingjs.campus-units.v1",
      sitePad: raw.sitePad || "mass-campus-ground",
      units,
      updatedAt: raw.updatedAt || new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

export function writeCampusUnitsToDir(
  dir: string,
  units: Omit<CampusUnit, "referenceCount">[],
  sitePad = "mass-campus-ground",
): CampusUnitsDoc {
  fs.mkdirSync(path.join(dir, "reviews"), { recursive: true });
  const doc: CampusUnitsDoc = {
    schema: "img2thingjs.campus-units.v1",
    sitePad,
    units: units.map((u) => ({
      ...u,
      referenceCount: countUnitRefs(dir, u.id),
    })),
    updatedAt: new Date().toISOString(),
  };
  fs.writeFileSync(
    path.join(dir, CAMPUS_UNITS_REL),
    `${JSON.stringify(doc, null, 2)}\n`,
    "utf8",
  );
  return doc;
}

/** Seed default campus units + empty unit folders after create. */
export function seedCampusCase(dir: string): CampusUnitsDoc {
  for (const u of DEFAULT_CAMPUS_UNITS) {
    fs.mkdirSync(path.join(dir, "units", u.id, "references"), {
      recursive: true,
    });
  }
  return writeCampusUnitsToDir(dir, DEFAULT_CAMPUS_UNITS);
}

export function listCampusUnitReferenceFilesFromDir(
  dir: string,
  unitIdRaw: string,
): { unitId: string; files: string[] } {
  const unitId = assertUnitId(unitIdRaw);
  const refsDir = path.join(dir, "units", unitId, "references");
  if (!fs.existsSync(refsDir)) return { unitId, files: [] };
  const files = fs
    .readdirSync(refsDir)
    .filter((f) => /\.(png|jpe?g|webp)$/i.test(f))
    .sort();
  return { unitId, files };
}

export function addCampusUnitReferencesToDir(params: {
  dir: string;
  unitId: string;
  absPaths: string[];
}): CampusUnit {
  const unitId = assertUnitId(params.unitId);
  const dir = params.dir;
  if (!fs.existsSync(dir)) throw new Error("项目目录不存在");

  let doc = readCampusUnitsFromDir(dir);
  if (!doc) doc = seedCampusCase(dir);
  let unit = doc.units.find((u) => u.id === unitId);
  if (!unit) {
    // Agent factories often rename stub bldg-* → mass-* groups; auto-register.
    const label = unitId.replace(/^mass-/, "").replace(/-/g, " ") || unitId;
    const nextSeed = [
      ...doc.units.map(({ referenceCount: _c, ...rest }) => rest),
      {
        id: unitId,
        label,
        massName: unitId,
        status: "detailing" as CampusUnitStatus,
      },
    ];
    writeCampusUnitsToDir(dir, nextSeed, doc.sitePad);
    doc = readCampusUnitsFromDir(dir) || doc;
    unit = doc.units.find((u) => u.id === unitId);
  }
  if (!unit) throw new Error(`未知建筑单元: ${unitId}`);

  const refsDir = path.join(dir, "units", unitId, "references");
  fs.mkdirSync(refsDir, { recursive: true });
  let i = 0;
  for (const abs of params.absPaths) {
    if (!fs.existsSync(abs)) continue;
    const ext = path.extname(abs).toLowerCase() || ".png";
    const stamp = Date.now();
    const destName = `ref-${stamp}-${i}${ext === ".jpeg" ? ".jpg" : ext}`;
    i += 1;
    fs.copyFileSync(abs, path.join(refsDir, destName));
  }

  const nextUnits = doc.units.map((u) => {
    const { referenceCount: _c, ...rest } = u;
    if (u.id !== unitId) return rest;
    return {
      ...rest,
      status: (u.status === "massing" ? "detailing" : u.status) as CampusUnitStatus,
    };
  });
  writeCampusUnitsToDir(dir, nextUnits, doc.sitePad);
  const updated = readCampusUnitsFromDir(dir)?.units.find((u) => u.id === unitId);
  if (!updated) throw new Error(`写入后未找到单元: ${unitId}`);
  return updated;
}

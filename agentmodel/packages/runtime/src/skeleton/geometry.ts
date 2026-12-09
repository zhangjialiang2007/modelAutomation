import type {
  BoundingBox,
  GeometryAnalysis,
  GeometryPart,
  PartKind,
  PrincipalDirections,
  SkeletonMeshInput,
  Vec3,
} from "./types";

const DEFAULT_SAMPLE_LIMIT = 50_000;

/** 从名称推断部件语义；未命中时返回 unknown。 */
function partKindFromName(name?: string): PartKind {
  if (!name) return "unknown";
  const text = name.toLowerCase();
  if (/head|头|neck|颈/.test(text)) return "head";
  if (/arm|shoulder|hand|臂|肩|手/.test(text)) return "arm";
  if (/tail|尾巴/.test(text)) return "tail";
  if (/front.*leg|前肢|前腿/.test(text)) return "frontLeg";
  if (/hind.*leg|后肢|后腿/.test(text)) return "hindLeg";
  if (/leg|thigh|calf|foot|腿|脚/.test(text)) return "leg";
  if (/torso|body|躯干|身体|spine|脊柱/.test(text)) return "torso";
  if (/axis|joint|pivot|转轴|关节|铰/.test(text)) return "axis";
  if (/link|rod|连杆|杆/.test(text)) return "link";
  if (/base|基座|底座/.test(text)) return "link";
  if (/end|末端|末端执行器/.test(text)) return "link";
  return "unknown";
}

function vec(x: number, y: number, z: number): Vec3 {
  return [x, y, z];
}

function add(a: Vec3, b: Vec3): Vec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

function scale(a: Vec3, factor: number): Vec3 {
  return [a[0] * factor, a[1] * factor, a[2] * factor];
}

function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function normalize(a: Vec3, fallback: Vec3): Vec3 {
  const length = Math.hypot(a[0], a[1], a[2]);
  return length > 1e-9 ? scale(a, 1 / length) : fallback;
}

function bboxOf(points: Vec3[]): BoundingBox {
  if (!points.length) {
    return { min: vec(0, 0, 0), max: vec(0, 0, 0), center: vec(0, 0, 0), size: vec(0, 0, 0) };
  }
  const min = vec(Infinity, Infinity, Infinity);
  const max = vec(-Infinity, -Infinity, -Infinity);
  for (const p of points) {
    for (let axis = 0; axis < 3; axis++) {
      min[axis] = Math.min(min[axis], p[axis]);
      max[axis] = Math.max(max[axis], p[axis]);
    }
  }
  return {
    min,
    max,
    center: vec((min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2),
    size: vec(max[0] - min[0], max[1] - min[1], max[2] - min[2]),
  };
}

/** 用协方差矩阵幂迭代求主方向，避免引入线性代数依赖。 */
function principalDirections(points: Vec3[]): PrincipalDirections {
  const fallback: PrincipalDirections = {
    primary: vec(1, 0, 0),
    secondary: vec(0, 1, 0),
    tertiary: vec(0, 0, 1),
  };
  if (points.length < 3) return fallback;

  const center = bboxOf(points).center;
  const covariance = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  for (const p of points) {
    const centered = [p[0] - center[0], p[1] - center[1], p[2] - center[2]];
    for (let row = 0; row < 3; row++) {
      for (let col = 0; col < 3; col++) covariance[row][col] += centered[row] * centered[col];
    }
  }

  const power = (matrix: number[][], seed: Vec3): Vec3 => {
    let v = normalize(seed, vec(1, 0, 0));
    for (let i = 0; i < 40; i++) {
      const next = vec(
        matrix[0][0] * v[0] + matrix[0][1] * v[1] + matrix[0][2] * v[2],
        matrix[1][0] * v[0] + matrix[1][1] * v[1] + matrix[1][2] * v[2],
        matrix[2][0] * v[0] + matrix[2][1] * v[1] + matrix[2][2] * v[2],
      );
      const normalized = normalize(next, v);
      if (Math.abs(dot(normalized, v)) > 0.999999) return normalized;
      v = normalized;
    }
    return v;
  };

  const primary = power(covariance, vec(1, 0.3, 0.2));
  const lambda = dot(primary, [
    covariance[0][0] * primary[0] + covariance[0][1] * primary[1] + covariance[0][2] * primary[2],
    covariance[1][0] * primary[0] + covariance[1][1] * primary[1] + covariance[1][2] * primary[2],
    covariance[2][0] * primary[0] + covariance[2][1] * primary[1] + covariance[2][2] * primary[2],
  ]);
  const deflated = covariance.map((row, rowIndex) =>
    row.map((value, colIndex) => value - lambda * primary[rowIndex] * primary[colIndex]),
  );
  let secondary = power(deflated, vec(0.2, 1, 0.1));
  // 施密特正交化，避免幂迭代误差使两轴不垂直。
  secondary = normalize(
    [secondary[0] - dot(secondary, primary) * primary[0], secondary[1] - dot(secondary, primary) * primary[1], secondary[2] - dot(secondary, primary) * primary[2]],
    vec(0, 1, 0),
  );
  const tertiary = normalize(cross(primary, secondary), vec(0, 0, 1));
  return { primary, secondary, tertiary };
}

interface MeshGroup {
  name?: string;
  meshIndex: number;
  indices: number[];
}

/** 收集需要分析的顶点索引；大网格按步长采样。 */
function collectGroups(meshes: SkeletonMeshInput[]): { groups: MeshGroup[]; totalVertices: number } {
  const groups: MeshGroup[] = [];
  let totalVertices = 0;
  meshes.forEach((mesh, meshIndex) => {
    const count = Math.floor(mesh.positions.length / 3);
    totalVertices += count;
    if (mesh.groups?.length) {
      mesh.groups.forEach((group) => {
        groups.push({ name: group.name, meshIndex, indices: group.indices });
      });
    } else {
      groups.push({
        name: mesh.name,
        meshIndex,
        indices: Array.from({ length: count }, (_, index) => index),
      });
    }
  });
  return { groups, totalVertices };
}

function groupPoints(mesh: SkeletonMeshInput, indices: number[]): Vec3[] {
  return indices.map((index) => {
    const offset = index * 3;
    return vec(mesh.positions[offset], mesh.positions[offset + 1], mesh.positions[offset + 2]);
  });
}

/**
 * 分析模型几何：包围盒、主方向、部件分割与生物/机械候选锚点。
 * 所有锚点都带有来源标记，供后续语义冲突检测使用。
 */
export function analyzeGeometry(
  meshes: SkeletonMeshInput[],
  sampleLimit = DEFAULT_SAMPLE_LIMIT,
): GeometryAnalysis {
  const { groups, totalVertices } = collectGroups(meshes);
  const step = Math.max(1, Math.ceil(totalVertices / Math.max(1, sampleLimit)));
  const sampled: Vec3[] = [];
  const allPoints: Vec3[] = [];

  for (const group of groups) {
    const mesh = meshes[group.meshIndex];
    for (let i = 0; i < group.indices.length; i += step) {
      const offset = group.indices[i] * 3;
      sampled.push(vec(mesh.positions[offset], mesh.positions[offset + 1], mesh.positions[offset + 2]));
    }
  }
  for (const mesh of meshes) {
    for (let index = 0; index < mesh.positions.length; index += 3) {
      allPoints.push(vec(mesh.positions[index], mesh.positions[index + 1], mesh.positions[index + 2]));
    }
  }

  const boundingBox = bboxOf(allPoints);
  const directions = principalDirections(sampled.length ? sampled : allPoints);

  const parts: GeometryPart[] = groups.map((group, index) => {
    const mesh = meshes[group.meshIndex];
    const points = groupPoints(mesh, group.indices);
    const box = bboxOf(points);
    const kind = partKindFromName(group.name ?? mesh.name);
    return {
      id: `part-${index}`,
      name: group.name ?? mesh.name,
      kind,
      centroid: box.center,
      boundingBox: box,
      source: kind === "unknown" ? "geometry" : "semantic",
    };
  });

  const { biological, mechanical, sources } = inferAnchors(parts, boundingBox);
  return {
    boundingBox,
    principalDirections: directions,
    parts,
    biological,
    mechanical,
    sampledVertices: sampled.length,
    totalVertices,
    sampleRate: totalVertices ? sampled.length / totalVertices : 0,
    sources,
  };
}

/** 根据语义部件或几何相对位置推断生物/机械锚点。 */
function inferAnchors(
  parts: GeometryPart[],
  box: BoundingBox,
): {
  biological: GeometryAnalysis["biological"];
  mechanical: GeometryAnalysis["mechanical"];
  sources: GeometryAnalysis["sources"];
} {
  const biological: GeometryAnalysis["biological"] = {};
  const mechanical: GeometryAnalysis["mechanical"] = { links: [], axes: [] };
  const sources: GeometryAnalysis["sources"] = {};
  const center = box.center;
  const size = box.size;

  const semanticHead = parts.find((part) => part.kind === "head");
  const semanticTorso = parts.find((part) => part.kind === "torso");
  const semanticArms = parts.filter((part) => part.kind === "arm");
  const semanticLegs = parts.filter((part) => part.kind === "leg");

  if (semanticHead) {
    biological.head = semanticHead.centroid;
    sources.head = "semantic";
  } else {
    biological.head = vec(center[0], box.max[1] - size[1] * 0.08, center[2]);
    sources.head = "geometry";
  }
  if (semanticTorso) {
    biological.torso = semanticTorso.centroid;
    sources.torso = "semantic";
  } else {
    biological.torso = vec(center[0], center[1], center[2]);
    sources.torso = "geometry";
  }

  const sideOf = (part: GeometryPart): "left" | "right" => {
    const name = (part.name ?? "").toLowerCase();
    if (/left|左/.test(name)) return "left";
    if (/right|右/.test(name)) return "right";
    return part.centroid[0] <= center[0] ? "left" : "right";
  };
  const armCandidates = semanticArms.length
    ? semanticArms
    : parts.filter((part) => part.kind === "unknown").slice(0, 2);
  for (const part of armCandidates) {
    const side = sideOf(part);
    biological[side === "left" ? "leftArm" : "rightArm"] = part.centroid;
    sources[side === "left" ? "leftArm" : "rightArm"] = part.source;
  }
  if (!biological.leftArm) {
    biological.leftArm = vec(center[0] - size[0] * 0.35, center[1] + size[1] * 0.1, center[2]);
    sources.leftArm = "geometry";
  }
  if (!biological.rightArm) {
    biological.rightArm = vec(center[0] + size[0] * 0.35, center[1] + size[1] * 0.1, center[2]);
    sources.rightArm = "geometry";
  }

  const legCandidates = semanticLegs.length
    ? semanticLegs
    : parts.filter((part) => part.kind === "unknown").slice(2, 4);
  for (const part of legCandidates) {
    const side = sideOf(part);
    biological[side === "left" ? "leftLeg" : "rightLeg"] = part.centroid;
    sources[side === "left" ? "leftLeg" : "rightLeg"] = part.source;
  }
  if (!biological.leftLeg) {
    biological.leftLeg = vec(center[0] - size[0] * 0.2, box.min[1] + size[1] * 0.25, center[2]);
    sources.leftLeg = "geometry";
  }
  if (!biological.rightLeg) {
    biological.rightLeg = vec(center[0] + size[0] * 0.2, box.min[1] + size[1] * 0.25, center[2]);
    sources.rightLeg = "geometry";
  }

  const linkParts = parts.filter((part) => part.kind === "link");
  const axisParts = parts.filter((part) => part.kind === "axis");
  mechanical.links = (linkParts.length ? linkParts : parts).map((part) => part.centroid);
  mechanical.axes = axisParts.length
    ? axisParts.map((part) => part.centroid)
    : mechanical.links.slice(1).map((point, index) =>
        scale(add(point, mechanical.links[index]), 0.5),
      );
  mechanical.links.forEach((_, index) => {
    sources[`link-${index}`] = linkParts.length ? "semantic" : "geometry";
  });
  mechanical.axes.forEach((_, index) => {
    sources[`axis-${index}`] = axisParts.length ? "semantic" : "geometry";
  });

  return { biological, mechanical, sources };
}

import type {
  BindPose,
  BoneBindPose,
  SkeletonMeshInput,
  SkeletonTree,
  Vec3,
  VertexWeights,
  WeightAdapter,
  WeightAdapterInput,
  WeightData,
  WeightReport,
  WeightStrategy,
} from "./types";

export interface AiWeightPredictInput {
  meshes: SkeletonMeshInput[];
  bindPose: BindPose;
  tree: SkeletonTree;
}

export interface WeightAdapterOptions {
  /** AI 权重预测函数，返回与顶点顺序一致的逐骨骼原始权重。 */
  predictor?: (input: AiWeightPredictInput) => Promise<number[][]>;
  /** 自动权重的邻域平滑轮数。 */
  smoothingIterations?: number;
}

interface Segment {
  start: Vec3;
  end: Vec3;
}

function worldPosition(bone: BoneBindPose): Vec3 {
  return [bone.worldMatrix[12], bone.worldMatrix[13], bone.worldMatrix[14]];
}

function distanceToSegment(point: Vec3, start: Vec3, end: Vec3): number {
  const dx = end[0] - start[0];
  const dy = end[1] - start[1];
  const dz = end[2] - start[2];
  const lengthSq = dx * dx + dy * dy + dz * dz;
  if (lengthSq < 1e-12) return Math.hypot(point[0] - start[0], point[1] - start[1], point[2] - start[2]);
  const t = Math.max(0, Math.min(1, (
    (point[0] - start[0]) * dx + (point[1] - start[1]) * dy + (point[2] - start[2]) * dz
  ) / lengthSq));
  return Math.hypot(point[0] - (start[0] + dx * t), point[1] - (start[1] + dy * t), point[2] - (start[2] + dz * t));
}

/** 用父子关系把每个骨骼表示为线段；分支骨骼保留多个子线段。 */
function boneSegments(bindPose: BindPose, tree: SkeletonTree): Segment[][] {
  const children = new Map<string, string[]>();
  tree.bones.forEach((bone) => {
    if (!bone.parentId) return;
    const list = children.get(bone.parentId) ?? [];
    list.push(bone.id);
    children.set(bone.parentId, list);
  });
  const positions = bindPose.bones.map(worldPosition);
  const heights = positions.map((point) => point[1]);
  const height = Math.max(...heights) - Math.min(...heights) || 1;
  return bindPose.bones.map((bone, index) => {
    const childIds = children.get(bone.id) ?? [];
    const childSegments = childIds
      .map((childId) => bindPose.bones.findIndex((item) => item.id === childId))
      .filter((childIndex) => childIndex >= 0)
      .map((childIndex) => ({ start: positions[index], end: positions[childIndex] }));
    if (childSegments.length) return childSegments;
    return [{
      start: positions[index],
      end: [positions[index][0], positions[index][1] + height * 0.25, positions[index][2]],
    }];
  });
}

function distanceToBone(point: Vec3, segments: Segment[]): number {
  let best = Infinity;
  for (const segment of segments) {
    best = Math.min(best, distanceToSegment(point, segment.start, segment.end));
  }
  return best;
}

/** top-4、阈值剔除、重新归一与最近骨骼回退。 */
function postprocessVertex(
  raw: number[],
  fallbackIndex: number,
  threshold: number,
): { data: VertexWeights; trimmed: number; fallback: boolean } {
  const entries = raw
    .map((weight, index) => ({ index, weight }))
    .filter((entry) => Number.isFinite(entry.weight) && entry.weight > 0)
    .sort((a, b) => b.weight - a.weight);

  if (!entries.length) {
    return {
      data: { indices: [fallbackIndex, 0, 0, 0], weights: [1, 0, 0, 0], count: 1 },
      trimmed: 0,
      fallback: true,
    };
  }

  const top = entries.slice(0, 4);
  const total = top.reduce((sum, entry) => sum + entry.weight, 0);
  const normalized = top.map((entry) => ({ index: entry.index, weight: entry.weight / total }));
  const kept = normalized.filter((entry) => entry.weight >= threshold);
  const final = kept.length ? kept : [normalized[0]];
  const finalTotal = final.reduce((sum, entry) => sum + entry.weight, 0);
  const indices: [number, number, number, number] = [0, 0, 0, 0];
  const weights: [number, number, number, number] = [0, 0, 0, 0];
  final.forEach((entry, slot) => {
    indices[slot] = entry.index;
    weights[slot] = entry.weight / finalTotal;
  });
  return {
    data: { indices, weights, count: final.length },
    trimmed: normalized.length - final.length,
    fallback: false,
  };
}

function vertexAt(mesh: SkeletonMeshInput, index: number): Vec3 {
  const offset = index * 3;
  return [mesh.positions[offset], mesh.positions[offset + 1], mesh.positions[offset + 2]];
}

function nearestBoneIndex(point: Vec3, segments: Segment[][]): number {
  let best = 0;
  let bestDistance = Infinity;
  segments.forEach((boneSegments, index) => {
    const distance = distanceToBone(point, boneSegments);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = index;
    }
  });
  return best;
}

/** 统一后处理所有顶点的原始权重。 */
function finalizeWeights(
  rawWeights: number[][],
  meshes: SkeletonMeshInput[],
  segments: Segment[][],
  threshold: number,
): WeightData {
  const vertices: VertexWeights[] = [];
  let fallbackCount = 0;
  let trimmedCount = 0;
  let offset = 0;
  meshes.forEach((mesh) => {
    const count = Math.floor(mesh.positions.length / 3);
    for (let local = 0; local < count; local++) {
      const point = vertexAt(mesh, local);
      const result = postprocessVertex(rawWeights[offset + local], nearestBoneIndex(point, segments), threshold);
      vertices.push(result.data);
      if (result.fallback) fallbackCount++;
      trimmedCount += result.trimmed;
    }
    offset += count;
  });
  return { vertices, threshold, fallbackCount, trimmedCount };
}

/** 几何距离法：距离骨骼线段越近权重越高，适合机械刚体部件。 */
export class DistanceWeightAdapter implements WeightAdapter {
  readonly strategy: WeightStrategy = "distance";

  async compute(input: WeightAdapterInput): Promise<WeightData> {
    const segments = boneSegments(input.bindPose, input.tree);
    const heights = segments.map((bone) => bone[0]?.start[1] ?? 0);
    const scale = Math.max(...heights) - Math.min(...heights) || 1;
    const epsilon = Math.max(scale * 0.01, 1e-4);
    const rawWeights: number[][] = [];
    for (const mesh of input.meshes) {
      const count = Math.floor(mesh.positions.length / 3);
      for (let index = 0; index < count; index++) {
        const point = vertexAt(mesh, index);
        rawWeights.push(segments.map((bone) => 1 / Math.pow(distanceToBone(point, bone) + epsilon, 2)));
      }
    }
    return finalizeWeights(rawWeights, input.meshes, segments, input.threshold);
  }
}

/** 自动权重法：在距离权重基础上做邻域平滑，模拟热图/拉普拉斯过渡。 */
export class AutoWeightAdapter implements WeightAdapter {
  constructor(
    readonly strategy: Extract<WeightStrategy, "heat" | "laplacian">,
    private readonly iterations = 2,
  ) {}

  async compute(input: WeightAdapterInput): Promise<WeightData> {
    const base = await new DistanceWeightAdapter().compute(input);
    const segments = boneSegments(input.bindPose, input.tree);
    const rawWeights = base.vertices.map((vertex) => {
      const row = new Array<number>(segments.length).fill(0);
      for (let slot = 0; slot < vertex.count; slot++) row[vertex.indices[slot]] = vertex.weights[slot];
      return row;
    });

    let offset = 0;
    for (const mesh of input.meshes) {
      const count = Math.floor(mesh.positions.length / 3);
      const adjacency = buildAdjacency(mesh, count);
      for (let iteration = 0; iteration < this.iterations; iteration++) {
        const next = rawWeights.map((row) => [...row]);
        for (let local = 0; local < count; local++) {
          const neighbors = adjacency[local];
          if (!neighbors.length) continue;
          neighbors.forEach((neighbor) => {
            rawWeights[offset + local].forEach((_, boneIndex) => {
              next[offset + local][boneIndex] += rawWeights[offset + neighbor][boneIndex];
            });
          });
          const divisor = neighbors.length + 1;
          for (let boneIndex = 0; boneIndex < next[offset + local].length; boneIndex++) {
            next[offset + local][boneIndex] /= divisor;
          }
        }
        for (let local = 0; local < count; local++) rawWeights[offset + local] = next[offset + local];
      }
      offset += count;
    }
    return finalizeWeights(rawWeights, input.meshes, segments, input.threshold);
  }
}

/** AI 权重法：由外部预测器提供原始权重，统一走同一后处理。 */
export class AiWeightAdapter implements WeightAdapter {
  readonly strategy: WeightStrategy = "ai";

  constructor(private readonly predictor: (input: AiWeightPredictInput) => Promise<number[][]>) {}

  async compute(input: WeightAdapterInput): Promise<WeightData> {
    const rawWeights = await this.predictor({
      meshes: input.meshes,
      bindPose: input.bindPose,
      tree: input.tree,
    });
    const segments = boneSegments(input.bindPose, input.tree);
    return finalizeWeights(rawWeights, input.meshes, segments, input.threshold);
  }
}

function buildAdjacency(mesh: SkeletonMeshInput, count: number): number[][] {
  const adjacency = Array.from({ length: count }, () => [] as number[]);
  if (mesh.indices) {
    for (let i = 0; i + 2 < mesh.indices.length; i += 3) {
      const [a, b, c] = [mesh.indices[i], mesh.indices[i + 1], mesh.indices[i + 2]];
      adjacency[a]?.push(b, c);
      adjacency[b]?.push(a, c);
      adjacency[c]?.push(a, b);
    }
  } else {
    for (let i = 1; i < count - 1; i++) adjacency[i].push(i - 1, i + 1);
  }
  return adjacency;
}

export function createWeightAdapter(
  strategy: WeightStrategy,
  options: WeightAdapterOptions = {},
): WeightAdapter {
  if (strategy === "distance") return new DistanceWeightAdapter();
  if (strategy === "heat" || strategy === "laplacian") return new AutoWeightAdapter(strategy, options.smoothingIterations);
  if (!options.predictor) throw new Error("AI 权重策略需要提供 predictor");
  return new AiWeightAdapter(options.predictor);
}

/** 汇总权重报告，标记未使用骨骼并暴露剔除/回退统计。 */
export function buildWeightReport(
  data: WeightData,
  tree: SkeletonTree,
  strategy: WeightStrategy,
): WeightReport {
  const influencesPerBone: Record<string, number> = {};
  const sums: Record<string, number> = {};
  const mins: Record<string, number> = {};
  const maxes: Record<string, number> = {};
  tree.bones.forEach((bone) => {
    influencesPerBone[bone.id] = 0;
    sums[bone.id] = 0;
    mins[bone.id] = Infinity;
    maxes[bone.id] = 0;
  });

  data.vertices.forEach((vertex) => {
    for (let slot = 0; slot < vertex.count; slot++) {
      const id = tree.bones[vertex.indices[slot]]?.id;
      if (!id) continue;
      const weight = vertex.weights[slot];
      influencesPerBone[id]++;
      sums[id] += weight;
      mins[id] = Math.min(mins[id], weight);
      maxes[id] = Math.max(maxes[id], weight);
    }
  });

  const distribution: WeightReport["distribution"] = {};
  const unusedBones: string[] = [];
  tree.bones.forEach((bone) => {
    if (!influencesPerBone[bone.id]) unusedBones.push(bone.id);
    distribution[bone.id] = {
      min: Number.isFinite(mins[bone.id]) ? mins[bone.id] : 0,
      max: maxes[bone.id],
      average: influencesPerBone[bone.id] ? sums[bone.id] / influencesPerBone[bone.id] : 0,
    };
  });

  const warnings: string[] = [];
  if (unusedBones.length) warnings.push(`未使用骨骼：${unusedBones.join("、")}`);
  if (data.fallbackCount) warnings.push(`${data.fallbackCount} 个顶点回退到最近骨骼`);
  return {
    strategy,
    influencesPerBone,
    distribution,
    trimmed: data.trimmedCount,
    fallbacks: data.fallbackCount,
    unusedBones,
    warnings,
  };
}

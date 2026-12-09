import { performance } from "node:perf_hooks";
import {
  anchorForRole,
  analyzeGeometry,
  buildSkeletonFromDescription,
  identityMatrix,
  invertMatrix,
} from "../src/skeleton/index.ts";

const VERTEX_COUNT = 100_000;
const RUNS = 5;
const TARGET_P95_MS = 10_000;
const TARGET_PEAK_MB = 512;

const groupNames = ["head", "torso", "leftArm", "rightArm", "leftLeg", "rightLeg"];
const positions = new Float32Array(VERTEX_COUNT * 3);
const groups = groupNames.map((name) => ({ name, indices: [] }));

for (let index = 0; index < VERTEX_COUNT; index++) {
  const group = index % groupNames.length;
  const t = index / VERTEX_COUNT;
  positions[index * 3] = (group - 2.5) * 0.4 + Math.sin(t * 40) * 0.05;
  positions[index * 3 + 1] = 3 - group * 0.8 + Math.cos(t * 30) * 0.1;
  positions[index * 3 + 2] = Math.sin(t * 20) * 0.3;
  groups[group].indices.push(index);
}

const request = {
  description: "人形",
  meshes: [{ name: "benchmark-humanoid", positions, groups }],
  strategy: "distance",
  outputFormat: "glb",
};

const durations = [];
let peakMemoryMb = 0;

for (let run = 0; run < RUNS; run++) {
  const start = performance.now();
  const result = await buildSkeletonFromDescription(request);
  durations.push(performance.now() - start);
  peakMemoryMb = Math.max(peakMemoryMb, process.memoryUsage().rss / 1024 / 1024);
  if (!result.report.validation.passed) throw new Error("基准运行产物未通过校验");
}

const geometry = analyzeGeometry(request.meshes);
const headAnchor = anchorForRole("head", "head", 0, geometry);
const headWorld = identityMatrix();
headWorld[12] = headAnchor[0];
headWorld[13] = headAnchor[1];
headWorld[14] = headAnchor[2];
const existingSkeleton = {
  nodes: [],
  bones: [{
    id: "head",
    role: "head",
    parentId: null,
    nodeIndex: 0,
    localTranslation: headAnchor,
    localRotation: [0, 0, 0, 1],
    localScale: [1, 1, 1],
    worldMatrix: headWorld,
    inverseBindMatrix: invertMatrix(headWorld),
  }],
};
const completionStart = performance.now();
const completionResult = await buildSkeletonFromDescription({
  ...request,
  description: "猫，补全四肢和尾巴",
  existingSkeleton,
  preserveNodeIndices: false,
});
const completionMs = performance.now() - completionStart;
peakMemoryMb = Math.max(peakMemoryMb, process.memoryUsage().rss / 1024 / 1024);
if (!completionResult.report.validation.passed) throw new Error("补全基准产物未通过校验");

durations.sort((a, b) => a - b);
const p95 = durations[Math.min(durations.length - 1, Math.ceil(durations.length * 0.95) - 1)];
const metrics = {
  vertices: VERTEX_COUNT,
  groups: groupNames.length,
  runs: RUNS,
  p95Ms: Number(p95.toFixed(1)),
  peakMemoryMb: Number(peakMemoryMb.toFixed(1)),
  completionMs: Number(completionMs.toFixed(1)),
  completionTimings: completionResult.report.completion?.timings ?? {},
};
console.log(JSON.stringify(metrics));
console.log(
  p95 <= TARGET_P95_MS && peakMemoryMb <= TARGET_PEAK_MB
    ? "性能目标达标"
    : `性能目标未达标：p95 目标 ${TARGET_P95_MS}ms，内存目标 ${TARGET_PEAK_MB}MB`,
);

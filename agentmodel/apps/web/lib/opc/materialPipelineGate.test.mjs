import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  isMaterialPipelineComplete,
  isPrematureAutoArtifactSync,
  MIN_DELIVERABLE_GLB_BYTES,
} from "./materialPipelineGate.ts";

function assert(cond, msg) {
  if (!cond) throw new Error(msg || "assert failed");
}

const root = fs.mkdtempSync(path.join(os.tmpdir(), "mat-gate-"));
fs.mkdirSync(path.join(root, "reviews"), { recursive: true });
fs.mkdirSync(path.join(root, "exports"), { recursive: true });

// Root pipeline with empty todos must NOT count as complete.
fs.writeFileSync(
  path.join(root, "pipeline-status.json"),
  JSON.stringify({
    currentPass: "blockout",
    gateFailed: false,
    nextPass: null,
  }),
);
assert(
  isMaterialPipelineComplete(root) === false,
  "no material review → incomplete",
);

fs.writeFileSync(
  path.join(root, "reviews", "stage-review-material.json"),
  JSON.stringify({
    pass: true,
    reviewedAt: "2026-11-15T02:01:34.442Z",
  }),
);
assert(
  isMaterialPipelineComplete(root) === false,
  "material pass but missing glb → incomplete",
);

fs.writeFileSync(path.join(root, "exports", "model.glb"), Buffer.alloc(132));
assert(
  isMaterialPipelineComplete(root) === false,
  "stub glb → incomplete",
);

fs.writeFileSync(
  path.join(root, "exports", "model.glb"),
  Buffer.alloc(MIN_DELIVERABLE_GLB_BYTES + 100),
);
assert(
  isMaterialPipelineComplete(root) === true,
  "material pass + real glb → complete",
);

const del = path.join(root, "exports", "c1.glb");
fs.writeFileSync(del, Buffer.alloc(132));
assert(
  isPrematureAutoArtifactSync({
    autoArtifactsSyncedAt: "2026-11-15T01:41:48.423Z",
    caseRoot: root,
    deliverableGlbPath: del,
  }) === true,
  "material after sync → premature",
);

assert(
  isPrematureAutoArtifactSync({
    autoArtifactsSyncedAt: "2026-11-15T02:05:00.000Z",
    caseRoot: root,
    deliverableGlbPath: path.join(root, "exports", "model.glb"),
  }) === false,
  "sync after material with real glb → not premature",
);

console.log("PASS materialPipelineGate tests");
fs.rmSync(root, { recursive: true, force: true });

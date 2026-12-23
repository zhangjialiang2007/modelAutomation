import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { build } from 'esbuild';
import * as THREE from 'three';

const require = createRequire(import.meta.url);
const result = await build({
  entryPoints: [fileURLToPath(new URL('../src/animation.ts', import.meta.url))],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  external: ['three'],
  write: false,
});
const compiled = { exports: {} };
new Function('require', 'module', 'exports', result.outputFiles[0].text)(require, compiled, compiled.exports);
const { createGeneratedClip, parsePrompt } = compiled.exports;

function fixture(direct, rotated, helpers = false) {
  const root = new THREE.Group();
  root.rotation.set(0.2, -0.4, 0.1);
  root.scale.setScalar(0.02);
  const torso = new THREE.Bone();
  torso.name = 'Spine';
  torso.rotation.set(0.15, -0.25, 0.3);
  root.add(torso);
  const upper = new THREE.Bone();
  upper.name = 'LeftArm';
  upper.position.set(1, 2, 0);
  if (rotated) upper.rotation.set(0.4, -0.6, 0.7);
  (direct ? root : torso).add(upper);
  const forearm = new THREE.Bone();
  forearm.name = 'LeftForeArm';
  forearm.position.set(1, 0, 0);
  forearm.rotation.set(0.25, 0.35, -0.5);
  if (helpers) {
    const branch = new THREE.Bone();
    branch.name = 'LeftArmTwist';
    branch.position.set(0, 0, 0.3);
    upper.add(branch);
    const intermediate = new THREE.Bone();
    intermediate.name = 'LeftArmHelper';
    intermediate.rotation.set(0.1, -0.2, 0.3);
    upper.add(intermediate);
    intermediate.add(forearm);
    const wristBranch = new THREE.Bone();
    wristBranch.name = 'LeftForeArmTwist';
    wristBranch.position.set(0, 0.2, 0);
    forearm.add(wristBranch);
  } else {
    upper.add(forearm);
  }
  const hand = new THREE.Bone();
  hand.name = 'LeftHand';
  hand.position.set(0.8, 0, 0);
  forearm.add(hand);
  root.updateMatrixWorld(true);
  const bones = [];
  root.traverse((object) => { if (object.isBone) bones.push(object); });
  const boneRest = new Map(bones.map((bone) => [bone.uuid, {
    position: bone.position.toArray(),
    quaternion: bone.quaternion.toArray(),
    scale: bone.scale.toArray(),
  }]));
  return { root, upper, forearm, hand, context: {
    root, bones, boneRest, nodeObjects: [],
    skinnedBoneIds: new Set(bones.map((bone) => bone.uuid)),
    initialPosition: root.position.clone(), initialQuaternion: root.quaternion.clone(),
  } };
}

let samples = 0;
for (const direct of [false, true]) {
  for (const rotated of [false, true]) {
    for (const variant of ['待机', '行走', '跑步', '挥手'].flatMap((prompt) => [
      { prompt, helpers: false }, { prompt, helpers: true },
    ])) {
      const { prompt, helpers } = variant;
      const { root, upper, forearm, hand, context } = fixture(direct, rotated, helpers);
      const plan = parsePrompt(prompt);
      const clip = createGeneratedClip(plan, context);
      assert.ok(clip, prompt);
      assert.equal(new Set(clip.tracks.map((track) => track.name)).size, clip.tracks.length);
      const mixer = new THREE.AnimationMixer(root);
      mixer.clipAction(clip).play();
      // 包括关键帧之间的采样，验证插值后肘部也不会意外折弯。
      for (let i = 0; i <= 64; i += 1) {
        mixer.setTime(plan.duration * i / 64);
        root.updateMatrixWorld(true);
        const shoulder = upper.getWorldPosition(new THREE.Vector3());
        const elbow = forearm.getWorldPosition(new THREE.Vector3());
        const wrist = hand.getWorldPosition(new THREE.Vector3());
        const a = elbow.clone().sub(shoulder).normalize();
        const b = wrist.sub(elbow).normalize();
        assert.ok(a.dot(b) > 1 - 1e-6, `${prompt}: direct=${direct}, rotated=${rotated}, sample=${i}, dot=${a.dot(b)}`);
        if (prompt === '待机') {
          const down = new THREE.Vector3(0, -1, 0).applyQuaternion(root.getWorldQuaternion(new THREE.Quaternion()));
          assert.ok(a.dot(down) > 1 - 1e-6, '站立时上臂必须竖直向下');
        }
        for (const bone of context.bones) assert.ok(Math.abs(bone.quaternion.length() - 1) < 1e-6);
        samples += 1;
      }
      mixer.stopAllAction();
      mixer.uncacheRoot(root);
    }
  }
}
const { context } = fixture(false, true);
const plan = parsePrompt('行走');
for (let i = 0; i < 100; i += 1) createGeneratedClip(plan, context);
const start = performance.now();
for (let i = 0; i < 1000; i += 1) createGeneratedClip(plan, context);
console.log(`通过 32 种动作/骨架组合，共 ${samples} 个姿态采样。`);
console.log(`生成 1000 条动画耗时 ${(performance.now() - start).toFixed(2)} ms（4 骨骼测试骨架）。`);

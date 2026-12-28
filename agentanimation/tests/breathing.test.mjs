import assert from 'node:assert/strict';
import { build } from 'esbuild';
import * as T from 'three';
import { BVHLoader } from 'three/addons/loaders/BVHLoader.js';

// 与加载器共享同一个 Three.js 实例，避免 ESM/CJS 的 Bone 类型互不相认。
const result = await build({entryPoints:['src/retarget.ts'], bundle:true, platform:'node', format:'cjs', external:['three'], write:false});
const mod = {exports:{}};
new Function('require','module','exports',result.outputFiles[0].text)(()=>T,mod,mod.exports);
const {library,identify,breathing}=mod.exports;
const target=library()[0].source;
const names=[];
function hierarchy(bone, depth=0) {
  const name=bone.name.replace('UpperArm','Arm').replace('Thigh','UpLeg').replace('Clavicle','Shoulder');
  names.push(name);
  return [(depth?'JOINT ':'ROOT ')+name,'{','OFFSET '+bone.position.toArray().join(' '),
    'CHANNELS '+(depth?'3 ':'6 Xposition Yposition Zposition ')+'Zrotation Xrotation Yrotation',
    ...bone.children.map(child=>hierarchy(child,depth+1)),'}'].join('\n');
}
const header=hierarchy(target.root.children[0]);
const rows=Array.from({length:240},(_,i)=>{
  const angles={leftArm:'-95 0 6',rightArm:'95 0 -6',leftForearm:'-8 0 0',rightForearm:'-8 0 0',spine:`0 ${Math.sin(i*Math.PI/60)} 0`};
  return '0 0 0 '+names.map(n=>angles[n]??'0 0 0').join(' ');
});
const parsed=new BVHLoader().parse(['HIERARCHY',header,'MOTION','Frames: 240','Frame Time: 0.033333',...rows].join('\n'));
const source=identify(parsed.skeleton.bones[0]);
console.time('240 帧呼吸分层');
const {clip,idle,breath}=breathing({source,clip:parsed.clip,label:'breath',tags:['bvh']},target);
console.timeEnd('240 帧呼吸分层');
assert.deepEqual(clip.tracks.map(t=>t.times.length),[1,1,240]);
for(const side of ['left','right']) {
  assert(clip.tracks.some(t=>t.name===target.map.get(side+'UpperArm').uuid+'.quaternion'));
}
const mixer=new T.AnimationMixer(target.root);
const pos=k=>target.map.get(k).getWorldPosition(new T.Vector3());
assert.equal(breath.blendMode,T.AdditiveAnimationBlendMode);
assert.deepEqual(breath.tracks.map(t=>t.name),[target.map.get('spine').uuid+'.quaternion']);
assert.equal(idle.tracks.length,2);
mixer.clipAction(breath).play();mixer.update(1);
assert(Math.abs(pos('leftHand').y-pos('leftUpperArm').y)<1e-6);
assert(target.map.get('spine').rotation.x>.01);
mixer.stopAllAction();
mixer.clipAction(idle).play();mixer.update(1);
assert(pos('leftForearm').y<pos('leftUpperArm').y-.28);
assert(Math.abs(target.map.get('spine').rotation.x)<1e-7);
mixer.clipAction(breath).play();
for(const time of [0,1,3,5,7]) {
  mixer.setTime(time);
  if(time)assert(Math.abs(target.map.get('spine').rotation.x)>.01);
  for(const side of ['left','right']) {
    const arm=pos(side+'Forearm').sub(pos(side+'UpperArm')).normalize();
    const forearm=pos(side+'Hand').sub(pos(side+'Forearm')).normalize();
    assert(arm.y<-.98 && arm.dot(forearm)>.999);
  }
}
mixer.stopAllAction();
assert(Math.abs(pos('leftHand').y-pos('leftUpperArm').y)<1e-6);
assert.throws(()=>breathing(library()[1],target),/较大动作/);

// 非零绑定角：前臂不应被强制拉直，肩部旋转必须带动肘和腕。
const elbow=target.map.get('leftForearm');
elbow.rotation.z=.12;
const rest=elbow.quaternion.clone();
target.map.get('leftClavicle').rotation.x=.4;
const bent=breathing({source,clip:parsed.clip,label:'breath',tags:['bvh']},target);
mixer.clipAction(bent.clip).play();
mixer.update(1);
assert(elbow.quaternion.equals(rest));
assert(pos('leftForearm').y < pos('leftUpperArm').y-.28);
assert(pos('leftHand').y < pos('leftForearm').y-.24);
mixer.stopAllAction();

// 复现截图：内侧肩点距中线 61，外侧点 127，下一段长 92。
for(const side of ['left','right']){
  const sign=side==='left'?1:-1;
  const shoulder=target.map.get(side+'Clavicle');
  shoulder.quaternion.identity();shoulder.position.x=sign*.183;
  target.map.get(side+'UpperArm').position.set(sign*.198,-.03,0);
  target.map.get(side+'Forearm').position.x=sign*.276;
}
const motion={source,clip:parsed.clip,label:'breath',tags:['bvh']};
const short=breathing(motion,target,'shortOuter');
const sides=['left','right'];
const span=s=>pos(s+'UpperArm').distanceTo(pos(s+'Clavicle'));
const original=sides.map(span);
for(const layer of [short.idle,short.clip]){
  mixer.clipAction(layer).play();mixer.update(0);
  sides.forEach((s,i)=>{
    assert(Math.abs(span(s)-original[i]/3)<1e-6);
    assert(pos(s+'UpperArm').y-pos(s+'Forearm').y>.26);
    assert(short.pivots[i]===target.map.get(s+'UpperArm'));
  });
  mixer.stopAllAction();
  sides.forEach((s,i)=>assert(Math.abs(span(s)-original[i])<1e-6));
}
const shifted=breathing(motion,target);
for(const layer of [shifted.idle,shifted.clip]){
  mixer.clipAction(layer).play();mixer.update(0);
  for(const side of ['left','right']){
    const shoulder=pos(side+'Clavicle'), joint=pos(side+'UpperArm');
    assert(shoulder.y-joint.y>.19);
    assert(Math.abs(joint.x-shoulder.x)<.03);
    assert(joint.y-pos(side+'Forearm').y>.26);
  }
  mixer.stopAllAction();
}
assert.equal(breathing(motion,target,'outer').idle.tracks[0].name,target.map.get('leftUpperArm').uuid+'.quaternion');

const geom=new T.BufferGeometry();
const points=sides.map(s=>pos(s+'Clavicle').lerp(pos(s+'UpperArm'),.6));
geom.setAttribute('position',new T.Float32BufferAttribute(points.flatMap(p=>p.toArray()),3));
geom.setAttribute('skinIndex',new T.Uint16BufferAttribute([0,1,0,0,2,3,0,0],4));
geom.setAttribute('skinWeight',new T.Float32BufferAttribute([.5,.5,0,0,.5,.5,0,0],4));
const mesh=new T.SkinnedMesh(geom,new T.MeshBasicMaterial());target.root.add(mesh);
const skin=new T.Skeleton(sides.flatMap(s=>[target.map.get(s+'Clavicle'),target.map.get(s+'UpperArm')]));
mesh.bind(skin);
const patch=mod.exports.prepareShoulders(target);
assert.deepEqual(patch.counts,[1,1]);
for(let i=0;i<2;i++){
  assert(mesh.getVertexPosition(i,new T.Vector3()).distanceTo(points[i])<1e-6);
  const w=new T.Vector4().fromBufferAttribute(mesh.geometry.attributes.skinWeight,i);
  assert(w.w>.79 && Math.abs(w.x+w.y+w.z+w.w-1)<1e-6);
}
const dual=breathing(motion,target,'outer',{helpers:patch.helpers,share:.25});
assert.equal(dual.idle.tracks.length,4);
mixer.clipAction(dual.clip).play();mixer.update(0);
for(const [i,s] of sides.entries()){
  assert(patch.helpers[i].quaternion.angleTo(new T.Quaternion())>.3);
  assert(pos(s+'UpperArm').y-pos(s+'Forearm').y>.26);
}
mixer.stopAllAction();patch.restore();
assert(mesh.geometry===geom && mesh.skeleton===skin);
sides.forEach((s,i)=>assert(Math.abs(span(s)-original[i])<1e-6));

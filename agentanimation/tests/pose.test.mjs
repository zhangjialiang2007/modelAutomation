import assert from 'node:assert/strict';
import {buildSync} from 'esbuild';
import * as T from 'three';
function load(file){
  const mod={exports:{}};
  const bundle=buildSync({entryPoints:['src/'+file+'.ts'],bundle:true,platform:'node',external:['three'],write:false});
  new Function('require','module','exports',bundle.outputFiles[0].text)(()=>T,mod,mod.exports);
  return mod.exports;
}
const {relax,solveLimb}=load('poseEditor');
const {library,breathing}=load('retarget');
const rig=library()[0].source,source=library()[0].source;
const pos=b=>b.getWorldPosition(new T.Vector3());
const rest=rig.bones.map(b=>b.quaternion.clone()),offsets=rig.bones.map(b=>b.position.clone());
relax(rig);
for(const parts of [['UpperArm','Forearm','Hand'],['Thigh','Calf','Foot']]){
  const [a,b,c]=parts.map(k=>rig.map.get('left'+k));
  const goal=pos(a).add(new T.Vector3(.1,-.38,.13));
  solveLimb(a,b,c,goal,new T.Vector3(0,0,-1));
  assert(pos(c).distanceTo(goal)<1e-6);
}
rig.map.get('spine').rotation.y=.25;
const pose=new Map(rig.bones.map((b,i)=>{assert(b.position.equals(offsets[i]));const q=b.quaternion.clone();b.quaternion.copy(rest[i]);return [b,q];}));
const tracks=['spine','leftClavicle','leftUpperArm'].map(k=>new T.QuaternionKeyframeTrack(source.map.get(k).name+'.quaternion',[0,1],[0,0,0,1,Math.sin(.05),0,0,Math.cos(.05)]));
const layers=breathing({source,label:'test',clip:new T.AnimationClip('test',1,tracks)},rig,'outer',undefined,{pose,amount:.4,clavicles:false});
assert.equal(layers.breath.tracks.length,1);assert.equal(layers.clip.tracks.length,pose.size);
const mixer=new T.AnimationMixer(rig.root);
mixer.clipAction(layers.idle).play();mixer.clipAction(layers.breath).play();mixer.update(.5);
const preview=rig.bones.map(b=>b.quaternion.clone().normalize());
assert(Math.abs(rig.map.get('spine').quaternion.clone().normalize().angleTo(pose.get(rig.map.get('spine')))-.02)<1e-5);
for(const [b,q] of pose)if(b!==rig.map.get('spine'))assert(b.quaternion.clone().normalize().angleTo(q)<1e-5);
mixer.stopAllAction();mixer.clipAction(layers.clip).play();mixer.update(.5);
rig.bones.forEach((b,i)=>assert(b.quaternion.clone().normalize().angleTo(preview[i])<1e-5));
console.log('IK, pose, mask, amplitude and baked preview PASS');

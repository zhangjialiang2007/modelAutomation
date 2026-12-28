import assert from 'node:assert/strict';
import {buildSync} from 'esbuild';
import * as T from 'three';
import {BVHLoader} from 'three/addons/loaders/BVHLoader.js';
function load(file){
  const m={exports:{}};
  const bundle=buildSync({entryPoints:[`src/${file}.ts`],bundle:true,platform:'node',external:['three'],write:false});
  new Function('require','module','exports',bundle.outputFiles[0].text)(()=>T,m,m.exports);
  return m.exports;
}
const {library,identify,transfer}=load('retarget');
const {readBvh}=load('bvhDocument');
const {jointMove}=load('jointEditor');
const target=library()[0].source;
const row=[];
function emit(b,root=false){
  if(root)row.push(1,2,3);
  row.push(row.length,2,3);
  return [(root?'ROOT ':'JOINT ')+b.name,'{','OFFSET '+b.position.toArray().join(' '),
    'CHANNELS '+(root?'6 Xposition Yposition Zposition ':'3 ')+'Yrotation Zrotation Xrotation',
    ...b.children.map(c=>emit(c)),'}'].join('\n');
}
const input=['HIERARCHY',emit(target.root.children[0],true),'MOTION','Frames: 2','Frame Time: 0.04',row.join(' '),row.map(n=>n+1).join(' ')].join('\n');
const doc=readBvh(input),arm=doc.joints().find(b=>b.name==='leftUpperArm');
const mid=doc.add(arm,'ShoulderHelper',true);
const extra=doc.add(mid,'Extra',false);doc.remove(extra);
const scene=new T.Scene();scene.add(doc.root);
const world=b=>b.getWorldPosition(new T.Vector3());
const goal=world(mid).add(new T.Vector3(.01,.03,0)),original=world(arm);
jointMove(doc.root,mid).move(goal);
assert(world(arm).distanceTo(original)<1e-6);
const text=doc.write(),copy=readBvh(text);
assert.equal(copy.frames,2);assert.equal(copy.dt,.04);
assert(world(copy.joints().find(b=>b.name==='ShoulderHelper')).distanceTo(goal)<1e-6);
const loader=new BVHLoader(),parsed=loader.parse(text);
for(const t of loader.parse(input).clip.tracks.filter(t=>t.name.endsWith('.quaternion'))){
  assert.deepEqual(parsed.clip.tracks.find(p=>p.name===t.name).values,t.values);
}
assert(transfer({source:identify(parsed.skeleton.bones[0]),clip:parsed.clip,label:'edited'},target).validate());
assert.throws(()=>doc.remove(doc.root));assert.throws(()=>doc.add(arm,arm.name,false));
assert.throws(()=>readBvh(input+' 2'));
console.log('BVH edit, round trip and retarget PASS');

import * as T from 'three';
import { roleForBone } from './boneRoles';

export const roles = ['hips','spine','head', ...['left','right'].flatMap(s =>
  ['Clavicle','UpperArm','Forearm','Hand','Thigh','Calf','Foot'].map(p => s+p))];
export type Rig = { root:T.Object3D; bones:T.Bone[]; map:Map<string,T.Bone> };
export type Motion = { label:string; tags:string[]; source:Rig; clip:T.AnimationClip };
const pos = (o:T.Object3D) => o.getWorldPosition(new T.Vector3());
const rot = (o:T.Object3D) => o.getWorldQuaternion(new T.Quaternion());
export function identify(root:T.Object3D):Rig {
  const map = new Map<string,T.Bone>();
  const bones:T.Bone[] = [];
  root.traverse(o => {
    if (!(o instanceof T.Bone)) return;
    bones.push(o);
    if (/twist|roll|helper|finger|thumb|index|pinky|middle|ring|toe|end|辅助/i.test(o.name)) return;
    const role = roleForBone(o.name)?.replace(/(left|right)Arm$/, '$1UpperArm').replace(/(left|right)Leg$/, '$1Thigh');
    if (role && (!map.has(role) || /hips|pelvis|head|髋|骨盆|头/i.test(o.name))) map.set(role,o);
  });
  return {root,bones,map};
}

function reference(rig:Rig) {
  const {map} = rig;
  const missing = roles.filter(k => !k.endsWith('Clavicle') && !map.has(k));
  if (missing.length) throw Error('请补全骨骼映射 '+missing.join(', '));
  if (new Set(map.values()).size !== map.size) throw Error('骨骼映射重复');
  const p = (k:string) => pos(map.get(k)!);
  const up = p('head').sub(p('hips')).normalize();
  const lateral = p('leftUpperArm').sub(p('rightUpperArm')).normalize();
  const forward = lateral.clone().cross(up).normalize();
  if (!forward.lengthSq()) throw Error('无法确定骨架朝向');
  const across = up.clone().cross(forward);
  const basis = new T.Quaternion().setFromRotationMatrix(new T.Matrix4().makeBasis(across,up,forward));
  const rest = new Map<string,T.Quaternion>();
  for (const [k,b] of map) {
    const q = rot(b);
    if (/UpperArm|Forearm/.test(k)) {
      const side = k.startsWith('left')?'left':'right';
      const end = map.get(side+(k.endsWith('UpperArm')?'Forearm':'Hand'))!;
      if (!b.getObjectById(end.id)) throw Error('检查手臂层级 '+k);
      const dir = pos(end).sub(pos(b)).normalize();
      if (!dir.lengthSq()) throw Error('手臂关节重叠 '+k);
      q.premultiply(new T.Quaternion().setFromUnitVectors(dir,across.clone().multiplyScalar(side==='left'?1:-1)));
    }
    rest.set(k,q);
  }
  for (const s of ['left','right']) {
    const correction = rest.get(s+'Forearm')!.clone().multiply(rot(map.get(s+'Forearm')!).invert());
    rest.get(s+'Hand')!.premultiply(correction);
  }
  const height = p('hips').distanceTo(p('leftFoot'));
  if (!(height>0)) throw Error('髋部与脚部映射无效');
  return {basis,rest,height};
}

export function transfer({source,clip,label}:Motion,target:Rig,inPlace=true) {
  if (!(clip.duration>0 && clip.duration<=300)) throw Error('请选择不超过 5 分钟的有效动作');
  const a = reference(source), b = reference(target);
  const align = b.basis.clone().multiply(a.basis.clone().invert());
  const hip = target.map.get('hips')!, srcHip = source.map.get('hips')!;
  const base = pos(hip), start = new T.Vector3(), positions:number[]=[];
  const parentInv = hip.parent!.matrixWorld.clone().invert();
  const frames = Math.ceil(clip.duration*30);
  const times = Array.from({length:frames+1},(_,i)=>i*clip.duration/frames);
  const entries = new Map<T.Object3D,{key:string;offset:T.Quaternion;values:number[]}>();
  for (const [key,bone] of target.map) {
    if (!source.map.has(key)) continue;
    const offset = a.rest.get(key)!.clone().invert().multiply(align.clone().invert()).multiply(b.rest.get(key)!);
    entries.set(bone,{key,offset,values:[]});
  }
  const mixer = new T.AnimationMixer(source.root);
  const action = mixer.clipAction(clip).setLoop(T.LoopOnce,1);
  action.clampWhenFinished=true;
  action.play();
  const saved = new Map([...entries.keys()].map(o=>[o,o.quaternion.clone()]));
  try {
    for (const t of times) {
      mixer.setTime(t);
      source.root.updateMatrixWorld(true);
      const delta = pos(srcHip);
      if (t===0) start.copy(delta);
      delta.sub(start).applyQuaternion(a.basis.clone().invert()).multiplyScalar(b.height/a.height);
      if (inPlace) delta.x=delta.z=0;
      positions.push(...delta.applyQuaternion(b.basis).add(base).applyMatrix4(parentInv).toArray());
      target.root.traverse(o=>{
        const entry = entries.get(o);
        if (!entry) return;
        const {key,offset,values} = entry;
        const world = rot(source.map.get(key)!).premultiply(align).multiply(offset);
        const q = o.quaternion.copy(rot(o.parent!).invert().multiply(world)).normalize();
        if (values.length && q.dot(new T.Quaternion().fromArray(values,values.length-4))<0) q.set(-q.x,-q.y,-q.z,-q.w);
        values.push(...q.toArray());
      });
    }
  } finally {
    mixer.stopAllAction(); mixer.uncacheRoot(source.root);
    for (const [o,q] of saved) o.quaternion.copy(q);
    target.root.updateMatrixWorld(true);
  }
  const tracks:T.KeyframeTrack[] = [new T.VectorKeyframeTrack(hip.uuid+'.position',times,positions)];
  for (const [bone,{values}] of entries) tracks.push(new T.QuaternionKeyframeTrack(bone.uuid+'.quaternion',times,values));
  if (!tracks.every(t=>t.validate())) throw Error('源动作包含无效采样');
  return new T.AnimationClip(label,clip.duration,tracks);
}

export function library():Motion[] {
  const root = new T.Group();
  function joint(parent:T.Object3D,name:string,x:number,y:number) {
    const bone = new T.Bone(); bone.name=name; bone.position.set(x,y,0); parent.add(bone); return bone;
  }
  const hips=joint(root,'hips',0,1), spine=joint(hips,'spine',0,.21);
  joint(spine,'head',0,.5);
  for(const side of ['left','right']) {
    const sign=side==='left'?1:-1;
    const clav=joint(spine,side+'Clavicle',sign*.06,.32);
    const arm=joint(clav,side+'UpperArm',sign*.15,0);
    const elbow=joint(arm,side+'Forearm',sign*.3,0);
    joint(elbow,side+'Hand',sign*.26,0);
    const thigh=joint(hips,side+'Thigh',sign*.1,0);
    const knee=joint(thigh,side+'Calf',0,-.46);
    joint(knee,side+'Foot',0,-.46);
  }
  const source=identify(root);
  function sample(label:string,tags:string[],duration:number,poses:number[][]):Motion {
    const times=poses.map((_,i)=>duration*i/(poses.length-1));
    const tracks:T.KeyframeTrack[]=[];
    const d=Math.PI/180;
    function add(name:string,angles:(p:number[])=>number[]) {
      tracks.push(new T.QuaternionKeyframeTrack(name+'.quaternion',times,poses.flatMap(p=>{
        const [x,y,z]=angles(p); return new T.Quaternion().setFromEuler(new T.Euler(x*d,y*d,z*d)).toArray();
      })));
    }
    // 源姿态列为左右髋、左右膝、左臂摆幅、胸部俯仰、右臂外展、右肘、髋高差。
    add('spine',p=>[p[5],p[4]*.12,0]);
    add('leftUpperArm',p=>[p[4],0,-84]);
    add('rightUpperArm',p=>[-p[4],0,p[6]??84]);
    add('rightForearm',p=>[0,0,p[7]??0]);
    for(const s of [0,1]) {
      const side=s?'right':'left';
      add(side+'Thigh',p=>[p[s],0,0]);
      add(side+'Calf',p=>[p[2+s],0,0]);
      add(side+'Foot',p=>[-p[s]-p[2+s],0,0]);
    }
    tracks.push(new T.VectorKeyframeTrack('hips.position',times,poses.flatMap(p=>[0,1+(p[8]??0),0])));
    return {label,tags,source,clip:new T.AnimationClip(label,duration,tracks)};
  }
  const neutral=[0,0,0,0,0,0];
  return [
    sample('自然站立',['站','待机','呼吸','idle','stand'],3.6,[neutral,[0,0,0,0,0,-1],neutral]),
    sample('行走',['走','散步','walk'],1.12,[[-24,18,5,14,-18,2],[0,-14,8,42,0,3],[18,-24,14,5,18,2],[-14,0,42,8,0,3],[-24,18,5,14,-18,2]]),
    sample('跑步',['跑','run'],.72,[[-42,25,20,45,-36,9],[0,-32,20,85,0,11,84,0,-.05],[25,-42,45,20,36,9],[-32,0,85,20,0,11,84,0,-.05],[-42,25,20,45,-36,9]]),
    sample('挥手',['挥','招手','打招呼','wave'],2.4,[neutral,...[-85,-112,-72,-112,-85].map(z=>[0,0,0,0,0,0,8,z]),neutral]),
  ];
}

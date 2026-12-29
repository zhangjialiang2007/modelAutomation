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
  // 关节式命名 Shoulder → Elbow → Wrist 中，Shoulder 本身就是上臂旋转中心。
  for(const side of ['left','right']){
    const shoulder=map.get(side+'Clavicle'), elbow=map.get(side+'Forearm');
    if(!map.has(side+'UpperArm') && shoulder && elbow && /shoulder|肩/i.test(shoulder.name) && shoulder.getObjectById(elbow.id)){
      map.set(side+'UpperArm',shoulder);
      map.delete(side+'Clavicle');
    }
    const thigh=map.get(side+'Thigh');
    if(thigh && !map.has(side+'Calf')){
      const shin=bones.find(o=>o!==thigh && roleForBone(o.name)===side+'Leg' && thigh.getObjectById(o.id));
      if(shin)map.set(side+'Calf',shin);
    }
  }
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

// 某些骨架把 Arm 命名在骨段末端。仅对垂手姿态重定位旋转中心，不改变原始绑定和映射。
function shoulderPivots(target:Rig,mode:string){
  const {map}=target;
  const arms=['left','right'].map(side=>map.get(side+'UpperArm')!);
  const parents=arms.map(arm=>arm.parent);
  const valid=parents.every((p,i)=>p instanceof T.Bone && p!==parents[1-i] &&
    !p.getObjectById(arms[1-i].id) && p!==map.get('spine') && pos(p).distanceTo(pos(arms[i]))>1e-6);
  if(mode==='inner'&&!valid)throw Error('未找到左右独立的内侧肩关节，请检查目标骨骼映射');
  if(!valid||mode==='outer')return arms;
  // 标准锁骨起点靠近中线；若父节点已在肩宽处且下一段接近上臂长度，优先用内侧点。
  const span=pos(arms[0]).distanceTo(pos(arms[1]));
  const inner=parents as T.Bone[];
  const shifted=pos(inner[0]).distanceTo(pos(inner[1]))>span*.4 && inner.every((p,i)=>{
    const elbow=map.get((i?'right':'left')+'Forearm')!;
    return pos(p).distanceTo(pos(arms[i]))>pos(arms[i]).distanceTo(pos(elbow))*.55;
  });
  return mode==='inner'||shifted?inner:arms;
}

// BVHLoader 已按文件声明的通道顺序合成四元数。用相对首帧的角距离诊断，避免欧拉角跨界。
export { prepareShoulders } from './shoulders';
export function poseTracks(pose:Map<T.Bone,T.Quaternion>){
  return Array.from(pose,([b,q])=>new T.QuaternionKeyframeTrack(b.uuid+'.quaternion',[0],q.toArray()));
}
type Split={helpers:T.Bone[],share:number};
export type BreathSettings={pose?:Map<T.Bone,T.Quaternion>,amount?:number,spine?:boolean,clavicles?:boolean};
export function breathing(motion:Motion,target:Rig,pivotMode='auto',split?:Split,settings:BreathSettings={}) {
  const {source,clip,label}=motion;
  if (!(clip.duration>0 && clip.duration<=300)) throw Error('请选择不超过 5 分钟的有效动作');
  const a=reference(source), b=reference(target);
  const keys=new Map([...source.map].map(([key,bone])=>[bone.name,key]));
  const tracks=new Map(clip.tracks.map(t=>[t.name,t]));
  const groups=new Map<string,T.KeyframeTrack[]>();
  let biased=false, active=false;
  const q=new T.Quaternion();
  for(const bone of source.bones){
    const track=tracks.get(bone.name+'.quaternion');
    if(!track)continue;
    const key=keys.get(bone.name) ?? roleForBone(bone.name);
    const first=new T.Quaternion().fromArray(track.values).normalize();
    // 对齐四元数符号再统计均值长度；小角度下弦长标准差的两倍近似旋转标准差。
    const sum=new T.Vector4(0,0,0,0);
    let peak=0;
    for(let i=0;i<track.values.length;i+=4){
      q.fromArray(track.values,i).normalize();
      if(first.dot(q)<0)q.set(-q.x,-q.y,-q.z,-q.w);
      sum.x+=q.x;sum.y+=q.y;sum.z+=q.z;sum.w+=q.w;
      peak=Math.max(peak,T.MathUtils.radToDeg(first.angleTo(q)));
    }
    const std=T.MathUtils.radToDeg(2*Math.sqrt(Math.max(0,1-sum.lengthSq()/track.times.length**2)));
    const torso=key==='spine'||key?.endsWith('Clavicle');
    if(key==='spine'&&settings.spine===false||key?.endsWith('Clavicle')&&settings.clavicles===false)continue;
    if(settings.pose&&!torso)continue;
    if(!Number.isFinite(std)||peak>(torso?15:4)) throw Error('检测到较大动作，请切换为普通重定向');
    if(!torso){
      if(std<.01 && first.angleTo(new T.Quaternion())>0.01)biased=true;
      continue;
    }
    if(std<.01||!key||!target.map.has(key))continue;
    active=true;
    const list=groups.get(key)??[];list.push(track);groups.set(key,list);
  }
  if(!active)throw Error('未检测到可映射的脊柱或锁骨呼吸曲线');

  // Base：以目标骨架自身的上下、左右轴建立垂手姿态，前臂跟随上臂，不修改绑定矩阵。
  const base:T.KeyframeTrack[]=[], additive:T.KeyframeTrack[]=[];
  const shorten=pivotMode==='shortOuter';
  const pivots=settings.pose?[]:shoulderPivots(target,shorten?'outer':pivotMode);
  if(settings.pose)base.push(...poseTracks(settings.pose));
  for(const [index,arm] of pivots.entries()){
    const side=index?'right':'left';
    const across=new T.Vector3(index?-1:1,0,0).applyQuaternion(b.basis);
    const down=new T.Vector3(0,-1,0).applyQuaternion(b.basis).addScaledVector(across,.1).normalize();
    const outer=target.map.get(side+'UpperArm')!;
    // 内侧点作为旋转中心时，原上臂节点随父骨移动，不再单独旋转。
    const end=arm===outer?target.map.get(side+'Forearm')!:outer;
    const direction=pos(end).sub(pos(arm));
    if(arm===target.map.get(side+'Clavicle'))groups.delete(side+'Clavicle');
    const inverse=arm.parent!.matrixWorld.clone().invert();
    const swing=new T.Quaternion().setFromUnitVectors(direction.transformDirection(inverse),down.transformDirection(inverse));
    if(split){
      const helper=split.helpers[index];
      if(helper!==arm.parent)throw Error('肩部辅助骨层级异常');
      const partial=new T.Quaternion().slerp(swing,split.share);
      base.push(new T.QuaternionKeyframeTrack(helper.uuid+'.quaternion',[0],partial.toArray()));
      swing.premultiply(partial.invert());
    }
    const local=swing.multiply(arm.quaternion).normalize();
    base.push(new T.QuaternionKeyframeTrack(arm.uuid+'.quaternion',[0],local.toArray()));
    if(shorten){
      // 只缩短父关节到旋转点的局部偏移，不缩放下游骨骼。
      const offset=arm.position.clone().divideScalar(3);
      base.push(new T.VectorKeyframeTrack(arm.uuid+'.position',[0],offset.toArray()));
    }
  }
  if(!groups.size)throw Error('呼吸曲线仅在已用作旋转点的锁骨上，请切换为原上臂关节');
  // 每根源骨先去掉首帧偏置，再合并脊柱链，避免静态旋转改变下一根骨的增量轴。
  const baked:T.KeyframeTrack[]=[];
  for(const [key,list] of groups){
    const bone=target.map.get(key)!, times=list[0].times, values:number[]=[], absolute:number[]=[];
    const armKeys=key==='spine'?['leftUpperArm','rightUpperArm']:[key.replace('Clavicle','UpperArm')];
    if(!armKeys.every(k=>bone.getObjectById(target.map.get(k)!.id)))
      throw Error(`请检查 ${key} 映射：呼吸骨必须位于上臂的父级链上`);
    const axis=rot(bone).invert().multiply(b.basis).multiply(a.basis.clone().invert());
    const inverse=axis.clone().invert(), bias=list.map(t=>new T.Quaternion().fromArray(t.values).normalize().invert());
    const delta=new T.Quaternion();
    for(let i=0;i<times.length;i++){
      delta.identity();
      for(let j=0;j<list.length;j++)delta.multiply(q.fromArray(list[j].values,i*4).multiply(bias[j]));
      delta.premultiply(axis).multiply(inverse).normalize();
      if(delta.w<0)delta.set(-delta.x,-delta.y,-delta.z,-delta.w);
      if(settings.amount!==undefined)delta.slerp(new T.Quaternion(),1-settings.amount);
      values.push(...delta.toArray());
      absolute.push(...q.copy(settings.pose?.get(bone)??bone.quaternion).multiply(delta).toArray());
    }
    additive.push(new T.QuaternionKeyframeTrack(bone.uuid+'.quaternion',times,values));
    baked.push(new T.QuaternionKeyframeTrack(bone.uuid+'.quaternion',times,absolute));
  }
  // Three.js 预览用独立的局部增量；GLB 不保存混合模式，导出时使用绝对局部旋转。
  const idle=new T.AnimationClip('Base',clip.duration,base);
  const breath=new T.AnimationClip('Breath',clip.duration,additive,T.AdditiveAnimationBlendMode);
  const animated=new Set(baked.map(t=>t.name));
  const result=new T.AnimationClip(label,clip.duration,[...base.filter(t=>!animated.has(t.name)),...baked]);
  if(!result.validate()||!breath.validate())throw Error('呼吸动作包含无效采样');
  return {idle,breath,clip:result,pivots,diagnosis:biased?'已剥离站姿偏置':'无明显四肢偏置'};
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

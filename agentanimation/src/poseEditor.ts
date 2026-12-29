import * as T from 'three';
import type { Rig } from './retarget';

type Pose=Map<T.Bone,T.Quaternion>;
const world=(b:T.Object3D)=>b.getWorldPosition(new T.Vector3());
const snapshot=(rig:Rig):Pose=>new Map(rig.bones.map(b=>[b,b.quaternion.clone()]));
function apply(p:Pose){p.forEach((q,b)=>b.quaternion.copy(q));}
function aim(start:T.Bone,end:T.Bone,dir:T.Vector3){
  const inv=start.parent!.matrixWorld.clone().invert();
  const from=world(end).sub(world(start)).transformDirection(inv),to=dir.clone().transformDirection(inv);
  if(!from.lengthSq()||!to.lengthSq())return;
  start.quaternion.premultiply(new T.Quaternion().setFromUnitVectors(from,to)).normalize();
  start.updateMatrixWorld(true);
}
export function solveLimb(a:T.Bone,b:T.Bone,c:T.Bone,goal:T.Vector3,pole:T.Vector3){
  const root=world(a),mid=world(b),end=world(c),axis=goal.clone().sub(root);
  const l=mid.distanceTo(root),r=mid.distanceTo(end);
  if(Math.min(l,r,axis.length())<1e-7)return;
  const d=T.MathUtils.clamp(axis.length(),Math.abs(l-r)+1e-8,l+r);
  axis.normalize();
  const x=(l*l-r*r+d*d)/(2*d),y=Math.sqrt(Math.max(0,l*l-x*x));
  const bend=pole.clone().addScaledVector(axis,-axis.dot(pole));
  if(bend.lengthSq()<1e-10){bend.set(Math.abs(axis.x)<.9?1:0,0,Math.abs(axis.x)<.9?0:1);bend.addScaledVector(axis,-axis.dot(bend));}
  aim(a,b,bend.normalize().multiplyScalar(y).addScaledVector(axis,x));
  aim(b,c,root.addScaledVector(axis,d).sub(world(b)));
}
function frame(rig:Rig){
  const p=(key:string)=>{const b=rig.map.get(key);if(!b)throw Error('请在模型仓库补全映射：'+key);return world(b);};
  const up=p('head').sub(p('hips')).normalize(),right=p('leftUpperArm').sub(p('rightUpperArm')).normalize();
  return {up,right,forward:right.clone().cross(up).normalize()};
}
export function relax(rig:Rig){
  const {up,right}=frame(rig);
  for(const side of ['left','right']){
    const arm=rig.map.get(side+'UpperArm')!,elbow=rig.map.get(side+'Forearm');
    if(!elbow||!arm.getObjectById(elbow.id))throw Error('请检查前臂映射');
    aim(arm,elbow,up.clone().negate().addScaledVector(right,side==='left'?.12:-.12));
  }
}
export function poseEditor(panel:HTMLElement,view:HTMLElement,camera:T.Camera,stop:()=>void,done:(overlay:boolean)=>void){
  panel.innerHTML=`<h1>姿态编辑</h1><p>拖动青色手腕或脚踝，肘膝自动弯曲。橙色点为当前关节。旋转视角可调整深度。</p>
  <output>请先在模型仓库导入人物</output><fieldset disabled>
  <footer><button>自然垂手</button><button class="secondary">原始姿态</button></footer>
  <label>关节 · 局部旋转<select></select></label><div></div>
  <footer><button class="secondary">撤销</button><button class="secondary">重置关节</button></footer>
  <label>我的姿态 · 保存在当前浏览器<select></select></label>
  <input placeholder="姿态名称" maxlength="48" value="自然站姿 01">
  <footer><button>保存姿态</button><button class="secondary">加载</button></footer>
  <button>应用并预览站姿</button><button>应用并叠加所选 BVH</button></fieldset>`;
  const msg=panel.querySelector('output')!,fields=panel.querySelector('fieldset')!,name=panel.querySelector('input')!;
  const [joint,saved]=panel.querySelectorAll('select');
  const [idle,reset,undo,clear,save,load,preview,overlay]=panel.querySelectorAll('button');
  const layer=document.createElement('div');layer.style.cssText='position:absolute;inset:0;overflow:hidden;pointer-events:none';view.append(layer);
  const dots=new Map<T.Bone,HTMLElement>(),history:Pose[]=[];
  let rig:Rig,rest:Pose,draft:Pose|undefined,active:Pose|undefined,bone:T.Bone,key='',cancel:(()=>void)|undefined;
  const angles=new T.Euler(0,0,0,'XYZ');
  function push(){history.push(snapshot(rig));if(history.length>60)history.shift();undo.disabled=false;}
  const sliders=(['x','y','z'] as const).map(axis=>{
    const label=document.createElement('label'),text=document.createElement('span'),input=document.createElement('input');
    input.type='range';input.min='-180';input.max='180';input.step='.5';
    label.append(text,input);panel.querySelector('div')!.append(label);
    const show=()=>{text.textContent=axis.toUpperCase()+'  '+input.value+'°';};
    let editing=false;
    input.oninput=()=>{
      if(!editing)push();editing=true;angles[axis]=T.MathUtils.degToRad(+input.value);
      bone.quaternion.copy(rest.get(bone)!).multiply(new T.Quaternion().setFromEuler(angles));show();
    };
    input.onchange=()=>{editing=false;};
    return ()=>{editing=false;input.value=String(T.MathUtils.radToDeg(angles[axis]));show();};
  });
  function select(b:T.Bone){
    bone=b;joint.value=b.uuid;
    angles.setFromQuaternion(rest.get(b)!.clone().invert().multiply(b.quaternion),'XYZ');sliders.forEach(sync=>sync());
    dots.forEach((d,o)=>{d.style.background=o===b?'#ffb958':d.dataset.ik?'#78e3cc':'#9eb3d4';});
    msg.value=b.name+' · '+(dots.get(b)?.dataset.ik?'拖动控制点或调整旋转':'调整 XYZ 旋转');undo.disabled=!history.length;
  }
  function edit(fn:()=>void){
    push();try{fn();select(bone);}catch(e){apply(history.pop()!);msg.value=String(e);}
  }
  function drag(e:PointerEvent,dot:HTMLElement,end:T.Bone,chain?:[T.Bone,T.Bone]){
    if(cancel||e.button!==0)return;select(end);if(!chain)return;
    const [a,b]=chain,origin=world(end),axis=origin.clone().sub(world(a)).normalize();
    const pole=world(b).sub(world(a));pole.addScaledVector(axis,-axis.dot(pole));
    if(pole.length()<world(a).distanceTo(origin)*.02){
      try{pole.copy(frame(rig).forward).multiplyScalar(dot.dataset.ik==='Hand'?-1:1);}catch{pole.set(0,0,1);}
    }
    const ray=new T.Raycaster(),plane=new T.Plane().setFromNormalAndCoplanarPoint(camera.getWorldDirection(new T.Vector3()),origin);
    function hit(event:PointerEvent){
      const r=view.getBoundingClientRect();ray.setFromCamera(new T.Vector2(2*(event.clientX-r.left)/r.width-1,1-2*(event.clientY-r.top)/r.height),camera);
      return ray.ray.intersectPlane(plane,new T.Vector3());
    }
    const offset=origin.sub(hit(e)!),before=snapshot(rig);let moved=false;
    dot.setPointerCapture(e.pointerId);
    function finish(commit:boolean){
      dot.onpointermove=dot.onpointerup=dot.onpointercancel=dot.onlostpointercapture=null;
      if(dot.hasPointerCapture(e.pointerId))dot.releasePointerCapture(e.pointerId);
      if(moved&&!commit)apply(history.pop()!);cancel=undefined;select(end);
    }
    cancel=()=>finish(false);
    dot.onpointermove=event=>{
      if(event.pointerId!==e.pointerId)return;const p=hit(event);if(!p)return;
      if(!moved)push();moved=true;apply(before);rig.root.updateWorldMatrix(true,true);
      solveLimb(a,b,end,p.add(offset),pole);
    };
    dot.onpointerup=event=>{if(event.pointerId===e.pointerId)finish(true);};dot.onpointercancel=dot.onlostpointercapture=cancel;
  }
  function read():[string,number[][]][]{return JSON.parse(localStorage.getItem(key)??'[]');}
  function refresh(){saved.replaceChildren();for(const [n] of read())saved.add(new Option(n,n));load.disabled=!saved.length;}
  save.onclick=()=>{
    try{
      const n=name.value.trim();if(!n)throw Error('请输入姿态名称');const entries=read();
      if(entries.some(([s])=>s===n)&&!confirm('覆盖同名姿态？'))return;
      localStorage.setItem(key,JSON.stringify([[n,rig.bones.map(b=>b.quaternion.toArray())],...entries.filter(([s])=>s!==n)]));
      refresh();msg.value='已保存：'+n;
    }catch(e){msg.value=String(e);}
  };
  load.onclick=()=>edit(()=>{
    const values=read().find(([n])=>n===saved.value)?.[1];
    if(!values||values.length!==rig.bones.length||values.some(q=>q.length!==4||!q.every(Number.isFinite)))throw Error('姿态数据不匹配');
    rig.bones.forEach((b,i)=>b.quaternion.fromArray(values[i]).normalize());name.value=saved.value;
  });
  idle.onclick=()=>edit(()=>{apply(rest);rig.root.updateWorldMatrix(true,true);relax(rig);});
  reset.onclick=()=>edit(()=>apply(rest));clear.onclick=()=>edit(()=>bone.quaternion.copy(rest.get(bone)!));
  undo.onclick=()=>{if(history.length)apply(history.pop()!);select(bone);};
  joint.onchange=()=>select(rig.bones[joint.selectedIndex]);
  panel.addEventListener('enter',()=>{
    if(!rig)return;stop();rest=snapshot(rig);if(draft)apply(draft);
    fields.disabled=false;layer.hidden=false;dots.clear();layer.replaceChildren();joint.replaceChildren();
    for(const b of rig.bones)joint.add(new Option(b.name||'未命名',b.uuid));
    for(const [role,b] of rig.map){
      const side=role.startsWith('left')?'left':'right',hand=role.endsWith('Hand');
      const a=rig.map.get(side+(hand?'UpperArm':'Thigh')),mid=rig.map.get(side+(hand?'Forearm':'Calf'));
      const chain=hand||role.endsWith('Foot')?a&&mid&&a!==mid&&mid!==b&&a.getObjectById(mid.id)&&mid.getObjectById(b.id):null;
      const dot=document.createElement('span');dot.title=b.name;
      dot.style.cssText=`position:absolute;top:0;left:0;pointer-events:auto;touch-action:none;border-radius:50%;border:2px solid #102233;cursor:${chain?'grab':'pointer'};width:${chain?18:11}px;aspect-ratio:1`;
      if(chain)dot.dataset.ik=hand?'Hand':'Foot';
      dot.onpointerdown=e=>drag(e,dot,b,chain&&a&&mid?[a,mid]:undefined);dots.set(b,dot);layer.append(dot);
    }
    select(rig.map.get('leftUpperArm')??rig.bones[0]);try{refresh();}catch{msg.value='浏览器存储不可用，仍可编辑和应用';}
  });
  panel.addEventListener('leave',()=>{
    if(!rest)return;cancel?.();draft=snapshot(rig);apply(rest);rig.root.updateWorldMatrix(true,true);layer.hidden=true;
  });
  function commit(withBreath:boolean){
    cancel?.();active=snapshot(rig);panel.dispatchEvent(new Event('done'));done(withBreath);
  }
  preview.onclick=()=>commit(false);overlay.onclick=()=>commit(true);layer.hidden=true;
  const p=new T.Vector3();
  return {current:()=>active,load(target:Rig,id:string){
    rig=target;active=draft=undefined;history.length=0;key='idle:v1:'+id+JSON.stringify(rig.bones.map(b=>[b.name,b.parent?.name]));
    if(!panel.hidden)panel.dispatchEvent(new Event('enter'));
  },update(){
    if(layer.hidden)return;const w=view.clientWidth,h=view.clientHeight;
    dots.forEach((dot,b)=>{p.setFromMatrixPosition(b.matrixWorld).project(camera);dot.hidden=Math.abs(p.z)>1;
      dot.style.transform=`translate(${(p.x+1)*w/2}px,${(1-p.y)*h/2}px) translate(-50%,-50%)`;});
  }};
}

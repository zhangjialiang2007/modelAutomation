import * as T from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { BVHLoader } from 'three/addons/loaders/BVHLoader.js';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { identify, library, roles, transfer, type Rig } from './retarget';

document.title='动作重定向';
document.body.innerHTML=`<style>
*{box-sizing:border-box}body{margin:0;background:#101622;color:#edf4ff;font:14px/1.6 system-ui;display:grid;grid-template-columns:1fr 340px;height:100dvh;color-scheme:dark}section{min-width:0;min-height:0;position:relative}canvas{display:block;position:absolute;inset:0}aside{overflow:auto;background:#192231;padding:24px}h1{margin:0;font-size:22px}p,summary{color:#a4bad3}input:not([type=checkbox]),select,button{display:block;width:100%;padding:10px;margin:8px 0 16px;border:1px solid #3a4961;background:#111925;border-radius:8px;color:inherit}button,summary,select{cursor:pointer}button{background:#78e3cc;color:#0d2931;font-weight:700}button:disabled{opacity:.4}footer{display:flex;gap:10px}output{display:block;color:#91ead4;overflow-wrap:anywhere;margin-bottom:16px}details{border-top:1px solid #34435a;padding:12px 0}@media(max-width:730px){body{grid-template-columns:1fr;grid-template-rows:42dvh 1fr}}
</style><section></section><aside><h1>动作重定向</h1><p>已绑定人形骨架 · 本地处理</p>
<label>01　目标模型<input id="model" type="file" accept=".glb,.fbx"></label>
<label>02　导入动作（可选）<input id="motion" type="file" accept=".glb,.fbx,.bvh"></label>
<select id="clips" aria-label="动作库"></select><form><input id="query" placeholder="输入动作，如自然站立，回车匹配" aria-label="动作检索"></form>
<label><input type="checkbox" id="fixed" checked> 原地播放</label><button id="run">重定向并播放</button><output role="status">请导入 GLB 或 FBX 目标模型</output><footer><button disabled id="pause">暂停</button><button disabled id="save">导出 GLB</button></footer><details><summary>目标骨骼映射</summary><div id="targetMap"></div></details><details><summary>源骨骼映射</summary><div id="sourceMap"></div></details></aside>`;
const el=<E extends HTMLElement=HTMLElement>(id:string)=>document.getElementById(id) as E;
const status=document.querySelector('output')!;
const view=document.querySelector('section')!;
const renderer=new T.WebGLRenderer({antialias:true});
renderer.setPixelRatio(Math.min(devicePixelRatio,2));
renderer.setClearColor(0x101622);
view.append(renderer.domElement);
const scene=new T.Scene(), camera=new T.PerspectiveCamera(38,1,.01,1000);
const controls=new OrbitControls(camera,renderer.domElement);
const light=new T.DirectionalLight(0xfff3dd,2.4);
light.position.set(2,4,4);
scene.add(light,new T.HemisphereLight(0xffffff,0x8899bb,1.8));
new ResizeObserver(()=>{
  const w=view.clientWidth,h=view.clientHeight;
  renderer.setSize(w,h);camera.aspect=w/h;camera.updateProjectionMatrix();
}).observe(view);
const motions=library(), clips=el<HTMLSelectElement>('clips');
const fixed=el<HTMLInputElement>('fixed'), pause=el<HTMLButtonElement>('pause'),save=el<HTMLButtonElement>('save');
let target:Rig|undefined, mixer:T.AnimationMixer|undefined, action:T.AnimationAction|undefined;
const clock=new T.Clock();
renderer.setAnimationLoop(()=>{const dt=clock.getDelta();mixer?.update(Math.min(dt,.1));renderer.render(scene,camera);});
function reset(){
  mixer?.stopAllAction();if(target)mixer?.uncacheRoot(target.root);
  mixer=undefined;action=undefined;pause.disabled=save.disabled=true;pause.textContent='暂停';
  status.value='请点击重定向并播放';
}
function mapping(id:string,rig:Rig){
  const panel=el(id);panel.replaceChildren();
  for(const key of roles){
    const label=document.createElement('label');label.textContent=key;
    const select=document.createElement('select');select.add(new Option('未映射',''));
    rig.bones.forEach((b,i)=>select.add(new Option(`${i+1} · ${b.name}`,String(i))));
    const bone=rig.map.get(key);if(bone)select.value=String(rig.bones.indexOf(bone));
    select.onchange=()=>{reset();if(select.value==='')rig.map.delete(key);else rig.map.set(key,rig.bones[+select.value]);};
    label.append(select);panel.append(label);
  }
}
function change(){reset();mapping('sourceMap',motions[clips.selectedIndex].source);}
motions.forEach(m=>clips.add(new Option(m.label)));change();clips.onchange=change;fixed.onchange=reset;
status.value='请导入 GLB 或 FBX 目标模型';
function report(e:unknown){status.value=e instanceof Error?e.message:String(e);}
for(const id of ['model','motion']){
  const input=el<HTMLInputElement>(id);
  input.onchange=async()=>{
    const file=input.files?.[0];if(!file)return;
    input.disabled=true;status.value='正在读取文件…';
    try{
      const data=await file.arrayBuffer();
      if(id==='motion' && /\.bvh$/i.test(file.name)){
        const parsed=new BVHLoader().parse(new TextDecoder().decode(data));
        const root=parsed.skeleton.bones[0];
        if(!root)throw Error('BVH 文件没有骨骼');
        const rig=identify(root);
        if(!rig.bones.length)throw Error('BVH 文件中没有可识别的人形骨架');
        const clip=parsed.clip;
        if(!clip || !clip.duration)throw Error('BVH 文件没有动画片段');
        const label=file.name+' · '+(clip.name||'BVH');
        motions.push({source:rig,label,tags:[clip.name,file.name,'bvh'].filter(Boolean),clip});
        clips.add(new Option(label));clips.selectedIndex=motions.length-1;change();
      }else{
        const loaded=/\.fbx$/i.test(file.name)?new FBXLoader().parse(data,''):await new GLTFLoader().parseAsync(data,'');
        const root=loaded instanceof T.Object3D?loaded:loaded.scene;
        const rig=identify(root);if(!rig.bones.length)throw Error('文件中没有可识别的骨架');
        if(id==='motion'){
          if(!loaded.animations.length)throw Error('动作文件没有动画片段');
          for(const clip of loaded.animations){
            const label=file.name+' · '+(clip.name||String(motions.length));
            motions.push({source:rig,label,tags:[clip.name,file.name].filter(Boolean),clip});clips.add(new Option(label));
          }
          clips.selectedIndex=motions.length-loaded.animations.length;change();
        }else{
        if(!root.getObjectByProperty('isSkinnedMesh',true))throw Error('请选择已蒙皮的人形模型');
        // 蒙皮包围体必须在骨架矩阵更新后计算，不能复用加载器的静态包围体。
        root.updateMatrixWorld(true);
        root.traverse(object=>{
          if (!(object instanceof T.SkinnedMesh)) return;
          object.skeleton.update();
          object.computeBoundingBox();
          object.computeBoundingSphere();
          // 动作会使顶点越过初始包围体，避免蒙皮网格被错误裁剪。
          object.frustumCulled=false;
        });
        const box=new T.Box3().setFromObject(root),size=box.getSize(new T.Vector3()).length();
        if(!Number.isFinite(size)||!size)throw Error('模型尺寸无效');
        reset();if(target)scene.remove(target.root);target=rig;scene.add(root);
        box.getCenter(controls.target);camera.position.copy(controls.target);camera.position.z+=size*1.6;
        camera.near=size/1000;camera.far=size*100;camera.updateProjectionMatrix();controls.update();mapping('targetMap',rig);
        }
      }
    }catch(e){report(e);}finally{input.disabled=false;}
  };
}
function play(){
  reset();if(!target){status.value='请先导入目标模型';return;}
  try{
    const motion=motions[clips.selectedIndex];
    const clip=transfer(motion,target,fixed.checked);
    mixer=new T.AnimationMixer(target.root);action=mixer.clipAction(clip).play();
    status.value=`${motion.label} · ${clip.duration.toFixed(2)} 秒`;pause.disabled=save.disabled=false;
  }catch(e){report(e);}
}
el('run').onclick=play;
document.querySelector('form')!.onsubmit=e=>{
  e.preventDefault();const text=el<HTMLInputElement>('query').value.toLowerCase().trim();
  const i=motions.findIndex(m=>[m.label,...m.tags].some(t=>text.includes(t.toLowerCase())));
  if(i<0){status.value='没有匹配的动作，请从动作库选择';return;}
  clips.selectedIndex=i;change();play();
};
pause.onclick=()=>{if(action){action.paused=!action.paused;pause.textContent=action.paused?'继续':'暂停';}};
save.onclick=async()=>{
  if(!action||!target||!mixer)return;
  const current=action, time=current.time, paused=current.paused, root=target.root;
  const clip=current.getClip();current.stop();
  const panel=document.querySelector('aside')!;panel.inert=true;
  try{
    root.updateMatrixWorld(true);
    const data=await new GLTFExporter().parseAsync(root,{binary:true,animations:[clip],onlyVisible:false});
    if(!(data instanceof ArrayBuffer))throw Error('导出失败');
    const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([data]));a.download='retarget.glb';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),30000);
  }catch(e){report(e);}finally{panel.inert=false;current.play();current.time=time;current.paused=paused;mixer.update(0);}
};

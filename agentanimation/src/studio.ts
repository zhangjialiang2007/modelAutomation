import * as T from 'three';
import { jointEditor } from './jointEditor';
import { bvhTab } from './bvhTab';
import { poseEditor } from './poseEditor';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { BVHLoader } from 'three/addons/loaders/BVHLoader.js';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { breathing, identify, library, poseTracks, prepareShoulders, roles, transfer, type Rig } from './retarget';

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
let overlay:T.AnimationAction|undefined, output:T.AnimationClip|undefined, helper:T.SkeletonHelper|undefined;
let shoulders:ReturnType<typeof prepareShoulders>|undefined;
function refreshSkeleton(){
  if(helper){scene.remove(helper);helper.dispose();}
  helper=new T.SkeletonHelper(target!.root);helper.visible=skeleton.checked;helper.renderOrder=100;
  scene.add(helper);
}
const clock=new T.Clock();
function importBvh(text:string,filename:string){
  const {skeleton,clip}=new BVHLoader().parse(text);
  if(!skeleton.bones[0]||!clip?.duration)throw Error('BVH 需要有效骨架和至少两帧动作');
  const source=identify(skeleton.bones[0]);
  const label=filename+' · '+(clip.name||'BVH');
  motions.push({source,label,tags:[clip.name,filename,'bvh'].filter(Boolean),clip});
  clips.add(new Option(label));clips.selectedIndex=motions.length-1;change();
}
const drawBvh=bvhTab(view,controls,(text,filename)=>{
  importBvh(text,filename);
  if(target)play();else status.value='已选中编辑后的 BVH，请导入目标模型并点击重定向';
});
renderer.setAnimationLoop(()=>{
  const dt=clock.getDelta();if(drawBvh(renderer))return;
  mixer?.update(Math.min(dt,.1));renderer.render(scene,camera);editor.update();poses.update();
});
function reset(){
  mixer?.stopAllAction();if(target)mixer?.uncacheRoot(target.root);
  if(shoulders){shoulders.restore();shoulders=undefined;refreshSkeleton();}
  mixer=undefined;action=overlay=undefined;output=undefined;pause.disabled=save.disabled=true;pause.textContent='暂停';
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
const breath=document.createElement('input');breath.type='checkbox';
const option=document.createElement('label');option.append(breath,' 垂手站立 + 叠加呼吸（固定根骨）');
const layersPanel=document.createElement('div');
layersPanel.innerHTML='<select aria-label="分层预览"><option value="both">垂手 + 呼吸</option><option value="base">仅 Base · 垂手</option><option value="breath">仅 Additive · 呼吸</option></select>';
const preview=layersPanel.querySelector('select')!;
const pivot=document.createElement('select');
pivot.setAttribute('aria-label','垂手旋转点');
pivot.add(new Option('原上臂关节 · 肩段缩至 1/3','shortOuter'));
pivot.add(new Option('旋转点：自动识别','auto'));
pivot.add(new Option('旋转点：内侧肩关节（向躯干移一级）','inner'));
pivot.add(new Option('旋转点：原上臂关节','outer'));
pivot.add(new Option('双关节 · 肩部辅助骨（原长）','dual',true,true),0);
const tuning=document.createElement('div');
function slider(title:string,value:number,min:number,max:number){
  const label=document.createElement('label'), text=document.createElement('span'), input=document.createElement('input');
  input.type='range';input.min=String(min);input.max=String(max);input.value=String(value);
  const update=()=>{text.textContent=`${title}：${input.value}%`;};
  input.oninput=update;update();label.append(text,input);tuning.append(label);return input;
}
const locationRatio=slider('辅助骨位置（从内侧算起）',20,5,95);
const rotationRatio=slider('辅助骨旋转占比',25,0,100);
const radiusRatio=slider('过渡半径（相对肩段长度）',100,30,250);
const smoothing=document.createElement('input');smoothing.type='checkbox';smoothing.checked=true;
const smoothLabel=document.createElement('label');smoothLabel.append(smoothing,' 平滑肩部权重');tuning.append(smoothLabel);
layersPanel.append(pivot,tuning);
tuning.onchange=()=>{if(target)play();};
pivot.onchange=()=>{tuning.hidden=pivot.value!=='dual';if(target)play();};
const skeleton=document.createElement('input');skeleton.type='checkbox';
const show=document.createElement('label');show.append(skeleton,' 显示骨架');
fixed.parentElement!.before(option,layersPanel,show,document.createElement('br'));
let previousPivot=pivot.value;
const manualPivot=new Option('按拖动后的目标骨架重定向','manual');
const editor=jointEditor(renderer.domElement,camera,show,reset,active=>{
  skeleton.disabled=active;
  if(helper)helper.visible=active||skeleton.checked;
},edited=>{
  if(edited&&!pivot.disabled){
    previousPivot=pivot.value;
    pivot.add(manualPivot);pivot.value='manual';
  }else if(!edited&&pivot.disabled){
    manualPivot.remove();pivot.value=previousPivot;
  }
  pivot.disabled=edited;tuning.hidden=pivot.value!=='dual';
});
skeleton.onchange=()=>{if(helper)helper.visible=skeleton.checked;};
const masks=document.createElement('div');
masks.innerHTML='<label><input type="checkbox" checked> 脊柱 / 胸腔</label>　<label><input type="checkbox"> 锁骨</label>';
const [spine,clavicles]=masks.querySelectorAll('input');
const strength=slider('呼吸幅度',40,0,100);masks.append(strength.parentElement!);
const usePose=document.createElement('input');usePose.type='checkbox';
const poseLabel=document.createElement('label');poseLabel.append(usePose,' 使用已应用的自定义站姿');poseLabel.hidden=true;
preview.before(poseLabel,masks);
function syncPose(){
  pivot.hidden=usePose.checked;tuning.hidden=usePose.checked||pivot.value!=='dual';
}
usePose.onchange=()=>{syncPose();play();};masks.onchange=()=>{if(target)play();};
const poses=poseEditor(el('poseWorkspace'),view,camera,()=>{editor.close();reset();},withBreath=>{
  poseLabel.hidden=false;usePose.checked=true;syncPose();
  if(withBreath&&!option.hidden){breath.checked=true;mode();play();return;}
  playPose();
  if(withBreath)status.value+=' · 请导入呼吸 BVH，开启呼吸分层后播放';
});
function playPose(){
  const current=poses.current();if(!current||!target)return;
  editor.close();reset();output=new T.AnimationClip('Idle',1,poseTracks(current));
  mixer=new T.AnimationMixer(target.root);action=mixer.clipAction(output).play();mixer.update(0);
  save.disabled=false;status.value='自定义站姿 · 静态预览';
}
function mode(){reset();fixed.disabled=breath.checked;layersPanel.hidden=!breath.checked;preview.value='both';syncPose();}
preview.onchange=()=>{if(target)play();};
breath.onchange=mode;
function change(){
  const motion=motions[clips.selectedIndex];
  option.hidden=!motion.tags.includes('bvh');
  breath.checked=!option.hidden && /呼吸|breath/i.test(motion.label);
  mode();mapping('sourceMap',motion.source);
}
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
        importBvh(new TextDecoder().decode(data),file.name);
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
        refreshSkeleton();editor.load(rig);poseLabel.hidden=true;usePose.checked=false;syncPose();
        poses.load(rig,file.name+':'+file.size);
        box.getCenter(controls.target);camera.position.copy(controls.target);camera.position.z+=size*1.6;
        camera.near=size/1000;camera.far=size*100;camera.updateProjectionMatrix();controls.update();mapping('targetMap',rig);
        }
      }
    }catch(e){report(e);}finally{input.disabled=false;}
  };
}
function play(){
  editor.close();reset();if(!target){status.value='请先导入目标模型';return;}
  try{
    const motion=motions[clips.selectedIndex];
    const custom=usePose.checked?poses.current():undefined;
    if(breath.checked && !custom && pivot.value==='dual'){
      shoulders=prepareShoulders(target,+locationRatio.value/100,+radiusRatio.value/100,smoothing.checked);
      refreshSkeleton();
    }
    const split=shoulders?{helpers:shoulders.helpers,share:+rotationRatio.value/100}:undefined;
    target.root.updateWorldMatrix(true,true);
    const pivotMode=split||pivot.value==='manual'?'outer':pivot.value;
    const layers=breath.checked?breathing(motion,target,pivotMode,split,{pose:custom,amount:+strength.value/100,spine:spine.checked,clavicles:clavicles.checked}):null;
    const clip=layers?.clip??transfer(motion,target,fixed.checked);
    mixer=new T.AnimationMixer(target.root);
    action=mixer.clipAction(layers?(preview.value==='breath'?layers.breath:layers.idle):clip).play();
    overlay=layers && preview.value==='both'?mixer.clipAction(layers.breath).play():undefined;
    output=clip;mixer.update(0);
    status.value=`${motion.label} · ${clip.duration.toFixed(2)} 秒`+(layers?` · ${layers.diagnosis} · 旋转点：${layers.pivots.map(p=>p.name).join(' / ')}`:'');
    if(layers&&custom)status.value=`${motion.label} · 自定义站姿 · 呼吸 ${strength.value}%`;
    if(shoulders)status.value+=` · 左/右肩调整顶点：${shoulders.counts.join(' / ')}`;
    pause.disabled=false;save.disabled=!!layers && preview.value!=='both';
  }catch(e){reset();report(e);}
}
el('run').onclick=play;
document.querySelector('form')!.onsubmit=e=>{
  e.preventDefault();const text=el<HTMLInputElement>('query').value.toLowerCase().trim();
  // 已选呼吸 BVH 时，检索“呼吸”不能被内置的自然站立标签抢先匹配。
  if(breath.checked && /呼吸|breath/.test(text)){play();return;}
  const i=motions.findIndex(m=>[m.label,...m.tags].some(t=>text.includes(t.toLowerCase())));
  if(i<0){status.value='没有匹配的动作，请从动作库选择';return;}
  clips.selectedIndex=i;change();play();
};
pause.onclick=()=>{
  if(!action)return;
  action.paused=!action.paused;
  if(overlay)overlay.paused=action.paused;
  pause.textContent=action.paused?'继续':'暂停';
};
save.onclick=async()=>{
  if(!action||!target||!mixer||!output)return;
  const current=action, time=current.time, paused=current.paused, root=target.root;
  const clip=output, actions=overlay?[current,overlay]:[current];
  mixer.stopAllAction();
  const panel=document.querySelector('aside')!;panel.inert=true;
  try{
    root.updateMatrixWorld(true);
    const data=await new GLTFExporter().parseAsync(root,{binary:true,animations:[clip],onlyVisible:false});
    if(!(data instanceof ArrayBuffer))throw Error('导出失败');
    const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([data]));a.download='retarget.glb';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),30000);
  }catch(e){report(e);}finally{
    panel.inert=false;
    for(const layer of actions){layer.play();layer.time=time;layer.paused=paused;}
    mixer.update(0);
  }
};

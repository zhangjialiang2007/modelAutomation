import * as T from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { readBvh } from './bvhDocument';
import { jointMove } from './jointEditor';

export function bvhTab(view:HTMLElement,modelControls:OrbitControls,send:(text:string,name:string)=>void){
  const aside=document.querySelector('aside')!,model=document.createElement('div');
  model.append(...Array.from(aside.childNodes));
  const nav=document.createElement('nav'),panel=document.createElement('div');
  nav.innerHTML='<button>模型仓库</button><button>BVH 编辑</button>';
  const [models,edit]=nav.querySelectorAll('button');
  panel.innerHTML=`<h1>BVH 骨架编辑</h1><p>源动作 · 静态偏移编辑</p>
    <label>打开 BVH<input type="file" accept=".bvh"></label><output role="status">请选择本地 BVH 文件</output>
    <fieldset disabled><label>选中关节<select></select></label><output></output>
    <label>新关节名称<input placeholder="例如 LeftShoulderHelper"></label>
    <footer><button>添加子骨</button><button>在上方插入</button></footer>
    <footer><button class="secondary">删除关节</button><button class="secondary">撤销</button></footer>
    <p>拖动圆点调整位置，拖动空白处旋转视角。新增骨骼初始旋转为零，删除会移除该骨的动作通道。</p>
    <button>导出新 BVH</button><button>发送到模型仓库并生成</button></fieldset>`;
  aside.append(nav,model,panel);
  const style=document.createElement('style');
  style.textContent='nav{display:flex;gap:4px;margin-bottom:16px}nav button,.secondary{background:#26364d;color:#c2d4ed}nav button[aria-pressed=true]{background:#78e3cc;color:#102233}fieldset{border:0;padding:0;margin:0;min-width:0}aside [hidden]{display:none!important}';
  aside.append(style);
  const [file,name]=panel.querySelectorAll('input'),[message,offset]=panel.querySelectorAll('output');
  const list=panel.querySelector('select')!,fields=panel.querySelector('fieldset')!;
  const [add,insert,remove,undo,download,apply]=panel.querySelectorAll('button');
  const scene=new T.Scene(),camera=new T.PerspectiveCamera(38,1,.01,1000);
  const surface=document.createElement('div');surface.style.cssText='position:absolute;inset:0;overflow:hidden;touch-action:none;z-index:2';view.append(surface);
  style.textContent+='section:has(> .bvh-active)>div:not(.bvh-active){visibility:hidden}';
  const controls=new OrbitControls(camera,surface);
  let doc:ReturnType<typeof readBvh>|undefined, selected:T.Bone,helper:T.SkeletonHelper|undefined;
  let filename='',cancel:(()=>void)|undefined;
  const dots=new Map<T.Bone,HTMLSpanElement>(),history:Array<()=>void>=[];
  const pose=document.createElement('button'),workspace=document.createElement('div');
  pose.textContent='动作编辑';models.after(pose);aside.append(workspace);
  function switchTo(active:boolean,posing=false){
    if(!workspace.hidden&&!posing)workspace.dispatchEvent(new Event('leave'));
    cancel?.();panel.hidden=surface.hidden=!active;model.hidden=active||posing;modelControls.enabled=!active;
    workspace.hidden=!posing;pose.setAttribute('aria-pressed',String(posing));
    if(posing)workspace.dispatchEvent(new Event('enter'));
    surface.classList.toggle('bvh-active',active);
    models.setAttribute('aria-pressed',String(!active&&!posing));edit.setAttribute('aria-pressed',String(active));aside.scrollTop=0;
  }
  pose.onclick=()=>{if(workspace.hidden)switchTo(false,true);};
  models.onclick=()=>switchTo(false);edit.onclick=()=>switchTo(true);switchTo(false);
  workspace.id='poseWorkspace';workspace.addEventListener('done',()=>switchTo(false));
  function info(){
    if(!doc)return;
    offset.value='OFFSET  '+selected.position.toArray().map(n=>n.toFixed(3)).join('  ');
    message.value=`${doc.frames} 帧 · ${(1/doc.dt).toFixed(2)} fps · ${dots.size} 个关节`;
    remove.disabled=insert.disabled=selected===doc.root;undo.disabled=!history.length;
  }
  function select(b:T.Bone){
    selected=b;list.value=b.uuid;
    dots.forEach((dot,joint)=>{dot.style.background=joint===b?'#ffbd68':'#78e3cc';dot.style.zIndex=joint===b?'1':'0';});info();
  }
  list.onchange=()=>select([...dots.keys()].find(b=>b.uuid===list.value)!);
  function drag(e:PointerEvent,b:T.Bone,dot:HTMLElement){
    e.stopPropagation();if(!doc||cancel||e.button!==0)return;
    select(b);dot.setPointerCapture(e.pointerId);
    const move=jointMove(doc.root,b),origin=b.getWorldPosition(new T.Vector3());
    const plane=new T.Plane().setFromNormalAndCoplanarPoint(camera.getWorldDirection(new T.Vector3()),origin);
    const ray=new T.Raycaster();
    function hit(event:PointerEvent){
      const r=surface.getBoundingClientRect();
      ray.setFromCamera(new T.Vector2((event.clientX-r.left)*2/r.width-1,1-(event.clientY-r.top)*2/r.height),camera);
      return ray.ray.intersectPlane(plane,new T.Vector3());
    }
    const diff=origin.sub(hit(e)!);let moved=false;
    function end(commit:boolean){
      dot.onpointermove=dot.onpointerup=dot.onlostpointercapture=dot.onpointercancel=null;
      if(dot.hasPointerCapture(e.pointerId))dot.releasePointerCapture(e.pointerId);
      if(moved){if(commit)history.push(()=>{move.undo();select(b);});else move.undo();}
      cancel=undefined;info();
    }
    cancel=()=>end(false);
    dot.onpointermove=event=>{if(event.pointerId!==e.pointerId)return;const p=hit(event);if(p){move.move(p.add(diff));moved=true;info();}};
    dot.onpointerup=event=>{if(event.pointerId===e.pointerId)end(true);};
    dot.onlostpointercapture=dot.onpointercancel=cancel;
  }
  function rebuild(current:T.Bone,fit=false){
    if(!doc)return;
    if(helper){scene.remove(helper);helper.dispose();}
    scene.clear();scene.add(doc.root);doc.root.updateMatrixWorld(true);
    helper=new T.SkeletonHelper(doc.root);scene.add(helper);
    dots.clear();list.replaceChildren();surface.replaceChildren();
    const bounds=new T.Box3();
    for(const bone of doc.joints()){
      bounds.expandByPoint(bone.getWorldPosition(new T.Vector3()));
      list.add(new Option(bone.name,bone.uuid));
      const dot=document.createElement('span');dot.title=bone.name;
      dot.style.cssText='position:absolute;top:0;left:0;width:13px;height:13px;border-radius:50%;border:2px solid #101622;cursor:grab;touch-action:none';
      dot.onpointerdown=e=>drag(e,bone,dot);surface.append(dot);dots.set(bone,dot);
    }
    if(fit){
      const size=bounds.getSize(new T.Vector3()).length()||1;
      bounds.getCenter(controls.target);camera.position.copy(controls.target);camera.position.z+=size*1.75;
      camera.near=size/1000;camera.far=size*100;controls.update();
    }
    fields.disabled=false;select(current);
  }
  function report(error:unknown){message.value=error instanceof Error?error.message:String(error);}
  file.onchange=async()=>{
    const input=file.files?.[0];if(!input)return;
    file.disabled=true;
    try{
      const parsed=readBvh(await input.text());cancel?.();doc=parsed;history.length=0;
      filename=input.name.replace(/\.bvh$/i,'')+'-edited.bvh';rebuild(doc.root,true);
    }catch(error){report(error);}finally{file.disabled=false;file.value='';}
  };
  function change(kind:'add'|'insert'|'remove'){
    if(!doc)return;cancel?.();
    if(kind==='remove'&&!confirm(`删除 ${selected.name} 及其动作通道？子关节会接到父级，动画可能改变。`))return;
    try{
      const old=selected,parent=old.parent!,children=[...old.children],positions=[old,...children].map(o=>o.position.clone());
      const next=kind==='remove'?doc.remove(old):doc.add(old,name.value.trim(),kind==='insert');
      history.push(()=>{
        if(kind==='remove'){
          doc!.restore(old,parent as T.Bone);
        }else doc!.remove(next);
        for(const child of children)old.add(child);
        [old,...children].forEach((o,i)=>o.position.copy(positions[i]));rebuild(old);
      });
      name.value='';rebuild(next);
    }catch(error){report(error);}
  }
  add.onclick=()=>change('add');insert.onclick=()=>change('insert');remove.onclick=()=>change('remove');
  undo.onclick=()=>{cancel?.();history.pop()?.();info();};
  download.onclick=()=>{
    if(!doc)return;
    const link=document.createElement('a');link.download=filename;
    link.href=URL.createObjectURL(new Blob([doc.write()],{type:'text/plain;charset=utf-8'}));link.click();
    setTimeout(()=>URL.revokeObjectURL(link.href),30000);
  };
  apply.onclick=()=>{
    if(!doc)return;
    try{send(doc.write(),filename);switchTo(false);}catch(error){report(error);}
  };
  const point=new T.Vector3();
  return (renderer:T.WebGLRenderer)=>{
    if(panel.hidden)return false;
    const w=view.clientWidth,h=view.clientHeight;
    camera.aspect=w/Math.max(h,1);camera.updateProjectionMatrix();renderer.render(scene,camera);
    dots.forEach((dot,b)=>{
      point.setFromMatrixPosition(b.matrixWorld).project(camera);dot.hidden=Math.abs(point.z)>1;
      dot.style.transform=`translate(${(point.x+1)*w/2-6.5}px,${(1-point.y)*h/2-6.5}px)`;
    });return true;
  };
}

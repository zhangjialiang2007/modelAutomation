import * as T from 'three';
import type { Rig } from './retarget';

// 从按下时的矩阵计算每次移动，避免拖动过程中累计误差。
export function jointMove(root:T.Object3D,bone:T.Bone){
  root.updateWorldMatrix(true,true);
  const parent=bone.parent!;
  const start=bone.position.clone(), world=bone.matrixWorld.clone();
  const children=bone.children.map(child=>({child,local:child.position.clone(),world:child.getWorldPosition(new T.Vector3())}));
  const bindings=new Map<T.Matrix4,T.Matrix4>();
  root.traverse(node=>{
    if(!(node instanceof T.SkinnedMesh))return;
    const skin=node.skeleton;
    skin.bones.forEach((joint,i)=>{
      if(joint===bone)bindings.set(skin.boneInverses[i],skin.boneInverses[i].clone());
    });
  });
  return {
    move(point:T.Vector3){
      bone.position.copy(parent.worldToLocal(point.clone()));
      bone.updateWorldMatrix(true,false);
      const inverse=bone.matrixWorld.clone().invert();
      for(const c of children)c.child.position.copy(c.world).applyMatrix4(inverse);
      const correction=inverse.multiply(world);
      bindings.forEach((original,current)=>current.multiplyMatrices(correction,original));
      bone.updateMatrixWorld(true);
    },
    undo(){
      bone.position.copy(start);
      for(const c of children)c.child.position.copy(c.local);
      bindings.forEach((original,current)=>current.copy(original));
      bone.updateMatrixWorld(true);
    }
  };
}

export function jointEditor(canvas:HTMLCanvasElement,camera:T.Camera,anchor:HTMLElement,stop:()=>void,show:(active:boolean)=>void,onEdit:(edited:boolean)=>void){
  const layer=document.createElement('div');
  layer.style.cssText='position:absolute;inset:0;pointer-events:none;overflow:hidden';
  canvas.after(layer);
  const panel=document.createElement('div');
  panel.innerHTML='<label><input type="checkbox" disabled> 拖动目标模型骨骼点</label><output hidden></output><div hidden><p>拖动圆点调整目标关节，不修改 BVH。播放时使用调整后的位置；全部还原后恢复原旋转模式。</p><output></output><footer><button type="button">撤销</button><button type="button">全部还原</button></footer></div>';
  anchor.after(panel);
  const toggle=panel.querySelector('input')!, tools=panel.querySelector('div')!;
  const [notice,name]=panel.querySelectorAll('output');
  const [undo,restore]=panel.querySelectorAll('button');
  const history:Array<()=>void>=[];
  const markers=new Map<T.Bone,HTMLSpanElement>();
  const ray=new T.Raycaster(),point=new T.Vector3();
  let cancel:(()=>void)|undefined;
  function refresh(){
    undo.disabled=restore.disabled=notice.hidden=!history.length;
    notice.value=history.length?`重定向目标：手动调整后的骨架（${history.length} 次调整）`:'';
    onEdit(history.length>0);
  }
  undo.onclick=()=>{cancel?.();history.pop()?.();refresh();};
  restore.onclick=()=>{cancel?.();while(history.length)history.pop()!();refresh();};
  function close(){
    cancel?.();toggle.checked=false;tools.hidden=layer.hidden=true;show(false);
  }
  toggle.onchange=()=>{
    if(!toggle.checked){close();return;}
    stop();toggle.checked=true;tools.hidden=layer.hidden=false;show(true);refresh();
  };
  function update(){
    if(!toggle.checked)return;
    camera.updateMatrixWorld();
    const w=canvas.clientWidth,h=canvas.clientHeight;
    markers.forEach((dot,bone)=>{
      point.setFromMatrixPosition(bone.matrixWorld).project(camera);
      dot.hidden=point.z< -1||point.z>1;
      dot.style.transform=`translate(${(point.x+1)*w/2-6}px,${(1-point.y)*h/2-6}px)`;
    });
  }
  function load(rig:Rig){
    close();history.length=0;refresh();markers.clear();layer.replaceChildren();toggle.disabled=false;name.value='';
    for(const bone of rig.bones){
      if(!bone.parent||!bone.matrixAutoUpdate||bone.children.some(c=>!c.matrixAutoUpdate))continue;
      const dot=document.createElement('span');dot.title=bone.name||'未命名关节';
      dot.style.cssText='position:absolute;top:0;left:0;width:12px;height:12px;border:2px solid #102233;border-radius:50%;background:#78e3cc;pointer-events:auto;cursor:grab;touch-action:none';
      layer.append(dot);markers.set(bone,dot);
      dot.onpointerenter=()=>{if(!cancel)name.value=dot.title;};
      dot.onpointerdown=e=>{
        if(cancel||e.button!==0)return;
        e.preventDefault();dot.setPointerCapture(e.pointerId);
        const edit=jointMove(rig.root,bone),origin=bone.getWorldPosition(new T.Vector3());
        const plane=new T.Plane().setFromNormalAndCoplanarPoint(camera.getWorldDirection(new T.Vector3()),origin);
        function hit(event:PointerEvent){
          const r=canvas.getBoundingClientRect();
          ray.setFromCamera(new T.Vector2(2*(event.clientX-r.left)/r.width-1,1-2*(event.clientY-r.top)/r.height),camera);
          return ray.ray.intersectPlane(plane,new T.Vector3());
        }
        const offset=origin.sub(hit(e)!);let moved=false;
        dot.style.background='#ffbc53';name.value=dot.title;
        function finish(commit:boolean){
          dot.onpointermove=dot.onpointerup=dot.onpointercancel=dot.onlostpointercapture=null;
          if(dot.hasPointerCapture(e.pointerId))dot.releasePointerCapture(e.pointerId);
          if(moved){if(commit)history.push(edit.undo);else edit.undo();}
          dot.style.background='#78e3cc';cancel=undefined;refresh();
        }
        cancel=()=>finish(false);
        dot.onpointermove=event=>{
          if(event.pointerId!==e.pointerId)return;
          const p=hit(event);if(!p)return;
          edit.move(p.add(offset));moved=true;
        };
        dot.onpointerup=event=>{if(event.pointerId===e.pointerId)finish(true);};
        dot.onpointercancel=dot.onlostpointercapture=cancel;
      };
    }
  }
  return {load,update,close,get active(){return toggle.checked;}};
}

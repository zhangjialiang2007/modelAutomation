import * as T from 'three';
import type { Rig } from './retarget';

export function prepareShoulders(rig:Rig, fraction=.2, range=1, smooth=true){
  const undo:Array<()=>void>=[];
  const restore=()=>{
    while(undo.length)undo.pop()!();
    rig.root.updateMatrixWorld(true);
  };
  try{
    rig.root.updateMatrixWorld(true);
    const joints=['left','right'].map(side=>{
      const arm=rig.map.get(side+'UpperArm'), parent=arm?.parent;
      if(!arm||!(parent instanceof T.Bone)||!arm.matrixAutoUpdate||!arm.position.lengthSq())
        throw Error('肩段缺失或长度为零，请检查映射或选择原上臂关节');
      const offset=arm.position.clone(), index=parent.children.indexOf(arm);
      const helper=new T.Bone();helper.name=side+'ShoulderHelper';
      helper.position.copy(offset).multiplyScalar(fraction);
      parent.add(helper);helper.add(arm);arm.position.copy(offset).sub(helper.position);
      undo.push(()=>{
        parent.remove(helper);parent.add(arm);arm.position.copy(offset);
        parent.children.splice(parent.children.indexOf(arm),1);parent.children.splice(index,0,arm);
      });
      const center=helper.getWorldPosition(new T.Vector3());
      const end=arm.getWorldPosition(new T.Vector3());
      const radius=end.distanceTo(parent.getWorldPosition(new T.Vector3()))*range;
      return {arm,parent,helper,center:center.lerp(end,.5),radius,count:0};
    });
    rig.root.updateMatrixWorld(true);
    rig.root.traverse(mesh=>{
      if(!(mesh instanceof T.SkinnedMesh))return;
      const geometry=mesh.geometry, skeleton=mesh.skeleton;
      const {skinIndex,skinWeight,position}=geometry.attributes;
      if(!skinIndex||!skinWeight||skinWeight.itemSize!==4||skinIndex.itemSize!==4)return;
      const bones=skeleton.bones.slice(), inverses=skeleton.boneInverses.slice();
      const patches=[];
      for(const joint of joints){
        const a=bones.indexOf(joint.arm), p=bones.indexOf(joint.parent);
        if(a<0&&p<0)continue;
        // 由已有逆绑定矩阵推导新骨的绑定空间，保留模型根节点的导入变换。
        const donor=a>=0?a:p;
        const inverse=joint.helper.matrixWorld.clone().invert().multiply(bones[donor].matrixWorld).multiply(inverses[donor]);
        patches.push({joint,a,p,id:bones.length});bones.push(joint.helper);inverses.push(inverse);
      }
      if(!patches.length)return;
      const indices=new T.Uint16BufferAttribute(new Uint16Array(position.count*4),4);
      const weights=new T.Float32BufferAttribute(new Float32Array(position.count*4),4);
      const point=new T.Vector3();let changed=false;
      for(let i=0;i<position.count;i++){
        const start=i*4;
        for(let k=0;k<4;k++){
          indices.array[start+k]=skinIndex.getComponent(i,k);
          weights.array[start+k]=skinWeight.getComponent(i,k);
        }
        for(const {joint,a,p,id} of patches){
          let eligible=false;
          for(let k=start;k<start+4;k++)if(weights.array[k]&&(indices.array[k]===a||indices.array[k]===p))eligible=true;
          if(!eligible)continue;
          mesh.getVertexPosition(i,point).applyMatrix4(mesh.matrixWorld);
          const t=1-point.distanceTo(joint.center)/joint.radius;
          if(t<=0)continue;
          const share=.8*(smooth?T.MathUtils.smoothstep(t,0,1):t);
          let moved=0, slot=-1;
          for(let k=start;k<start+4;k++){
            if(!weights.array[k])slot=k;
            if(indices.array[k]===a||indices.array[k]===p){
              moved+=weights.array[k]*share;weights.array[k]*=1-share;
            }
          }
          // 四槽已满时仅合并肩部影响，不丢弃胸、颈等其他关节权重。
          if(slot<0){
            for(let k=start;k<start+4;k++)if((indices.array[k]===a||indices.array[k]===p)&&(slot<0||weights.array[k]<weights.array[slot]))slot=k;
            if(moved<=weights.array[slot]){
              for(let k=0;k<4;k++)weights.array[start+k]=skinWeight.getComponent(i,k);
              continue;
            }
            moved+=weights.array[slot];
          }
          indices.array[slot]=id;weights.array[slot]=moved;
          joint.count++;changed=true;break;
        }
      }
      if(!changed)return;
      const copy=geometry.clone(), skin=new T.Skeleton(bones,inverses);
      copy.setAttribute('skinIndex',indices);copy.setAttribute('skinWeight',weights);
      mesh.geometry=copy;mesh.skeleton=skin;
      undo.push(()=>{mesh.geometry=geometry;mesh.skeleton=skeleton;copy.dispose();skin.dispose();});
    });
    if(joints.some(j=>!j.count))throw Error('肩部没有可分配的蒙皮权重，请增大过渡范围或切换原上臂关节');
    return {restore,helpers:joints.map(j=>j.helper),counts:joints.map(j=>j.count)};
  }catch(error){restore();throw error;}
}

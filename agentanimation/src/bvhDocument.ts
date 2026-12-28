import * as T from 'three';

type Channels={names:string[],first:number};
const rotation=['Zrotation','Xrotation','Yrotation'];
const validName=(name:string)=>!!name&&!/[\s{}.[\]\/]/.test(name);

export function readBvh(text:string){
  const tokens=text.match(/[^\s{}]+|[{}]/g)??[];
  let index=0,width=0;
  function take(expected?:string){
    const token=tokens[index++];
    if(!token||(expected&&token!==expected))throw Error(`BVH 格式错误：${expected??'数据不完整'}（第 ${index} 项）`);
    return token;
  }
  function number(){const n=Number(take());if(!Number.isFinite(n))throw Error('BVH 包含无效数字');return n;}
  const tracks=new Map<T.Bone,Channels>(),names=new Set<string>();
  function parse(depth:number):T.Bone{
    if(depth>256)throw Error('骨架层级过深');
    const end=tokens[index]==='End';
    take(end?'End':depth?'JOINT':'ROOT');
    const bone=new T.Bone();bone.name=take(end?'Site':undefined);
    if(!end){
      if(!validName(bone.name)||names.has(bone.name))throw Error('关节名称重复或包含不支持的字符：'+bone.name);
      names.add(bone.name);
    }
    take('{');take('OFFSET');bone.position.set(number(),number(),number());
    if(!end){
      take('CHANNELS');const count=number();
      if(!Number.isInteger(count)||count<1||count>6)throw Error('无效通道数');
      const channels=Array.from({length:count},()=>take());
      if(channels.some(c=>! /^[XYZ](rotation|position)$/.test(c)))throw Error('不支持的 BVH 通道');
      tracks.set(bone,{names:channels,first:width});width+=count;
      while(tokens[index]!=='}')bone.add(parse(depth+1));
    }
    take('}');return bone;
  }
  take('HIERARCHY');const root=parse(0);take('MOTION');take('Frames:');const frames=number();
  take('Frame');take('Time:');const dt=number();
  if(!Number.isSafeInteger(frames)||frames<1||dt<=0||tokens.length-index!==width*frames)throw Error('帧数、帧间隔或通道数据长度错误');
  const data=Float64Array.from({length:frames*width},()=>number());
  function joints(){const list:T.Bone[]=[];root.traverse(o=>{if(o instanceof T.Bone&&tracks.has(o))list.push(o);});return list;}
  function add(parent:T.Bone,name:string,insert:boolean){
    if(!validName(name)||names.has(name))throw Error('请填写唯一关节名，不含空格或路径符号');
    if(insert&&parent===root)throw Error('不能在根骨之前插入');
    const b=new T.Bone();b.name=name;
    if(insert){
      b.position.copy(parent.position).multiplyScalar(.5);
      parent.position.sub(b.position);parent.parent!.add(b);b.add(parent);
    }else{
      const tip=parent.children.find(c=>!tracks.has(c as T.Bone));
      if(tip){b.position.copy(tip.position).multiplyScalar(.5);tip.position.sub(b.position);b.add(tip);}
      else b.position.set(0,Math.max(parent.position.length(),parent.children[0]?.position.length()??0,1)*.5,0);
      parent.add(b);
    }
    names.add(name);tracks.set(b,{names:rotation,first:-1});return b;
  }
  const removed=new WeakMap<T.Bone,Channels>();
  function restore(b:T.Bone,parent:T.Bone){
    tracks.set(b,removed.get(b)!);names.add(b.name);parent.add(b);
  }
  function remove(b:T.Bone){
    if(tracks.has(b))removed.set(b,tracks.get(b)!);
    if(b===root||!b.parent)throw Error('根骨不能删除');
    const parent=b.parent as T.Bone;
    parent.remove(b);
    const children=[...b.children].filter(c=>tracks.has(c as T.Bone)||!parent.children.length);
    for(const c of children){c.position.add(b.position);parent.add(c);}
    tracks.delete(b);names.delete(b.name);return parent;
  }
  function write(){
    const lines=['HIERARCHY'],columns:number[]=[];
    function emit(b:T.Bone,indent:string){
      const track=tracks.get(b),tab=indent+'  ';
      lines.push(indent+(track?(b===root?'ROOT ':'JOINT ')+b.name:'End Site'),indent+'{',tab+'OFFSET '+b.position.toArray().join(' '));
      if(track){
        lines.push(tab+'CHANNELS '+track.names.length+' '+track.names.join(' '));
        track.names.forEach((_,i)=>columns.push(track.first<0?-1:track.first+i));
        for(const child of b.children)emit(child as T.Bone,tab);
        if(!b.children.length)emit(new T.Bone(),tab);
      }
      lines.push(indent+'}');
    }
    emit(root,'');lines.push('MOTION','Frames: '+frames,'Frame Time: '+dt);
    for(let i=0;i<frames;i++)lines.push(columns.map(c=>c<0?0:data[i*width+c]).join(' '));
    return lines.join('\n')+'\n';
  }
  return {root,joints,frames,dt,add,remove,restore,write};
}

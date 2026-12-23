import * as THREE from 'three';
import { roleForBone } from './boneRoles';
import {
  createDefaultTuning,
  HUMANOID_SKELETON_ROLES,
  type AnimationAction,
  type AnimationMode,
  type AnimationPlan,
  type AnimationTuning,
  type SkeletonPlan,
  type SkeletonRole,
  type SkeletonStructure,
} from './types';

export const ACTION_LABELS: Record<AnimationAction, string> = {
  wave: '挥手',
  walk: '行走',
  run: '跑步',
  jump: '跳跃',
  turn: '转身',
  idle: '待机',
  stop: '停止',
};

function detectAction(text: string): AnimationAction {
  if (/停止|暂停|reset|stop/i.test(text)) return 'stop';
  if (/跑|奔|run|sprint/i.test(text)) return 'run';
  if (/走|步行|walk/i.test(text)) return 'walk';
  if (/挥手|招手|摆手|wave/i.test(text)) return 'wave';
  if (/跳|jump|hop/i.test(text)) return 'jump';
  if (/转身|旋转|转一圈|turn|rotate/i.test(text)) return 'turn';
  return 'idle';
}

const NODE_HINT_PATTERN = /节点|关节|转轴|铰链|部件|齿轮|叶片|尾巴|tail|joint|pivot|hinge|part/i;

function nodeKeywordsFor(text: string): string[] {
  const keywords: string[] = [];
  if (/尾巴|tail/i.test(text)) keywords.push('tail', '尾巴');
  if (/关节|转轴|铰链|joint|pivot|hinge/i.test(text)) keywords.push('joint', 'pivot', '转轴', '关节');
  if (/齿轮|叶片|部件|part/i.test(text)) keywords.push('gear', 'part', '齿轮', '叶片', '部件');
  if (/节点|node/i.test(text)) keywords.push('node', '节点');
  return keywords.length ? keywords : ['joint', 'pivot', '转轴', '关节'];
}

/** 描述里出现节点/关节等线索时驱动普通节点；其余沿用骨骼或整体变换规则。 */
function modeFor(action: AnimationAction, text: string): AnimationMode {
  if (NODE_HINT_PATTERN.test(text)) return 'node';
  return action === 'wave' || action === 'walk' || action === 'run' ? 'skeleton' : 'transform';
}

function keywordsFor(action: AnimationAction): string[] {
  switch (action) {
    case 'wave':
      return ['arm', 'hand', 'shoulder', '臂', '手', '肩'];
    case 'walk':
    case 'run':
      return ['leg', 'thigh', 'calf', 'foot', 'arm', '腿', '脚', '臂'];
    case 'jump':
      return ['leg', 'foot', 'root', '腿', '脚'];
    case 'turn':
      return ['root', 'spine', '躯干'];
    default:
      return [];
  }
}

export function parsePrompt(prompt: string): AnimationPlan {
  const text = prompt.trim().toLowerCase();
  const action = detectAction(text);

  const durationMatch = text.match(/(\d+(?:\.\d+)?)\s*(?:秒|s\b)/);
  const duration = Math.min(30, Math.max(0.5, durationMatch ? Number(durationMatch[1]) : 4));

  const speedMatch = text.match(/(\d+(?:\.\d+)?)\s*倍/);
  let speed = speedMatch ? Number(speedMatch[1]) : 1;
  if (/很快|飞快|快一点|快些|fast|quick/i.test(text)) speed = Math.max(speed, 1.5);
  if (/很慢|慢一点|慢些|slow/i.test(text)) speed = Math.min(speed, 0.6);

  const loop = /循环|一直|重复|loop|repeat/i.test(text) || action === 'walk' || action === 'run';

  const mode = modeFor(action, text);
  return {
    action,
    mode,
    duration,
    loop,
    speed,
    boneKeywords: keywordsFor(action),
    ...(mode === 'node' ? { nodeKeywords: nodeKeywordsFor(text) } : {}),
    message: `已识别动作：${ACTION_LABELS[action]}${mode === 'node' ? '（节点）' : ''}`,
  };
}

/**
 * 当前构建页只支持人形，因此始终返回标准人形骨架；
 * 描述不再决定“只建哪些骨骼”，避免出现缺手缺脚的半成品骨架。
 */
export function rolesForDescription(_description: string): SkeletonRole[] {
  return [...HUMANOID_SKELETON_ROLES];
}

const ROLE_NAMES: Record<SkeletonRole, string> = {
  hips: '骨盆',
  spine: '脊柱',
  head: '头部',
  leftClavicle: '左锁骨',
  rightClavicle: '右锁骨',
  leftUpperArm: '左上臂',
  rightUpperArm: '右上臂',
  leftForearm: '左前臂',
  rightForearm: '右前臂',
  leftHand: '左手',
  rightHand: '右手',
  leftThigh: '左大腿',
  rightThigh: '右大腿',
  leftCalf: '左小腿',
  rightCalf: '右小腿',
  leftFoot: '左脚',
  rightFoot: '右脚',
  leftArm: '左臂',
  rightArm: '右臂',
  leftLeg: '左腿',
  rightLeg: '右腿',
};

export function describeRoles(roles: SkeletonRole[]): string {
  return roles.map((role) => ROLE_NAMES[role]).join('、');
}

/** 本地兜底：把第一步描述解析为骨架构建计划。 */
export function parseSkeletonDescription(description: string): SkeletonPlan {
  const text = description.trim().toLowerCase();
  const roles = rolesForDescription(text);
  const keywords =
    actionKeywordForRoles(roles);

  return {
    roles,
    boneKeywords: keywords,
    constraints: { keepHeadOnSpine: true, preferFullSkeleton: true },
    bindPose: /a.?姿|a.?pose/i.test(text) ? 'A' : 'T',
    message: `人形标准骨架：${describeRoles(roles)}`,
    source: 'local',
  };
}

function actionKeywordForRoles(roles: SkeletonRole[]): string[] {
  const keywords = ['hips', 'pelvis', '骨盆', 'spine', '脊柱', 'torso', '躯干'];
  if (roles.includes('head')) keywords.push('head', 'neck', '头', '颈');
  if (roles.some((role) => /Arm|Clavicle|Hand/i.test(role))) {
    keywords.push('clavicle', 'upperarm', 'forearm', 'arm', 'shoulder', 'hand', '锁骨', '臂', '肩', '手');
  }
  if (roles.some((role) => /Leg|Thigh|Calf|Foot/i.test(role))) {
    keywords.push('thigh', 'calf', 'foot', 'leg', '大腿', '小腿', '脚', '腿');
  }
  return keywords;
}

export interface StructureFeedback {
  structure: SkeletonStructure;
  message: string;
  changed: boolean;
  /** 相对上一次的手臂位置增量，单位为模型尺度比例。 */
  armDelta: [number, number];
  /** 调整后的腿部累计长度倍率：[大腿, 小腿]。 */
  legScale: [number, number];
}

/** 对已构建骨架做增量调整，不重建骨骼节点。 */
export function applyStructureFeedback(
  structure: SkeletonStructure,
  feedback: string,
): StructureFeedback {
  const text = feedback.trim().toLowerCase();
  let [offsetX, offsetY] = structure.armOffset;
  let [thighScale, calfScale] = structure.legScale ?? [1, 1];
  let preferredArm = structure.preferredArm;
  const changes: string[] = [];

  if (/手臂.*高|抬高|举高/.test(text)) {
    offsetY += 0.08;
    changes.push('手臂上移');
  }
  if (/手臂.*低|放低|降低/.test(text)) {
    offsetY -= 0.08;
    changes.push('手臂下移');
  }
  if (/手臂.*外|分开|张开/.test(text)) {
    offsetX += 0.06;
    changes.push('手臂外移');
  }
  if (/手臂.*内|收拢/.test(text)) {
    offsetX -= 0.06;
    changes.push('手臂内移');
  }
  if (/左手|左边/.test(text)) {
    preferredArm = 'left';
    changes.push('优先左手');
  }
  if (/右手|右边/.test(text)) {
    preferredArm = 'right';
    changes.push('优先右手');
  }

  // 大腿/小腿长度：缩短时把对应子关节向父关节收拢，加长时反向拉伸。
  const shorter = /变短|缩短|短一点|短一些|短些/.test(text);
  const longer = /变长|加长|长一点|长一些|长些|增长/.test(text);
  const direction = shorter === longer ? 0 : shorter ? -1 : 1;
  if (direction !== 0) {
    const factor = direction < 0 ? 0.8 : 1.25;
    const mentionsThigh = /大腿/.test(text);
    const mentionsCalf = /小腿/.test(text);
    if (mentionsThigh) {
      thighScale *= factor;
      changes.push(direction < 0 ? '大腿骨缩短' : '大腿骨加长');
    }
    if (mentionsCalf) {
      calfScale *= factor;
      changes.push(direction < 0 ? '小腿骨缩短' : '小腿骨加长');
    }
    if (!mentionsThigh && !mentionsCalf && /腿/.test(text)) {
      thighScale *= factor;
      calfScale *= factor;
      changes.push(direction < 0 ? '腿部缩短' : '腿部加长');
    }
  }

  if (/重置|恢复默认/.test(text)) {
    offsetX = 0;
    offsetY = 0;
    thighScale = 1;
    calfScale = 1;
    preferredArm = 'auto';
    changes.push('结构改进已重置');
  }

  offsetX = THREE.MathUtils.clamp(offsetX, -0.3, 0.3);
  offsetY = THREE.MathUtils.clamp(offsetY, -0.3, 0.3);
  thighScale = THREE.MathUtils.clamp(thighScale, 0.45, 1.8);
  calfScale = THREE.MathUtils.clamp(calfScale, 0.45, 1.8);

  if (!changes.length) {
    return {
      structure,
      message: '未识别到结构调整意见，可试：大腿骨变短 / 小腿加长 / 手臂位置高一点',
      changed: false,
      armDelta: [0, 0],
      legScale: [thighScale, calfScale],
    };
  }

  return {
    structure: {
      ...structure,
      version: structure.version + 1,
      preferredArm,
      armOffset: [offsetX, offsetY],
      legScale: [thighScale, calfScale],
      message: changes.join('，'),
    },
    message: changes.join('，'),
    changed: true,
    armDelta: [offsetX - structure.armOffset[0], offsetY - structure.armOffset[1]],
    legScale: [thighScale, calfScale],
  };
}

const ACTION_PATTERN = /挥手|招手|摆手|wave|跑|奔|run|sprint|走|步行|walk|跳|jump|hop|转身|旋转|turn|rotate|停止|暂停|stop|待机|idle/i;
const TWEAK_PATTERN = /幅度|大一点|小一点|夸张|轻柔|快一点|慢一点|快些|慢些|左手|右手|左边|右边|抬高|举高|放低|高一点|低一点|循环|重新|重置/i;

/** 判断输入是全新动作请求（而非对当前动作的改进）。 */
export function isActionRequest(text: string): boolean {
  return ACTION_PATTERN.test(text) && !TWEAK_PATTERN.test(text);
}

/** 把用户的改进意见增量应用到当前动作，返回可直接重新生成的新参数。 */
export function applyFeedback(
  plan: AnimationPlan,
  tuning: AnimationTuning,
  feedback: string,
): { plan: AnimationPlan; tuning: AnimationTuning; message: string } {
  const text = feedback.trim().toLowerCase();

  if (isActionRequest(text)) {
    const nextPlan = parsePrompt(text);
    return {
      plan: nextPlan,
      tuning: createDefaultTuning(),
      message: `已切换动作：${ACTION_LABELS[nextPlan.action]}`,
    };
  }

  // 改进只能在前一次结果上增量累加；回退类措辞不再修改参数，统一引导到「重置」。
  if (/重新|重置|恢复默认/.test(text)) {
    return { plan, tuning, message: '改进只能继续增量调整，如需清空请点击重置' };
  }

  const nextPlan = { ...plan };
  const nextTuning = { ...tuning };
  const changes: string[] = [];
  const clamp = THREE.MathUtils.clamp;

  if (/幅度大|大一点|夸张|明显一点/.test(text)) {
    nextTuning.amplitude = clamp(nextTuning.amplitude * 1.3, 0.2, 3);
    changes.push('幅度增大');
  }
  if (/幅度小|小一点|轻柔|收敛/.test(text)) {
    nextTuning.amplitude = clamp(nextTuning.amplitude * 0.75, 0.2, 3);
    changes.push('幅度减小');
  }
  if (/快一点|快些/.test(text)) {
    nextPlan.speed = clamp(nextPlan.speed * 1.3, 0.2, 3);
    changes.push('速度加快');
  }
  if (/慢一点|慢些/.test(text)) {
    nextPlan.speed = clamp(nextPlan.speed * 0.75, 0.2, 3);
    changes.push('速度放缓');
  }
  if (/左手|左边/.test(text)) {
    nextTuning.armSide = 'left';
    changes.push('优先左手');
  }
  if (/右手|右边/.test(text)) {
    nextTuning.armSide = 'right';
    changes.push('优先右手');
  }
  if (/抬高|举高|高一点/.test(text)) {
    nextTuning.lift = clamp(nextTuning.lift + 0.15, -0.6, 0.6);
    changes.push('手臂抬高');
  }
  if (/放低|低一点/.test(text)) {
    nextTuning.lift = clamp(nextTuning.lift - 0.15, -0.6, 0.6);
    changes.push('手臂放低');
  }
  if (/不循环|单次/.test(text)) {
    nextPlan.loop = false;
    changes.push('改为单次');
  } else if (/循环|一直/.test(text)) {
    nextPlan.loop = true;
    changes.push('改为循环');
  }

  if (!changes.length) {
    return { plan, tuning, message: '未识别到改进意见，可试：幅度大一点 / 换右手 / 抬高一点 / 再快一点' };
  }
  return { plan: nextPlan, tuning: nextTuning, message: changes.join('，') };
}

function makeTimes(duration: number): number[] {
  const segments = 16;
  return Array.from({ length: segments + 1 }, (_, index) => (duration * index) / segments);
}

type AxisMode = 'swing' | 'parentX';

interface BoneMotion {
  bone: THREE.Bone;
  /** 旋转轴，已转换到骨骼父节点的局部空间。 */
  axis: THREE.Vector3;
  /** 骨骼绑定姿态（局部四元数），动画值必须以此为基础叠加。 */
  rest: THREE.Quaternion;
}

/**
 * 计算骨骼的旋转轴：
 * - parentX：父节点局部 X 轴，适合行走/跑步时腿臂前后摆动；
 * - swing：由骨骼指向子骨骼的方向与世界 up 叉乘得到，适合挥手时抬臂/落臂。
 */
function parentSpaceAxis(bone: THREE.Bone, mode: AxisMode): THREE.Vector3 {
  if (mode === 'parentX') return new THREE.Vector3(1, 0, 0);

  const parentQuaternion = bone.parent
    ? bone.parent.getWorldQuaternion(new THREE.Quaternion())
    : new THREE.Quaternion();
  parentQuaternion.invert();

  const head = bone.getWorldPosition(new THREE.Vector3());
  const childBone = bone.children.find((child) => (child as THREE.Bone).isBone) as THREE.Bone | undefined;
  const tail = childBone
    ? childBone.getWorldPosition(new THREE.Vector3())
    : head.clone().add(new THREE.Vector3(0, 1, 0));
  const direction = tail.sub(head);
  if (direction.lengthSq() < 1e-8) direction.set(0, 1, 0);
  direction.normalize();

  const worldAxis = new THREE.Vector3().crossVectors(direction, new THREE.Vector3(0, 1, 0));
  if (worldAxis.lengthSq() < 1e-8) worldAxis.set(0, 0, 1);
  return worldAxis.normalize().applyQuaternion(parentQuaternion);
}

/** 骨骼绑定变换；键为骨骼 uuid，用于在任意播放状态下重算绑定姿态。 */
export interface BoneRestTransform {
  position: [number, number, number];
  quaternion: [number, number, number, number];
  scale: [number, number, number];
}

/**
 * 以绑定变换重建骨骼的世界姿态。
 * 直接读场景当前姿态会把上一次动画的残留角度带进来，因此这里只用绑定数据；
 * 坐标系以模型根节点为原点，手臂「竖直向下」即根节点局部 -Y。
 */
class RestPose {
  private readonly cache = new Map<string, THREE.Matrix4>();
  private readonly directionTargets = new Map<string, THREE.Bone>();

  /** 使用解剖关节作为骨段终点，避免把 twist/辅助分支误当成肘或腕。 */
  setDirectionTarget(bone: THREE.Bone, target: THREE.Bone): void {
    this.directionTargets.set(bone.uuid, target);
  }

  constructor(
    private readonly root: THREE.Object3D,
    private readonly rest?: Map<string, BoneRestTransform>,
  ) {}

  matrix(object: THREE.Object3D): THREE.Matrix4 {
    // 姿态计算使用模型根空间，根节点自身的显示旋转与缩放不参与骨骼换算。
    if (object === this.root) return new THREE.Matrix4();
    const cached = this.cache.get(object.uuid);
    if (cached) return cached;

    const rest = this.rest?.get(object.uuid);
    const local = rest
      ? new THREE.Matrix4().compose(
          new THREE.Vector3().fromArray(rest.position),
          new THREE.Quaternion().fromArray(rest.quaternion),
          new THREE.Vector3().fromArray(rest.scale),
        )
      : new THREE.Matrix4().compose(object.position, object.quaternion, object.scale);
    const parent = object.parent;
    const world = parent && parent !== this.root
      ? new THREE.Matrix4().multiplyMatrices(this.matrix(parent), local)
      : local;
    this.cache.set(object.uuid, world);
    return world;
  }

  position(object: THREE.Object3D): THREE.Vector3 {
    return new THREE.Vector3().setFromMatrixPosition(this.matrix(object));
  }

  quaternion(object: THREE.Object3D): THREE.Quaternion {
    const quaternion = new THREE.Quaternion();
    this.matrix(object).decompose(new THREE.Vector3(), quaternion, new THREE.Vector3());
    return quaternion.normalize();
  }

  /** 骨骼自身的绑定局部四元数。 */
  localQuaternion(object: THREE.Object3D): THREE.Quaternion {
    const rest = this.rest?.get(object.uuid);
    return rest ? new THREE.Quaternion().fromArray(rest.quaternion) : object.quaternion.clone();
  }

  /** 骨骼指向子骨骼的绑定世界方向。 */
  direction(bone: THREE.Bone): THREE.Vector3 {
    const head = this.position(bone);
    const child = this.directionTargets.get(bone.uuid)
      ?? bone.children.find((item) => (item as THREE.Bone).isBone);
    const tail = child ? this.position(child) : head.clone().add(new THREE.Vector3(0, 1, 0));
    const direction = tail.sub(head);
    return direction.lengthSq() < 1e-8 ? new THREE.Vector3(0, 1, 0) : direction.normalize();
  }

  /** 世界坐标轴转换到骨骼父节点的绑定空间。 */
  axisInParentSpace(bone: THREE.Object3D, worldAxis: THREE.Vector3): THREE.Vector3 {
    const axis = worldAxis.clone().normalize();
    if (!bone.parent) return axis;
    return axis.applyQuaternion(this.quaternion(bone.parent).invert()).normalize();
  }
}

/** 上臂角色集合，含旧版整臂角色。 */
const UPPER_ARM_ROLES = new Set<string>(['leftUpperArm', 'rightUpperArm', 'leftArm', 'rightArm']);
/** 前臂角色集合。 */
const FOREARM_ROLES = new Set<string>(['leftForearm', 'rightForearm']);
/** 手部角色集合。 */
const HAND_ROLES = new Set<string>(['leftHand', 'rightHand']);

/** 外展方向：世界 x 符号决定左右，镜像骨架的父级行列式为负需要翻转。 */
function armSide(bone: THREE.Bone, pose: RestPose): number {
  const direction = pose.direction(bone);
  const mirrored = bone.parent ? pose.matrix(bone.parent).determinant() < 0 : false;
  return (direction.x >= 0 ? 1 : -1) * (mirrored ? -1 : 1);
}

/** 手臂目标朝向：竖直向下，lift 越大越向身体外侧抬起。 */
function armTarget(bone: THREE.Bone, lift: number, pose: RestPose): THREE.Vector3 {
  const side = armSide(bone, pose);
  return new THREE.Vector3(Math.sin(lift) * side, -Math.cos(lift), 0).normalize();
}

/**
 * 上臂自然姿态：绕肩关节把绑定方向精确旋转到目标朝向。
 * 只在肩关节旋转，前臂与手跟随上臂，因此手臂不会在肩与肘之间形成过渡弧线。
 */
function armRestPose(bone: THREE.Bone, lift: number, pose: RestPose): THREE.Quaternion {
  const worldDelta = new THREE.Quaternion().setFromUnitVectors(
    pose.direction(bone),
    armTarget(bone, lift, pose),
  );
  const parentWorld = bone.parent ? pose.quaternion(bone.parent) : new THREE.Quaternion();
  const localDelta = parentWorld.clone().invert().multiply(worldDelta).multiply(parentWorld);
  return localDelta.multiply(pose.localQuaternion(bone));
}

/**
 * 前臂自然姿态：对齐到与上臂相同的目标朝向，彻底取消绑定姿势里的肘部弯曲。
 * 返回的仍是前臂相对上臂的局部旋转，因此摆臂/抬臂时整条手臂保持共线。
 */
function forearmRestPose(
  upperArm: THREE.Bone,
  forearm: THREE.Bone,
  lift: number,
  pose: RestPose,
  upperLocal: THREE.Quaternion,
): THREE.Quaternion {
  const worldDelta = new THREE.Quaternion().setFromUnitVectors(
    pose.direction(forearm),
    armTarget(upperArm, lift, pose),
  );
  // upperLocal 是完整局部姿态，须乘父节点绑定旋转，不能再乘上臂绑定世界旋转。
  const upperWorld = (upperArm.parent ? pose.quaternion(upperArm.parent) : new THREE.Quaternion())
    .multiply(upperLocal);
  // 保留上臂到前臂父节点之间的辅助骨绑定变换。
  const parentOffset = pose.quaternion(upperArm).invert()
    .multiply(forearm.parent ? pose.quaternion(forearm.parent) : new THREE.Quaternion());
  const parentWorld = upperWorld.multiply(parentOffset);
  return parentWorld.invert().multiply(worldDelta).multiply(pose.quaternion(forearm)).normalize();
}

/** 把一条向外的骨骼链首段记为上臂，其后依次为前臂与手。 */
function assignArmChain(
  start: THREE.Bone,
  side: 'left' | 'right',
  roles: Map<string, SkeletonRole>,
): void {
  const chain: THREE.Bone[] = [];
  let current: THREE.Bone | undefined = start;
  while (current && chain.length < 3 && !roles.has(current.uuid)) {
    chain.push(current);
    current = current.children.find((item) => (item as THREE.Bone).isBone) as THREE.Bone | undefined;
  }
  const [upperArm, forearm, hand] = chain;
  if (upperArm) roles.set(upperArm.uuid, side === 'left' ? 'leftUpperArm' : 'rightUpperArm');
  if (forearm) roles.set(forearm.uuid, side === 'left' ? 'leftForearm' : 'rightForearm');
  if (hand) roles.set(hand.uuid, side === 'left' ? 'leftHand' : 'rightHand');
}

/** 解析骨骼角色：先按名称识别，识别不到的手臂再从躯干向外侧延伸的骨骼链兜底。 */
function resolveRoles(bones: THREE.Bone[], pose: RestPose): Map<string, SkeletonRole> {
  const roles = new Map<string, SkeletonRole>();
  for (const bone of bones) {
    // 辅助骨可能沿用 Arm/ForeArm 名称，但不能作为独立肩肘关节驱动。
    if (/twist|roll|helper|aux|辅助|扭转/i.test(bone.name)) continue;
    const role = roleForBone(bone.name);
    if (role) roles.set(bone.uuid, role);
  }

  for (const torso of bones) {
    if (roles.get(torso.uuid) !== 'spine') continue;
    const center = pose.position(torso);
    const children = torso.children.filter((item) => (item as THREE.Bone).isBone) as THREE.Bone[];
    const unknown = children.filter((child) => !roles.has(child.uuid));
    if (!unknown.length) continue;
    const left = unknown
      .filter((child) => pose.position(child).x < center.x - 1e-5)
      .sort((a, b) => pose.position(a).x - pose.position(b).x)[0];
    const right = unknown
      .filter((child) => pose.position(child).x > center.x + 1e-5)
      .sort((a, b) => pose.position(b).x - pose.position(a).x)[0];
    if (left) assignArmChain(left, 'left', roles);
    if (right) assignArmChain(right, 'right', roles);
  }
  return roles;
}

/** 是否存在按骨骼树兜底识别的手臂骨骼（用于界面提示）。 */
export function hasArmStructureFallback(
  bones: THREE.Bone[],
  root: THREE.Object3D,
  boneRest?: Map<string, BoneRestTransform>,
): boolean {
  const roles = resolveRoles(bones, new RestPose(root, boneRest));
  return bones.some((bone) => {
    if (roleForBone(bone.name)) return false;
    const role = roles.get(bone.uuid) ?? '';
    return UPPER_ARM_ROLES.has(role) || FOREARM_ROLES.has(role) || HAND_ROLES.has(role);
  });
}

export interface ClipContext {
  root: THREE.Object3D;
  bones: THREE.Bone[];
  /** 当前模型中可供节点动画选择的普通节点。 */
  nodeObjects: THREE.Object3D[];
  /** SkinnedMesh.skeleton 引用的骨骼 uuid 集合。 */
  skinnedBoneIds: Set<string>;
  initialPosition: THREE.Vector3;
  initialQuaternion: THREE.Quaternion;
  /** 骨骼绑定变换（键为 uuid），用于与当前播放姿态解耦。 */
  boneRest?: Map<string, BoneRestTransform>;
}

/**
 * 根据动画计划生成 Three.js 动画片段。
 * 骨骼动作只驱动真实骨骼，匹配不到骨骼时返回 null，不再退化为模型旋转；
 * 整体变换动作才驱动根节点。
 */
export function createGeneratedClip(
  plan: AnimationPlan,
  context: ClipContext,
  tuning: AnimationTuning = createDefaultTuning(),
): THREE.AnimationClip | null {
  const { root, bones, nodeObjects, skinnedBoneIds, initialPosition, initialQuaternion, boneRest } = context;
  if (plan.action === 'stop') return null;

  // 以绑定姿态为基准计算自然姿态，避免读到正在播放的动画姿态
  const pose = new RestPose(root, boneRest);
  const roles = resolveRoles(bones, pose);
  const upperForForearm = new Map<string, THREE.Bone>();
  for (const forearm of bones) {
    if (!FOREARM_ROLES.has(roles.get(forearm.uuid) ?? '')) continue;
    let ancestor = forearm.parent;
    while (ancestor && ancestor !== root && !UPPER_ARM_ROLES.has(roles.get(ancestor.uuid) ?? '')) {
      ancestor = ancestor.parent;
    }
    if (!ancestor || ancestor === root || !(ancestor as THREE.Bone).isBone) continue;
    const upper = ancestor as THREE.Bone;
    upperForForearm.set(forearm.uuid, upper);
    pose.setDirectionTarget(upper, forearm);
    const side = roles.get(forearm.uuid)!.startsWith('left') ? 'left' : 'right';
    const hand = bones.find((candidate) => {
      if (roles.get(candidate.uuid) !== `${side}Hand`) return false;
      let parent = candidate.parent;
      while (parent && parent !== forearm) parent = parent.parent;
      return parent === forearm;
    });
    if (hand) pose.setDirectionTarget(forearm, hand);
  }
  const times = makeTimes(plan.duration);
  const tracks: THREE.KeyframeTrack[] = [];
  const usedNames = new Set<string>();
  // 使用 uuid 作为轨道节点名：findNode 同时支持 uuid，可避开重名骨骼绑定错误。
  const rootId = root.uuid;
  const progress = (time: number): number => time / plan.duration;

  const addTrack = (track: THREE.KeyframeTrack): void => {
    if (usedNames.has(track.name)) return;
    usedNames.add(track.name);
    tracks.push(track);
  };

  const addBoneRotation = (motion: BoneMotion, angleAt: (p: number) => number): void => {
    const values: number[] = [];
    for (const time of times) {
      const delta = new THREE.Quaternion().setFromAxisAngle(motion.axis, angleAt(progress(time)));
      // 左乘 delta：在父节点空间叠加旋转，同时完整保留骨骼的绑定姿态。
      const quaternion = delta.multiply(motion.rest);
      values.push(quaternion.x, quaternion.y, quaternion.z, quaternion.w);
    }
    addTrack(new THREE.QuaternionKeyframeTrack(`${motion.bone.uuid}.quaternion`, times, values));
  };

  const addRootRotation = (angleAt: (p: number) => number): void => {
    const values: number[] = [];
    for (const time of times) {
      const delta = new THREE.Quaternion().setFromEuler(
        new THREE.Euler(0, angleAt(progress(time)), 0),
      );
      const quaternion = delta.multiply(initialQuaternion);
      values.push(quaternion.x, quaternion.y, quaternion.z, quaternion.w);
    }
    addTrack(new THREE.QuaternionKeyframeTrack(`${rootId}.quaternion`, times, values));
  };

  const addRootPosition = (offsetAt: (p: number) => number): void => {
    const values: number[] = [];
    for (const time of times) {
      values.push(
        initialPosition.x,
        initialPosition.y + offsetAt(progress(time)),
        initialPosition.z,
      );
    }
    addTrack(new THREE.VectorKeyframeTrack(`${rootId}.position`, times, values));
  };

  const addNodeRotation = (node: THREE.Object3D, axis: THREE.Vector3, angleAt: (p: number) => number): void => {
    const rest = node.quaternion.clone();
    const values: number[] = [];
    for (const time of times) {
      const quaternion = new THREE.Quaternion().setFromAxisAngle(axis, angleAt(progress(time))).multiply(rest);
      values.push(quaternion.x, quaternion.y, quaternion.z, quaternion.w);
    }
    addTrack(new THREE.QuaternionKeyframeTrack(`${node.uuid}.quaternion`, times, values));
  };

  const addNodePosition = (node: THREE.Object3D, offsetAt: (p: number) => number): void => {
    const rest = node.position.clone();
    const values: number[] = [];
    for (const time of times) {
      values.push(rest.x, rest.y + offsetAt(progress(time)), rest.z);
    }
    addTrack(new THREE.VectorKeyframeTrack(`${node.uuid}.position`, times, values));
  };

  /** 优先选择真正参与蒙皮的骨骼，并按反馈的左右偏好排序。 */
  const selectBones = (pattern: RegExp, limit: number): THREE.Bone[] => {
    const matched = bones.filter((bone) => pattern.test(bone.name));
    const skinned = matched.filter((bone) => skinnedBoneIds.has(bone.uuid));
    const pool = skinned.length ? skinned : matched;
    if (tuning.armSide === 'auto') return pool.slice(0, limit);
    const side = tuning.armSide === 'left' ? /left|左/i : /right|右/i;
    return [...pool.filter((bone) => side.test(bone.name)), ...pool.filter((bone) => !side.test(bone.name))]
      .slice(0, limit);
  };

  /** 节点动画优先使用界面指定节点，其次按名称关键词匹配。 */
  const selectNode = (): THREE.Object3D | null => {
    if (plan.targetNodeId) {
      return nodeObjects.find((node) => node.uuid === plan.targetNodeId) ?? null;
    }
    const keywords = plan.nodeKeywords ?? [];
    if (!keywords.length) return null;
    const pattern = new RegExp(keywords.map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'i');
    const candidates = nodeObjects.filter((node) => pattern.test(node.name) && node !== root);
    return candidates[0] ?? null;
  };

  /** 上臂骨骼，优先参与蒙皮，并按反馈的左右偏好排序。 */
  const upperArmBones = (): THREE.Bone[] => {
    const matched = bones.filter((bone) => UPPER_ARM_ROLES.has(roles.get(bone.uuid) ?? ''));
    const skinned = matched.filter((bone) => skinnedBoneIds.has(bone.uuid));
    const pool = skinned.length ? skinned : matched;
    if (tuning.armSide !== 'auto') {
      const side = tuning.armSide === 'left' ? 'left' : 'right';
      pool.sort(
        (a, b) =>
          Number(!(roles.get(a.uuid) ?? '').toLowerCase().startsWith(side)) -
          Number(!(roles.get(b.uuid) ?? '').toLowerCase().startsWith(side)),
      );
    }
    return pool;
  };

  if (plan.mode === 'node') {
    const node = selectNode();
    if (!node) return null;
    if (plan.action === 'jump') {
      addNodePosition(node, (p) => Math.sin(p * Math.PI) * 0.7 * tuning.amplitude);
    } else {
      const axis = plan.action === 'turn'
        ? new THREE.Vector3(0, 1, 0)
        : plan.action === 'wave'
          ? new THREE.Vector3(0, 0, 1)
          : new THREE.Vector3(1, 0, 0);
      const angle = (p: number): number => {
        if (plan.action === 'turn') return p * Math.PI * 2 * tuning.amplitude;
        if (plan.action === 'idle') return Math.sin(p * Math.PI * 2) * 0.05 * tuning.amplitude;
        const frequency = plan.action === 'run' ? Math.PI * 6 : Math.PI * 4;
        return Math.sin(p * frequency) * 0.5 * tuning.amplitude;
      };
      addNodeRotation(node, axis, angle);
    }
  } else {
  switch (plan.action) {
    case 'wave': {
      const arm = upperArmBones()[0];
      if (!arm) return null;
      // 挥手：从竖直下垂基线抬到斜上方（约 135°），再绕竖直轴左右摆动
      addBoneRotation(
        {
          bone: arm,
          axis: pose.axisInParentSpace(arm, new THREE.Vector3(0, 1, 0)),
          rest: armRestPose(arm, Math.PI * 0.75 + tuning.lift, pose),
        },
        (p) => Math.sin(p * Math.PI * 4) * 0.5 * tuning.amplitude,
      );
      break;
    }
    case 'walk':
    case 'run': {
      const amplitude = plan.action === 'run' ? 0.55 : 0.35;
      const frequency = Math.PI * (plan.action === 'run' ? 6 : 4);
      const legBones = selectBones(/leg|thigh|calf|foot|腿|脚/i, 6);
      // 只驱动上臂：前臂/手跟随父级并补上绑定姿态，避免局部旋转叠加两次导致手臂折断
      const armBones = upperArmBones().slice(0, 2);
      if (!legBones.length && !armBones.length) return null;

      legBones.forEach((bone, index) => {
        addBoneRotation(
          { bone, axis: parentSpaceAxis(bone, 'parentX'), rest: pose.localQuaternion(bone) },
          (p) => Math.sin(p * frequency + index * Math.PI) * amplitude * tuning.amplitude,
        );
      });
      armBones.forEach((bone, index) => {
        addBoneRotation(
          {
            bone,
            // 以世界 X 轴为摆臂轴，手臂在竖直下垂基线上前后摆动
            axis: pose.axisInParentSpace(bone, new THREE.Vector3(1, 0, 0)),
            rest: armRestPose(bone, tuning.lift, pose),
          },
          (p) => -Math.sin(p * frequency + index * Math.PI) * amplitude * 0.9 * tuning.amplitude,
        );
      });
      break;
    }
    case 'jump': {
      addRootPosition((p) => Math.sin(p * Math.PI) * 0.7 * tuning.amplitude);
      break;
    }
    case 'turn': {
      addRootRotation((p) => p * Math.PI * 2 * tuning.amplitude);
      break;
    }
    case 'idle': {
      addRootRotation((p) => Math.sin(p * Math.PI * 2) * 0.05 * tuning.amplitude);
      break;
    }
  }
  }

  // 未被动作驱动的手臂补上自然姿态：上臂绕肩关节下垂，前臂对齐同一朝向，
  // 手沿用绑定旋转，整条手臂保持共线且清掉上一条动画的残留姿态。
  for (const bone of bones) {
    if (usedNames.has(`${bone.uuid}.quaternion`)) continue;
    const role = roles.get(bone.uuid) ?? '';
    const upperArm = upperForForearm.get(bone.uuid);
    let rest: THREE.Quaternion | null = null;
    if (UPPER_ARM_ROLES.has(role)) {
      rest = armRestPose(bone, tuning.lift, pose);
    } else if (FOREARM_ROLES.has(role) && upperArm) {
      const lift = plan.action === 'wave' && upperArm === upperArmBones()[0]
        ? Math.PI * 0.75 + tuning.lift
        : tuning.lift;
      rest = forearmRestPose(upperArm, bone, lift, pose, armRestPose(upperArm, lift, pose));
    } else if (FOREARM_ROLES.has(role) || HAND_ROLES.has(role)) {
      rest = pose.localQuaternion(bone);
    }
    if (!rest) continue;
    const values: number[] = [];
    for (let index = 0; index < times.length; index += 1) {
      values.push(rest.x, rest.y, rest.z, rest.w);
    }
    addTrack(new THREE.QuaternionKeyframeTrack(`${bone.uuid}.quaternion`, times, values));
  }

  if (tracks.length === 0) return null;
  return new THREE.AnimationClip(`nl-${plan.action}`, plan.duration, tracks);
}

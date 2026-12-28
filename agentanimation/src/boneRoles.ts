import type { SkeletonRole } from './types';

export interface BoneSideInfo {
  side: 'left' | 'right' | null;
  /** 去掉侧别标记并规范分隔符后的名称，便于匹配部位关键词。 */
  core: string;
}

/**
 * 剥离骨骼名中的侧别标记，兼容常见导出格式：
 * `LeftArm`、`Arm_L`、`UpperArm.L`、`L_UpperArm`、`Bip01 L UpperArm`、`右上臂`。
 */
export function splitBoneSide(name: string): BoneSideInfo {
  let side: 'left' | 'right' | null = null;
  let core = name;

  if (/左/.test(core)) side = 'left';
  else if (/右/.test(core)) side = 'right';
  core = core.replace(/[左右]/g, ' ');

  if (!side) {
    // 英文单词侧别：Left/Right，兼容 LeftArm 形式的驼峰命名
    const word = core.match(/left|right/i);
    if (word) {
      side = word[0].toLowerCase() === 'left' ? 'left' : 'right';
      core = core.replace(/left|right/gi, ' ');
    }
  }

  if (!side) {
    // 单字母侧别：只识别被分隔符/空格包围或位于两端的 L/R，避免误伤 Calf、Leg 等单词
    const letter = core.match(/(^|[^a-z])([lr])(?=[^a-z]|$)/i);
    if (letter) {
      side = letter[2].toLowerCase() === 'l' ? 'left' : 'right';
      core = core.replace(/(^|[^a-z])([lr])(?=[^a-z]|$)/gi, '$1 ');
    }
  }

  return {
    side,
    core: core.replace(/[._\-]+/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase(),
  };
}

type BodyPart =
  | 'clavicle'
  | 'upperArm'
  | 'forearm'
  | 'hand'
  | 'arm'
  | 'thigh'
  | 'calf'
  | 'foot'
  | 'leg'
  | 'head'
  | 'hips'
  | 'spine';

/** 部位关键词匹配；顺序保证 upperArm/forearm 优先于笼统的 arm。 */
function partFor(core: string): BodyPart | null {
  if (/clavicle|shoulder|锁骨|肩/.test(core)) return 'clavicle';
  if (/upper.?arm|上臂/.test(core)) return 'upperArm';
  if (/fore.?arm|lower.?arm|elbow|前臂|肘/.test(core)) return 'forearm';
  if (/hand|wrist|手/.test(core)) return 'hand';
  if (/thigh|upper.?leg|up.?leg|大腿/.test(core)) return 'thigh';
  if (/calf|shin|lower.?leg|小腿/.test(core)) return 'calf';
  if (/foot|ankle|脚/.test(core)) return 'foot';
  if (/arm|臂/.test(core)) return 'arm';
  if (/leg|腿/.test(core)) return 'leg';
  if (/head|neck|头|颈/.test(core)) return 'head';
  if (/hips|pelvis|髋|骨盆|root/.test(core)) return 'hips';
  if (/spine|torso|chest|躯干|脊柱|胸/.test(core)) return 'spine';
  return null;
}

const SIDE_ROLES: Record<
  'left' | 'right',
  Record<'clavicle' | 'upperArm' | 'forearm' | 'hand' | 'arm' | 'thigh' | 'calf' | 'foot' | 'leg', SkeletonRole>
> = {
  left: {
    clavicle: 'leftClavicle',
    upperArm: 'leftUpperArm',
    forearm: 'leftForearm',
    hand: 'leftHand',
    arm: 'leftArm',
    thigh: 'leftThigh',
    calf: 'leftCalf',
    foot: 'leftFoot',
    leg: 'leftLeg',
  },
  right: {
    clavicle: 'rightClavicle',
    upperArm: 'rightUpperArm',
    forearm: 'rightForearm',
    hand: 'rightHand',
    arm: 'rightArm',
    thigh: 'rightThigh',
    calf: 'rightCalf',
    foot: 'rightFoot',
    leg: 'rightLeg',
  },
};

/** 按骨骼/节点名称推断人形角色；无法判断时返回 null。 */
export function roleForBone(name: string): SkeletonRole | null {
  const { side, core } = splitBoneSide(name);
  const part = partFor(core);
  if (!part) return null;
  if (part === 'head') return 'head';
  if (part === 'hips') return 'hips';
  if (part === 'spine') return 'spine';
  // 四肢必须能判断左右，否则交由骨骼树结构兜底
  if (!side) return null;
  return SIDE_ROLES[side][part];
}

import type { SkeletonRole } from './types';

/** 按骨骼/节点名称推断人形角色；无法判断时返回 null。 */
export function roleForBone(name: string): SkeletonRole | null {
  if (/left/i.test(name) || /左/.test(name)) {
    if (/clavicle|shoulder|锁骨|肩/i.test(name)) return 'leftClavicle';
    if (/upperarm|上臂/i.test(name)) return 'leftUpperArm';
    if (/forearm|前臂/i.test(name)) return 'leftForearm';
    if (/hand|手/i.test(name)) return 'leftHand';
    if (/thigh|大腿/i.test(name)) return 'leftThigh';
    if (/calf|shin|小腿/i.test(name)) return 'leftCalf';
    if (/foot|脚/i.test(name)) return 'leftFoot';
    if (/arm|臂/i.test(name)) return 'leftArm';
    if (/leg|腿/i.test(name)) return 'leftLeg';
  }
  if (/right/i.test(name) || /右/.test(name)) {
    if (/clavicle|shoulder|锁骨|肩/i.test(name)) return 'rightClavicle';
    if (/upperarm|上臂/i.test(name)) return 'rightUpperArm';
    if (/forearm|前臂/i.test(name)) return 'rightForearm';
    if (/hand|手/i.test(name)) return 'rightHand';
    if (/thigh|大腿/i.test(name)) return 'rightThigh';
    if (/calf|shin|小腿/i.test(name)) return 'rightCalf';
    if (/foot|脚/i.test(name)) return 'rightFoot';
    if (/arm|臂/i.test(name)) return 'rightArm';
    if (/leg|腿/i.test(name)) return 'rightLeg';
  }
  if (/head|neck|头|颈/i.test(name)) return 'head';
  if (/hips|pelvis|髋|骨盆|root/i.test(name)) return 'hips';
  if (/spine|torso|chest|躯干|脊柱/i.test(name)) return 'spine';
  return null;
}

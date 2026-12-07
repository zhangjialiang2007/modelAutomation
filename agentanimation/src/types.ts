export type AnimationAction = 'wave' | 'walk' | 'run' | 'jump' | 'turn' | 'idle' | 'stop';

export interface AnimationPlan {
  action: AnimationAction;
  duration: number;
  loop: boolean;
  speed: number;
  boneKeywords: string[];
  message?: string;
  source?: 'local' | 'remote';
}

export interface ModelInfo {
  name: string;
  bones: string[];
  clips: string[];
}

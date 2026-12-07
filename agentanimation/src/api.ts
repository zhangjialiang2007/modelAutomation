import { parsePrompt } from './animation';
import type { AnimationAction, AnimationPlan, ModelInfo } from './types';

const VALID_ACTIONS: AnimationAction[] = ['wave', 'walk', 'run', 'jump', 'turn', 'idle', 'stop'];

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    window.clearTimeout(timer);
  }
}

export async function requestAnimationPlan(prompt: string, info: ModelInfo): Promise<AnimationPlan> {
  const fallback: AnimationPlan = { ...parsePrompt(prompt), source: 'local' };

  try {
    const response = await fetchWithTimeout(
      '/api/animation-plan',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt, bones: info.bones, clips: info.clips }),
      },
      1500,
    );
    if (!response.ok) throw new Error(`HTTP ${response.status}`);

    const data = (await response.json()) as Partial<AnimationPlan>;
    return {
      ...fallback,
      ...(data.action && VALID_ACTIONS.includes(data.action) ? { action: data.action } : {}),
      ...(typeof data.duration === 'number' ? { duration: data.duration } : {}),
      ...(typeof data.loop === 'boolean' ? { loop: data.loop } : {}),
      ...(typeof data.speed === 'number' ? { speed: data.speed } : {}),
      ...(Array.isArray(data.boneKeywords) ? { boneKeywords: data.boneKeywords } : {}),
      ...(data.message ? { message: data.message } : {}),
      source: 'remote',
    };
  } catch {
    return fallback;
  }
}

export async function checkBackend(): Promise<boolean> {
  try {
    const response = await fetchWithTimeout('/api/health', {}, 1200);
    return response.ok;
  } catch {
    return false;
  }
}

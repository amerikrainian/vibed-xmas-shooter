import type { Quality } from '../settings';

export interface Preset { pixelRatio: number; shadows: number; particles: number }
export const PRESETS: Record<Quality, Preset> = {
  low: { pixelRatio: 1, shadows: 0, particles: 0.3 },
  medium: { pixelRatio: 1.5, shadows: 1024, particles: 0.6 },
  high: { pixelRatio: 2, shadows: 2048, particles: 1 },
};
const ORDER: readonly Quality[] = ['low', 'medium', 'high'];
const WINDOW = 2.5;
const SLOW = 1 / 48;

/** Steps the preset down when frames stay slow, and never back up by itself, so it cannot flicker between two. */
export class QualityGovernor {
  private time = 0;
  private frames = 0;
  private settle = 2;

  /** Returns the preset to switch to, or null. */
  frame(dt: number, current: Quality): Quality | null {
    if (dt > 0.25) return null; // a tab switch or a load, not a slow frame
    if (this.settle > 0) { this.settle -= dt; return null; }
    this.time += dt;
    this.frames++;
    if (this.time < WINDOW) return null;
    const slow = this.time / this.frames > SLOW;
    this.time = this.frames = 0;
    const i = ORDER.indexOf(current);
    if (!slow || i === 0) return null;
    this.settle = 2;
    return ORDER[i - 1]!;
  }
  reset(): void { this.time = this.frames = 0; this.settle = 2; }
}

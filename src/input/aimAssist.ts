import { clamp, wrapAngle } from '../sim/math';

export interface AimTarget { yaw: number; pitch: number; distance: number }
export interface AimState { yaw: number; pitch: number }

const CONE = 0.16;
const MAX_RANGE = 35;
const PULL = 1.1;

/** 0 outside the cone, rising to 1 when dead on, scaled by strength. */
export function closeness(view: AimState, target: AimTarget | null, strength: number): number {
  if (!target || strength <= 0 || target.distance > MAX_RANGE) return 0;
  const e = Math.hypot(wrapAngle(target.yaw - view.yaw) * Math.cos(view.pitch), target.pitch - view.pitch);
  return e >= CONE ? 0 : (1 - e / CONE) * clamp(strength, 0, 1);
}
/** Slows a drag while the crosshair is near the target. */
export const friction = (c: number): number => 1 - 0.55 * c;
/** Moves the view gently towards the target, never past it. */
export function pull(view: AimState, target: AimTarget, c: number, dt: number): AimState {
  const step = PULL * c * dt;
  const near = (from: number, d: number): number => from + clamp(d, -step, step);
  return { yaw: near(view.yaw, wrapAngle(target.yaw - view.yaw)), pitch: near(view.pitch, target.pitch - view.pitch) };
}

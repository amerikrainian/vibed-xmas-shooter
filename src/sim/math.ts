import type { Vec3 } from './types';

export const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
export const wrapAngle = (a: number): number => {
  const t = (a + Math.PI) % (2 * Math.PI);
  return (t < 0 ? t + 2 * Math.PI : t) - Math.PI;
};
export const lerpAngle = (a: number, b: number, t: number): number => a + wrapAngle(b - a) * t;
export const viewDir = (yaw: number, pitch: number): Vec3 => {
  const c = Math.cos(pitch);
  return [-Math.sin(yaw) * c, Math.sin(pitch), -Math.cos(yaw) * c];
};
export const anglesTo = (dx: number, dy: number, dz: number): { yaw: number; pitch: number } => ({
  yaw: Math.atan2(-dx, -dz),
  pitch: Math.atan2(dy, Math.hypot(dx, dz)),
});

/** mulberry32: advances holder.rng and returns a float in [0, 1). */
export function rand(holder: { rng: number }): number {
  holder.rng = (holder.rng + 0x6d2b79f5) | 0;
  let t = holder.rng;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

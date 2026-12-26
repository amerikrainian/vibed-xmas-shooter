export const TICK_RATE = 60;
export const DT = 1 / TICK_RATE;
export const secs = (s: number): number => Math.round(s * TICK_RATE);

export const PLAYER_HALF = 0.4;
export const PLAYER_HEIGHT = 1.8;
export const EYE_HEIGHT = 1.6;
/** Hit volume is a little wider than the movement box because the character models are stocky. */
export const HIT_HALF = 0.5;

export const MAX_SPEED = 7.5;
export const GROUND_ACCEL = 70;
export const AIR_ACCEL = 18;
export const FRICTION = 10;
export const GRAVITY = 21;
export const JUMP_SPEED = 7.6;
export const MAX_FALL = 30;
export const MAX_HORIZONTAL = 22;
export const STEP_HEIGHT = 0.45;
export const MAX_PITCH = 1.54;

export const MAX_HP = 100;
export const MAX_PLAYERS = 8;
/** Points to win a duel. Larger matches need more: see `makeRules`. */
export const SCORE_LIMIT = 10;
export const RESPAWN_TICKS = secs(2);
export const PROTECT_TICKS = secs(1);
export const COUNTDOWN_TICKS = secs(3);
export const SWITCH_TICKS = secs(0.3);
export const HEALTH_AMOUNT = 40;
export const PICKUP_TICKS = { health: secs(15), ammo: secs(12) } as const;

/** Lag compensation never rewinds further than this, whatever the client claims (300 ms). */
export const MAX_REWIND = 18;
export const HISTORY = 32;

export type WeaponId = 0 | 1 | 2;
export interface WeaponDef {
  name: string;
  mag: number;
  reserveStart: number;
  reserveMax: number;
  pickup: number;
  cooldown: number;
  reload: number;
  pellets: number;
  spread: number;
  damage: number;
  /** Damage falls linearly from full at falloff[0] metres to falloff[2] of full at falloff[1]. */
  falloff: readonly [number, number, number];
}
export const WEAPONS: readonly [WeaponDef, WeaponDef, WeaponDef] = [
  { name: 'Rifle', mag: 24, reserveStart: 72, reserveMax: 120, pickup: 48, cooldown: 6, reload: secs(1.5), pellets: 1, spread: 0.009, damage: 11, falloff: [20, 45, 0.7] },
  { name: 'Shotgun', mag: 6, reserveStart: 12, reserveMax: 24, pickup: 6, cooldown: secs(0.8), reload: secs(1.7), pellets: 8, spread: 0.075, damage: 11, falloff: [6, 18, 0.25] },
  { name: 'Launcher', mag: 3, reserveStart: 6, reserveMax: 12, pickup: 3, cooldown: secs(0.9), reload: secs(2), pellets: 0, spread: 0, damage: 90, falloff: [0, 1, 1] },
];
export const LAUNCHER = 2;
export const PROJECTILE_SPEED = 18;
export const PROJECTILE_RADIUS = 0.15;
export const PROJECTILE_TTL = secs(4);
export const SPLASH_RADIUS = 3.2;
export const SPLASH_MIN = 0.2;
export const SELF_SPLASH = 0.5;
export const KNOCKBACK = 11;

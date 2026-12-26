import {
  AIR_ACCEL, DT, FRICTION, GRAVITY, GROUND_ACCEL, JUMP_SPEED, MAX_FALL, MAX_HORIZONTAL, MAX_HP, MAX_PITCH, MAX_SPEED,
  PLAYER_HALF, PLAYER_HEIGHT, STEP_HEIGHT, SWITCH_TICKS, WEAPONS, type WeaponId,
} from './constants';
import { blocked, overlaps, playerBox, solidsNear, supportBelow, type Arena } from './arena';
import { clamp, wrapAngle } from './math';
import type { PlayerInput, PlayerState } from './types';

export const neutralInput = (yaw = 0, pitch = 0, weapon: WeaponId = 0): PlayerInput => ({
  fwd: 0, right: 0, yaw, pitch, fire: false, jump: false, reload: false, weapon,
});

const finite = (v: number): number => (Number.isFinite(v) ? v : 0);

/** Clamps anything a device, bot or peer can produce to what the sim accepts. */
export const sanitizeInput = (i: PlayerInput): PlayerInput => ({
  fwd: clamp(finite(i.fwd), -1, 1),
  right: clamp(finite(i.right), -1, 1),
  yaw: wrapAngle(finite(i.yaw)),
  pitch: clamp(finite(i.pitch), -MAX_PITCH, MAX_PITCH),
  fire: i.fire,
  jump: i.jump,
  reload: i.reload,
  weapon: i.weapon === 1 || i.weapon === 2 ? i.weapon : 0,
});

export const newPlayer = (): PlayerState => ({
  present: true, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, yaw: 0, pitch: 0, grounded: true, alive: false, hp: 0, weapon: 0,
  mag: [0, 0, 0], reserve: [0, 0, 0], cooldown: 0, reload: 0, respawn: 0, protect: 0, kills: 0, deaths: 0,
});

export const clonePlayer = (p: PlayerState): PlayerState => ({ ...p, mag: [...p.mag], reserve: [...p.reserve] });

export function placePlayer(p: PlayerState, x: number, y: number, z: number, yaw: number): void {
  Object.assign(p, { x, y, z, vx: 0, vy: 0, vz: 0, yaw, pitch: 0, grounded: true, alive: true, hp: MAX_HP, cooldown: 0, reload: 0, respawn: 0 });
  p.mag = [WEAPONS[0].mag, WEAPONS[1].mag, WEAPONS[2].mag];
  p.reserve = [WEAPONS[0].reserveStart, WEAPONS[1].reserveStart, WEAPONS[2].reserveStart];
}

function moveAxis(p: PlayerState, arena: Arena, axis: 'x' | 'z', delta: number): void {
  if (delta === 0) return;
  const from = p[axis];
  p[axis] += delta;
  const box = playerBox(p.x, p.y, p.z);
  const hits = solidsNear(arena, p.x, p.z).filter((s) => overlaps(box, s));
  if (hits.length === 0) return;
  const top = Math.max(...hits.map((s) => s.y1));
  if (p.grounded && top - p.y <= STEP_HEIGHT && !blocked(arena, p.x, top, p.z)) {
    p.y = top;
    return;
  }
  // Stop flush against the nearest face.
  let limit = p[axis];
  for (const s of hits)
    limit = delta > 0 ? Math.min(limit, (axis === 'x' ? s.x0 : s.z0) - PLAYER_HALF) : Math.max(limit, (axis === 'x' ? s.x1 : s.z1) + PLAYER_HALF);
  p[axis] = delta > 0 ? Math.max(from, limit) : Math.min(from, limit);
  if (axis === 'x') p.vx = 0;
  else p.vz = 0;
}

function move(p: PlayerState, input: PlayerInput, arena: Arena): void {
  let { fwd, right } = input;
  const len = Math.hypot(fwd, right);
  if (len > 1) { fwd /= len; right /= len; }
  const s = Math.sin(p.yaw);
  const c = Math.cos(p.yaw);
  const wx = (-s * fwd + c * right) * MAX_SPEED;
  const wz = (-c * fwd - s * right) * MAX_SPEED;

  if (p.grounded) {
    const speed = Math.hypot(p.vx, p.vz);
    const drop = len < 0.05 || speed > MAX_SPEED ? Math.max(0, 1 - FRICTION * DT) : 1;
    p.vx *= drop;
    p.vz *= drop;
  }
  if (len >= 0.05) {
    const dx = wx - p.vx;
    const dz = wz - p.vz;
    const need = Math.hypot(dx, dz);
    const step = (p.grounded ? GROUND_ACCEL : AIR_ACCEL) * DT;
    const k = need > step ? step / need : 1;
    p.vx += dx * k;
    p.vz += dz * k;
  }
  const h = Math.hypot(p.vx, p.vz);
  if (h > MAX_HORIZONTAL) { p.vx *= MAX_HORIZONTAL / h; p.vz *= MAX_HORIZONTAL / h; }

  const jumped = input.jump && p.grounded;
  if (jumped) { p.vy = JUMP_SPEED; p.grounded = false; }

  moveAxis(p, arena, 'x', p.vx * DT);
  moveAxis(p, arena, 'z', p.vz * DT);
  p.x = clamp(p.x, -arena.hx + PLAYER_HALF, arena.hx - PLAYER_HALF);
  p.z = clamp(p.z, -arena.hz + PLAYER_HALF, arena.hz - PLAYER_HALF);

  if (p.grounded && p.vy <= 0) {
    // Follow stairs down instead of hopping off each step.
    const g = supportBelow(arena, p.x, p.z, p.y);
    if (p.y - g <= STEP_HEIGHT) { p.y = g; p.vy = 0; return; }
    p.grounded = false;
  }
  p.vy = Math.max(-MAX_FALL, p.vy - GRAVITY * DT);
  const ny = p.y + p.vy * DT;
  if (p.vy <= 0) {
    const g = supportBelow(arena, p.x, p.z, p.y);
    if (ny <= g) { p.y = g; p.vy = 0; p.grounded = true; } else p.y = ny;
  } else {
    let ceil = Infinity;
    const box = playerBox(p.x, ny, p.z);
    for (const b of solidsNear(arena, p.x, p.z)) if (overlaps(box, b)) ceil = Math.min(ceil, b.y0);
    if (ceil < Infinity) { p.y = Math.max(p.y, ceil - PLAYER_HEIGHT); p.vy = 0; } else p.y = ny;
  }
}

/** Handles switching, reloading and trigger. Returns true when a shot leaves the barrel this tick. */
function stepWeapon(p: PlayerState, input: PlayerInput): boolean {
  if (p.cooldown > 0) p.cooldown--;
  if (input.weapon !== p.weapon) {
    p.weapon = input.weapon;
    p.reload = 0;
    p.cooldown = Math.max(p.cooldown, SWITCH_TICKS);
  }
  const w = p.weapon;
  const def = WEAPONS[w];
  if (p.reload > 0 && --p.reload === 0) {
    const n = Math.min(def.mag - p.mag[w], p.reserve[w]);
    p.mag[w] += n;
    p.reserve[w] -= n;
  }
  if (p.reload > 0) return false;
  if (p.reserve[w] > 0 && ((input.reload && p.mag[w] < def.mag) || (p.mag[w] === 0 && p.cooldown === 0))) {
    p.reload = def.reload;
    return false;
  }
  if (!input.fire || p.cooldown > 0 || p.mag[w] === 0) return false;
  p.mag[w]--;
  p.cooldown = def.cooldown;
  p.protect = 0;
  return true;
}

/** One tick of everything that depends only on the player and their input. Shared by the host and client prediction. */
export function stepPlayer(p: PlayerState, raw: PlayerInput, arena: Arena): boolean {
  const input = sanitizeInput(raw);
  p.yaw = input.yaw;
  p.pitch = input.pitch;
  if (p.protect > 0) p.protect--;
  move(p, input, arena);
  return stepWeapon(p, input);
}

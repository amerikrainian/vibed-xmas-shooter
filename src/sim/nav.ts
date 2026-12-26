import { PLAYER_HEIGHT, STEP_HEIGHT } from './constants';
import { blocked, solidsNear, supportBelow, type Arena } from './arena';

export interface NavNode { x: number; y: number; z: number; links: { to: number; cost: number }[] }
export interface Nav { nodes: NavNode[]; nearest(x: number, y: number, z: number): number; path(from: number, to: number): number[] }

/** Follows the ground from a to b. Returns the final height, or null if something is in the way or it drops when it may not. */
export function walk(arena: Arena, ax: number, ay: number, az: number, bx: number, bz: number, maxDrop: number): number | null {
  const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / 0.12));
  let y = ay;
  for (let i = 1; i <= n; i++) {
    const x = ax + ((bx - ax) * i) / n;
    const z = az + ((bz - az) * i) / n;
    const g = supportBelow(arena, x, z, y + STEP_HEIGHT);
    if (y - g > maxDrop || blocked(arena, x, Math.max(g, y), z)) return null;
    y = g;
  }
  return y;
}

/** One-metre grid with a node per standable surface, linked wherever the movement code can actually walk or drop. */
export function buildNav(arena: Arena): Nav {
  const nodes: NavNode[] = [];
  const cells = new Map<string, number[]>();
  const key = (i: number, k: number): string => `${i},${k}`;
  const nx = arena.hx * 2;
  const nz = arena.hz * 2;
  for (let i = 0; i < nx; i++)
    for (let k = 0; k < nz; k++) {
      const x = i - arena.hx + 0.5;
      const z = k - arena.hz + 0.5;
      const heights = new Set([0, ...solidsNear(arena, x, z).filter((s) => x > s.x0 && x < s.x1 && z > s.z0 && z < s.z1).map((s) => s.y1)]);
      const ids: number[] = [];
      for (const h of heights) {
        // On stairs the footprint also rests on the next step up, so settle to the highest one it touches.
        let y = supportBelow(arena, x, z, h);
        for (let n = 0; n < 3; n++) y = supportBelow(arena, x, z, y + STEP_HEIGHT);
        if (blocked(arena, x, y, z) || ids.some((id) => nodes[id]!.y === y)) continue;
        ids.push(nodes.length);
        nodes.push({ x, y, z, links: [] });
      }
      cells.set(key(i, k), ids);
    }
  // Between two cells with nothing near the ground there is nothing to check, and that is most of them.
  const open = arena.cells.map((l) => l.every((s) => s.y0 >= PLAYER_HEIGHT));
  for (let i = 0; i < nx; i++)
    for (let k = 0; k < nz; k++)
      for (const from of cells.get(key(i, k))!)
        for (const [di, dk] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]] as const)
          for (const to of cells.get(key(i + di, k + dk)) ?? []) {
            const a = nodes[from]!;
            const b = nodes[to]!;
            const easy = a.y === 0 && b.y === 0 && open[k * nx + i]! && open[(k + dk) * nx + i + di]!;
            const y = easy ? 0 : walk(arena, a.x, a.y, a.z, b.x, b.z, 3.5);
            if (y === null || Math.abs(y - b.y) > 0.01) continue;
            a.links.push({ to, cost: Math.hypot(di, dk) + (a.y - b.y > 1 ? 1.5 : 0) });
          }

  // Roofs and other places that cannot be walked to would only mislead: leave them unlinked.
  if (arena.rooms.length > 0) {
    const reached = new Uint8Array(nodes.length);
    const s = arena.spawns[0]!;
    const todo = [cells.get(key(Math.floor(s.x + arena.hx), Math.floor(s.z + arena.hz)))!.find((n) => nodes[n]!.y === s.y)!];
    reached[todo[0]!] = 1;
    while (todo.length > 0) for (const l of nodes[todo.pop()!]!.links) if (reached[l.to] === 0) { reached[l.to] = 1; todo.push(l.to); }
    nodes.forEach((n, i) => { if (reached[i] === 0) n.links = []; });
  }

  // Linked nodes by cell. Bots ask for the nearest one constantly, so only the cells around the point are searched.
  const grid: number[][] = Array.from({ length: nx * nz }, (_, c) => cells.get(key(Math.floor(c / nz), c % nz))!.filter((id) => nodes[id]!.links.length > 0));
  const nearest = (x: number, y: number, z: number): number => {
    const ci = Math.min(nx - 1, Math.max(0, Math.floor(x + arena.hx)));
    const ck = Math.min(nz - 1, Math.max(0, Math.floor(z + arena.hz)));
    let best = 0;
    let bd = Infinity;
    // Nodes in ring r are at least r - 0.5 metres away, so a closer find ends the search.
    for (let r = 0; r < Math.max(nx, nz) && (r === 0 || bd >= (r - 0.5) ** 2); r++)
      for (let i = Math.max(0, ci - r); i <= Math.min(nx - 1, ci + r); i++) {
        const edge = i === ci - r || i === ci + r;
        for (let k = ck - r; k <= ck + r; k += edge || r === 0 ? 1 : 2 * r) {
          if (k < 0 || k >= nz) continue;
          for (const id of grid[i * nz + k]!) {
            const n = nodes[id]!;
            const d = (n.x - x) ** 2 + (n.z - z) ** 2 + ((n.y - y) * 3) ** 2;
            if (d < bd || (d === bd && id < best)) { bd = d; best = id; }
          }
        }
      }
    return best;
  };

  const cost = new Float64Array(nodes.length);
  const prev = new Int32Array(nodes.length);
  const path = (from: number, to: number): number[] => {
    cost.fill(Infinity);
    prev.fill(-1);
    const goal = nodes[to]!;
    const h = (i: number): number => Math.hypot(nodes[i]!.x - goal.x, nodes[i]!.z - goal.z);
    const heap: [number, number][] = [[h(from), from]];
    cost[from] = 0;
    while (heap.length > 0) {
      const top = heap[0]!;
      const last = heap.pop()!;
      if (heap.length > 0) {
        let i = 0;
        for (;;) {
          let c = i * 2 + 1;
          if (c >= heap.length) break;
          if (c + 1 < heap.length && heap[c + 1]![0] < heap[c]![0]) c++;
          if (heap[c]![0] >= last[0]) break;
          heap[i] = heap[c]!;
          i = c;
        }
        heap[i] = last;
      }
      const at = top[1];
      if (at === to) break;
      if (top[0] > cost[at]! + h(at) + 1e-9) continue;
      for (const l of nodes[at]!.links) {
        const c = cost[at]! + l.cost;
        if (c >= cost[l.to]!) continue;
        cost[l.to] = c;
        prev[l.to] = at;
        let i = heap.push([c + h(l.to), l.to]) - 1;
        while (i > 0) {
          const up = (i - 1) >> 1;
          if (heap[up]![0] <= heap[i]![0]) break;
          [heap[up], heap[i]] = [heap[i]!, heap[up]!];
          i = up;
        }
      }
    }
    if (cost[to] === Infinity) return [];
    const out: number[] = [];
    for (let i = to; i !== -1; i = prev[i]!) out.push(i);
    return out.reverse();
  };
  return { nodes, nearest, path };
}

const cached = new WeakMap<Arena, Nav>();
export function navFor(arena: Arena): Nav {
  let n = cached.get(arena);
  if (!n) cached.set(arena, n = buildNav(arena));
  return n;
}

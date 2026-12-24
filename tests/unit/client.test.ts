import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { closeness, friction, pull } from '../../src/input/aimAssist';
import { ClientMatch } from '../../src/net/client';
import { HostMatch } from '../../src/net/host';
import { LoopbackNetwork } from '../../src/net/loopback';
import { neutralInput } from '../../src/sim/player';
import { QualityGovernor } from '../../src/render/quality';

describe('aim assist', () => {
  const target = { yaw: 0.05, pitch: 0, distance: 10 };
  it('does nothing when off, out of the cone, out of range, or without a target', () => {
    const view = { yaw: 0, pitch: 0 };
    expect(closeness(view, target, 0)).toBe(0);
    expect(closeness(view, null, 1)).toBe(0);
    expect(closeness({ yaw: 1, pitch: 0 }, target, 1)).toBe(0);
    expect(closeness(view, { ...target, distance: 60 }, 1)).toBe(0);
    expect(friction(0)).toBe(1);
  });
  it('pulls gently, scales with strength, and never overshoots', () => {
    const view = { yaw: 0, pitch: 0 };
    const c = closeness(view, target, 1);
    expect(closeness(view, target, 0.5)).toBeCloseTo(c / 2);
    const one = pull(view, target, c, 1 / 60);
    expect(one.yaw).toBeGreaterThan(0);
    expect(one.yaw).toBeLessThan(0.02);
    expect(pull(view, target, 1, 10).yaw).toBeCloseTo(target.yaw);
    expect(friction(1)).toBeGreaterThan(0.3);
  });
  it('works across the angle wrap', () => {
    const near = { yaw: -Math.PI + 0.02, pitch: 0, distance: 5 };
    const view = { yaw: Math.PI - 0.02, pitch: 0 };
    expect(closeness(view, near, 1)).toBeGreaterThan(0.5);
    expect(pull(view, near, 1, 1).yaw).toBeCloseTo(Math.PI + 0.02);
  });
});

describe('quality governor', () => {
  const feed = (g: QualityGovernor, dt: number, seconds: number, q: 'low' | 'medium' | 'high'): string | null => {
    for (let t = 0; t < seconds; t += dt) { const r = g.frame(dt, q); if (r) return r; }
    return null;
  };
  it('steps down when slow, stops at low, and ignores good frames and pauses', () => {
    expect(feed(new QualityGovernor(), 1 / 30, 6, 'high')).toBe('medium');
    expect(feed(new QualityGovernor(), 1 / 30, 6, 'low')).toBeNull();
    expect(feed(new QualityGovernor(), 1 / 60, 20, 'high')).toBeNull();
    expect(feed(new QualityGovernor(), 0.4, 20, 'high')).toBeNull();
  });
});

describe('connections that go nowhere', () => {
  afterEach(() => { vi.useRealTimers(); });
  it('the client gives up when the host never answers', () => {
    const net = new LoopbackNetwork({ latency: 10, jitter: 0, loss: 0 });
    const c = new ClientMatch(net.pair()[1]);
    for (let t = 1000; t < 13_000; t += 50) c.tick(neutralInput(), t);
    expect(c.status).toMatchObject({ link: 'ended', end: 'timeout' });
  });
  it('the host frees places held by silent connections', () => {
    vi.useFakeTimers();
    const net = new LoopbackNetwork({ latency: 0, jitter: 0, loss: 0 });
    const h = new HostMatch({ seed: 1, bot: null, online: true });
    const silent = Array.from({ length: 5 }, () => net.pair());
    for (const [a] of silent) h.accept(a);
    expect(silent.map(([a]) => a.open)).toEqual([true, true, true, true, false]);
    vi.advanceTimersByTime(9000);
    expect(silent.some(([a]) => a.open)).toBe(false);
    const [a, b] = net.pair();
    h.accept(a);
    new ClientMatch(b);
    net.advance(1);
    expect(h.status.link).toBe('connected');
  });
});

describe('shipped assets', () => {
  const files = readdirSync('public/assets', { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => `${f.parentPath}/${f.name}`.replaceAll('\\', '/').replace(/^public\//, ''));
  const credits = readFileSync('CREDITS.md', 'utf8');
  it('are all credited, all present, and small', () => {
    const listed = [...credits.matchAll(/^\| (assets\/\S+) \|/gm)].map((m) => m[1]!);
    expect([...listed].sort()).toEqual([...files].sort());
    expect(listed.every((f) => existsSync(`public/${f}`))).toBe(true);
    expect(files.reduce((s, f) => s + statSync(`public/${f}`).size, 0)).toBeLessThan(15 * 1024 * 1024);
  });
});

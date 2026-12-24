import { Bot, type Difficulty } from '../sim/bot';
import { createWorld } from '../sim/world';
import type { PlayerInput, World } from '../sim/types';
import type { Audio } from '../audio/audio';
import type { Assets } from '../render/assets';
import type { Renderer } from '../render/renderer';
import type { Settings } from '../settings';
import type { Ui } from '../ui/ui';
import type { Game } from './game';

interface Parts { game: Game; renderer: Renderer; assets: Assets; audio: Audio; settings: Settings; ui: Ui; online(): boolean }

/**
 * Test and development hook, loaded only in development or with ?debug in the address.
 * It can look at the match and suggest what to press, but it cannot press anything: tests still use real input.
 */
export function install({ game, renderer, assets, audio, settings, ui, online }: Parts): void {
  const shown: World = createWorld(1);
  let coach: Bot | null = null;
  const api = {
    state: () => ({
      screen: ui.current, view: game.view, status: game.session?.status ?? null, look: { yaw: game.input.yaw, pitch: game.input.pitch }, weapon: game.input.weapon,
      device: game.input.device, quality: renderer.quality, missing: assets.missing, audio: audio.running, calls: renderer.gl.info.render.calls, triangles: renderer.gl.info.render.triangles,
    }),
    /** What a bot would do in the local player's place, given what is on screen. */
    advise(level: Difficulty = 'hard'): PlayerInput | null {
      const v = game.view;
      if (!v) return null;
      if (coach?.difficulty !== level) coach = new Bot(v.slot, level, 5);
      const me = { ...v.self, yaw: game.input.yaw, pitch: game.input.pitch };
      Object.assign(shown, { phase: v.phase, players: v.slot === 0 ? [me, v.foe] : [v.foe, me], pickups: [...v.pickups] });
      return coach.think(shown);
    },
    /** Fast-forward, for bot matches only. */
    setSpeed(n: number): void { if (!online()) game.speed = Math.min(8, Math.max(0.1, n)); },
    settings, renderer, game,
  };
  Object.assign(window, { __arena: api });

  if (import.meta.hot) {
    // Development bridge: tools/node/dev-bridge.mjs forwards HTTP requests to the open page.
    const hot = import.meta.hot;
    const log: string[] = [];
    const errors = (e: ErrorEvent): void => { log.push(e.message); };
    addEventListener('error', errors);
    new MutationObserver((ms) => { for (const m of ms) for (const n of m.addedNodes) log.push(`say: ${n.textContent ?? ''}`); }).observe(document.getElementById('announce')!, { childList: true });
    hot.on('arena:ask', ({ id, path, body }: { id: number; path: string; body: string }) => {
      void (async () => {
        let out: unknown;
        try {
          if (path === '/state') out = api.state();
          else if (path === '/log') out = log.slice(-200);
          else if (path === '/eval') out = await (new Function('arena', `return (async () => (${body}))()`) as (a: typeof api) => Promise<unknown>)(api);
          else out = { error: `unknown path ${path}` };
        } catch (e) { out = { error: String(e) }; }
        hot.send('arena:answer', { id, out: JSON.stringify(out ?? null, null, 2) });
      })();
    });
  }
}

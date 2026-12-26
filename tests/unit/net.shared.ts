import { Bot, type Difficulty } from '../../src/sim/bot';
import { createWorld } from '../../src/sim/world';
import { neutralInput } from '../../src/sim/player';
import type { PlayerInput, Rules, SimEvent, World } from '../../src/sim/types';
import { ClientMatch } from '../../src/net/client';
import { HostMatch } from '../../src/net/host';
import { LoopbackNetwork, type LinkConditions, type LoopbackTransport } from '../../src/net/loopback';

export const BAD_LINK: LinkConditions = { latency: 75, jitter: 15, loss: 0.05 };
export const STEP = 1000 / 60;

/** What a bot sees when it plays from a client's screen. */
export function clientBrain(client: ClientMatch, level: Difficulty, seed: number): () => PlayerInput {
  let bot: Bot | null = null;
  const shown: World = createWorld(1);
  return () => {
    const v = client.view(1);
    if (!v) return neutralInput();
    if (bot?.slot !== v.slot) bot = new Bot(v.slot, level, seed);
    Object.assign(shown, { phase: v.phase, players: v.players, team: [...v.team], map: v.map, arena: v.arena, pickups: [...v.pickups] });
    return bot.think(shown);
  };
}

/** A host and any number of clients on one simulated network. */
export class Party {
  readonly net: LoopbackNetwork;
  readonly host: HostMatch;
  readonly guests: { client: ClientMatch; link: LoopbackTransport; runs: boolean; input: () => PlayerInput; events: SimEvent[] }[] = [];
  hostInput: () => PlayerInput = neutralInput;

  constructor(readonly rules: Rules, bot: Difficulty | null, conditions = BAD_LINK, seed = 1) {
    this.net = new LoopbackNetwork(conditions, seed);
    this.net.now = 1000;
    this.host = new HostMatch({ seed, bot, online: true, rules, name: 'Hana' });
    this.host.tick(neutralInput(), this.net.now);
  }
  join(name = ''): ClientMatch {
    const [h, c] = this.net.pair();
    this.host.accept(h);
    const client = new ClientMatch(c, { name, seed: this.guests.length + 2 });
    this.guests.push({ client, link: c, runs: true, input: () => client.idle, events: [] });
    return client;
  }
  run(ticks: number): void {
    for (let i = 0; i < ticks; i++) {
      this.net.advance(STEP);
      this.host.tick(this.hostInput(), this.net.now);
      this.host.takeEvents();
      for (const g of this.guests) {
        if (g.runs) g.client.tick(g.input(), this.net.now);
        g.events.push(...g.client.takeEvents());
      }
    }
  }
}

/** A host and a client joined by a simulated network and driven by one virtual clock. */
export class Rig {
  readonly net: LoopbackNetwork;
  readonly host: HostMatch;
  readonly client: ClientMatch;
  readonly hostEvents: SimEvent[] = [];
  readonly clientEvents: SimEvent[] = [];
  link: LoopbackTransport;
  hostRuns = true;
  clientRuns = true;
  onTick: (() => void) | null = null;

  constructor(conditions = BAD_LINK, seed = 1, bot: Difficulty | null = null) {
    this.net = new LoopbackNetwork(conditions, seed);
    this.net.now = 1000;
    this.host = new HostMatch({ seed, bot, online: true, map: 0, makeToken: () => 'abc123' });
    const [h, c] = this.net.pair();
    this.link = c;
    this.host.accept(h);
    this.client = new ClientMatch(c, {
      seed,
      redial: () => {
        if (this.net.down) return Promise.reject(new Error('down'));
        const [h2, c2] = this.net.pair();
        this.link = c2;
        this.host.accept(h2);
        return Promise.resolve(c2);
      },
    });
  }

  run(ticks: number, host: () => PlayerInput = neutralInput, client: () => PlayerInput = neutralInput): void {
    for (let i = 0; i < ticks; i++) {
      this.net.advance(STEP);
      if (this.hostRuns) this.host.tick(host(), this.net.now);
      if (this.clientRuns) this.client.tick(client(), this.net.now);
      this.hostEvents.push(...this.host.takeEvents());
      this.clientEvents.push(...this.client.takeEvents());
      this.onTick?.();
    }
  }
  /** Lets pending promises (redials) settle between ticks. */
  async runAsync(ticks: number): Promise<void> {
    for (let i = 0; i < ticks; i++) { this.run(1); await Promise.resolve(); }
  }

  /** Bot brains for both ends. The client's brain sees only what the client's screen shows. */
  brains(a: Difficulty, b: Difficulty, seed: number): [() => PlayerInput, () => PlayerInput] {
    const hostBot = new Bot(0, a, seed + 5);
    return [() => hostBot.think(this.host.world), clientBrain(this.client, b, seed + 9)];
  }
}

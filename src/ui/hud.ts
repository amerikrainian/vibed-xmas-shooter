import { MAX_HP, WEAPONS } from '../sim/constants';
import { nameOf, type Seat, type SessionStatus, type View } from '../net/session';
import { $ } from './ui';

const fade = (el: HTMLElement, ms: number, from = 1): void => { el.animate([{ opacity: from }, { opacity: 0 }], { duration: ms, easing: 'ease-out' }); };

/** The other team, or the best of the other players when everyone is for themselves. -1 if there is nobody. */
export function leader(v: View): number {
  const mine = v.team[v.slot]!;
  let best = -1;
  v.scores.forEach((n, t) => { if (t !== mine && (v.rules.teams || v.players[t]!.present) && (best < 0 || n > v.scores[best]!)) best = t; });
  return best;
}

/** Fills a table with everyone present, the best first and teams kept together. */
export function scoreboard(table: HTMLTableElement, v: View, roster: readonly Seat[]): void {
  const mine = v.team[v.slot]!;
  const slots = v.players.map((_, i) => i).filter((i) => v.players[i]!.present);
  const side = (i: number): number => (v.rules.teams && v.team[i] !== mine ? 1 : 0);
  slots.sort((a, b) => side(a) - side(b) || v.players[b]!.kills - v.players[a]!.kills || v.players[a]!.deaths - v.players[b]!.deaths);
  const row = (cells: string[], head: boolean): HTMLTableRowElement => {
    const tr = document.createElement('tr');
    cells.forEach((text, i) => {
      const c = document.createElement(head || i === 0 ? 'th' : 'td');
      if (c.tagName === 'TH') c.setAttribute('scope', head ? 'col' : 'row');
      c.textContent = text;
      tr.append(c);
    });
    return tr;
  };
  const team = (text: string): string[] => (v.rules.teams ? [text] : []);
  const who = (i: number): string => (i === v.slot ? 'You' : `${nameOf(roster, i)}${roster[i]?.kind === 'bot' ? ' (bot)' : roster[i]?.kind === 'absent' ? ' (away)' : ''}`);
  table.tHead!.replaceChildren(row(['Player', ...team('Team'), 'Kills', 'Deaths'], true));
  table.tBodies[0]!.replaceChildren(...slots.map((i) => row([who(i), ...team(side(i) === 0 ? 'Yours' : 'Enemy'), String(v.players[i]!.kills), String(v.players[i]!.deaths)], false)));
}

export class Hud {
  private readonly shown = new Map<string, string>();

  private text(id: string, v: string): void {
    if (this.shown.get(id) === v) return;
    this.shown.set(id, v);
    $(id).textContent = v;
  }

  update(v: View, status: SessionStatus, roster: readonly Seat[]): void {
    const p = v.self;
    this.text('hp', String(Math.ceil(p.hp)));
    $('hp-bar').style.transform = `scaleX(${p.hp / MAX_HP})`;
    $('health').classList.toggle('low', p.hp <= 30);
    this.text('weapon', p.reload > 0 ? 'Reloading' : WEAPONS[p.weapon].name);
    this.text('mag', String(p.mag[p.weapon]));
    this.text('reserve', String(p.reserve[p.weapon]));
    const mine = v.team[v.slot]!;
    const rival = leader(v);
    this.text('self-name', v.rules.teams ? 'Your team' : 'You');
    this.text('score-self', String(v.scores[mine]));
    this.text('score-limit', `first to ${v.rules.limit}`);
    this.text('score-foe', rival < 0 ? '0' : String(v.scores[rival]));
    this.text('foe-name', v.rules.teams ? 'Enemies' : rival < 0 ? 'Nobody' : nameOf(roster, rival));
    this.text('ping', status.link === 'connected' && status.rtt > 0 ? `${Math.round(status.rtt)} ms` : status.link === 'waiting' ? 'Room open' : '');
    $('crosshair').hidden = !p.alive;
    this.text('center', v.phase === 'countdown' ? `Get ready\n${Math.ceil(v.phaseTicks / 60)}`
      : v.phase === 'playing' && !p.alive ? `You are down\nBack in ${Math.max(1, Math.ceil(p.respawn / 60))}` : '');
  }

  hit(kill: boolean): void { fade($('hitmark'), kill ? 600 : 220); }
  hurt(amount: number, angle: number): void {
    fade($('hurt'), 450, Math.min(1, 0.35 + amount / 60));
    const d = $('hurt-from');
    d.style.transform = `rotate(${angle}rad)`;
    fade(d, 900);
  }
  feed(text: string): void {
    const el = document.createElement('div');
    el.textContent = text;
    $('feed').append(el);
    while ($('feed').childElementCount > 3) $('feed').firstElementChild?.remove();
    setTimeout(() => { el.remove(); }, 4000);
  }
  reset(): void { $('feed').replaceChildren(); this.shown.clear(); }
}

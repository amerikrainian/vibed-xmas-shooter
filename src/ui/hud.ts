import { MAX_HP, WEAPONS } from '../sim/constants';
import type { SessionStatus, View } from '../net/session';
import { $ } from './ui';

const fade = (el: HTMLElement, ms: number, from = 1): void => { el.animate([{ opacity: from }, { opacity: 0 }], { duration: ms, easing: 'ease-out' }); };

export class Hud {
  private readonly shown = new Map<string, string>();
  foeName = 'Bot';

  private text(id: string, v: string): void {
    if (this.shown.get(id) === v) return;
    this.shown.set(id, v);
    $(id).textContent = v;
  }

  update(v: View, status: SessionStatus): void {
    const p = v.self;
    this.text('hp', String(Math.ceil(p.hp)));
    $('hp-bar').style.transform = `scaleX(${p.hp / MAX_HP})`;
    $('health').classList.toggle('low', p.hp <= 30);
    this.text('weapon', p.reload > 0 ? 'Reloading' : WEAPONS[p.weapon].name);
    this.text('mag', String(p.mag[p.weapon]));
    this.text('reserve', String(p.reserve[p.weapon]));
    this.text('score-self', String(p.kills));
    this.text('score-foe', String(v.foe.kills));
    this.text('foe-name', this.foeName);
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

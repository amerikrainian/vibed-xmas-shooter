import { RANGES, saveSettings, type Quality, type Settings } from '../settings';

export const $ = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T;
export type Screen = 'loading' | 'main' | 'invite' | 'busy' | 'lobby' | 'pause' | 'over' | 'message' | 'settings' | 'help';

/** Menus are plain HTML with real headings, labels and focus handling, so they work with a keyboard and screen readers. */
export class Ui {
  current: Screen | null = 'loading';
  private readonly back: (Screen | null)[] = [];
  onNavigate: ((s: Screen) => void) | null = null;

  constructor() {
    for (const b of document.querySelectorAll<HTMLElement>('[data-go]')) b.addEventListener('click', () => { this.onNavigate?.(b.dataset['go'] as Screen); });
    for (const b of document.querySelectorAll<HTMLElement>('[data-back]')) b.addEventListener('click', () => { this.show(this.back.pop() ?? 'main'); });
  }

  show(s: Screen | null): void {
    this.current = s;
    for (const el of document.querySelectorAll<HTMLElement>('[data-screen]')) el.hidden = el.dataset['screen'] !== s;
    if (s) document.querySelector<HTMLElement>(`[data-screen="${s}"] h1`)?.focus();
    else if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  }
  /** Opens a screen that returns to the present one. */
  open(s: Screen): void { this.back.push(this.current); this.show(s); }

  say(text: string): void {
    const el = $('announce');
    const p = document.createElement('p');
    p.textContent = text;
    el.append(p);
    while (el.childElementCount > 3) el.firstElementChild?.remove();
  }
  message(title: string, text: string): void {
    $('message-title').textContent = title;
    $('message-text').textContent = text;
    this.show('message');
    this.say(`${title}. ${text}`);
  }
  overlay(title: string | null, text = ''): void {
    const el = $('overlay');
    if (title === null) { el.hidden = true; return; }
    if (el.hidden || $('overlay-title').textContent !== title) this.say(`${title}. ${text}`);
    el.hidden = false;
    $('overlay-title').textContent = title;
    $('overlay-text').textContent = text;
  }

  bindSettings(s: Settings, changed: (key: keyof Settings) => void): void {
    const done = (k: keyof Settings): void => { saveSettings(s); changed(k); };
    for (const k of Object.keys(RANGES) as (keyof typeof RANGES)[]) {
      const el = $<HTMLInputElement>(`s-${k}`);
      const out = el.nextElementSibling as HTMLOutputElement;
      const percent = k === 'volume' || k === 'aimAssist';
      const text = (): string => (k === 'fov' ? `${s[k]}°` : percent ? `${Math.round(s[k] * 100)}%` : s[k].toFixed(2));
      const paint = (): void => { out.textContent = text(); el.setAttribute('aria-valuetext', text()); };
      [el.min, el.max, el.step] = RANGES[k].map(String) as [string, string, string];
      el.value = String(s[k]);
      paint();
      el.addEventListener('input', () => { s[k] = Number(el.value); paint(); done(k); });
    }
    const q = $<HTMLSelectElement>('s-quality');
    q.value = s.quality;
    q.addEventListener('change', () => { s.quality = q.value as Quality; done('quality'); });
    for (const [id, k] of [['s-autoQuality', 'autoQuality'], ['s-invertY', 'invertY'], ['fill-bot', 'fillBot']] as const) {
      const el = $<HTMLInputElement>(id);
      el.checked = s[k];
      el.addEventListener('change', () => { s[k] = el.checked; done(k); });
    }
    for (const el of document.querySelectorAll<HTMLInputElement>('[name="difficulty"]')) {
      el.checked = el.value === s.difficulty;
      el.addEventListener('change', () => { if (el.checked) { s.difficulty = el.value as Settings['difficulty']; done('difficulty'); } });
    }
  }
  showQuality(q: Quality): void { $<HTMLSelectElement>('s-quality').value = q; }
}

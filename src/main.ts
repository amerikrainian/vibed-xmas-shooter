import { Audio } from './audio/audio';
import { Game } from './game/game';
import { Input } from './input/input';
import { ClientMatch } from './net/client';
import { loadNetConfig } from './net/config';
import { HostMatch } from './net/host';
import { Dialler, NetError, createRoom, randomCode, validRoom, type NetErrorCode, type Room } from './net/peer';
import type { EndReason, SessionStatus } from './net/session';
import { Assets } from './render/assets';
import { QualityGovernor } from './render/quality';
import { Renderer } from './render/renderer';
import { loadSettings } from './settings';
import { Hud } from './ui/hud';
import { $, Ui } from './ui/ui';

const settings = loadSettings();
const ui = new Ui();
const audio = new Audio();
const hud = new Hud();
const assets = new Assets();
const governor = new QualityGovernor();
let room: Room | null = null;
let dialler: Dialler | null = null;
let attempt = 0;
let lastLink: SessionStatus['link'] | null = null;
let overShown = false;

const NET_TEXT: Record<NetErrorCode, [string, string]> = {
  'invalid-room': ['That is not a valid room', 'Room codes have 8 letters and numbers. Check the link or code and try again.'],
  'room-not-found': ['Room not found', 'The host may have closed it, or the link may be old. Ask for a new link.'],
  broker: ['Could not reach the matchmaking service', 'Check your internet connection and try again. Bot matches work without it.'],
  blocked: ['Could not connect to the other player', 'One of the networks does not allow direct connections. Try a different network, such as a phone hotspot instead of office or school Wi-Fi.'],
  unsupported: ['Online play is not available', 'This browser does not support WebRTC. Bot matches still work.'],
};
const END_TEXT: Record<EndReason, [string, string]> = {
  left: ['Opponent left', 'The other player has left the match.'],
  timeout: ['Connection lost', 'The other player did not come back within 15 seconds.'],
  away: ['You were away too long', 'The match ended because the game was in the background for more than 15 seconds.'],
  full: ['Room is full', 'Two people are already playing in this room.'],
  version: ['Different game versions', 'One of you has an older copy of the game. Both players should reload the page.'],
};

async function boot(): Promise<void> {
  await assets.load((d, t) => { $('load-text').textContent = `Loading… ${Math.round((d / t) * 100)}%`; });
  let renderer: Renderer;
  try {
    renderer = new Renderer($<HTMLCanvasElement>('canvas'), assets);
  } catch {
    ui.message('This device cannot show the game', 'It needs WebGL 2, which is missing or turned off in this browser.');
    return;
  }
  run(renderer);
}

function run(renderer: Renderer): void {
  const input = new Input($('game'), $('controls'), settings, {
    onDevice: (d) => { document.body.dataset['input'] = d; },
    onMenu: () => { openMenu(); },
  });
  const game = new Game(input, renderer, audio, hud, {
    event: (e, v) => {
      if (e.k === 'start') { overShown = false; if (ui.current === 'over') play(); ui.say('Get ready.'); }
      if (e.k === 'kill') {
        const [a, b] = [v.self.kills, v.foe.kills];
        ui.say(`${e.t === v.slot ? 'You are down' : `${hud.foeName} is down`}. ${a} to ${b}.`);
      }
    },
  });
  const host = (): HostMatch | null => (game.session instanceof HostMatch ? game.session : null);
  const online = (): boolean => (game.session !== null && game.session.status.link !== 'local');

  // --- screens ---
  function play(): void {
    document.body.dataset['mode'] = 'play';
    $('hud').hidden = $('controls').hidden = false;
    $('screens').classList.remove('dim');
    ui.show(null);
    input.setActive(true);
    input.capture();
    const h = host();
    if (h) h.paused = false;
  }
  let menuAt = 0;
  function openMenu(): void {
    if (!game.session || ui.current !== null) return;
    menuAt = performance.now();
    input.setActive(false);
    if (document.pointerLockElement) document.exitPointerLock();
    const h = host();
    const local = !online();
    if (h && local) h.paused = true;
    $('pause-title').textContent = local ? 'Paused' : 'Menu';
    $('pause-note').textContent = local ? '' : 'The match goes on while this menu is open.';
    $('pause-copy').hidden = room === null;
    $('screens').classList.add('dim');
    ui.show('pause');
  }
  function closeNetwork(): void {
    room?.close();
    dialler?.close();
    room = dialler = null;
  }
  function toMenu(): void {
    attempt++;
    game.stop();
    // A goodbye needs a moment to leave before the connection goes.
    const [r, d] = [room, dialler];
    room = dialler = null;
    setTimeout(() => { r?.close(); d?.close(); }, 500);
    input.setActive(false);
    if (document.pointerLockElement) document.exitPointerLock();
    document.body.dataset['mode'] = 'menu';
    $('hud').hidden = $('controls').hidden = true;
    $('screens').classList.remove('dim');
    ui.overlay(null);
    lastLink = null;
    overShown = false;
    if (location.hash) history.replaceState(null, '', location.pathname + location.search);
    ui.show('main');
  }

  // --- starting matches ---
  function startBot(): void {
    hud.foeName = 'Bot';
    overShown = false;
    game.start(new HostMatch({ seed: (Math.random() * 2 ** 31) | 0, bot: settings.difficulty, online: false }));
    play();
  }

  async function startHost(): Promise<void> {
    const mine = ++attempt;
    closeNetwork();
    busy('Creating room…');
    try {
      const config = await loadNetConfig();
      const match = new HostMatch({ seed: (Math.random() * 2 ** 31) | 0, bot: settings.fillBot ? settings.difficulty : null, online: true, makeToken: () => randomCode(24) });
      const made = await createRoom(config, (t) => { match.accept(t); });
      if (mine !== attempt) { made.close(); return; }
      room = made;
      match.onOpponent = (what): void => {
        overShown = false;
        hud.foeName = what === 'joined' ? 'Opponent' : 'Bot';
        const text = what === 'joined' ? 'Opponent joined' : what === 'left' ? 'Opponent left. A bot takes over' : 'Opponent lost connection. A bot takes over';
        hud.feed(text);
        ui.say(`${text}.`);
        if (ui.current !== null) play();
      };
      hud.foeName = settings.fillBot ? 'Bot' : 'Opponent';
      overShown = false;
      game.start(match);
      $<HTMLInputElement>('room-link').value = link();
      if (settings.fillBot) { play(); hud.feed('Room open. Copy the link from the menu'); } else { document.body.dataset['mode'] = 'menu'; ui.show('lobby'); }
    } catch (e) { if (mine === attempt) fail(e); }
  }

  async function join(text: string): Promise<void> {
    const code = (/room=([^&\s]*)/.exec(text)?.[1] ?? text).trim().toLowerCase();
    if (!validRoom(code)) { fail(new NetError('invalid-room')); return; }
    const mine = ++attempt;
    closeNetwork();
    busy('Connecting…');
    try {
      const d = new Dialler(await loadNetConfig(), code);
      dialler = d;
      const t = await d.dial();
      if (mine !== attempt) { t.close(); d.close(); return; }
      hud.foeName = 'Opponent';
      overShown = false;
      game.start(new ClientMatch(t, { redial: () => d.dial(), seed: Date.now() | 0 }));
      play();
    } catch (e) { if (mine === attempt) fail(e); }
  }

  function busy(text: string): void { $('busy-text').textContent = text; ui.show('busy'); }
  function fail(e: unknown): void {
    const code = e instanceof NetError ? e.code : 'broker';
    toMenu();
    ui.message(...NET_TEXT[code]);
  }
  const link = (): string => `${location.origin}${location.pathname}#room=${room?.code ?? ''}`;
  async function copy(button: HTMLElement): Promise<void> {
    const old = button.textContent;
    let ok = true;
    try { await navigator.clipboard.writeText(link()); } catch {
      const box = $<HTMLInputElement>('room-link');
      box.focus();
      box.select();
      ok = !box.closest('[hidden]');
    }
    button.textContent = ok ? (document.activeElement === $('room-link') ? 'Link selected' : 'Copied') : link();
    ui.say(button.textContent);
    setTimeout(() => { button.textContent = old; }, 2500);
  }

  // --- link state, end of match ---
  function follow(): void {
    const s = game.session;
    if (!s) return;
    const { link: now, end, deadline } = s.status;
    if (now === 'ended' && end) {
      toMenu();
      ui.message(...END_TEXT[end]);
      return;
    }
    if (now === 'reconnecting') {
      const left = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
      ui.overlay('Reconnecting', `The match is paused and ends in ${left} ${left === 1 ? 'second' : 'seconds'} if the connection does not return.`);
    } else if (lastLink === 'reconnecting') { ui.overlay(null); ui.say('Connection restored.'); }
    lastLink = now;

    const v = game.view;
    if (v?.phase === 'over' && v.winner !== -1) {
      if (!overShown) {
        overShown = true;
        input.setActive(false);
        if (document.pointerLockElement) document.exitPointerLock();
        $('over-title').textContent = v.winner === v.slot ? 'Victory' : 'Defeat';
        $('over-score').textContent = `You ${v.self.kills}, ${hud.foeName} ${v.foe.kills}`;
        $('screens').classList.add('dim');
        ui.show('over');
      }
      const { self, foe } = s.status.rematch;
      const wait = self && !foe && now === 'connected';
      $<HTMLButtonElement>('rematch').disabled = wait;
      const note = wait ? 'Waiting for the other player…' : foe ? 'The other player wants a rematch.' : '';
      if ($('over-note').textContent !== note) { $('over-note').textContent = note; if (note) ui.say(note); }
    }
  }

  // --- wiring ---
  $('play-bot').addEventListener('click', startBot);
  $('host').addEventListener('click', () => void startHost());
  $('join-form').addEventListener('submit', (e) => { e.preventDefault(); void join($<HTMLInputElement>('join-code').value); });
  $('invite-join').addEventListener('click', () => void join(location.hash));
  $('busy-cancel').addEventListener('click', toMenu);
  $('lobby-cancel').addEventListener('click', toMenu);
  $('copy-link').addEventListener('click', (e) => void copy(e.currentTarget as HTMLElement));
  $('pause-copy').addEventListener('click', (e) => void copy(e.currentTarget as HTMLElement));
  $('share-link').hidden = typeof navigator.share !== 'function';
  $('share-link').addEventListener('click', () => { void navigator.share({ title: 'Snowdown Arena', url: link() }).catch(() => undefined); });
  $('resume').addEventListener('click', play);
  $('leave').addEventListener('click', toMenu);
  $('over-leave').addEventListener('click', toMenu);
  $('overlay-leave').addEventListener('click', toMenu);
  $('rematch').addEventListener('click', () => game.session?.requestRematch());
  $('open-settings').addEventListener('click', () => { ui.open('settings'); });
  $('pause-settings').addEventListener('click', () => { ui.open('settings'); });
  $('open-help').addEventListener('click', () => { ui.open('help'); });
  $('pause-help').addEventListener('click', () => { ui.open('help'); });
  ui.onNavigate = (s): void => { if (s === 'main') toMenu(); else ui.show(s); };
  $('screens').addEventListener('click', (e) => { if ((e.target as Element).closest('button')) audio.play('click', 0.4); });
  addEventListener('keydown', (e) => { if (e.key === 'Escape' && ui.current === 'pause' && !e.repeat && !e.defaultPrevented && performance.now() - menuAt > 300) { e.preventDefault(); play(); } });

  ui.bindSettings(settings, (k) => {
    if (k === 'volume') audio.setVolume(settings.volume);
    if (k === 'fov') renderer.setFov(settings.fov);
    if (k === 'quality') { renderer.setQuality(settings.quality); governor.reset(); }
  });
  audio.setVolume(settings.volume);
  renderer.setQuality(settings.quality);
  renderer.setFov(settings.fov);

  const resize = (): void => { renderer.resize(); };
  addEventListener('resize', resize);
  addEventListener('orientationchange', () => { setTimeout(resize, 200); });
  document.addEventListener('pointerlockchange', () => { if (!document.pointerLockElement && ui.current === null && game.session) openMenu(); });
  document.addEventListener('visibilitychange', () => {
    const hidden = document.visibilityState === 'hidden';
    game.session?.setAway(hidden, Date.now());
    if (hidden && game.session && !online()) openMenu();
    if (hidden) input.setActive(false);
    else if (ui.current === null && game.session) input.setActive(true);
  });
  addEventListener('pagehide', (e) => { if (!e.persisted) game.session?.dispose(); });
  const sideways = matchMedia('(orientation: portrait) and (pointer: coarse)');
  sideways.addEventListener('change', () => { if (sideways.matches && !online()) openMenu(); });

  const canvas = $('canvas');
  let lost = false;
  canvas.addEventListener('webglcontextlost', (e) => {
    e.preventDefault();
    lost = true;
    if (game.session && !online()) openMenu();
    ui.overlay('Restoring graphics', 'The device took the graphics memory back. This should only take a moment.');
  });
  canvas.addEventListener('webglcontextrestored', () => { lost = false; ui.overlay(null); renderer.setQuality(renderer.quality); });

  let last = performance.now();
  let slowed = false;
  const loop = (t: number): void => {
    requestAnimationFrame(loop);
    const dt = Math.min(0.5, Math.max(0, (t - last) / 1000));
    last = t;
    game.frame(dt);
    follow();
    const q = settings.autoQuality && !lost && game.session ? governor.frame(dt, renderer.quality) : null;
    if (q) {
      renderer.setQuality(q);
      ui.showQuality(q);
      if (!slowed) hud.feed('Quality lowered to keep the game smooth');
      slowed = true;
    }
  };
  requestAnimationFrame(loop);

  const invited = /room=([^&]*)/.exec(location.hash)?.[1];
  const showInvite = (code: string): void => { $('invite-code').textContent = code; ui.show('invite'); };
  if (invited !== undefined) { if (validRoom(invited)) showInvite(invited); else ui.message(...NET_TEXT['invalid-room']); } else ui.show('main');
  addEventListener('hashchange', () => {
    const c = /room=([^&]*)/.exec(location.hash)?.[1];
    if (c === undefined || game.session) return;
    if (validRoom(c)) showInvite(c); else ui.message(...NET_TEXT['invalid-room']);
  });

  if (import.meta.env.DEV || new URLSearchParams(location.search).has('debug'))
    void import('./game/debug').then((d) => { d.install({ game, renderer, assets, audio, settings, ui, online }); });
}

void boot();

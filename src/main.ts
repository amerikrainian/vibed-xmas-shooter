import { Audio } from './audio/audio';
import { Friends, friendName, type Friend } from './friends';
import { Game } from './game/game';
import { Input } from './input/input';
import { ClientMatch } from './net/client';
import { findRoom, randomCode, spaced } from './net/codes';
import { loadNetConfig, type NetConfig } from './net/config';
import { HostMatch } from './net/host';
import { Dialler, NetError, createRoom, type NetErrorCode, type Room } from './net/peer';
import { nameOf, type EndReason, type Seat, type SessionStatus, type View } from './net/session';
import { makeRules } from './sim/world';
import { MAX_MAP } from './sim/mapgen';
import type { Rules } from './sim/types';
import { Assets } from './render/assets';
import { QualityGovernor } from './render/quality';
import { Renderer } from './render/renderer';
import { loadSettings } from './settings';
import { Hud, leader, scoreboard } from './ui/hud';
import { $, Ui } from './ui/ui';

const settings = loadSettings();
const friends = new Friends({
  // Even naming localStorage can throw where storage is blocked.
  getItem: (k) => localStorage.getItem(k),
  setItem: (k, v) => { localStorage.setItem(k, v); },
});
const ui = new Ui();
const audio = new Audio();
const hud = new Hud();
const assets = new Assets();
const governor = new QualityGovernor();
let room: Room | null = null;
let dialler: Dialler | null = null;
/** Whom the open room is for, if it is not an ordinary one. */
let waitingFor: Friend | null = null;
let attempt = 0;
let lastLink: SessionStatus['link'] | null = null;
let overShown = false;
let roster: readonly Seat[] = [];
let lobbyShown = '';

/** An iPhone browser tab, where only a Home Screen icon gets rid of the toolbars: Safari has no fullscreen for pages. */
const needsInstall = /iPhone|iPod/.test(navigator.userAgent) && !(navigator as { standalone?: boolean }).standalone && !matchMedia('(display-mode: standalone)').matches;

const NET_TEXT: Record<NetErrorCode, [string, string]> = {
  'invalid-room': ['That is not a valid room', 'Room codes have 6 digits. Check the link or code and try again.'],
  taken: ['Could not open the room', 'It is in use. Wait a minute and try again.'],
  'room-not-found': ['Room not found', 'The host may have closed it, or the link may be old. Ask for a new link.'],
  broker: ['Could not reach the matchmaking service', 'Check your internet connection and try again. Bot matches work without it.'],
  blocked: ['Could not connect to the other player', 'One of the networks does not allow direct connections. Try a different network, such as a phone hotspot instead of office or school Wi-Fi.'],
  unsupported: ['Online play is not available', 'This browser does not support WebRTC. Bot matches still work.'],
};
const END_TEXT: Record<EndReason, [string, string]> = {
  left: ['Opponent left', 'The other player has left the match.'],
  timeout: ['Connection lost', 'The other player did not come back within 15 seconds.'],
  away: ['You were away too long', 'The match ended because the game was in the background for more than 15 seconds.'],
  full: ['Room is full', 'Every place in this room is taken.'],
  version: ['Different game versions', 'Someone has an older copy of the game. Everyone should reload the page.'],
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
      if (e.k === 'start') { overShown = false; if (ui.current !== null) play(); ui.say('Get ready.'); }
      // With eight players there is a kill every second or so: only our own are worth interrupting for.
      if (e.k === 'kill' && (e.p === v.slot || e.t === v.slot)) {
        const name = (slot: number): string => nameOf(game.session?.roster ?? [], slot);
        const rival = leader(v);
        ui.say(`${e.t !== v.slot ? `${name(e.t)} is down` : e.p === e.t || v.rules.size === 2 ? 'You are down' : `${name(e.p)} took you down`}. ${v.scores[v.team[v.slot]!]} to ${rival < 0 ? 0 : v.scores[rival]}.`);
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
    $('pause-note').textContent = local ? '' : `The match goes on while this menu is open.${room && !waitingFor ? ` Room code ${spaced(room.code)}.` : ''}`;
    $('pause-copy').hidden = room === null || waitingFor !== null;
    $('pause-team').hidden = !game.view?.rules.teams;
    if (game.view) scoreboard($<HTMLTableElement>('pause-scores'), game.view, game.session.roster);
    $('screens').classList.add('dim');
    ui.show('pause');
  }
  function closeNetwork(): void {
    room?.close();
    dialler?.close();
    room = dialler = waitingFor = null;
  }
  function toMenu(): void {
    attempt++;
    game.stop();
    // A goodbye needs a moment to leave before the connection goes.
    const [r, d] = [room, dialler];
    room = dialler = waitingFor = null;
    setTimeout(() => { r?.close(); d?.close(); }, 500);
    input.setActive(false);
    if (document.pointerLockElement) document.exitPointerLock();
    document.body.dataset['mode'] = 'menu';
    $('hud').hidden = $('controls').hidden = true;
    $('screens').classList.remove('dim');
    ui.overlay(null);
    lastLink = null;
    overShown = false;
    roster = [];
    lobbyShown = '';
    if (location.hash) history.replaceState(null, '', location.pathname + location.search);
    showFriends();
    ui.show('main');
  }

  // --- starting matches ---
  const asked = new URLSearchParams(location.search);
  const forcedMap = asked.has('debug') && asked.has('map') ? { map: Math.min(MAX_MAP, Math.max(0, Math.floor(Number(asked.get('map'))) || 0)) } : {};
  const newMatch = (rules: Rules, online: boolean, fill: boolean, friend?: Friend): HostMatch =>
    new HostMatch({ seed: (Math.random() * 2 ** 31) | 0, rules, online, name: settings.name, ...forcedMap, bot: fill ? settings.difficulty : null, makeToken: () => randomCode(), pairing: friends.pairing(friend) });
  function startBot(): void {
    overShown = false;
    roster = [];
    game.start(newMatch(makeRules(settings.players, settings.teams), false, settings.players > 1));
    play();
  }

  /** The lobby of an online room: the host invites and starts, guests wait. */
  function showLobby(v: View | null, seats: readonly Seat[]): void {
    const h = host();
    const size = seats.length;
    const here = seats.filter((s) => s.kind === 'human').length;
    $('lobby-title').textContent = waitingFor ? `Waiting for ${friendName(waitingFor)}` : size === 2 ? 'Waiting for an opponent' : 'Waiting for players';
    $('lobby-text').textContent = !h ? `${here} of ${size} players are here. The host starts the match.`
      : waitingFor ? 'The match starts when they choose you in their game.'
      : size === 2 ? 'Tell your opponent the code, or send the link. The match starts when they join.'
        : `Tell the others the code, or send the link. ${here} of ${size} players are here. The match starts when everyone is, or when you start it.`;
    $('lobby-start').hidden = h === null;
    $('lobby-invite').hidden = h === null || waitingFor !== null;
    $('lobby-players').hidden = size === 2;
    if (size === 2) $('lobby-start').hidden = true;
    $<HTMLButtonElement>('lobby-start').disabled = !h?.canStart;
    $('lobby-team').hidden = !v?.rules.teams;
    $('lobby-cancel').textContent = h ? 'Close room' : 'Leave';
    const mine = v?.team[v.slot];
    $('lobby-list').replaceChildren(...seats.flatMap((s, i) => {
      if (s.kind === 'empty') return [];
      const li = document.createElement('li');
      li.textContent = `${i === (v?.slot ?? 0) ? `You (${nameOf(seats, i)})` : nameOf(seats, i)}${v?.rules.teams ? `, ${v.team[i] === mine ? 'your' : 'enemy'} team` : ''}`;
      return [li];
    }));
    if (ui.current === 'lobby') return;
    input.setActive(false);
    if (document.pointerLockElement) document.exitPointerLock();
    document.body.dataset['mode'] = 'menu';
    $('hud').hidden = $('controls').hidden = true;
    ui.show('lobby');
  }

  /** Opens a room and starts hosting in it, unless attempt `mine` has been given up by then. */
  async function openRoom(config: NetConfig, mine: number, match: HostMatch, friend?: Friend): Promise<void> {
    const made = await createRoom(config, (t) => { match.accept(t); }, friend && { code: friend.code, token: friends.secret });
    if (mine !== attempt) { made.close(); return; }
    room = made;
    waitingFor = friend ?? null;
    overShown = false;
    roster = [];
    game.start(match);
    $<HTMLInputElement>('room-link').value = link();
    $('lobby-code').textContent = spaced(made.code);
  }
  async function dialRoom(config: NetConfig, mine: number, code: string): Promise<void> {
    const d = new Dialler(config, code);
    dialler = d;
    const t = await d.dial();
    if (mine !== attempt) { t.close(); d.close(); return; }
    overShown = false;
    roster = [];
    game.start(new ClientMatch(t, { redial: () => d.dial(), seed: Date.now() | 0, name: settings.name, pairing: friends.pairing() }));
    play();
  }

  async function startHost(): Promise<void> {
    const mine = ++attempt;
    closeNetwork();
    busy('Creating room…');
    try {
      const match = newMatch(makeRules(Math.max(2, settings.players), settings.teams), true, settings.fillBot);
      await openRoom(await loadNetConfig(), mine, match);
      if (mine !== attempt || !room) return;
      if (settings.fillBot) { play(); hud.feed(`Room open. The code is ${room.code}`); ui.say(`Room open. The code is ${spaced(room.code)}.`); } else showLobby(null, match.roster);
    } catch (e) { if (mine === attempt) fail(e); }
  }

  async function join(text: string): Promise<void> {
    const code = findRoom(text);
    if (code === null) { fail(new NetError('invalid-room')); return; }
    const mine = ++attempt;
    closeNetwork();
    busy('Connecting…');
    try { await dialRoom(await loadNetConfig(), mine, code); } catch (e) { if (mine === attempt) fail(e); }
  }
  async function pasteAndJoin(): Promise<void> {
    const mine = ++attempt;
    let text: string;
    try { text = await navigator.clipboard.readText(); } catch {
      if (mine === attempt) ui.message('Could not paste', 'The browser did not allow it. Paste into the room code field instead.');
      return;
    }
    if (mine !== attempt) return;
    if (findRoom(text) === null) ui.message('Nothing to join', 'There is no room code or link on the clipboard. Copy the invitation first.');
    else await join(text);
  }

  // --- friends ---
  /** Whoever comes first opens the room that both know, and the other finds it taken and joins. */
  async function meet(f: Friend): Promise<void> {
    const mine = ++attempt;
    closeNetwork();
    busy(`Looking for ${friendName(f)}…`);
    const is = (e: unknown, code: NetErrorCode): boolean => e instanceof NetError && e.code === code;
    try {
      const config = await loadNetConfig();
      for (let left = 4; mine === attempt; left--) {
        try {
          const match = newMatch(makeRules(2), true, false, f);
          await openRoom(config, mine, match, f);
          if (mine === attempt) showLobby(null, match.roster);
          return;
        } catch (e) { if (!is(e, 'taken')) throw e; }
        if (mine !== attempt) return;
        // Their room can close between the two steps, for example when they have just left a match.
        try { await dialRoom(config, mine, f.code); return; } catch (e) { if (!is(e, 'room-not-found') || left <= 1) throw e; }
        if (mine !== attempt) return;
        closeNetwork();
        await new Promise((ok) => { setTimeout(ok, 500); });
      }
    } catch (e) { if (mine === attempt) fail(e); }
  }
  function showFriends(): void {
    const last = friends.list[0];
    $('friends-row').hidden = !last;
    if (last) $('friend-play').textContent = `Play with ${friendName(last)}`;
    $('friends-list').replaceChildren(...friends.list.map((f) => {
      const li = document.createElement('li');
      const button = (text: string, act: () => void): HTMLButtonElement => {
        const b = document.createElement('button');
        b.type = 'button';
        b.textContent = text;
        b.addEventListener('click', act);
        return b;
      };
      li.append(button(`Play with ${friendName(f)}`, () => void meet(f)), button('Forget', () => {
        friends.forget(f.id);
        showFriends();
        ui.say(`Forgot ${friendName(f)}.`);
        // The button that had the focus is gone.
        ui.show(friends.list.length > 0 ? 'friends' : 'main');
      }));
      li.lastElementChild!.setAttribute('aria-label', `Forget ${friendName(f)}`);
      return li;
    }));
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
  /** Tells the player who came, went, dropped out or returned since the last look. */
  function announce(before: readonly Seat[], now: readonly Seat[], me: number): void {
    now.forEach((s, i) => {
      const was = before[i];
      if (i === me || !was || (was.kind === s.kind && was.name === s.name)) return;
      const gone = `${s.kind === 'bot' ? '. A bot takes over' : ''}`;
      const text = s.kind === 'human' ? `${nameOf(now, i)} ${was.kind === 'absent' ? 'is back' : 'joined'}`
        : s.kind === 'absent' ? `${nameOf(now, i)} lost connection`
          : was.kind === 'human' || was.kind === 'absent' ? `${nameOf(before, i)} left${gone}` : '';
      if (!text) return;
      hud.feed(text);
      ui.say(`${text}.`);
    });
  }
  function follow(): void {
    const s = game.session;
    if (!s) return;
    const { link: now, end, deadline } = s.status;
    const big = s.roster.length > 2;
    if (now === 'ended' && end) {
      toMenu();
      const [title, text] = END_TEXT[end];
      if (big && end === 'left') ui.message('The host left', 'The match ended because the host closed the room.');
      else ui.message(title, big && end === 'timeout' ? 'The connection to the host was lost.' : text);
      return;
    }
    if (now === 'reconnecting') {
      const left = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
      ui.overlay('Reconnecting', `The match is paused and ends in ${left} ${left === 1 ? 'second' : 'seconds'} if the connection does not return.`);
    } else if (lastLink === 'reconnecting') { ui.overlay(null); ui.say('Connection restored.'); }
    lastLink = now;

    const v = game.view;
    if (v && s.roster !== roster) { announce(roster, s.roster, v.slot); roster = s.roster; }
    if (v?.phase === 'waiting' && (ui.current === null || ui.current === 'lobby' || ui.current === 'over')) {
      const key = JSON.stringify([s.roster, v.team]);
      if (key !== lobbyShown || ui.current !== 'lobby') { lobbyShown = key; showLobby(v, s.roster); }
      // The start event can overtake the snapshot that says so, which would leave a guest in the lobby.
    } else if (v && v.phase !== 'waiting' && ui.current === 'lobby') play();
    if (v?.phase === 'over' && v.winner !== -1) {
      if (!overShown) {
        overShown = true;
        input.setActive(false);
        if (document.pointerLockElement) document.exitPointerLock();
        const mine = v.team[v.slot]!;
        const rival = leader(v);
        $('over-title').textContent = v.winner === mine ? 'Victory' : 'Defeat';
        $('over-score').textContent = v.rules.teams ? `Your team ${v.scores[mine]}, enemies ${v.scores[rival]}`
          : big ? `You ${v.scores[mine]}, ${v.winner === mine ? 'second' : 'winner'} ${nameOf(s.roster, rival)} ${v.scores[rival]}`
            : `You ${v.scores[mine]}, ${nameOf(s.roster, rival)} ${v.scores[rival]}`;
        scoreboard($<HTMLTableElement>('over-scores'), v, s.roster);
        $('screens').classList.add('dim');
        ui.show('over');
      }
      const { self, others } = s.status.rematch;
      // In a larger match the host's word is enough.
      const wait = self && now === 'connected' && (big || !others);
      $<HTMLButtonElement>('rematch').disabled = wait;
      const note = wait ? (big ? 'Waiting for the host…' : 'Waiting for the other player…') : others ? (big ? 'Someone wants a rematch.' : 'The other player wants a rematch.') : '';
      if ($('over-note').textContent !== note) { $('over-note').textContent = note; if (note) ui.say(note); }
    }
  }

  // --- wiring ---
  $('play-bot').addEventListener('click', startBot);
  $('host').addEventListener('click', () => void startHost());
  $('join-form').addEventListener('submit', (e) => { e.preventDefault(); void join($<HTMLInputElement>('join-code').value); });
  $<HTMLInputElement>('join-code').addEventListener('input', (e) => {
    // Typing the last digit or pasting an invitation is enough. Deleting is not a wish to join.
    if (!(e as InputEvent).inputType?.startsWith('delete') && findRoom((e.target as HTMLInputElement).value) !== null) void join((e.target as HTMLInputElement).value);
  });
  $('paste-join').hidden = typeof (navigator.clipboard as Clipboard | undefined)?.readText !== 'function';
  $('paste-join').addEventListener('click', () => void pasteAndJoin());
  $('friend-play').addEventListener('click', () => { const f = friends.list[0]; if (f) void meet(f); });
  $('open-friends').addEventListener('click', () => { ui.show('friends'); });
  showFriends();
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
  $('lobby-start').addEventListener('click', () => host()?.start());
  $('lobby-team').addEventListener('click', () => game.session?.switchTeam());
  $('pause-team').addEventListener('click', () => { game.session?.switchTeam(); play(); });
  $('open-settings').addEventListener('click', () => { ui.open('settings'); });
  $('pause-settings').addEventListener('click', () => { ui.open('settings'); });
  $('open-help').addEventListener('click', () => { ui.open('help'); });
  $('pause-help').addEventListener('click', () => { ui.open('help'); });
  $('open-install').hidden = $('invite-install').hidden = !needsInstall;
  $('open-install').addEventListener('click', () => { ui.open('install'); });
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

  const showInvite = (): void => {
    const code = findRoom(location.hash);
    if (code === null) { ui.message(...NET_TEXT['invalid-room']); return; }
    $('invite-code').textContent = spaced(code);
    ui.show('invite');
  };
  const invited = (): boolean => location.hash.includes('room=');
  if (invited()) showInvite(); else ui.show('main');
  addEventListener('hashchange', () => { if (invited() && !game.session) showInvite(); });

  if (import.meta.env.DEV || new URLSearchParams(location.search).has('debug'))
    void import('./game/debug').then((d) => { d.install({ game, renderer, assets, audio, settings, ui, online }); });
}

void boot();

// ARAM: Mayhem augment overlay. Main process: game polling, augment data, OCR, tray and the click-through overlay window.
const { app, BrowserWindow, clipboard, desktopCapturer, ipcMain, Menu, nativeImage, nativeTheme, safeStorage, screen, session, shell, Tray } = require('electron');
const { execFile } = require('child_process');
const fs = require('fs');
const https = require('https');
const path = require('path');
const zlib = require('zlib');
const Tesseract = require('tesseract.js');
const recognition = require('./recognition');

const SITE_URL = 'https://pbbpwns.github.io/aram/';
const DATA_URL = `${SITE_URL}data/overlay.json`;
const DOWNLOAD_URL = 'https://github.com/pbbpwns/aram/releases/latest';
// League's Live Client Data API; only answers while a game is running, with a self-signed certificate.
const LIVE_URL = 'https://127.0.0.1:2999/liveclientdata/allgamedata';
const LIVE_POLL_MS = 2000;
// Dev/testing: ARAM_DEMO=<screenshot> shows that image full screen and pretends a game is running as ARAM_CHAMPION.
const DEMO_IMAGE = process.env.ARAM_DEMO;
const DEMO_CHAMPION = process.env.ARAM_CHAMPION || 'jinx';

let overlayData = null;
let reader = null;
let overlayWindow = null;
let settingsWindow = null;
let tray = null;
let champion = null;
// What the app is doing, shown in the window and the menu-bar menu: 'loading' | 'no-data' | 'ready'.
let phase = 'loading';
let watching = false;
let captureError = null;
let quitting = false;

const SETTINGS_DEFAULTS = { overlayEnabled: true, showWindowAtLaunch: true, platform: 'sg2', theme: 'system' };
const settingsPath = () => path.join(app.getPath('userData'), 'settings.json');
let settings = { ...SETTINGS_DEFAULTS };
try { settings = { ...SETTINGS_DEFAULTS, ...JSON.parse(fs.readFileSync(settingsPath(), 'utf8')) }; } catch { /* first run */ }
// Test switches in the tray menu, for measuring what the overlay costs in frames (see README: Measuring FPS cost).
const tests = { capturePaused: false, overlayHidden: false };
const PROFILE = Boolean(process.env.ARAM_PROFILE);
// ARAM_TESTS=capturePaused,overlayHidden starts with those switches on (scripted measurements).
for (const name of (process.env.ARAM_TESTS || '').split(',')) if (name in tests) tests[name] = true;

// The window's Match section: the ten players from the Live Client Data API (local, no Riot API key needed).
// Only the roster is kept during the game, so the window isn't updated while playing; withStats adds the final
// K/D/A and CS for the result card at the end.
let match = null;
function matchSummary(game, withStats = false) {
  const me = ownPlayer(game);
  const players = (game.allPlayers || []).map((player) => {
    const scores = player.scores || {};
    return {
      team: player.team,
      champion: player.championName,
      icon: (player.rawChampionName || '').replace('game_character_displayname_', ''),
      name: player.riotIdGameName || (player.riotId || player.summonerName || '').split('#')[0],
      tag: player.riotIdTagLine || (player.riotId || '').split('#')[1] || '',
      bot: Boolean(player.isBot),
      me: player === me,
      ...(withStats ? { kills: scores.kills || 0, deaths: scores.deaths || 0, assists: scores.assists || 0, cs: scores.creepScore || 0 } : {}),
    };
  });
  return withStats ? { gameTime: Math.round((game.gameData && game.gameData.gameTime) || 0), players } : { players };
}

// Ranks and champion mastery come from Riot's web API, which needs a Riot API key. Each user pastes their own in the
// window; it is encrypted with safeStorage and kept in this computer's app data only (never in the app or the repo).
// ARAM_RIOT_KEY=<key> stores a key on launch.
const PLATFORMS = ['sg2', 'ph2', 'th2', 'tw2', 'vn2', 'kr', 'jp1', 'oc1', 'na1', 'br1', 'la1', 'la2', 'euw1', 'eun1', 'tr1', 'ru', 'me1'];
// Riot ID lookups (account-v1) are global data served by the nearest regional cluster.
const ACCOUNT_CLUSTER = { na1: 'americas', br1: 'americas', la1: 'americas', la2: 'americas', euw1: 'europe', eun1: 'europe', tr1: 'europe', ru: 'europe', me1: 'europe' };
const riotKeyPath = () => path.join(app.getPath('userData'), 'riot-key.bin');
let riotKeyError = null;

function riotKey() {
  try { return safeStorage.decryptString(fs.readFileSync(riotKeyPath())); } catch { return null; }
}

function setRiotKey(value) {
  const key = String(value || '').trim();
  if (key) fs.writeFileSync(riotKeyPath(), safeStorage.encryptString(key));
  else fs.rmSync(riotKeyPath(), { force: true });
  riotKeyError = null;
  playerInfo.clear();
}

async function riotGet(host, apiPath) {
  const response = await fetch(`https://${host}.api.riotgames.com${apiPath}`, { headers: { 'X-Riot-Token': riotKey() }, signal: AbortSignal.timeout(8000) });
  if (response.status === 401 || response.status === 403) throw Object.assign(new Error('Riot API key was rejected (expired or invalid)'), { fatal: true });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Riot API ${response.status}`);
  return response.json();
}

// Champion name key (as in rawChampionName, e.g. "MonkeyKing") -> numeric id, from Data Dragon; cached for offline use.
let championIds = null;
async function loadChampionIds() {
  const cachePath = path.join(app.getPath('userData'), 'champion-ids.json');
  try {
    const versions = await (await fetch('https://ddragon.leagueoflegends.com/api/versions.json')).json();
    const { data } = await (await fetch(`https://ddragon.leagueoflegends.com/cdn/${versions[0]}/data/en_US/champion.json`)).json();
    championIds = Object.fromEntries(Object.values(data).map((entry) => [entry.id.toLowerCase(), Number(entry.key)]));
    fs.writeFileSync(cachePath, JSON.stringify(championIds));
  } catch {
    try { championIds = JSON.parse(fs.readFileSync(cachePath, 'utf8')); } catch { championIds = {}; }
  }
}

const titleCase = (word) => word.charAt(0) + word.slice(1).toLowerCase();
function rankLabel(entries) {
  const entry = (entries || []).find((queue) => queue.queueType === 'RANKED_SOLO_5x5') || (entries || []).find((queue) => queue.queueType === 'RANKED_FLEX_SR');
  if (!entry) return 'Unranked';
  return ['MASTER', 'GRANDMASTER', 'CHALLENGER'].includes(entry.tier) ? `${titleCase(entry.tier)} ${entry.leaguePoints} LP` : `${titleCase(entry.tier)} ${entry.rank}`;
}

// "<riot id>|<champion>" -> { rank, mastery } or { pending: true }; looked up once per player and champion.
const playerInfo = new Map();
async function lookupPlayer(player) {
  const id = `${player.name}#${player.tag}|${player.icon}`;
  if (playerInfo.has(id)) return;
  playerInfo.set(id, { pending: true });
  try {
    const cluster = ACCOUNT_CLUSTER[settings.platform] || 'asia';
    const account = await riotGet(cluster, `/riot/account/v1/accounts/by-riot-id/${encodeURIComponent(player.name)}/${encodeURIComponent(player.tag)}`);
    if (!account) { playerInfo.set(id, {}); return; }
    const championId = championIds[player.icon.toLowerCase()];
    const [entries, mastery] = await Promise.all([
      riotGet(settings.platform, `/lol/league/v4/entries/by-puuid/${account.puuid}`),
      championId ? riotGet(settings.platform, `/lol/champion-mastery/v4/champion-masteries/by-puuid/${account.puuid}/by-champion/${championId}`) : null,
    ]);
    playerInfo.set(id, { rank: rankLabel(entries), mastery: mastery ? mastery.championLevel : 0 });
  } catch (error) {
    playerInfo.delete(id);
    if (error.fatal) riotKeyError = error.message;
    console.warn(`Rank lookup failed for a player: ${error.message}`);
  }
}

// Look players up a few at a time (well inside a key's 20 requests/second), then refresh the window.
let lookingUp = false;
async function lookupMatch() {
  if (lookingUp || !match || !riotKey() || riotKeyError || !safeStorage.isEncryptionAvailable()) return;
  lookingUp = true;
  if (!championIds) await loadChampionIds();
  const todo = match.players.filter((player) => !player.bot && player.tag && !playerInfo.has(`${player.name}#${player.tag}|${player.icon}`));
  for (let i = 0; i < todo.length; i += 3) await Promise.all(todo.slice(i, i + 3).map(lookupPlayer));
  lookingUp = false;
  if (todo.length) { sendMatch(); refreshUi(); }
}

function withPlayerInfo(summary) {
  return summary && { ...summary, players: summary.players.map((player) => ({ ...player, ...playerInfo.get(`${player.name}#${player.tag}|${player.icon}`) })) };
}

// The last finished game ({ win, gameTime, players, mvp }), shown in the window until the next game starts.
let result = null;

// MVP: best (kills + assists) / deaths, then most kills; the same simple rule for both teams.
function mvpIndex(players) {
  const score = (player) => (player.kills + player.assists) / Math.max(1, player.deaths);
  return players.reduce((best, player, index) => {
    const leader = players[best];
    return score(player) > score(leader) || (score(player) === score(leader) && player.kills > leader.kills) ? index : best;
  }, 0);
}

function setResult(game, outcome) {
  const { gameTime, players } = withPlayerInfo(matchSummary(game, true));
  result = { win: outcome === 'Win', gameTime, players, mvp: players.length ? mvpIndex(players) : -1, endedAt: new Date().toISOString() };
  console.log(`Game over: ${outcome}`);
  showSettings();
  if (settingsWindow) settingsWindow.webContents.send('settings:result', result);
}

function sendMatch() {
  if (settingsWindow) settingsWindow.webContents.send('settings:match', withPlayerInfo(match));
}

function setMatch(next) {
  if (JSON.stringify(next) === JSON.stringify(match)) return;
  match = next;
  sendMatch();
  lookupMatch();
}

function newerVersion(latest, current) {
  const parts = (version) => String(version).split('.').map(Number);
  const [a, b] = [parts(latest), parts(current)];
  for (let i = 0; i < 3; i += 1) if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0);
  return false;
}

function uiState() {
  const name = champion && overlayData.champions[champion].name;
  let view;
  if (phase === 'loading') view = { status: 'Loading augment data…', tone: '' };
  else if (phase === 'no-data') view = { status: 'No augment data', detail: 'Connect to the internet and restart the app', tone: 'off' };
  else if (!settings.overlayEnabled) view = { status: 'Overlay off', detail: 'Turn on Enable overlay to show badges', tone: 'off' };
  else if (captureError) view = { status: 'Screen capture blocked', detail: captureError, tone: 'off' };
  else if (champion && watching) view = { status: 'Watching for augments', detail: `Playing ${name}`, tone: 'watching' };
  else if (champion) view = { status: `In game: ${name}`, detail: 'Badges appear when the augment screen opens', tone: 'live' };
  else view = { status: 'Waiting for a game', detail: 'Start an ARAM: Mayhem game', tone: '' };
  const latest = overlayData && overlayData.latestAppVersion;
  return {
    ...view,
    version: app.getVersion(),
    dataUpdated: overlayData && overlayData.generatedAt,
    updateVersion: latest && newerVersion(latest, app.getVersion()) ? latest : null,
    overlayEnabled: settings.overlayEnabled,
    showWindowAtLaunch: settings.showWindowAtLaunch,
    theme: settings.theme,
    // Login items only make sense for the installed app, not a development run.
    openAtLogin: app.isPackaged ? app.getLoginItemSettings().openAtLogin : null,
    match: withPlayerInfo(match),
    result,
    platform: settings.platform,
    platforms: PLATFORMS,
    riotKeySaved: Boolean(riotKey()),
    riotKeyError,
  };
}

let lastStatus = '';
function refreshUi() {
  const state = uiState();
  if (state.status !== lastStatus) console.log(state.status);
  lastStatus = state.status;
  tray.setToolTip(`ARAM Overlay: ${state.status}`);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: state.status, enabled: false },
    { type: 'separator' },
    { label: 'Overlay enabled', type: 'checkbox', checked: settings.overlayEnabled, click: (item) => setSetting('overlayEnabled', item.checked) },
    { label: 'Open ARAM Overlay…', click: showSettings },
    {
      label: 'Diagnostics',
      submenu: [
        { label: 'Pause screen capture', type: 'checkbox', checked: tests.capturePaused, click: (item) => setTest('capturePaused', item.checked) },
        { label: 'Hide overlay window', type: 'checkbox', checked: tests.overlayHidden, click: (item) => setTest('overlayHidden', item.checked) },
      ],
    },
    { type: 'separator' },
    { label: 'Quit ARAM Overlay', role: 'quit' },
  ]));
  if (settingsWindow) settingsWindow.webContents.send('settings:state', state);
}

// The overlay captures only when enabled (and not paused for a test); its window shows only when enabled.
function applyOverlay() {
  if (!overlayWindow) return;
  const visible = settings.overlayEnabled && !tests.overlayHidden;
  if (visible && !overlayWindow.isVisible()) overlayWindow.showInactive();
  if (!visible && overlayWindow.isVisible()) overlayWindow.hide();
  overlayWindow.webContents.send('capture-allowed', settings.overlayEnabled && !tests.capturePaused);
}

function setSetting(key, value) {
  if (key === 'openAtLogin') {
    if (app.isPackaged) app.setLoginItemSettings({ openAtLogin: value });
  } else if (key === 'riotKey') {
    setRiotKey(value);
    lookupMatch();
  } else if (key in SETTINGS_DEFAULTS) {
    if (key === 'platform') { playerInfo.clear(); riotKeyError = null; }
    settings[key] = value;
    fs.writeFileSync(settingsPath(), `${JSON.stringify(settings, null, 2)}\n`);
    if (key === 'platform') lookupMatch();
    // System / Light / Dark for the app window (the in-game overlay always stays dark).
    if (key === 'theme') nativeTheme.themeSource = value;
  }
  applyOverlay();
  refreshUi();
}

function setTest(name, on) {
  tests[name] = on;
  console.log(`[test] ${new Date().toISOString().slice(11, 19)} ${name} = ${on}`);
  applyOverlay();
  refreshUi();
}

function showSettings() {
  if (settingsWindow) {
    settingsWindow.show();
    settingsWindow.focus();
    return;
  }
  settingsWindow = new BrowserWindow({
    width: 780,
    height: 700,
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    title: 'ARAM Overlay',
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#141618' : '#f4f1e8',
    show: false,
    webPreferences: { preload: path.join(__dirname, 'settings-preload.js') },
  });
  settingsWindow.setMenuBarVisibility(false);
  settingsWindow.once('ready-to-show', () => settingsWindow.show());
  // Closing the window keeps the app (and the overlay) running; Quit is in the window, the menu bar and the Dock.
  settingsWindow.on('close', (event) => {
    if (quitting) return;
    event.preventDefault();
    settingsWindow.hide();
  });
  settingsWindow.loadFile(path.join(__dirname, 'settings.html'));
}

// ARAM_PROFILE=1: every 10 s, CPU per Electron process (the overlay page logs its own capture timings alongside).
function logProcessUsage() {
  const usage = app.getAppMetrics().map((metric) => `${metric.type} ${metric.cpu.percentCPUUsage.toFixed(1)}%`).join(', ');
  console.log(`[profile] ${new Date().toISOString().slice(11, 19)} cpu: ${usage}`);
}

// Fetch once per launch; fall back to the copy saved by the last successful fetch.
async function loadOverlayData() {
  // Dev/testing: ARAM_DATA_FILE=../data/overlay.json uses a local build of the data instead of the published one.
  if (process.env.ARAM_DATA_FILE) return JSON.parse(fs.readFileSync(process.env.ARAM_DATA_FILE, 'utf8'));
  const cachePath = path.join(app.getPath('userData'), 'overlay.json');
  try {
    const response = await fetch(DATA_URL, { signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const text = await response.text();
    const data = JSON.parse(text);
    fs.writeFileSync(cachePath, text);
    return data;
  } catch (error) {
    console.warn(`Augment data fetch failed (${error.message}); using saved copy`);
    return JSON.parse(fs.readFileSync(cachePath, 'utf8'));
  }
}

function liveGame() {
  return new Promise((resolve) => {
    const request = https.get(LIVE_URL, { rejectUnauthorized: false, timeout: 1000 }, (response) => {
      let body = '';
      response.on('data', (chunk) => { body += chunk; });
      response.on('end', () => { try { resolve(response.statusCode === 200 ? JSON.parse(body) : null); } catch { resolve(null); } });
    });
    request.on('timeout', () => request.destroy());
    request.on('error', () => resolve(null));
  });
}

const GAME_WINDOW_TITLE = 'League of Legends (TM) Client';

// macOS: League's game window in screen points, via JXA (no extra permission beyond Screen Recording, which exposes window names).
// layer 0 is an ordinary titled window, i.e. League's Windowed mode.
const WINDOW_SCRIPT = `
ObjC.import('CoreGraphics');
const list = ObjC.castRefToObject($.CGWindowListCopyWindowInfo($.kCGWindowListOptionOnScreenOnly, 0));
let found = null;
for (let i = 0; i < list.count && !found; i += 1) {
  const window = list.objectAtIndex(i);
  if (ObjC.unwrap(window.objectForKey('kCGWindowName')) !== '${GAME_WINDOW_TITLE}') continue;
  const bounds = window.objectForKey('kCGWindowBounds');
  found = { layer: ObjC.unwrap(window.objectForKey('kCGWindowLayer')) };
  for (const key of ['X', 'Y', 'Width', 'Height']) found[key.toLowerCase()] = ObjC.unwrap(bounds.objectForKey(key));
}
JSON.stringify(found);`;

function macGameWindow() {
  return new Promise((resolve) => {
    execFile('osascript', ['-l', 'JavaScript', '-e', WINDOW_SCRIPT], { timeout: 2000 }, (error, stdout) => {
      let found = null;
      try { found = error ? null : JSON.parse(stdout); } catch { /* treated as not found */ }
      // Borderless (layer 1000) fills the screen, which the overlay handles without window bounds.
      resolve(found && found.layer === 0 ? { x: found.x, y: found.y, width: found.width, height: found.height } : null);
    });
  });
}

// Windows: the exact rectangle League draws into (client area), via user32 through koffi, so no title-bar or
// display-scaling guesses are needed. Works for Borderless and Windowed alike.
let user32 = null;
function windowsGameWindow() {
  if (!user32) {
    const koffi = require('koffi');
    const library = koffi.load('user32.dll');
    koffi.struct('RECT', { left: 'long', top: 'long', right: 'long', bottom: 'long' });
    koffi.struct('POINT', { x: 'long', y: 'long' });
    user32 = {
      FindWindowW: library.func('void * __stdcall FindWindowW(const char16_t *className, const char16_t *windowName)'),
      GetClientRect: library.func('int __stdcall GetClientRect(void *window, _Out_ RECT *rect)'),
      ClientToScreen: library.func('int __stdcall ClientToScreen(void *window, _Inout_ POINT *point)'),
    };
  }
  const handle = user32.FindWindowW(null, GAME_WINDOW_TITLE);
  if (!handle) return null;
  const client = {};
  const origin = { x: 0, y: 0 };
  if (!user32.GetClientRect(handle, client) || !user32.ClientToScreen(handle, origin) || !client.right || !client.bottom) return null;
  // Physical pixels -> Electron's points, the unit the overlay page measures the screen in.
  const bounds = screen.screenToDipRect(null, { x: origin.x, y: origin.y, width: client.right, height: client.bottom });
  return { ...bounds, titleBar: 0 };
}

// League's game area in screen points ({ x, y, width, height, titleBar? }), or null when it fills the screen or is unknown.
async function leagueWindow() {
  try {
    if (process.platform === 'darwin') return await macGameWindow();
    if (process.platform === 'win32') return windowsGameWindow();
  } catch (error) {
    console.warn(`League window lookup failed: ${error.message}`);
  }
  return null;
}

function ownPlayer(game) {
  const me = game && game.activePlayer;
  return (me && (game.allPlayers || []).find((entry) => (me.riotId && entry.riotId === me.riotId) || entry.summonerName === me.summonerName)) || null;
}

function championSlug(player) {
  if (!player) return null;
  const raw = (player.rawChampionName || '').replace('game_character_displayname_', '').toLowerCase();
  if (overlayData.champions[raw]) return raw;
  return Object.keys(overlayData.champions).find((slug) => overlayData.champions[slug].name === player.championName) || null;
}

// The side panel's content: first skill order and top core builds, with item names resolved.
function panelData(slug) {
  const { skillOrder = [], builds = [] } = overlayData.champions[slug];
  return { skillOrder, builds: builds.map((build) => ({ ...build, items: build.items.map((id) => ({ id, name: overlayData.items[id] || String(id) })) })) };
}

function setChampion(next) {
  if (next === champion) return;
  // A new game replaces the last result card.
  if (next && !champion && result) {
    result = null;
    if (settingsWindow) settingsWindow.webContents.send('settings:result', null);
  }
  champion = next;
  if (!champion) { watching = false; captureError = null; }
  overlayWindow.webContents.send('champion', champion);
  overlayWindow.webContents.send('panel', { data: champion && panelData(champion), itemIcon: overlayData.itemIcon });
  refreshUi();
}

// Screen capture costs the game frames, so the overlay only captures while an augment can be on screen.
// Augments are offered at these levels (the first at game start) and can be banked; the augment screen also pops up on
// death while one is banked, and the shop can only be used while dead or on the fountain. The overlay page stops
// watching once none of the augment screen, the card button and the shop shows (after any death or fountain time).
const AUGMENT_LEVELS = [3, 7, 11, 15, 21];
let lastLevel = 0;
// ARAM only lets you shop while dead or on the fountain, so the overlay also watches (for the shop) while dead.
let deadSent = false;

// Deaths are sent separately ('dead'): the overlay watches for the whole death, for the augment pop-up and the shop.
function watchReason(game) {
  const level = game.activePlayer.level || 0;
  const crossed = AUGMENT_LEVELS.find((augmentLevel) => lastLevel < augmentLevel && augmentLevel <= level);
  lastLevel = level;
  return crossed ? `level ${crossed}` : null;
}

let lastWindow = 'null';
async function pollGame() {
  if (DEMO_IMAGE) {
    if (!champion) { setChampion(DEMO_CHAMPION); overlayWindow.webContents.send('watch', 'demo'); }
  } else {
    let game = await liveGame();
    // The API keeps answering on the Victory/Defeat screen; treat the game as over from its GameEnd event,
    // keeping its final stats for the result card.
    const gameEnd = game && ((game.events && game.events.Events) || []).find((event) => event.EventName === 'GameEnd');
    if (gameEnd) {
      if (champion) setResult(game, gameEnd.Result);
      game = null;
    }
    const player = ownPlayer(game);
    setChampion(championSlug(player));
    setMatch(champion ? matchSummary(game) : null);
    if (!champion) lastLevel = 0;
    const reason = champion && watchReason(game);
    if (reason) overlayWindow.webContents.send('watch', reason);
    const dead = Boolean(champion && player.isDead);
    if (dead !== deadSent) overlayWindow.webContents.send('dead', dead);
    deadSent = dead;
  }
  const window = JSON.stringify(champion && !DEMO_IMAGE ? await leagueWindow() : null);
  if (window !== lastWindow) overlayWindow.webContents.send('league-window', JSON.parse(window));
  lastWindow = window;
  setTimeout(pollGame, LIVE_POLL_MS);
}

function createOverlay(display) {
  const window = new BrowserWindow({
    ...display.bounds,
    type: process.platform === 'darwin' ? 'panel' : undefined,
    transparent: true,
    frame: false,
    hasShadow: false,
    focusable: false,
    resizable: false,
    skipTaskbar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), backgroundThrottling: false },
  });
  window.setIgnoreMouseEvents(true);
  // League's borderless game window is itself at the screen-saver level (1000); one above keeps the badges on top of it.
  window.setAlwaysOnTop(true, 'screen-saver', 1);
  // skipTransformProcessType keeps the app in the Dock (Electron otherwise turns it into a background-only app here).
  window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
  window.webContents.on('console-message', (event) => console.log(`[overlay] ${event.message}`));
  window.loadFile(path.join(__dirname, 'overlay.html'));
  return window;
}

function showDemo(display) {
  const window = new BrowserWindow({ ...display.bounds, fullscreen: true, backgroundColor: '#000' });
  const image = `data:image/jpeg;base64,${fs.readFileSync(DEMO_IMAGE).toString('base64')}`;
  window.loadURL(`data:text/html,${encodeURIComponent(`<body style="margin:0;background:#000"><img src="${image}" style="width:100vw;height:100vh;object-fit:contain">`)}`);
}

// One copy at a time: launching it again just brings the window forward.
if (!app.requestSingleInstanceLock()) app.exit(0);
app.on('second-instance', () => { if (app.isReady()) showSettings(); });
app.on('activate', () => { if (app.isReady()) showSettings(); });
app.on('before-quit', () => { quitting = true; });

app.whenReady().then(async () => {
  if (process.platform === 'darwin') {
    Menu.setApplicationMenu(Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }]));
    // trayTemplate.png (+ @2x): macOS tints template images to match the menu bar.
    tray = new Tray(path.join(__dirname, 'trayTemplate.png'));
  } else {
    // Left-click opens the same menu as right-click.
    tray = new Tray(path.join(__dirname, 'tray.png'));
    tray.on('click', () => tray.popUpContextMenu());
  }
  nativeTheme.themeSource = settings.theme;
  if (process.env.ARAM_RIOT_KEY) setRiotKey(process.env.ARAM_RIOT_KEY);
  ipcMain.handle('settings:state', () => uiState());
  ipcMain.on('settings:set', (event, key, value) => setSetting(key, value));
  const LINKS = { site: SITE_URL, download: DOWNLOAD_URL, riot: 'https://developer.riotgames.com/' };
  ipcMain.on('settings:open', (event, target) => { if (LINKS[target]) shell.openExternal(LINKS[target]); });
  ipcMain.on('settings:quit', () => app.quit());
  ipcMain.on('settings:dismiss-result', () => { result = null; });
  // Share: screenshot just the result card (rect in page pixels) and put it on the clipboard.
  ipcMain.handle('settings:share', async (event, rect) => {
    const image = await settingsWindow.webContents.capturePage({
      x: Math.floor(rect.x), y: Math.floor(rect.y), width: Math.ceil(rect.width), height: Math.ceil(rect.height),
    });
    clipboard.writeImage(image);
    return true;
  });
  refreshUi();
  if (settings.showWindowAtLaunch) showSettings();
  try {
    overlayData = await loadOverlayData();
  } catch {
    phase = 'no-data';
    refreshUi();
    return;
  }

  // Assumes League runs full screen (or borderless) on the primary display.
  const display = screen.getPrimaryDisplay();
  session.defaultSession.setDisplayMediaRequestHandler(async (request, callback) => {
    const sources = await desktopCapturer.getSources({ types: ['screen'] });
    callback({ video: sources.find((source) => source.display_id === String(display.id)) || sources[0] });
  });

  // Under Electron tesseract.js treats langPath as a web URL, but it reads its cache folder first:
  // unpack the bundled English model there so it never downloads anything.
  const cachePath = app.getPath('userData');
  const modelPath = path.join(cachePath, 'eng.traineddata');
  if (!fs.existsSync(modelPath)) fs.writeFileSync(modelPath, zlib.gunzipSync(fs.readFileSync(require.resolve('@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz'))));
  reader = await recognition.createReader(Tesseract, { cachePath });
  ipcMain.handle('read-names', async (event, images) => Promise.all(images.map(async (image) => {
    const { text, name } = await reader.readName(Buffer.from(image), overlayData.augments);
    console.log(`Read "${text}" -> ${name || '?'}`);
    return { name, ...(champion && name ? recognition.rankFor(overlayData, champion, name) : null) };
  })));
  ipcMain.on('capture-error', (event, message) => { captureError = message; refreshUi(); });
  ipcMain.on('watching', (event, on) => { watching = on; refreshUi(); });

  if (DEMO_IMAGE) showDemo(display);
  overlayWindow = createOverlay(display);
  overlayWindow.webContents.once('did-finish-load', () => {
    if (PROFILE) {
      overlayWindow.webContents.send('profile', true);
      setInterval(logProcessUsage, 10000);
    }
    phase = 'ready';
    applyOverlay();
    refreshUi();
    pollGame();
  });
});

app.on('window-all-closed', (event) => event.preventDefault());
app.on('will-quit', () => reader && reader.terminate());

// ARAM: Mayhem augment overlay. Main process: game polling, augment data, OCR, tray and the click-through overlay window.
const { app, BrowserWindow, desktopCapturer, ipcMain, Menu, nativeImage, screen, session, Tray } = require('electron');
const { execFile } = require('child_process');
const fs = require('fs');
const https = require('https');
const path = require('path');
const zlib = require('zlib');
const Tesseract = require('tesseract.js');
const recognition = require('./recognition');

const DATA_URL = 'https://pbbpwns.github.io/aram/data/overlay.json';
// League's Live Client Data API; only answers while a game is running, with a self-signed certificate.
const LIVE_URL = 'https://127.0.0.1:2999/liveclientdata/allgamedata';
const LIVE_POLL_MS = 2000;
// Dev/testing: ARAM_DEMO=<screenshot> shows that image full screen and pretends a game is running as ARAM_CHAMPION.
const DEMO_IMAGE = process.env.ARAM_DEMO;
const DEMO_CHAMPION = process.env.ARAM_CHAMPION || 'jinx';

let overlayData = null;
let reader = null;
let overlayWindow = null;
let tray = null;
let champion = null;

function setStatus(text) {
  console.log(text);
  tray.setContextMenu(Menu.buildFromTemplate([{ label: text, enabled: false }, { type: 'separator' }, { label: 'Quit', role: 'quit' }]));
}

// Fetch once per launch; fall back to the copy saved by the last successful fetch.
async function loadOverlayData() {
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

// macOS: League's game window in screen points, via JXA (no extra permission beyond Screen Recording, which exposes window names).
// layer 0 is an ordinary titled window, i.e. League's Windowed mode.
const WINDOW_SCRIPT = `
ObjC.import('CoreGraphics');
const list = ObjC.castRefToObject($.CGWindowListCopyWindowInfo($.kCGWindowListOptionOnScreenOnly, 0));
let found = null;
for (let i = 0; i < list.count && !found; i += 1) {
  const window = list.objectAtIndex(i);
  if (ObjC.unwrap(window.objectForKey('kCGWindowName')) !== 'League of Legends (TM) Client') continue;
  const bounds = window.objectForKey('kCGWindowBounds');
  found = { layer: ObjC.unwrap(window.objectForKey('kCGWindowLayer')) };
  for (const key of ['X', 'Y', 'Width', 'Height']) found[key.toLowerCase()] = ObjC.unwrap(bounds.objectForKey(key));
}
JSON.stringify(found);`;

function leagueWindow() {
  if (process.platform !== 'darwin') return Promise.resolve(null);
  return new Promise((resolve) => {
    execFile('osascript', ['-l', 'JavaScript', '-e', WINDOW_SCRIPT], { timeout: 2000 }, (error, stdout) => {
      try { resolve(error ? null : JSON.parse(stdout)); } catch { resolve(null); }
    });
  });
}

function championSlug(game) {
  const me = game && game.activePlayer;
  const player = me && (game.allPlayers || []).find((entry) => (me.riotId && entry.riotId === me.riotId) || entry.summonerName === me.summonerName);
  if (!player) return null;
  const raw = (player.rawChampionName || '').replace('game_character_displayname_', '').toLowerCase();
  if (overlayData.champions[raw]) return raw;
  return Object.keys(overlayData.champions).find((slug) => overlayData.champions[slug].name === player.championName) || null;
}

function setChampion(next) {
  if (next === champion) return;
  champion = next;
  overlayWindow.webContents.send('champion', champion);
  setStatus(champion ? `In game: ${overlayData.champions[champion].name}` : 'Waiting for a game');
}

let lastWindow = 'null';
async function pollGame() {
  setChampion(DEMO_IMAGE ? DEMO_CHAMPION : championSlug(await liveGame()));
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
  window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  window.webContents.on('console-message', (event) => console.log(`[overlay] ${event.message}`));
  window.loadFile(path.join(__dirname, 'overlay.html'));
  return window;
}

function showDemo(display) {
  const window = new BrowserWindow({ ...display.bounds, fullscreen: true, backgroundColor: '#000' });
  const image = `data:image/jpeg;base64,${fs.readFileSync(DEMO_IMAGE).toString('base64')}`;
  window.loadURL(`data:text/html,${encodeURIComponent(`<body style="margin:0;background:#000"><img src="${image}" style="width:100vw;height:100vh;object-fit:contain">`)}`);
}

app.whenReady().then(async () => {
  if (process.platform === 'darwin') app.dock.hide();
  tray = new Tray(nativeImage.createEmpty());
  if (process.platform === 'darwin') tray.setTitle('ARAM');
  setStatus('Loading augment data…');
  try {
    overlayData = await loadOverlayData();
  } catch {
    setStatus('No augment data: connect to the internet and restart');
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
  ipcMain.on('status', (event, text) => setStatus(text));

  if (DEMO_IMAGE) showDemo(display);
  overlayWindow = createOverlay(display);
  overlayWindow.webContents.once('did-finish-load', () => {
    setStatus('Waiting for a game');
    pollGame();
  });
});

app.on('window-all-closed', (event) => event.preventDefault());
app.on('will-quit', () => reader && reader.terminate());

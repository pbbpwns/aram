// Overlay renderer: captures the screen while a game runs, watches for the augment screen and draws a rank badge per card.
const { gameArea, windowArea, sidePanelBox, shopPanelBox, isShopOpen, layout, buttonStates, cardCount, hasAugmentButton, nameImage } = window.AramRecognition;

const CHECK_MS = 500;
// Captured at most 1080 pixels tall: the 12 test names still match exactly, and a frame copies out in a few ms.
// Full Retina/4K captures cost 25-50 ms per check and stalled the GPU.
const CAPTURE_HEIGHT = 1080;
// Keep re-reading names for a moment after the screen opens or a card is rerolled, while the cards animate in.
const SETTLE_MS = 2000;
const RETRY_MS = 8000;
// After a trigger (augment level or death), give the screen or card button this long to appear before giving up,
// then stop capturing once neither has been seen for STOP_MS.
const GRACE_MS = 5000;
const STOP_MS = 1500;
// The shop is only usable on the fountain: at game start (or launch) watch this long for it, and after a respawn
// keep watching this long while the player is still on the fountain.
const START_SHOP_MS = 30000;
const RESPAWN_SHOP_MS = 10000;
// Badges sit in the empty lower half of each card, clear of the name and the reroll button, so they never disturb reading.
const BADGE_TOP = 0.56;
const TOP_RANKS = 3;

const badges = document.getElementById('badges');
const panel = document.getElementById('panel');
// Skill order and builds for the current champion (from the main process), drawn while the augment screen is open.
window.overlay.onPanel(({ data, itemIcon }) => {
  if (data) AramPanel.render(panel, data, itemIcon);
  else panel.replaceChildren();
  render();
});
let stream = null;
// Newest captured VideoFrame not yet checked; null when the screen has not changed since the last check.
let pending = null;
// Size of the last checked frame, for placing badges.
let frameSize = null;
let pixels = null;
let timer = null;
let busy = false;
// While the augment screen is open: { area, count, states, results: [{ name, rank, total } | null] x count, readUntil }.
// area is where the game sits in the full-resolution capture.
let current = null;
// League's game area in screen points while a game runs ({ x, y, width, height, titleBar? }), or null when it fills the screen.
let leagueWindow = null;

window.overlay.onLeagueWindow((bounds) => { leagueWindow = bounds; });

let champion = null;
let captureAllowed = false;
// While watching: { since, lastSeen, holdUntil } (performance.now() times); null when not capturing.
// holdUntil keeps watching regardless of what is on screen (dead, or on the fountain where the shop can open).
let watching = null;
// Game area while the shop is open (panel shown right of it); null when closed.
let shopArea = null;
window.overlay.onChampion((next) => {
  champion = next;
  if (!champion) { watching = null; captureFailed = false; }
  updateCapture();
});
// Overlay turned off mid-watch: stop watching too, so turning it back on waits for the next augment level or death.
window.overlay.onCaptureAllowed((allowed) => {
  captureAllowed = allowed;
  if (!allowed && watching) { watching = null; window.overlay.watching(false); }
  updateCapture();
});
function startWatching(reason, holdMs) {
  console.log(`[watch] start (${reason})`);
  if (!watching) window.overlay.watching(true);
  const now = performance.now();
  watching = { since: now, lastSeen: 0, holdUntil: Math.max(watching ? watching.holdUntil : 0, now + holdMs) };
  updateCapture();
}
// The first watch of a game (level 3, also when launched mid-game) covers shopping on the fountain at the start.
window.overlay.onWatch((reason) => startWatching(reason, reason === 'level 3' ? START_SHOP_MS : 0));
window.overlay.onDead((dead) => {
  if (dead) startWatching('dead', Infinity);
  else if (watching) watching.holdUntil = performance.now() + RESPAWN_SHOP_MS;
});

// Starting a capture takes a moment; overlapping starts used to open a second stream that was never stopped.
let starting = false;
// Set when the capture is refused (no Screen Recording permission), so it isn't retried until the next game.
let captureFailed = false;
async function updateCapture() {
  const wanted = Boolean(champion) && Boolean(watching) && captureAllowed && !captureFailed;
  if (wanted && !stream && !starting) {
    starting = true;
    await startCapture();
    starting = false;
    updateCapture();
    return;
  }
  if (!wanted && stream) stopCapture();
}

// ARAM_PROFILE=1: time each part of the check and log a summary every 10 s.
const timings = {};
function record(name, elapsed) {
  const entry = timings[name] || (timings[name] = { count: 0, total: 0, max: 0 });
  entry.count += 1;
  entry.total += elapsed;
  entry.max = Math.max(entry.max, elapsed);
}
function timed(name, work) {
  const started = performance.now();
  const result = work();
  record(name, performance.now() - started);
  return result;
}
window.overlay.onProfile(() => setInterval(() => {
  const summary = Object.entries(timings).map(([name, { count, total, max }]) => `${name} ${count}x avg ${(total / count).toFixed(1)} ms max ${max.toFixed(1)} ms`).join(', ');
  console.log(`[profile] page: ${summary || 'idle'}`);
  for (const name of Object.keys(timings)) delete timings[name];
}, 10000));

async function startCapture() {
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 2, height: { max: CAPTURE_HEIGHT } }, audio: false });
  } catch (error) {
    captureFailed = true;
    window.overlay.captureError(`Allow Screen Recording for ARAM Overlay in System Settings, then reopen the app (${error.message})`);
    return;
  }
  const track = stream.getVideoTracks()[0];
  const { width, height, frameRate } = track.getSettings();
  console.log(`Capturing ${width}x${height} @ ${frameRate} fps`);
  readFrames(new MediaStreamTrackProcessor({ track }).readable.getReader());
  timer = setInterval(tick, CHECK_MS);
}

// WebCodecs hands over each captured frame directly: copying its pixels out needs no canvas draw and no GPU readback.
// The capturer only sends a frame when the screen changes, so keep just the newest.
async function readFrames(reader) {
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return;
    if (pending) pending.close();
    pending = value;
  }
}

function stopCapture() {
  clearInterval(timer);
  stream.getTracks().forEach((track) => track.stop());
  stream = null;
  if (pending) pending.close();
  pending = null;
  shopArea = null;
  current = null;
  render();
}

async function copyFrame(videoFrame) {
  const { width, height } = videoFrame.visibleRect;
  if (!pixels || pixels.length !== width * height * 4) pixels = new Uint8ClampedArray(width * height * 4);
  await videoFrame.copyTo(pixels, { format: 'RGBA' });
  return { width, height, data: pixels };
}

async function tick() {
  if (busy || !pending) return;
  busy = true;
  const videoFrame = pending;
  pending = null;
  try {
    const started = performance.now();
    const frame = await copyFrame(videoFrame);
    record('copy', performance.now() - started);
    if (!watching) return;
    frameSize = { width: frame.width, height: frame.height };
    // Windowed mode (or any Windows window): lay the cards out in League's window. Otherwise the game fills the screen.
    const area = leagueWindow ? windowArea(leagueWindow, frame.width / screen.width) : gameArea(frame);
    const count = timed('check', () => cardCount(frame, area));
    const open = count > 0;
    const shop = !open && isShopOpen(frame, area);
    const now = performance.now();
    if (open || shop || hasAugmentButton(frame, area)) watching.lastSeen = now;
    if (Boolean(shopArea) !== shop || (shop && shopArea.height !== area.height)) { shopArea = shop ? area : null; render(); }
    if (!open) {
      if (current) { current = null; render(); }
      if (now > watching.holdUntil && now - Math.max(watching.lastSeen, watching.since + GRACE_MS) > STOP_MS) {
        console.log('[watch] stop (no augment waiting)');
        watching = null;
        window.overlay.watching(false);
        updateCapture();
      }
      return;
    }
    const states = buttonStates(frame, area, count);
    if (current && current.count !== count) current = null;
    if (!current) current = { area, count, states, results: states.map(() => null), readUntil: now + SETTLE_MS, openedAt: now };
    if (states.some((state, slot) => state !== current.states[slot])) {
      // A reroll: forget that card's old name until the new one reads.
      current.results = current.results.map((result, slot) => (states[slot] === current.states[slot] ? result : null));
      current.states = states;
      current.readUntil = now + SETTLE_MS;
    }
    const unread = current.results.some((result) => !result || !result.name);
    if (now > current.readUntil && (!unread || now > current.readUntil + RETRY_MS)) return;

    current.area = area;
    const images = layout(frame, area, count).map((card) => nameImage(frame, card.name));
    const ocrStarted = performance.now();
    const results = await window.overlay.readNames(images);
    record('ocr', performance.now() - ocrStarted);
    // Keep a confident earlier read rather than replacing it with an unreadable mid-animation frame.
    if (current) {
      if (current.openedAt && results.some((result) => result.name)) {
        console.log(`[badges] shown ${Math.round(performance.now() - current.openedAt)} ms after the augment screen was spotted`);
        current.openedAt = null;
      }
      current.results = results.map((result, slot) => (result.name ? result : current.results[slot] || result));
    }
    render();
  } finally {
    videoFrame.close();
    busy = false;
  }
}

// The panel's natural width at full size, in game heights; narrower boxes (right of the shop) scale it down.
const PANEL_WIDTH = 0.22;

function placePanel(area, box, toScreen) {
  if (!box || !panel.childElementCount) return;
  const scale = Math.min(1, box.width / (PANEL_WIDTH * area.height));
  panel.style.setProperty('--u', `${(area.height * toScreen * scale) / 100}px`);
  panel.style.left = `${box.left * toScreen - window.screenX}px`;
  panel.style.top = `${box.centreY * toScreen - window.screenY}px`;
  panel.style.width = `${box.width * toScreen}px`;
  panel.hidden = false;
}

function render() {
  badges.replaceChildren();
  panel.hidden = true;
  if (!frameSize) return;
  // Capture pixels -> screen points, minus where macOS actually put the window (it keeps it below the menu bar).
  const toScreen = screen.width / frameSize.width;
  if (!current) {
    if (shopArea) placePanel(shopArea, shopPanelBox(shopArea), toScreen);
    return;
  }
  placePanel(current.area, sidePanelBox(current.area, current.count), toScreen);
  const cards = layout(frameSize, current.area, current.count);
  current.results.forEach((result, slot) => {
    const box = cards[slot].name;
    const badge = document.createElement('div');
    badge.className = 'badge';
    badge.style.left = `${(box.left + box.width / 2) * toScreen - window.screenX}px`;
    badge.style.top = `${(current.area.top + BADGE_TOP * current.area.height) * toScreen - window.screenY}px`;
    if (result && result.rank) {
      badge.innerHTML = `#${result.rank} <small>of ${result.total}</small>`;
      if (result.rank <= TOP_RANKS) badge.classList.add('top');
    } else {
      // name but no rank: a real augment this champion has no pick data for.
      badge.textContent = result && result.name ? 'unranked' : result ? '?' : '…';
      badge.classList.add('unknown');
    }
    badges.append(badge);
  });
}

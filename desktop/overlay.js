// Overlay renderer: captures the screen while a game runs, watches for the augment screen and draws a rank badge per card.
const { gameArea, windowArea, layout, buttonStates, isAugmentScreen, nameImage } = window.AramRecognition;

const CHECK_MS = 500;
// The screen check only needs coarse colours, so it runs on a small copy of the frame.
const CHECK_HEIGHT = 540;
// Keep re-reading names for a moment after the screen opens or a card is rerolled, while the cards animate in.
const SETTLE_MS = 2000;
const RETRY_MS = 8000;
// Badges sit in the empty lower half of each card, clear of the name and the reroll button, so they never disturb reading.
const BADGE_TOP = 0.56;
const TOP_RANKS = 3;

const badges = document.getElementById('badges');
const small = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
const full = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
let stream = null;
let video = null;
let timer = null;
let busy = false;
// While the augment screen is open: { area, states, results: [{ name, rank, total } | null] x3, readUntil }.
// area is where the game sits in the full-resolution capture.
let current = null;
// League's window in screen points while a game runs ({ x, y, width, height, layer }), or null if unknown.
let leagueWindow = null;

window.overlay.onLeagueWindow((bounds) => { leagueWindow = bounds; });

window.overlay.onChampion(async (champion) => {
  if (champion && !stream) await startCapture();
  if (!champion && stream) stopCapture();
});

async function startCapture() {
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 2 }, audio: false });
  } catch (error) {
    window.overlay.status(`Screen capture failed: allow Screen Recording in System Settings (${error.message})`);
    return;
  }
  video = document.createElement('video');
  video.muted = true;
  video.srcObject = stream;
  await video.play();
  console.log(`Capturing ${video.videoWidth}x${video.videoHeight}`);
  timer = setInterval(tick, CHECK_MS);
}

function stopCapture() {
  clearInterval(timer);
  stream.getTracks().forEach((track) => track.stop());
  stream = null;
  current = null;
  render();
}

function grab(context, height) {
  const width = Math.round((video.videoWidth * height) / video.videoHeight);
  if (context.canvas.width !== width || context.canvas.height !== height) Object.assign(context.canvas, { width, height });
  context.drawImage(video, 0, 0, width, height);
  return context.getImageData(0, 0, width, height);
}

async function tick() {
  if (busy || !video.videoHeight) return;
  busy = true;
  try {
    const frame = grab(small, CHECK_HEIGHT);
    // Windowed mode (an ordinary layer-0 window): the game is that window minus its title bar. Otherwise it fills the screen.
    const windowed = leagueWindow && leagueWindow.layer === 0;
    const smallArea = windowed ? windowArea(leagueWindow, frame.width / screen.width) : gameArea(frame);
    if (!isAugmentScreen(frame, smallArea)) {
      if (current) { current = null; render(); }
      return;
    }
    const now = performance.now();
    const states = buttonStates(frame, smallArea);
    const scale = video.videoHeight / CHECK_HEIGHT;
    const area = windowed
      ? windowArea(leagueWindow, video.videoWidth / screen.width)
      : { left: 0, top: Math.round(smallArea.top * scale), width: video.videoWidth, height: Math.round(smallArea.height * scale) };
    if (!current) current = { area, states, results: [null, null, null], readUntil: now + SETTLE_MS };
    if (states.some((state, slot) => state !== current.states[slot])) {
      // A reroll: forget that card's old name until the new one reads.
      current.results = current.results.map((result, slot) => (states[slot] === current.states[slot] ? result : null));
      current.states = states;
      current.readUntil = now + SETTLE_MS;
    }
    const unread = current.results.some((result) => !result || !result.name);
    if (now > current.readUntil && (!unread || now > current.readUntil + RETRY_MS)) return;

    const fullFrame = grab(full, video.videoHeight);
    const images = layout(fullFrame, current.area).map((card) => nameImage(fullFrame, card.name));
    const results = await window.overlay.readNames(images);
    // Keep a confident earlier read rather than replacing it with an unreadable mid-animation frame.
    if (current) current.results = results.map((result, slot) => (result.name ? result : current.results[slot] || result));
    render();
  } finally {
    busy = false;
  }
}

function render() {
  badges.replaceChildren();
  if (!current) return;
  // Capture pixels -> screen points, minus where macOS actually put the window (it keeps it below the menu bar).
  const toScreen = screen.width / video.videoWidth;
  const cards = layout({ width: video.videoWidth, height: video.videoHeight }, current.area);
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

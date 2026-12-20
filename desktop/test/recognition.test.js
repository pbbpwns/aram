const fs = require('fs');
const path = require('path');
const assert = require('assert');
const jpeg = require('jpeg-js');
const Tesseract = require('tesseract.js');
const recognition = require('../recognition');
const overlay = require('../../data/overlay.json');

// Hand-labelled screenshots; add new ones (e.g. friends' F12 shots) here.
// window: League's window bounds in points (as the overlay looks them up) on a screen screenWidth points wide.
// cardButton: whether the augment (card) button is on screen; the game-start screen has none.
const fixtures = [
  { file: 'start-lv3-1280x720.jpg', cardButton: false, buttons: ['ready', 'used', 'ready'], names: ['Bolstered', 'Ultimate Unstoppable', 'First-Aid Kit'] },
  { file: 'lv21-2000x1295.jpg', cardButton: true, buttons: ['ready', 'ready', 'ready'], names: ['Homeguard', 'ADAPt', 'Ultimate Unstoppable'] },
  { file: 'illaoi-gold-lv6-2000x1295.jpg', cardButton: true, buttons: ['ready', 'ready', 'ready'], names: ['Still Here', 'Shrink Ray', 'Arcane Axiom'] },
  {
    file: 'windowed-all-used-3840x2486.jpg', cardButton: true, buttons: ['used', 'used', 'used'], names: ['Totentanz', "Urf's Champion", 'Jeweled Gauntlet'],
    window: { x: 0, y: 38, width: 1920, height: 1125 }, screenWidth: 1920,
  },
];

function load(file) {
  const { width, height, data } = jpeg.decode(fs.readFileSync(path.join(__dirname, 'fixtures', file)), { useTArray: true });
  return { width, height, data: new Uint8ClampedArray(data.buffer) };
}

// Nearest-neighbour copy at another height, like the overlay's small per-tick frame.
function resized(frame, height) {
  const width = Math.round((frame.width * height) / frame.height);
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const source = (Math.floor((y * frame.height) / height) * frame.width + Math.floor((x * frame.width) / width)) * 4;
      data.set(frame.data.subarray(source, source + 4), (y * width + x) * 4);
    }
  }
  return { width, height, data };
}

// The same frame drawn below a black band, like a full-screen game on a notched MacBook, with macOS's purple recording dot in it.
function belowNotch(frame, band) {
  const data = new Uint8ClampedArray(frame.width * (frame.height + band) * 4);
  for (let index = 3; index < band * frame.width * 4; index += 4) data[index] = 255;
  for (let y = 2; y < band - 2; y += 1) {
    for (let x = frame.width - 20; x < frame.width - 8; x += 1) data.set([140, 90, 255], (y * frame.width + x) * 4);
  }
  data.set(frame.data, band * frame.width * 4);
  return { width: frame.width, height: frame.height + band, data };
}

// The same frame with a band of the game area (fractions of its height) painted map-blue, i.e. normal gameplay there.
function paintedBand(frame, area, from, to) {
  const copy = { ...frame, data: new Uint8ClampedArray(frame.data) };
  for (let y = Math.round(area.top + area.height * from); y < area.top + area.height * to; y += 1) {
    for (let x = area.left; x < area.left + area.width; x += 1) copy.data.set([40, 45, 110], (y * frame.width + x) * 4);
  }
  return copy;
}

// An augment banked with the augment screen closed: only the card button shows.
const banked = { file: 'banked-closed-lv13-2000x1295.jpg' };
// The item shop open (Recommended tab).
const shop = { file: 'shop-recommended-2000x1295.jpg' };

// The card-button check must not fire anywhere else in a frame: slide it over a coarse grid away from the real button.
function cardButtonElsewhere(frame, area) {
  const step = Math.round(area.height * 0.03);
  for (let dy = -Math.round(area.height * 0.75); dy <= Math.round(area.height * 0.18); dy += step) {
    for (let dx = -Math.round(area.width / 2); dx <= Math.round(area.width / 2); dx += step) {
      if (Math.abs(dy) < area.height * 0.05 && Math.abs(dx) < area.height * 0.2) continue;
      const shifted = { ...area, top: area.top + dy, left: area.left + dx };
      const centre = shifted.left + shifted.width / 2;
      const inside = shifted.top + 0.76 * shifted.height >= 0 && shifted.top + 0.81 * shifted.height < frame.height
        && centre - 0.075 * shifted.height >= 0 && centre + 0.075 * shifted.height < frame.width;
      if (inside && recognition.hasAugmentButton(frame, shifted)) return `${dx},${dy}`;
    }
  }
  return null;
}

async function main() {
  const cachePath = path.join(__dirname, '..', '.cache');
  fs.mkdirSync(cachePath, { recursive: true });
  const langPath = path.dirname(require.resolve('@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz'));
  const reader = await recognition.createReader(Tesseract, { cachePath, langPath, gzip: true });
  let cards = 0;
  let correct = 0;
  try {
    for (const fixture of fixtures) {
      const frame = load(fixture.file);
      const area = fixture.window ? recognition.windowArea(fixture.window, frame.width / fixture.screenWidth) : recognition.gameArea(frame);
      assert.deepStrictEqual(recognition.buttonStates(frame, area), fixture.buttons, `${fixture.file}: button states`);
      assert.strictEqual(recognition.hasAugmentButton(frame, area), fixture.cardButton, `${fixture.file}: card button`);
      assert.strictEqual(cardButtonElsewhere(frame, area), null, `${fixture.file}: card button check fires elsewhere`);
      assert.ok(!recognition.isShopOpen(frame, area), `${fixture.file}: not the shop`);
      // The side panel sits right of the cards (the right card's frame reaches ~0.49 game heights from the centre) and
      // inside the game area; none of these screenshots is too narrow for it.
      const panel = recognition.sidePanelBox(area);
      assert.ok(panel && panel.left >= area.left + area.width / 2 + 0.5 * area.height && panel.left + panel.width <= area.left + area.width, `${fixture.file}: side panel position`);
      assert.ok(recognition.isAugmentScreen(frame, area), `${fixture.file}: should detect the augment screen`);
      assert.ok(!recognition.isAugmentScreen(paintedBand(frame, area, 0.68, 0.73), area), `${fixture.file}: should not detect without buttons`);
      assert.ok(!recognition.isAugmentScreen(paintedBand(frame, area, 0.39, 0.44), area), `${fixture.file}: should not detect without cards`);
      if (fixture.window) {
        // Windows reports the client area (title bar excluded), which must give the same game area.
        const { x, y, width, height } = fixture.window;
        const client = { x, y: y + 32, width, height: height - 32, titleBar: 0 };
        assert.deepStrictEqual(recognition.windowArea(client, frame.width / fixture.screenWidth), area, `${fixture.file}: client-area bounds`);
      } else {
        assert.deepStrictEqual(area, { left: 0, top: 0, width: frame.width, height: frame.height }, `${fixture.file}: game area without notch`);
        assert.deepStrictEqual(recognition.buttonStates(resized(frame, 540)), fixture.buttons, `${fixture.file}: button states at 540p`);
        const notched = belowNotch(frame, Math.round(frame.height * 0.03));
        const notchedArea = recognition.gameArea(notched);
        assert.deepStrictEqual(notchedArea, { left: 0, top: notched.height - frame.height, width: frame.width, height: frame.height }, `${fixture.file}: game area below notch`);
        const notchedReads = await reader.readCards(notched, overlay.augments, [0, 1, 2], notchedArea);
        assert.deepStrictEqual(notchedReads.map((result) => result.name), fixture.names, `${fixture.file}: names below notch`);
      }

      let started = performance.now();
      for (let i = 0; i < 100; i += 1) recognition.isAugmentScreen(frame, area);
      const checkMs = (performance.now() - started) / 100;

      started = performance.now();
      const results = await reader.readCards(frame, overlay.augments, [0, 1, 2], area);
      const ocrMs = performance.now() - started;
      for (const result of results) {
        const expected = fixture.names[result.slot];
        cards += 1;
        if (result.name === expected) correct += 1;
        console.log(`${result.name === expected ? 'ok ' : 'BAD'} ${fixture.file} card ${result.slot + 1}: read "${result.text}" -> ${result.name ?? '?'} (expected ${expected})`);
      }
      console.log(`    screen check ${checkMs.toFixed(2)} ms/frame, OCR of 3 names ${ocrMs.toFixed(0)} ms`);
    }
    const bankedFrame = load(banked.file);
    assert.ok(recognition.hasAugmentButton(bankedFrame), `${banked.file}: card button while banked`);
    assert.ok(!recognition.isAugmentScreen(bankedFrame), `${banked.file}: augment screen closed`);
    assert.strictEqual(cardButtonElsewhere(bankedFrame, recognition.gameArea(bankedFrame)), null, `${banked.file}: card button check fires elsewhere`);
    assert.ok(!recognition.isShopOpen(bankedFrame), `${banked.file}: not the shop`);
    const shopFrame = load(shop.file);
    const shopArea = recognition.gameArea(shopFrame);
    assert.ok(recognition.isShopOpen(shopFrame, shopArea), `${shop.file}: shop open`);
    assert.ok(!recognition.isAugmentScreen(shopFrame, shopArea), `${shop.file}: not the augment screen`);
    // Its panel goes right of the shop's right frame edge (x = 1709 here) and inside the screen.
    const shopPanel = recognition.shopPanelBox(shopArea);
    assert.ok(shopPanel && shopPanel.left > 1709 && shopPanel.left + shopPanel.width <= shopFrame.width, `${shop.file}: panel right of the shop`);
    // A 4-card offer (the screenshot has no right-hand room for the side panel).
    const four = load('four-cards-lv3-2000x1295.jpg');
    const fourArea = recognition.gameArea(four);
    assert.strictEqual(recognition.cardCount(four, fourArea), 4, 'four-cards: 4 cards detected');
    assert.deepStrictEqual(recognition.buttonStates(four, fourArea, 4), ['ready', 'ready', 'ready', 'ready'], 'four-cards: button states');
    assert.strictEqual(recognition.cardCount(load('lv21-2000x1295.jpg')), 3, 'three-card screen still reads as 3 cards');
    const fourReads = await reader.readCards(four, overlay.augments, [0, 1, 2, 3], fourArea, 4);
    assert.deepStrictEqual(fourReads.map((result) => result.name), ['Overflow', 'Arcane Axiom', 'Upgrade Sheen', 'Magic Missile'], 'four-cards: names');
    assert.strictEqual(recognition.sidePanelBox(fourArea, 4), null, 'four-cards: no room for the side panel');
  } finally {
    await reader.terminate();
  }
  assert.ok(recognition.rankFor(overlay, 'jinx', 'Scopier Weapons').rank === 1, 'rank lookup');
  // Ranks must match the website's list for every champion (app.js: pick rate, ties in OP.GG's order).
  for (const [slug, champion] of Object.entries(overlay.champions)) {
    const source = fs.readFileSync(path.join(__dirname, '..', '..', 'data', 'champions', `${slug}.js`), 'utf8');
    const { augments } = JSON.parse(source.slice(source.indexOf('= {"name"') + 2).replace(/;\s*$/, ''));
    const pickRate = (entry) => Number(entry.pick_rate ?? entry.popular ?? 0);
    const website = augments.filter((entry) => typeof entry?.name === 'string').sort((a, b) => pickRate(b) - pickRate(a)).map((entry) => entry.name);
    assert.deepStrictEqual(champion.order.map((index) => overlay.augments[index]), website, `${slug}: overlay order matches the website`);
    // Side panel: the website's first skill order and its top 3 core builds (app.js sorts builds by pick rate).
    const record = JSON.parse(source.slice(source.indexOf('= {"name"') + 2).replace(/;\s*$/, ''));
    assert.deepStrictEqual(champion.skillOrder.map((skill) => skill.key), record.skills?.orders?.[0] || [], `${slug}: skill order`);
    const builds = [...(record.items?.coreBuilds || [])].sort((a, b) => b.pick_rate - a.pick_rate).slice(0, 3);
    assert.deepStrictEqual(
      champion.builds.map((build) => [build.items.map((id) => overlay.items[id]), build.pick.toFixed(1), build.win.toFixed(1), build.games]),
      builds.map((build) => [build.metaBuildItems.map((item) => item.name), build.pick_rate.toFixed(1), build.win_rate.toFixed(1), build.play]),
      `${slug}: core builds`,
    );
  }
  console.log(`\n${correct}/${cards} cards correct (${((correct / cards) * 100).toFixed(0)}%)`);
  if (correct / cards < 0.98) process.exitCode = 1;
}

main().catch((error) => { console.error(error); process.exitCode = 1; });

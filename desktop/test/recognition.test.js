const fs = require('fs');
const path = require('path');
const assert = require('assert');
const jpeg = require('jpeg-js');
const Tesseract = require('tesseract.js');
const recognition = require('../recognition');
const overlay = require('../../data/overlay.json');

// Hand-labelled screenshots; add new ones (e.g. friends' F12 shots) here.
const fixtures = [
  { file: 'start-lv3-1280x720.jpg', buttons: ['ready', 'used', 'ready'], names: ['Bolstered', 'Ultimate Unstoppable', 'First-Aid Kit'] },
  { file: 'lv21-2000x1295.jpg', buttons: ['ready', 'ready', 'ready'], names: ['Homeguard', 'ADAPt', 'Ultimate Unstoppable'] },
  { file: 'illaoi-gold-lv6-2000x1295.jpg', buttons: ['ready', 'ready', 'ready'], names: ['Still Here', 'Shrink Ray', 'Arcane Axiom'] },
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

// The same frame with the button row painted map-blue, i.e. normal gameplay.
function withoutButtons(frame) {
  const copy = { ...frame, data: new Uint8ClampedArray(frame.data) };
  for (let y = Math.round(frame.height * 0.68); y < frame.height * 0.73; y += 1) {
    for (let x = 0; x < frame.width; x += 1) copy.data.set([40, 45, 110], (y * frame.width + x) * 4);
  }
  return copy;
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
      assert.deepStrictEqual(recognition.buttonStates(frame), fixture.buttons, `${fixture.file}: button states`);
      assert.ok(recognition.isAugmentScreen(frame), `${fixture.file}: should detect the augment screen`);
      assert.ok(!recognition.isAugmentScreen(withoutButtons(frame)), `${fixture.file}: should not detect without buttons`);
      assert.deepStrictEqual(recognition.buttonStates(resized(frame, 540)), fixture.buttons, `${fixture.file}: button states at 540p`);
      const notched = belowNotch(frame, Math.round(frame.height * 0.03));
      const area = recognition.gameArea(notched);
      assert.deepStrictEqual(area, { left: 0, top: notched.height - frame.height, width: frame.width, height: frame.height }, `${fixture.file}: game area below notch`);
      assert.deepStrictEqual(recognition.gameArea(frame), { left: 0, top: 0, width: frame.width, height: frame.height }, `${fixture.file}: game area without notch`);
      const notchedReads = await reader.readCards(notched, overlay.augments, [0, 1, 2], area);
      assert.deepStrictEqual(notchedReads.map((result) => result.name), fixture.names, `${fixture.file}: names below notch`);

      let started = performance.now();
      for (let i = 0; i < 100; i += 1) recognition.isAugmentScreen(frame);
      const checkMs = (performance.now() - started) / 100;

      started = performance.now();
      const results = await reader.readCards(frame, overlay.augments);
      const ocrMs = performance.now() - started;
      for (const result of results) {
        const expected = fixture.names[result.slot];
        cards += 1;
        if (result.name === expected) correct += 1;
        console.log(`${result.name === expected ? 'ok ' : 'BAD'} ${fixture.file} card ${result.slot + 1}: read "${result.text}" -> ${result.name ?? '?'} (expected ${expected})`);
      }
      console.log(`    screen check ${checkMs.toFixed(2)} ms/frame, OCR of 3 names ${ocrMs.toFixed(0)} ms`);
    }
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
  }
  console.log(`\n${correct}/${cards} cards correct (${((correct / cards) * 100).toFixed(0)}%)`);
  if (correct / cards < 0.98) process.exitCode = 1;
}

main().catch((error) => { console.error(error); process.exitCode = 1; });

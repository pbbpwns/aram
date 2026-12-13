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
];

function load(file) {
  const { width, height, data } = jpeg.decode(fs.readFileSync(path.join(__dirname, 'fixtures', file)), { useTArray: true });
  return { width, height, data: new Uint8ClampedArray(data.buffer) };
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
  const reader = await recognition.createReader(Tesseract, { cachePath });
  let cards = 0;
  let correct = 0;
  try {
    for (const fixture of fixtures) {
      const frame = load(fixture.file);
      assert.deepStrictEqual(recognition.buttonStates(frame), fixture.buttons, `${fixture.file}: button states`);
      assert.ok(recognition.isAugmentScreen(frame), `${fixture.file}: should detect the augment screen`);
      assert.ok(!recognition.isAugmentScreen(withoutButtons(frame)), `${fixture.file}: should not detect without buttons`);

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
  console.log(`\n${correct}/${cards} cards correct (${((correct / cards) * 100).toFixed(0)}%)`);
  if (correct / cards < 0.98) process.exitCode = 1;
}

main().catch((error) => { console.error(error); process.exitCode = 1; });

// Augment-screen recognition shared by the desktop overlay and the website fallback.
// Works on ImageData-shaped frames ({ width, height, data: RGBA }), so it runs the same in Node, Electron and the browser.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.AramRecognition = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  // The augment screen scales with screen height and is centred horizontally; values are fractions of the height.
  // Measured on 1280x720 and 2000x1295 captures.
  const CARD_OFFSETS = [-0.34, 0, 0.34];
  const NAME_BOX = { top: 0.395, bottom: 0.43, halfWidth: 0.12 };
  const BUTTON_BOX = { top: 0.692, bottom: 0.718, halfWidth: 0.025 };
  const OCR_CHARACTERS = " !',-2:?ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

  function boxAt(frame, offset, box) {
    const { width, height } = frame;
    const centre = width / 2 + offset * height;
    const left = Math.max(0, Math.round(centre - box.halfWidth * height));
    const right = Math.min(width, Math.round(centre + box.halfWidth * height));
    const top = Math.round(box.top * height);
    return { left, top, width: right - left, height: Math.round(box.bottom * height) - top };
  }

  function layout(frame) {
    return CARD_OFFSETS.map((offset) => ({ name: boxAt(frame, offset, NAME_BOX), button: boxAt(frame, offset, BUTTON_BOX) }));
  }

  function pixelShare(frame, box, test) {
    let hits = 0;
    let total = 0;
    for (let y = box.top; y < box.top + box.height; y += 1) {
      for (let x = box.left; x < box.left + box.width; x += 1) {
        const index = (y * frame.width + x) * 4;
        if (test(frame.data[index], frame.data[index + 1], frame.data[index + 2])) hits += 1;
        total += 1;
      }
    }
    return total ? hits / total : 0;
  }

  // Reroll buttons are dark brown with a gold rim (warm) while a reroll is left, and grey once it has been used.
  const isWarm = (r, g, b) => r >= 45 && r > g && g > b && r - b >= 30;
  const isGrey = (r, g, b) => Math.max(r, g, b) - Math.min(r, g, b) < 18 && r >= 25;

  function buttonStates(frame) {
    return layout(frame).map(({ button }) => {
      if (pixelShare(frame, button, isWarm) > 0.5) return 'ready';
      if (pixelShare(frame, button, isGrey) > 0.5) return 'used';
      return 'none';
    });
  }

  // Cheap per-frame check: the screen is open when every slot has a button and at least one still offers a reroll.
  function isAugmentScreen(frame) {
    const states = buttonStates(frame);
    return states.every((state) => state !== 'none') && states.includes('ready');
  }

  function luminance(frame, x, y) {
    const index = (Math.min(frame.height - 1, Math.max(0, y)) * frame.width + Math.min(frame.width - 1, Math.max(0, x))) * 4;
    return 0.299 * frame.data[index] + 0.587 * frame.data[index + 1] + 0.114 * frame.data[index + 2];
  }

  // White title text on a dark card -> smoothly upscaled, inverted greyscale (dark text on light), written as a binary PGM
  // that Tesseract reads directly. Keeping greyscale instead of thresholding preserves anti-aliased edges: on the 720p
  // capture thresholding turned "Bolstered" into "Ralstered", while greyscale read every name exactly.
  function nameImage(frame, box, targetTextHeight = 48) {
    const scale = Math.max(1, targetTextHeight / (0.016 * frame.height));
    const width = Math.round(box.width * scale);
    const height = Math.round(box.height * scale);
    const header = new TextEncoder().encode(`P5\n${width} ${height}\n255\n`);
    const pixels = new Uint8Array(header.length + width * height);
    pixels.set(header);
    for (let y = 0; y < height; y += 1) {
      const sourceY = box.top + (y + 0.5) / scale - 0.5;
      const y0 = Math.floor(sourceY);
      const dy = sourceY - y0;
      for (let x = 0; x < width; x += 1) {
        const sourceX = box.left + (x + 0.5) / scale - 0.5;
        const x0 = Math.floor(sourceX);
        const dx = sourceX - x0;
        const value = luminance(frame, x0, y0) * (1 - dx) * (1 - dy) + luminance(frame, x0 + 1, y0) * dx * (1 - dy)
          + luminance(frame, x0, y0 + 1) * (1 - dx) * dy + luminance(frame, x0 + 1, y0 + 1) * dx * dy;
        pixels[header.length + y * width + x] = 255 - Math.round(value);
      }
    }
    return pixels;
  }

  const normalise = (text) => text.toLowerCase().replace(/[^a-z0-9!?]/g, '');

  function editDistance(a, b) {
    let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
    for (let i = 1; i <= a.length; i += 1) {
      const current = [i];
      for (let j = 1; j <= b.length; j += 1) current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      previous = current;
    }
    return previous[b.length];
  }

  // Snap OCR text to the closest known augment name. Confident only with a good score and a clear lead over the runner-up.
  function matchName(text, names) {
    const read = normalise(text);
    const scored = names
      .map((name) => { const target = normalise(name); return { name, score: 1 - editDistance(read, target) / Math.max(read.length, target.length, 1) }; })
      .sort((a, b) => b.score - a.score);
    const [best, runnerUp] = scored;
    const confident = Boolean(best) && read.length > 0 && best.score >= 0.75 && best.score - (runnerUp ? runnerUp.score : 0) >= 0.1;
    return { text, name: confident ? best.name : null, candidates: scored.slice(0, 3) };
  }

  async function createReader(Tesseract, options = {}) {
    const worker = await Tesseract.createWorker('eng', 1, options);
    await worker.setParameters({ tessedit_pageseg_mode: '7', tessedit_char_whitelist: OCR_CHARACTERS });
    return {
      async readCards(frame, names, slots = [0, 1, 2]) {
        const cards = layout(frame);
        const results = [];
        for (const slot of slots) {
          const { data } = await worker.recognize(nameImage(frame, cards[slot].name));
          results.push({ slot, ...matchName(data.text.trim(), names) });
        }
        return results;
      },
      terminate: () => worker.terminate(),
    };
  }

  // Rank by pick rate within the champion's own list, as published in data/overlay.json.
  function rankFor(overlay, championSlug, augmentName) {
    const champion = overlay.champions[championSlug];
    const index = overlay.augments.indexOf(augmentName);
    const position = champion && index >= 0 ? champion.order.indexOf(index) : -1;
    return position >= 0 ? { rank: position + 1, total: champion.order.length } : null;
  }

  return { layout, buttonStates, isAugmentScreen, nameImage, matchName, createReader, rankFor };
});

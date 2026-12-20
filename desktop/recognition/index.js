// Augment-screen recognition shared by the desktop overlay and the website fallback.
// Works on ImageData-shaped frames ({ width, height, data: RGBA }), so it runs the same in Node, Electron and the browser.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.AramRecognition = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  // The augment screen scales with screen height and is centred horizontally; values are fractions of the height.
  // Measured on 1280x720 and 2000x1295 captures.
  // Cards are 0.34 apart, centred; some offers (e.g. a bonus augment) show 4 cards instead of 3.
  const CARD_COUNTS = [4, 3];
  const cardOffsets = (count) => Array.from({ length: count }, (_, slot) => (slot - (count - 1) / 2) * 0.34);
  const NAME_BOX = { top: 0.395, bottom: 0.43, halfWidth: 0.12 };
  const BUTTON_BOX = { top: 0.692, bottom: 0.718, halfWidth: 0.025 };
  // Side panel (skill order, builds): the strip right of the cards (whose right edge is ~0.49 game heights from the
  // centre), centred on the cards' middle, clear of the teammate portraits lower down the right edge.
  const SIDE_PANEL = { left: 0.52, rightMargin: 0.02, centre: 0.42, leftFourCards: 0.68, minWidth: 0.2, maxWidth: 0.34 };
  // The shop window's gold frame (measured on a 2000x1295 capture): vertical edges at these offsets from the centre,
  // top edge at SHOP.top. With the shop open the side panel moves into the strip right of it.
  const SHOP = { left: -0.417, right: 0.548, top: 0.067, spanTop: 0.1, spanBottom: 0.72, slack: 0.008, panelGap: 0.015 };
  // The augment (card) button under the cards; it also stays on the HUD while an augment is banked.
  const CARD_BUTTON_FILL = { top: 0.775, bottom: 0.81, halfWidth: 0.075 };
  const CARD_BUTTON_RIM = { top: 0.762, bottom: 0.768, halfWidth: 0.075 };
  // League's Windowed-mode title bar on macOS, in points (measured on a MacBook Air).
  const TITLE_BAR_POINTS = 32;
  const OCR_CHARACTERS = " !',-2:?ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

  const wholeFrame = (frame) => ({ left: 0, top: 0, width: frame.width, height: frame.height });

  // Full-screen games on notched MacBooks are drawn below a black band, so the game can be shorter than the capture.
  // A row counts as black when nearly all of it is, because macOS puts its screen-recording dot in that band.
  function gameArea(frame) {
    const blackRow = (y) => {
      let lit = 0;
      for (let x = 0; x < frame.width; x += 4) {
        const index = (y * frame.width + x) * 4;
        if (frame.data[index] > 8 || frame.data[index + 1] > 8 || frame.data[index + 2] > 8) lit += 1;
      }
      return lit <= frame.width / 4 / 50;
    };
    let top = 0;
    while (top < frame.height / 4 && blackRow(top)) top += 1;
    let bottom = frame.height;
    while (bottom > (frame.height * 3) / 4 && blackRow(bottom - 1)) bottom -= 1;
    return { left: 0, top, width: frame.width, height: bottom - top };
  }

  // League's window bounds in screen points -> game area in capture pixels. titleBar defaults to the macOS one
  // (window bounds include it there); Windows passes the client area with titleBar 0.
  function windowArea(bounds, pixelsPerPoint) {
    const titleBar = bounds.titleBar ?? TITLE_BAR_POINTS;
    const top = Math.round((bounds.y + titleBar) * pixelsPerPoint);
    const left = Math.round(bounds.x * pixelsPerPoint);
    return { left, top, width: Math.round(bounds.width * pixelsPerPoint), height: Math.round((bounds.height - titleBar) * pixelsPerPoint) };
  }

  // Where the side panel goes in the game area, or null when the screen is too narrow (e.g. 4:3).
  // 4 cards reach ~0.66 game heights from the centre, so the strip right of them is too narrow on all but ultrawide screens.
  function sidePanelBox(area, count = 3) {
    const left = area.left + area.width / 2 + (count === 4 ? SIDE_PANEL.leftFourCards : SIDE_PANEL.left) * area.height;
    const width = Math.min(area.left + area.width - SIDE_PANEL.rightMargin * area.height - left, SIDE_PANEL.maxWidth * area.height);
    if (width < SIDE_PANEL.minWidth * area.height) return null;
    return { left: Math.round(left), width: Math.round(width), centreY: Math.round(area.top + SIDE_PANEL.centre * area.height) };
  }

  // Does a frame-coloured line run down (or across) most of this span? Frame = bright-ish and not strongly coloured.
  const isFrame = (r, g, b) => Math.max(r, g, b) >= 70 && Math.max(r, g, b) - Math.min(r, g, b) < 75;
  function lineShare(frame, x0, y0, dx, dy, steps) {
    let hits = 0;
    for (let i = 0; i < steps; i += 1) {
      const x = Math.round(x0 + dx * i);
      const y = Math.round(y0 + dy * i);
      const index = (y * frame.width + x) * 4;
      if (isFrame(frame.data[index], frame.data[index + 1], frame.data[index + 2])) hits += 1;
    }
    return hits / steps;
  }
  function verticalLineNear(frame, area, offset) {
    const centre = area.left + area.width / 2 + offset * area.height;
    const top = area.top + SHOP.spanTop * area.height;
    const steps = Math.round((SHOP.spanBottom - SHOP.spanTop) * area.height / 2);
    for (let x = Math.round(centre - SHOP.slack * area.height); x <= centre + SHOP.slack * area.height; x += 1) {
      if (x >= 0 && x < frame.width && lineShare(frame, x, top, 0, 2, steps) > 0.85) return true;
    }
    return false;
  }

  // The shop is open when its frame's left, right and top edges are all where they should be.
  function isShopOpen(frame, area = wholeFrame(frame)) {
    if (!verticalLineNear(frame, area, SHOP.left) || !verticalLineNear(frame, area, SHOP.right)) return false;
    const left = area.left + area.width / 2 + (SHOP.left + 0.05) * area.height;
    const steps = Math.round((SHOP.right - SHOP.left - 0.1) * area.height / 3);
    for (let y = Math.round(area.top + (SHOP.top - SHOP.slack) * area.height); y <= area.top + (SHOP.top + SHOP.slack) * area.height; y += 1) {
      if (lineShare(frame, left, y, 3, 0, steps) > 0.85) return true;
    }
    return false;
  }

  // Side panel position while the shop is open: right of the shop, same vertical centre. Narrow, so the panel scales down.
  function shopPanelBox(area) {
    const left = area.left + area.width / 2 + (SHOP.right + SHOP.panelGap) * area.height;
    const width = Math.min(area.left + area.width - SIDE_PANEL.rightMargin * area.height - left, SIDE_PANEL.maxWidth * area.height);
    if (width < 0.12 * area.height) return null;
    return { left: Math.round(left), width: Math.round(width), centreY: Math.round(area.top + SIDE_PANEL.centre * area.height) };
  }

  function boxAt(area, offset, box) {
    const centre = area.left + area.width / 2 + offset * area.height;
    const left = Math.max(area.left, Math.round(centre - box.halfWidth * area.height));
    const right = Math.min(area.left + area.width, Math.round(centre + box.halfWidth * area.height));
    const top = area.top + Math.round(box.top * area.height);
    return { left, top, width: right - left, height: area.top + Math.round(box.bottom * area.height) - top };
  }

  // area: where the game is drawn inside the frame (see gameArea); defaults to the whole frame.
  function layout(frame, area = wholeFrame(frame), count = 3) {
    return cardOffsets(count).map((offset) => ({ name: boxAt(area, offset, NAME_BOX), button: boxAt(area, offset, BUTTON_BOX) }));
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
  const isDark = (r, g, b) => Math.max(r, g, b) < 60;
  const isTeal = (r, g, b) => r < 60 && g >= 55 && b >= g && g - r >= 35;

  function buttonStates(frame, area, count = 3) {
    return layout(frame, area, count).map(({ button }) => {
      if (pixelShare(frame, button, isWarm) > 0.5) return 'ready';
      if (pixelShare(frame, button, isGrey) > 0.5) return 'used';
      return 'none';
    });
  }

  // Cheap per-frame check: the screen is open when every slot has a reroll button (available or used) under a card
  // whose name sits on the dark card background (over 80% dark on every capture so far).
  // Returns how many cards are offered (4 or 3), or 0 when the augment screen is not open.
  function cardCount(frame, area = wholeFrame(frame)) {
    return CARD_COUNTS.find((count) => {
      const cards = layout(frame, area, count);
      return buttonStates(frame, area, count).every((state) => state !== 'none') && cards.every(({ name }) => pixelShare(frame, name, isDark) > 0.6);
    }) || 0;
  }
  const isAugmentScreen = (frame, area) => cardCount(frame, area) > 0;

  function luminance(frame, x, y) {
    const index = (Math.min(frame.height - 1, Math.max(0, y)) * frame.width + Math.min(frame.width - 1, Math.max(0, x))) * 4;
    return 0.299 * frame.data[index] + 0.587 * frame.data[index + 1] + 0.114 * frame.data[index + 2];
  }

  // Teal fill inside a gold rim: an augment is waiting (banked, or the augment screen is open). The rim rules out icy map.
  function hasAugmentButton(frame, area = wholeFrame(frame)) {
    return pixelShare(frame, boxAt(area, 0, CARD_BUTTON_FILL), isTeal) > 0.6 && pixelShare(frame, boxAt(area, 0, CARD_BUTTON_RIM), isWarm) > 0.4;
  }

  // White title text on a dark card -> smoothly upscaled, inverted greyscale (dark text on light), written as a binary PGM
  // that Tesseract reads directly. Keeping greyscale instead of thresholding preserves anti-aliased edges: on the 720p
  // capture thresholding turned "Bolstered" into "Ralstered", while greyscale read every name exactly.
  function nameImage(frame, box, targetTextHeight = 48) {
    const textHeight = (box.height * 0.016) / (NAME_BOX.bottom - NAME_BOX.top);
    const scale = Math.max(1, targetTextHeight / textHeight);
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
    // image: a name crop from nameImage(), so callers can crop in one process and read in another.
    async function readName(image, names) {
      const { data } = await worker.recognize(image);
      return matchName(data.text.trim(), names);
    }
    return {
      readName,
      async readCards(frame, names, slots = [0, 1, 2], area, count = 3) {
        const cards = layout(frame, area, count);
        const results = [];
        for (const slot of slots) results.push({ slot, ...(await readName(nameImage(frame, cards[slot].name), names)) });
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

  return { gameArea, windowArea, sidePanelBox, shopPanelBox, isShopOpen, layout, buttonStates, cardCount, isAugmentScreen, hasAugmentButton, nameImage, matchName, createReader, rankFor };
});

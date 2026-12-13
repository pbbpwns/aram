# ARAM: Mayhem augment overlay

Shows each augment's pick-rate rank for your champion (`#3 of 42`) on top of the augment cards in game.

```bash
npm install
npm start      # runs in the menu bar ("ARAM"); quit from there
npm test       # recognition test on the screenshots in test/fixtures
```

- macOS asks for **Screen Recording** permission on first use; allow it, then restart the app.
- League must be full screen (or borderless) on the main display.
- Augment data is fetched once at launch from GitHub Pages and saved for offline use; OCR runs locally with the bundled English model.
- `ARAM_DEMO=test/fixtures/lv21-2000x1295.jpg ARAM_CHAMPION=jinx npm start` shows a screenshot full screen and acts as if a game were running, to try it without League.

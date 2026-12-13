# ARAM: Mayhem augment overlay

Shows each augment's pick-rate rank for your champion (`#3 of 42`) on top of the augment cards in game.

```bash
npm install
npm start      # opens the ARAM Overlay window; keeps running in the menu bar and Dock when the window is closed
npm test       # recognition test on the screenshots in test/fixtures
```

- The window shows what the overlay is doing and has the settings (enable overlay, show window at launch, launch at
  login); the menu-bar icon has the same status, the overlay toggle and a Diagnostics submenu for measurements.
- The screen is only captured while an augment can be on screen: from game start, an augment level (3, 7, 11, 15, 21)
  or a death until neither the augment screen nor the card button is showing.
- macOS asks for **Screen Recording** permission on first use; allow it, then restart the app.
- League must be in Borderless or Windowed mode on the main display (not true Full Screen).
- Augment data is fetched once at launch from GitHub Pages and saved for offline use; OCR runs locally with the bundled English model.
- `ARAM_DEMO=test/fixtures/lv21-2000x1295.jpg ARAM_CHAMPION=jinx npm start` shows a screenshot full screen and acts as if a game were running, to try it without League.

## Release

```bash
npm run package:mac   # dist/ARAM-Overlay-mac.zip: universal (Apple Silicon + Intel), ad-hoc signed
gh release create vX.Y.Z dist/ARAM-Overlay-mac.zip
```

Publishing the release starts the **Windows overlay** workflow, which runs the tests on Windows, builds
`ARAM-Overlay-windows.zip` (`npm run package:win`) and attaches it to the release. The site's download buttons link to
the latest release's zips.

On Windows the overlay reads League's window rectangle directly (via `koffi` and user32), so Borderless and Windowed
both work; on macOS it uses the window bounds only in Windowed mode.

// Builds the downloadable overlay: `node package.js darwin` -> dist/ARAM-Overlay-mac.zip (universal, ad-hoc signed),
// `node package.js win32` -> dist/ARAM-Overlay-windows.zip (x64). A script rather than CLI flags because npm runs
// scripts through cmd.exe on Windows, which mangles the ^ in the ignore patterns.
const { execFileSync } = require('child_process');
const path = require('path');
const { packager } = require('@electron/packager');

const platform = process.argv[2];
const mac = platform === 'darwin';
if (!mac && platform !== 'win32') throw new Error('usage: node package.js darwin|win32');

async function main() {
  const [appPath] = await packager({
    dir: __dirname,
    name: 'ARAM Overlay',
    platform,
    arch: mac ? 'universal' : 'x64',
    appBundleId: 'io.github.pbbpwns.aram-overlay',
    icon: path.join(__dirname, 'build', mac ? 'icon.icns' : 'icon.ico'),
    // tesseract.js starts its OCR worker from files on disk, which it cannot do inside an asar archive.
    asar: false,
    ignore: [
      /^\/(test|dist|\.cache|README\.md|package\.js)($|\/)/,
      // build/ holds icon sources; the app window only shows icon.png.
      /^\/build\/(?!icon\.png$)/,
      // koffi (Windows window lookup) ships binaries for every OS; keep only the one this build runs on.
      mac ? /^\/node_modules\/koffi($|\/)/ : /^\/node_modules\/koffi\/build\/koffi\/(?!win32_x64)/,
    ],
    out: path.join(__dirname, 'dist'),
    overwrite: true,
  });
  const zip = path.join(__dirname, 'dist', mac ? 'ARAM-Overlay-mac.zip' : 'ARAM-Overlay-windows.zip');
  if (mac) {
    const app = path.join(appPath, 'ARAM Overlay.app');
    execFileSync('codesign', ['--force', '--deep', '--sign', '-', app], { stdio: 'inherit' });
    execFileSync('ditto', ['-c', '-k', '--keepParent', app, zip], { stdio: 'inherit' });
  } else {
    execFileSync('powershell', ['-NoProfile', '-Command', `Compress-Archive -Path '${appPath}' -DestinationPath '${zip}' -Force`], { stdio: 'inherit' });
  }
  console.log(`Wrote ${zip}`);
}

main().catch((error) => { console.error(error); process.exit(1); });

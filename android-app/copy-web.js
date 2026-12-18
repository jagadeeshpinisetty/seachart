// Copies the web app (repo root) into www/ for the Android build. The service worker is left out:
// in the app, tiles are cached by app.js itself.
const fs = require('fs'), path = require('path');
const src = path.resolve(__dirname, '..'), dst = path.join(__dirname, 'www');
fs.rmSync(dst, { recursive: true, force: true });
fs.mkdirSync(dst, { recursive: true });
for (const f of ['index.html', 'app.css', 'app.js', 'manifest.webmanifest', 'icons', 'vendor'])
  fs.cpSync(path.join(src, f), path.join(dst, f), { recursive: true });
// Capacitor runtime for a no-bundler app
fs.copyFileSync(path.join(__dirname, 'node_modules/@capacitor/core/dist/capacitor.js'), path.join(dst, 'capacitor.js'));
const idx = path.join(dst, 'index.html');
fs.writeFileSync(idx, fs.readFileSync(idx, 'utf8').replace('<script src="vendor/leaflet.js"></script>', '<script src="capacitor.js"></script>\n<script src="vendor/leaflet.js"></script>'));
console.log('Copied web app to', dst);

/* SeaChart: a free sailing chart for phones. Not for primary navigation. */
(() => {
'use strict';
const VERSION = '1.4.2';
const $ = (id) => document.getElementById(id);
const KN = 1.943844;            // m/s -> knots
const NM = 1852;                // metres per nautical mile
const TILE_CACHE = 'seachart-tiles-v1';
const MAX_DL_TILES = 4000;

/* ---------- storage ---------- */
const store = {
  get(k, d) { try { const v = localStorage.getItem('sc.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('sc.' + k, JSON.stringify(v)); } catch (e) { toast('Could not save: storage full?'); } },
};
const settings = Object.assign({ wake: false, mag: false, variation: 12.5, fmt: 'dm',
  seamarks: true, depth: true, showTrack: true, showNavLine: true, showCourseLine: true, depthOpacity: 0.45, night: false, maxz: 14 }, store.get('settings', {}));
const saveSettings = () => store.set('settings', settings);

let toastTimer;
function toast(msg, ms = 2600) {
  const t = $('toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => (t.hidden = true), ms);
}
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/* ---------- Android app (Capacitor) ---------- */
const NATIVE = !!(window.Capacitor && Capacitor.isNativePlatform && Capacitor.isNativePlatform());
const WEB_URL = 'https://jagadeeshpinisetty.github.io/seachart/';
const plugin = (n) => (NATIVE ? Capacitor.registerPlugin(n) : null);
const BG = plugin('BackgroundGeolocation'), Notif = plugin('LocalNotifications'), FS = plugin('Filesystem'),
  Shr = plugin('Share'), AppP = plugin('App'), Http = NATIVE && window.capacitorExports ? capacitorExports.CapacitorHttp : null;
if (NATIVE) document.documentElement.classList.add('native');
const IOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const PLATFORM = NATIVE ? 'app' : IOS ? 'ios' : /Android/.test(navigator.userAgent) ? 'android-web' : 'web';
const vNum = (v) => String(v || '0').split('.').reduce((a, x) => a * 1000 + (+x || 0), 0);
const b64toBlob = (b64, type) => fetch(`data:${type};base64,${b64}`).then((r) => r.blob());

/* ---------- geo maths ---------- */
const rad = (d) => d * Math.PI / 180, deg = (r) => r * 180 / Math.PI;
function distM(a, b) {
  const R = 6371008.8, dLat = rad(b[0] - a[0]), dLon = rad(b[1] - a[1]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}
function bearing(a, b) {
  const y = Math.sin(rad(b[1] - a[1])) * Math.cos(rad(b[0]));
  const x = Math.cos(rad(a[0])) * Math.sin(rad(b[0])) - Math.sin(rad(a[0])) * Math.cos(rad(b[0])) * Math.cos(rad(b[1] - a[1]));
  return (deg(Math.atan2(y, x)) + 360) % 360;
}
const norm360 = (d) => ((d % 360) + 360) % 360;
function fmtBrg(t) {
  if (t == null || isNaN(t)) return '---';
  const v = settings.mag ? norm360(t - Number(settings.variation || 0)) : t;
  return String(Math.round(v) % 360).padStart(3, '0');
}
function fmtLat(v) { return fmtCoord(v, 'N', 'S', 2); }
function fmtLon(v) { return fmtCoord(v, 'E', 'W', 3); }
function fmtCoord(v, pos, neg, w) {
  const h = v >= 0 ? pos : neg, a = Math.abs(v);
  if (settings.fmt === 'dd') return a.toFixed(5) + '° ' + h;
  let d = Math.floor(a), m = (a - d) * 60;
  if (m >= 59.9995) { d += 1; m = 0; }
  return String(d).padStart(w, '0') + '°' + m.toFixed(3).padStart(6, '0') + '′' + h;
}
const fmtPos = (ll) => fmtLat(ll[0]) + '  ' + fmtLon(ll[1]);

/* ---------- map ---------- */
const startView = store.get('view', { c: [-33.85, 151.25], z: 11 }); // Sydney Harbour
const map = L.map('map', { zoomControl: true, attributionControl: true, tap: true, worldCopyJump: true })
  .setView(startView.c, startView.z);
L.control.scale({ imperial: false, position: 'bottomleft' }).addTo(map);
map.attributionControl.setPrefix('');

const base = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
  maxZoom: 19, attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>' });
const depth = L.tileLayer.wms('https://wms.gebco.net/mapserv?', {
  layers: 'gebco_latest', format: 'image/png', transparent: false, version: '1.1.1',
  maxNativeZoom: 12, maxZoom: 19, opacity: settings.depthOpacity, attribution: 'Depth © GEBCO' });
const seamarks = L.tileLayer('https://tiles.openseamap.org/seamark/{z}/{x}/{y}.png', {
  maxNativeZoom: 18, maxZoom: 19, minZoom: 3, attribution: 'Seamarks © <a href="https://openseamap.org">OpenSeaMap</a>' });

if (NATIVE && 'caches' in window) {
  // The Android app has no service worker, so tiles saved for offline use are read from the cache here
  for (const layer of [base, depth, seamarks]) {
    layer.createTile = function (coords, done) {
      const img = document.createElement('img'), url = this.getTileUrl(coords);
      img.alt = ''; img.setAttribute('role', 'presentation');
      img.onload = () => { if (img.src.startsWith('blob:')) URL.revokeObjectURL(img.src); done(null, img); };
      img.onerror = (e) => done(e, img);
      caches.open(TILE_CACHE).then((c) => c.match(url, { ignoreVary: true }))
        .then((r) => (r ? r.blob() : null)).then((b) => { img.src = b ? URL.createObjectURL(b) : url; })
        .catch(() => { img.src = url; });
      return img;
    };
  }
}
base.addTo(map); depth.addTo(map); seamarks.addTo(map);
if (!settings.depth) map.removeLayer(depth);
if (!settings.seamarks) map.removeLayer(seamarks);
map.on('moveend', () => store.set('view', { c: [map.getCenter().lat, map.getCenter().lng], z: map.getZoom() }));

/* ---------- boat ---------- */
const boatIcon = (cog) => L.divIcon({
  className: 'boat-icon', iconSize: [36, 36], iconAnchor: [18, 18],
  html: `<svg width="36" height="36" viewBox="-18 -18 36 36" style="transform:rotate(${cog == null ? 0 : cog}deg)">
    ${cog == null ? '<circle r="8" fill="#ffb020" stroke="#062a3e" stroke-width="3"/>'
      : '<path d="M0,-16 L10,12 L0,6 L-10,12 Z" fill="#ffb020" stroke="#062a3e" stroke-width="2.5" stroke-linejoin="round"/>'}
  </svg>` });
let boat = null, accCircle = null, headLine = null;
let fix = null;                  // {ll, acc, sog(kn), cog, t}
let lastForCog = null, sogSmooth = null, follow = true, watchId = null;

function onFix(p) {
  const c = p.coords, ll = [c.latitude, c.longitude], t = p.timestamp || Date.now();
  let sog = (c.speed != null && !isNaN(c.speed)) ? c.speed * KN : null;
  let cog = (c.heading != null && !isNaN(c.heading) && (c.speed == null || c.speed > 0.25)) ? c.heading : null;
  // Derive course/speed from movement when the phone doesn't supply them
  if (lastForCog) {
    const d = distM(lastForCog.ll, ll), dt = (t - lastForCog.t) / 1000;
    if (d > Math.max(8, c.accuracy * 0.6) && dt > 0) {
      if (cog == null) cog = bearing(lastForCog.ll, ll);
      if (sog == null) sog = d / dt * KN;
      lastForCog = { ll, t };
    } else if (dt > 30) {
      if (sog == null) sog = 0;
      lastForCog = { ll, t };
    }
  } else lastForCog = { ll, t };
  if (sog != null) sogSmooth = sogSmooth == null ? sog : sogSmooth * 0.6 + sog * 0.4;
  if (cog == null && fix && fix.cog != null && sogSmooth > 0.5) cog = fix.cog; // hold last course while moving
  fix = { ll, acc: c.accuracy, sog: sogSmooth, cog: sogSmooth != null && sogSmooth < 0.3 ? null : cog, t };

  if (!boat) {
    boat = L.marker(ll, { icon: boatIcon(fix.cog), zIndexOffset: 1000, interactive: false }).addTo(map);
    accCircle = L.circle(ll, { radius: c.accuracy, color: '#ffb020', weight: 1, fillOpacity: 0.08, interactive: false }).addTo(map);
    if (follow) map.setView(ll, Math.max(map.getZoom(), 14));
  } else {
    boat.setLatLng(ll).setIcon(boatIcon(fix.cog));
    accCircle.setLatLng(ll).setRadius(c.accuracy);
    if (follow) map.panTo(ll, { animate: true });
  }
  // Course line: where you'll be in 10 minutes at current SOG
  if (settings.showCourseLine && fix.cog != null && fix.sog > 0.5) {
    const ahead = destPoint(ll, fix.cog, fix.sog * NM / 6);
    if (!headLine) headLine = L.polyline([ll, ahead], { color: '#062a3e', weight: 2, dashArray: '2 6', interactive: false }).addTo(map);
    else headLine.setLatLngs([ll, ahead]);
  } else if (headLine) { map.removeLayer(headLine); headLine = null; }

  $('gpsdot').className = 'dot ' + (c.accuracy <= 20 ? 'ok' : c.accuracy <= 100 ? 'weak' : 'bad');
  $('statustxt').textContent = '±' + Math.round(c.accuracy) + ' m';
  $('pos').textContent = fmtPos(ll);
  trackAdd(fix);
  anchorCheck(fix);
  famSend(fix);
  updatePanel();
}
function destPoint(ll, brg, m) {
  const R = 6371008.8, d = m / R, b = rad(brg), la = rad(ll[0]), lo = rad(ll[1]);
  const la2 = Math.asin(Math.sin(la) * Math.cos(d) + Math.cos(la) * Math.sin(d) * Math.cos(b));
  const lo2 = lo + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(la), Math.cos(d) - Math.sin(la) * Math.sin(la2));
  return [deg(la2), deg(lo2)];
}
function onGpsErr(e) {
  $('gpsdot').className = 'dot bad';
  $('statustxt').textContent = e.code === 1 ? 'Location blocked' : 'No GPS';
  if (e.code === 1) toast(NATIVE ? 'Location permission is off for SeaChart.' : 'Location permission is off. Allow location for this site in your phone settings.', 6000);
}
let bgId = null, bgMode = null;
// In the app, GPS comes from a native watcher. While a track, family sharing or anchor watch is on,
// it runs as a foreground service (with a notification) so it keeps going with the screen off.
const needBackground = () => !!(recording || (fam.share && famBase()) || anchor);
async function nativeGps() {
  const mode = needBackground() ? 'bg' : 'fg';
  if (bgId != null && bgMode === mode) return;
  if (bgId != null) { const old = bgId; bgId = null; await BG.removeWatcher({ id: old }).catch(() => {}); }
  bgMode = mode;
  const opts = { requestPermissions: true, stale: false, distanceFilter: 0 };
  if (mode === 'bg') {
    opts.backgroundTitle = 'SeaChart is using GPS';
    opts.backgroundMessage = [recording && 'recording track', fam.share && famBase() && 'sharing position', anchor && 'anchor watch'].filter(Boolean).join(', ') || 'running';
    Notif.requestPermissions().catch(() => {});
  }
  bgId = await BG.addWatcher(opts, (loc, err) => {
    if (err) {
      if (err.code === 'NOT_AUTHORIZED') {
        onGpsErr({ code: 1 });
        if (confirm('SeaChart needs location permission. Open settings now?')) BG.openSettings();
      }
      return;
    }
    if (loc) onFix({ coords: { latitude: loc.latitude, longitude: loc.longitude, accuracy: loc.accuracy, speed: loc.speed, heading: loc.bearing }, timestamp: loc.time || Date.now() });
  });
}
function gpsModeChanged() { if (NATIVE && bgId != null) nativeGps(); }
function startGps() {
  if (NATIVE) { if (bgId == null) { $('statustxt').textContent = 'Finding GPS…'; nativeGps(); } return; }
  if (!('geolocation' in navigator)) { $('statustxt').textContent = 'No GPS on this device'; return; }
  if (watchId != null) return;
  $('statustxt').textContent = 'Finding GPS…';
  watchId = navigator.geolocation.watchPosition(onFix, onGpsErr, { enableHighAccuracy: true, maximumAge: 1000, timeout: 30000 });
}

$('btnFollow').onclick = () => {
  follow = true; $('btnFollow').classList.add('on');
  if (fix) map.setView(fix.ll, Math.max(map.getZoom(), 13)); else { startGps(); toast('Waiting for GPS fix…'); }
};
$('btnFollow').classList.add('on');
map.on('dragstart', () => { follow = false; $('btnFollow').classList.remove('on'); });

/* ---------- waypoints ---------- */
let wpts = store.get('wpts', []);
let activeId = store.get('active', null);
const wptLayer = L.layerGroup().addTo(map);
let navLine = null, addMode = false;
const wptIcon = L.divIcon({ className: 'wpt-icon', iconSize: [28, 28], iconAnchor: [14, 14],
  html: '<svg width="28" height="28" viewBox="-14 -14 28 28"><circle r="9" fill="none" stroke="#ff3d9a" stroke-width="3"/><circle r="2.5" fill="#ff3d9a"/></svg>' });

function saveWpts() { store.set('wpts', wpts); store.set('active', activeId); }
function nextName() { let n = wpts.length + 1; while (wpts.some((w) => w.name === 'WP' + n)) n++; return 'WP' + n; }
function addWpt(ll, name) {
  const w = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), name: name || nextName(), lat: +ll[0].toFixed(6), lon: +ll[1].toFixed(6) };
  wpts.push(w); saveWpts(); renderWpts(); return w;
}
function renderWpts() {
  wptLayer.clearLayers();
  for (const w of wpts) {
    const m = L.marker([w.lat, w.lon], { icon: wptIcon, draggable: true, autoPan: true })
      .bindTooltip(esc(w.name), { permanent: true, direction: 'right', offset: [10, 0], className: 'wpt-label' })
      .bindPopup(() => `<b>${esc(w.name)}</b><br>${esc(fmtPos([w.lat, w.lon]))}<br>
        <div style="display:flex;gap:6px;margin-top:8px;flex-wrap:wrap">
        <button data-act="go" data-id="${w.id}">Go to</button><button data-act="ren" data-id="${w.id}">Rename</button>
        <button data-act="del" data-id="${w.id}" class="danger">Delete</button></div>`);
    m.on('dragend', () => { const p = m.getLatLng(); w.lat = +p.lat.toFixed(6); w.lon = +p.lng.toFixed(6); saveWpts(); renderWpts(); });
    m.addTo(wptLayer);
  }
  const list = $('wptlist');
  list.innerHTML = wpts.length ? wpts.map((w) => {
    const d = fix ? (distM(fix.ll, [w.lat, w.lon]) / NM).toFixed(1) + ' nm · ' + fmtBrg(bearing(fix.ll, [w.lat, w.lon])) + (settings.mag ? '°M' : '°T') : esc(fmtPos([w.lat, w.lon]));
    return `<li class="${w.id === activeId ? 'active' : ''}"><div class="nm"><b>${esc(w.name)}</b><span>${d}</span></div>
      <button data-act="go" data-id="${w.id}">${w.id === activeId ? 'Active' : 'Go to'}</button>
      <button data-act="show" data-id="${w.id}">Show</button>
      <button data-act="ren" data-id="${w.id}">Rename</button>
      <button data-act="del" data-id="${w.id}" class="danger" aria-label="Delete">✕</button></li>`;
  }).join('') : '<li class="empty">No waypoints yet.</li>';
  updatePanel();
}
function wptAction(act, id) {
  const w = wpts.find((x) => x.id === id); if (!w) return;
  if (act === 'go') { activeId = id; saveWpts(); map.closePopup(); toast('Navigating to ' + w.name); }
  if (act === 'show') { follow = false; $('btnFollow').classList.remove('on'); map.setView([w.lat, w.lon], Math.max(map.getZoom(), 14)); closeSheet(); }
  if (act === 'ren') { const n = prompt('Waypoint name', w.name); if (n && n.trim()) { w.name = n.trim().slice(0, 40); saveWpts(); } }
  if (act === 'del') { if (!confirm('Delete ' + w.name + '?')) return; wpts = wpts.filter((x) => x.id !== id); if (activeId === id) activeId = null; saveWpts(); map.closePopup(); }
  renderWpts();
}
document.addEventListener('click', (e) => {
  const b = e.target.closest('button[data-act]'); if (b) wptAction(b.dataset.act, b.dataset.id);
});
function setAddMode(on) {
  addMode = on; $('addhint').hidden = !on; $('btnAddWpt').classList.toggle('on', on);
  map.getContainer().style.cursor = on ? 'crosshair' : '';
}
$('btnAddWpt').onclick = () => setAddMode(!addMode);
$('cancelAdd').onclick = () => setAddMode(false);
map.on('click', (e) => { if (!addMode) return; const w = addWpt([e.latlng.lat, e.latlng.lng]); setAddMode(false); toast(w.name + ' added. Tap it to navigate.'); });
$('addHere').onclick = () => { if (!fix) return toast('No GPS fix yet'); const w = addWpt(fix.ll); toast(w.name + ' saved at boat'); };
$('stopNav').onclick = () => { activeId = null; saveWpts(); renderWpts(); };

function updatePanel() {
  const f = fix;
  $('sog').textContent = f && f.sog != null ? f.sog.toFixed(1) : '--';
  $('cog').textContent = f ? fmtBrg(f.cog) : '---';
  const unit = settings.mag ? '°M' : '°T';
  $('cogunit').textContent = unit; $('brgunit').textContent = unit;
  const w = wpts.find((x) => x.id === activeId);
  $('panel').classList.toggle('nowpt', !w);
  $('wptname').textContent = w ? '→ ' + w.name : 'No waypoint';
  if (w && f) {
    const to = [w.lat, w.lon], d = distM(f.ll, to) / NM;
    $('dtw').textContent = d < 10 ? d.toFixed(2) : d.toFixed(1);
    $('brg').textContent = fmtBrg(bearing(f.ll, to));
    // VMG toward the waypoint gives a more honest ETA than raw SOG
    const vmg = f.cog != null && f.sog ? f.sog * Math.cos(rad(f.cog - bearing(f.ll, to))) : 0;
    if (vmg > 0.3) {
      const mins = Math.round(d / vmg * 60);
      $('eta').textContent = mins >= 600 ? Math.round(mins / 60) + 'h' : Math.floor(mins / 60) + ':' + String(mins % 60).padStart(2, '0');
      const at = new Date(Date.now() + mins * 60000);
      $('etaunit').textContent = mins >= 600 ? '' : 'h:m · ' + at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    } else { $('eta').textContent = '--'; $('etaunit').textContent = ''; }
    if (!settings.showNavLine) { if (navLine) { map.removeLayer(navLine); navLine = null; } }
    else if (!navLine) navLine = L.polyline([f.ll, to], { color: '#ff3d9a', weight: 3, dashArray: '8 6', interactive: false }).addTo(map);
    else navLine.setLatLngs([f.ll, to]);
  } else {
    $('dtw').textContent = '--'; $('brg').textContent = '---'; $('eta').textContent = '--'; $('etaunit').textContent = '';
    if (navLine) { map.removeLayer(navLine); navLine = null; }
  }
}

/* ---------- GPX ---------- */
async function download(name, text, type = 'application/gpx+xml') {
  if (NATIVE) {
    try {
      const r = await FS.writeFile({ path: name, data: text, directory: 'CACHE', encoding: 'utf8' });
      await Shr.share({ title: name, files: [r.uri], dialogTitle: 'Save or send ' + name });
    } catch (e) { if (!/cancel/i.test(String(e && e.message))) toast('Could not export: ' + (e && e.message || e)); }
    return;
  }
  const blob = new Blob([text], { type });
  const file = typeof File === 'function' ? new File([blob], name, { type }) : null;
  if (file && navigator.canShare && navigator.canShare({ files: [file] }) && /Android|iPhone|iPad/i.test(navigator.userAgent)) {
    navigator.share({ files: [file], title: name }).catch(() => {});
    return;
  }
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}
const gpxHead = '<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="SeaChart" xmlns="http://www.topografix.com/GPX/1/1">\n';
$('exportWpts').onclick = () => {
  if (!wpts.length) return toast('No waypoints to export');
  download('seachart-waypoints.gpx', gpxHead + wpts.map((w) => `<wpt lat="${w.lat}" lon="${w.lon}"><name>${esc(w.name)}</name></wpt>`).join('\n') + '\n</gpx>\n');
};
$('importGpx').onchange = async (e) => {
  const f = e.target.files[0]; if (!f) return;
  try {
    const doc = new DOMParser().parseFromString(await f.text(), 'application/xml');
    const pts = [...doc.querySelectorAll('wpt, rtept')];
    let n = 0;
    for (const p of pts) {
      const lat = parseFloat(p.getAttribute('lat')), lon = parseFloat(p.getAttribute('lon'));
      if (isNaN(lat) || isNaN(lon)) continue;
      const nm = p.querySelector('name'); addWpt([lat, lon], nm ? nm.textContent.trim().slice(0, 40) : undefined); n++;
    }
    toast(n ? `Imported ${n} waypoints` : 'No waypoints found in that file');
  } catch { toast('Could not read that GPX file'); }
  e.target.value = '';
};

/* ---------- track ---------- */
let track = store.get('track', []);           // [lat, lon, time]
let recording = store.get('recording', false);
const trackLine = L.polyline(track.map((p) => [p[0], p[1]]), { color: '#d7191c', weight: 3, opacity: 0.85, interactive: false });
function setTrackVisible(on) {
  settings.showTrack = on; saveSettings();
  if (on) trackLine.addTo(map); else map.removeLayer(trackLine);
  $('trackShow').checked = on;
}
function trackAdd(f) {
  if (!recording || f.acc > 50) return;
  const last = track[track.length - 1];
  if (last) {
    const d = distM([last[0], last[1]], f.ll), dt = f.t - last[2];
    if (d < 10 && dt < 60000) return;      // every 10 m, or each minute when still
    if (d < 3) return;
  }
  track.push([+f.ll[0].toFixed(6), +f.ll[1].toFixed(6), f.t]);
  trackLine.addLatLng(f.ll);
  store.set('track', track);
  if (!$('sheet').hidden) trackInfo();
}
function trackDist() { let d = 0; for (let i = 1; i < track.length; i++) d += distM(track[i - 1], track[i]); return d / NM; }
function trackInfo() {
  $('trackinfo').textContent = track.length
    ? `${track.length} point${track.length === 1 ? "" : "s"} · ${trackDist().toFixed(1)} nm since ${new Date(track[0][2]).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}`
    : 'No track recorded yet.';
  $('trackToggle').textContent = recording ? 'Stop recording' : 'Start recording';
  $('trackToggle').classList.toggle('on', recording);
}
async function setRecording(on) {
  // A track whose last point is over 6 hours old is a previous trip: file it before starting again
  if (on && track.length > 1 && Date.now() - track[track.length - 1][2] > 6 * 3600e3) {
    if (await saveCurrentTrack(true)) toast('Previous trip saved to your track list');
  }
  recording = on; store.set('recording', on); store.set('track', track); gpsModeChanged();
  $('btnTrack').classList.toggle('on', on); trackInfo();
  if (on) { startGps(); toast('Recording track'); } else toast('Track paused');
}
$('btnTrack').onclick = () => setRecording(!recording);
$('trackToggle').onclick = () => setRecording(!recording);
$('trackClear').onclick = () => {
  if (!track.length) return;
  if (!confirm('Discard the current track without saving it?')) return;
  track = []; store.set('track', track); trackLine.setLatLngs([]); trackInfo();
};
function gpxTrack(points, name) {
  const seg = points.map((p) => `<trkpt lat="${p[0]}" lon="${p[1]}"><time>${new Date(p[2]).toISOString()}</time></trkpt>`).join('\n');
  return gpxHead + `<metadata><name>${esc(name)}</name><time>${new Date(points[0][2]).toISOString()}</time></metadata>\n` +
    `<trk><name>${esc(name)}</name><trkseg>\n${seg}\n</trkseg></trk>\n</gpx>\n`;
}
const fileSafe = (n) => n.replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-').slice(0, 60) || 'track';
const dayName = (t) => new Date(t).toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
$('trackExport').onclick = () => {
  if (!track.length) return toast('No track to export');
  const name = 'Track ' + dayName(track[0][2]);
  download('seachart-' + fileSafe(name) + '.gpx', gpxTrack(track, name));
};

/* ---------- saved tracks (IndexedDB, survives restarts) ---------- */
const db = (() => {
  let p = null;
  const open = () => p || (p = new Promise((res, rej) => {
    const r = indexedDB.open('seachart', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('tracks', { keyPath: 'id' });
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  }));
  const run = (mode, fn) => open().then((d) => new Promise((res, rej) => {
    const tx = d.transaction('tracks', mode), st = tx.objectStore('tracks'), req = fn(st);
    tx.oncomplete = () => res(req && req.result); tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error);
  }));
  return { all: () => run('readonly', (s) => s.getAll()), get: (id) => run('readonly', (s) => s.get(id)),
    put: (t) => run('readwrite', (s) => s.put(t)), del: (id) => run('readwrite', (s) => s.delete(id)) };
})();
const shownTracks = new Map();   // id -> polyline
function lineDist(pts) { let d = 0; for (let i = 1; i < pts.length; i++) d += distM(pts[i - 1], pts[i]); return d / NM; }
async function saveCurrentTrack(quiet) {
  if (track.length < 2) { if (!quiet) toast('Not enough points to save yet'); return false; }
  const t = { id: 't' + track[0][2].toString(36) + Math.random().toString(36).slice(2, 5),
    name: 'Track ' + dayName(track[0][2]), start: track[0][2], end: track[track.length - 1][2],
    dist: +lineDist(track).toFixed(2), points: track.slice() };
  try { await db.put(t); } catch (e) { toast('Could not save track: ' + (e && e.message || 'storage error'), 5000); return false; }
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  track = []; store.set('track', track); trackLine.setLatLngs([]);
  trackInfo(); renderTracks();
  if (!quiet) toast('Saved “' + t.name + '”');
  return true;
}
$('trackSave').onclick = () => saveCurrentTrack(false);
$('trackShow').onchange = (e) => setTrackVisible(e.target.checked);
$('trackHideAll').onclick = () => {
  setTrackVisible(false);
  for (const l of shownTracks.values()) map.removeLayer(l);
  shownTracks.clear(); renderTracks(); toast('All tracks hidden from the map');
};
setTrackVisible(settings.showTrack !== false);
const fmtDur = (ms) => { const m = Math.round(ms / 60000); return m < 60 ? m + ' min' : Math.floor(m / 60) + ' h ' + (m % 60) + ' min'; };
async function renderTracks() {
  let list = [];
  try { list = await db.all(); } catch { $('tracklist').innerHTML = '<li class="empty">Saved tracks are not available in this browser.</li>'; return; }
  list.sort((a, b) => b.start - a.start);
  $('tracklist').innerHTML = list.length ? list.map((t) => `<li class="${shownTracks.has(t.id) ? 'shown' : ''}">
      <div class="nm"><b>${esc(t.name)}</b><span>${t.dist.toFixed(1)} nm · ${fmtDur(t.end - t.start)} · ${t.points.length} pts</span></div>
      <button data-tact="show" data-id="${esc(t.id)}">${shownTracks.has(t.id) ? 'Hide' : 'Show'}</button>
      <button data-tact="gpx" data-id="${esc(t.id)}">GPX</button>
      <button data-tact="ren" data-id="${esc(t.id)}">Rename</button>
      <button data-tact="del" data-id="${esc(t.id)}" class="danger" aria-label="Delete">✕</button></li>`).join('')
    : '<li class="empty">No saved tracks yet.</li>';
  try {
    if (navigator.storage && navigator.storage.estimate) {
      const e = await navigator.storage.estimate();
      $('trackStore').textContent = `${list.length} saved. Phone storage used by SeaChart: ${(e.usage / 1e6).toFixed(0)} MB.`;
    }
  } catch {}
}
document.addEventListener('click', async (e) => {
  const b = e.target.closest('button[data-tact]'); if (!b) return;
  const id = b.dataset.id, t = await db.get(id).catch(() => null); if (!t) return;
  const act = b.dataset.tact;
  if (act === 'show') {
    if (shownTracks.has(id)) { map.removeLayer(shownTracks.get(id)); shownTracks.delete(id); }
    else {
      const l = L.polyline(t.points.map((p) => [p[0], p[1]]), { color: '#1f78b4', weight: 3, opacity: 0.9 })
        .bindTooltip(esc(t.name), { sticky: true }).addTo(map);
      shownTracks.set(id, l); follow = false; $('btnFollow').classList.remove('on');
      map.fitBounds(l.getBounds(), { padding: [40, 40] }); closeSheet();
    }
  }
  if (act === 'gpx') download('seachart-' + fileSafe(t.name) + '.gpx', gpxTrack(t.points, t.name));
  if (act === 'ren') { const n = prompt('Track name', t.name); if (n && n.trim()) { t.name = n.trim().slice(0, 60); await db.put(t); } }
  if (act === 'del') {
    if (!confirm('Delete “' + t.name + '”? This cannot be undone.')) return;
    await db.del(id); if (shownTracks.has(id)) { map.removeLayer(shownTracks.get(id)); shownTracks.delete(id); }
  }
  renderTracks();
});
$('btnTrack').classList.toggle('on', recording);
window.addEventListener('pagehide', () => store.set('track', track));
document.addEventListener('visibilitychange', () => { if (document.hidden) store.set('track', track); });

/* ---------- anchor watch ---------- */
let anchor = store.get('anchor', null);   // {ll, r}
let anchorCircle = null, anchorMark = null, outCount = 0, alarmOn = false, audioCtx = null, beepTimer = null;
$('anchorR').value = anchor ? anchor.r : 40;
$('anchorRLbl').textContent = $('anchorR').value;
function drawAnchor() {
  if (anchorCircle) { map.removeLayer(anchorCircle); map.removeLayer(anchorMark); anchorCircle = anchorMark = null; }
  if (!anchor) { $('anchorInfo').textContent = 'Anchor watch is off.'; return; }
  anchorCircle = L.circle(anchor.ll, { radius: anchor.r, color: '#ffb020', weight: 2, dashArray: '6 6', fillOpacity: 0.05, interactive: false }).addTo(map);
  anchorMark = L.marker(anchor.ll, { interactive: false, icon: L.divIcon({ className: '', iconSize: [24, 24], iconAnchor: [12, 12],
    html: '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#062a3e" stroke-width="2.4" stroke-linecap="round"><circle cx="12" cy="5" r="2.2" fill="#ffb020"/><path d="M12 7v14M5 13a7 7 0 0 0 14 0M8 10h8"/></svg>' }) }).addTo(map);
  $('anchorInfo').textContent = `Watching: ${anchor.r} m radius around ${fmtPos(anchor.ll)}`;
}
function unlockAudio() {
  try { audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)(); audioCtx.resume(); } catch {}
}
function beep() {
  if (!audioCtx) return;
  const o = audioCtx.createOscillator(), g = audioCtx.createGain();
  o.type = 'square'; o.frequency.value = 880; g.gain.value = 0.3;
  o.connect(g).connect(audioCtx.destination); o.start(); o.stop(audioCtx.currentTime + 0.35);
}
function alarm(on, txt) {
  if (on === alarmOn) { if (on) $('anchorAlarmTxt').textContent = txt; return; }
  alarmOn = on; $('anchorAlarm').hidden = !on;
  clearInterval(beepTimer);
  if (on) {
    $('anchorAlarmTxt').textContent = txt;
    beepTimer = setInterval(() => { beep(); if (navigator.vibrate) navigator.vibrate([400, 200, 400]); }, 1200);
    if (NATIVE) anchorNotify(txt);
  } else if (NATIVE) Notif.cancel({ notifications: [{ id: 7001 }] }).catch(() => {});
}
let lastNotify = 0;
function anchorNotify(txt) {
  if (Date.now() - lastNotify < 30000) return;   // repeat every 30 s while dragging
  lastNotify = Date.now();
  Notif.schedule({ notifications: [{ id: 7001, title: 'ANCHOR DRAG', body: txt, channelId: 'anchor', ongoing: false, autoCancel: true }] }).catch(() => {});
}
function anchorCheck(f) {
  if (!anchor) return;
  const d = distM(anchor.ll, f.ll);
  $('anchorInfo').textContent = `Watching: ${anchor.r} m radius. Boat is ${Math.round(d)} m from anchor (GPS ±${Math.round(f.acc)} m).`;
  if (d > anchor.r) outCount++; else outCount = 0;
  if (outCount >= 3) { const t = `${Math.round(d)} m from anchor (limit ${anchor.r} m)`; alarm(true, t); if (NATIVE) anchorNotify(t); }
}
$('anchorR').oninput = () => { $('anchorRLbl').textContent = $('anchorR').value; if (anchor) { anchor.r = +$('anchorR').value; store.set('anchor', anchor); drawAnchor(); } };
$('anchorSet').onclick = () => {
  if (!fix) return toast('Need a GPS fix first');
  unlockAudio(); beep();
  anchor = { ll: fix.ll, r: +$('anchorR').value }; outCount = 0; store.set('anchor', anchor); drawAnchor(); gpsModeChanged();
  if (NATIVE) return toast('Anchor watch on. It keeps working with the screen off.');
  if (!settings.wake) { settings.wake = true; $('setWake').checked = true; saveSettings(); wake(); }
  toast('Anchor watch on. Screen will stay awake.');
};
$('anchorOff').onclick = () => { anchor = null; store.set('anchor', null); alarm(false); drawAnchor(); gpsModeChanged(); };
$('anchorAck').onclick = () => { alarm(false); outCount = -20; };   // ~20 fixes grace before re-alarming

/* ---------- screen wake ---------- */
let wakeLock = null;
async function wake() {
  if (!settings.wake || !('wakeLock' in navigator) || document.hidden) return;
  try { wakeLock = await navigator.wakeLock.request('screen'); } catch {}
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) wake(); });

/* ---------- layers & settings UI ---------- */
$('lySeamarks').checked = settings.seamarks; $('lyDepth').checked = settings.depth;
$('depthOpacity').value = settings.depthOpacity; $('lyNight').checked = settings.night;
document.body.classList.toggle('night', settings.night);
$('lySeamarks').onchange = (e) => { settings.seamarks = e.target.checked; e.target.checked ? seamarks.addTo(map) : map.removeLayer(seamarks); saveSettings(); };
$('lyDepth').onchange = (e) => { settings.depth = e.target.checked; e.target.checked ? depth.addTo(map) : map.removeLayer(depth); saveSettings(); };
$('depthOpacity').oninput = (e) => { settings.depthOpacity = +e.target.value; depth.setOpacity(settings.depthOpacity); saveSettings(); };
$('lyNavLine').checked = settings.showNavLine; $('lyCourseLine').checked = settings.showCourseLine;
$('lyNavLine').onchange = (e) => { settings.showNavLine = e.target.checked; saveSettings(); updatePanel(); };
$('lyCourseLine').onchange = (e) => { settings.showCourseLine = e.target.checked; saveSettings(); if (!e.target.checked && headLine) { map.removeLayer(headLine); headLine = null; } };
for (const c of document.querySelectorAll('#panel .wpt')) c.onclick = () => {
  const w = wpts.find((x) => x.id === activeId); if (!w) return;
  if (confirm('Stop navigating to ' + w.name + '?')) { activeId = null; famNavId = null; saveWpts(); renderWpts(); }
};
$('lyNight').onchange = (e) => { settings.night = e.target.checked; document.body.classList.toggle('night', settings.night); saveSettings(); };
$('setWake').checked = settings.wake; $('setMag').checked = settings.mag; $('setVar').value = settings.variation; $('setFmt').value = settings.fmt;
$('setWake').onchange = (e) => { settings.wake = e.target.checked; saveSettings(); if (settings.wake) wake(); else if (wakeLock) { wakeLock.release(); wakeLock = null; } };
$('setMag').onchange = (e) => { settings.mag = e.target.checked; saveSettings(); updatePanel(); renderWpts(); };
$('setVar').onchange = (e) => { settings.variation = parseFloat(e.target.value) || 0; saveSettings(); updatePanel(); renderWpts(); };
$('setFmt').onchange = (e) => { settings.fmt = e.target.value; saveSettings(); if (fix) $('pos').textContent = fmtPos(fix.ll); renderWpts(); };
$('ver').textContent = VERSION;

/* ---------- sheet ---------- */
function openSheet(tab) {
  $('sheet').hidden = false; showTab(tab || store.get('tab', 'wpts'));
}
function closeSheet() { $('sheet').hidden = true; }
function showTab(tab) {
  store.set('tab', tab);
  for (const b of $('tabs').children) b.classList.toggle('on', b.dataset.tab === tab);
  for (const s of document.querySelectorAll('[data-pane]')) s.hidden = s.dataset.pane !== tab;
  if (tab === 'track') { trackInfo(); renderTracks(); }
  if (tab === 'offline') { estimate(); storageInfo(); }
  if (tab === 'wpts') renderWpts();
  if (tab === 'family') { famFields(); famRender(); }
}
$('btnMenu').onclick = () => ($('sheet').hidden ? openSheet() : closeSheet());
$('closeSheet').onclick = closeSheet;
$('tabs').onclick = (e) => { const b = e.target.closest('button'); if (b) showTab(b.dataset.tab); };

/* ---------- offline tiles ---------- */
const lon2x = (lon, z) => Math.floor((lon + 180) / 360 * 2 ** z);
const lat2y = (lat, z) => { const r = rad(Math.max(-85.05, Math.min(85.05, lat))); return Math.floor((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * 2 ** z); };
function tileUrl(layer, x, y, z) {
  // Use Leaflet's own URL builder so cached keys match what the map requests
  const had = layer._map; if (!had) layer._map = map;
  const u = layer.getTileUrl(Object.assign(L.point(x, y), { z }));
  if (!had) layer._map = null;
  return u;
}
function plan() {
  const b = map.getBounds(), maxz = +$('maxz').value, minz = Math.max(6, Math.min(maxz, map.getZoom() - 3));
  const urls = [];
  for (let z = minz; z <= maxz; z++) {
    const x0 = lon2x(b.getWest(), z), x1 = lon2x(b.getEast(), z), y0 = lat2y(b.getNorth(), z), y1 = lat2y(b.getSouth(), z);
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) {
      const xx = ((x % 2 ** z) + 2 ** z) % 2 ** z;
      urls.push(tileUrl(base, xx, y, z));
      if (settings.seamarks) urls.push(tileUrl(seamarks, xx, y, z));
      if (settings.depth && z <= 12) urls.push(tileUrl(depth, xx, y, z));
    }
    if (urls.length > MAX_DL_TILES * 3) break;
  }
  return { urls, minz, maxz };
}
function estimate() {
  $('maxzLbl').textContent = $('maxz').value;
  const p = plan();
  $('tileEstimate').textContent = p.urls.length > MAX_DL_TILES
    ? `${p.urls.length.toLocaleString()}+ map pieces. That's too many: zoom in on a smaller area or lower the zoom level (limit ${MAX_DL_TILES.toLocaleString()}).`
    : `${p.urls.length.toLocaleString()} map pieces (zoom ${p.minz}–${p.maxz}), roughly ${Math.max(1, Math.round(p.urls.length * 0.02))} MB.`;
  $('dlArea').disabled = p.urls.length > MAX_DL_TILES;
}
$('maxz').value = settings.maxz;
$('maxz').oninput = () => { settings.maxz = +$('maxz').value; saveSettings(); estimate(); };
map.on('moveend', () => { if (!$('sheet').hidden && !$('sheet').querySelector('[data-pane=offline]').hidden) estimate(); });

async function fetchTile(url) {
  if (Http) {
    const r = await Http.request({ method: 'GET', url, responseType: 'blob', headers: { 'User-Agent': 'SeaChart/' + VERSION + ' (Android; github.com/jagadeeshpinisetty/seachart)' } });
    if (r.status !== 200) return new Response(null, { status: r.status || 500 });
    const ct = (r.headers && (r.headers['Content-Type'] || r.headers['content-type'])) || 'image/png';
    return new Response(await b64toBlob(r.data, ct), { status: 200, headers: { 'Content-Type': ct } });
  }
  try { const r = await fetch(url, { mode: 'cors', credentials: 'omit' }); if (r.ok) return r; } catch {}
  return fetch(url, { mode: 'no-cors', credentials: 'omit' });
}
let dlCancel = false;
$('dlArea').onclick = async () => {
  if (!('caches' in window)) return toast('This browser cannot save charts offline');
  const { urls } = plan(); if (urls.length > MAX_DL_TILES) return;
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  const cache = await caches.open(TILE_CACHE);
  dlCancel = false; $('dlCancel').hidden = false; $('dlArea').disabled = true;
  const prog = $('dlProg'); prog.hidden = false; prog.max = urls.length; prog.value = 0;
  let done = 0, failed = 0, i = 0;
  const worker = async () => {
    while (i < urls.length && !dlCancel) {
      const u = urls[i++];
      try {
        if (!(await cache.match(u, { ignoreVary: true }))) {
          const r = await fetchTile(u);
          if (r.ok || r.type === 'opaque') await cache.put(u, r); else failed++;
        }
      } catch { failed++; }
      prog.value = ++done;
      $('dlMsg').textContent = `Saving ${done.toLocaleString()} of ${urls.length.toLocaleString()}…`;
    }
  };
  await Promise.all(Array.from({ length: 4 }, worker));
  $('dlCancel').hidden = true; $('dlArea').disabled = false; prog.hidden = true;
  $('dlMsg').textContent = dlCancel ? `Stopped after ${done.toLocaleString()} pieces.` :
    `Saved ${(done - failed).toLocaleString()} map pieces for offline use${failed ? ` (${failed} failed, try again with signal)` : ''}.`;
  storageInfo();
};
$('dlCancel').onclick = () => { dlCancel = true; };
$('clearCache').onclick = async () => {
  if (!confirm('Delete all saved offline charts?')) return;
  await caches.delete(TILE_CACHE); $('dlMsg').textContent = 'Saved charts deleted.'; storageInfo();
};
async function storageInfo() {
  let txt = '';
  try {
    const c = await caches.open(TILE_CACHE); const n = (await c.keys()).length; txt = `${n.toLocaleString()} map pieces saved on this phone.`;
    if (navigator.storage && navigator.storage.estimate) { const e = await navigator.storage.estimate(); txt += ` Using ${(e.usage / 1e6).toFixed(0)} MB.`; }
  } catch {}
  $('storage').textContent = txt;
}

/* ---------- share my position & family boats ---------- */
const FAMILY_DB = 'https://seachart-74df9-default-rtdb.asia-southeast1.firebasedatabase.app';   // Firebase Realtime Database address, e.g. https://xyz-default-rtdb.asia-southeast1.firebasedatabase.app
const appUrl = NATIVE ? WEB_URL : location.origin + location.pathname;
const fam = Object.assign({ name: '', code: '', share: false, db: '' }, store.get('family', {}));
const devId = store.get('dev') || (() => { const d = 'd' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8); store.set('dev', d); return d; })();
const saveFam = () => store.set('family', fam);
const famDb = () => (fam.db || FAMILY_DB).replace(/\/+$/, '');
const famBase = () => famDb() && /^[A-Z0-9-]{10,40}$/.test(fam.code) ? `${famDb()}/groups/${fam.code}/m` : '';
async function shareText(title, text, url) {
  if (NATIVE) { try { await Shr.share({ title, text: text + '\n' + url, dialogTitle: title }); } catch {} return; }
  if (navigator.share) { try { await navigator.share({ title, text, url }); return; } catch (e) { if (e && e.name === 'AbortError') return; } }
  try { await navigator.clipboard.writeText(text + '\n' + url); toast('Copied. Paste it into a message.'); }
  catch { prompt('Copy this and send it:', text + ' ' + url); }
}
$('sharePos').onclick = () => {
  if (!fix) return toast('No GPS fix yet');
  const [la, lo] = fix.ll, nm = fam.name || 'My boat';
  const t = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const extra = fix.sog != null ? `, ${fix.sog.toFixed(1)} kn${fix.cog != null ? ' heading ' + fmtBrg(fix.cog) + (settings.mag ? '°M' : '°T') : ''}` : '';
  const text = `${nm} at ${t}: ${fmtPos(fix.ll)}${extra}. Map: https://www.google.com/maps?q=${la.toFixed(5)},${lo.toFixed(5)}`;
  shareText('My position', text, `${appUrl}?mark=${la.toFixed(5)},${lo.toFixed(5)}&n=${encodeURIComponent(nm)}&t=${Date.now()}`);
};

// A shared position opened as a link: show it on the chart
let markLayer = null;
function showMark(la, lo, nm, t) {
  if (markLayer) map.removeLayer(markLayer);
  const when = t ? new Date(t).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' }) : '';
  markLayer = L.marker([la, lo], { icon: famIcon(null, false) })
    .bindTooltip(esc(nm), { permanent: true, direction: 'right', offset: [12, 0], className: 'fam-label' })
    .bindPopup(`<b>${esc(nm)}</b>${when ? '<br>Sent ' + esc(when) : ''}<br>${esc(fmtPos([la, lo]))}
      <div style="margin-top:8px"><button data-mact="save">Save as waypoint</button></div>`).addTo(map);
  markLayer._info = { la, lo, nm };
  follow = false; $('btnFollow').classList.remove('on'); map.setView([la, lo], Math.max(map.getZoom(), 13));
}
document.addEventListener('click', (e) => {
  const b = e.target.closest('button[data-mact]'); if (!b || !markLayer) return;
  const i = markLayer._info; addWpt([i.la, i.lo], i.nm.slice(0, 40)); map.closePopup(); toast('Saved as waypoint');
});

function famIcon(cog, stale) {
  const col = stale ? '#6b7b84' : '#1f78b4';
  return L.divIcon({ className: 'fam-icon', iconSize: [30, 30], iconAnchor: [15, 15],
    html: `<svg width="30" height="30" viewBox="-15 -15 30 30" style="transform:rotate(${cog == null ? 0 : cog}deg)">${cog == null
      ? `<circle r="7" fill="${col}" stroke="#fff" stroke-width="2.5"/>`
      : `<path d="M0,-13 L8,10 L0,5 L-8,10 Z" fill="${col}" stroke="#fff" stroke-width="2" stroke-linejoin="round"/>`}</svg>` });
}
const srvNow = () => Date.now() + (typeof clockSkew === 'number' ? clockSkew : 0);
const ago = (t) => { const m = Math.round(Math.max(0, srvNow() - t) / 60000); return m < 1 ? 'now' : m < 60 ? m + ' min ago' : m < 1440 ? Math.floor(m / 60) + ' h ' + (m % 60) + ' min ago' : 'over a day ago'; };
let famNavId = null, members = {}, famMarkers = new Map(), famSrc = null, famPoll = null, lastSent = null, famStatus = '';
function famRender() {
  const now = srvNow();
  for (const [id, mk] of famMarkers) if (!members[id] || id === devId) { map.removeLayer(mk); famMarkers.delete(id); }
  const rows = [];
  // One entry per person: a reinstall or a second phone leaves an older record under the same name
  const newest = {};
  for (const [id, m] of Object.entries(members)) {
    if (!m || typeof m.t !== 'number') continue;
    const k = String(m.n || '').trim().toLowerCase();
    if (!newest[k] || members[newest[k]].t < m.t) newest[k] = id;
  }
  const myName = String(fam.name || '').trim().toLowerCase();
  for (const [id, mk] of famMarkers) if (newest[String((members[id] || {}).n || '').trim().toLowerCase()] !== id) { map.removeLayer(mk); famMarkers.delete(id); }
  for (const [id, m] of Object.entries(members)) {
    if (id === devId || !m || typeof m.la !== 'number' || typeof m.lo !== 'number' || typeof m.t !== 'number') continue;
    const key = String(m.n || '').trim().toLowerCase();
    if (newest[key] !== id || (myName && key === myName)) continue;
    if (now - m.t > 3 * 24 * 3600e3) continue;
    const stale = now - m.t > 120e3, stopped = now - m.t > 10 * 60e3, nm = String(m.n || 'Boat').slice(0, 20);
    const label = esc(nm) + (stopped ? ' · stopped sharing ' + ago(m.t) : stale ? ' · ' + ago(m.t) : '');
    const cog = typeof m.c === 'number' && m.s > 0.5 && !stale ? m.c : null;
    let mk = famMarkers.get(id);
    if (!mk) { mk = L.marker([m.la, m.lo], { zIndexOffset: 500 }).bindTooltip('', { permanent: true, direction: 'right', offset: [12, 0], className: 'fam-label' }).addTo(map); famMarkers.set(id, mk); }
    mk.setLatLng([m.la, m.lo]).setIcon(famIcon(cog, stale)).setTooltipContent(label);
    const el = mk.getTooltip().getElement(); if (el) el.classList.toggle('stale', stale);
    const rel = fix ? ` · ${(distM(fix.ll, [m.la, m.lo]) / NM).toFixed(1)} nm ${fmtBrg(bearing(fix.ll, [m.la, m.lo]))}${settings.mag ? '°M' : '°T'}` : '';
    const how = m.p === 'app' ? 'Android app' : m.p === 'ios' ? 'iPhone browser' : m.p ? 'browser' : 'old version';
    const note = !m.v || vNum(m.v) < vNum('1.4.2') ? ' · needs updating to 1.4.2'
      : !stopped ? '' : m.p === 'app' ? ' · SeaChart was closed or stopped on their phone' : ' · SeaChart is not open on their screen';
    rows.push({ t: m.t, html: `<li><div class="nm"><b>${esc(nm)}</b><span>${typeof m.s === 'number' && !stale ? m.s.toFixed(1) + ' kn · ' : ''}${stopped ? '<b class="warn">Stopped sharing</b> · last seen ' : stale ? 'last seen ' : ''}${ago(m.t)}${rel}</span><span>${esc(how)}${esc(note)}</span></div>
      <button data-fact="show" data-id="${esc(id)}">Show</button><button data-fact="wpt" data-id="${esc(id)}">${famNavId === id && wpts.some((w) => w.id === activeId) ? 'Stop' : 'Navigate'}</button></li>` });
  }
  rows.sort((a, b) => b.t - a.t);
  $('famList').innerHTML = rows.length ? rows.map((r) => r.html).join('') : (famBase() ? '<li class="empty">No other boats in this family yet.</li>' : '');
  const others = rows.length;
  $('famState').textContent = !famDb() ? 'Family boats need a database address (see Server below).'
    : !famBase() ? 'Make a family code, or paste the one your family sent you. Everyone must use the same code.'
    : [famStatus || `Code ${fam.code}: ${others} other boat${others === 1 ? '' : 's'}. Updated ${famLastData ? new Date(famLastData).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '…'}.`,
       fam.share ? (famSendInfo || 'Waiting for GPS to send your position…') : 'You are not sharing your position.'].join(' ');
}
document.addEventListener('click', (e) => {
  const b = e.target.closest('button[data-fact]'); if (!b) return;
  const m = members[b.dataset.id]; if (!m) return;
  if (b.dataset.fact === 'show') { follow = false; $('btnFollow').classList.remove('on'); map.setView([m.la, m.lo], Math.max(map.getZoom(), 13)); closeSheet(); }
  if (b.dataset.fact === 'wpt') {   // navigate to where they were last seen
    if (famNavId === b.dataset.id && wpts.some((w) => w.id === activeId)) {
      wpts = wpts.filter((w) => w.id !== activeId); activeId = null; famNavId = null; saveWpts(); renderWpts(); famRender(); toast('Stopped navigating'); return;
    }
    famNavId = b.dataset.id;
    const w = addWpt([m.la, m.lo], String(m.n || 'Boat').slice(0, 30) + ' ' + new Date(m.t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));
    activeId = w.id; saveWpts(); renderWpts(); famRender(); toast('Navigating to ' + w.name + '. Tap the waypoint box at the bottom to stop.', 4000);
  }
});
// Receiving: a live stream (EventSource) for instant updates, plus a plain read every 20 s so the
// list keeps refreshing even when the stream stalls silently (common on phones switching networks).
let famLastData = 0, famLastEvt = 0, famLoading = false;
function famGet(url) {
  if (Http) return Http.request({ method: 'GET', url, responseType: 'json' }).then((r) => {
    if (r.status !== 200) throw r.status; return typeof r.data === 'string' ? JSON.parse(r.data || 'null') : r.data; });
  return fetch(url, { cache: 'no-store' }).then((r) => (r.ok ? r.json() : Promise.reject(r.status)));
}
function famLoad() {
  const base = famBase(); if (!base || famLoading) return;
  famLoading = true;
  famGet(base + '.json')
    .then((d) => { members = d || {}; famLastData = Date.now(); famStatus = ''; famRender(); })
    .catch((e) => { famStatus = navigator.onLine === false ? 'No signal. Will keep trying.' : e === 401 || e === 403 ? 'The family server refused access (check the database rules).' : 'Cannot reach the family server. Will keep trying.'; famRender(); })
    .finally(() => { famLoading = false; });
}
function famStream() {
  if (famSrc) { famSrc.close(); famSrc = null; }
  const base = famBase(); if (!base || !('EventSource' in window)) return;
  famSrc = new EventSource(base + '.json'); famLastEvt = Date.now();
  const apply = (ev, merge) => {
    famLastEvt = Date.now();
    try {
      const { path, data } = JSON.parse(ev.data);
      if (path === '/') members = merge ? Object.assign(members, data) : (data || {});
      else { const id = path.split('/')[1]; if (data == null) delete members[id]; else members[id] = merge ? Object.assign(members[id] || {}, data) : data; }
      famLastData = Date.now(); famStatus = ''; famRender();
    } catch {}
  };
  famSrc.addEventListener('open', () => { famLastEvt = Date.now(); });
  famSrc.addEventListener('keep-alive', () => { famLastEvt = Date.now(); });
  famSrc.addEventListener('put', (e) => apply(e, false));
  famSrc.addEventListener('patch', (e) => apply(e, true));
  famSrc.addEventListener('cancel', () => { famSrc.close(); famSrc = null; });
}
function famConnect() {
  clearInterval(famPoll); famPoll = null; members = {}; famLastData = 0; famStatus = ''; famRender();
  if (!famBase()) { if (famSrc) { famSrc.close(); famSrc = null; } return; }
  famStatus = 'Connecting…'; famRender();
  famStream(); famLoad();
  famPoll = setInterval(() => {
    if (document.hidden && !NATIVE) return;
    famLoad();
    // Firebase sends a keep-alive every 30 s: silence for longer means the stream is dead
    if (!famSrc || famSrc.readyState === 2 || Date.now() - famLastEvt > 75000) famStream();
    famHeartbeat();
  }, 20000);
}

// Sending: on every new fix (at most every 20 s), and as a heartbeat every 20 s even when the phone
// is still (phones send few or no new fixes when not moving, which made boats look frozen).
let famSendInfo = '', clockSkew = 0;
function famSend(f, force) {
  const base = famBase(); if (!base || !fam.share || !f || f.acc > 1000) return;
  const now = Date.now();
  if (!force && lastSent && now - lastSent.t < 20000 && (now - lastSent.t < 5000 || distM(lastSent.ll, f.ll) < 100)) return;
  lastSent = { t: now, ll: f.ll };
  const body = { n: fam.name || 'Boat', la: +f.ll[0].toFixed(5), lo: +f.ll[1].toFixed(5), a: Math.round(f.acc), v: VERSION, p: PLATFORM, t: { '.sv': 'timestamp' } };
  if (f.sog != null) body.s = +f.sog.toFixed(1);
  if (f.cog != null) body.c = Math.round(f.cog);
  const url = `${base}/${devId}.json`;
  const req = Http
    ? Http.request({ method: 'PUT', url, headers: { 'Content-Type': 'application/json' }, data: body, responseType: 'json' })
      .then((r) => ({ ok: r.status === 200, status: r.status, data: typeof r.data === 'string' ? JSON.parse(r.data || 'null') : r.data }))
    : fetch(url, { method: 'PUT', body: JSON.stringify(body) }).then(async (r) => ({ ok: r.ok, status: r.status, data: r.ok ? await r.json() : null }));
  req.then((r) => {
    if (!r.ok) throw r.status;
    if (r.data && typeof r.data.t === 'number') clockSkew = r.data.t - Date.now();   // server time vs this phone's clock
    famSendInfo = 'Your position was sent at ' + new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) + '.';
    famRender();
  }).catch((e) => {
    lastSent = null;
    famSendInfo = e === 401 || e === 403 ? 'Could not send your position: the family server refused it (check the database rules).' : 'Could not send your position (no signal?). Will retry.';
    famRender();
  });
}
function famHeartbeat() {
  if (!fam.share || !famBase()) return;
  // Browsers report no new fix while the phone is still: ask for one so the position stays fresh
  if (!NATIVE && 'geolocation' in navigator && (!fix || Date.now() - fix.t > 60000))
    navigator.geolocation.getCurrentPosition(onFix, () => {}, { enableHighAccuracy: true, maximumAge: 30000, timeout: 20000 });
  if (!fix) return;
  if (Date.now() - fix.t > 10 * 60000) return;            // don't keep re-sending a very old fix
  if (!lastSent || Date.now() - lastSent.t >= 15000) famSend(fix, true);
}
function famFields() {
  $('famName').value = fam.name; $('famCode').value = fam.code; $('famShare').checked = fam.share; $('famDb').value = fam.db;
}
const newCode = () => { const a = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789', r = crypto.getRandomValues(new Uint8Array(12));
  return 'SEA-' + [...r].map((v, i) => a[v % a.length] + (i % 4 === 3 && i < 11 ? '-' : '')).join(''); };
$('famName').onchange = (e) => { fam.name = e.target.value.trim().slice(0, 20); saveFam(); lastSent = null; famSend(fix, true); };
$('famCode').onchange = (e) => { fam.code = e.target.value.trim().toUpperCase().replace(/\s+/g, ''); saveFam(); lastSent = null; famSendInfo = ''; famConnect(); famSend(fix, true); gpsModeChanged(); };
$('famDb').onchange = (e) => { fam.db = e.target.value.trim(); saveFam(); famConnect(); };
$('famShare').onchange = (e) => {
  if (e.target.checked && !famBase()) { e.target.checked = false; return toast('Set a family code first'); }
  fam.share = e.target.checked; saveFam(); lastSent = null; gpsModeChanged();
  if (fam.share) { if (!fam.name) toast('Tip: add your name so family know which boat is you', 4000); if (fix) famSend(fix, true); else startGps(); }
  else if (famBase()) fetch(`${famBase()}/${devId}.json`, { method: 'DELETE' }).catch(() => {});
};
$('famNew').onclick = () => {
  if (fam.code && !confirm('Make a new family code? Family on the old code won\'t see you any more.')) return;
  fam.code = newCode(); saveFam(); famFields(); lastSent = null; famConnect(); famSend(fix, true); toast('New code made. Everyone needs this new code: tap “Invite family” to send it.', 5000);
};
$('famInvite').onclick = () => {
  if (!famBase()) return toast('Make a family code first');
  shareText('Join my boats on SeaChart', `Open this link to see each other's boats on SeaChart. If you use the SeaChart Android app, tap "Open in the Android app" on the page, or type the code in the app's Family tab. Family code: ${fam.code}`, `${appUrl}?join=${encodeURIComponent(fam.code)}`);
};
setInterval(() => { if (Object.keys(members).length) famRender(); }, 30000);   // refresh "last seen" labels
window.addEventListener('online', famConnect);
document.addEventListener('visibilitychange', () => { if (!document.hidden && famBase()) { famLoad(); famStream(); famHeartbeat(); } });

function joinFamily(raw, fromLink) {
  const c = String(raw || '').trim().toUpperCase();
  if (!/^[A-Z0-9-]{10,40}$/.test(c)) return;
  const changed = fam.code !== c;
  fam.code = c; saveFam(); famFields(); lastSent = null; famSendInfo = '';
  if (changed) { famConnect(); gpsModeChanged(); }
  famSend(fix, true);
  if (fromLink && PLATFORM === 'android-web') $('famApp').hidden = false;
  setTimeout(() => { openSheet('family'); toast('Family code added. Add your name and turn on sharing.', 5000); }, 600);
}
// Android app: seachart://join?code=... links (from the web page's "Open in the Android app" button)
if (NATIVE) {
  const fromUrl = (u) => { try { const x = new URL(u); if (x.searchParams.get('code')) joinFamily(x.searchParams.get('code')); else if (x.searchParams.get('join')) joinFamily(x.searchParams.get('join')); } catch {} };
  AppP.addListener('appUrlOpen', (e) => fromUrl(e.url));
  AppP.getLaunchUrl().then((r) => r && r.url && fromUrl(r.url)).catch(() => {});
}
$('famAppLink').onclick = (e) => {
  e.preventDefault();
  location.href = `intent://join?code=${encodeURIComponent(fam.code)}#Intent;scheme=seachart;package=io.github.jagadeeshpinisetty.seachart;end`;
};
$('famCopy').onclick = async () => {
  if (!fam.code) return toast('No family code yet');
  try { await navigator.clipboard.writeText(fam.code); toast('Code copied'); } catch { prompt('Family code:', fam.code); }
};
// Links: ?join=CODE (family invite) and ?mark=lat,lon&n=name&t=time (shared position)
{
  const q = new URLSearchParams(location.search);
  if (q.get('join')) joinFamily(q.get('join'), true);
  const mk = (q.get('mark') || '').split(',').map(Number);
  if (mk.length === 2 && mk.every((v) => isFinite(v)) && Math.abs(mk[0]) <= 90 && Math.abs(mk[1]) <= 180) {
    follow = false; setTimeout(() => showMark(mk[0], mk[1], (q.get('n') || 'Shared position').slice(0, 30), +q.get('t') || 0), 300);
  }
  if (location.search) history.replaceState(null, '', location.pathname);
}
famFields(); famConnect();

/* ---------- disclaimer & start ---------- */
function showDisclaimer() { $('disclaimer').hidden = false; }
$('showDisclaimer').onclick = () => { closeSheet(); showDisclaimer(); };
$('acceptDisclaimer').onclick = () => {
  $('disclaimer').hidden = true; store.set('ack', VERSION); unlockAudio(); startGps(); wake();
};
if (!store.get('ack')) showDisclaimer(); else { startGps(); wake(); }

renderWpts(); drawAnchor(); updatePanel();
if (!NATIVE && 'serviceWorker' in navigator && location.protocol !== 'file:') {
  const hadController = !!navigator.serviceWorker.controller;
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {   // a new version is installed: load it
    if (!hadController || reloaded) return; reloaded = true; store.set('track', track); location.reload();
  });
  navigator.serviceWorker.register('sw.js').then((r) => {
    r.update().catch(() => {});
    document.addEventListener('visibilitychange', () => { if (!document.hidden) r.update().catch(() => {}); });
  }).catch(() => {});
}
if (NATIVE) {
  Notif.createChannel({ id: 'anchor', name: 'Anchor alarm', importance: 5, vibration: true, visibility: 1 }).catch(() => {});
  AppP.addListener('backButton', () => {
    if (!$('disclaimer').hidden) return;
    if (!$('sheet').hidden) closeSheet(); else if (addMode) setAddMode(false); else AppP.minimizeApp();
  });
  // Leaving the app: keep GPS only if something needs it in the background
  AppP.addListener('appStateChange', ({ isActive }) => {
    store.set('track', track);
    if (isActive) { startGps(); famConnect(); }
    else if (!needBackground() && bgId != null) { const id = bgId; bgId = null; BG.removeWatcher({ id }).catch(() => {}); }
  });
  $('ver').textContent = VERSION + ' (Android app)';
}
})();

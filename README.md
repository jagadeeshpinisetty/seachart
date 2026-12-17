# SeaChart

A free sailing chart for your phone, built for Australian waters. Open it in the phone's browser and add it to the home screen to use it like an app.

**Not for primary navigation.** SeaChart uses free community and global data. It is not an official nautical chart. Always carry official AHO charts and keep a proper lookout.

## What it does

- Chart: OpenStreetMap base map, OpenSeaMap seamarks (buoys, beacons, lights), GEBCO depth shading.
- GPS: boat position, speed over ground (knots), course over ground (°T or °M with your variation), 10‑minute course line.
- Waypoints: tap to drop, drag to move, "Go to" for distance, bearing and ETA (from VMG). GPX import and export.
- Track log: records your track, shows distance, exports GPX.
- Anchor watch: swing circle with sound and vibration alarm.
- Offline: saves the chart for the area on screen (up to 4,000 tiles at a time) and keeps tiles you've viewed.
- Night mode, keep‑screen‑awake, position in degrees and decimal minutes.

## Limits

- Phones stop web pages when the screen locks, so keep the screen on (Settings → Keep screen awake) for track recording and anchor watch.
- GEBCO depth is a coarse global grid (about 450 m). It does not show reefs, rocks or shoals.
- The OpenStreetMap tile servers are run by volunteers and ask apps not to bulk download. Saving areas is capped to stay light. For heavy offline use, switch the base map to a paid tile provider or self‑hosted tiles.

## Data credits

© OpenStreetMap contributors (ODbL). Seamarks © OpenSeaMap contributors. GEBCO Compilation Group, GEBCO Grid. Leaflet (BSD‑2).

## Running it

It is a static site with no build step. Serve the folder over HTTPS (GitHub Pages works). Location only works on HTTPS or localhost.

## Tracks

The track you're recording is kept on the phone through app restarts. "Save track" files it in the saved list (stored in the browser's IndexedDB) and starts a fresh one. A track left over from a trip more than 6 hours ago is filed automatically when you start recording again. Every saved track can be shown on the chart, renamed, deleted or exported as GPX.

## Family boats and sharing

- **Send my position** shares your position, speed and course as a message with a Google Maps link and a SeaChart link that drops a marker.
- **Family boats** shows the live positions of everyone using the same family code. It uses a Firebase Realtime Database (free Spark plan) through its REST API. Set `FAMILY_DB` in `app.js` or paste the address under Family → Server. Database rules:

```json
{
  "rules": {
    "groups": {
      "$g": {
        ".read": "$g.length >= 12",
        "m": {
          "$d": {
            ".write": "$g.length >= 12",
            ".validate": "newData.hasChildren(['la','lo','t']) && newData.child('la').isNumber() && newData.child('lo').isNumber()"
          }
        }
      }
    }
  }
}
```

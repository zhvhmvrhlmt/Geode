# ◆ GEODE

**Your filesystem, spatialized.** Pilot a little glowing dart through space where every
folder is a hollow geodesic sphere with a glowing aperture. Fly through the
opening and the geode balloons around you: bigger on the inside, containing
its own suns, orbiting sub-geodes, and rings of file cards.

## Run

Two ways to fly:

**Full mode (local server):**

```bash
python3 server.py          # opens http://127.0.0.1:4747 in your browser
```

Whole disk, open-in-app, reveal-in-Finder, `?start=/deep/links`. Python 3
stdlib only; three.js is vendored in `web/vendor`. Localhost only.

**Browser-only mode (GitHub Pages):** open the hosted page in Chrome or
Edge and click GRANT A FOLDER — the File System Access API lets you explore
any folders you grant, fully client-side. Nothing is uploaded; there is no
backend. Previews and music reactivity all work; open-in-app / reveal
don't (no OS on the other side of a web page).

## Fly

| input | action |
|---|---|
| MOUSE | steer |
| W / S | thrust forward / back |
| A / D | strafe |
| SPACE / C | lift / sink |
| Q / E | roll |
| SHIFT | booster (heat-limited) |
| CLICK / F | autopilot to target · open file |
| R | reveal target in Finder |
| BACKSPACE | eject up one level |
| H | toggle hidden files |
| M | mute |
| L | invaders mode — the files fight back |

Fly into a geode's glowing ring to enter it. Fly out the exit aperture (the
pulsing ring, marked EXIT on your HUD) to go back up. Files open in their
default app when you board them. Sealed red geodes are permission-denied.

## When the files fight back

Press **L** inside any folder. The lights go neon, a four-note bass line
starts marching, and every file in the room becomes a Space Invaders
phalanx — a sphere of enemies that side-steps around you in chunky
synchronized beats and contracts inward, faster as their numbers thin.
Hold click for twin hitscan lasers; files die in one hit and explode in
their filetype's color, folders take three and crack open. Divers
telegraph with a siren before they charge. Grazing a bolt pays points,
chained kills climb a pentatonic ladder, **O** cycles
CHILL / NORMAL / NIGHTMARE.

No files are harmed — it's a costume over the live scene. Press **L**
again and everything glides back to exactly where it was.

## How it works

- `server.py` — zero-dependency Python stdlib server: static files +
  `/api/list`, `/api/roots`, `/api/open`, `/api/reveal`.
- `web/js/spheres.js` — one unit icosahedron (detail 2) with the faces/edges
  inside a 26° cone removed = the aperture. Every folder is that geometry
  scaled; the hole stays proportional.
- `web/js/world.js` — the non-euclidean trick: entering scales the geode up
  around its aperture point by `K = R_INT / r` until the sphere you entered
  *is* the room, then the scene swaps to the real interior with the ship at
  the matching coordinates.
- `web/js/icons3d.js` — files are real 3D objects: [Bootstrap Icons](https://icons.getbootstrap.com)
  (MIT) SVGs extruded with a bevel, colored by filetype, gently tumbling.
- Labels, glows: canvas-drawn at boot. Audio: all WebAudio oscillators.

#!/usr/bin/env python3
"""The tutorial stage はじまりの野 (tutorial_1), an original layout.

Run from the repo root:  python3 -I tools/mapgen/tutorial.py

200 m square, rotate180 (team A west, B east), the war map builder (warlib) at
design scale 1.

  - the field (6 m) between the bases (A x 24, B x 176, z 100): chapter 3,
    chapter 4 and the final fight; crystal c1 by A's base (c2 by B's), c3 in
    the middle;
  - the upland north of z 66, 1 m above the field: its south edge is a steep
    1 m bank (chapter 1's auto hop); a gentle ramp near its east end;
  - a plateau on the upland (+5.5 m, cliffs) with one ramp up its west side;
  - a ravine across the upland (x 93..103, 4.5 m deep, steep walls) with a
    railed stone bridge at z 30 and a ramp out of its south mouth;
  - the practice yard east of the bridge (chapter 2).

Besides the usual files it writes maps/tutorial_1/tutorial.json: the named
points of the tutorial director (server/tutorial.go), [x, z] in metres. The
master entry is enabled: false (never a room's battlefield) and
tutorial: true (a match server on it runs the tutorial).
"""
import json
import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import warlib  # noqa: E402
from warlib import WarMap, box, circle, ellipse, wobble  # noqa: E402
import numpy as np  # noqa: E402

S = 200.0
LOW, BANK, TOP, BED = 6.0, 7.0, 12.5, 2.5


class TutorialMap(WarMap):
    def upsert_master(self):
        m = json.loads(open(os.path.join(warlib.ROOT, "data", "master.json"), encoding="utf-8").read())
        b = self.bases
        entry = {"id": self.id, "terrain_id": self.id, "name": self.name, "mode_id": self.mode_id,
                 "size_m": int(self.S), "description": self.description,
                 "bases": [{"team": "A", "x_m": float(b["A"][0]), "z_m": float(b["A"][1])},
                           {"team": "B", "x_m": float(b["B"][0]), "z_m": float(b["B"][1])}],
                 "crystals": self.crystals, "enabled": False, "tutorial": True, "geometry_status": "generated"}
        for k, v in enumerate(m["maps"]):
            if v["id"] == self.id:
                m["maps"][k] = entry
                break
        else:
            m["maps"].append(entry)
        text = json.dumps(m, indent=2, ensure_ascii=False)
        # master.json keeps its family counters one pair a line
        text = re.sub(r'\{\n\s+"family": ("[a-z]+"),\n\s+"beats": ("[a-z]+")\n\s+\}', r'{ "family": \1, "beats": \2 }', text)
        with open(os.path.join(warlib.ROOT, "data", "master.json"), "w", encoding="utf-8") as f:
            f.write(text)


m = TutorialMap("tutorial_1", "はじまりの野", "war_5", S, "チュートリアルの野。低い段、台地と坂、谷と橋、練習場",
                look={"theme": "meadow", "bands": {"bank": [3.0, 5.0], "low": [5.0, 7.0], "mid": [9.0, 12.0], "high": [12.0, 16.0]},
                      "palette": {"low": "#6f9a52", "mid": "#86a35c", "high": "#b4ad80", "fog": "#d4e2ea", "sky": "#b9d3e6",
                                  "sun": "#fff1d6"}})
m.dress_opts = None  # no field dressing: the course stays clear

m.fill(lambda X, Z: np.full(X.shape, LOW))
m.noise(0.15, 14.0, 0.7)

# ---- the upland: a steep 1 m bank along its south edge (z 66)
m.rise(box(92, 34, 62, 32), BANK, 8.0)
m.ramp([(140, 76), (140, 60)], 10, [LOW, BANK], ext=1.0, pave="lane")          # the gentle way up (east)

# ---- the plateau and its ramp (west side, climbing north)
m.rise(wobble(box(70, 26, 13, 11, r=3), 0.6, 6, 0.4), TOP, 4.0)
m.ramp([(40, 42), (61, 30)], 6, [BANK, TOP + 0.05], ext=1.5, pave="lane")

m.closing(1.5)

# ---- the ravine: steep walls, a ramp out of its south mouth to the field
m.sink(box(98, 30, 5, 37), BED, 6.0)
m.ramp([(98, 50), (98, 82)], 7, [BED, LOW], ext=1.0)

# ---- the bases
m.base(24.0, 100.0)
m.level(circle(24, 100, 13), LOW, 5.0)
m.pave(circle(24, 100, 8), "flags")
m.pave(box(70, 100, 34, 2.5), "lane")    # a lane from the base toward the middle
m.build()

# ---- props: the bridge over the ravine, boulders, a few trees
top = m.bridge(91.0, 27.0, 105.0, 33.0, top=BANK + 0.12)
for (x, z, w, d, h) in ((36, 46, 2.5, 2.5, 1.8), (128, 14, 3, 2.5, 2.2), (60, 80, 2.5, 3, 1.6), (150, 40, 3, 3, 2.0)):
    m.rock(x, z, w, d, h)
keep = [(24, 100, 20), (100, 100, 18), (46, 84, 8), (46, 58, 8), (70, 26, 18), (98, 30, 14), (124, 30, 22),
        (90, 108, 26), (120, 84, 14), (44, 112, 10), (62, 88, 10), (36, 124, 8), (48, 38, 10), (140, 68, 10), (106, 105, 10)]
m.scatter("tree", 10, 1.0, 6.5, 9, lambda x, z, g: abs(g - LOW) < 0.4 or abs(g - BANK) < 0.4, spacing=10.0, keep=keep)

m.crystal("c1", 36.0, 124.0, 120, pair="c2")
m.crystal("c3", 100.0, 100.0, 94)
m.done()

# ---- the tutorial director's points (team A's side; [x, z] m)
points = {
    "start": [34, 96],
    "move": [46, 84],
    "hop": [46, 58],
    "plateau": [70, 26],
    "bridge": [112, 30],
    # chapter 2: the practice yard
    "yard": [112, 30],
    "dummies": [[124, 24], [126, 36]],
    "caster": [130, 44],
    # chapter 3: the field
    "field": [74, 108],
    "guardian": [84, 108],
    "behind": [80, 108],
    "archer": [104, 108],
    "barrager": [110, 122],
    "marked": [[106, 98], [108, 105], [106, 112]],
    "front": [124, 80],
    "front_allies": [[120, 80], [121, 86]],
    "front_enemies": [[130, 78], [131, 84]],
    # chapter 4: back at the base
    "home": [36, 104],
    "scout": [56, 106],
    "vein": [36, 124],
    "tower": [46, 112],
    "ride": [70, 86],
    "summon": [26, 100],
    # chapter 5
    "final": [34, 100],
}
with open(os.path.join(warlib.ROOT, "maps", m.id, "tutorial.json"), "w", encoding="utf-8") as f:
    json.dump({"id": m.id, "points": points}, f, separators=(",", ":"))
    f.write("\n")

# the course must stay walkable: report the heights at its points
for k in ("start", "move", "hop", "plateau", "bridge", "field", "home", "tower", "ride"):
    x, z = points[k]
    print(f"  {k:8s} ({x:5.1f}, {z:5.1f}) ground {float(m.height_at(x, z)):.2f}")
print(f"  bridge deck {top:.2f}")

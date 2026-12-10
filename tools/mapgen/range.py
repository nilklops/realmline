#!/usr/bin/env python3
"""The practice range ためしの原 (range_1), an original layout.

Run from the repo root:  python3 -I tools/mapgen/range.py

200 m square, rotate180 (team A west, B east; B's half is the mirror and is
never visited), the war map builder (warlib) at design scale 1.

  - a flat meadow (6 m) east of our base (x 24, z 100): the dummies;
  - a raised platform (+4.5 m, cliff edges) north-west of the start with one
    ramp: shoot down at the group;
  - a trench (3.5 m deep) across the field at x 80..86 with a railed bridge
    at z 100; the far dummy stands beyond it, 55 m from the start.

Besides the usual files it writes maps/range_1/range.json: the start and the
dummies of the range director (server/practicerange.go), [x, z] in metres.
The master entry is enabled: false (never a room's
battlefield) and range: true (a match server on it runs the range).
"""
import json
import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import warlib  # noqa: E402
from warlib import WarMap, box, circle, wobble  # noqa: E402
import numpy as np  # noqa: E402

S = 200.0
LOW, TOP, BED = 6.0, 10.5, 2.5


class RangeMap(WarMap):
    def upsert_master(self):
        m = json.loads(open(os.path.join(warlib.ROOT, "data", "master.json"), encoding="utf-8").read())
        b = self.bases
        entry = {"id": self.id, "terrain_id": self.id, "name": self.name, "mode_id": self.mode_id,
                 "size_m": int(self.S), "description": self.description,
                 "bases": [{"team": "A", "x_m": float(b["A"][0]), "z_m": float(b["A"][1])},
                           {"team": "B", "x_m": float(b["B"][0]), "z_m": float(b["B"][1])}],
                 "crystals": self.crystals, "enabled": False, "range": True, "geometry_status": "generated"}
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


m = RangeMap("range_1", "ためしの原", "war_5", S, "練習場。平らな原にカカシ、高台と坂、堀と橋",
             look={"theme": "meadow", "bands": {"bank": [2.0, 4.0], "low": [4.0, 7.0], "mid": [7.0, 9.5], "high": [9.5, 13.0]},
                   "palette": {"low": "#78a257", "mid": "#8fa860", "high": "#b9b088", "fog": "#d8e5ec", "sky": "#bcd6e8",
                               "sun": "#fff3da"}})
m.dress_opts = None  # no field dressing: the lines of fire stay clear

m.fill(lambda X, Z: np.full(X.shape, LOW))
m.noise(0.08, 16.0, 0.3)

# ---- the platform (north-west of the start) and its ramp up from the south
m.rise(wobble(box(44, 70, 9, 7, r=2), 0.4, 6, 0.2), TOP, 3.0)
m.ramp([(30, 88), (36, 74)], 5, [LOW, TOP + 0.05], ext=1.0, pave="lane")
m.closing(1.2)

# ---- the trench across the field (x 80..86), a bridge at z 100
m.sink(box(83, 100, 3, 40), BED, 3.0)
m.ramp([(83, 120), (83, 146)], 5, [BED, LOW], ext=1.0)   # nobody is trapped in it: a ramp out of its south end

# ---- the base: our spawn
m.base(24.0, 100.0)
m.level(circle(24, 100, 12), LOW, 5.0)
m.pave(circle(24, 100, 7), "flags")
m.pave(box(56, 100, 22, 1.5), "lane")   # the firing lane toward the far dummy
m.build()

top = m.bridge(78.0, 97.0, 88.0, 103.0, top=LOW + 0.12)
for (x, z, w, d, h) in ((20, 60, 2.5, 2.5, 1.6), (60, 150, 3, 2.5, 2.0), (110, 60, 3, 3, 1.8)):
    m.rock(x, z, w, d, h)
keep = [(24, 100, 18), (60, 105, 40), (44, 70, 14), (83, 100, 10), (92, 100, 10), (32, 82, 8)]
m.scatter("tree", 8, 1.0, 6.5, 11, lambda x, z, g: abs(g - LOW) < 0.3, spacing=12.0, keep=keep)

# the war needs a vein pair; they sit far from the range (the range has no economy)
m.crystal("c1", 20.0, 180.0, 60, pair="c2")
m.done()

# ---- the range director's start and dummies (team A's side; [x, z] m)
start = [36, 100]
dummies = [
    {"name": "一本カカシ", "kind": "stand", "at": [50, 96], "face": start},
]
gx, gz = 62.0, 107.4
for r in range(2):
    for c in range(5):
        dummies.append({"name": "群れのカカシ", "kind": "stand", "group": "group",
                        "at": [round(gx + r * 1.3, 2), round(gz + (c - 2) * 1.3, 2)], "face": start})
dummies += [
    {"name": "歩きカカシ", "kind": "walk", "at": [66, 116], "to": [66, 134], "speed": 2.4, "face": start},
    {"name": "盾カカシ", "kind": "brace", "at": [54, 82], "face": start},
    {"name": "遠カカシ", "kind": "stand", "at": [91, 100], "face": start},
]
with open(os.path.join(warlib.ROOT, "maps", m.id, "range.json"), "w", encoding="utf-8") as f:
    json.dump({"id": m.id, "start": start, "dummies": dummies}, f, separators=(",", ":"), ensure_ascii=False)
    f.write("\n")

for k, (x, z) in (("start", start), ("platform", (44, 70)), ("group", (gx, gz)), ("far", (91, 100)), ("trench", (83, 110))):
    print(f"  {k:8s} ({x:5.1f}, {z:5.1f}) ground {float(m.height_at(x, z)):.2f}")
print(f"  bridge deck {top:.2f}")

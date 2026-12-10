#!/usr/bin/env python3
"""5v5 battlefield 白樺の谷底 (shirakaba_5) for 白樺谷, an original layout.

Run from the repo root:  python3 -I tools/mapgen/war_shirakaba.py

250 m square, rotate180 (team A west, B east). A deep valley runs north to
south through the middle between two birch-wooded shoulders:
  - team A's shoulder (+18 m) with the base; a terrace bench (+12 m) half
    way down the valley wall, then a cliff to the valley floor (+6 m);
  - ways down: a grand stair (south-west of the lake), a switchback path
    (north) from the shoulder to the bench and on to the floor;
  - two rock spurs reach into the valley in the north (and, rotated, the
    south) and leave a gorge spanned by a high bridge, deck 12 m over the
    stream, shoulder to shoulder;
  - a stream along the floor into the lake in the centre; crystal c3 on a
    birch knoll island reached by two causeways;
  - birch woods on the shoulders and the bench; crystal c1 on the shoulder.
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from warlib import WarMap, box, circle, ellipse, path, wobble  # noqa: E402
import numpy as np  # noqa: E402

S = 250.0
m = WarMap("shirakaba_5", "白樺の谷底", "war_5", S, "白樺の肩から谷底の湖へ。北と南に高橋、中洲の白樺",
           look={"theme": "birch", "bands": {"bank": [4.0, 5.8], "low": [5.8, 7.5], "mid": [10.0, 14.0], "high": [17.0, 24.0]},
                 "palette": {"low": "#6b9a52", "mid": "#8fae5e", "high": "#a7b37a", "fog": "#d6e2ea", "sky": "#bcd6ec",
                             "water": "#4a90b0"}})

SH, BENCH, FLOOR, WATER = 18.0, 12.0, 6.0, 3.5


def stream_x(z):
    return 125.0 + 5.0 * np.sin(2 * np.pi * (z + 20.0) / 140.0)


m.fill(lambda X, Z: np.full(X.shape, SH))
m.noise(0.9, 17.0, 0.6)
m.noise(0.4, 6.0, 1.3)
# the valley: the bench level, then the floor (both walls from one shape: centred on x = 125)
valley_mid = wobble(lambda X, Z: np.abs(X - 125.0) - 34.0, 2.5, 9, 0.4)
valley_floor = wobble(lambda X, Z: np.abs(X - 125.0) - 21.0, 2.0, 7, 1.7)
m.sink(valley_mid, BENCH, 2.6, sym=False)
m.sink(valley_floor, FLOOR, 2.8, sym=False)

# ---- the gorge spurs (north; rotated to the south) at shoulder height
m.rise(wobble(box(104, 46, 13, 9, r=4), 1.0, 5, 0.3), SH, 2.8)
m.rise(wobble(box(146, 46, 13, 9, r=4), 1.0, 5, 2.3), SH, 2.8)

# knolls and a rock shelf on the shoulder
for (x, z, h, sg) in ((42, 58, 4.0, 11), (58, 196, 3.5, 10), (18, 28, 5.0, 10), (70, 128, 2.2, 7)):
    m.hill(x, z, h, sg)
m.rise(wobble(ellipse(50, 160, 9, 6, 30), 1.0, 4, 0.7), SH + 3.5, 2.6)
m.ramp([(39, 166), (46, 168)], 4, [SH + 0.2, SH + 3.5], ext=1)

# ---- the base
m.base(30.0, 125.0)
m.level(circle(30, 125, 16), SH, 6.0)
m.pave(circle(30, 125, 11), "flags")

# ---- the ways down (team A's side)
m.ramp([(78, 152), (103, 152)], 10, [SH, FLOOR + 0.2], stairs=True, pave="flags", ext=2)     # grand stair to the floor
m.ramp([(80, 92), (88, 78)], 6, [SH, BENCH + 0.1], ext=1.5, pave="lane")                      # shoulder -> bench (north)
m.ramp([(93, 70), (99, 88), (106, 98)], 6, [BENCH, BENCH - 2.5, FLOOR + 0.1], ext=1.5, pave="lane")   # bench -> floor
m.ramp([(85, 188), (93, 200)], 6, [SH, BENCH + 0.1], ext=1.5, pave="lane")                    # shoulder -> bench (south)

# ---- the lake, its island and the causeways
m.pool(wobble(ellipse(125, 125, 22, 15, 0), 1.5, 6, 0.9), WATER, 5.0, sym=False)
m.rise(wobble(circle(125, 125, 8.5), 0.8, 3, 0.2), FLOOR + 2.0, 1.4, sym=False, dome=0.6, dome_r=5)
m.ramp([(99, 125), (117, 125)], 5, [FLOOR, FLOOR + 2.0], ext=1, pave="lane")

# ---- the stream (both ends into the lake) and the rim
zs = np.linspace(-10, S + 10, 50)
m.closing(2.5)
m.river([(float(stream_x(z)), float(z)) for z in zs], WATER, 2.6, 4.5, sym=False)
m.rim(10, 8, 4, noise_amp=2.5)
m.build()

# ---- props
m.bridge(113.0, 43.5, 137.0, 48.5)
for (x, z, w, d, h) in ((58, 60, 3.5, 3, 2.4), (96, 112, 3, 3, 2.0), (112, 150, 3, 3.5, 2.2), (70, 205, 3, 3, 2.6),
                        (100, 30, 3, 3, 2.0)):
    m.rock(x, z, w, d, h)
keep = [(30, 125, 20), (125, 125, 6), (60, 100, 6), (90, 152, 8), (125, 46, 14)]
m.scatter("birch", 46, 0.6, 9.0, 11, lambda x, z, g: g > BENCH - 0.6 and x < 112, spacing=5.0, keep=keep)
m.scatter("birch", 6, 0.6, 8.0, 12, lambda x, z, g: abs(g - FLOOR) < 0.8 and abs(z - 125) > 25, spacing=6.0, keep=keep)
m.solid("birch", 121.0, 121.0, 0.6, 0.6, 8.5)

m.crystal("c1", 62.0, 100.0, 120, pair="c2")
m.crystal("c3", 125.0, 125.0, 94)
m.done()

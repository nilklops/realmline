"""Battlefield dressing (M11) for the war maps: groves, rock clusters, ruins,
hamlets, shrines, stone rings, reed beds and the like *inside* the
battlefield, as real obstacles, plus the plots where the client draws low
walk-through decor (flowers, rubble, old paving, mushrooms, leaf litter).

Used by warlib.WarMap.done() (every map with a look.theme) and by
twin_river.py. Everything is placed on team A's half and turned 180° for
team B, so the map stays exactly rotate180-symmetric.

Obstacles are props of kind "scenery": a static box (the sim's collision,
the navmesh hole, the masks' blocked cells) sized from the model's
body-height footprint (scenery_feet.json, written by the client's
scenerymodels.test.ts), with the model, look, variant, quarter turn, scale
and anchor the client draws at the box:

  {"kind": "scenery", "min": [...], "max": [...], "model": "oak",
   "look": "autumn", "variant": 1, "turn": 3, "scale": 1.04,
   "at": [x, y, z]}

Where nothing goes (keep-outs):
  - the routes: shortest walking paths (8-connected, the step/slope rule)
    between the bases and every crystal node and between the nodes, and
    the bots' army lanes (centre and ±0.3·S side lanes), widened by the
    mode's lane half-width;
  - paved ground (ground.png lanes, flags, streets), stairs and ramps (any
    slope over 12°), bridges and decks, water and its banks;
  - round the crystal nodes and the bases (spawn included);
  - narrow ground (under 2.5 m from unplayable ground), so no passage closes.

After placing, the masks are rebuilt (reachability BFS: no trap cells);
a cluster that cut off playable ground beyond its own footprint is taken
out again. Decor plots (meta.json "decor", row runs like territoryExtra) are
playable cells round the clusters and a few standalone patches, never on a
route, paved cell, spawn, node or base surround, water or deck; they are
made unbuildable, so no building ever stands on decor.
"""
import json
import math
import os
import zlib

import numpy as np
from scipy import ndimage
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import dijkstra

HERE = os.path.dirname(os.path.abspath(__file__))
with open(os.path.join(HERE, "scenery_feet.json"), encoding="utf-8") as f:
    FEET = json.load(f)

TREES = {"pine", "oak", "birch", "deadtree", "cypress", "olive", "blossom"}

# per mode: lane half-width, crystal and base keep-outs (obstacles), cluster spacing (m)
MODE = {
    "war_5": dict(lane=6.0, obj=15.0, base=26.0, space=15.0, ramp=2.0),
    "war_15": dict(lane=9.0, obj=17.0, base=30.0, space=17.0, ramp=3.0),
    "war_30": dict(lane=12.0, obj=19.0, base=34.0, space=19.0, ramp=4.0),
    "war_50": dict(lane=13.0, obj=21.0, base=38.0, space=20.0, ramp=5.0),
    "war_100": dict(lane=15.0, obj=23.0, base=44.0, space=21.0, ramp=6.0),
}
NARROW = 2.0        # obstacles keep this far from unplayable ground (no passage closes)
GENTLE_DEG = 12.0   # obstacles stand on ground flatter than this (not on ramps, stairs, hillsides)
PAVE_PAD = 4.0      # from paved ground
WATER_PAD = 3.0     # from water (reed beds and boats may stand closer)
PROP_PAD = 4.0      # from the map's own props (bridges, walls, towers, rocks, trees)
GAP_IN = 0.5        # between the boxes of one cluster
GAP_OUT = 5.0       # between clusters
SKIRT = 3.5         # decor plots: this far round a cluster's boxes
DECOR_OBJ = 11.0    # decor keeps this far from a crystal node
DECOR_BASE = 22.0   # and from a base


def rot(a):
    return a[::-1, ::-1]


def hsh(*v):
    """deterministic [0, 1) from ints/floats"""
    return (zlib.crc32(repr(v).encode()) & 0xFFFFFFFF) / 4294967296.0


# ---------------------------------------------------------------- recipes
# A recipe returns items (model, look, dx, dz, turn) round the cluster centre;
# rng is a numpy Generator. Positions are tried in order; items that do not
# fit are dropped (a cluster keeps at least `need` of them).

def poisson(rng, n, R, spacing, tries=30):
    pts = []
    for _ in range(n * tries):
        if len(pts) >= n:
            break
        a, d = rng.uniform(0, 2 * math.pi), R * math.sqrt(rng.uniform(0, 1))
        p = (d * math.cos(a), d * math.sin(a))
        if all((p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2 >= spacing ** 2 for q in pts):
            pts.append(p)
    return pts


def pick(rng, table):
    w = np.array([t[-1] for t in table], float)
    return table[int(rng.choice(len(table), p=w / w.sum()))]


def r_grove(trees, n, R, under=(), under_n=(0, 0), spacing=2.8):
    def f(rng):
        out = []
        for (x, z) in poisson(rng, int(rng.integers(n[0], n[1] + 1)), R, spacing):
            k, look, _ = pick(rng, trees)
            out.append((k, look, x, z, int(rng.integers(4))))
        if under:
            for (x, z) in poisson(rng, int(rng.integers(under_n[0], under_n[1] + 1)), R + 1.5, 2.2):
                k, look, _ = pick(rng, under)
                out.append((k, look, x, z, int(rng.integers(4))))
        return out
    return f


def r_ruin(look, wall_look=None, extra=()):
    """broken walls round a small rectangle (gaps to walk in), columns at corners, a fallen block"""
    wl = wall_look or look

    def f(rng):
        W, D = rng.uniform(4.0, 6.0), rng.uniform(3.5, 5.0)
        out = []
        sides = [(0, -D, 0), (0, D, 0), (-W, 0, 1), (W, 0, 1)]
        keep = rng.permutation(4)[:int(rng.integers(2, 4))]
        for s in keep:
            x, z, t = sides[s]
            out.append(("ruinwall", wl, x, z, t + 2 * int(rng.integers(2))))
        for (x, z) in ((-W, -D), (W, D), (W, -D), (-W, D))[:int(rng.integers(1, 3))]:
            out.append(("column", look, x, z, int(rng.integers(4))))
        for k, lk, w in extra:
            if rng.uniform() < w:
                a = rng.uniform(0, 2 * math.pi)
                out.append((k, lk, (W + 3) * math.cos(a), (D + 3) * math.sin(a), int(rng.integers(4))))
        return out
    return f


def r_hamlet(hut, look, fence=True, light=None, pile=True):
    def f(rng):
        t = int(rng.integers(4))
        out = [(hut, look, 0.0, 0.0, t)]
        if fence:
            # fence runs along two sides of a yard in front of the hut, with a gap
            d = 5.2
            if rng.uniform() < 0.5:
                out.append(("fence", look, -2.4, d, 0))
                out.append(("fence", look, d, -1.0, 1))
            else:
                out.append(("fence", look, 2.4, -d, 0))
                out.append(("fence", look, -d, 1.0, 1))
        if light:
            k, lk = light
            out.append((k, lk, 3.6 * (1 if rng.uniform() < 0.5 else -1), 3.6, 0))
        if pile:
            out.append(("log", "plain" if look in ("snow", "desert") else look, -3.8, -3.6, int(rng.integers(2)) * 2 + 1))
        return out
    return f


def r_shrine(look, lantern_look):
    def f(rng):
        t = int(rng.integers(4))
        out = [("shrine", look, 0.0, 0.0, t)]
        # lanterns either side of its front (the shrine's long axis is x at turn 0)
        for s in (-1, 1):
            if t % 2 == 0:
                out.append(("lantern", lantern_look, s * 3.4, 2.6 * (1 if t == 0 else -1), 0))
            else:
                out.append(("lantern", lantern_look, 2.6 * (1 if t == 3 else -1), s * 3.4, 0))
        if rng.uniform() < 0.5:
            out.append(("banner", look, -4.5, -2.5, int(rng.integers(4))))
        return out
    return f


def r_ring(look, centre=None):
    def f(rng):
        n, R = int(rng.integers(5, 8)), rng.uniform(5.0, 6.5)
        a0 = rng.uniform(0, 2 * math.pi)
        out = []
        for k in range(n):
            a = a0 + 2 * math.pi * k / n
            # the stone's long side (x at turn 0) along the ring
            t = 0 if abs(math.sin(a)) > 0.707 else 1
            out.append(("menhir", look, R * math.cos(a), R * math.sin(a), t + 2 * int(rng.integers(2))))
        if centre:
            out.append((centre[0], centre[1], 0.0, 0.0, int(rng.integers(4))))
        return out
    return f


def r_orchard(kind, look, rows=(2, 3), cols=(2, 4), sp=5.5, under=None):
    def f(rng):
        nr, nc = int(rng.integers(rows[0], rows[1] + 1)), int(rng.integers(cols[0], cols[1] + 1))
        swap = rng.uniform() < 0.5
        out = []
        for a in range(nr):
            for b in range(nc):
                x, z = (b - (nc - 1) / 2) * sp, (a - (nr - 1) / 2) * sp
                if swap:
                    x, z = z, x
                if rng.uniform() < 0.12:
                    continue  # a gap in the rows
                out.append((kind, look, x + rng.uniform(-0.4, 0.4), z + rng.uniform(-0.4, 0.4), int(rng.integers(4))))
        if under:
            out.append((under[0], under[1], rng.uniform(-3, 3), rng.uniform(-3, 3), int(rng.integers(4))))
        return out
    return f


def r_row(kind, look, n=(3, 5), sp=3.2):
    def f(rng):
        k = int(rng.integers(n[0], n[1] + 1))
        a = rng.choice([0.0, math.pi / 2, math.pi / 4, 3 * math.pi / 4])
        return [(kind, look, (i - (k - 1) / 2) * sp * math.cos(a), (i - (k - 1) / 2) * sp * math.sin(a), int(rng.integers(4))) for i in range(k)]
    return f


def r_lone(kind, look, under=()):
    def f(rng):
        out = [(kind, look, 0.0, 0.0, int(rng.integers(4)))]
        for k, lk, w in under:
            if rng.uniform() < w:
                a = rng.uniform(0, 2 * math.pi)
                out.append((k, lk, 2.8 * math.cos(a), 2.8 * math.sin(a), int(rng.integers(4))))
        return out
    return f


def r_pile(look):
    def f(rng):
        t = int(rng.integers(2))
        out = [("log", look, 0.0, 0.0, t), ("log", look, 1.4 * (t == 1), 1.4 * (t == 0), t)]
        out.append(("log", look, -2.5, 2.5, 0))  # the stump variant shows when the hash picks it
        return out
    return f


# per theme: (recipe, weight, wet) — wet recipes only go within 8 m of water
W = True
RECIPES = {
    "meadow": [
        (r_grove([("oak", "plain", 5), ("pine", "plain", 2)], (5, 10), 8.5, [("bush", "plain", 3), ("boulder", "plain", 1)], (1, 3)), 5, False),
        (r_grove([("pine", "plain", 1)], (5, 8), 6.5), 2, False),
        (r_hamlet("hut", "plain", light=("banner", "plain")), 1.2, False),
        (r_grove([("boulder", "plain", 1)], (3, 7), 5.2, spacing=3.2), 1.5, False),
        (r_lone("oak", "plain", [("bush", "plain", 0.6), ("log", "plain", 0.3)]), 1.5, False),
        (r_pile("plain"), 0.6, False),
        (r_grove([("reeds", "plain", 1)], (5, 8), 3.9, spacing=2.0), 3, W),
    ],
    "birch": [
        (r_grove([("birch", "plain", 6), ("birch", "autumn", 1), ("pine", "plain", 1)], (6, 14), 8.5, [("bush", "autumn", 2), ("boulder", "plain", 1)], (1, 3), spacing=2.4), 6, False),
        (r_grove([("boulder", "plain", 3), ("cairn", "plain", 1)], (3, 7), 5.2, spacing=3.0), 2, False),
        (r_pile("plain"), 1, False),
        (r_grove([("pine", "plain", 1)], (5, 8), 6.5), 1.5, False),
        (r_grove([("reeds", "plain", 1)], (5, 8), 3.9, spacing=2.0), 2, W),
    ],
    "marsh": [
        (r_grove([("deadtree", "plain", 1)], (3, 7), 6.5, [("log", "plain", 1), ("bush", "plain", 1)], (1, 2), spacing=3.0), 4, False),
        (r_grove([("reeds", "plain", 1)], (6, 12), 5.2, [("deadtree", "plain", 1)], (0, 1), spacing=2.0), 5, W),
        (r_grove([("reeds", "plain", 1)], (5, 8), 4.5, spacing=2.0), 1.5, False),
        (r_hamlet("stilthut", "plain", fence=False, light=("lantern", "dusk")), 1.0, False),
        (r_grove([("oak", "plain", 2), ("bush", "plain", 1)], (3, 7), 6.5), 1.5, False),
        (r_pile("plain"), 1, False),
    ],
    "redrock": [
        (r_grove([("hoodoo", "desert", 1)], (3, 7), 6.5, [("boulder", "desert", 2), ("cactus", "desert", 1)], (1, 3), spacing=3.4), 4, False),
        (r_grove([("boulder", "desert", 3), ("cactus", "desert", 1)], (5, 8), 5.9, spacing=3.0), 3, False),
        (r_grove([("cactus", "desert", 1)], (5, 8), 5.2, [("bush", "desert", 1)], (1, 2), spacing=2.2), 2, False),
        (r_lone("deadtree", "plain", [("cairn", "desert", 0.5), ("boulder", "desert", 0.5)]), 1, False),
        (r_grove([("reeds", "plain", 1)], (3, 7), 3.9, spacing=2.0), 1, W),
    ],
    "terraces": [
        (r_orchard("olive", "plain"), 3, False),
        (r_row("cypress", "plain"), 2.5, False),
        (r_ruin("plain", extra=[("boulder", "desert", 0.5), ("cypress", "plain", 0.5)]), 2, False),
        (r_hamlet("hut", "desert", light=("banner", "desert")), 1, False),
        (r_grove([("boulder", "desert", 2), ("bush", "desert", 1)], (3, 7), 5.2, spacing=3.0), 1, False),
        (r_grove([("reeds", "plain", 1)], (3, 7), 3.9, spacing=2.0), 1, W),
    ],
    "volcanic": [
        (r_grove([("basalt", "plain", 1)], (5, 8), 5.9, [("boulder", "charred", 1)], (0, 2), spacing=3.4), 4, False),
        (r_grove([("deadtree", "charred", 1)], (5, 8), 7.2, [("boulder", "charred", 1), ("log", "charred", 1)], (1, 2), spacing=3.0), 3, False),
        (r_grove([("boulder", "charred", 1)], (3, 7), 5.2, spacing=3.2), 2, False),
        (r_lone("cinder", "plain", [("boulder", "charred", 0.7), ("deadtree", "charred", 0.5)]), 1, False),
        (r_grove([("crystal", "dusk", 2), ("boulder", "charred", 1)], (3, 7), 4.5, spacing=2.6), 0.8, False),
    ],
    "snow": [
        (r_grove([("pine", "snow", 1)], (6, 12), 8.5, [("boulder", "snow", 1)], (0, 2), spacing=3.0), 6, False),
        (r_grove([("icespire", "snow", 2), ("boulder", "snow", 1)], (3, 7), 6.5, spacing=3.6), 2.5, False),
        (r_hamlet("hut", "snow", light=("lantern", "snow")), 1.2, False),
        (r_grove([("boulder", "snow", 1)], (3, 7), 5.2, spacing=3.2), 1.5, False),
        (r_grove([("deadtree", "snow", 1)], (3, 5), 5.2, spacing=3.0), 0.8, False),
        (r_grove([("icespire", "snow", 1)], (3, 5), 4.5, spacing=3.4), 1.5, W),
    ],
    "skyisles": [
        (r_grove([("blossom", "plain", 1)], (5, 8), 7.8, [("bush", "plain", 1)], (1, 2), spacing=3.6), 4, False),
        (r_shrine("plain", "plain"), 1.5, False),
        (r_grove([("pine", "plain", 1)], (3, 7), 6.5), 1.5, False),
        (r_grove([("boulder", "plain", 1), ("lantern", "plain", 0.4)], (3, 5), 5.2, spacing=3.0), 1, False),
        (r_grove([("reeds", "plain", 1)], (3, 7), 3.9, spacing=2.0), 1, W),
    ],
    "delta": [
        (r_grove([("pine", "plain", 1)], (5, 10), 7.8, [("bush", "plain", 1)], (0, 2)), 3.5, False),
        (r_grove([("reeds", "plain", 1)], (6, 12), 5.2, spacing=2.0), 4, W),
        (r_grove([("boat", "plain", 1), ("reeds", "plain", 1)], (2, 5), 3.9, spacing=3.4), 1.2, W),
        (r_hamlet("stilthut", "plain", light=None), 1.2, False),
        (r_pile("plain"), 1, False),
        (r_grove([("birch", "plain", 1)], (5, 8), 6.5, spacing=2.4), 1, False),
    ],
    "ruins": [
        (r_grove([("oak", "autumn", 4), ("birch", "autumn", 2)], (5, 10), 8.5, [("bush", "autumn", 2), ("boulder", "plain", 1)], (1, 3)), 4, False),
        (r_ruin("plain", extra=[("boulder", "plain", 0.6), ("banner", "plain", 0.3), ("oak", "autumn", 0.4)]), 3, False),
        (r_grove([("boulder", "plain", 1)], (3, 5), 5.2, spacing=3.2), 1, False),
        (r_lone("deadtree", "plain", [("bush", "autumn", 0.6)]), 0.8, False),
        (r_row("column", "plain", (3, 5), 5.9), 0.8, False),
        (r_grove([("reeds", "plain", 1)], (3, 7), 3.9, spacing=2.0), 1.5, W),
    ],
    "alpine": [
        (r_grove([("pine", "plain", 6), ("pine", "snow", 1)], (8, 15), 9.1, [("boulder", "plain", 1)], (0, 2), spacing=2.8), 6, False),
        (r_grove([("boulder", "plain", 3), ("cairn", "plain", 1)], (5, 8), 6.5, spacing=3.2), 2.5, False),
        (r_hamlet("hut", "plain", light=("banner", "plain")), 1, False),
        (r_grove([("reeds", "plain", 1)], (3, 7), 3.9, spacing=2.0), 1.5, W),
    ],
    "twilight": [
        (r_ring("plain", centre=("crystal", "dusk")), 2, False),
        (r_grove([("crystal", "dusk", 2), ("boulder", "plain", 1)], (3, 7), 4.5, spacing=2.6), 2, False),
        (r_grove([("pine", "plain", 1)], (5, 8), 7.2, [("bush", "plain", 1)], (0, 2)), 3, False),
        (r_shrine("dusk", "dusk"), 1, False),
        (r_grove([("menhir", "plain", 1), ("boulder", "plain", 1)], (3, 5), 4.5, spacing=3.0), 1, False),
        (r_grove([("reeds", "plain", 1)], (3, 7), 3.9, spacing=2.0), 1, W),
    ],
}


# ---------------------------------------------------------------- geometry

def foot_rect(model, variant, turn, scale):
    """the body-height footprint (m, relative to the anchor) after the quarter turn and scale"""
    x0, x1, z0, z1, h = FEET[model][variant]
    if model in TREES:
        # soft foliage at the edge: bodies may brush it
        ix, iz = min(0.2, 0.15 * (x1 - x0)), min(0.2, 0.15 * (z1 - z0))
        x0, x1, z0, z1 = x0 + ix, x1 - ix, z0 + iz, z1 - iz
    # three.js: rotation about +y by θ = turn·90°: x' = x cosθ + z sinθ, z' = −x sinθ + z cosθ
    if turn == 1:
        x0, x1, z0, z1 = z0, z1, -x1, -x0
    elif turn == 2:
        x0, x1, z0, z1 = -x1, -x0, -z1, -z0
    elif turn == 3:
        x0, x1, z0, z1 = -z1, -z0, x0, x1
    return x0 * scale, x1 * scale, z0 * scale, z1 * scale, h * scale


class Dresser:
    """ctx: a WarMap-like object with S, cell, CX, CZ, height_at(x, z), ground (cells, 0 = unpaved), bases {team: (x, z)},
    crystals [{x_m, z_m}], props [...], mode_id, id; masks0 the masks before dressing (playable, buildable, water, spawn,
    deck); masks_fn(props) -> masks with the given full prop list; ramps (cells kept clear: stairs) or None."""

    def __init__(self, ctx, theme, masks0, masks_fn, ramps=None, opts=None):
        self.c, self.theme, self.m0, self.masks_fn = ctx, theme, masks0, masks_fn
        self.opts = dict(MODE[ctx.mode_id])
        self.opts.update(opts or {})
        self.S, self.cell = float(ctx.S), float(ctx.cell)
        self.G = masks0["playable"].shape[0]
        self.ramps = ramps
        self.rng = np.random.default_rng(zlib.crc32(ctx.id.encode()))
        self.notes = []

    # ---- helpers
    def dil(self, mask, r):
        """cells within r metres of mask"""
        if not mask.any():
            return np.zeros_like(mask)
        return ndimage.distance_transform_edt(~mask) * self.cell <= r

    def near_pts(self, pts, r):
        out = np.zeros((self.G, self.G), bool)
        for (x, z) in pts:
            out |= np.hypot(self.c.CX - x, self.c.CZ - z) <= r
        return out

    def cells_of(self, x0, z0, x1, z1, grow=0.0):
        c = self.cell
        i0, i1 = int(math.floor((x0 - grow) / c)), int(math.floor((x1 + grow) / c))
        j0, j1 = int(math.floor((z0 - grow) / c)), int(math.floor((z1 + grow) / c))
        return max(0, i0), min(self.G - 1, i1), max(0, j0), min(self.G - 1, j1)

    def heights(self):
        hc = self.c.height_at(self.c.CX, self.c.CZ)
        deck = np.full((self.G, self.G), np.nan)
        for p in self.c.props:
            if p["kind"] == "bridge":
                m = (self.c.CX > p["min"][0]) & (self.c.CX < p["max"][0]) & (self.c.CZ > p["min"][2]) & (self.c.CZ < p["max"][2])
                deck = np.where(m, np.fmax(deck, p["max"][1]), deck)
        return np.where(np.isnan(deck), hc, deck), ~np.isnan(deck)

    # ---- routes
    def routes(self):
        """cells on the shortest walking paths between the objectives and along the army lanes"""
        G, cell = self.G, self.cell
        play = self.m0["playable"]
        h, _ = self.heights()
        lim = [cell * 1.0 + 0.4, cell * math.sqrt(2) * 1.0 + 0.4]
        idx = np.arange(G * G).reshape(G, G)
        rows, cols, wts = [], [], []
        for dj, di in ((0, 1), (1, 0), (1, 1), (1, -1)):
            diag = 1 if di and dj else 0
            a = (slice(0, G - dj), slice(max(0, -di), G - max(0, di)))
            b = (slice(dj, G), slice(max(0, di), G - max(0, -di)))
            ok = play[a] & play[b] & (np.abs(h[a] - h[b]) <= lim[diag])
            ia, ib = idx[a][ok], idx[b][ok]
            w = cell * (math.sqrt(2) if diag else 1.0)
            rows += [ia, ib]
            cols += [ib, ia]
            wts += [np.full(ia.size, w), np.full(ia.size, w)]
        g = coo_matrix((np.concatenate(wts), (np.concatenate(rows), np.concatenate(cols))), shape=(G * G, G * G)).tocsr()

        def node(x, z):
            i, j = min(G - 1, int(x / cell)), min(G - 1, int(z / cell))
            if play[j, i]:
                return j * G + i
            js, is_ = np.nonzero(play)
            k = np.argmin((is_ - i) ** 2 + (js - j) ** 2)
            return js[k] * G + is_[k]

        A, B = self.c.bases["A"], self.c.bases["B"]
        pts = [A, B] + [(cr["x_m"], cr["z_m"]) for cr in self.c.crystals]
        # the army lanes (devbot/army.go makeLanes), team A's frame; B's are the rotation
        L = math.hypot(B[0] - A[0], B[1] - A[1])
        u = ((B[0] - A[0]) / L, (B[1] - A[1]) / L)
        v = (-u[1], u[0])
        mid = ((A[0] + B[0]) / 2, (A[1] + B[1]) / 2)
        lanes = []
        for off in (0.3 * self.S, -0.3 * self.S):
            vias = []
            for depth in (0.0, 0.2 * L):
                p = (mid[0] + u[0] * depth + v[0] * off, mid[1] + u[1] * depth + v[1] * off)
                vias.append((min(self.S - 8, max(8, p[0])), min(self.S - 8, max(8, p[1]))))
            lanes.append([A] + vias + [B])
        lanes.append([A, mid, B])
        src = sorted({node(*p) for p in pts} | {node(*p) for ln in lanes for p in ln})
        dist, pred = dijkstra(g, indices=src, return_predecessors=True)
        row = {s: k for k, s in enumerate(src)}
        on = np.zeros(G * G, bool)

        def trace(s, t):
            p = pred[row[s]]
            k = t
            if not np.isfinite(dist[row[s], t]):
                self.notes.append(f"DRESS no route {s}->{t}")
                return
            while k != s and k >= 0:
                on[k] = True
                k = p[k]
            on[s] = True

        ns = [node(*p) for p in pts]
        # primary: base to base, the army lanes, each base to every node
        for a in range(2):
            for b in range(a + 1, len(ns)):
                trace(ns[a], ns[b])
        for ln in lanes:
            nn = [node(*p) for p in ln]
            for a, b in zip(nn[:-1], nn[1:]):
                trace(a, b)
        prim = on.reshape(G, G).copy()
        # secondary: node to node (narrower keep-out)
        on[:] = False
        for a in range(2, len(ns)):
            for b in range(a + 1, len(ns)):
                trace(ns[a], ns[b])
        sec = on.reshape(G, G)
        self.route2 = (sec | rot(sec)) & ~(prim | rot(prim))
        return prim | rot(prim)

    # ---- keep-outs
    def keepouts(self):
        m0, o = self.m0, self.opts
        play = m0["playable"]
        self.route = self.routes()
        paved = (self.c.ground != 0) & play
        water = m0["water"]
        deck = m0.get("deck", np.zeros_like(play))
        bases = list(self.c.bases.values())
        crys = [(cr["x_m"], cr["z_m"]) for cr in self.c.crystals]
        hc = self.c.height_at(self.c.CX, self.c.CZ)
        # slope over ±1 m (stairs and ramps are steeper than GENTLE_DEG)
        X, Z = self.c.CX, self.c.CZ
        gx = self.c.height_at(X + 1.0, Z) - self.c.height_at(X - 1.0, Z)
        gz = self.c.height_at(X, Z + 1.0) - self.c.height_at(X, Z - 1.0)
        slope = np.hypot(gx, gz) / 2.0
        steepish = slope > math.tan(math.radians(GENTLE_DEG))
        propm = np.zeros_like(play)
        for p in self.c.props:
            i0, i1, j0, j1 = self.cells_of(p["min"][0], p["min"][2], p["max"][0], p["max"][2])
            propm[j0:j1 + 1, i0:i1 + 1] = True
        narrow = ndimage.distance_transform_edt(play) * self.cell < NARROW
        ko = (~play | narrow | self.dil(self.route, o["lane"]) | self.dil(self.route2, max(3.5, o["lane"] * 0.55)) | self.dil(paved, PAVE_PAD) | self.dil(steepish & play, o["ramp"])
              | self.near_pts(crys, o["obj"]) | self.near_pts(bases, o["base"]) | self.dil(m0["spawn"], 6.0)
              | self.dil(propm, PROP_PAD) | self.dil(deck, 12.0))
        if self.ramps is not None:
            ko |= self.dil(self.ramps, o["ramp"])
        self.ko_dry = ko | self.dil(water, WATER_PAD)
        self.ko_wet = ko | self.dil(water, 1.0)
        self.wet_zone = self.dil(water & ~deck, 9.0)
        kd = (~play | water | deck | self.dil(self.route | self.route2, max(3.0, o["lane"] * 0.45)) | paved | steepish
              | self.near_pts(crys, DECOR_OBJ) | self.near_pts(bases, DECOR_BASE) | m0["spawn"])
        if self.ramps is not None:
            kd |= self.ramps
        self.ko_decor = kd
        self.hc = hc
        dbg = os.environ.get("DRESS_DEBUG")
        if dbg:
            from PIL import Image
            img = np.zeros((self.G, self.G, 3), np.uint8)
            img[..., 1] = np.where(play, 90, 0)
            img[self.dil(self.route, o["lane"])] = (200, 200, 60)
            img[self.route] = (255, 255, 255)
            img[narrow & play] = (200, 60, 60)
            img[self.dil(steepish & play, o["ramp"]) & play] = (160, 60, 160)
            img[self.near_pts(crys, o["obj"])] = (60, 200, 220)
            img[self.near_pts(bases, o["base"])] = (60, 60, 220)
            img[self.dil(paved, PAVE_PAD) & play] = (150, 110, 70)
            Image.fromarray(img).resize((self.G * 3, self.G * 3), Image.NEAREST).save(os.path.join(dbg, self.c.id + "_ko.png"))

    # ---- placement
    def try_cluster(self, cx, cz, recipe, wet, rng, taken):
        ko = self.ko_wet if wet else self.ko_dry
        items = recipe(rng)
        boxes = []
        for (model, look, dx, dz, turn) in items:
            nv = len(FEET[model])
            x, z = cx + dx, cz + dz
            variant = int(hsh(round(x, 2), round(z, 2), 1) * nv) % nv
            scale = round(0.9 + 0.2 * hsh(round(x, 2), round(z, 2), 2), 3)
            if model in ("hut", "stilthut", "shrine", "fence", "lantern", "boat"):
                scale = 1.0  # built things keep their size
            fx0, fx1, fz0, fz1, h = foot_rect(model, variant, turn, scale)
            bx0, bx1, bz0, bz1 = x + fx0, x + fx1, z + fz0, z + fz1
            if bx0 < 2 or bz0 < 2 or bx1 > self.S - 2 or bz1 > self.S - 2:
                continue
            # only team A's half, clear of the centre line (team B's copies stay GAP_OUT away)
            if bx1 > self.S / 2 - GAP_OUT / 2:
                continue
            i0, i1, j0, j1 = self.cells_of(bx0, bz0, bx1, bz1, 1.0)
            if ko[j0:j1 + 1, i0:i1 + 1].any() or taken[j0:j1 + 1, i0:i1 + 1].any():
                continue
            xs, zs = np.meshgrid(np.linspace(bx0, bx1, 4), np.linspace(bz0, bz1, 4))
            g = self.c.height_at(xs, zs)
            lo, hi = float(g.min()), float(g.max())
            if hi - lo > 1.0:
                continue
            if any(bx0 < b[2] + GAP_IN and b[0] < bx1 + GAP_IN and bz0 < b[3] + GAP_IN and b[1] < bz1 + GAP_IN for b in boxes):
                continue
            boxes.append((bx0, bz0, bx1, bz1, lo, hi, h, model, look, variant, turn, scale, x, z))
        return boxes

    def place(self):
        o = self.opts
        sp = o["space"] * o.get("space_k", 1.0)
        rng = self.rng
        recipes = RECIPES[self.theme]
        dry = [(r, w) for (r, w, wet) in recipes if not wet]
        wet = [(r, w) for (r, w, wet) in recipes if wet]
        taken = np.zeros((self.G, self.G), bool)
        clusters = []
        cand = []
        for gz in np.arange(sp / 2, self.S, sp):
            for gx in np.arange(sp / 2, self.S / 2 + sp / 2, sp):
                cand.append((gx + rng.uniform(-0.45, 0.45) * sp, gz + rng.uniform(-0.45, 0.45) * sp))
        order = rng.permutation(len(cand))
        keep_p = o.get("density", 0.85)
        for k in order:
            cx, cz = cand[k]
            if not (0 < cx < self.S / 2 and 0 < cz < self.S):
                continue
            i, j = int(cx / self.cell), int(cz / self.cell)
            if self.ko_wet[j, i] or taken[j, i]:
                continue
            if rng.uniform() > keep_p:
                continue
            is_wet = bool(self.wet_zone[j, i]) and wet and rng.uniform() < 0.8
            table = wet if is_wet else dry
            ws = np.array([w for _, w in table], float)
            rec = table[int(rng.choice(len(table), p=ws / ws.sum()))][0]
            boxes = self.try_cluster(cx, cz, rec, is_wet, rng, taken)
            if len(boxes) < 1:
                continue
            for b in boxes:
                i0, i1, j0, j1 = self.cells_of(b[0], b[1], b[2], b[3], GAP_OUT)
                taken[j0:j1 + 1, i0:i1 + 1] = True
            clusters.append(boxes)
        return clusters

    def props_of(self, clusters):
        out = []
        for ci, boxes in enumerate(clusters):
            for (bx0, bz0, bx1, bz1, lo, hi, h, model, look, variant, turn, scale, x, z) in boxes:
                for k in (0, 1):
                    if k == 0:
                        a, b_, c_, d = bx0, bz0, bx1, bz1
                        ax, az, t = x, z, turn
                    else:
                        a, b_, c_, d = self.S - bx1, self.S - bz1, self.S - bx0, self.S - bz0
                        ax, az, t = self.S - x, self.S - z, (turn + 2) % 4
                    out.append({"kind": "scenery", "min": [round(a, 3), round(lo - 0.25, 3), round(b_, 3)],
                                "max": [round(c_, 3), round(hi + max(h, 0.6), 3), round(d, 3)],
                                "model": model, "look": look, "variant": variant, "turn": t, "scale": scale,
                                "at": [round(ax, 3), round(lo, 3), round(az, 3)], "cluster": ci})
        return out

    def run(self):
        """returns (scenery props, masks, decor mask)"""
        self.keepouts()
        clusters = self.place()
        base_props = list(self.c.props)
        for it in range(6):
            sp = self.props_of(clusters)
            masks = self.masks_fn(base_props + sp)
            play0, play1 = self.m0["playable"], masks["playable"]
            box = np.zeros_like(play0)
            for p in sp:
                i0, i1, j0, j1 = self.cells_of(p["min"][0], p["min"][2], p["max"][0], p["max"][2], 0.35 + self.cell)
                box[j0:j1 + 1, i0:i1 + 1] = True
            lost = play0 & ~play1 & ~box
            if not lost.any() and not masks.get("trap_n", 0):
                break
            # take out the clusters next to the lost ground (they closed it off)
            lab, n = ndimage.label(lost | rot(lost))
            bad = set()
            for p in sp:
                i0, i1, j0, j1 = self.cells_of(p["min"][0], p["min"][2], p["max"][0], p["max"][2], 2 * self.cell + 1.0)
                if lab[j0:j1 + 1, i0:i1 + 1].any():
                    bad.add(p["cluster"])
            if masks.get("trap_n", 0):
                bad |= set(range(len(clusters)))  # should not happen: no dressing on a pit's rim
            self.notes.append(f"DRESS pass {it}: {int(lost.sum())} cells cut off, dropping {len(bad)} clusters")
            clusters = [c for k, c in enumerate(clusters) if k not in bad]
        else:
            raise AssertionError("dressing kept cutting off ground")
        for p in sp:
            del p["cluster"]
        decor = self.decor(sp, masks)
        n_items = len(sp)
        self.notes.append(f"DRESS {self.theme}: {len(clusters) * 2} clusters, {n_items} obstacles, "
                          f"playable {int(self.m0['playable'].sum())} -> {int(masks['playable'].sum())}, decor cells {int(decor.sum())}")
        return sp, masks, decor

    def decor(self, sp, masks):
        G = self.G
        near = np.zeros((G, G), bool)
        boxm = np.zeros((G, G), bool)
        for p in sp:
            i0, i1, j0, j1 = self.cells_of(p["min"][0], p["min"][2], p["max"][0], p["max"][2])
            boxm[j0:j1 + 1, i0:i1 + 1] = True
        near = self.dil(boxm, SKIRT)
        # standalone patches (a meadow of flowers, an old floor) between the clusters
        rng = np.random.default_rng(zlib.crc32((self.c.id + "/decor").encode()))
        patch = np.zeros((G, G), bool)
        sp_m = self.opts["space"] * 0.9
        for gz in np.arange(sp_m / 2, self.S, sp_m):
            for gx in np.arange(sp_m / 2, self.S / 2, sp_m):
                if rng.uniform() > 0.3:
                    continue
                x, z = gx + rng.uniform(-0.4, 0.4) * sp_m, gz + rng.uniform(-0.4, 0.4) * sp_m
                r = rng.uniform(2.5, 5.5)
                d = np.hypot(self.c.CX - x, self.c.CZ - z)
                n = np.sin(self.c.CX * 0.9 + x) * np.cos(self.c.CZ * 0.7 - z)
                patch |= d <= r * (0.8 + 0.25 * n)
        patch &= self.c.CX < self.S / 2
        patch |= rot(patch)
        dec = (near | patch) & masks["playable"] & ~self.ko_decor & ~self.dil(boxm, 0.6)
        dec &= rot(dec)
        return dec

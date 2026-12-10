#!/usr/bin/env python3
"""Generate the 5v5 battlefield 双河平原 (twin_river_5), an original layout.

Run from the repo root:  python3 -I tools/mapgen/twin_river.py
Writes maps/twin_river_5/{height.png, masks.png, meta.json, props.json}.

Layout (x east, z "down" on the top view, metres, 250 m square):
  - Base A on the west terrace, base B on the east terrace.
  - Two rivers run the full length of the map in 5 m deep ravines, one per
    half. Each has a wooden bridge (box deck, walkable on top and under)
    and a ford (gentle cut down to the shallow bed and up again).
  - A central plateau (+8.5 m, cliff faces) carries crystal c3 and is
    reached by a wide ramp and a narrow ramp per side.
  - Low hills and rocks give cover; a cliff rim closes the map edge.
The map has 180° rotational symmetry about the centre (125, 125): team A's
features map onto team B's, which matches the master-data crystal layout.

Numbers taken from data/: base and crystal positions, map size, base radius,
capsule radius, walk-slope limit, step-up and the build slope limit. Mask
rules mirror sim.TooSteep (2D gradient over ±capsule radius).
"""
import json
import math
import os
import sys
from collections import deque

import numpy as np
from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
OUT = os.path.join(ROOT, "maps", "twin_river_5")
MAP_ID = "twin_river_5"
GRID = 256
HEIGHT_SCALE = 0.001  # metres per 16-bit unit

with open(os.path.join(ROOT, "data", "master.json"), encoding="utf-8") as f:
    MASTER = json.load(f)
with open(os.path.join(ROOT, "data", "tuning.json"), encoding="utf-8") as f:
    TUNING = json.load(f)
MAPDEF = next(m for m in MASTER["maps"] if m["id"] == MAP_ID)
MODE = next(m for m in MASTER["modes"] if m["id"] == MAPDEF["mode_id"])
S = float(MAPDEF["size_m"])
CELL = S / GRID
N = GRID + 1
BASES = {b["team"]: (b["x_m"], b["z_m"]) for b in MAPDEF["bases"]}
CRYSTALS = {c["id"]: (c["x_m"], c["z_m"]) for c in MAPDEF["crystals"]}
RADIUS = TUNING["capsule_radius"]
HEIGHT = TUNING["capsule_height"]
STEP_UP = TUNING["step_up_m"]
WALK_TAN = math.tan(math.radians(TUNING["max_walk_slope_deg"]))
BUILD_TAN = math.tan(math.radians(MASTER["config"]["build_max_slope_deg"]))
BASE_R = MODE["base_radius_m"]

# ---- layout constants (design choices for this map, west half; the east
# half is the 180° rotation) ----
PLAIN = 10.0
BED = 5.5            # river bed level
BED_HW = 5.0         # half width of the water channel
BANK_HW = 7.5        # half width at the top of the ravine walls
FORD_LEN = 14.0      # ford ramp run on each bank (5 m drop -> ~20°)
FORD_Z, FORD_HALF = 80.0, 8.0
BRIDGE_Z, BRIDGE_HALF_W, BRIDGE_HALF_L = 165.0, 2.0, 10.0
ABUT = PLAIN + 0.5   # flattened bank height at the bridge ends
TERRACE_R, TERRACE_BLEND, TERRACE_H = 34.0, 10.0, PLAIN + 3.0
PLAT_C, PLAT_AX, PLAT_AZ, PLAT_TOP, PLAT_CLIFF = (125.0, 125.0), 18.0, 26.0, PLAIN + 8.5, 3.0
RIM_W, RIM_H = 7.0, 9.0
# ramps: top point on the plateau edge, outward direction, width, slope
RAMPS = [((113.0, 150.0), (0.0, 1.0), 10.0, 0.36),               # wide ramp
         ((107.5, 107.0), (-0.6, -0.8), 5.0, 0.55)]              # narrow ramp
RAMP_SIDE = 1.3      # side walls of the ramps (too steep to climb)
RAMP_BACK = 6.0      # ramp profile extends this far behind its top point
FORD_EDGE = 2.5      # ford cut: width of its steep side walls (along the river)
ABUT_REACH, ABUT_BLEND = 6.0, 4.0  # abutment flat zone beyond the deck, blend
RIM_FACE = 3.0       # horizontal run of the rim cliff
UNDULATION = [(0.8, 97.0, 131.0, 0.7), (0.6, 61.0, -83.0, 2.1)]  # amp, x/z wavelengths, phase
PLAT_WAVE = [(0.08, 2, 0.6), (0.06, 4, 1.3)]  # outline: amp, angular order (even), phase
PLAT_DOME = 0.6      # plateau top rises this much towards c3
DECK_ABOVE = 0.12    # deck top above the abutment ground (< step_up_m)
DECK_THICK = 0.6
RAIL_THICK, RAIL_H, RAIL_OVERHANG = 0.3, 1.1, 0.5
ROCK_SINK = 0.3      # rocks go this far below the lowest ground under them
SPAWN_R = 8.0        # spawn disc around each base
CRYSTAL_CLEAR = 4.0  # no building this close to a crystal node
PROP_CLEAR = 1.0     # no building this close to a prop
BASE_HITBOX = 8.0    # the base footprint (was tuning.json base_hitbox, removed as unused by the sim)
BASE_MARGIN = 2.0    # beyond the base hitbox, kept free of buildings
BUILD_WINDOW = 1.0   # ± window for the build slope test
NOTCH_FILL_R = 7.0   # grey closing radius (flat disc), applied after the ramps
#                      and before the rivers: fills the V-notches where a ramp
#                      side wall meets the plateau cliff, whose floors were
#                      pockets a sliding body could not climb out of
SLOPE_MARGIN = 0.98  # masks use a 2% stricter slope limit than sim (float safety)
HILLS = [((52.0, 203.0), 5.5, 11.0), ((103.0, 42.0), 4.5, 11.0)]  # centre, height, sigma
# rocks: (x0, z0, x1, z1, height above highest ground)
ROCKS = [(87.0, 155.0, 90.0, 158.5, 2.2), (95.0, 172.0, 98.5, 174.5, 2.0),
         (113.5, 131.0, 116.5, 134.0, 1.8), (108.0, 70.0, 111.0, 73.0, 2.2),
         (60.0, 88.0, 63.0, 91.5, 2.0)]


def river_x(z):
    """Centre line of the west river."""
    return 78.0 + 6.0 * np.sin(2 * np.pi * (z - 30.0) / 200.0)


def clip01(v):
    return np.clip(v, 0.0, 1.0)


def smooth(t):
    t = clip01(t)
    return t * t * (3 - 2 * t)


def rot(a):
    return a[::-1, ::-1]


def west_features(H, X, Z, stage):
    """Apply one stage of the west-half features at coordinates (X, Z)."""
    if stage == "hills":
        for (cx, cz), h, sg in HILLS:
            H = H + h * np.exp(-((X - cx) ** 2 + (Z - cz) ** 2) / (2 * sg * sg))
    elif stage == "terrace":
        bx, bz = BASES["A"]
        d = np.hypot(X - bx, Z - bz)
        w = smooth((TERRACE_R + TERRACE_BLEND - d) / TERRACE_BLEND)
        H = H * (1 - w) + TERRACE_H * w
    elif stage == "ramps":
        for (tx, tz), (dx, dz), w, s in RAMPS:
            l = math.hypot(dx, dz)
            dx, dz = dx / l, dz / l
            along = (X - tx) * dx + (Z - tz) * dz
            lat = np.abs(-(X - tx) * dz + (Z - tz) * dx)
            rh = PLAT_TOP - s * np.maximum(along, 0) - RAMP_SIDE * np.maximum(lat - w / 2, 0)
            rh = np.where(along > -RAMP_BACK, rh, -1e9)
            H = np.maximum(H, rh)
    elif stage == "abutment":
        d = np.abs(X - river_x(Z))
        wz = smooth((BRIDGE_HALF_W + ABUT_REACH - np.abs(Z - BRIDGE_Z)) / ABUT_BLEND)
        wd = smooth((BRIDGE_HALF_L + ABUT_REACH - d) / ABUT_BLEND)
        w = wz * wd
        H = H * (1 - w) + ABUT * w
    elif stage == "river":
        d = np.abs(X - river_x(Z))
        wr = clip01((BANK_HW - d) / (BANK_HW - BED_HW))
        wf = clip01((FORD_HALF + FORD_EDGE - np.abs(Z - FORD_Z)) / FORD_EDGE)
        wford = clip01((BED_HW + FORD_LEN - d) / FORD_LEN)
        w = np.maximum(wr, wf * wford)
        H = H * (1 - w) + BED * w
    return H


def both(H, X, Z, stage):
    H = west_features(H, X, Z, stage)
    return west_features(H, S - X, S - Z, stage)


def closing(H, r):
    """Grey-scale closing with a flat disc of radius r metres (dilate, then
    erode): fills valleys narrower than 2r, leaves steps and slopes."""
    k = int(math.ceil(r / CELL))
    offs = [(a, b) for a in range(-k, k + 1) for b in range(-k, k + 1) if (a * a + b * b) * CELL * CELL <= r * r]

    def shift_reduce(A, fn, pad):
        P = np.pad(A, k, mode="edge")
        out = np.full_like(A, pad)
        for a, b in offs:
            out = fn(out, P[k + a:k + a + A.shape[0], k + b:k + b + A.shape[1]])
        return out
    return shift_reduce(shift_reduce(H, np.maximum, -np.inf), np.minimum, np.inf)


def build_heights():
    idx = np.arange(N) * CELL
    X, Z = np.meshgrid(idx, idx)  # [j, i]
    u = sum(a * np.sin(2 * np.pi * (X / lx + Z / lz) + ph) for a, lx, lz, ph in UNDULATION)
    H = PLAIN + (u + rot(u)) / 2
    H = both(H, X, Z, "hills")
    H = both(H, X, Z, "terrace")
    # central plateau with a wavy outline (cos 2θ / 4θ keep the 180° symmetry)
    dx, dz = X - PLAT_C[0], Z - PLAT_C[1]
    th = np.arctan2(dz, dx)
    wav = 1 + sum(a * np.cos(k * th + ph) for a, k, ph in PLAT_WAVE)
    rho = np.hypot(dx / PLAT_AX, dz / PLAT_AZ) / wav
    dome = PLAT_DOME * clip01(1 - rho)
    ph = PLAT_TOP + dome - (PLAT_TOP - PLAIN + 1) * clip01((rho - 1) * PLAT_AX / PLAT_CLIFF)
    H = np.maximum(H, ph)
    H = both(H, X, Z, "ramps")
    H = closing(H, NOTCH_FILL_R)
    H = (H + rot(H)) / 2
    H = both(H, X, Z, "abutment")
    e = np.minimum(np.minimum(X, Z), np.minimum(S - X, S - Z))
    H = H + RIM_H * clip01((RIM_W - e) / RIM_FACE)
    H = both(H, X, Z, "river")
    H = (H + rot(H)) / 2
    q = np.round(H / HEIGHT_SCALE).astype(np.int64)
    q = np.minimum(q, rot(q))  # exact symmetry after rounding
    assert q.min() >= 0 and q.max() < 65536
    return q.astype(np.uint16), q * HEIGHT_SCALE


def height_at(H, x, z):
    """Bilinear sample like sim.World.HeightAt (vectorised)."""
    fx = np.clip(x / CELL, 0, N - 1)
    fz = np.clip(z / CELL, 0, N - 1)
    ix = np.minimum(fx.astype(int), N - 2)
    iz = np.minimum(fz.astype(int), N - 2)
    tx, tz = fx - ix, fz - iz
    a = H[iz, ix] + (H[iz, ix + 1] - H[iz, ix]) * tx
    b = H[iz + 1, ix] + (H[iz + 1, ix + 1] - H[iz + 1, ix]) * tx
    return a + (b - a) * tz


def build_props(H):
    props = []
    for west in (True, False):
        def P(kind, x0, y0, z0, x1, y1, z1):
            if not west:
                x0, x1, z0, z1 = S - x1, S - x0, S - z1, S - z0
            props.append({"kind": kind, "min": [round(x0, 3), round(y0, 3), round(z0, 3)],
                          "max": [round(x1, 3), round(y1, 3), round(z1, 3)]})
        xc = float(river_x(np.array(BRIDGE_Z)))
        ground = float(height_at(H, np.array(xc - BANK_HW - 3), np.array(BRIDGE_Z)))
        top = ground + DECK_ABOVE
        P("bridge", xc - BRIDGE_HALF_L, top - DECK_THICK, BRIDGE_Z - BRIDGE_HALF_W, xc + BRIDGE_HALF_L, top, BRIDGE_Z + BRIDGE_HALF_W)
        for zr in (BRIDGE_Z - BRIDGE_HALF_W, BRIDGE_Z + BRIDGE_HALF_W - RAIL_THICK):
            P("railing", xc - BANK_HW - RAIL_OVERHANG, top, zr, xc + BANK_HW + RAIL_OVERHANG, top + RAIL_H, zr + RAIL_THICK)
        for x0, z0, x1, z1, h in ROCKS:
            xs, zs = np.meshgrid(np.linspace(x0, x1, 8), np.linspace(z0, z1, 8))
            gs = height_at(H, xs, zs) if west else height_at(H, S - xs, S - zs)
            P("rock", x0, float(gs.min()) - ROCK_SINK, z0, x1, float(gs.max()) + h, z1)
    return props


def steep_cells(H, window, tan, margin=1.0):
    c = (np.arange(GRID) + 0.5) * CELL
    X, Z = np.meshgrid(c, c)
    gx = height_at(H, X + window, Z) - height_at(H, X - window, Z)
    gz = height_at(H, X, Z + window) - height_at(H, X, Z - window)
    lim = 2 * window * tan * margin
    return gx * gx + gz * gz > lim * lim


def cells_in_box(p, grow):
    c = (np.arange(GRID) + 0.5) * CELL
    X, Z = np.meshgrid(c, c)
    return (X > p["min"][0] - grow) & (X < p["max"][0] + grow) & (Z > p["min"][2] - grow) & (Z < p["max"][2] + grow)


def flood(H, walk, starts):
    """Cells reachable on foot over terrain (same link rule as mapdata)."""
    c = (np.arange(GRID) + 0.5) * CELL
    X, Z = np.meshgrid(c, c)
    hc = height_at(H, X, Z)
    seen = np.zeros_like(walk)
    q = deque()
    for (i, j) in starts:
        seen[j, i] = True
        q.append((i, j))
    def link(a, b, dist):
        return abs(hc[a[1], a[0]] - hc[b[1], b[0]]) <= dist * WALK_TAN + STEP_UP
    while q:
        i, j = q.popleft()
        for dj in (-1, 0, 1):
            for di in (-1, 0, 1):
                ni, nj = i + di, j + dj
                if (di == 0 and dj == 0) or not (0 <= ni < GRID and 0 <= nj < GRID):
                    continue
                if seen[nj, ni] or not walk[nj, ni]:
                    continue
                dist = CELL * (math.sqrt(2) if di and dj else 1)
                if not link((i, j), (ni, nj), dist):
                    continue
                if di and dj and not (walk[j, ni] and walk[nj, i]):
                    continue
                seen[nj, ni] = True
                q.append((ni, nj))
    return seen


def build_masks(H, props):
    c = (np.arange(GRID) + 0.5) * CELL
    X, Z = np.meshgrid(c, c)
    steep = steep_cells(H, RADIUS, WALK_TAN, margin=SLOPE_MARGIN)
    steep = steep | rot(steep)
    rock = np.zeros((GRID, GRID), bool)
    deck = np.zeros((GRID, GRID), bool)
    for p in props:
        if p["kind"] == "bridge":
            deck |= cells_in_box(p, 0.0)
        elif p["kind"] != "railing":  # rocks, and the M11 dressing (kind scenery)
            rock |= cells_in_box(p, RADIUS)
    walk = ~steep & ~rock
    starts = [(int(x / CELL), int(z / CELL)) for (x, z) in BASES.values()]
    playable = flood(H, walk, starts) | deck
    playable &= rot(playable)

    def river_d(x, z):
        return np.minimum(np.abs(x - river_x(z)), np.abs((S - x) - river_x(S - z)))
    # Water is the river bed, including the cells under the bridge decks.
    water = playable & (river_d(X, Z) <= BED_HW)
    # buildings: dry, gentle (build slope over a ±1 m window), clear of props,
    # crystals and the base structure
    gentle = ~steep_cells(H, BUILD_WINDOW, BUILD_TAN, margin=SLOPE_MARGIN)
    clear = np.ones((GRID, GRID), bool)
    for p in props:
        clear &= ~cells_in_box(p, PROP_CLEAR)
    for (x, z) in CRYSTALS.values():
        clear &= np.hypot(X - x, Z - z) > CRYSTAL_CLEAR
    half = BASE_HITBOX / 2 + BASE_MARGIN
    for (x, z) in BASES.values():
        clear &= ~((np.abs(X - x) < half) & (np.abs(Z - z) < half))
    buildable = playable & ~water & gentle & clear & ~deck
    buildable &= rot(buildable)
    spawn = np.zeros((GRID, GRID), bool)
    for (x, z) in BASES.values():
        spawn |= np.hypot(X - x, Z - z) <= SPAWN_R
    spawn &= playable
    spawn &= rot(spawn)
    e = np.minimum(np.minimum(X, Z), np.minimum(S - X, S - Z))
    extra = (steep | rock) & ~playable & (e > RIM_W)
    extra &= rot(extra)
    return dict(playable=playable, buildable=buildable, water=water, spawn=spawn, extra=extra)


def runs(mask):
    out = []
    for j in range(GRID):
        row = mask[j]
        i = 0
        while i < GRID:
            if row[i]:
                k = i
                while k < GRID and row[k]:
                    k += 1
                out.append([j, i, k])
                i = k
            else:
                i += 1
    return out


DRESS = True  # M11: the battlefield dressing (dresslib)


class _Ctx:
    """what dresslib.Dresser reads of a map (warlib.WarMap has the same fields)"""
    def __init__(self, H, props):
        self.id, self.mode_id, self.S, self.cell = MAP_ID, MAPDEF["mode_id"], S, CELL
        c = (np.arange(GRID) + 0.5) * CELL
        self.CX, self.CZ = np.meshgrid(c, c)
        self.H = H
        self.ground = np.zeros((GRID, GRID), np.uint8)
        self.bases = dict(BASES)
        self.crystals = [{"x_m": x, "z_m": z} for (x, z) in CRYSTALS.values()]
        self.props = props

    def height_at(self, x, z):
        return height_at(self.H, np.asarray(x, float), np.asarray(z, float))


def dress(H, props, mk):
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    from dresslib import Dresser
    deck = np.zeros((GRID, GRID), bool)
    for p in props:
        if p["kind"] == "bridge":
            deck |= cells_in_box(p, 0.0)
    m0 = dict(mk)
    m0["deck"] = deck

    def masks_fn(ps):
        out = dict(build_masks(H, ps))
        out["trap_n"] = 0  # flat meadow: boxes on level ground make no pits
        return out
    d = Dresser(_Ctx(H, props), "meadow", m0, masks_fn)
    sp, mk1, decor = d.run()
    mk1["buildable"] = mk1["buildable"] & ~decor
    for n in d.notes:
        print("  " + n)
    return props + sp, mk1, decor


def main():
    os.makedirs(OUT, exist_ok=True)
    q, H = build_heights()
    Image.fromarray(q).save(os.path.join(OUT, "height.png"))
    props = build_props(H)
    mk = build_masks(H, props)
    decor = None
    if DRESS:
        props, mk, decor = dress(H, props, mk)
    rgba = np.zeros((GRID, GRID, 4), np.uint8)
    for ch, name in enumerate(("playable", "buildable", "water", "spawn")):
        rgba[..., ch] = np.where(mk[name], 255, 0)
    Image.fromarray(rgba).save(os.path.join(OUT, "masks.png"))
    meta = {"id": MAP_ID, "size": S, "grid": GRID, "heightScale": HEIGHT_SCALE,
            "symmetry": "rotate180", "look": {"theme": "meadow"}, "territoryExtra": runs(mk["extra"])}
    if decor is not None and decor.any():
        meta["decor"] = runs(decor)
    with open(os.path.join(OUT, "meta.json"), "w", encoding="utf-8") as f:
        json.dump(meta, f, separators=(",", ":"))
        f.write("\n")
    with open(os.path.join(OUT, "props.json"), "w", encoding="utf-8") as f:
        json.dump(props, f, indent=1)
        f.write("\n")
    pl = mk["playable"].sum()
    print(f"height {H.min():.2f}..{H.max():.2f} m; playable {pl} cells, water {mk['water'].sum()}, "
          f"buildable {mk['buildable'].sum()}, extra {mk['extra'].sum()}, props {len(props)}")


if __name__ == "__main__":
    main()

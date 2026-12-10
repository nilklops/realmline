"""Shared builder for the war maps (tools/mapgen/war_*.py).

A map script describes team A's half (the west) with shapes and terrain
operations; every operation marked symmetric is applied a second time at the
180°-rotated coordinates, so team B gets the same ground (rotate180, as
twin_river_5). Shapes are signed distance fields (metres, < 0 inside).

Terrain operations, applied in order on the height samples:
  rise(sdf, top, slope)      H = max(H, top - slope * outside distance): a
                             plateau whose edge is a cliff (slope >= 2) or a
                             bank (slope < 1)
  sink(sdf, floor, slope)    H = min(H, floor + slope * outside distance)
  level(sdf, h, blend)       H blended to h inside, fading over blend metres
  ramp(pts, w, hs, stairs)   a walkway along a polyline with heights at its
                             points; its ground replaces whatever was there
                             (stairs: terraced in STEP_H steps)
  river(pts, bed, hw, top)   a channel cut to the bed (water within hw)

Props are axis-aligned boxes (the sim's static boxes): bridges with
railings, rocks, trees, walls, towers, windmills, a bell tower. Their y
comes from the final ground.

Design scale (M13): a map can be drawn at one size and built at another.
WarMap(..., size, design=D) takes every coordinate, shape, radius and
river in design metres (the D-metre map the script describes) and builds
the map at `size` metres: the layout shrinks by k = size / D. Heights,
walkable bank slopes and the sizes of props (rocks, towers, trees, wall
thickness) stay in real metres; cliffs (rise/sink slope > 1) keep their
design footprint, so they get steeper. Walkways keep more of their width than
the layout: ramp, stair and bridge widths scale by wk = (1 + k) / 2, so
the decks and stairs that 50 a side crowd onto do not narrow as much as
the distances. Without design (or D == size) nothing changes.

Checks (asserted, the script fails otherwise):
  - every point a body can reach from a base (walking, falling) can walk
    back to a base (no pits to fall into);
  - all water is one level (the client draws one water sheet);
  - bases and crystals stand on playable ground, and the map is exactly
    symmetric.

Outputs maps/<id>/{height.png, masks.png, ground.png, meta.json,
props.json} and upserts the map's entry in data/master.json.
"""
import json
import math
import os
from collections import deque

import numpy as np
from PIL import Image

from masterjson import write_master

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
GRID = 256
N = GRID + 1
HEIGHT_SCALE = 0.001
STEP_H = 0.34

with open(os.path.join(ROOT, "data", "tuning.json"), encoding="utf-8") as f:
    TUNING = json.load(f)
with open(os.path.join(ROOT, "data", "master.json"), encoding="utf-8") as f:
    MASTER_TEXT = f.read()
MASTER = json.loads(MASTER_TEXT)
RADIUS = TUNING["capsule_radius"]
STEP_UP = TUNING["step_up_m"]
WALK_TAN = math.tan(math.radians(TUNING["max_walk_slope_deg"]))
BUILD_TAN = math.tan(math.radians(MASTER["config"]["build_max_slope_deg"]))
SLOPE_MARGIN = 0.98
SPAWN_R = 8.0
CRYSTAL_CLEAR = 4.0
PROP_CLEAR = 1.0
BASE_CLEAR = 8.0      # half side of the square kept free of buildings round a base
RAMP_CLEAR = 5.0     # M8 (clear_stairs): metres round a stair or narrow ramp kept free of buildings
NARROW_RAMP = 12.0   # M8 (clear_stairs): ramps this wide or narrower are kept clear
BUILD_WINDOW = 1.0
RAMP_GRADE = 0.72    # M13: ramps and stairs of a scaled map steeper than this are noted (the navmesh walks up to 0.8)
GROUND = {"grass": 0, "flags": 1, "street": 2, "lane": 3}


def clip01(v):
    return np.clip(v, 0.0, 1.0)


def smooth(t):
    t = clip01(t)
    return t * t * (3 - 2 * t)


def rot(a):
    return a[::-1, ::-1]


# ---------------------------------------------------------------- shapes (sdf factories)

def circle(cx, cz, r):
    return lambda X, Z: np.hypot(X - cx, Z - cz) - r


def ellipse(cx, cz, rx, rz, ang=0.0):
    ca, sa = math.cos(math.radians(ang)), math.sin(math.radians(ang))

    def f(X, Z):
        u = (X - cx) * ca + (Z - cz) * sa
        v = -(X - cx) * sa + (Z - cz) * ca
        k = np.hypot(u / rx, v / rz)
        return (k - 1) * min(rx, rz)
    return f


def box(cx, cz, hx, hz, ang=0.0, r=0.0):
    ca, sa = math.cos(math.radians(ang)), math.sin(math.radians(ang))

    def f(X, Z):
        u = np.abs((X - cx) * ca + (Z - cz) * sa) - (hx - r)
        v = np.abs(-(X - cx) * sa + (Z - cz) * ca) - (hz - r)
        out = np.hypot(np.maximum(u, 0), np.maximum(v, 0))
        return out + np.minimum(np.maximum(u, v), 0) - r
    return f


def seg_dist(X, Z, ax, az, bx, bz):
    """distance to segment a-b and the parameter t of the nearest point"""
    dx, dz = bx - ax, bz - az
    L2 = dx * dx + dz * dz
    t = clip01(((X - ax) * dx + (Z - az) * dz) / L2) if L2 > 0 else np.zeros_like(X)
    return np.hypot(X - (ax + t * dx), Z - (az + t * dz)), t


def path(pts, hw):
    def f(X, Z):
        d = np.full(X.shape, np.inf)
        for (ax, az), (bx, bz) in zip(pts[:-1], pts[1:]):
            d = np.minimum(d, seg_dist(X, Z, ax, az, bx, bz)[0])
        return d - hw
    return f


def poly(pts):
    P = np.array(pts, float)

    def f(X, Z):
        d = np.full(X.shape, np.inf)
        inside = np.zeros(X.shape, bool)
        n = len(P)
        for k in range(n):
            ax, az = P[k]
            bx, bz = P[(k + 1) % n]
            d = np.minimum(d, seg_dist(X, Z, ax, az, bx, bz)[0])
            cond = ((az > Z) != (bz > Z)) & (X < (bx - ax) * (Z - az) / (bz - az + 1e-12) + ax)
            inside ^= cond
        return np.where(inside, -d, d)
    return f


def union(*fs):
    def f(X, Z):
        out = fs[0](X, Z)
        for g in fs[1:]:
            out = np.minimum(out, g(X, Z))
        return out
    return f


def minus(a, b):
    return lambda X, Z: np.maximum(a(X, Z), -b(X, Z))


def wobble(fn, amp, wl, seed=0.0):
    """an sdf with a wavy outline (natural cliffs)"""
    def f(X, Z):
        n = (np.sin(X / wl * 2.1 + seed) * np.cos(Z / wl * 1.7 - seed * 0.7)
             + 0.5 * np.sin((X + Z) / wl * 3.3 + seed * 1.9))
        return fn(X, Z) + amp * n / 1.5
    return f


# ---------------------------------------------------------------- the builder

class WarMap:
    def __init__(self, map_id, name, mode_id, size, description, look=None, design=None):
        self.id, self.name, self.mode_id, self.S = map_id, name, mode_id, float(size)
        # M13: the script draws a design-metre map (self.D); it is built at self.S (see the module doc)
        self.D = float(design) if design else self.S
        self.k = self.S / self.D
        self.wk = (1.0 + self.k) / 2.0
        self.description = description
        self.mode = next(m for m in MASTER["modes"] if m["id"] == mode_id)
        self.cell = self.S / GRID
        idx = np.arange(N) * self.cell
        self.X, self.Z = np.meshgrid(idx, idx)  # [j, i]
        c = (np.arange(GRID) + 0.5) * self.cell
        self.CX, self.CZ = np.meshgrid(c, c)
        self.H = np.zeros((N, N))
        self.props = []          # final props (both sides)
        self.water = []          # (sdf, hw) of the water channels / pools (one side)
        # M8: with clear_stairs set, stairs and narrow ramps (and RAMP_CLEAR m round them) are not buildable:
        # a tower on a stair's foot or landing blocked whole teams in the bot wars
        self.clear_stairs = False
        self.ramps_clear = []    # (sdf, sym) of the stairs / narrow ramps
        self.water_level = None
        self.ground = np.zeros((GRID, GRID), np.uint8)
        self.bases = {}
        self.gates = []          # extra spawn gates [(x, z)] of team A (real metres; B's are their rotations)
        self.gate_r = SPAWN_R    # spawn mask radius round each gate
        self.crystals = []
        self.look = look or {}
        self.notes = []
        # M11 dressing options (dresslib MODE keys, density, space_k); None: no dressing
        self.dress_opts = {}

    # design coordinates (of the rotated copy) of real coordinates X, Z
    def _xz(self, sym_k, X, Z):
        if self.k != 1.0:
            X, Z = X / self.k, Z / self.k
        return (X, Z) if sym_k == 0 else (self.D - X, self.D - Z)

    def _slope(self, slope):
        """M13: a rise's or sink's edge slope (height per real metre). A cliff (steeper than walkable, > 1) keeps its
        design footprint, so it gets steeper by 1/k; a walkable bank (<= 1) keeps its gradient (it stays walkable)
        and spreads a little wider in design metres"""
        return slope / self.k if slope > 1.0 else slope

    def u(self, v):
        """design metres -> real metres"""
        return v * self.k

    def hd(self, x, z):
        """the final ground height at design coordinates"""
        return self.height_at(x * self.k, z * self.k)

    def _each(self, sym):
        return (0, 1) if sym else (0,)

    # ---- terrain
    def fill(self, fn):
        """H = fn(X, Z) (symmetrised later)"""
        self.H = fn(*self._xz(0, self.X, self.Z)).astype(float)

    def noise(self, amp, wl, seed=0.0):
        X, Z = self._xz(0, self.X, self.Z)
        n = np.sin(X / wl + seed) * np.cos(Z / (wl * 1.3) - seed) + 0.6 * np.sin((X * 0.7 - Z) / (wl * 0.6) + 2 * seed)
        n = (n + rot(n)) / 2
        self.H += amp * n / 1.6

    def rise(self, sdf, top, slope, sym=True, dome=0.0, dome_r=1.0):
        for k in self._each(sym):
            X, Z = self._xz(k, self.X, self.Z)
            dd = sdf(X, Z)
            t = top + dome * clip01(-dd / dome_r)
            self.H = np.maximum(self.H, t - self._slope(slope) * np.maximum(dd * self.k, 0))

    def hill(self, cx, cz, h, sigma, sym=True, sx=1.0):
        """a rounded (walkable when h/sigma < ~1) bump of height h"""
        for k in self._each(sym):
            X, Z = self._xz(k, self.X, self.Z)
            self.H = self.H + h * np.exp(-(((X - cx) / sx) ** 2 + (Z - cz) ** 2) / (2 * sigma * sigma))

    def sink(self, sdf, floor, slope, sym=True):
        for k in self._each(sym):
            X, Z = self._xz(k, self.X, self.Z)
            d = sdf(X, Z) * self.k
            self.H = np.minimum(self.H, floor + self._slope(slope) * np.maximum(d, 0))

    def level(self, sdf, h, blend, sym=True):
        for k in self._each(sym):
            X, Z = self._xz(k, self.X, self.Z)
            w = smooth(1 - sdf(X, Z) / blend) if blend > 0 else (sdf(X, Z) <= 0).astype(float)
            self.H = self.H * (1 - w) + h * w

    def ramp(self, pts, w, hs, stairs=False, sym=True, pave=None, ext=0.0):
        """walkway along pts (each segment straight), heights hs at the points;
        ext metres of extra length at both ends (flat at the end heights).
        pts in design metres; w and ext in real metres at design scale 1 (w
        scales by wk, ext stays)"""
        assert len(pts) == len(hs)
        w = w * self.wk / self.k
        ext = ext / self.k
        # M13: at a design scale the climbs get steeper by 1/k. The bots' navmesh (0.25 m columns, 0.4 m climb) walks
        # grades up to 0.8; note any segment steeper than RAMP_GRADE. Stairs are terraced only where a tread is at
        # least a grid cell long: shorter treads cannot be drawn on the grid, and their aliasing made some 2 m rows
        # steeper than 0.8 (dead bands across amatsu's grand stairs)
        grades = []
        for s in range(len(pts) - 1):
            L = math.hypot(pts[s + 1][0] - pts[s][0], pts[s + 1][1] - pts[s][1]) * self.k
            grades.append(abs(hs[s + 1] - hs[s]) / max(L, 1e-6))
            if self.k != 1.0 and grades[-1] > RAMP_GRADE:
                self.notes.append(f"STEEP {'stair' if stairs else 'ramp'} {pts[s]}->{pts[s + 1]}: grade {grades[-1]:.2f}")
        terrace = stairs
        if stairs and self.k != 1.0 and max(grades) > 0 and STEP_H / max(grades) < self.cell:
            terrace = False
        for k in self._each(sym):
            X, Z = self._xz(k, self.X, self.Z)
            best = np.full(X.shape, np.inf)
            val = np.zeros(X.shape)
            for s in range(len(pts) - 1):
                (ax, az), (bx, bz) = pts[s], pts[s + 1]
                L = math.hypot(bx - ax, bz - az)
                ux, uz = (bx - ax) / L, (bz - az) / L
                al = (X - ax) * ux + (Z - az) * uz
                lat = np.abs(-(X - ax) * uz + (Z - az) * ux)
                e0 = ext if s == 0 else 0.0
                e1 = ext if s == len(pts) - 2 else 0.0
                inside = (lat <= w / 2) & (al >= -e0) & (al <= L + e1)
                t = clip01(al / L)
                h = hs[s] + (hs[s + 1] - hs[s]) * t
                if terrace:
                    lo = min(hs[s], hs[s + 1])
                    h = np.clip(lo + np.floor((h - lo) / STEP_H + 0.5) * STEP_H, lo, max(hs[s], hs[s + 1]))
                d = np.where(inside, lat, np.inf)
                upd = d < best
                best = np.where(upd, d, best)
                val = np.where(upd, h, val)
            self.H = np.where(np.isfinite(best), val, self.H)
        if self.clear_stairs and (stairs or w * self.k <= NARROW_RAMP):
            self.ramps_clear.append((path(pts, w / 2 + ext + RAMP_CLEAR / self.k), sym))
        if pave is not None:
            self.pave(path(pts, w / 2), pave, sym=sym)

    def river(self, pts, bed, hw, top_hw, sym=True, smooth_pts=True):
        """a channel: bed level within hw, walls up to the ground at top_hw"""
        fn = path(pts, 0.0)
        self.water.append((fn, hw, sym))
        self.set_water(bed)
        for k in self._each(sym):
            X, Z = self._xz(k, self.X, self.Z)
            d = fn(X, Z)
            w = clip01((top_hw - d) / max(top_hw - hw, 1e-6))
            self.H = np.minimum(self.H, self.H * (1 - w) + bed * w)

    def pool(self, sdf, bed, bank, sym=True):
        """a pond: bed inside sdf, its banks blending up to the ground over
        bank metres (water inside)"""
        self.water.append((sdf, 0.0, sym))
        self.set_water(bed)
        for k in self._each(sym):
            X, Z = self._xz(k, self.X, self.Z)
            w = smooth(sdf(X, Z) / max(bank, 1e-6))
            self.H = np.minimum(self.H, bed * (1 - w) + self.H * w)

    def set_water(self, bed):
        if self.water_level is None:
            self.water_level = bed
        assert abs(self.water_level - bed) < 1e-6, "one water level per map"

    def rim(self, width, height, face, noise_amp=2.0):
        """mountain walls round the map: height over the ground, rising over
        face metres to the inner edge of a band width metres wide"""
        X, Z = self._xz(0, self.X, self.Z)
        e = np.minimum(np.minimum(X, Z), np.minimum(self.D - X, self.D - Z))
        n = noise_amp * (np.sin(X / 9.0) * np.cos(Z / 11.0) + 0.5 * np.sin((X + Z) / 5.0) + 0.7 * np.sin(X / 23.0 + Z / 31.0))
        n = (n + rot(n)) / 2
        w = clip01((width - e) / face)
        self.H = self.H + (height + n) * w
        self.rim_w = width * self.k

    def closing(self, r):
        """grey closing (dilate then erode) with a flat disc: fills notches narrower than 2r"""
        k = int(math.ceil(r / self.cell))
        offs = [(a, b) for a in range(-k, k + 1) for b in range(-k, k + 1) if (a * a + b * b) * self.cell ** 2 <= r * r]

        def red(A, fn, pad):
            P = np.pad(A, k, mode="edge")
            out = np.full_like(A, pad)
            for a, b in offs:
                out = fn(out, P[k + a:k + a + A.shape[0], k + b:k + b + A.shape[1]])
            return out
        self.H = red(red(self.H, np.maximum, -np.inf), np.minimum, np.inf)

    def fill_slots(self, sdf, depth=1.5, passes=2, sym=True, reach=1):
        """M12: inside sdf, raise every vertex that lies more than depth below both of its neighbours along X (or
        both along Z) to the lower of the two: a trench or pit one vertex wide (a V on the 3.125 m grid, too narrow
        for the navmesh, deep enough to trap a body: the slot between a switchback's legs) becomes ground level
        with its lower side. M13: reach 2 also fills pits two vertices wide (each side's height is the highest of
        its `reach` nearest vertices)"""
        inside = np.zeros(self.H.shape, bool)
        for k in self._each(sym):
            X, Z = self._xz(k, self.X, self.Z)
            inside |= sdf(X, Z) <= 0
        r = reach
        for _ in range(passes):
            P = np.pad(self.H, r, mode="edge")
            n = self.H.shape[0]

            def sh(dj, di):
                return P[r + dj:r + dj + n, r + di:r + di + n]
            up = np.max([sh(-d, 0) for d in range(1, r + 1)], axis=0)
            dn = np.max([sh(d, 0) for d in range(1, r + 1)], axis=0)
            lf = np.max([sh(0, -d) for d in range(1, r + 1)], axis=0)
            rt = np.max([sh(0, d) for d in range(1, r + 1)], axis=0)
            lift = np.maximum(np.minimum(up, dn), np.minimum(lf, rt))
            self.H = np.where(inside & (lift - self.H > depth), lift, self.H)

    def blur(self, passes=1, mask_sdf=None):
        A = self.H
        for _ in range(passes):
            P = np.pad(A, 1, mode="edge")
            A = (P[:-2, 1:-1] + P[2:, 1:-1] + P[1:-1, :-2] + P[1:-1, 2:] + 4 * P[1:-1, 1:-1]) / 8
        self.H = A

    # ---- ground materials (cells)
    def pave(self, sdf, mat, sym=True):
        v = GROUND[mat] if isinstance(mat, str) else mat
        for k in self._each(sym):
            X, Z = self._xz(k, self.CX, self.CZ)
            self.ground = np.where(sdf(X, Z) <= 0, np.uint8(v), self.ground)

    # ---- placements
    def base(self, x, z):
        x, z = x * self.k, z * self.k
        self.bases = {"A": (x, z), "B": (self.S - x, self.S - z)}

    def spawn_gate(self, x, z):
        """an extra spawn point of team A at design (x, z) (B's is its rotation): the server spreads the players
        over the base and the gates (master.json maps[].spawns), so a 100-player side does not stack on one spot"""
        self.gates.append((x * self.k, z * self.k))

    def crystal(self, cid, x, z, reserve, pair=None):
        x, z = x * self.k, z * self.k
        self.crystals.append({"id": cid, "x_m": float(x), "z_m": float(z), "reserve": reserve})
        if pair:
            self.crystals.append({"id": pair, "x_m": float(self.S - x), "z_m": float(self.S - z), "reserve": reserve})

    # ---- props (added after the terrain is final: they read the ground)
    def finish_terrain(self):
        H = (self.H + rot(self.H)) / 2
        q = np.round(H / HEIGHT_SCALE).astype(np.int64)
        q = np.minimum(q, rot(q))
        assert q.min() >= 0 and q.max() < 65536, (q.min(), q.max())
        self.q = q.astype(np.uint16)
        self.Hf = q * HEIGHT_SCALE
        self.ground = np.maximum(self.ground, rot(self.ground))

    def height_at(self, x, z):
        H, cell = self.Hf, self.cell
        x, z = np.asarray(x, float), np.asarray(z, float)
        fx = np.clip(x / cell, 0, N - 1)
        fz = np.clip(z / cell, 0, N - 1)
        ix = np.minimum(fx.astype(int), N - 2)
        iz = np.minimum(fz.astype(int), N - 2)
        tx, tz = fx - ix, fz - iz
        a = H[iz, ix] + (H[iz, ix + 1] - H[iz, ix]) * tx
        b = H[iz + 1, ix] + (H[iz + 1, ix + 1] - H[iz + 1, ix]) * tx
        return a + (b - a) * tz

    def ground_range(self, x0, z0, x1, z1):
        xs, zs = np.meshgrid(np.linspace(x0, x1, 9), np.linspace(z0, z1, 9))
        g = self.height_at(xs, zs)
        return float(g.min()), float(g.max())

    def box_prop(self, kind, x0, y0, z0, x1, y1, z1, sym=True):
        """a prop box at design corners (x and z scale by k, y is real)"""
        k = self.k
        self._add(kind, x0 * k, y0, z0 * k, x1 * k, y1, z1 * k, sym)

    def _add(self, kind, x0, y0, z0, x1, y1, z1, sym=True, extra=None):
        boxes = [(x0, z0, x1, z1)]
        if sym:
            boxes.append((self.S - x1, self.S - z1, self.S - x0, self.S - z0))
        for (a, b, c, d) in boxes:
            p = {"kind": kind, "min": [round(a, 3), round(y0, 3), round(b, 3)], "max": [round(c, 3), round(y1, 3), round(d, 3)]}
            if extra:
                p.update(extra)
            self.props.append(p)

    def bridge(self, x0, z0, x1, z1, top=None, rail_h=1.2, sym=True, rails=True):
        """a deck from (x0, z0) to (x1, z1) (an axis-aligned box); top = deck
        top (default: the higher abutment + 0.12). Design coordinates: the
        length scales by k, the width by wk"""
        alongX = (x1 - x0) >= (z1 - z0)
        k, wk = self.k, self.wk
        if k == 1.0:
            pass
        elif alongX:
            zc, hz = (z0 + z1) / 2 * k, (z1 - z0) / 2 * wk
            x0, x1, z0, z1 = x0 * k, x1 * k, zc - hz, zc + hz
        else:
            xc, hx = (x0 + x1) / 2 * k, (x1 - x0) / 2 * wk
            x0, x1, z0, z1 = xc - hx, xc + hx, z0 * k, z1 * k
        if top is None:
            if alongX:
                zc = (z0 + z1) / 2
                top = max(float(self.height_at(x0 - 0.5, zc)), float(self.height_at(x1 + 0.5, zc))) + 0.12
            else:
                xc = (x0 + x1) / 2
                top = max(float(self.height_at(xc, z0 - 0.5)), float(self.height_at(xc, z1 + 0.5))) + 0.12
        # both ends must meet the ground within a step (M8: a deck left
        # hanging over one bank is a one-way drop)
        if alongX:
            zc = (z0 + z1) / 2
            ends = [float(self.height_at(x0 - 0.5, zc)), float(self.height_at(x1 + 0.5, zc))]
        else:
            xc = (x0 + x1) / 2
            ends = [float(self.height_at(xc, z0 - 0.5)), float(self.height_at(xc, z1 + 0.5))]
        for e in ends:
            if abs(top - e) > STEP_UP + 0.15:
                self.notes.append(f"BRIDGE ({x0:.0f},{z0:.0f})-({x1:.0f},{z1:.0f}) deck {top:.2f}: an end at {e:.2f}")
        self._add("bridge", x0, top - 0.6, z0, x1, top, z1, sym)
        if rails:
            t = 0.3
            if alongX:
                self._add("railing", x0 + 1.5, top, z0, x1 - 1.5, top + rail_h, z0 + t, sym)
                self._add("railing", x0 + 1.5, top, z1 - t, x1 - 1.5, top + rail_h, z1, sym)
            else:
                self._add("railing", x0, top, z0 + 1.5, x0 + t, top + rail_h, z1 - 1.5, sym)
                self._add("railing", x1 - t, top, z0 + 1.5, x1, top + rail_h, z1 - 1.5, sym)
        return top

    def rock(self, x, z, w, d, h, sym=True):
        x, z = x * self.k, z * self.k
        lo, hi = self.ground_range(x - w / 2, z - d / 2, x + w / 2, z + d / 2)
        self._add("rock", x - w / 2, lo - 0.3, z - d / 2, x + w / 2, hi + h, z + d / 2, sym)

    def solid(self, kind, x, z, w, d, h, sym=True, sink=0.25, extra=None):
        """a box standing on the lowest ground under it, h above the highest (at design x, z; real size)"""
        x, z = x * self.k, z * self.k
        lo, hi = self.ground_range(x - w / 2, z - d / 2, x + w / 2, z + d / 2)
        self._add(kind, x - w / 2, lo - sink, z - d / 2, x + w / 2, hi + h, z + d / 2, sym, extra)

    def wall(self, x0, z0, x1, z1, h, sym=True, kind="wall"):
        """design corners: the long side scales by k, the thickness stays"""
        k = self.k
        if k == 1.0:
            pass
        elif x1 - x0 >= z1 - z0:
            zc, hz = (z0 + z1) / 2 * k, (z1 - z0) / 2
            x0, x1, z0, z1 = x0 * k, x1 * k, zc - hz, zc + hz
        else:
            xc, hx = (x0 + x1) / 2 * k, (x1 - x0) / 2
            x0, x1, z0, z1 = xc - hx, xc + hx, z0 * k, z1 * k
        lo, hi = self.ground_range(x0, z0, x1, z1)
        self._add(kind, x0, lo - 0.25, z0, x1, hi + h, z1, sym)

    def scatter(self, kind, n, w, h, seed, accept, spacing=4.0, keep=()):
        """n props of kind (w x w footprint, h tall) at random points of team
        A's half that accept(x, z, ground) allows, on gentle unpaved ground,
        spacing metres apart and clear of keep [(x, z, r)] (and their
        rotations: everything is placed symmetrically). accept and keep take
        design coordinates; spacing is real"""
        k = self.k
        keep = [(a * k, b * k, r * k) for (a, b, r) in keep]
        rng = np.random.default_rng(seed)
        steep = self.steep_cells(1.0, 0.7)
        placed = []
        tries = 0
        while len(placed) < n and tries < n * 200:
            tries += 1
            x, z = rng.uniform(4, self.S - 4), rng.uniform(4, self.S / 2)
            i, j = int(x / self.cell), int(z / self.cell)
            if steep[j, i] or self.ground[j, i] != 0:
                continue
            g = float(self.height_at(x, z))
            if not accept(x / k, z / k, g):
                continue
            ok = True
            for (px, pz) in placed + [(self.S - a, self.S - b) for a, b in placed]:
                if (px - x) ** 2 + (pz - z) ** 2 < spacing ** 2:
                    ok = False
                    break
            for (kx, kz, r) in list(keep) + [(self.S - a, self.S - b, r) for a, b, r in keep]:
                if (kx - x) ** 2 + (kz - z) ** 2 < r * r:
                    ok = False
                    break
            if (self.S - x - x) ** 2 + (self.S - z - z) ** 2 < spacing ** 2:
                ok = False
            if ok:
                placed.append((x, z))
                self.solid(kind, x / k, z / k, w, w, h)
        return placed

    # ---- masks
    def steep_cells(self, window, tan, margin=1.0):
        X, Z = self.CX, self.CZ
        gx = self.height_at(X + window, Z) - self.height_at(X - window, Z)
        gz = self.height_at(X, Z + window) - self.height_at(X, Z - window)
        lim = 2 * window * tan * margin
        return gx * gx + gz * gz > lim * lim

    def cells_in_box(self, p, grow):
        X, Z = self.CX, self.CZ
        return (X > p["min"][0] - grow) & (X < p["max"][0] + grow) & (Z > p["min"][2] - grow) & (Z < p["max"][2] + grow)

    def _layers(self):
        """per cell: terrain height, deck top (nan: no deck), steep, blocked"""
        hc = self.height_at(self.CX, self.CZ)
        steep = self.steep_cells(RADIUS, WALK_TAN, margin=SLOPE_MARGIN)
        steep = steep | rot(steep)
        block = np.zeros((GRID, GRID), bool)
        deck = np.full((GRID, GRID), np.nan)
        for p in self.props:
            if p["kind"] == "bridge":
                m = self.cells_in_box(p, -0.05)
                deck = np.where(m, np.fmax(deck, p["max"][1]), deck)
            elif p["kind"] != "railing":
                # a box high over the ground (a belfry roof) blocks nothing under it
                block |= self.cells_in_box(p, RADIUS) & (p["min"][1] < hc + TUNING["capsule_height"] + 0.2)
        return hc, deck, steep, block

    def _reach(self, hc, deck, steep, block):
        """Reachability over two layers (0 terrain, 1 deck). Forward: from
        the bases, walking (up to the slope/step rule), falling any height,
        sliding down steep ground. Backward: the walk nodes that can walk
        back to a base. Returns (forward walk nodes, backward nodes) as
        [2, GRID, GRID] bool arrays."""
        cell = self.cell
        has_deck = ~np.isnan(deck)
        hgt = np.stack([hc, np.where(has_deck, deck, -1e9)])
        walk = np.stack([~steep & ~block, has_deck])
        slide = np.stack([steep & ~block, np.zeros_like(steep)])
        lim = [cell * WALK_TAN + STEP_UP, cell * math.sqrt(2) * WALK_TAN + STEP_UP]
        moves = [(di, dj, 1 if di and dj else 0) for dj in (-1, 0, 1) for di in (-1, 0, 1) if di or dj]

        def ok_edge(la, ja, ia, lb, jb, ib, diag):
            dh = hgt[lb, jb, ib] - hgt[la, ja, ia]
            if slide[la, ja, ia]:
                return dh <= 0.05
            if walk[lb, jb, ib]:
                return dh <= lim[diag]
            return slide[lb, jb, ib] and dh <= 0.05

        def nbrs(l, j, i):
            for di, dj, diag in moves:
                ni, nj = i + di, j + dj
                if not (0 <= ni < GRID and 0 <= nj < GRID):
                    continue
                for nl in (0, 1):
                    if walk[nl, nj, ni] or slide[nl, nj, ni]:
                        yield nl, nj, ni, diag
            ol = 1 - l
            if walk[ol, j, i] and abs(hgt[ol, j, i] - hgt[l, j, i]) <= STEP_UP:
                yield ol, j, i, 0

        starts = [(0, int(z / cell), int(x / cell)) for (x, z) in self.bases.values()]
        fwd = np.zeros((2, GRID, GRID), bool)
        q = deque()
        for s in starts:
            fwd[s] = True
            q.append(s)
        while q:
            l, j, i = q.popleft()
            for nl, nj, ni, diag in nbrs(l, j, i):
                if fwd[nl, nj, ni]:
                    continue
                if nl != l and nj == j and ni == i:
                    good = True
                else:
                    good = ok_edge(l, j, i, nl, nj, ni, diag)
                if good:
                    fwd[nl, nj, ni] = True
                    q.append((nl, nj, ni))
        back = np.zeros((2, GRID, GRID), bool)
        q = deque()
        for s in starts:
            back[s] = True
            q.append(s)
        while q:
            l, j, i = q.popleft()
            # predecessors: walk nodes p with an edge p -> (l, j, i) (edges are local, so the
            # neighbour set is the same)
            for pl, pj, pi, diag in nbrs(l, j, i):
                # a walk node, or a steep one a body slides down from
                if back[pl, pj, pi] or not (walk[pl, pj, pi] or slide[pl, pj, pi]):
                    continue
                if pl != l and pj == j and pi == i:
                    good = True
                else:
                    good = ok_edge(pl, pj, pi, l, j, i, diag)
                if good:
                    back[pl, pj, pi] = True
                    q.append((pl, pj, pi))
        return fwd & walk, back

    def build_masks(self):
        hc, deck, steep, block = self._layers()
        fwd, back = self._reach(hc, deck, steep, block)
        trap = (fwd & ~back).any(axis=0)
        self.trap = trap
        if trap.sum() > 0:
            js, is_ = np.nonzero(trap)
            pts = sorted({(round((i + 0.5) * self.cell), round((j + 0.5) * self.cell)) for j, i in zip(js, is_)})
            self.notes.append(f"TRAP cells {int(trap.sum())}: e.g. {pts[:16]}")
        playable = (fwd & back).any(axis=0)
        playable &= rot(playable)
        is_deck = ~np.isnan(deck)
        X, Z = self.CX, self.CZ
        water = np.zeros((GRID, GRID), bool)
        for fn, hw, sym in self.water:
            for k in self._each(sym):
                XX, ZZ = self._xz(k, X, Z)
                water |= fn(XX, ZZ) <= hw
        if self.water_level is not None:
            water &= hc <= self.water_level + 0.35
        water &= playable
        water &= rot(water)
        gentle = ~self.steep_cells(BUILD_WINDOW, BUILD_TAN, margin=SLOPE_MARGIN)
        clear = np.ones((GRID, GRID), bool)
        for p in self.props:
            clear &= ~self.cells_in_box(p, PROP_CLEAR)
        for c in self.crystals:
            clear &= np.hypot(X - c["x_m"], Z - c["z_m"]) > CRYSTAL_CLEAR
        for (x, z) in self.bases.values():
            clear &= ~((np.abs(X - x) < BASE_CLEAR) & (np.abs(Z - z) < BASE_CLEAR))
        for fn, sym in self.ramps_clear:
            for k in self._each(sym):
                XX, ZZ = self._xz(k, X, Z)
                clear &= fn(XX, ZZ) > 0
        buildable = playable & ~water & gentle & clear & ~is_deck
        buildable &= rot(buildable)
        spawn = np.zeros((GRID, GRID), bool)
        for (x, z) in self.bases.values():
            spawn |= np.hypot(X - x, Z - z) <= SPAWN_R
        for (x, z) in self.gates:
            spawn |= np.hypot(X - x, Z - z) <= self.gate_r
            spawn |= np.hypot(X - (self.S - x), Z - (self.S - z)) <= self.gate_r
        spawn &= playable & ~is_deck
        spawn &= rot(spawn)
        e = np.minimum(np.minimum(X, Z), np.minimum(self.S - X, self.S - Z))
        extra = (steep | block) & ~playable & (e > getattr(self, "rim_w", 0.0))
        extra &= rot(extra)
        self.masks = dict(playable=playable, buildable=buildable, water=water, spawn=spawn, extra=extra, deck=is_deck)
        self.debug_view(steep)
        for t, (x, z) in self.bases.items():
            assert playable[int(z / self.cell), int(x / self.cell)], f"base {t} not playable"
        for c in self.crystals:
            i, j = int(c["x_m"] / self.cell), int(c["z_m"] / self.cell)
            assert playable[j, i], f"crystal {c['id']} not playable"
        for (x, z) in self.gates:
            assert spawn[int(z / self.cell), int(x / self.cell)], f"spawn gate {(x, z)} not on spawn ground"
        if self.water_level is not None and water.any():
            hw = hc[water]
            assert hw.max() - hw.min() < 0.6, f"water levels {hw.min():.2f}..{hw.max():.2f}"
        return self.masks

    def debug_view(self, steep):
        """scratch top view: shade, playable (green tint), steep (dark), traps (red), decks (brown)"""
        d = os.environ.get("WARMAP_DEBUG")
        if not d:
            return
        hc = self.height_at(self.CX, self.CZ)
        gx = np.gradient(hc, axis=1)
        gz = np.gradient(hc, axis=0)
        sh = np.clip(0.75 + (-gx * 0.6 - gz * 0.4) * 0.5, 0.3, 1.2)
        t = (hc - hc.min()) / max(1e-6, hc.max() - hc.min())
        img = np.stack([0.4 + 0.5 * t, 0.45 + 0.4 * t, 0.35 + 0.3 * t], -1) * sh[..., None]
        mk = self.masks
        img = np.where(mk["playable"][..., None], img * np.array([0.85, 1.1, 0.85]), img * 0.5)
        img = np.where(mk["water"][..., None], np.array([0.25, 0.45, 0.8]), img)
        img = np.where(mk["deck"][..., None], np.array([0.65, 0.45, 0.25]), img)
        img = np.where(self.trap[..., None], np.array([1.0, 0.1, 0.1]), img)
        for p in self.props:
            if p["kind"] not in ("bridge", "railing"):
                img = np.where(self.cells_in_box(p, 0)[..., None], np.array([0.2, 0.2, 0.2]), img)
        im = Image.fromarray((np.clip(img, 0, 1) * 255).astype(np.uint8)).resize((GRID * 3, GRID * 3), Image.NEAREST)
        os.makedirs(d, exist_ok=True)
        im.save(os.path.join(d, self.id + "_debug.png"))

    # ---- output
    def runs(self, mask):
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

    def write(self):
        out = os.path.join(ROOT, "maps", self.id)
        os.makedirs(out, exist_ok=True)
        mk = self.masks
        Image.fromarray(self.q).save(os.path.join(out, "height.png"))
        rgba = np.zeros((GRID, GRID, 4), np.uint8)
        for ch, name in enumerate(("playable", "buildable", "water", "spawn")):
            rgba[..., ch] = np.where(mk[name], 255, 0)
        Image.fromarray(rgba).save(os.path.join(out, "masks.png"))
        ground = np.where(mk["playable"] | mk["extra"], self.ground, 0).astype(np.uint8)
        ground = np.maximum(ground, rot(ground))
        Image.fromarray(ground).save(os.path.join(out, "ground.png"))
        look = dict(self.look)
        look["ground"] = True
        meta = {"id": self.id, "size": self.S, "grid": GRID, "heightScale": HEIGHT_SCALE,
                "symmetry": "rotate180", "look": look, "territoryExtra": self.runs(mk["extra"])}
        if "decor" in mk and mk["decor"].any():
            meta["decor"] = self.runs(mk["decor"])
        with open(os.path.join(out, "meta.json"), "w", encoding="utf-8") as f:
            json.dump(meta, f, separators=(",", ":"), ensure_ascii=False)
            f.write("\n")
        with open(os.path.join(out, "props.json"), "w", encoding="utf-8") as f:
            json.dump(self.props, f, indent=1)
            f.write("\n")
        self.upsert_master()
        H = self.Hf
        print(f"{self.id}: height {H.min():.2f}..{H.max():.2f} m; playable {mk['playable'].sum()} cells "
              f"({100 * mk['playable'].mean():.0f}%), water {mk['water'].sum()}, buildable {mk['buildable'].sum()}, "
              f"props {len(self.props)}, traps {int(self.trap.sum())}")
        for n in self.notes:
            print("  " + n)

    def upsert_master(self):
        m = json.loads(open(os.path.join(ROOT, "data", "master.json"), encoding="utf-8").read())
        b = self.bases
        entry = {"id": self.id, "terrain_id": self.id, "name": self.name, "mode_id": self.mode_id,
                 "size_m": int(self.S), "description": self.description,
                 "bases": [{"team": "A", "x_m": float(b["A"][0]), "z_m": float(b["A"][1])},
                           {"team": "B", "x_m": float(b["B"][0]), "z_m": float(b["B"][1])}],
                 "crystals": self.crystals, "enabled": True, "geometry_status": "generated"}
        if self.gates:
            entry["spawns"] = [{"team": t, "x_m": float(x), "z_m": float(z)} for t in ("A", "B")
                               for (x, z) in (self.gates if t == "A" else [(self.S - a, self.S - b) for a, b in self.gates])]
        for k, v in enumerate(m["maps"]):
            if v["id"] == self.id:
                m["maps"][k] = entry
                break
        else:
            m["maps"].append(entry)
        write_master(os.path.join(ROOT, "data", "master.json"), m)

    def build(self):
        self.finish_terrain()

    def done(self):
        self.build_masks()
        if self.look.get("theme") and self.dress_opts is not None:
            self.dress_field()
        self.write()

    def dress_field(self):
        """M11: groves, rocks, ruins, hamlets... inside the battlefield (dresslib), the masks rebuilt with them, and the
        decor plots (unbuildable)"""
        from dresslib import Dresser
        m0 = {k: v.copy() for k, v in self.masks.items()}
        base_props = list(self.props)
        ramps = None
        if self.ramps_clear:
            ramps = np.zeros((GRID, GRID), bool)
            for fn, sym in self.ramps_clear:
                for k in self._each(sym):
                    XX, ZZ = self._xz(k, self.CX, self.CZ)
                    ramps |= fn(XX, ZZ) <= 0
            ramps |= rot(ramps)

        def masks_fn(props):
            self.props = props
            mk = dict(self.build_masks())
            mk["trap_n"] = int(self.trap.sum())
            return mk
        d = Dresser(self, self.look["theme"], m0, masks_fn, ramps=ramps, opts=self.dress_opts)
        sp, mk, decor = d.run()
        self.props = base_props + sp
        self.build_masks()
        self.masks["buildable"] &= ~decor
        self.masks["decor"] = decor
        self.notes += d.notes

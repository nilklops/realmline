#!/usr/bin/env python3
"""Render previews of a generated map (no external services).

  python3 -I tools/mapgen/preview.py [maps/twin_river_5]

Writes into the map directory:
  preview_top.png      top-down: height shading + contours (2 m), water,
                       non-playable (dark), playable-but-not-buildable
                       (orange hatch), spawn (white), props, bases with
                       base_radius ring, crystals, 8×8 tactical grid.
  preview_oblique_a.png, preview_oblique_b.png
                       3D views from behind base A (looking east) and from
                       the south-east; heights ×1.5.
A map without an entry in master.json (a spots.json map) draws the places of its
spots.json instead of bases and crystals (no build hatch), and its oblique
views look north-east from the south-west (a) and north-west from the
south-east (b).
"""
import json
import math
import os
import sys

import numpy as np
from PIL import Image, ImageDraw

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
MAP_DIR = sys.argv[1] if len(sys.argv) > 1 else os.path.join(ROOT, "maps", "twin_river_5")
PX = 4  # pixels per cell on the top view


def load():
    meta = json.load(open(os.path.join(MAP_DIR, "meta.json"), encoding="utf-8"))
    props = json.load(open(os.path.join(MAP_DIR, "props.json"), encoding="utf-8"))
    master = json.load(open(os.path.join(ROOT, "data", "master.json"), encoding="utf-8"))
    mdef = next((m for m in master["maps"] if m["id"] == meta["id"]), None)
    if mdef is None:
        spots = json.load(open(os.path.join(MAP_DIR, "spots.json"), encoding="utf-8"))
        mdef, mode = spot_markers(spots), None
    else:
        mode = next(m for m in master["modes"] if m["id"] == mdef["mode_id"])
    h = np.asarray(Image.open(os.path.join(MAP_DIR, "height.png"))).astype(np.float64) * meta["heightScale"]
    mk = np.asarray(Image.open(os.path.join(MAP_DIR, "masks.png")).convert("RGBA")) >= 128
    gp = os.path.join(MAP_DIR, "ground.png")
    mdef["ground"] = np.asarray(Image.open(gp)) if os.path.exists(gp) else None
    return meta, props, mdef, mode, h, mk


PROP_COLOURS = {"bridge": (165, 115, 65), "railing": (110, 75, 40), "rock": (135, 135, 140),
                "house": (196, 170, 140), "tower": (170, 160, 150), "gate": (150, 140, 130), "pillar": (175, 170, 160),
                "wall": (160, 150, 135), "board": (120, 80, 45),
                "inn": (214, 150, 110), "armory": (200, 70, 60), "workshop": (230, 120, 30), "lamp": (60, 60, 60),
                "stall": (230, 210, 120), "tree": (40, 95, 45), "hedge": (60, 120, 55), "bench": (120, 85, 50),
                "crate": (150, 110, 60), "barrel": (125, 85, 50), "fountain": (120, 170, 210), "well": (120, 150, 170),
                "rack": (90, 90, 100), "stand": (90, 90, 100), "anvil": (50, 50, 55), "workbench": (140, 100, 60),
                "trough": (100, 130, 160), "logpile": (120, 80, 40), "orepile": (95, 90, 95),
                # W1: interior walls (dark), furniture, the onsen and the dressing
                "iwall": (90, 60, 45), "counter": (150, 105, 60), "bar": (110, 70, 40), "shelf": (130, 95, 60),
                "table": (160, 115, 70), "chair": (140, 100, 60), "stool": (140, 100, 60), "fireplace": (120, 110, 105),
                "forge": (90, 80, 80), "grindstone": (140, 140, 140), "cask": (125, 85, 50), "lockers": (170, 140, 95),
                "planter": (210, 90, 120), "cart": (150, 110, 60), "banner": (40, 150, 120), "signpost": (110, 75, 40),
                "stonelantern": (190, 185, 170), "fence": (150, 170, 80), "blossom": (235, 170, 200),
                "gardenpine": (40, 85, 50), "bathrock": (120, 115, 105), "spout": (130, 160, 80), "tubs": (170, 120, 70)}
SPOT_COLOURS = {"gate": (235, 60, 60), "wardrobe": (190, 90, 255), "board": (255, 200, 40), "spawn": (60, 120, 255),
                "armory": (255, 255, 255), "workshop": (255, 140, 0), "inn": (255, 120, 160)}
# ground.png materials (spots maps): stone flags, cobbled street, gravel lane
GROUND_COLOURS = {1: (196, 188, 166), 2: (150, 146, 138), 3: (178, 156, 118)}


def spot_markers(spots):
    """A spots.json map's spots as a stand-in map def: no bases or crystals, markers."""
    marks = [(name, spots[name][0], spots[name][1]) for name in ("gate", "wardrobe", "board", "armory", "workshop", "inn") if name in spots]
    marks += [("spawn", x, z) for x, z in spots["spawn"]]
    return {"bases": [], "crystals": [], "markers": marks, "plaza": spots["plaza"]}


def ramp(t):
    """Height colour ramp: low green -> mid olive -> high sand."""
    stops = np.array([[70, 110, 62], [118, 140, 72], [176, 160, 104], [214, 200, 160]], float)
    t = np.clip(t, 0, 1) * (len(stops) - 1)
    i = np.minimum(t.astype(int), len(stops) - 2)
    f = (t - i)[..., None]
    return stops[i] * (1 - f) + stops[i + 1] * f


def hillshade(h, cell):
    gz, gx = np.gradient(h, cell)
    n = np.dstack([-gx, np.ones_like(h), -gz])
    n /= np.linalg.norm(n, axis=2, keepdims=True)
    light = np.array([-0.5, 0.75, -0.45])
    light /= np.linalg.norm(light)
    return np.clip(n @ light, 0, 1)


def cell_colours(meta, h, mk, ground=None):
    """Colour per cell (G×G×3) and the cell-centre heights."""
    g = meta["grid"]
    hc = (h[:-1, :-1] + h[1:, :-1] + h[:-1, 1:] + h[1:, 1:]) / 4
    lo, hi = hc.min(), hc.max()
    col = ramp((hc - lo) / (hi - lo))
    shade = hillshade(hc, meta["size"] / g)
    col *= (0.45 + 0.75 * shade)[..., None]
    play, build, water, spawn = mk[..., 0], mk[..., 1], mk[..., 2], mk[..., 3]
    col[~play] = col[~play] * 0.45 + np.array([60, 40, 35]) * 0.55
    col[water] = col[water] * 0.25 + np.array([50, 110, 190]) * 0.75
    if ground is not None:
        for mat, c in GROUND_COLOURS.items():
            on = ground == mat
            col[on] = col[on] * 0.25 + np.array(c) * 0.75 * (0.45 + 0.75 * shade[on])[..., None] / 1.0
    return np.clip(col, 0, 255), hc


def top_view(meta, props, mdef, mode, h, mk):
    g, size = meta["grid"], meta["size"]
    col, hc = cell_colours(meta, h, mk, mdef.get("ground"))
    img = np.repeat(np.repeat(col, PX, 0), PX, 1)
    play, build, water, spawn = mk[..., 0], mk[..., 1], mk[..., 2], mk[..., 3]
    # hatch playable dry cells that are not buildable
    nb = np.repeat(np.repeat(play & ~build & ~water, PX, 0), PX, 1)
    yy, xx = np.mgrid[0:g * PX, 0:g * PX]
    hatch = nb & ((xx + yy) % 8 < 2) & (mode is not None)  # a spots map has no building
    img[hatch] = img[hatch] * 0.4 + np.array([255, 150, 40]) * 0.6
    # contours every 2 m
    lev = np.floor(np.repeat(np.repeat(hc, PX, 0), PX, 1) / 2.0)
    edge = np.zeros_like(lev, bool)
    edge[:, 1:] |= lev[:, 1:] != lev[:, :-1]
    edge[1:, :] |= lev[1:, :] != lev[:-1, :]
    img[edge] *= 0.55
    im = Image.fromarray(img.astype(np.uint8))
    d = ImageDraw.Draw(im)
    s = g * PX / size  # pixels per metre
    # spawn outline
    sp = np.repeat(np.repeat(spawn, PX, 0), PX, 1)
    e = sp & ~(np.roll(sp, 1, 0) & np.roll(sp, -1, 0) & np.roll(sp, 1, 1) & np.roll(sp, -1, 1))
    arr = np.asarray(im).copy()
    arr[e] = [255, 255, 255]
    im = Image.fromarray(arr)
    d = ImageDraw.Draw(im)
    # tactical 8×8 grid
    for k in range(1, 8):
        p = k * size / 8 * s
        d.line([(p, 0), (p, g * PX)], fill=(255, 255, 255), width=1)
        d.line([(0, p), (g * PX, p)], fill=(255, 255, 255), width=1)
    for k in range(8):
        d.text((k * size / 8 * s + 3, 2), "ABCDEFGH"[k], fill=(255, 255, 255))
        d.text((3, k * size / 8 * s + 3), str(k + 1), fill=(255, 255, 255))
    for p in props:
        box = [p["min"][0] * s, p["min"][2] * s, p["max"][0] * s, p["max"][2] * s]
        c = {"bridge": (150, 100, 55), "railing": (90, 60, 30), "rock": (120, 120, 125)}.get(p["kind"]) \
            or PROP_COLOURS.get(p["kind"], (200, 0, 200))
        d.rectangle(box, fill=c, outline=(20, 20, 20))
    for name, x, z in mdef.get("markers", []):
        x, z, c = x * s, z * s, SPOT_COLOURS[name]
        d.ellipse([x - 7, z - 7, x + 7, z + 7], fill=c, outline=(255, 255, 255), width=2)
        if name != "spawn":
            d.text((x + 10, z - 6), name, fill=(255, 255, 255))
    if "plaza" in mdef:
        x, z, r = (v * s for v in mdef["plaza"])
        d.ellipse([x - r, z - r, x + r, z + r], outline=(255, 255, 255), width=2)
    rad = mode["base_radius_m"] * s if mode else 0
    for b in mdef["bases"]:
        x, z = b["x_m"] * s, b["z_m"] * s
        c = (60, 120, 255) if b["team"] == "A" else (235, 60, 60)
        d.ellipse([x - rad, z - rad, x + rad, z + rad], outline=c, width=3)
        d.rectangle([x - 16, z - 16, x + 16, z + 16], fill=c, outline=(255, 255, 255), width=2)
        d.text((x - 3, z - 6), b["team"], fill=(255, 255, 255))
    for c in mdef["crystals"]:
        x, z = c["x_m"] * s, c["z_m"] * s
        d.polygon([(x, z - 14), (x + 10, z), (x, z + 14), (x - 10, z)], fill=(190, 90, 255), outline=(255, 255, 255))
        d.text((x + 12, z - 6), c["id"], fill=(255, 255, 255))
    legend = (f"ring=base {mode['base_radius_m']} m" if mode else
              "ring=plaza  red=gate purple=wardrobe yellow=board blue=spawns")
    d.text((8, g * PX - 16), f"{meta['id']}  {size:.0f} m  hatch=not buildable  dark=not playable  "
           f"white=spawn  {legend}  contours 2 m", fill=(255, 255, 255))
    im.save(os.path.join(MAP_DIR, "preview_top.png"))


def oblique(meta, props, mdef, h, mk, yaw_deg, pitch_deg, name, exag=1.5, W=1400, H=900):
    g, size = meta["grid"], meta["size"]
    n = g + 1
    up = 4
    m = (n - 1) * up + 1
    t = np.linspace(0, n - 1, m)
    i0 = np.minimum(t.astype(int), n - 2)
    f = t - i0
    hr = h[:, i0] * (1 - f) + h[:, i0 + 1] * f
    hh = hr[i0, :] * (1 - f)[:, None] + hr[i0 + 1, :] * f[:, None]
    xs = t * size / (n - 1)
    X, Z = np.meshgrid(xs, xs)
    col, _ = cell_colours(meta, h, mk, mdef.get("ground"))
    ci = np.minimum((xs / size * g).astype(int), g - 1)
    C = col[ci[:, None], ci[None, :]]
    # vertical fill for steep faces: extra points down to the lowest neighbour
    lowest = hh.copy()
    for a, b in ((1, 0), (-1, 0), (0, 1), (0, -1)):
        lowest = np.minimum(lowest, np.roll(np.roll(hh, a, 0), b, 1))
    drop = hh - lowest
    k = np.clip(np.ceil(drop / 0.2).astype(int), 0, 60).ravel()
    PXs, PYs, PZs, PCs = [X.ravel()], [hh.ravel()], [Z.ravel()], [C.reshape(-1, 3)]
    rep = np.repeat(np.arange(k.size), k)
    if rep.size:
        step = np.concatenate([np.arange(1, kk + 1) for kk in k[k > 0]]) * 0.2
        PXs.append(X.ravel()[rep]); PZs.append(Z.ravel()[rep])
        PYs.append(hh.ravel()[rep] - step)
        PCs.append(C.reshape(-1, 3)[rep] * 0.6)
    # prop boxes: sample every face
    for p in props:
        (x0, y0, z0), (x1, y1, z1) = p["min"], p["max"]
        base = PROP_COLOURS.get(p["kind"], (255, 0, 255))
        sp = 0.15
        ax = np.arange(x0, x1 + 1e-6, sp); ay = np.arange(y0, y1 + 1e-6, sp); az = np.arange(z0, z1 + 1e-6, sp)
        faces = []
        a, b = np.meshgrid(ax, az); faces.append((a, np.full_like(a, y1), b, 1.0))
        a, b = np.meshgrid(ax, az); faces.append((a, np.full_like(a, y0), b, 0.35))
        a, b = np.meshgrid(ax, ay); faces += [(a, b, np.full_like(a, z0), 0.7), (a, b, np.full_like(a, z1), 0.7)]
        a, b = np.meshgrid(az, ay); faces += [(np.full_like(a, x0), b, a, 0.55), (np.full_like(a, x1), b, a, 0.55)]
        for fx, fy, fz, sh in faces:
            PXs.append(fx.ravel()); PYs.append(fy.ravel()); PZs.append(fz.ravel())
            PCs.append(np.tile(np.array(base) * sh, (fx.size, 1)))
    # markers: bases and crystals as tall coloured posts
    for bb in mdef["bases"]:
        _post(PXs, PYs, PZs, PCs, h, size, n, bb["x_m"], bb["z_m"], 8, (60, 120, 255) if bb["team"] == "A" else (235, 60, 60), 2.0)
    for c in mdef["crystals"]:
        _post(PXs, PYs, PZs, PCs, h, size, n, c["x_m"], c["z_m"], 5, (190, 90, 255), 0.8)
    for spot, x, z in mdef.get("markers", []):
        if spot != "spawn":
            _post(PXs, PYs, PZs, PCs, h, size, n, x, z, 5, SPOT_COLOURS[spot], 0.8)
    Px, Py, Pz = np.concatenate(PXs), np.concatenate(PYs) * exag, np.concatenate(PZs)
    Pc = np.concatenate(PCs)
    yaw, pitch = math.radians(yaw_deg), math.radians(pitch_deg)
    cx, cz = Px - size / 2, Pz - size / 2
    u = cz * math.sin(yaw) - cx * math.cos(yaw)          # screen right (x east, z south, y up)
    v = cx * math.sin(yaw) + cz * math.cos(yaw)          # away from the camera
    sy = -(v * math.sin(pitch) + Py * math.cos(pitch))
    depth = v * math.cos(pitch) - Py * math.sin(pitch)
    scale = W / (size * 1.45)
    sx = (u * scale + W / 2).astype(int)
    syi = (sy * scale + H * 0.55).astype(int)
    img = np.zeros((H, W, 3), np.float64)
    img[:] = np.array([200, 215, 230]) * np.linspace(0.75, 1.0, H)[:, None, None]
    best = np.full(H * W, np.inf)
    for dx in (0, 1):
        for dy in (0, 1):
            X2, Y2 = sx + dx, syi + dy
            ok = (X2 >= 0) & (X2 < W) & (Y2 >= 0) & (Y2 < H)
            pix = (Y2 * W + X2)[ok]
            dep = depth[ok]
            order = np.lexsort((dep, pix))
            pix_s = pix[order]
            first = np.ones(pix_s.size, bool)
            first[1:] = pix_s[1:] != pix_s[:-1]
            sel = order[first]
            pp = pix[sel]
            closer = dep[sel] < best[pp]
            best[pp[closer]] = dep[sel][closer]
            img.reshape(-1, 3)[pp[closer]] = Pc[ok][sel][closer]
    im = Image.fromarray(np.clip(img, 0, 255).astype(np.uint8))
    legend = "red=gate purple=wardrobe yellow=board" if "markers" in mdef else "blue=A red=B purple=crystals"
    ImageDraw.Draw(im).text((10, 10), f"{meta['id']} oblique yaw {yaw_deg}° pitch {pitch_deg}° heights x{exag}  {legend}", fill=(20, 20, 20))
    im.save(os.path.join(MAP_DIR, name))


def _post(PXs, PYs, PZs, PCs, h, size, n, x, z, tall, colour, r):
    i = min(int(x / size * (n - 1)), n - 1)
    j = min(int(z / size * (n - 1)), n - 1)
    g = h[j, i]
    ys = np.arange(g, g + tall, 0.1)
    for ox in np.arange(-r, r + 1e-6, 0.2):
        for oz in np.arange(-r, r + 1e-6, 0.2):
            PXs.append(np.full(ys.size, x + ox)); PZs.append(np.full(ys.size, z + oz)); PYs.append(ys)
            PCs.append(np.tile(np.array(colour, float), (ys.size, 1)))


def main():
    meta, props, mdef, mode, h, mk = load()
    top_view(meta, props, mdef, mode, h, mk)
    views = [(135, 38), (225, 45)] if "markers" in mdef else [(90, 40), (140, 35)]
    oblique(meta, props, mdef, h, mk, *views[0], "preview_oblique_a.png")
    oblique(meta, props, mdef, h, mk, *views[1], "preview_oblique_b.png")
    print("previews written to", MAP_DIR)


if __name__ == "__main__":
    main()

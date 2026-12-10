# Art style prompts (Codex image generation)

Command: `codex exec --skip-git-repo-check -s workspace-write [-i <anchor.png>] -- "Generate one image with your image generation tool. <STYLE> Subject: <subject> Save it as <name>.png in the current directory. Reply with the file path only."`
(`--` is required before the prompt when `-i` is used.) ~1–1.5 min per image; 5 in parallel is fine.

## Icon STYLE (approved in the ui-spike, 2026-12-01)
Square 1:1 fantasy game skill icon, painterly hand-painted illustration (rich oil-and-gouache brushwork, visible strokes, deep saturated colour, strong light/dark value contrast). One bold, simple central silhouette that stays readable when shrunk to 48x48 pixels; warm golden rim light on the subject; a single saturated accent colour for the effect; dark smoky charcoal-blue vignette background. Effect particles and debris are small chunky cubes (voxel fragments) to match a fine-voxel game world. Subject fills about 80% of the canvas, centred, full-bleed. No frame, no border, no text, no letters, no numbers, no UI elements, no watermark. Original design; do not imitate any existing game's icons.

With an anchor (`-i`): append "Match the painting style, palette, lighting and level of detail of the attached reference icon exactly, but with a different subject."

Rules learned in the spike: give every skill in one loadout a distinct accent colour AND a distinct shape (one subject, large); no small figures (they turn to mush at 48 px); emblems use the same vignette background as icons.

## Frames
Flat orthographic voxel-block frame with pixel-step corners, bronze/gold bevel, on a pure #00FF00 chroma-key inside and outside (keyed to alpha afterwards).

Frame STYLE (batches with `"kind": "frame"`, anchor `ART/spike/panel_frame.png`, the approved panel frame):
Square 1:1 game UI frame piece: a flat orthographic front-on voxel-block frame with pixel-step (stair-stepped square) corners and a chunky bronze/gold bevel, built from crisp square blocks; no perspective, no blur, no soft drop shadows. The frame is a hollow square ring of even thickness, about one tenth of the canvas wide, running along the canvas edge; ornaments sit only in the four corners and stay within the outer 15% of the canvas, so the straight sides can be stretched. Everything that is not frame, the empty centre and any margin outside, is one flat pure #00FF00 chroma-key green. No text, no letters, no icons, no watermark. Original design; do not imitate any existing game's UI.

With the anchor (`-i`): append "Match the block size, bevel, bronze/gold palette and corner construction of the attached reference frame exactly (its transparent areas stand for the green key), but draw the variant described."

Frame items carry `size` (px of the square webp), `slice` (the CSS `border-image` slice at that size) and `border` (the CSS border width it is drawn at). `gen.mjs` keys them with `frame.py` into `ART/frames/final/<id>.webp`; the sheet shows each 9-sliced at 300x120 and 120x40; `install.py` copies them to `client/public/ui/frames/`.

## Family notes: materials and weapons (batch 5, crafting)
- `materials` (one group): each material is one object on the usual vignette, with its own accent AND outline. Common materials are plain physical things (a jagged scrap-iron chunk, a faceted mana stone). The four element cores are glowing translucent cubes in their element colour — fire orange, ice blue, thunder yellow, poison violet — told apart by what comes off the cube (flame inside, frost spikes, lightning arcs, oozing drops), so they still differ in grey-scale.
- `weapons` (one group): one large weapon per icon, the whole weapon in frame, diagonal or upright, in its element colours (dual-element staffs show both, one per crystal or one as sparks); the weapon lies or stands alone, nothing holds it. Each weapon type keeps a distinct outline (axe, tower shield, dagger, bow, three different staff heads).
- Crafted skills go in the batch `b5-craft-skills` grouped by style, next to that style's drawn skills marked done, so their accents and shapes differ from the whole loadout.

## Batches (tools/art/batches/*.json)
```json
{ "batch": "b1-skills", "family": "skills", "anchor": "ART/spike/axe_strike.png",
  "items": [{ "id": "wind_cut", "group": "vanguard", "accent": "teal", "shape": "crescent blade of wind", "subject": "<one large subject>" }] }
```
- `group` = the set the icon must stand out in (a loadout, the status chip row): no two items of one group share an `accent` or a `shape`.
- `"done": true` = already drawn (accent/shape count as taken; never generated, still shown on the sheet).
  A done skill shared by several styles (e.g. `basic_melee`) may be listed once in each style group; any other repeated id is an error.
- `anchor` (`ART/` or `$ART/` = the art working folder: `$ART`, default `<repo>/.art`) is passed with `-i`. If it is one of the batch's own sources (e.g. `ART/statuses/src/stun.png`), that item is drawn first without a reference.
- Subjects: one large object, no figures/people; no existing-game titles (`checkBatch` refuses them).

Commands (cwd = repo):
- tests: `node --test tools/art/*.test.mjs` and `python3 -m pytest tools/art -q`
- draw + finish: `node tools/art/gen.mjs tools/art/batches/<b>.json [--jobs 5] [--redo id,…] [--only id,…]` → `ART/<family>/src/<id>.png` (old drawings move to `src/old/`), codex logs in `src/logs/`, finals `ART/<family>/final/<id>_<size>.webp`
- contact sheet: `python3 tools/art/sheet.py tools/art/batches/<b>.json` → `ART/sheets/<b>.png`
- after the user approved the sheet only: `python3 tools/art/install.py tools/art/batches/<b>.json` (copies finals into `client/public/ui/icons/<family>/`, rewrites `client/src/ui/icons.json`)

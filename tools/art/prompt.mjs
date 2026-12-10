import { existsSync, readFileSync } from 'node:fs';

// Codex icon prompts: the approved STYLE (tools/art/style.md, verbatim) and batch checks.

export const STYLE = "Square 1:1 fantasy game skill icon, painterly hand-painted illustration (rich oil-and-gouache brushwork, visible strokes, deep saturated colour, strong light/dark value contrast). One bold, simple central silhouette that stays readable when shrunk to 48x48 pixels; warm golden rim light on the subject; a single saturated accent colour for the effect; dark smoky charcoal-blue vignette background. Effect particles and debris are small chunky cubes (voxel fragments) to match a fine-voxel game world. Subject fills about 80% of the canvas, centred, full-bleed. No frame, no border, no text, no letters, no numbers, no UI elements, no watermark. Original design; do not imitate any existing game's icons.";

export const ANCHOR_SUFFIX = "Match the painting style, palette, lighting and level of detail of the attached reference icon exactly, but with a different subject.";

// Frame variants (batches with "kind": "frame"): style.md "Frame STYLE", verbatim.
export const FRAME_STYLE = "Square 1:1 game UI frame piece: a flat orthographic front-on voxel-block frame with pixel-step (stair-stepped square) corners and a chunky bronze/gold bevel, built from crisp square blocks; no perspective, no blur, no soft drop shadows. The frame is a hollow square ring of even thickness, about one tenth of the canvas wide, running along the canvas edge; ornaments sit only in the four corners and stay within the outer 15% of the canvas, so the straight sides can be stretched. Everything that is not frame, the empty centre and any margin outside, is one flat pure #00FF00 chroma-key green. No text, no letters, no icons, no watermark. Original design; do not imitate any existing game's UI.";

export const FRAME_ANCHOR_SUFFIX = 'Match the block size, bevel, bronze/gold palette and corner construction of the attached reference frame exactly (its transparent areas stand for the green key), but draw the variant described.';

// Existing-game titles that must never appear in a prompt or batch file. The
// list is kept out of the repository: ART_DENY_TITLES (comma-separated) and/or
// tools/art/deny-titles.txt (one title per line, not committed; .gitignore).
export function loadDenyTitles(env = process.env, file = new URL('./deny-titles.txt', import.meta.url)) {
  const out = (env.ART_DENY_TITLES ?? '').split(',');
  if (existsSync(file)) out.push(...readFileSync(file, 'utf8').split('\n'));
  return out.map((t) => t.trim()).filter((t) => t && !t.startsWith('#'));
}
const DENY_TITLES = loadDenyTitles();

// Small figures turn to mush at 48 px (style.md "Rules learned in the spike").
const FIGURE_WORDS = [
  'figure', 'person', 'people', 'man', 'men', 'woman', 'women', 'human', 'humanoid',
  'character', 'knight', 'warrior', 'soldier', 'hero', 'mage', 'wizard', 'witch',
  'sorcerer', 'archer', 'fighter', 'player', 'body', 'silhouette of a', 'he', 'she',
];

export function buildPrompt(item, { anchor, family }) {
  void family; // one STYLE for every icon family for now; kept for per-family wording
  return `Generate one image with your image generation tool. ${STYLE} Subject: ${item.subject}, ${item.accent} accent. ${anchor ? ANCHOR_SUFFIX : ''} Save it as ${item.id}.png in the current directory. Reply with the file path only.`;
}

export function buildFramePrompt(item, { anchor }) {
  return `Generate one image with your image generation tool. ${FRAME_STYLE} Subject: ${item.subject}. ${anchor ? FRAME_ANCHOR_SUFFIX : ''} Save it as ${item.id}.png in the current directory. Reply with the file path only.`;
}

const norm = (s) => String(s ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const wordRe = (w) => new RegExp(`\\b${escapeRe(w)}\\b`, 'i');

// Returns human-readable errors; [] means the batch may be generated.
// Items with "done": true are already drawn: their accent/shape count as taken in
// their group, but clashes between two done items are history and not reported.
export function checkBatch(batch, { denyTitles = DENY_TITLES } = {}) {
  const errs = [];
  const items = Array.isArray(batch?.items) ? batch.items : [];
  if (!batch?.batch) errs.push('batch: missing "batch" name');
  if (!batch?.family) errs.push('batch: missing "family"');
  if (!items.length) errs.push('batch: no items');
  const isFrame = batch?.kind === 'frame';
  const ids = new Map(); // id -> [{ group, done }]
  const taken = new Map(); // `${group}|accent|${value}` -> { id, done }
  for (const it of items) {
    const id = it?.id ?? '?';
    // a shared skill already drawn may be listed as taken in several loadout groups (batch 5);
    // any other repeat (one to draw, or twice in one group) is a mistake
    const seen = ids.get(id) ?? [];
    if (seen.some((s) => !(s.done && it?.done && norm(s.group) !== norm(it?.group)))) errs.push(`${id}: duplicate id`);
    ids.set(id, [...seen, { group: it?.group, done: !!it?.done }]);
    // frames: one look in several states, so accent/shape do not apply; the 9-slice numbers do
    for (const f of isFrame ? ['id', 'group', 'size', 'slice', 'border'] : ['id', 'group', 'accent', 'shape']) {
      if (!it?.[f]) errs.push(`${id}: missing "${f}"`);
    }
    if (isFrame && it?.size && it?.slice && !(it.slice * 3 < it.size)) {
      errs.push(`${id}: slice ${it.slice} leaves no stretchable middle in ${it.size} px`);
    }
    if (!it?.done && !it?.subject) errs.push(`${id}: missing "subject"`);
    for (const f of isFrame ? [] : ['accent', 'shape']) {
      if (!it?.[f]) continue;
      const key = `${norm(it.group)}|${f}|${norm(it[f])}`;
      const prev = taken.get(key);
      if (prev && !(prev.done && it.done)) {
        errs.push(`${id}: ${f} "${it[f]}" repeats ${prev.id} in group ${it.group}`);
      }
      if (!prev || !it.done) taken.set(key, { id, done: !!it.done });
    }
    if (it?.subject) {
      const hit = FIGURE_WORDS.find((w) => wordRe(w).test(it.subject));
      if (hit) errs.push(`${id}: subject mentions a figure ("${hit}"); use one large object instead`);
    }
  }
  const text = JSON.stringify(batch ?? {});
  for (const t of denyTitles) {
    if (wordRe(t).test(text)) errs.push(`batch mentions an existing-game title ("${t}")`);
  }
  return errs;
}

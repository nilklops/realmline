import { readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { bakeAll, bakeClip, checkBaked } from './bake';
import { CLIP_DEFS } from './clips';
import { BONE_NAMES, DUMMY_BONE_NAMES } from './bones';
import { clipEntry } from './library';

const files = bakeAll(CLIP_DEFS);
describe('baked clips', { timeout: 300_000 }, () => {
  it('match the code keys (run npm run bake-anim after changing a clip)', () => {
    for (const [grip, file] of Object.entries(files)) {
      const url = new URL(`./baked/${grip}.json`, import.meta.url), want = JSON.stringify(file) + '\n';
      if (process.env.BAKE_ANIM === 'write') writeFileSync(url, want);
      let cur: string | null = null;
      try { cur = readFileSync(url, 'utf8'); } catch { /* missing */ }
      expect(checkBaked(cur, want, grip)).toBeNull();
    }
  });
  it('the staleness message names the command', () => {
    expect(checkBaked('{}', '{"a":1}', 'axe')).toBe('axe.json is stale: run npm run bake-anim');
    expect(checkBaked(null, '{"a":1}', 'axe')).toBe('axe.json is stale: run npm run bake-anim');
    expect(checkBaked('x', 'x', 'axe')).toBeNull();
  });
  it('baking is deterministic', () => {
    const d = CLIP_DEFS.find((c) => c.grip === 'axe' && c.name === 'idle')!;
    expect(JSON.stringify(bakeClip(d))).toBe(JSON.stringify(bakeClip(d)));
  });
  it('carries the impact marker through unchanged', () => {
    const d = CLIP_DEFS.find((c) => c.grip === 'axe' && c.name === 'idle')!;
    const markers = { windEnd: 0.1, contact: [0.3], followEnd: 0.6, trail: [0.2, 0.6] as [number, number], impact: 0.55 };
    expect(bakeClip({ ...d, duration: 1, fps: 30, markers }).markers).toEqual(markers);
  });
  it('the library decodes them; track names are the bone contract', () => {
    expect(clipEntry('axe', 'idle').duration).toBe(2.4);
    expect(() => clipEntry('axe', 'nope')).toThrow('no clip axe:nope');
    const ok = new Set([...BONE_NAMES, ...DUMMY_BONE_NAMES].map((b) => `${b}.quaternion`).concat(['hips.position', 'arrowNock.scale']));
    for (const [grip, file] of Object.entries(files))
      for (const name of Object.keys(file.clips))
        for (const tr of clipEntry(grip as never, name).clip.tracks) expect(ok.has(tr.name), `${grip}:${name} ${tr.name}`).toBe(true);
  });
});

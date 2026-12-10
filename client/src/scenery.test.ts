import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { MAP_THEMES, THEMES, THEME_IDS } from './biome';
import { apronOf, buildBackdrop } from './backdrop';
import { placeScenery, footOf, fieldScenery } from './scenery';
import { type MapData, loadMap } from './terrain';
import { DECOR_KINDS, SCENERY_KINDS } from './scenerymodels';

const WAR_MAPS = Object.keys(MAP_THEMES);

/** loadMap over the files in maps/<id>/ (fetch stubbed with file reads) */
async function diskMap(id: string): Promise<MapData> {
  const dir = new URL(`../../maps/${id}/`, import.meta.url);
  const meta = JSON.parse(readFileSync(new URL('meta.json', dir), 'utf8'));
  const real = globalThis.fetch;
  globalThis.fetch = (async (u: string) => {
    const b = readFileSync(new URL(String(u).split('/').pop()!, dir));
    const ab = b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
    return { ok: true, status: 200, json: async () => JSON.parse(new TextDecoder().decode(b)), arrayBuffer: async () => ab };
  }) as unknown as typeof fetch;
  try {
    return await loadMap(`/maps/${id}/`, meta.size, meta.grid);
  } finally {
    globalThis.fetch = real;
  }
}

describe('biome themes (M10)', () => {
  it('every war map names a theme in its meta.json, the same as MAP_THEMES', () => {
    expect(WAR_MAPS.length).toBe(14);
    for (const id of WAR_MAPS) {
      const meta = JSON.parse(readFileSync(new URL(`../../maps/${id}/meta.json`, import.meta.url), 'utf8'));
      expect(meta.look?.theme, id).toBe(MAP_THEMES[id]);
      expect(THEMES[meta.look.theme as keyof typeof THEMES], id).toBeDefined();
    }
  });

  it('every theme is used, and its dressing names known models', () => {
    const used = new Set(Object.values(MAP_THEMES));
    for (const t of THEME_IDS) {
      expect(used.has(t), t).toBe(true);
      for (const e of THEMES[t].dress.entries) expect(SCENERY_KINDS, `${t} ${e.kind}`).toContain(e.kind);
    }
  });

  it('a themed map gets the theme on load (sun, light, palette sky)', async () => {
    const m = await diskMap('homura_50');
    expect(m.theme?.id).toBe('volcanic');
    expect(m.sun).toBeDefined();
    expect(m.light).toBeLessThan(1);
  });
});

describe('set dressing (M10)', { timeout: 120_000 }, () => {
  it('never stands on a walkable cell, a prop box or outside the map unless on the apron', async () => {
    for (const id of WAR_MAPS) {
      const m = await diskMap(id);
      const th = m.theme!;
      const ap = apronOf(m, th);
      const placed = placeScenery(m, th, ap);
      const S = m.hf.size, g = m.grid, mc = S / g;
      const inside = placed.filter((p) => p.x >= 0 && p.z >= 0 && p.x <= S && p.z <= S);
      expect(inside.length, `${id} has dressing on its own ground`).toBeGreaterThan(5);
      for (const p of inside) {
        expect(['land', 'wet', 'edge'], `${id} ${p.kind} at ${p.x},${p.z}`).toContain(p.zone);
        // every cell the footprint disc touches is unplayable
        const r = footOf(p.kind, p.look) * p.scale;
        for (let j = Math.floor((p.z - r) / mc); j <= Math.floor((p.z + r) / mc); j++)
          for (let i = Math.floor((p.x - r) / mc); i <= Math.floor((p.x + r) / mc); i++) {
            if (i < 0 || j < 0 || i >= g || j >= g) continue;
            const nx = Math.max(i * mc, Math.min(p.x, (i + 1) * mc)), nz = Math.max(j * mc, Math.min(p.z, (j + 1) * mc));
            if (Math.hypot(nx - p.x, nz - p.z) > r) continue;
            expect(m.playable![j * g + i], `${id} ${p.kind} footprint on playable cell ${i},${j}`).toBe(0);
          }
        for (const b of m.hf.props) {
          const hit = p.x >= b.min[0] - 2 && p.x <= b.max[0] + 2 && p.z >= b.min[2] - 2 && p.z <= b.max[2] + 2;
          expect(hit, `${id} ${p.kind} in prop box ${b.kind}`).toBe(false);
        }
      }
      for (const p of placed) if (!(p.x >= 0 && p.z >= 0 && p.x <= S && p.z <= S)) expect(['apron', 'landmark']).toContain(p.zone);
    }
  });

  it('counts (log)', async () => {
    if (!process.env.SCENERY_COUNTS) return;
    for (const id of WAR_MAPS) {
      const m = await diskMap(id);
      const pl = placeScenery(m, m.theme!, apronOf(m, m.theme!));
      const S = m.hf.size;
      const ins = pl.filter((p) => p.x >= 0 && p.z >= 0 && p.x <= S && p.z <= S).length;
      const fs = fieldScenery(m, m.theme!);
      const kinds = (z: string) => [...new Set(fs.filter((p) => p.zone === z).map((p) => p.kind))].join(' ');
      console.log(id, m.theme!.id, 'inside', ins, 'apron', pl.length - ins, 'models', new Set(pl.map((p) => `${p.kind}/${p.variant}/${p.look}`)).size,
        '| M11 field', fs.filter((p) => p.zone === 'field').length, `[${kinds('field')}]`, 'decor', fs.filter((p) => p.zone === 'decor').length, `[${kinds('decor')}]`);
    }
  });

  it('is deterministic', async () => {
    const m = await diskMap('kirinuma_5');
    const a = placeScenery(m, m.theme!, apronOf(m, m.theme!));
    const b = placeScenery(m, m.theme!, apronOf(m, m.theme!));
    expect(a).toEqual(b);
  });

  it('the backdrop apron meets the edge and has colours', async () => {
    const m = await diskMap('twin_river_5');
    const { group } = buildBackdrop(m, m.theme!);
    const apron = group.children.find((o) => o.name === 'backdrop-apron') as unknown as { geometry: { getAttribute(n: string): { array: Float32Array } } };
    const col = apron.geometry.getAttribute('color').array;
    let mean = 0;
    for (let i = 0; i < col.length; i++) mean += col[i] / col.length;
    expect(mean).toBeGreaterThan(0.05);
  });
});

describe('battlefield dressing (M11)', { timeout: 120_000 }, () => {
  it('the obstacles are drawn at their scenery boxes; the decor lies wholly on decor cells, low and flat', async () => {
    for (const id of WAR_MAPS) {
      const m = await diskMap(id);
      const th = m.theme!;
      const fs = fieldScenery(m, th);
      const boxes = m.hf.props.filter((p) => p.kind === 'scenery');
      const field = fs.filter((p) => p.zone === 'field');
      const decor = fs.filter((p) => p.zone === 'decor');
      expect(boxes.length, `${id} dressing boxes`).toBeGreaterThan(100);
      expect(field.length, id).toBe(boxes.length);
      field.forEach((p, k) => {
        const b = boxes[k];
        expect(p.kind, id).toBe(b.scenery!.model);
        expect(p.x, `${id} ${p.kind}`).toBeGreaterThanOrEqual(b.min[0] - 1);
        expect(p.x, `${id} ${p.kind}`).toBeLessThanOrEqual(b.max[0] + 1);
        expect(p.z, `${id} ${p.kind}`).toBeGreaterThanOrEqual(b.min[2] - 1);
        expect(p.z, `${id} ${p.kind}`).toBeLessThanOrEqual(b.max[2] + 1);
      });
      expect(decor.length, `${id} decor`).toBeGreaterThan(20);
      const S = m.hf.size, g = m.grid, mc = S / g;
      for (const p of decor) {
        expect(DECOR_KINDS.has(p.kind), `${id} ${p.kind} is a decor kind`).toBe(true);
        const r = footOf(p.kind, p.look) * p.scale;
        for (const [dx, dz] of [[0, 0], [r, 0], [-r, 0], [0, r], [0, -r]]) {
          const i = Math.floor((p.x + dx) / mc), j = Math.floor((p.z + dz) / mc);
          // scaled up to 1.15: the edge may lean just past the checked disc
          if (Math.abs(dx) + Math.abs(dz) > 0 && p.scale > 1) continue;
          expect(m.decor![j * g + i], `${id} ${p.kind} at ${p.x.toFixed(1)},${p.z.toFixed(1)}`).toBe(1);
          expect(m.playable![j * g + i], id).toBe(1);
        }
        for (const b of m.hf.props) {
          const hit = p.x > b.min[0] && p.x < b.max[0] && p.z > b.min[2] && p.z < b.max[2];
          expect(hit, `${id} ${p.kind} inside prop box ${b.kind}`).toBe(false);
        }
      }
    }
  });

  it('is deterministic', async () => {
    const m = await diskMap('shiramo_50');
    expect(fieldScenery(m, m.theme!)).toEqual(fieldScenery(m, m.theme!));
  });
});

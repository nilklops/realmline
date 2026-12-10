// Spec §2 failure criteria, measured over the whole clip library and every skinned model. This is the only
// test that asserts these limits (ruling T32: library.test.ts keeps its duration checks only).
//   MEASURE_OUT=<dir> npx vitest run src/anim/measure.test.ts   also writes <dir>/measures.json
import { mkdirSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { walkSpeedMps } from '../master';
import { STYLES } from '../voxchars';
import { GRIPS } from './bones';
import { footSlideMax, seamGapMax, skinWeightViolations, weaponInBodyCount } from './measure';
import { skinModel } from './skin';

describe('§2 failure criteria, measured', { timeout: 1_800_000 }, () => {
  it('stays within every limit', () => {
    // at5 and at125 as the plan names them; atWalk is the tuned walk speed (ruling "walk speed", 6.5 m/s)
    const m = {
      footSlide: Object.fromEntries(GRIPS.map((g) => [g, { at5: footSlideMax(g, 5), at125: footSlideMax(g, 1.25), atWalk: footSlideMax(g, walkSpeedMps()) }])),
      walkMps: walkSpeedMps(),
      seamGapMax: seamGapMax(), weaponInBody: weaponInBodyCount(), skinWeightViolations: skinWeightViolations(),
      // for the record (skin.test.ts asserts fine < 26,000 and coarse < fine / 3): team 0, per style and the dummy
      triangles: Object.fromEntries([...STYLES, 'dummy'].map((st) => {
        const dummy = st === 'dummy', style = dummy ? undefined : st;
        return [st, { fine: skinModel(style, 0, dummy, false).triangles, coarse: skinModel(style, 0, dummy, true).triangles }];
      })),
    };
    for (const g of GRIPS) {
      expect(m.footSlide[g].at5, `${g} 5 m/s`).toBeLessThanOrEqual(0.15);
      expect(m.footSlide[g].at125, `${g} 1.25 m/s`).toBeLessThanOrEqual(0.15);
      expect(m.footSlide[g].atWalk, `${g} ${m.walkMps} m/s`).toBeLessThanOrEqual(0.15);
    }
    expect(m.seamGapMax).toBeLessThanOrEqual(0.022);
    expect([m.weaponInBody, m.skinWeightViolations]).toEqual([0, 0]);
    const out = process.env.MEASURE_OUT;
    if (out) {
      mkdirSync(out, { recursive: true });
      writeFileSync(`${out}/measures.json`, JSON.stringify(m, null, 2) + '\n');
    }
  });
});

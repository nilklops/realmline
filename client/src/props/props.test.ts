import * as THREE from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { Heightfield, type Prop } from '../terrain';
import { ForgeSmoke, TOWN_GRAIN, TOWN_PROP_KINDS, TownPropsLoader, forgeSmokeAt, townModel } from './props';

type V3 = [number, number, number];

const flat = new Heightfield(new Float32Array(65 * 65).fill(10), 65, 1, 64);
const P = (kind: string, min: [number, number, number], max: [number, number, number]): Prop => ({ kind, min, max });

/** world point → the grain it falls in, filled or not */
function filledAt(m: NonNullable<ReturnType<typeof townModel>>, x: number, y: number, z: number): boolean {
  const g = TOWN_GRAIN;
  return m.grid.get(Math.floor((x - m.origin[0]) / g), Math.floor((y - m.origin[1]) / g), Math.floor((z - m.origin[2]) / g)) !== 0;
}

describe('town props', () => {
  it('draws every town kind and leaves bridge, railing and rock to the match props', () => {
    for (const k of TOWN_PROP_KINDS) expect(townModel(P(k, [20, 10, 20], [24, 13, 24.5]), flat, 0, [0, 0])).not.toBeNull();
    for (const k of ['bridge', 'railing', 'rock']) expect(townModel(P(k, [20, 10, 20], [24, 13, 24.5]), flat, 0, [0, 0])).toBeNull();
  });

  it('a house fills its collision box faces (walls on the box) and its roof stays under the box top', () => {
    const p = P('house', [20, 10, 20], [34, 16.75, 32]);
    const m = townModel(p, flat, 3, [0, 0])!;
    // the wall faces at mid wall height, away from windows and the door: the corner posts
    for (const [x, z] of [[20.05, 20.05], [33.95, 20.05], [20.05, 31.95], [33.95, 31.95]]) expect(filledAt(m, x, 12, z)).toBe(true);
    // nothing of the roof pokes above the box top except a chimney (narrow): sample the ridge line
    let above = 0;
    for (let x = 20; x < 34; x += 0.25) if (filledAt(m, x, 16.9, 26)) above++;
    expect(above).toBeLessThanOrEqual(5);
    // the roof covers the box top region (something just under the top along the ridge)
    let ridge = 0;
    for (let x = 20.5; x < 33.5; x += 0.25) if (filledAt(m, x, 16.5, 26.0)) ridge++;
    expect(ridge).toBeGreaterThan(40);
    // the foundation reaches the ground
    expect(filledAt(m, 20.05, 9.9, 25)).toBe(true);
  });

  it('a house door faces the plaza', () => {
    const p = P('house', [20, 10, 20], [34, 16.75, 32]);
    const south = townModel(p, flat, 1, [27, 60])!; // plaza to +z
    const north = townModel(p, flat, 1, [27, 0])!;
    // the door: an opening one grain deep in the middle of the long wall, at knee height
    expect(filledAt(south, 27.05, 11.5, 31.95)).toBe(false);
    expect(filledAt(south, 27.05, 11.5, 20.05)).toBe(true);
    expect(filledAt(north, 27.05, 11.5, 20.05)).toBe(false);
  });

  it('a lamp post and a board stand on the ground inside their boxes', () => {
    const lamp = townModel(P('pillar', [20, 10, 20], [21.2, 13.8, 21.2]), flat, 0, [0, 0])!;
    expect(filledAt(lamp, 20.6, 11, 20.6)).toBe(true);
    expect(filledAt(lamp, 20.6, 13.4, 20.6)).toBe(true); // the lantern
    const b = townModel(P('board', [20, 10, 20], [24, 13.15, 20.5]), flat, 0, [0, 0])!;
    expect(filledAt(b, 20.2, 10.5, 20.25)).toBe(true); // a post
    expect(filledAt(b, 22, 11.8, 20.25)).toBe(true); // the panel
  });
});

describe('town furniture and the facilities (Task 14)', () => {
  const F = (kind: string, min: V3, max: V3, face?: string): Prop => ({ kind, min, max, ...(face ? { face } : {}) }) as Prop;

  it('draws every new kind inside or around its box', () => {
    const boxes: [string, V3, V3][] = [
      ['lamp', [20, 10, 20], [20.4, 13.4, 20.4]], ['stall', [20, 10, 20], [23, 12.7, 22]], ['crate', [20, 10, 20], [20.9, 10.9, 20.9]],
      ['barrel', [20, 10, 20], [20.8, 11, 20.8]], ['fountain', [20, 10, 20], [26, 12.8, 26]], ['well', [20, 10, 20], [22.6, 12.4, 22.6]],
      ['bench', [20, 10, 20], [22.2, 10.9, 20.7]], ['hedge', [20, 10, 20], [23, 11.1, 20.7]], ['tree', [20, 10, 20], [20.9, 16.5, 20.9]],
      ['rack', [20, 10, 20], [22.4, 12.2, 20.8]], ['stand', [20, 10, 20], [21, 11.9, 21]], ['anvil', [20, 10, 20], [21.2, 10.9, 20.8]],
      ['workbench', [20, 10, 20], [22.8, 11, 21]], ['trough', [20, 10, 20], [22.4, 10.8, 20.8]], ['logpile', [20, 10, 20], [22.8, 11.4, 22.6]],
      ['orepile', [20, 10, 20], [22.2, 11.2, 22.6]], ['inn', [20, 10, 20], [37, 20.3, 32]], ['armory', [20, 10, 20], [32, 17.8, 31]],
      ['workshop', [20, 10, 20], [34, 16.3, 29]],
    ];
    for (const [k, min, max] of boxes) {
      expect(TOWN_PROP_KINDS.has(k)).toBe(true);
      const m = townModel(F(k, min, max, 's'), flat, 1, [0, 0]);
      expect(m, k).not.toBeNull();
      // something solid at the middle of the box, near the ground
      let hit = 0;
      for (let y = 10.05; y < max[1]; y += 0.125) if (filledAt(m!, (min[0] + max[0]) / 2, y, (min[2] + max[2]) / 2)) hit++;
      expect(hit, k).toBeGreaterThan(0);
    }
  });

  it('turns a front to its face: the stall counter, the bench back, the armory shopfront', () => {
    // the stall's awning is low at the front and high at the back
    const sn = townModel(F('stall', [20, 10, 20], [23, 12.7, 22], 'n'), flat, 1, [0, 0])!;
    const ss = townModel(F('stall', [20, 10, 20], [23, 12.7, 22], 's'), flat, 1, [0, 0])!;
    const awningY = (m: typeof sn, z: number) => {
      for (let y = 12.7; y > 10; y -= 0.125) if (filledAt(m, 21.5, y, z)) return y;
      return 0;
    };
    expect(awningY(sn, 20.1)).toBeLessThan(awningY(sn, 21.9));
    expect(awningY(ss, 21.9)).toBeLessThan(awningY(ss, 20.1));
    // a bench's backrest stands on the side away from its face
    const be = townModel(F('bench', [20, 10, 20], [20.7, 10.9, 22.2], 'e'), flat, 1, [0, 0])!;
    expect(filledAt(be, 20.05, 10.75, 21.1)).toBe(true); // the back at −x
    expect(filledAt(be, 20.6, 10.75, 21.1)).toBe(false); // the seat's front edge is open above the seat
    // the armory's ground floor is open on its face (racks inside, a recess), closed on the back
    const a = townModel(F('armory', [20, 10, 20], [32, 17.8, 31], 's'), flat, 1, [0, 0])!;
    expect(filledAt(a, 24, 12.2, 30.95)).toBe(false); // the open front at head height
    expect(filledAt(a, 22.25, 12.2, 20.05)).toBe(true); // the back wall (between its windows)
    const an = townModel(F('armory', [20, 10, 20], [32, 17.8, 31], 'n'), flat, 1, [0, 0])!;
    expect(filledAt(an, 24, 12.2, 20.05)).toBe(false);
    expect(filledAt(an, 22.25, 12.2, 30.95)).toBe(true);
  });

  it('the workshop: a glowing hearth inside its arch and smoke over its big chimney', () => {
    const p = F('workshop', [20, 10, 20], [34, 16.3, 29], 'n');
    const m = townModel(p, flat, 1, [0, 0])!;
    let embers = 0;
    for (const c of m.grid.data) if (c === 0xff7a1f || c === 0xffb43a || c === 0xff5214) embers++;
    expect(embers).toBeGreaterThan(20);
    const [x, y, z] = forgeSmokeAt(p, flat, [0, 0]);
    expect(y).toBeGreaterThan(16.3); // above the roof
    expect(filledAt(m, x, y - 0.3, z)).toBe(true); // the chimney is right under it
    expect(filledAt(m, x, y + 0.2, z)).toBe(false);
    // the smoke rises and stays a few puffs (one instanced mesh)
    const s = new ForgeSmoke([x, y, z]);
    expect(s.mesh.count).toBe(ForgeSmoke.N);
    expect(ForgeSmoke.puff(0, 1).off[1]).toBeGreaterThan(ForgeSmoke.puff(0, 0).off[1]);
  });

  it('a loader without workers builds every tile at once', async () => {
    const props = [F('house', [20, 10, 20], [34, 16.75, 32], 's'), F('lamp', [40, 10, 40], [40.4, 13.4, 40.4]), F('tree', [50, 10, 10], [50.9, 16, 10.9]), F('rock', [5, 10, 5], [6, 11, 6])];
    const l = new TownPropsLoader(props, flat, [0, 0], [0, 0]);
    await l.ready;
    expect(l.group.children.length).toBe(3); // tiles (0,0), (1,1), (1,0); the rock is the match's
    expect((l.group.children as THREE.LOD[]).reduce((n, c) => n + c.userData.props, 0)).toBe(3);
    l.stop();
  });
});

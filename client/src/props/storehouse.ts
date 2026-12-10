// base-camp: the team warehouse's storehouse (倉庫) at each home base — a plank store under a kawara roof in the
// team's colours, a team banner (nobori-style cloth with a white crystal) on each side of the door, and a sign hanging
// out over the door with a crate of crystals on it. Drawn in the town's voxel style from the prop's box (props.ts
// townModel: kind 'storehouse'; look 'team0' / 'team1'); the crates and barrels beside it are the town's own kinds.
// Colours are literals or derived here: no top-level reads of props.ts bindings (the props.ts ↔ storehouse.ts cycle).
import type { Heightfield, Prop } from '../terrain';
import { type Face, type Icon, type TownModel, front, hangSign, house } from './props';

/** the team colours (hud/war TEAM_COLOUR, as numbers) */
const TEAM_RGB = [0x5f9cff, 0xff7a5c];
const CLOTH_DARK = [0x2d4f8f, 0x9c3d26];
const WHITE = 0xf4f0e6;
const CRYSTAL = [0x7fd8ff, 0xbff0ff, 0x4aa8d8];
const SIGN_WOOD = 0x8a5a2a;

/** team of a warehouse piece: look 'team1' → 1, else 0 */
export const teamOfLook = (look: string | undefined): number => (look === 'team1' ? 1 : 0);

function scale(c: number, k: number, grey = 0): number {
  const ch = (s: number) => {
    const v = (c >> s) & 255;
    return Math.max(1, Math.min(255, Math.round((v * (1 - grey) + 128 * grey) * k)));
  };
  return (ch(16) << 16) | (ch(8) << 8) | ch(0);
}

/** kawara tiles in the team colour (toned down: a roof, not a flag): tile, alternate row, ridge / edge */
export function teamRoof(team: number): number[] {
  const c = TEAM_RGB[team] ?? TEAM_RGB[0];
  return [scale(c, 0.72, 0.3), scale(c, 0.64, 0.3), scale(c, 0.42, 0.25)];
}

/** the sign's icon: a crate with blue crystals standing out of it */
const SIGN: Icon = {
  rows: ['..c.c..', '.cbcbc.', '..cbc..', 'wwwwwww', 'wdwdwdw', 'wwwwwww', 'wdwdwdw'],
  pal: { c: CRYSTAL[0], b: CRYSTAL[1], w: 0xb07a3e, d: 0x6a4428 },
};

export function storehouse(p: Prop, hf: Heightfield, idx: number, face: Face): TownModel {
  const team = teamOfLook(p.look);
  const m = house(p, hf, idx, face, { wall: 'plank', roof: teamRoof(team), sign: '', chimney: 0, koshi: false, form: 'kirizuma', margin: 14, door: true });
  const f = front(m, face);
  const sill = m.y0 + 5;
  const L = f.L;
  const doorU = Math.floor(L / 2);
  const cloth = TEAM_RGB[team] ?? TEAM_RGB[0], dark = CLOTH_DARK[team] ?? CLOTH_DARK[0];
  // a banner on each side of the door: a pole-hung cloth in the team colour, a white crystal in it
  const top = sill + 21, bottom = sill + 3;
  for (const side of [-1, 1]) {
    const u0 = side < 0 ? doorU - 14 : doorU + 9;
    if (u0 < 3 || u0 + 5 > L - 3) continue;
    for (let u = u0 - 1; u <= u0 + 5; u++) f.set(u, top + 1, -1, SIGN_WOOD); // the bar it hangs from
    for (let y = bottom; y <= top; y++)
      for (let u = u0; u < u0 + 5; u++) {
        const edge = u === u0 || u === u0 + 4 || y === bottom;
        // the crystal: a diamond in the middle third
        const cy = Math.round((top + bottom) / 2) + 2, cu = u0 + 2;
        const dia = Math.abs(u - cu) + Math.abs(y - cy) * 0.5 <= 1.6;
        const tail = y === bottom && (u - u0) % 2 === 1; // a notched hem
        if (tail) continue;
        f.set(u, y, -1, dia ? (Math.abs(y - cy) < 1 ? WHITE : CRYSTAL[1]) : edge ? dark : cloth);
      }
  }
  // the sign over the door, hanging out from the wall
  hangSign(f, Math.max(3, doorU - 9), sill + 26, SIGN, SIGN_WOOD);
  // a crate of crystals by the door, inside the eaves (the glow reads from afar)
  const cu = doorU + 7;
  if (cu + 4 < L) {
    const ct = m.y0 + 9;
    for (let y = m.y0; y < ct; y++) for (let u = cu; u < cu + 4; u++) for (let v = -5; v < -1; v++) f.set(u, y, v, (u + y) % 3 ? 0x9a6e44 : 0x6a4428);
    for (const [du, dy, dv, k] of [[1, 0, -3, 0], [2, 1, -4, 1], [2, 0, -3, 2], [1, 1, -3, 1], [2, 2, -3, 0], [1, 2, -4, 1]] as const) f.set(cu + du, ct + dy, dv, CRYSTAL[k]);
  }
  return m;
}

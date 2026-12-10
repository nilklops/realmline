// The virtual stick's position → the WASD keys it holds. Movement stays 8-way
// digital like the keyboard (the sim's InputRec has no partial speed): inside
// the dead zone nothing, outside it one of 8 sectors of 45° centred on the
// 4 axes and the 4 diagonals.

/** W, A, S, D for the 8 sectors, clockwise from "right" (screen y grows down) */
const SECTORS: string[][] = [
  ['KeyD'],
  ['KeyS', 'KeyD'],
  ['KeyS'],
  ['KeyA', 'KeyS'],
  ['KeyA'],
  ['KeyW', 'KeyA'],
  ['KeyW'],
  ['KeyW', 'KeyD'],
];

/**
 * The keys held by a stick deflected to (x, y), in units of its radius
 * (x right +, y down +). Keys come in the order W, A, S, D.
 */
export function stickKeys(x: number, y: number, dead = 0.25): string[] {
  if (Math.hypot(x, y) < dead) return [];
  const sector = Math.round(Math.atan2(y, x) / (Math.PI / 4));
  return [...SECTORS[((sector % 8) + 8) % 8]];
}

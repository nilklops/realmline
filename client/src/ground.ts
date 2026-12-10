// A map's ground.png: the paved cells (stone flags, streets, lanes) of a match map, drawn by the terrain.
import { decodePNG } from './png';
import { type MapData } from './terrain';

/** ground.png materials (tools/mapgen), also the values of MapData.paved */
export const GROUND = { grass: 0, flags: 1, street: 2, lane: 3 } as const;

/**
 * A match map's ground.png (paths, plazas and stone flags) as MapData.paved; the map keeps the match's height bands. Values outside
 * the known materials count as grass. No ground: the map is left as it is.
 */
export function matchGround(map: MapData, ground: Uint8Array | null): void {
  if (!ground || ground.length !== map.grid * map.grid) return;
  const paved = new Uint8Array(ground.length);
  let any = false;
  for (let k = 0; k < ground.length; k++) {
    const v = ground[k];
    if (v >= GROUND.flags && v <= GROUND.lane) {
      paved[k] = v;
      any = true;
    }
  }
  if (any) map.paved = paved;
}

/** ground.png (8-bit grey, grid×grid) from the map's base URL, or null when the map has none */
export async function loadGround(baseUrl: string, grid: number): Promise<Uint8Array | null> {
  try {
    const r = await fetch(baseUrl + 'ground.png');
    if (!r.ok) return null;
    const img = await decodePNG(await r.arrayBuffer());
    if (img.width !== grid || img.height !== grid || img.channels !== 1) return null;
    return Uint8Array.from(img.data);
  } catch {
    return null;
  }
}

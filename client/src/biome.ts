// Biome themes (M10): each war map names one in meta.json (look.theme). A theme sets the sky (gradient, sun,
// clouds, stars), the light (sun direction and colour, how bright the unlit voxels are), the fog, the ground's
// detail (snow, sand, ash and lava cracks, moss, petals, dry cracks, cliff strata), the grass layer's cover,
// the set dressing on unwalkable cells and beyond the map edge, the backdrop past the edge and the ambient
// motion (snow, embers, ash, petals, leaves, fireflies, dust, mist, birds). Everything here is drawing only:
// nothing reaches the sim (the props, masks and heights stay as they are).
import type { SceneryKind, SceneryLook } from './scenerymodels';

export type ThemeId =
  | 'meadow' | 'birch' | 'marsh' | 'redrock' | 'terraces' | 'volcanic' | 'snow' | 'skyisles' | 'delta' | 'ruins' | 'alpine' | 'twilight';

export type TimeOfDay = 'dawn' | 'morning' | 'noon' | 'afternoon' | 'sunset' | 'dusk';

/** sky colours (#rrggbb, sRGB), the sun and the cloud layer */
export interface ThemeSky {
  zenith: string;
  horizon: string;
  /** below the horizon (the dome under the land, seen past a low edge) */
  below: string;
  /** the sun: azimuth (deg, from +x toward +z) and elevation (deg) */
  sunAz: number;
  sunEl: number;
  /** the sun's light colour (terrain warmth, the lights on the bodies) */
  sun: string;
  /** the glow round the sun's disc on the dome */
  glow: string;
  /** cloud cover 0..1 and colours (lit top, shaded underside) */
  clouds: number;
  cloudLit: string;
  cloudDark: string;
  /** star field strength 0..1 (dusk) */
  stars?: number;
  /** fog colour (also the horizon haze of the backdrop) */
  fog: string;
  /** fog distance factor (× the map's own look.fogScale) */
  fogScale: number;
  /** shadow tint of the terrain's shaded side */
  shadowTint: string;
  /** the overall brightness of the unlit voxels (terrain, grass, props): 1 at noon */
  light: number;
}

/** ground detail in the terrain shader (0 = off) */
export interface ThemeGround {
  /** snow on flat tops (and above snowLine m, more), on cliff ledges */
  snow: number;
  snowLine: number;
  /** sand near water and on low ground (bank band) */
  sand: number;
  sandColor: string;
  /** ash on the ground, glowing lava cracks in the low ground */
  ash: number;
  lava: number;
  /** dark wet moss patches */
  moss: number;
  /** small petal grains in the grass: density and colours */
  petals: number;
  petalColors: string[];
  /** dry mud cracks on bare ground */
  cracks: number;
  /** cliff strata: 4 band colours and the band height (m) */
  strata: [string, string, string, string];
  strataM: number;
  /** how strongly the strata show over the map's own rock colours 0..1 */
  strataK: number;
  /** columnar basalt joints on cliffs */
  basalt: number;
  /** moss/ivy on cliffs 0..1 (1 = as before) */
  cliffMoss: number;
}

/** the grass layer's cover (multipliers of the M5 densities, and the theme's own kinds) */
export interface ThemeCover {
  tuft: number;
  /** tuft colour pulled toward this (#rrggbb) by tuftTintK */
  tuftTint?: string;
  tuftTintK?: number;
  flower: number;
  flowers: string[];
  /** reeds at water edges */
  reed: number;
  /** ferns (forest floors), heather / dry brush (shrub, coloured shrubColor) */
  fern: number;
  shrub: number;
  shrubColor: string;
  pebble: number;
}

/** set dressing: where a kind may stand (all of them on unwalkable ground only, or past the edge) */
export type DressZone = 'land' | 'wet' | 'edge' | 'apron';
export interface DressEntry {
  kind: SceneryKind;
  look: SceneryLook;
  /** relative weight within its zone */
  w: number;
  zone: DressZone;
}

/** M11: low walk-through decor on the battlefield's decor cells (meta.json decor) */
export interface FloorEntry {
  kind: SceneryKind;
  look: SceneryLook;
  w: number;
}

export interface ThemeDress {
  /** instances per 100 m² of free unwalkable ground (rims, cliff tops) at quality high */
  density: number;
  /** M11: decor per 100 m² of decor cells at quality high, and what lies there */
  floorDensity: number;
  floor: FloorEntry[];
  /** instances per 100 m² of the apron past the edge */
  apronDensity: number;
  entries: DressEntry[];
  /** one landmark past the edge (lighthouse, a far tower) */
  landmark?: SceneryKind;
}

/** the land past the map edge */
export interface ThemeBackdrop {
  /** how the apron goes on from the edge: hills rise gently, mountains rise high, mesas step in flat tiers,
   *  sea falls to the water, clouds falls away under a sea of clouds */
  profile: 'hills' | 'mountains' | 'mesas' | 'terraces' | 'sea' | 'marsh' | 'clouds' | 'volcano';
  /** height the apron reaches far out (m above the edge) */
  rise: number;
  /** colours of the apron: low, high, rock, snow */
  low: string;
  high: string;
  rock: string;
  /** far silhouette rings: their kind, height (m) and colour (mixed into the horizon haze) */
  far: 'ridges' | 'peaks' | 'mesas' | 'volcano' | 'islands' | 'none';
  farHeight: number;
  farColor: string;
  /** a water plane to the horizon (sea, marsh, cloud sea): its colour; none = no plane */
  sea?: string;
  /** height of that plane relative to the lowest edge (m) */
  seaY?: number;
}

export interface ThemeAmbient {
  snow: number;
  embers: number;
  ash: number;
  petals: number;
  leaves: number;
  fireflies: number;
  dust: number;
  mist: number;
  birds: number;
}

export interface ThemeWater {
  color: string;
  /** flow speed of the ripples (0 = still) */
  flow: number;
  /** frozen: an ice sheet (pale, cracked, no ripples) */
  ice?: boolean;
  opacity: number;
}

export interface Theme {
  id: ThemeId;
  /** the theme's Japanese name (spec, debugging) */
  name: string;
  time: TimeOfDay;
  sky: ThemeSky;
  ground: ThemeGround;
  cover: ThemeCover;
  dress: ThemeDress;
  backdrop: ThemeBackdrop;
  ambient: ThemeAmbient;
  water: ThemeWater;
  /** palette defaults for the ground (a map's own look.palette ground keys win) */
  palette: Partial<Record<'bed' | 'bank' | 'low' | 'mid' | 'high' | 'rock' | 'rockDark', string>>;
}

const GROUND0: ThemeGround = {
  snow: 0, snowLine: 999, sand: 0, sandColor: '#d8c89a', ash: 0, lava: 0, moss: 0, petals: 0, petalColors: ['#f2f0e6'],
  cracks: 0, strata: ['#a89680', '#8f7f6c', '#b8a68e', '#7d6f60'], strataM: 0.6, strataK: 0.35, basalt: 0, cliffMoss: 1,
};
const COVER0: ThemeCover = { tuft: 1, flower: 1, flowers: ['#f2f0e6', '#f0c93a', '#e5688c', '#8f86e8'], reed: 0.4, fern: 0, shrub: 0, shrubColor: '#7d8a48', pebble: 1 };
const AMB0: ThemeAmbient = { snow: 0, embers: 0, ash: 0, petals: 0, leaves: 0, fireflies: 0, dust: 0, mist: 0, birds: 0 };

const t = (x: Omit<Theme, 'ground' | 'cover' | 'ambient'> & { ground: Partial<ThemeGround>; cover: Partial<ThemeCover>; ambient: Partial<ThemeAmbient> }): Theme => ({
  ...x,
  ground: { ...GROUND0, ...x.ground },
  cover: { ...COVER0, ...x.cover },
  ambient: { ...AMB0, ...x.ambient },
});

export const THEMES: Record<ThemeId, Theme> = {
  meadow: t({
    id: 'meadow', name: '温帯の森と草原', time: 'noon',
    sky: { zenith: '#4a88d2', horizon: '#d4e6f0', below: '#9fb59a', sunAz: 145, sunEl: 50, sun: '#fff2d8', glow: '#fff6e0', clouds: 0.45,
      cloudLit: '#ffffff', cloudDark: '#c4d0dc', fog: '#cfe0ea', fogScale: 1, shadowTint: '#5a6aa0', light: 1 },
    ground: { petals: 0.5, petalColors: ['#f2f0e6', '#f0c93a', '#e5688c', '#9b8cf0'], moss: 0.2 },
    cover: { tuft: 1.15, flower: 1.6, fern: 0.15 },
    dress: { density: 1.6, floorDensity: 5, floor: [{ kind: 'flowerbed', look: 'plain', w: 5 }, { kind: 'mushrooms', look: 'plain', w: 1 }, { kind: 'rubble', look: 'plain', w: 1 }, { kind: 'litter', look: 'plain', w: 1.5 }], apronDensity: 0.55, entries: [
      { kind: 'oak', look: 'plain', w: 5, zone: 'land' }, { kind: 'pine', look: 'plain', w: 3, zone: 'land' }, { kind: 'bush', look: 'plain', w: 4, zone: 'land' },
      { kind: 'boulder', look: 'plain', w: 1.5, zone: 'land' }, { kind: 'reeds', look: 'plain', w: 3, zone: 'wet' }, { kind: 'log', look: 'plain', w: 0.6, zone: 'land' },
      { kind: 'fence', look: 'plain', w: 0.8, zone: 'edge' }, { kind: 'hut', look: 'plain', w: 0.6, zone: 'edge' }, { kind: 'banner', look: 'plain', w: 0.3, zone: 'edge' },
      { kind: 'oak', look: 'plain', w: 5, zone: 'apron' }, { kind: 'pine', look: 'plain', w: 4, zone: 'apron' }, { kind: 'bush', look: 'plain', w: 2, zone: 'apron' },
      { kind: 'hut', look: 'plain', w: 0.25, zone: 'apron' }, { kind: 'fence', look: 'plain', w: 0.4, zone: 'apron' }] },
    backdrop: { profile: 'hills', rise: 30, low: '#6d9a4c', high: '#8aa860', rock: '#9c8e7a', far: 'ridges', farHeight: 70, farColor: '#6f8fb0' },
    ambient: { petals: 0.5, birds: 1, dust: 0.3 },
    water: { color: '#3f86a6', flow: 1, opacity: 0.8 },
    palette: {},
  }),
  birch: t({
    id: 'birch', name: '白樺の高原', time: 'morning',
    sky: { zenith: '#6aa0d6', horizon: '#ece8dc', below: '#a8b09a', sunAz: 118, sunEl: 30, sun: '#ffe8c4', glow: '#fff1d6', clouds: 0.3,
      cloudLit: '#fffaf0', cloudDark: '#c9cfd8', fog: '#dde6e6', fogScale: 1, shadowTint: '#5f6fa8', light: 1 },
    ground: { petals: 0.35, petalColors: ['#b07ac8', '#9a6abf', '#e8e0f0', '#f0c93a'], moss: 0.15, strataK: 0.25 },
    cover: { tuft: 1, flower: 0.7, flowers: ['#c48ad8', '#f2f0e6', '#f0d24a', '#9a7ae0'], fern: 0.35, shrub: 0.35, shrubColor: '#8a5a8a' },
    dress: { density: 1.8, floorDensity: 5, floor: [{ kind: 'flowerbed', look: 'plain', w: 3 }, { kind: 'litter', look: 'autumn', w: 2 }, { kind: 'mushrooms', look: 'plain', w: 2 }, { kind: 'rubble', look: 'plain', w: 1 }], apronDensity: 0.6, entries: [
      { kind: 'birch', look: 'plain', w: 7, zone: 'land' }, { kind: 'pine', look: 'plain', w: 1.5, zone: 'land' }, { kind: 'bush', look: 'autumn', w: 1.5, zone: 'land' },
      { kind: 'boulder', look: 'plain', w: 2, zone: 'land' }, { kind: 'cairn', look: 'plain', w: 0.8, zone: 'edge' }, { kind: 'reeds', look: 'plain', w: 2, zone: 'wet' },
      { kind: 'log', look: 'plain', w: 1, zone: 'land' },
      { kind: 'birch', look: 'plain', w: 6, zone: 'apron' }, { kind: 'birch', look: 'autumn', w: 2, zone: 'apron' }, { kind: 'pine', look: 'plain', w: 2, zone: 'apron' },
      { kind: 'boulder', look: 'plain', w: 0.8, zone: 'apron' }] },
    backdrop: { profile: 'mountains', rise: 90, low: '#7a9a58', high: '#9aa46e', rock: '#8e8a86', far: 'peaks', farHeight: 160, farColor: '#7d93b4' },
    ambient: { leaves: 0.8, birds: 0.8 },
    water: { color: '#4a90b0', flow: 1, opacity: 0.8 },
    palette: {},
  }),
  marsh: t({
    id: 'marsh', name: '霧の湿原', time: 'dawn',
    sky: { zenith: '#8ea2ae', horizon: '#dcdccb', below: '#7d8a76', sunAz: 100, sunEl: 20, sun: '#ffdcae', glow: '#ffe6c0', clouds: 0.7,
      cloudLit: '#eef0ea', cloudDark: '#9aa4a6', fog: '#c6cfc4', fogScale: 1, shadowTint: '#5e7088', light: 0.92 },
    ground: { moss: 0.7, petals: 0.1, petalColors: ['#f2f0e6', '#e8d64a'], strataK: 0.2, cliffMoss: 1.6 },
    cover: { tuft: 1.2, tuftTint: '#6f8a4a', tuftTintK: 0.3, flower: 0.3, flowers: ['#f2f0e6', '#e8d64a', '#c8c0e8', '#f2f0e6'], reed: 3, fern: 0.25 },
    dress: { density: 1.7, floorDensity: 5, floor: [{ kind: 'mushrooms', look: 'plain', w: 3 }, { kind: 'litter', look: 'plain', w: 3 }, { kind: 'flowerbed', look: 'plain', w: 1 }], apronDensity: 0.5, entries: [
      { kind: 'deadtree', look: 'plain', w: 3, zone: 'land' }, { kind: 'reeds', look: 'plain', w: 6, zone: 'wet' }, { kind: 'reeds', look: 'plain', w: 1.5, zone: 'land' },
      { kind: 'log', look: 'plain', w: 1.5, zone: 'land' }, { kind: 'bush', look: 'plain', w: 2, zone: 'land' }, { kind: 'oak', look: 'plain', w: 1, zone: 'land' },
      { kind: 'lantern', look: 'dusk', w: 0.5, zone: 'edge' }, { kind: 'stilthut', look: 'plain', w: 0.35, zone: 'edge' },
      { kind: 'deadtree', look: 'plain', w: 3, zone: 'apron' }, { kind: 'reeds', look: 'plain', w: 5, zone: 'apron' }, { kind: 'stilthut', look: 'plain', w: 0.15, zone: 'apron' },
      { kind: 'oak', look: 'plain', w: 1, zone: 'apron' }] },
    backdrop: { profile: 'marsh', rise: 4, low: '#5f7448', high: '#76885a', rock: '#7a7a68', far: 'ridges', farHeight: 40, farColor: '#8f9c98', sea: '#5b7270', seaY: 1.2 },
    ambient: { mist: 1, fireflies: 0.6, birds: 0.3 },
    water: { color: '#4d6f68', flow: 0.25, opacity: 0.86 },
    palette: { low: '#56784a', mid: '#6f8550', bed: '#4f5444', bank: '#6a6e4e' },
  }),
  redrock: t({
    id: 'redrock', name: '赤岩の峡谷', time: 'afternoon',
    sky: { zenith: '#4a84c8', horizon: '#f0d8b8', below: '#b0805c', sunAz: 160, sunEl: 46, sun: '#fff0d0', glow: '#fff4dc', clouds: 0.15,
      cloudLit: '#fffaf2', cloudDark: '#d8c6b8', fog: '#ecd6bb', fogScale: 1, shadowTint: '#7064a0', light: 1 },
    ground: { sand: 0.6, sandColor: '#d9a878', cracks: 0.6, strata: ['#c0603a', '#d88a52', '#e8c49a', '#9a4430'], strataM: 0.9, strataK: 0.85, cliffMoss: 0.15 },
    cover: { tuft: 0.55, tuftTint: '#a8a050', tuftTintK: 0.45, flower: 0.25, flowers: ['#f0c93a', '#e86a3a', '#f2f0e6', '#e8a03a'], shrub: 0.7, shrubColor: '#8a8a4a', pebble: 1.8, reed: 0.2 },
    dress: { density: 1.2, floorDensity: 4, floor: [{ kind: 'rubble', look: 'desert', w: 4 }, { kind: 'litter', look: 'desert', w: 2 }, { kind: 'flowerbed', look: 'desert', w: 1 }], apronDensity: 0.25, entries: [
      { kind: 'hoodoo', look: 'desert', w: 3, zone: 'land' }, { kind: 'cactus', look: 'desert', w: 3, zone: 'land' }, { kind: 'bush', look: 'desert', w: 4, zone: 'land' },
      { kind: 'boulder', look: 'desert', w: 3, zone: 'land' }, { kind: 'deadtree', look: 'plain', w: 1, zone: 'land' }, { kind: 'cairn', look: 'desert', w: 0.6, zone: 'edge' },
      { kind: 'banner', look: 'desert', w: 0.4, zone: 'edge' }, { kind: 'reeds', look: 'plain', w: 1, zone: 'wet' },
      { kind: 'hoodoo', look: 'desert', w: 4, zone: 'apron' }, { kind: 'cactus', look: 'desert', w: 2, zone: 'apron' }, { kind: 'bush', look: 'desert', w: 2, zone: 'apron' },
      { kind: 'boulder', look: 'desert', w: 2, zone: 'apron' }] },
    backdrop: { profile: 'mesas', rise: 45, low: '#c08a5a', high: '#b0603a', rock: '#9a4a30', far: 'mesas', farHeight: 90, farColor: '#b8806a' },
    ambient: { dust: 1, birds: 0.3 },
    water: { color: '#4d8c9c', flow: 0.8, opacity: 0.8 },
    palette: {},
  }),
  terraces: t({
    id: 'terraces', name: '陽に焼けた段丘', time: 'afternoon',
    sky: { zenith: '#5a8ecf', horizon: '#f6e0b8', below: '#b8a070', sunAz: 205, sunEl: 32, sun: '#ffe0aa', glow: '#ffe8c0', clouds: 0.25,
      cloudLit: '#fff6e6', cloudDark: '#d8c8b0', fog: '#f0dfc2', fogScale: 1, shadowTint: '#6a64a0', light: 1 },
    ground: { cracks: 0.45, sand: 0.3, sandColor: '#dcc8a0', petals: 0.25, petalColors: ['#d8382a', '#e85a3a', '#f0c93a', '#f2f0e6'],
      strata: ['#c8b48e', '#b09a74', '#d8c8a4', '#9c8662'], strataM: 0.5, strataK: 0.5, cliffMoss: 0.35 },
    cover: { tuft: 0.85, tuftTint: '#b8a860', tuftTintK: 0.35, flower: 1.1, flowers: ['#d8382a', '#e8503a', '#f0c93a', '#f2f0e6'], shrub: 0.4, shrubColor: '#8a9050' },
    dress: { density: 1.3, floorDensity: 4.5, floor: [{ kind: 'flagstones', look: 'desert', w: 3 }, { kind: 'rubble', look: 'desert', w: 2 }, { kind: 'flowerbed', look: 'autumn', w: 2 }], apronDensity: 0.4, entries: [
      { kind: 'cypress', look: 'plain', w: 4, zone: 'land' }, { kind: 'olive', look: 'plain', w: 5, zone: 'land' }, { kind: 'bush', look: 'desert', w: 2, zone: 'land' },
      { kind: 'boulder', look: 'desert', w: 1.5, zone: 'land' }, { kind: 'ruinwall', look: 'plain', w: 0.8, zone: 'edge' }, { kind: 'hut', look: 'desert', w: 0.7, zone: 'edge' },
      { kind: 'column', look: 'plain', w: 0.5, zone: 'edge' }, { kind: 'reeds', look: 'plain', w: 1, zone: 'wet' },
      { kind: 'olive', look: 'plain', w: 5, zone: 'apron' }, { kind: 'cypress', look: 'plain', w: 3, zone: 'apron' }, { kind: 'hut', look: 'desert', w: 0.3, zone: 'apron' }] },
    backdrop: { profile: 'terraces', rise: 40, low: '#b8a868', high: '#a8a060', rock: '#b9a07a', far: 'ridges', farHeight: 60, farColor: '#b8a8a0' },
    ambient: { dust: 0.6, birds: 0.6, petals: 0.2 },
    water: { color: '#5d93a8', flow: 0.6, opacity: 0.8 },
    palette: {},
  }),
  volcanic: t({
    id: 'volcanic', name: '火山', time: 'dusk',
    sky: { zenith: '#3b2c3c', horizon: '#d07a58', below: '#4a3632', sunAz: 160, sunEl: 20, sun: '#ffb27a', glow: '#ff9a5a', clouds: 0.65,
      cloudLit: '#c86a4a', cloudDark: '#3a2a2c', fog: '#9a7060', fogScale: 0.9, shadowTint: '#5a3a5a', light: 0.88 },
    ground: { ash: 0.6, lava: 0.5, strata: ['#4a423e', '#3a3432', '#5a4e48', '#2e2a28'], strataM: 0.45, strataK: 0.6, basalt: 1, cliffMoss: 0 },
    cover: { tuft: 0.35, tuftTint: '#7a7448', tuftTintK: 0.4, flower: 0.1, flowers: ['#e86a3a', '#f0c93a', '#e86a3a', '#f0c93a'], shrub: 0.25, shrubColor: '#5a5048', pebble: 2.5, reed: 0 },
    dress: { density: 1.3, floorDensity: 4.5, floor: [{ kind: 'litter', look: 'charred', w: 4 }, { kind: 'rubble', look: 'charred', w: 3 }, { kind: 'flowerbed', look: 'charred', w: 1 }], apronDensity: 0.35, entries: [
      { kind: 'deadtree', look: 'charred', w: 4, zone: 'land' }, { kind: 'basalt', look: 'plain', w: 3, zone: 'land' }, { kind: 'boulder', look: 'charred', w: 3, zone: 'land' },
      { kind: 'cinder', look: 'plain', w: 1, zone: 'land' }, { kind: 'crystal', look: 'dusk', w: 0.4, zone: 'land' }, { kind: 'banner', look: 'charred', w: 0.4, zone: 'edge' },
      { kind: 'basalt', look: 'plain', w: 3, zone: 'apron' }, { kind: 'cinder', look: 'plain', w: 1.2, zone: 'apron' }, { kind: 'deadtree', look: 'charred', w: 3, zone: 'apron' },
      { kind: 'boulder', look: 'charred', w: 2, zone: 'apron' }] },
    backdrop: { profile: 'volcano', rise: 60, low: '#4a4038', high: '#3a3230', rock: '#2e2826', far: 'volcano', farHeight: 260, farColor: '#5a3a38' },
    ambient: { embers: 1, ash: 0.8 },
    water: { color: '#5fb3ad', flow: 0.4, opacity: 0.85 },
    palette: {},
  }),
  snow: t({
    id: 'snow', name: '雪と氷', time: 'noon',
    // M11: toned down from the air (it read as a white sheet): a bluer, darker haze and horizon, a little less light, less snow on the flats
    sky: { zenith: '#4f82c6', horizon: '#c8d7e6', below: '#aebdcc', sunAz: 150, sunEl: 32, sun: '#f4f6ff', glow: '#ffffff', clouds: 0.4,
      cloudLit: '#ffffff', cloudDark: '#b8c4d4', fog: '#b9c9d8', fogScale: 1, shadowTint: '#6a7cb8', light: 0.93 },
    ground: { snow: 0.12, snowLine: 34, strata: ['#7f8e9b', '#66737f', '#93a0ac', '#55616d'], strataM: 0.5, strataK: 0.4, cliffMoss: 0 },
    cover: { tuft: 0.35, tuftTint: '#a8b4a0', tuftTintK: 0.5, flower: 0.05, flowers: ['#f2f0e6', '#c8d8f0', '#f2f0e6', '#c8d8f0'], pebble: 0.6, reed: 0.3 },
    dress: { density: 1.6, floorDensity: 4, floor: [{ kind: 'litter', look: 'snow', w: 4 }, { kind: 'rubble', look: 'snow', w: 2 }, { kind: 'flowerbed', look: 'snow', w: 0.5 }], apronDensity: 0.55, entries: [
      { kind: 'pine', look: 'snow', w: 7, zone: 'land' }, { kind: 'icespire', look: 'snow', w: 1.5, zone: 'land' }, { kind: 'boulder', look: 'snow', w: 2, zone: 'land' },
      { kind: 'deadtree', look: 'snow', w: 1, zone: 'land' }, { kind: 'hut', look: 'snow', w: 0.5, zone: 'edge' }, { kind: 'fence', look: 'snow', w: 0.5, zone: 'edge' },
      { kind: 'lantern', look: 'snow', w: 0.4, zone: 'edge' }, { kind: 'icespire', look: 'snow', w: 2, zone: 'wet' },
      { kind: 'pine', look: 'snow', w: 8, zone: 'apron' }, { kind: 'icespire', look: 'snow', w: 1, zone: 'apron' }, { kind: 'boulder', look: 'snow', w: 1, zone: 'apron' }] },
    backdrop: { profile: 'mountains', rise: 140, low: '#9fb0a8', high: '#c9d4dc', rock: '#66737f', far: 'peaks', farHeight: 260, farColor: '#8a9fb6' },
    ambient: { snow: 1, birds: 0.2 },
    water: { color: '#a8cce0', flow: 0, ice: true, opacity: 0.92 },
    palette: {},
  }),
  skyisles: t({
    id: 'skyisles', name: '雲上の浮島', time: 'morning',
    sky: { zenith: '#3a7ad4', horizon: '#fbe8cf', below: '#f4f2ee', sunAz: 110, sunEl: 26, sun: '#fff0d4', glow: '#fff4e0', clouds: 0.22,
      cloudLit: '#ffffff', cloudDark: '#d8dee8', fog: '#e2ebf4', fogScale: 1.1, shadowTint: '#6676b4', light: 1.02 },
    ground: { petals: 0.6, petalColors: ['#f4b6c8', '#f2f0e6', '#f0d24a', '#a8c8f8'], moss: 0.15, strata: ['#a49c94', '#8a8480', '#c0b8ac', '#6f6a72'], strataK: 0.45 },
    cover: { tuft: 1.1, flower: 1.8, flowers: ['#f4b6c8', '#f2f0e6', '#f0d24a', '#a8c8f8'], fern: 0.1 },
    dress: { density: 1.4, floorDensity: 5, floor: [{ kind: 'flowerbed', look: 'plain', w: 4 }, { kind: 'flagstones', look: 'plain', w: 2 }, { kind: 'mushrooms', look: 'plain', w: 1 }], apronDensity: 0.03, entries: [
      { kind: 'blossom', look: 'plain', w: 4, zone: 'land' }, { kind: 'pine', look: 'plain', w: 2, zone: 'land' }, { kind: 'bush', look: 'plain', w: 3, zone: 'land' },
      { kind: 'boulder', look: 'plain', w: 1.5, zone: 'land' }, { kind: 'shrine', look: 'plain', w: 0.5, zone: 'edge' }, { kind: 'lantern', look: 'plain', w: 0.8, zone: 'edge' },
      { kind: 'banner', look: 'plain', w: 0.6, zone: 'edge' }, { kind: 'reeds', look: 'plain', w: 1, zone: 'wet' },
      { kind: 'floatrock', look: 'plain', w: 1, zone: 'apron' }] },
    backdrop: { profile: 'clouds', rise: -90, low: '#8a9a7a', high: '#9aa480', rock: '#a49c94', far: 'islands', farHeight: 60, farColor: '#a8b8d0', sea: '#f6f6f8', seaY: -55 },
    ambient: { petals: 1, mist: 0.6, birds: 0.8 },
    water: { color: '#5d9fc4', flow: 1, opacity: 0.8 },
    palette: {},
  }),
  delta: t({
    id: 'delta', name: '河口の三角州と海辺', time: 'noon',
    sky: { zenith: '#3a86d6', horizon: '#d8ecf2', below: '#7fa8b8', sunAz: 150, sunEl: 54, sun: '#fff6e0', glow: '#fffaf0', clouds: 0.35,
      cloudLit: '#ffffff', cloudDark: '#c4d4e0', fog: '#d6e8ef', fogScale: 1, shadowTint: '#5a70a8', light: 1.02 },
    ground: { sand: 0.5, sandColor: '#e2d2a4', moss: 0.1, petals: 0.15, petalColors: ['#f2f0e6', '#f0c93a', '#e8a0c0'] },
    cover: { tuft: 1, flower: 0.6, reed: 3.2, shrub: 0.2, shrubColor: '#8aa060' },
    dress: { density: 1.3, floorDensity: 4, floor: [{ kind: 'litter', look: 'plain', w: 2 }, { kind: 'rubble', look: 'plain', w: 1 }, { kind: 'flowerbed', look: 'plain', w: 2 }], apronDensity: 0.3, landmark: 'lighthouse', entries: [
      { kind: 'pine', look: 'plain', w: 4, zone: 'land' }, { kind: 'bush', look: 'plain', w: 3, zone: 'land' }, { kind: 'reeds', look: 'plain', w: 6, zone: 'wet' },
      { kind: 'boat', look: 'plain', w: 0.8, zone: 'wet' }, { kind: 'log', look: 'plain', w: 1, zone: 'land' }, { kind: 'stilthut', look: 'plain', w: 0.5, zone: 'edge' },
      { kind: 'fence', look: 'plain', w: 0.5, zone: 'edge' }, { kind: 'birch', look: 'plain', w: 1, zone: 'land' },
      { kind: 'pine', look: 'plain', w: 3, zone: 'apron' }, { kind: 'reeds', look: 'plain', w: 3, zone: 'apron' }, { kind: 'stilthut', look: 'plain', w: 0.2, zone: 'apron' },
      { kind: 'boat', look: 'plain', w: 0.3, zone: 'apron' }] },
    backdrop: { profile: 'sea', rise: -6, low: '#d8c89a', high: '#8aa860', rock: '#a8a08e', far: 'islands', farHeight: 30, farColor: '#8fb0c0', sea: '#3f8fae', seaY: 0.6 },
    ambient: { birds: 1, dust: 0.15 },
    water: { color: '#3f8fae', flow: 1.2, opacity: 0.8 },
    palette: {},
  }),
  ruins: t({
    id: 'ruins', name: '秋の砦跡', time: 'afternoon',
    sky: { zenith: '#7a8aa2', horizon: '#e8d8c0', below: '#8a8270', sunAz: 215, sunEl: 26, sun: '#ffd6a2', glow: '#ffe0b8', clouds: 0.6,
      cloudLit: '#f4ece0', cloudDark: '#8e94a4', fog: '#d4cab8', fogScale: 1, shadowTint: '#5e6290', light: 0.97 },
    ground: { moss: 0.35, petals: 0.3, petalColors: ['#d8682a', '#c8402a', '#e8a83a', '#a8582a'], cliffMoss: 1.4, strataK: 0.3 },
    cover: { tuft: 1, tuftTint: '#a89a50', tuftTintK: 0.3, flower: 0.5, flowers: ['#e8a83a', '#d8682a', '#f2f0e6', '#c8402a'], fern: 0.3, shrub: 0.3, shrubColor: '#a8582a' },
    dress: { density: 1.6, floorDensity: 5, floor: [{ kind: 'litter', look: 'autumn', w: 4 }, { kind: 'flagstones', look: 'autumn', w: 3 }, { kind: 'rubble', look: 'autumn', w: 3 }, { kind: 'mushrooms', look: 'autumn', w: 1.5 }], apronDensity: 0.5, entries: [
      { kind: 'oak', look: 'autumn', w: 5, zone: 'land' }, { kind: 'birch', look: 'autumn', w: 2, zone: 'land' }, { kind: 'column', look: 'plain', w: 1.5, zone: 'land' },
      { kind: 'ruinwall', look: 'plain', w: 1.5, zone: 'land' }, { kind: 'bush', look: 'autumn', w: 3, zone: 'land' }, { kind: 'boulder', look: 'plain', w: 1, zone: 'land' },
      { kind: 'banner', look: 'plain', w: 0.6, zone: 'edge' }, { kind: 'deadtree', look: 'plain', w: 0.8, zone: 'land' }, { kind: 'reeds', look: 'plain', w: 1.5, zone: 'wet' },
      { kind: 'oak', look: 'autumn', w: 5, zone: 'apron' }, { kind: 'pine', look: 'plain', w: 2, zone: 'apron' }, { kind: 'ruinwall', look: 'plain', w: 0.6, zone: 'apron' },
      { kind: 'column', look: 'plain', w: 0.4, zone: 'apron' }] },
    backdrop: { profile: 'hills', rise: 35, low: '#8a8a4a', high: '#9a8448', rock: '#a39886', far: 'ridges', farHeight: 80, farColor: '#8e8aa0' },
    ambient: { leaves: 1, birds: 0.5 },
    water: { color: '#4f7f86', flow: 0.8, opacity: 0.82 },
    palette: {},
  }),
  alpine: t({
    id: 'alpine', name: '高山の長城', time: 'morning',
    sky: { zenith: '#3a72c4', horizon: '#dceaf4', below: '#98a8b0', sunAz: 125, sunEl: 38, sun: '#fff4e2', glow: '#ffffff', clouds: 0.32,
      cloudLit: '#ffffff', cloudDark: '#b8c8d8', fog: '#d4e2ee', fogScale: 1, shadowTint: '#5a6cb0', light: 1 },
    ground: { snow: 0.2, snowLine: 34, petals: 0.3, petalColors: ['#f2f0e6', '#4a7ae8', '#f0c93a', '#e5688c'], strata: ['#9c968c', '#857f76', '#aaa49a', '#6f6a62'], strataK: 0.4 },
    cover: { tuft: 1, flower: 1, flowers: ['#f2f0e6', '#5a86f0', '#f0c93a', '#e5688c'], fern: 0.1, shrub: 0.2, shrubColor: '#5a7040' },
    dress: { density: 1.7, floorDensity: 4.5, floor: [{ kind: 'flowerbed', look: 'plain', w: 3 }, { kind: 'rubble', look: 'plain', w: 2 }, { kind: 'litter', look: 'plain', w: 1 }], apronDensity: 0.55, entries: [
      { kind: 'pine', look: 'plain', w: 7, zone: 'land' }, { kind: 'boulder', look: 'plain', w: 2.5, zone: 'land' }, { kind: 'bush', look: 'plain', w: 2, zone: 'land' },
      { kind: 'cairn', look: 'plain', w: 0.6, zone: 'edge' }, { kind: 'banner', look: 'plain', w: 0.8, zone: 'edge' }, { kind: 'hut', look: 'plain', w: 0.4, zone: 'edge' },
      { kind: 'reeds', look: 'plain', w: 1.5, zone: 'wet' },
      { kind: 'pine', look: 'plain', w: 8, zone: 'apron' }, { kind: 'pine', look: 'snow', w: 2, zone: 'apron' }, { kind: 'boulder', look: 'plain', w: 1, zone: 'apron' }] },
    backdrop: { profile: 'mountains', rise: 160, low: '#6a8a4a', high: '#8a9a6a', rock: '#8a8680', far: 'peaks', farHeight: 320, farColor: '#8aa0c0' },
    ambient: { birds: 1, dust: 0.2 },
    water: { color: '#4a8ab0', flow: 1.3, opacity: 0.8 },
    palette: {},
  }),
  twilight: t({
    id: 'twilight', name: '星見の黄昏', time: 'dusk',
    sky: { zenith: '#1c2452', horizon: '#d99a9a', below: '#4a4462', sunAz: 250, sunEl: 15, sun: '#ffc8a8', glow: '#ffb090', clouds: 0.25,
      cloudLit: '#e8a0a0', cloudDark: '#3a3a62', stars: 1, fog: '#8e88ac', fogScale: 1, shadowTint: '#4a4a90', light: 0.78 },
    ground: { petals: 0.35, petalColors: ['#c8c0f8', '#f2f0e6', '#90b8f8', '#f0d24a'], moss: 0.2, strataK: 0.3 },
    cover: { tuft: 1, tuftTint: '#5a7a68', tuftTintK: 0.25, flower: 1.2, flowers: ['#c8c0f8', '#f2f0e6', '#90b8f8', '#f0d24a'], fern: 0.1 },
    dress: { density: 1.3, floorDensity: 5, floor: [{ kind: 'mushrooms', look: 'dusk', w: 3 }, { kind: 'flagstones', look: 'dusk', w: 2 }, { kind: 'flowerbed', look: 'dusk', w: 2 }], apronDensity: 0.4, entries: [
      { kind: 'menhir', look: 'plain', w: 2.5, zone: 'land' }, { kind: 'crystal', look: 'dusk', w: 1.5, zone: 'land' }, { kind: 'pine', look: 'plain', w: 3, zone: 'land' },
      { kind: 'bush', look: 'plain', w: 2, zone: 'land' }, { kind: 'lantern', look: 'dusk', w: 1.2, zone: 'edge' }, { kind: 'shrine', look: 'dusk', w: 0.4, zone: 'edge' },
      { kind: 'boulder', look: 'plain', w: 1, zone: 'land' }, { kind: 'reeds', look: 'plain', w: 1, zone: 'wet' },
      { kind: 'pine', look: 'plain', w: 4, zone: 'apron' }, { kind: 'menhir', look: 'plain', w: 1, zone: 'apron' }, { kind: 'crystal', look: 'dusk', w: 0.5, zone: 'apron' }] },
    backdrop: { profile: 'mesas', rise: 30, low: '#4a6a58', high: '#5a7262', rock: '#6a6478', far: 'mesas', farHeight: 70, farColor: '#5a5a80' },
    ambient: { fireflies: 1, birds: 0 },
    water: { color: '#3f5f96', flow: 0.5, opacity: 0.82 },
    palette: {},
  }),
};

export const THEME_IDS = Object.keys(THEMES) as ThemeId[];

/** meta.json look.sky: a map's own sky over its theme's (e.g. a sunset), colours as #rrggbb */
export type SkyOverride = Partial<ThemeSky>;

/** a theme with a map's sky overrides */
export function themeFor(id: string | undefined, sky?: SkyOverride): Theme | null {
  const th = id ? THEMES[id as ThemeId] : undefined;
  if (!th) return null;
  if (!sky) return th;
  return { ...th, sky: { ...th.sky, ...sky } };
}

/** the sun's direction (unit vector toward the sun) from the sky's azimuth and elevation */
export function sunVector(sky: Pick<ThemeSky, 'sunAz' | 'sunEl'>): [number, number, number] {
  const a = (sky.sunAz * Math.PI) / 180, e = (sky.sunEl * Math.PI) / 180;
  return [Math.cos(e) * Math.cos(a), Math.sin(e), Math.cos(e) * Math.sin(a)];
}

/** #rrggbb → sRGB [0,1]³ */
export function hexRGB(s: string): [number, number, number] {
  const v = parseInt(s.slice(1), 16);
  return [((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255];
}

/** the war maps and their themes (each map's meta.json says the same; the test checks both agree) */
export const MAP_THEMES: Record<string, ThemeId> = {
  twin_river_5: 'meadow',
  shirakaba_5: 'birch',
  kirinuma_5: 'marsh',
  akatsuchi_5: 'redrock',
  chihiro_30: 'redrock',
  yakeishi_5: 'terraces',
  homura_50: 'volcanic',
  shiramo_50: 'snow',
  amatsu_50: 'skyisles',
  sakaino_100: 'meadow',
  yatsuhashi_30: 'delta',
  shoro_15: 'ruins',
  takane_30: 'alpine',
  hoshimi_5: 'twilight',
};

/** the graphics quality's share of the scenery: dressing density, ambient particles, mist sheets (big
 * see-through quads: fill rate) and the sky's clouds (M11: lighter on mid, none on low) */
export const SCENERY_QUALITY = {
  high: { dress: 1, particles: 1, mist: 1, clouds: 'full' },
  mid: { dress: 0.6, particles: 0.55, mist: 0.3, clouds: 'lite' },
  low: { dress: 0.35, particles: 0.3, mist: 0.2, clouds: 'none' },
} as const;

// Graphics quality presets 高 / 中 / 低 (spec "Graphics quality"): what the war and the town lower on a phone.
// 高 is the look as it was before presets (pixel ratio ≤ 2, every shadow, full distances and grass, every rig
// every frame, the town's 40 plates and the war's uncapped plates). The stored choice is ryoiki.quality; with
// none, touch mode starts at 低 and a PC at 高.

export type Quality = 'high' | 'mid' | 'low';

export interface QualityKnobs {
  /** the renderer's pixel ratio is min(this, devicePixelRatio) */
  pixelRatioCap: number;
  /** the others' blob shadows: all, those within SHADOW_LOW_M, none (our own always stays: jump depth) */
  shadows: 'on' | 'low' | 'off';
  /** fog (the drawn distance), terrain LOD and body LOD distances × this */
  distScale: number;
  /** grass and pebble density × this */
  grassScale: number;
  /** bodies further than FAR_RIG_M from the camera are updated every this many frames */
  farRigEvery: number;
  /** name plates: only the nearest this many (plus the aimed ones) */
  plates: number;
}

export const QUALITY: Record<Quality, QualityKnobs> = {
  high: { pixelRatioCap: 2, shadows: 'on', distScale: 1, grassScale: 1, farRigEvery: 1, plates: 40 },
  mid: { pixelRatioCap: 1.5, shadows: 'low', distScale: 0.75, grassScale: 0.6, farRigEvery: 2, plates: 25 },
  low: { pixelRatioCap: 1, shadows: 'off', distScale: 0.55, grassScale: 0.3, farRigEvery: 3, plates: 15 },
};

export const QUALITIES: readonly Quality[] = ['high', 'mid', 'low'];
export const QUALITY_LABEL: Record<Quality, string> = { high: '高', mid: '中', low: '低' };
export const QUALITY_KEY = 'ryoiki.quality';
/** a body further than this from the camera is a "far rig" (farRigEvery) */
export const FAR_RIG_M = 40;
/** shadows 'low': the others' shadows within this distance of the camera */
export const SHADOW_LOW_M = 25;

/** the stored choice, else 低 in touch mode and 高 on a PC */
export function loadQuality(touch: boolean, read: (k: string) => string | null = (k) => localStorage.getItem(k)): Quality {
  try {
    const v = read(QUALITY_KEY);
    if (v === 'high' || v === 'mid' || v === 'low') return v;
  } catch {
    /* blocked storage: the default */
  }
  return touch ? 'low' : 'high';
}

export function saveQuality(q: Quality, write: (k: string, v: string) => void = (k, v) => localStorage.setItem(k, v)): void {
  try {
    write(QUALITY_KEY, q);
  } catch {
    /* private mode: not remembered */
  }
}

/** the renderer's pixel ratio for a device ratio (none known: 1) */
export function pixelRatioFor(k: QualityKnobs, dpr: number): number {
  return Math.min(k.pixelRatioCap, dpr || 1);
}

/** whether another body's blob shadow at `distM` from the camera is drawn */
export function shadowShown(k: QualityKnobs, distM: number): boolean {
  return k.shadows === 'on' || (k.shadows === 'low' && distM <= SHADOW_LOW_M);
}

/** whether a body `distM` from the camera is updated on frame number `frame` (ids spread the far ones over the frames) */
export function farRigDue(k: QualityKnobs, distM: number, frame: number, id: number): boolean {
  return k.farRigEvery <= 1 || distM <= FAR_RIG_M || (frame + id) % k.farRigEvery === 0;
}

/** the war's plate cap: none at 高 (the war never capped its plates), else the preset's */
export function warPlateCap(q: Quality): number {
  return q === 'high' ? Infinity : QUALITY[q].plates;
}

/** a 「画質 高 中 低」 row (class k-row q-pick) in `parent`; a tap marks the button and calls onPick */
export function qualityPicker(parent: HTMLElement, current: Quality, onPick: (q: Quality) => void): { root: HTMLElement; set(q: Quality): void } {
  const doc = parent.ownerDocument;
  const root = doc.createElement('div');
  root.className = 'k-row q-pick';
  parent.appendChild(root);
  const label = doc.createElement('span');
  label.className = 'q-label';
  label.textContent = '画質';
  root.appendChild(label);
  const btns = new Map<Quality, HTMLElement>();
  const set = (q: Quality) => {
    for (const [k, b] of btns) b.classList.toggle('on', k === q);
  };
  for (const q of QUALITIES) {
    const b = doc.createElement('button');
    b.type = 'button';
    b.className = 'q-btn';
    b.dataset.q = q;
    b.textContent = QUALITY_LABEL[q];
    b.addEventListener('click', () => {
      set(q);
      onPick(q);
    });
    root.appendChild(b);
    btns.set(q, b);
  }
  set(current);
  return { root, set };
}

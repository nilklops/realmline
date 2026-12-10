// Painterly icons (spec "Art production"): family/id → a small webp under ui/icons/<family>/, through the
// generated manifest (icons.json, written by tools/art). An icon element always shows its text label
// until the image has loaded, and keeps it when the image is missing or fails, so a screen never waits
// for art and never shows a broken-image glyph. Each screen preloads only its own icons.
import { MASTER, TUNING, skill } from '../master';
import shipped from './icons.json';

export type IconFamily = 'skills' | 'styles' | 'statuses' | 'buildings' | 'summons' | 'summon_skills' | 'items' | 'actions';
export type IconSize = 64 | 128 | 256;
/** family → id → the sizes (px) installed for it */
export type IconManifest = Partial<Record<IconFamily, Record<string, readonly number[]>>>;
export interface IconRequest { family: IconFamily; ids: string[]; size: IconSize }

export const MANIFEST: IconManifest = shipped as IconManifest;

/** the url of an icon at the smallest installed size ≥ `size` (else the largest), or null when it is not installed */
export function iconUrl(family: IconFamily, id: string, size: IconSize, manifest: IconManifest = MANIFEST, base: string = import.meta.env.BASE_URL): string | null {
  const sizes = manifest[family]?.[id];
  if (!sizes || sizes.length === 0) return null;
  const sorted = [...sizes].sort((a, b) => a - b);
  const px = sorted.find((s) => s >= size) ?? sorted[sorted.length - 1];
  return `${base}ui/icons/${family}/${id}_${px}.webp`;
}

/**
 * `<span class="k-ic cls"><span class="k-ic-fb">fallback</span><img hidden></span>`: the fallback text shows
 * until the image loads (class `loaded`); on an error the image is removed and the text stays. No image at
 * all for an id the manifest does not know. Text only, never HTML.
 */
export function iconEl(family: IconFamily, id: string, size: IconSize, fallback: string, cls = ''): HTMLElement {
  const root = document.createElement('span');
  root.className = cls ? `k-ic ${cls}` : 'k-ic';
  const fb = document.createElement('span');
  fb.className = 'k-ic-fb';
  fb.textContent = fallback;
  root.appendChild(fb);
  const url = iconUrl(family, id, size);
  if (url) {
    const img = document.createElement('img');
    img.hidden = true;
    img.alt = '';
    img.decoding = 'async';
    img.draggable = false;
    img.addEventListener('load', () => {
      img.hidden = false;
      root.classList.add('loaded');
    });
    img.addEventListener('error', () => {
      img.remove();
      root.classList.remove('loaded');
    });
    img.src = url;
    root.appendChild(img);
  }
  return root;
}

const requested = new Set<string>();

/** warm the browser cache for a screen's icons: one request per url per page; resolves when all settle, never rejects */
export function preloadIcons(reqs: readonly { family: IconFamily; ids: readonly string[]; size: IconSize }[]): Promise<void> {
  const waits: Promise<void>[] = [];
  for (const r of reqs) {
    for (const id of r.ids) {
      const url = iconUrl(r.family, id, r.size);
      if (!url || requested.has(url)) continue;
      requested.add(url);
      waits.push(new Promise<void>((done) => {
        const img = new Image();
        img.onload = () => done();
        img.onerror = () => done();
        img.src = url;
      }));
    }
  }
  return Promise.all(waits).then(() => undefined);
}

/** a loadout id is a player skill when master has it, else a summon skill */
export const skillFamily = (id: string): 'skills' | 'summon_skills' => (skill(id) ? 'skills' : 'summon_skills');

const MATCH_ACTIONS = ['mine', 'build', 'summon', 'kill'];

/** a loadout split by family (player skills / summon skills), empty groups left out */
function loadoutReqs(loadout: readonly string[], size: IconSize): IconRequest[] {
  const out: IconRequest[] = [];
  for (const family of ['skills', 'summon_skills'] as const) {
    const ids = loadout.filter((id) => skillFamily(id) === family);
    if (ids.length) out.push({ family, ids, size });
  }
  return out;
}

/** the icons a screen shows, to preload when entering it (match: only the loadout in use, not every skill) */
export function screenIcons(screen: 'picker' | 'prep' | 'match' | 'result', ctx: { style?: string; loadout?: readonly string[] }): IconRequest[] {
  const offered = [...TUNING.offered_styles];
  const loadout = ctx.loadout ?? [];
  switch (screen) {
    case 'picker':
      return [{ family: 'styles', ids: offered, size: 256 }];
    case 'prep': {
      const style = ctx.style ?? '';
      const own = MASTER.skills.filter((s) => s.style_ids.includes(style)).map((s) => s.id);
      return [{ family: 'styles', ids: offered, size: 64 }, { family: 'skills', ids: own, size: 64 }, ...loadoutReqs(loadout, 128)];
    }
    case 'match':
      return [
        ...loadoutReqs(loadout, 128),
        { family: 'statuses', ids: MASTER.statuses.map((s) => s.id), size: 64 },
        { family: 'actions', ids: [...MATCH_ACTIONS], size: 64 },
        { family: 'items', ids: MASTER.items.map((i) => i.id), size: 64 },
        ...(ctx.style ? [{ family: 'styles' as const, ids: [ctx.style], size: 128 as const }] : []),
      ];
    case 'result':
      return [{ family: 'styles', ids: offered, size: 64 }];
  }
}

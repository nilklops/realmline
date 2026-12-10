// The match's action buttons (spec "Layout", bottom right): mining, build, summon and the two recovery items
// as icon buttons with their key caps and a label under each. Each button only mirrors what its key does
// (the scene runs the same code for a click and for the key) and shows why the key would be refused now,
// with the texts the toasts already use. Build and summon menus open as framed panels above the bar.
import { buildErrorText } from '../build';
import { type IconFamily, iconEl } from '../ui/icons';
import { el, keyLabel } from '../ui/kit';
import { MINE_REFUSE_TEXT, type MineRefusal } from './minetoggle';
import { SUMMON_ERROR_TEXT } from './summon';
import { kitTip } from '../ui/tip';

export type ActionId = 'mine' | 'build' | 'summon' | 'horse' | 'F' | 'G';

/** the key each button stands for, in bar order */
export const ACTION_KEYS: Record<ActionId, string> = { mine: 'X', build: 'B', summon: 'T', horse: 'R', F: 'F', G: 'G' };

export interface ActionState {
  icon: { family: IconFamily; id: string };
  label: string;
  /** why the key would be refused now (the button dims, the reason is its tooltip), or null */
  why: string | null;
  /** the action is running or its menu is open */
  on: boolean;
}

export interface ActionInput {
  mineOn: boolean;
  /** MineToggle.refusal here (null in practice: the key has its own toast there) */
  mineRefusal: MineRefusal | null;
  warActive: boolean;
  hadWar: boolean;
  buildOpen: boolean;
  summonOpen: boolean;
  summoned: boolean;
  /** summoned as a summon that may still build (master can_build, summonAllows): B is not refused */
  buildWhileSummoned?: boolean;
}

type BuildInput = Pick<ActionInput, 'summoned' | 'buildWhileSummoned' | 'hadWar' | 'warActive'>;

/** why B would be refused now (summoned as a summon that cannot build, or a war outside its active phase), or null */
function buildWhy(v: BuildInput): string | null {
  return v.summoned && !v.buildWhileSummoned ? SUMMON_ERROR_TEXT.summoned : v.hadWar && !v.warActive ? buildErrorText('phase') : null;
}

/** the toast for B when it is refused (then build mode stays closed), else null: exactly when the build
 * button is greyed, with its text. Closing an open build panel is never refused. */
export function buildKeyRefusal(v: BuildInput & { buildOpen: boolean }): string | null {
  if (v.buildOpen) return null;
  const why = buildWhy(v);
  return why ? `建築: ${why}` : null;
}

/** what the mine, build and summon buttons show for the player's situation */
export function actionStates(v: ActionInput): Record<'mine' | 'build' | 'summon', ActionState> {
  return {
    mine: {
      icon: { family: 'actions', id: 'mine' },
      label: '採掘',
      // no node nearby ('none') is the normal case away from a node, not a refusal worth dimming for
      why: v.mineOn ? null : v.mineRefusal && v.mineRefusal !== 'none' ? MINE_REFUSE_TEXT[v.mineRefusal] : null,
      on: v.mineOn,
    },
    build: {
      icon: { family: 'actions', id: 'build' },
      label: '建築',
      why: buildWhy(v),
      on: v.buildOpen,
    },
    summon: {
      icon: { family: 'actions', id: 'summon' },
      label: v.summoned ? '解除' : '召喚',
      why: null,
      on: v.summonOpen || v.summoned,
    },
  };
}

/** M14: the horse button (R): call the horse, cut the call off, or get off; why it would be refused now */
export function horseAction(v: { mounted: boolean; casting: boolean; why: string | null }): ActionState {
  return {
    icon: { family: 'actions', id: 'horse' },
    label: v.mounted ? '降りる' : v.casting ? 'やめる' : '馬',
    why: v.mounted || v.casting ? null : v.why,
    on: v.mounted || v.casting,
  };
}

/** the page shows the touch HUD (<html data-input="touch">) */
const touchPage = (e: HTMLElement): boolean => e.ownerDocument?.documentElement?.getAttribute?.('data-input') === 'touch';

const ORDER: ActionId[] = ['mine', 'build', 'summon', 'horse', 'F', 'G'];
/** the item buttons carry a short reason (ITEM_BLOCK_SHORT) on the icon, as the item slots did */
const WHY_ON_ICON: ReadonlySet<ActionId> = new Set(['F', 'G']);

interface Btn {
  e: HTMLElement;
  icon: HTMLElement;
  lbl: HTMLElement;
  why: HTMLElement;
  iconKey: string;
  label: string;
  whyText: string;
  title: string;
  cls: string;
}

/** the bar of action buttons; set() writes only what changed */
export class ActionBar {
  readonly root: HTMLElement;
  private btns = {} as Record<ActionId, Btn>;

  constructor(parent: HTMLElement, onPress: (id: ActionId) => void) {
    this.root = el('div', 'actbar', parent);
    for (const id of ORDER) {
      const cell = el('div', 'act', this.root);
      const e = el('button', 'k-slot act-btn', cell);
      (e as HTMLButtonElement).type = 'button';
      e.dataset.act = id;
      const icon = el('span', 'act-ic', e);
      const why = el('span', 'why', e);
      keyLabel(e, ACTION_KEYS[id]);
      const lbl = el('span', 'act-lbl', cell);
      e.addEventListener('mousedown', (ev) => {
        ev.stopPropagation();
        ev.preventDefault(); // no focus: Space and the number keys stay with the game
        // on the touch HUD the button's pointerdown already pressed its key (touch/hud.ts); a browser that still
        // sends the compatibility mousedown after a tap must not run the action twice
        if (touchPage(e)) return;
        if ((ev.button ?? 0) === 0) onPress(id);
      });
      this.btns[id] = { e, icon, lbl, why, iconKey: '', label: '', whyText: '', title: '', cls: e.className };
    }
  }

  /** leaves these buttons out of the bar (a PvE mode: mine, build, summon; pveui.ts matchUi) */
  hide(ids: readonly ActionId[]): void {
    for (const id of ORDER) (this.btns[id].e.parentElement as HTMLElement).style.display = ids.includes(id) ? 'none' : '';
    // one grid column per shown button (empty columns would still take their gaps)
    const n = ORDER.filter((id) => !ids.includes(id)).length;
    this.root.style.gridTemplateColumns = ids.length ? `repeat(${n}, auto)` : '';
  }

  /** a button is left out (hide) */
  hidden(id: ActionId): boolean {
    return (this.btns[id].e.parentElement as HTMLElement).style.display === 'none';
  }

  set(id: ActionId, s: ActionState): void {
    const b = this.btns[id];
    // the icon (its text fallback is the label, so a new label rebuilds it too: rare, on a pick or a summon)
    const iconKey = `${s.icon.family}/${s.icon.id}/${s.label}`;
    if (iconKey !== b.iconKey) {
      b.iconKey = iconKey;
      b.icon.replaceChildren(iconEl(s.icon.family, s.icon.id, 64, s.label));
    }
    if (s.label !== b.label) b.lbl.textContent = b.label = s.label;
    const whyText = WHY_ON_ICON.has(id) ? (s.why ?? '') : '';
    if (whyText !== b.whyText) b.why.textContent = b.whyText = whyText;
    const title = s.why ?? s.label;
    if (title !== b.title) kitTip(b.e, (b.title = title));
    const cls = `k-slot act-btn${s.on ? ' on' : ''}${s.why ? ' off' : ''}`;
    if (cls !== b.cls) b.e.className = b.cls = cls;
  }
}

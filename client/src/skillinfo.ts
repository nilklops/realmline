// M15 skill readability: what a skill does, in plain Japanese. The one-line descriptions and the plain status
// explanations are data (data/skilltext.json, client only); every number on a card is computed here from the
// bundled master / crafting / tuning (the effective, hit-scaled shapes the server uses), never written by hand.
import text from '../../data/skilltext.json';
import { MASTER, type SkillDef, TUNING, statusLabel } from './master';

export interface SkillText {
  skills: Record<string, string>;
  summon_skills: Record<string, string>;
  statuses: Record<string, string>;
}
export const SKILL_TEXT: SkillText = text as SkillText;

/** a skill's (or summon skill's) one-line description, '' when none */
export const skillDesc = (id: string): string => SKILL_TEXT.skills[id] ?? SKILL_TEXT.summon_skills[id] ?? '';
/** what a status does, in plain words ('' when none) */
export const statusHint = (id: string): string => SKILL_TEXT.statuses[id] ?? '';

/** 3300 → 3.3秒, 10000 → 10秒, 120000 → 2分 */
export function secText(ms: number): string {
  if (ms >= 60000 && ms % 60000 === 0) return `${ms / 60000}分`;
  return `${Math.round(ms / 100) / 10}秒`;
}
/** metres, one decimal at most: 3.6m, 20m */
export const mText = (m: number): string => `${Math.round(m * 10) / 10}m`;

/** the short kind tag of a geometry (近接・扇, 射撃, …) */
export const GEOMETRY_TAG: Record<string, string> = {
  self: '自己強化', cone: '近接・扇', circle: '周囲', line: '直線', projectile: '射撃', arc: '曲射', ground: '地点', dash: '突進',
};

/** where a skill hits, from its (effective) shape: 「前方 3.6m・扇 95°」 */
export function areaText(sk: SkillDef): string {
  const r = sk.radius_or_half_width_m, R = sk.range_m;
  switch (sk.geometry) {
    case 'self': return '自分にかける';
    case 'cone': return `前方 ${mText(R)}・扇 ${Math.round(sk.angle_deg)}°`;
    case 'circle': return `自分のまわり 半径 ${mText(r)}${sk.ally ? 'の味方' : ''}`;
    case 'line': return `前へまっすぐ ${mText(R)}・幅 ${mText(2 * r)}`;
    case 'projectile': return `まっすぐ飛ぶ ${mText(R)}先まで`;
    case 'arc': return `山なりに ${mText(R)}先まで`;
    case 'ground':
      if (sk.pick) return `狙った地点（${mText(R)}先まで）にいちばん近い味方ひとり`;
      return `狙った地点（${mText(R)}先まで）の半径 ${mText(r)}${sk.ally ? 'の味方' : ''}`;
    case 'dash': return `前へ ${mText(R)} 突進・幅 ${mText(2 * r)}`;
    default: return sk.geometry;
  }
}

export interface StatusFact {
  id: string;
  label: string;
  /** the numbers: 「9秒・3秒ごとに 30」 */
  text: string;
  /** what it does, in plain words */
  hint: string;
}

const statusDef = (id: string) => MASTER.statuses.find((s) => s.id === id);
const pct = (x: number) => `${Math.round(x * 100)}%`;

/** one status a skill applies, with its duration and strength from the data */
export function statusFact(id: string, magnitude: number): StatusFact {
  const def = statusDef(id);
  const dur = def?.duration_ms ?? 0;
  const dm = (TUNING.status_default_magnitude ?? {}) as Record<string, number>;
  const mag = magnitude === 0 ? (dm[id] ?? 0) : magnitude;
  const d = dur > 0 ? secText(dur) : '';
  let text = d;
  switch (id) {
    case 'slow': text = `${pct(mag)}遅く・${d}`; break;
    case 'burn': case 'poison': text = `${d}・${secText(Number(MASTER.config.dot_tick_ms))}ごとに ${mag}`; break;
    case 'mark': text = `受けるダメージ +${pct(mag)}・${d}`; break;
    case 'rally': text = `与えるダメージ +${pct(mag)}・${d}`; break;
    case 'aegis': text = `${mag} まで受け止める・${d}`; break;
    case 'haste': text = `${pct(mag)}速く・${d}`; break;
    case 'chill': if (TUNING.mass_war) text = `${TUNING.mass_war.chill_stacks}つで縛り・${d}`; break;
    case 'static': if (TUNING.mass_war) text = `近くの${TUNING.mass_war.static_arc_n}人へ ${pct(TUNING.mass_war.static_arc_mul)}・${d}`; break;
  }
  let hint = statusHint(id);
  if (id === 'summon_resist') {
    const blocks = ((TUNING.summon_resist_blocks ?? []) as string[]).map(statusLabel);
    if (blocks.length) hint = `${blocks.join('・')}を受けなくなる`;
  }
  return { id, label: statusLabel(id), text, hint };
}

/** the target multipliers of a skill (summon skills: their own columns), or null */
function targetsOf(sk: SkillDef): { infantry: number; building: number; summon: number } | null {
  if (sk.target_multipliers) return sk.target_multipliers;
  const k = MASTER.summon_skills.find((x) => x.id === sk.id);
  return k ? { infantry: k.infantry_multiplier, building: k.building_multiplier, summon: k.summon_multiplier } : null;
}

export interface SkillFacts {
  /** 「Pw 22」, a channel adds its drain: 「Pw 10（使う間 1秒ごとに 9）」 */
  pw: string;
  /** 「120」, 「90×3回」, 「なし」 */
  power: string;
  kind: string;
  area: string;
  statuses: StatusFact[];
  /** 「兵 100%・建物 35%・召喚獣 50%」, or '' (no damage / no data) */
  targets: string;
  /** a plain note when one target kind stands out: 「建物には効きにくい」, '' */
  note: string;
  /** 「詠唱準備 が必要（魔力集中 で付く）」, '' */
  needs: string;
  /** 「出るまで 0.3秒」; a barrage adds its fall: 「出るまで 0.6秒・落ちるまで さらに 1.6秒」 */
  startup: string;
}

/** a heal's amount: 「回復 230」, a zone 「回復 55×6回（1秒ごと）」 */
export function healText(sk: SkillDef): string {
  const n = sk.zone_ticks ?? 0;
  return n > 1 ? `回復 ${sk.heal}×${n}回（${secText(sk.zone_tick_ms ?? 0)}ごと）` : `回復 ${sk.heal}`;
}

/** the skill of the same style that grants status id to its user (the required_effect hint), or undefined */
function producerOf(sk: SkillDef, id: string): SkillDef | undefined {
  return MASTER.skills.find((s) => s.enabled && s.geometry === 'self' && s.effects.some((e) => e.status_id === id) && s.style_ids.some((x) => sk.style_ids.includes(x)));
}

/** every number a skill card shows, from the data */
export function skillFacts(sk: SkillDef): SkillFacts {
  const drain = sk.channel_drain_pw ?? 0;
  const pw = drain > 0 ? `${sk.pw_cost}（使う間 ${secText(sk.channel_tick_ms ?? 0)}ごとに ${drain}）` : `${sk.pw_cost}`;
  const power = (sk.heal ?? 0) > 0 ? healText(sk) : sk.power <= 0 ? 'なし' : sk.hit_count > 1 ? `${sk.power}×${sk.hit_count}回` : `${sk.power}`;
  const statuses = sk.effects.map((e) => statusFact(e.status_id, e.magnitude));
  if (sk.spawn === 'cage') {
    const c = MASTER.crafting.cage;
    statuses.unshift({ id: 'cage', label: '檻', text: `柱 ${c.pillars}本・${secText(c.duration_ms)}`, hint: '柱の輪で囲み、中の敵を出られなくする（柱は壊せる）' });
    if (c.end_status) {
      const f = statusFact(c.end_status, c.end_magnitude);
      statuses.push({ ...f, hint: `檻が消えると中の敵にかかる。${f.hint}` });
    }
  }
  const t = sk.power > 0 ? targetsOf(sk) : null;
  const targets = t ? `兵 ${pct(t.infantry)}・建物 ${pct(t.building)}・召喚獣 ${pct(t.summon)}` : '';
  let note = '';
  if (t) {
    if (t.building >= 1 && t.infantry < 0.5) note = '建物によく効き、兵にはほとんど効かない';
    else if (t.summon >= 1 && t.infantry < 0.5) note = '召喚獣によく効き、兵にはほとんど効かない';
    else if (t.infantry >= 1 && t.building <= 0.1 && t.summon <= 0.1) note = '兵によく効き、建物や召喚獣にはほとんど効かない';
    else if (t.building >= 1) note = '建物にもよく効く';
  }
  let needs = '';
  if (sk.required_effect) {
    const p = producerOf(sk, sk.required_effect);
    needs = `「${statusLabel(sk.required_effect)}」中だけ使える${p ? `（「${p.name}」で付く）` : ''}`;
  }
  return { pw, power, kind: GEOMETRY_TAG[sk.geometry] ?? sk.geometry, area: areaText(sk), statuses, targets, note, needs, startup: `出るまで ${secText(sk.startup_ms)}${(sk.land_ms ?? 0) > 0 ? `・落ちるまで さらに ${secText(sk.land_ms ?? 0)}` : ''}` };
}

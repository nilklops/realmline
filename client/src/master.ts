// Game data for the client: the subset of data/master.json and
// data/tuning.json that vite.config.ts bundles (__MASTER__, __TUNING__).
// Numbers come from these files only.
import type { MusicTuning } from './musicdir';

export type Geometry = 'self' | 'cone' | 'circle' | 'line' | 'projectile' | 'arc' | 'ground' | 'dash';

export interface SkillDef {
  id: string;
  name: string;
  style_ids: string[];
  pw_cost: number;
  hit_count: number;
  hit_interval_ms: number;
  geometry: Geometry;
  range_m: number;
  radius_or_half_width_m: number;
  angle_deg: number;
  startup_ms: number;
  active_ms: number;
  recovery_ms: number;
  projectile_speed_mps: number | null;
  required_effect: string | null;
  effects: { status_id: string; magnitude: number }[];
  enabled: boolean;
  build_points: number;
  power: number;
  /** damage multipliers by target kind (master skills; the M15 skill card shows them) */
  target_multipliers?: { infantry: number; building: number; summon: number };
  channel_drain_pw?: number;
  channel_tick_ms?: number;
  /** crafted skills (data/crafting.json): the weapon whose owner may use it */
  requires_weapon?: string;
  /** crafted skills: 'cage' raises the cage's pillars at the target point ('' otherwise) */
  spawn?: string;
  // mass-war magic kits; absent = off
  /** a spell's element (fire, ice, lightning): 呼び水 (prime) changes the next spell by it */
  element?: string;
  /** the self skill that primes the caster's next spell with an element */
  prime?: boolean;
  /** a barrage: each hit falls this long after the cast fires (its telegraph stays up until the last landing) */
  land_ms?: number;
  // the healer; absent = off
  /** works on the caster's own team, never on enemies (heal / cleanse / buffs) */
  ally?: boolean;
  /** HP restored to each ally it reaches (per tick for a zone) */
  heal?: number;
  /** removes this many harmful statuses from each ally it reaches */
  cleanse?: number;
  /** a ground ally skill reaches only the ally nearest its point */
  pick?: boolean;
  /** a ground ally skill stays as a zone for zone_ticks ticks of zone_tick_ms */
  zone_ticks?: number;
  zone_tick_ms?: number;
}

export type DashShape = 'leap' | 'run' | 'hop' | 'back';
export interface VisualDash { start_frac: number; end_add_ms: number; height_m: number; shape: DashShape }
export interface AnimTuning {
  lod_full_m: number; lod_mid_m: number; lod_mid_hz: number; lod_far_hz: number;
  walk_min_mps: number; speed_smooth_ms: number; heavy_land_vy: number;
  visual_dash: Record<string, VisualDash>; dash_settle_ms: number;
  /** own body only (Task 33): after the arc the body holds at its landing point until root is within
   *  dash_hold_m of it or dash_hold_max_ms pass; its forward speed is capped at dash_catchup_mul × the
   *  arc's nominal speed (|dash range| / window) */
  dash_hold_m: number; dash_hold_max_ms: number; dash_catchup_mul: number;
}
export interface FxTuning {
  power_mid: number; power_heavy: number; flash_ms: number;
  hitstop_ms: [number, number, number]; hitstop_rate: number; hitstop_catchup_max: number; hitstop_max_m: number;
  shake_near_m: number;
  /** cast telegraphs in a crowd (telegraph.ts castTgStyle): enemy area marks within enemy_area_m, enemy aimed ones (cone, line, dash,
   * bolt) within enemy_dir_m; allies' area marks within ally_area_m, faint; allies' aimed ones never */
  tg: { enemy_area_m: number; enemy_dir_m: number; ally_area_m: number };
  front: FrontTuning;
  /** the fx distance budget (fxbudget.ts) */
  budget: FxBudgetTuning;
  /** the camera's hit feel (camfeel.ts): trauma shake, kick, FOV punch; per-tier arrays by powerTier */
  feel: {
    trauma_decay_per_s: number; same_moment_ms: number; same_moment_mul: number;
    max_shift_m: number; max_yaw_deg: number; max_pitch_deg: number; max_roll_deg: number; noise_hz: number;
    melee_trauma: [number, number, number]; ranged_trauma: [number, number, number]; hurt_trauma: [number, number, number]; slam_trauma: [number, number, number];
    melee_kick_m: [number, number, number]; hurt_kick_m: [number, number, number]; kick_rise_ms: number; kick_tau_ms: number;
    heavy_fov_deg: number; kill_fov_deg: number; kill_trauma: number; fov_ms: number;
  };
  debris: [number, number, number]; pool_lit: number; pool_add: number; trail_life_ms: number;
  proj: ProjFxTuning;
  hit: HitFxTuning;
  status: StatusFxTuning;
  feedback: FeedbackTuning;
  audio: AudioTuning;
}

/**
 * The fx distance budget (fxbudget.ts, mass-war spec 7.2): others' effects are full within full_m (my target's within
 * target_full_m), lite (fewer cubes, no light, shorter) within lite_m, a single mark within mark_m, none beyond;
 * barrage landings keep a mark to info_m. Others' full effects per frame / per second are capped (frame_full,
 * sec_full; over: lite), lite ones too (frame_lite, sec_lite; over: mark). At most `lights` effect glows (impact
 * flashes, cast glints) per frame, the nearest. A lite effect keeps 1 in lite_keep cubes, living lite_life as long.
 */
export interface FxBudgetTuning {
  full_m: number; lite_m: number; mark_m: number; info_m: number; target_full_m: number;
  frame_full: number; frame_lite: number; sec_full: number; sec_lite: number; lights: number; lite_keep: number; lite_life: number;
}

/**
 * The minimap's front indicator (hud/front.ts): recomputed every update_ms over cell_m cells; a cell is a clash when
 * its r_m circle holds at least min_each of both sides; at most `marks` clash marks (pulse_ms per pulse); the largest
 * ally group: most allies within group_r_m, at least group_min
 */
export interface FrontTuning { update_ms: number; cell_m: number; r_m: number; min_each: number; marks: number; group_r_m: number; group_min: number; pulse_ms: number }

/** PvP hit feedback (Task 40): hit marker, damage numbers, enemy HP trail, kill feed, being-hit vignette and arcs, target */
export interface FeedbackTuning {
  /** the hit marker shows this long (a kill: marker_kill_ms), fully opaque for marker_hold_ms and then fading linearly;
   * hits within combo_ms of the last add to its count */
  marker_ms: number; marker_hold_ms: number; marker_kill_ms: number; combo_ms: number;
  /** my hits on one target (and the hits I take) within merge_ms of the last one add up into one number, for at most merge_max_ms */
  merge_ms: number; merge_max_ms: number;
  /** allies' names show within ally_name_m (farther: a dot); enemies' bars (no name) within enemy_bar_m, names only on my target or focus */
  ally_name_m: number; enemy_bar_m: number;
  /** an enemy I hit keeps its big HP bar this long; the lost chunk holds trail_hold_ms then falls trail_fall_per_s (share of max HP per s) */
  focus_ms: number; trail_hold_ms: number; trail_fall_per_s: number;
  /** kill feed: at most feed_max lines, each for feed_ms */
  feed_max: number; feed_ms: number;
  /** others' kills in one map cell within feed_group_ms make one army line ("ほ5　味方 2 倒れた／敵 3 倒れた") */
  feed_group_ms: number;
  /** red edge when hit: strength vignette_min + vignette_gain × damage share (≤ 1), fading over vignette_ms */
  vignette_min: number; vignette_gain: number; vignette_ms: number;
  /** direction arcs to the attacker: `arcs` slots, each fading over arc_ms */
  arc_ms: number; arcs: number;
  /** below this HP share the edge pulses once per heartbeat_ms */
  low_hp: number; heartbeat_ms: number;
  /** the enemy within target_px of the aim point (and target_max_m) is the target; its ground ring radius (m) */
  target_px: number; target_max_m: number; ring_r_m: number;
  /** the ring hides when the target is within ring_hide_m of me (it would wrap my own legs at melee range: the DOM ring
   * has no depth test) and reaches full opacity at ring_full_m */
  ring_hide_m: number; ring_full_m: number;
  /** plate declutter (feedback.ts declutterPlates): at most plate_full_max named plates on screen; a plate over one
   * already placed moves up past it (plate_gap_px apart), at most plate_nudges times and plate_lift_max_px in all,
   * else it loses its name (a bar), and a bar that still overlaps hides (not my target or focus) */
  plate_full_max: number; plate_nudges: number; plate_gap_px: number; plate_lift_max_px: number;
}

/** procedural sound (Task 40): voice cap, default volume, distance roll-off (ref_m full, silent from max_m), step stride */
export interface AudioTuning {
  voices: number; volume: number; ref_m: number; max_m: number; step_m: number; impact_near_m: number; hit_other_max_m: number;
  /** music and ambience (musicdir.ts): the music volume's default, the director's tick (ms) and its rules */
  music: MusicTuning & { volume: number; tick_ms: number };
  /**
   * the SFX files (audio.ts): each id's gain (the files are loudness-normalized, so this sets the mix; × the caller's
   * gain and spatial falloff) and voice cap; the pitch (playbackRate ±) and gain (± dB) jitter of each play
   */
  sfx: { gain: Record<string, number>; cap: Record<string, number>; pitch_jitter: number; gain_jitter_db: number };
}

/** hit debris, sparks, burst and slam dust (Task 35: the 2026-11-30 "more conspicuous" ruling); per-tier arrays are [light, medium, heavy] */
export interface HitFxTuning {
  /** sparks per tier on a body hit; metal sparks of a blocked hit */
  sparks: [number, number, number]; block_sparks: number;
  /** smallest debris / spark cube per tier in grains (2.2 cm); each cube adds 0 or 1 grain at random */
  debris_grains: [number, number, number]; spark_grains: [number, number, number];
  /**
   * the additive burst at the contact point: n cubes per tier (0: none); a small tinted core of size m per tier
   * (grow: its scale gain over life s), then n − 1 smaller cubes thrown outward at about speed m/s
   */
  burst: { n: [number, number, number]; size: [number, number, number]; life_s: number; grow: number; speed: number };
  /** the slam's dust ring: n cubes of grains[0]..grains[1], kicked up from lift_m above the ground at radius_m, speed m/s; a burst of burst cubes at the centre */
  slam: { n: number; grains: [number, number]; lift_m: number; radius_m: number; speed: number; burst: number; burst_size: number };
}

/** status looks on the body (Task 35): cube counts n, sizes (m), radii r (m), heights y (m above the feet) */
export interface StatusFxTuning {
  /** snare (縛り): the ice shell */
  snare: { n: number; size: number; r: number; glints: number; glint_size: number };
  slow: { n: number; size: number; r: number; y: [number, number] };
  stun: { n: number; size: number; core: number; r: number };
  poison: { n: number; size: number; every_ms: number };
  /** mark (印): shards round the chest, a burst of them when it lands */
  mark: { n: number; size: number; burst: number };
  /**
   * the pop when a status turns on: a small additive core of core m in the (whitened) status colour that grows by
   * core_grow, and n additive and `lit` lit cubes in the status colour flying out at speed, life s
   */
  pop: { n: number; lit: number; size: number; core: number; core_grow: number; speed: number; life_s: number };
}

/** projectile and impact looks (user ruling 2026-11-30: effects must read at 15-20 m) */
export interface ProjFxTuning {
  /** head grains per axis × this (fireball 5 → 15 grains, 0.33 m) */
  head_scale: number;
  /** the additive halo: the head shape at halo_scale × its grains, tinted head colour × halo_k; at most halo_cap per look */
  halo_scale: number; halo_k: number; halo_cap: number;
  /** tail cube size ×; at most tail_max_per_s tail cubes a second per shot (the step grows with speed); arrow streak half width (m) */
  tail_size_mul: number; tail_max_per_s: number; streak_half_w: number;
  /** impact cube size × */
  impact_size_mul: number;
  /** the additive flash at an impact: n cubes (size m, then smaller), life s, grow */
  flash: { n: number; size: number; life_s: number; grow: number };
}

export interface BuildingDef {
  id: string;
  name: string;
  crystal_cost: number;
  hp: number;
  build_sec: number;
  cap_by_mode: Record<string, number>;
  territory_radius_blocks: number;
  placement_rule: 'own_exclusive' | 'own_including_overlap' | 'base_only' | 'any';
  rebuildable: boolean;
  enabled: boolean;
  max_per_player_per_war: number | null;
  radar_radius_blocks: number;
}

export interface ItemDef {
  id: string;
  name: string;
  cost: number;
  resource: 'HP' | 'PW';
  total: number;
  tick_amount: number;
  tick_interval_ms: number;
  enabled: boolean;
}

export interface ModeOverride {
  mode_id: string;
  mining_interval_multiplier: number;
  building_cost_multiplier: number;
  building_hp_multiplier: number;
  summon_cost_multiplier: number;
  summon_hp_multiplier: number;
  building_time_multiplier: number;
  item_budget: number;
}

export interface MapDef {
  id: string;
  /** the map's name (双河平原) */
  name?: string;
  mode_id: string;
  size_m: number;
  bases: { team: string; x_m: number; z_m: number }[];
  crystals: { id: string; x_m: number; z_m: number; reserve: number }[];
  /** a match server on this map runs the tutorial */
  tutorial?: boolean;
  /** a match server on this map runs the practice range (server/practicerange.go) */
  range?: boolean;
}

export interface SummonDef {
  id: string;
  name: string;
  crystal_cost: number | null;
  hp: number;
  pw: number;
  speed_multiplier: number;
  required_building: string;
  type_cap: number | null;
  enabled: boolean;
  role: string;
  can_trade: boolean;
  can_build: boolean;
}

export interface SummonSkillDef {
  id: string;
  summon_id: string;
  name: string;
  pw_cost: number;
  power: number;
  geometry: Geometry;
  range_m: number | null;
  range_blocks: number | null;
  radius_or_half_width_m: number;
  angle_deg: number;
  infantry_multiplier: number;
  building_multiplier: number;
  summon_multiplier: number;
  hit_count: number;
  hit_interval_ms: number;
  startup_ms: number;
  active_ms: number;
  recovery_ms: number;
  effect_id: string | null;
  effect_magnitude: number;
  channel_drain_pw: number;
  channel_tick_ms: number;
  enabled: boolean;
}

export interface ClientMaster {
  version: string;
  config: Record<string, number | string | boolean> & {
    camera_distance_min_m: number;
    camera_distance_max_m: number;
    camera_horizontal_fov_deg: number;
    camera_pitch_down_max_deg: number;
    server_tick_hz: number;
    infantry_radar_radius_m: number;
    near_radar_hz: number;
    far_replication_hz: number;
    radar_far_hz: number;
    skill_slots: number;
    loadout_budget: number;
    war_hp: number;
    personal_crystal_cap: number;
    warehouse_cap: number;
    warehouse_range_m: number;
    warehouse_transfer_max: number;
    trade_range_m: number;
    mining_range_m: number;
    construction_range_m: number;
    build_max_slope_deg: number;
    mine_fast_until: number;
    mine_fast_ms: number;
    mine_slow_ms: number;
    self_mine_cap: number;
    item_use_recovery_ms: number;
    reconnect_reserve_sec: number;
  };
  styles: { id: string; name: string; family_id: string; enabled: boolean; role?: string }[];
  statuses: { id: string; name: string; duration_ms: number }[];
  skills: SkillDef[];
  loadouts: { style_id: string; skill_ids: string[] }[];
  modes: { id: string; base_radius_m: number; max_duration_sec: number; map_size_m: number; summon_total_cap: number }[];
  summons: SummonDef[];
  summon_skills: SummonSkillDef[];
  mode_overrides: ModeOverride[];
  buildings: BuildingDef[];
  items: ItemDef[];
  maps: MapDef[];
  crafting: CraftingData;
}

/** data/crafting.json as bundled (its skills are in ClientMaster.skills) */
export interface WeaponDef {
  id: string; name: string; style: string; elements: string[]; skills: string[];
  look: string;
}
export interface CageDef {
  pillar_type: string; pillars: number; ring_radius_m: number; pillar_size_m: number; pillar_height_m: number;
  pillar_hp: number; duration_ms: number; end_status: string; end_magnitude: number;
}
/** the contribution score rule (crafting.json rewards.score; Go data.RewardTable.ContributionScore) */
export interface ScoreRule { kill: number; build: number; mined_per: number; damage_per: number; cap: number }
export interface CraftingData { weapons: WeaponDef[]; cage: CageDef; score: ScoreRule }

export interface ClientTuning {
  /** M14 horses (sim.Params Ride*, server horse rules) */
  horse: { speed_mul: number; accel_mps2: number; brake_mps2: number; turn_slow_dps: number; turn_fast_dps: number; hop_mul: number; max_hp: number;
    mount_cast_ms: number; combat_lock_ms: number; fall_cooldown_ms: number; regen_share_per_s: number; thrown_stagger_ms: number; dismount_cast_lock_ms: number };
  /** sprint (held Shift; sim/sprint.go): speed × speed_mul, stamina 0..stamina_max */
  sprint: { speed_mul: number; stamina_max: number; drain_per_s: number; regen_per_s: number; regen_delay_ms: number; restart_min: number; hit_regen_delay_ms: number };
  capsule_radius: number;
  capsule_height: number;
  arc_apex_m: number;
  cast_origin_h: number;
  line_pitch_max_deg: number;
  offered_styles: string[];
  stealth_reveal_m: number;
  stealth_speed_mul: number;
  /** infantry walk speed override (m/s); absent → config.movement_speed_mps */
  movement_speed_mps?: number;
  /** side step startup / recovery overrides (ms, Task 38); absent → config.step_startup_ms / step_recovery_ms */
  step_startup_ms?: number;
  step_recovery_ms?: number;
  backstep_m: Record<string, number>;
  /** the mass-war statuses' rules (2026-12-08): brace, rally, chill (chill_stacks turn into snare), static arcs */
  mass_war?: { brace_half_deg: number; brace_mul: number; brace_catch_m: number; rally_aura_m: number; prime_ms?: number;
    chill_stacks: number; static_arc_m: number; static_arc_n: number; static_arc_mul: number;
    /** round 16, wars only: an ice spell's hit on a snared (縛り) target deals ×ice_snared_mul */
    ice_snared_mul?: number };
  interp_delay_ms: number;
  camera_pitch_up_max_deg: number;
  camera_collision_margin_m: number;
  remote_hide_after_ms: number;
  reconcile_snap_m: number;
  interp_teleport_m: number;
  nameplate_max_m: number;
  base_radar_radius_blocks: number;
  anim: AnimTuning;
  fx: FxTuning;
  input_catchup_max: number;
  input_pending_max: number;
  footprints: Record<string, [number, number]>;
  building_heights: Record<string, number>;
  min_spacing_m: number;
  request_max_len: number;
  summon_hit: Record<string, [number, number]>;
  summon_projectile_speed_mps: Record<string, number>;
  summon_facility_range_m: number;
  summon_resist_blocks: string[];
  /** base-camp: a style change at the home base during a war (server restyle.go): once per cooldown, after this long out of combat */
  restyle_cooldown_ms: number;
  restyle_peace_ms: number;
  hit_scale?: HitScale;
  [k: string]: unknown;
}

export const TUNING: ClientTuning = __TUNING__;

/**
 * Wider hit shapes (Task 42, tuning.hit_scale): melee = a cone whose master range_m is at most melee_max_range_m
 * (range × melee_range_mul, angle + melee_angle_add_deg); projectile/arc, line and dash widths and circle/ground radii
 * are multiplied. Absent: master's shapes.
 */
export interface HitScale {
  melee_range_mul: number; melee_angle_add_deg: number; melee_max_range_m: number;
  projectile_width_mul: number; line_width_mul: number; dash_width_mul: number; area_radius_mul: number;
}

/** data.HitScale.Apply: the skill with its effective hit shape (the server's numbers, bit for bit). */
export function effectiveSkill(s: SkillDef, h: HitScale | undefined): SkillDef {
  if (!h) return s;
  const out = { ...s };
  switch (s.geometry) {
    case 'cone':
      if (s.range_m <= h.melee_max_range_m) {
        out.range_m = s.range_m * h.melee_range_mul;
        out.angle_deg = s.angle_deg + h.melee_angle_add_deg;
      }
      break;
    case 'projectile': case 'arc': out.radius_or_half_width_m = s.radius_or_half_width_m * h.projectile_width_mul; break;
    case 'line': out.radius_or_half_width_m = s.radius_or_half_width_m * h.line_width_mul; break;
    case 'dash': out.radius_or_half_width_m = s.radius_or_half_width_m * h.dash_width_mul; break;
    case 'circle': case 'ground': out.radius_or_half_width_m = s.radius_or_half_width_m * h.area_radius_mul; break;
  }
  return out;
}

const RAW_MASTER: ClientMaster = __MASTER__;
/** master data with every skill's effective hit shape applied: the one place the client widens shapes, so range
 * previews, telegraphs and effect sizes all match what the server hits */
export const MASTER: ClientMaster = { ...RAW_MASTER, skills: RAW_MASTER.skills.map((s) => effectiveSkill(s, TUNING.hit_scale)) };
export const ANIM: AnimTuning = TUNING.anim;
export const FXT: FxTuning = TUNING.fx;
export const PFX: ProjFxTuning = FXT.proj;

const skillById = new Map(MASTER.skills.map((s) => [s.id, s]));
const statusName = new Map(MASTER.statuses.map((s) => [s.id, s.name]));
const styleName = new Map(MASTER.styles.map((s) => [s.id, s.name]));

export const skill = (id: string): SkillDef | undefined => skillById.get(id);
export const statusLabel = (id: string): string => statusName.get(id) ?? id;
export const styleLabel = (id: string): string => styleName.get(id) ?? id;

const eps = 1e-9;
/** data.ceilEps: ceil with a 1e-9 tolerance (5-player multipliers: costs and times round up). */
export const ceilEps = (x: number): number => Math.ceil(x - eps);

/** Building types offered in P1 (build.Types, in that order). */
export const BUILD_TYPES = ['territory_tower', 'frontier_tower', 'guard_tower', 'wall', 'scaffold', 'siege_foundry', 'spirit_gate'] as const;

const buildingById = new Map(MASTER.buildings.map((b) => [b.id, b]));
export const building = (id: string): BuildingDef | undefined => buildingById.get(id);
export const item = (id: string): ItemDef | undefined => MASTER.items.find((i) => i.id === id);
export const modeOverride = (mode: string): ModeOverride | undefined => MASTER.mode_overrides.find((o) => o.mode_id === mode);
export const modeDef = (mode: string) => MASTER.modes.find((m) => m.id === mode);
export const mapDef = (id: string): MapDef | undefined => MASTER.maps.find((m) => m.id === id);
export const defaultLoadout = (style: string): string[] => MASTER.loadouts.find((l) => l.style_id === style)?.skill_ids ?? [];

/** data.Rules.Building: mode-adjusted cost, HP, build time (ms) and cap. */
export function buildingStats(id: string, mode: string): { cost: number; hp: number; buildMs: number; cap: number } | null {
  const b = building(id), ov = modeOverride(mode);
  if (!b || !ov) return null;
  return {
    cost: ceilEps(b.crystal_cost * ov.building_cost_multiplier),
    hp: Math.floor(b.hp * ov.building_hp_multiplier + 0.5 + eps),
    buildMs: ceilEps(b.build_sec * 1000 * ov.building_time_multiplier),
    cap: b.cap_by_mode[mode] ?? 0,
  };
}

/** data.Rules.MiningMs: the mining interval for a player holding `held`, or -1 at the self-mine cap. */
export function miningMs(held: number, mode: string): number {
  const c = MASTER.config, ov = modeOverride(mode);
  const base = held < c.mine_fast_until ? c.mine_fast_ms : held < c.self_mine_cap ? c.mine_slow_ms : -1;
  if (base < 0) return -1;
  return ceilEps(base * (ov?.mining_interval_multiplier ?? 1));
}

/** The item budget of a war in this mode (mode_overrides item_budget, else config). */
export const itemBudget = (mode: string): number => modeOverride(mode)?.item_budget ?? Number(MASTER.config.item_budget);

/** Infantry walk speed (m/s): tuning movement_speed_mps, else config (data.Master.WalkSpeedMps). */
export const walkSpeedMps = (): number => TUNING.movement_speed_mps ?? Number(MASTER.config.movement_speed_mps);

/**
 * Side step timing (ms): the still startup, the move (= the i-frames, config.step_invincible_ms) and the
 * recovery. Startup and recovery are tuning's when set, else config's (data.Master.StepStartupMS /
 * StepRecoveryMS, sim.ParamsFromJSON).
 */
export const stepTiming = (): { startupMs: number; moveMs: number; recoveryMs: number } => ({
  startupMs: TUNING.step_startup_ms ?? Number(MASTER.config.step_startup_ms),
  moveMs: Number(MASTER.config.step_invincible_ms),
  recoveryMs: TUNING.step_recovery_ms ?? Number(MASTER.config.step_recovery_ms),
});

/** Summon types offered in P2b (summon.Types, in that order). */
export const SUMMON_TYPES = ['cavalier', 'siege_beast', 'war_spirit'] as const;

/** data.Rules.Summon: mode-adjusted cost, HP, Pw, type cap, speed and building; null for an unknown or disabled summon. */
export function summonStats(
  id: string,
  mode: string,
): { cost: number; hp: number; pw: number; typeCap: number; speedMul: number; building: string; skills: string[] } | null {
  const s = MASTER.summons.find((x) => x.id === id), ov = modeOverride(mode);
  if (!s || !s.enabled || !ov) return null;
  return {
    cost: ceilEps((s.crystal_cost ?? 0) * ov.summon_cost_multiplier),
    hp: Math.floor(s.hp * ov.summon_hp_multiplier + 0.5 + eps),
    pw: s.pw,
    typeCap: s.type_cap ?? 0,
    // master's multiplier is relative to config's walk speed; keep the summon's absolute speed
    speedMul: (s.speed_multiplier * Number(MASTER.config.movement_speed_mps)) / walkSpeedMps(),
    building: s.required_building,
    skills: summonLoadout(id),
  };
}

/** The enabled skill ids of a summon, in master summon_skills order. */
export const summonLoadout = (id: string): string[] =>
  MASTER.summon_skills.filter((k) => k.summon_id === id && k.enabled).map((k) => k.id);

/** data.Rules.SummonSkill: a summon skill in the SkillDef shape (same conversion as the server). */
export function summonSkillDef(id: string, mode: string): SkillDef | undefined {
  const k = MASTER.summon_skills.find((x) => x.id === id), md = modeDef(mode);
  if (!k || !k.enabled || !md) return undefined;
  const range = k.range_blocks ? (k.range_blocks * md.map_size_m) / 8 : (k.range_m ?? 0);
  return {
    id: k.id,
    name: k.name,
    style_ids: [],
    pw_cost: k.pw_cost,
    hit_count: k.hit_count,
    hit_interval_ms: k.hit_interval_ms,
    geometry: k.geometry,
    range_m: range,
    radius_or_half_width_m: k.radius_or_half_width_m,
    angle_deg: k.angle_deg,
    startup_ms: k.startup_ms,
    active_ms: k.active_ms,
    recovery_ms: k.recovery_ms,
    projectile_speed_mps: TUNING.summon_projectile_speed_mps[k.id] ?? null,
    required_effect: null,
    effects: k.effect_id ? [{ status_id: k.effect_id, magnitude: k.effect_magnitude }] : [],
    enabled: k.enabled,
    build_points: 0,
    power: k.power,
    channel_drain_pw: k.channel_drain_pw,
    channel_tick_ms: k.channel_tick_ms,
  };
}

/** A skill by id: infantry skills first, then summon skills. */
export const anySkill = (id: string, mode: string): SkillDef | undefined => skill(id) ?? summonSkillDef(id, mode);

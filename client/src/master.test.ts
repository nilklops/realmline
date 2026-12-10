import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { stepTiming, walkSpeedMps, ANIM, anySkill, building, FXT, MASTER, skill, TUNING, summonLoadout, summonSkillDef, summonStats, SUMMON_TYPES } from './master';

describe('summon master data', () => {
  it('summonStats applies the mode multipliers', () => {
    expect(summonStats('war_spirit', 'war_5')).toMatchObject({ cost: 33, hp: 3120, typeCap: 1 });
    expect(summonStats('cavalier', 'war_5')).toMatchObject({ cost: 17, hp: 2730, pw: 100, typeCap: 0, speedMul: (2.35 * 5) / 6.5, building: 'base' });
    expect(summonStats('siege_beast', 'war_5')).toMatchObject({ cost: 20, hp: 4550, building: 'siege_foundry' });
    expect(summonStats('transport', 'war_5')).toBeNull();
    expect(SUMMON_TYPES).toHaveLength(3);
  });
  it('side step timing is tuning step_startup_ms / step_recovery_ms over master config (Task 38)', () => {
    expect(stepTiming()).toEqual({ startupMs: 60, moveMs: 450, recoveryMs: 200 });
    expect([MASTER.config.step_startup_ms, MASTER.config.step_invincible_ms, MASTER.config.step_recovery_ms].map(Number)).toEqual([300, 450, 250]);
  });
  it('walk speed is tuning movement_speed_mps; summons keep their absolute speed', () => {
    expect(walkSpeedMps()).toBe(6.5);
    expect(Number(MASTER.config.movement_speed_mps)).toBe(5);
    for (const id of SUMMON_TYPES) {
      const s = summonStats(id, 'war_5')!, m = MASTER.summons.find((x) => x.id === id)!;
      expect(s.speedMul * walkSpeedMps()).toBeCloseTo(m.speed_multiplier * 5, 9);
    }
  });
  it('summonSkillDef converts a summon skill', () => {
    const c = summonSkillDef('cannon', 'war_5')!;
    expect(c.range_m).toBeCloseTo(39.0625, 9);
    expect(c.projectile_speed_mps).toBe(22);
    expect(c.hit_count).toBe(2);
    expect(summonSkillDef('ice_chain', 'war_5')!.effects).toEqual([{ status_id: 'slow', magnitude: 0.3 }]);
    expect(summonSkillDef('dark_aura', 'war_5')).toMatchObject({ channel_drain_pw: 9, channel_tick_ms: 3000 });
    expect(summonSkillDef('basic_melee', 'war_5')).toBeUndefined();
  });
  it('summonLoadout lists skills in master order', () => {
    expect(summonLoadout('cavalier')).toEqual(['lance_jab', 'lance_thrust', 'resist']);
    expect(summonLoadout('war_spirit')).toEqual(['sickle', 'ice_chain', 'dark_aura']);
  });
  it('anySkill finds infantry and summon skills', () => {
    expect(anySkill('basic_melee', 'war_5')!.geometry).toBe('cone');
    expect(anySkill('cannon', 'war_5')!.geometry).toBe('arc');
    expect(anySkill('nope', 'war_5')).toBeUndefined();
  });
  it('radar fields are typed and present', () => {
    expect(building('territory_tower')!.radar_radius_blocks).toBe(1.5);
    expect(building('wall')!.radar_radius_blocks).toBe(0);
    expect(TUNING.base_radar_radius_blocks).toBe(1.5);
    expect(MASTER.config.radar_far_hz).toBe(0.2);
  });
});

describe('motion and effect tuning (spec 6.18)', () => {
  it('anim values', () => {
    expect(ANIM).toMatchObject({ lod_full_m: 25, lod_mid_m: 60, lod_mid_hz: 30, lod_far_hz: 15, walk_min_mps: 0.6, speed_smooth_ms: 120, heavy_land_vy: 7, dash_settle_ms: 120, dash_hold_m: 0.3, dash_hold_max_ms: 600, dash_catchup_mul: 2 });
    expect(ANIM.visual_dash.leap_strike).toEqual({ start_frac: 0.35, end_add_ms: 0, height_m: 1.1, shape: 'leap' });
    expect(ANIM.visual_dash.shield_charge).toEqual({ start_frac: 0.5, end_add_ms: 100, height_m: 0, shape: 'run' });
    expect(ANIM.visual_dash.venom_dash).toEqual({ start_frac: 0.4, end_add_ms: 100, height_m: 0.4, shape: 'hop' });
    expect(ANIM.visual_dash.power_cut).toEqual({ start_frac: 0.4, end_add_ms: 100, height_m: 0.3, shape: 'hop' });
    expect(ANIM.visual_dash.retreat_arrow).toEqual({ start_frac: 0.2, end_add_ms: 150, height_m: 0.35, shape: 'back' });
    expect(Object.keys(ANIM.visual_dash).sort()).toEqual(['leap_strike', 'power_cut', 'retreat_arrow', 'shield_charge', 'venom_dash']);
  });
  it('fx values', () => {
    expect(FXT).toEqual({
      power_mid: 120, power_heavy: 250, flash_ms: 110, hitstop_ms: [40, 70, 100], hitstop_rate: 0.05, hitstop_catchup_max: 1.5, hitstop_max_m: 30,
      shake_near_m: 6,
      tg: { enemy_area_m: 70, enemy_dir_m: 25, ally_area_m: 40 },
      budget: { full_m: 25, lite_m: 45, mark_m: 60, info_m: 70, target_full_m: 45, frame_full: 6, frame_lite: 12, sec_full: 90, sec_lite: 240, lights: 4, lite_keep: 3, lite_life: 0.6 },
      front: { update_ms: 500, cell_m: 16, r_m: 25, min_each: 2, marks: 4, group_r_m: 20, group_min: 3, pulse_ms: 1200 },
      feel: {
        trauma_decay_per_s: 1.8, same_moment_ms: 40, same_moment_mul: 0.25, max_shift_m: 0.05, max_yaw_deg: 0.9, max_pitch_deg: 0.9, max_roll_deg: 1.8, noise_hz: 13,
        melee_trauma: [0.22, 0.32, 0.5], ranged_trauma: [0.06, 0.1, 0.18], hurt_trauma: [0.3, 0.42, 0.62], slam_trauma: [0.25, 0.35, 0.5],
        melee_kick_m: [0.04, 0.07, 0.12], hurt_kick_m: [0.08, 0.12, 0.2], kick_rise_ms: 35, kick_tau_ms: 110, heavy_fov_deg: 1.5, kill_fov_deg: 4, kill_trauma: 0.35, fov_ms: 320,
      }, debris: [24, 48, 80], pool_lit: 2048, pool_add: 2048, trail_life_ms: 120,
      proj: {
        head_scale: 3, halo_scale: 1.4, halo_k: 0.55, halo_cap: 64, tail_size_mul: 1.5, tail_max_per_s: 640, streak_half_w: 0.04,
        impact_size_mul: 2, flash: { n: 3, size: 0.26, life_s: 0.2, grow: 1.5 },
      },
      hit: {
        sparks: [16, 22, 28], block_sparks: 20, debris_grains: [3, 3, 4], spark_grains: [3, 3, 4],
        burst: { n: [0, 10, 14], size: [0, 0.15, 0.19], life_s: 0.18, grow: 0.6, speed: 3.2 },
        slam: { n: 64, grains: [3, 5], lift_m: 0.3, radius_m: 0.45, speed: 4, burst: 10, burst_size: 0.17 },
      },
      status: {
        snare: { n: 72, size: 0.077, r: 0.48, glints: 10, glint_size: 0.055 },
        slow: { n: 24, size: 0.088, r: 0.5, y: [0.3, 0.55] },
        stun: { n: 6, size: 0.15, core: 0.077, r: 0.42 },
        poison: { n: 6, size: 0.11, every_ms: 120 },
        mark: { n: 14, size: 0.077, burst: 20 },
        pop: { n: 24, lit: 12, size: 0.099, core: 0.18, core_grow: 0.6, speed: 3.8, life_s: 0.35 },
      },
      feedback: {
        marker_ms: 300, marker_hold_ms: 150, marker_kill_ms: 560, combo_ms: 650, merge_ms: 450, merge_max_ms: 1600, ally_name_m: 20, enemy_bar_m: 12, focus_ms: 3500, trail_hold_ms: 380, trail_fall_per_s: 0.8,
        feed_max: 5, feed_ms: 6500, feed_group_ms: 10000, vignette_min: 0.3, vignette_gain: 2.4, vignette_ms: 700, arc_ms: 1200, arcs: 4, low_hp: 0.3, heartbeat_ms: 950,
        target_px: 64, target_max_m: 50, ring_r_m: 0.8, ring_hide_m: 2.5, ring_full_m: 3.5,
        plate_full_max: 6, plate_nudges: 3, plate_gap_px: 2, plate_lift_max_px: 48,
      },
      audio: { voices: 16, volume: 0.5, ref_m: 6, max_m: 45, step_m: 1.15, impact_near_m: 18, hit_other_max_m: 16, music: expect.any(Object), sfx: expect.any(Object) },
    });
  });
  it('skills carry power', () => {
    expect(skill('ambush')!.power).toBe(260);
    expect(skill('shield_strike')!.power).toBe(0);
  });
});

describe('hit shapes (Task 42: tuning.hit_scale)', () => {
  it('skill() gives the widened shapes', () => {
    const s = (id: string) => skill(id)!;
    expect(s('basic_melee').range_m).toBeCloseTo(3.6, 9);
    expect(s('basic_melee').angle_deg).toBe(90);
    expect(s('axe_strike').range_m).toBeCloseTo(4.2, 9);
    expect(s('axe_strike').angle_deg).toBe(95);
    expect(s('shield_strike').range_m).toBeCloseTo(3.6, 9);
    expect(s('shield_strike').angle_deg).toBe(105);
    expect([s('inferno').range_m, s('inferno').angle_deg]).toEqual([15, 60]);
    expect(s('fire_bolt').radius_or_half_width_m).toBeCloseTo(0.84, 9);
    expect(s('fire_bolt').range_m).toBe(22);
    expect(s('fire_bolt').projectile_speed_mps).toBe(60);
    expect(s('shock_line').radius_or_half_width_m).toBeCloseTo(1.5, 9);
    expect(s('shield_charge').radius_or_half_width_m).toBeCloseTo(1.68, 9);
    expect(s('fire_burst').radius_or_half_width_m).toBeCloseTo(6.6, 9);
    // MASTER.skills is the same effective table (prep / effect tables read it directly)
    expect(MASTER.skills.find((k) => k.id === 'basic_melee')).toBe(skill('basic_melee'));
  });
  it('agrees exactly with the server (client/src/testdata/hit-shapes.json from go test ./data)', () => {
    const f = JSON.parse(readFileSync(new URL('./testdata/hit-shapes.json', import.meta.url), 'utf8')) as {
      skills: { id: string; geometry: string; range_m: number; radius_or_half_width_m: number; angle_deg: number }[];
    };
    expect(f.skills.length).toBe(MASTER.skills.length);
    for (const w of f.skills) {
      const s = skill(w.id)!;
      expect({ id: s.id, geometry: s.geometry, range_m: s.range_m, radius_or_half_width_m: s.radius_or_half_width_m, angle_deg: s.angle_deg }).toEqual(w);
    }
  });
});

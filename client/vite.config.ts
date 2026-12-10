import { createHash } from 'node:crypto';
import { createReadStream, existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { extname, join, normalize, resolve } from 'node:path';
import type { Connect } from 'vite';
import { defineConfig } from 'vite';

const master = JSON.parse(readFileSync(new URL('../data/master.json', import.meta.url), 'utf8'));
const tuning = JSON.parse(readFileSync(new URL('../data/tuning.json', import.meta.url), 'utf8'));
// crafting.json: the crafted weapons, their skills (merged into skills below, as data.Load merges them into
// the Go master), the cage and the contribution score rule.
const craftingBytes = readFileSync(new URL('../data/crafting.json', import.meta.url));
const crafting = JSON.parse(craftingBytes.toString('utf8'));
// The client's protocol version is data.Master.Version: master.json meta.version + "+" +
// sha256(crafting.json)[:8]. The server rejects a join whose version differs, so a stale page is told to reload.
const hash8 = (b: Buffer) => createHash('sha256').update(b).digest('hex').slice(0, 8);
const dataVersion = `${master.meta.version}+${hash8(craftingBytes)}`;

// Only the parts of master.json the client needs go into the bundle (no
// provenance notes).
const skillKeys = [
  'id', 'name', 'style_ids', 'pw_cost', 'hit_count', 'hit_interval_ms', 'geometry', 'range_m',
  'radius_or_half_width_m', 'angle_deg', 'startup_ms', 'active_ms', 'recovery_ms',
  'projectile_speed_mps', 'required_effect', 'effects', 'enabled', 'build_points', 'power',
  // M15 skill card: the 兵 / 建物 / 召喚獣 multipliers it shows
  'target_multipliers',
  // mass-war magic kits: a spell's element, the primer (呼び水), a barrage's landing delay (telegraph, fx, card)
  'element', 'prime', 'land_ms',
];
const summonSkillKeys = [
  'id', 'summon_id', 'name', 'pw_cost', 'power', 'geometry', 'range_m', 'range_blocks',
  'radius_or_half_width_m', 'angle_deg', 'hit_count', 'hit_interval_ms', 'startup_ms',
  'active_ms', 'recovery_ms', 'effect_id', 'effect_magnitude', 'channel_drain_pw',
  'channel_tick_ms', 'enabled',
];
const pick = (o: Record<string, unknown>, keys: string[]) => Object.fromEntries(keys.map((k) => [k, o[k]]));
const clientMaster = {
  version: dataVersion,
  config: master.config,
  styles: master.styles.map((s: Record<string, unknown>) => pick(s, ['id', 'name', 'family_id', 'enabled', 'role'])),
  statuses: master.statuses.map((s: Record<string, unknown>) => pick(s, ['id', 'name', 'duration_ms'])),
  skills: [
    ...master.skills.map((s: Record<string, unknown>) => pick(s, skillKeys)),
    ...crafting.skills.map((s: Record<string, unknown>) => pick(s, [...skillKeys, 'requires_weapon', 'spawn'])),
  ],
  loadouts: master.loadouts,
  modes: master.modes.map((m: Record<string, unknown>) => pick(m, ['id', 'base_radius_m', 'max_duration_sec', 'map_size_m', 'summon_total_cap'])),
  summons: master.summons.map((s: Record<string, unknown>) =>
    pick(s, ['id', 'name', 'crystal_cost', 'hp', 'pw', 'speed_multiplier', 'required_building', 'type_cap', 'enabled', 'role', 'can_trade', 'can_build'])),
  summon_skills: master.summon_skills.map((s: Record<string, unknown>) => pick(s, [...summonSkillKeys, 'infantry_multiplier', 'building_multiplier', 'summon_multiplier'])),
  mode_overrides: master.mode_overrides,
  buildings: master.buildings.map((b: Record<string, unknown>) =>
    pick(b, ['id', 'name', 'crystal_cost', 'hp', 'build_sec', 'cap_by_mode', 'territory_radius_blocks', 'placement_rule', 'rebuildable', 'enabled', 'max_per_player_per_war', 'radar_radius_blocks'])),
  items: master.items,
  maps: master.maps.map((m: Record<string, unknown>) => pick(m, ['id', 'name', 'mode_id', 'size_m', 'bases', 'crystals', 'tutorial', 'range'])),
  // score: the contribution score rule (rewards.score) for the result screen's breakdown
  crafting: {
    // the crafted weapons (the loadout screen: which weapon unlocks a skill), the cage and the score rule
    weapons: crafting.weapons.map((w: Record<string, unknown>) => pick(w, ['id', 'name', 'style', 'elements', 'skills', 'look'])),
    cage: crafting.cage,
    score: crafting.rewards.score,
  },
};

// the dev and preview servers serve /maps/ from the repository (bin/rooms and bin/server serve it themselves)
const repo = resolve(new URL('..', import.meta.url).pathname);
const TYPES: Record<string, string> = { '.json': 'application/json', '.bin': 'application/octet-stream', '.png': 'image/png' };
const serveFiles: Connect.NextHandleFunction = (req, res, next) => {
  const url = (req.url ?? '').split('?')[0];
  if (!url.startsWith('/maps/')) return next();
  const root = join(repo, 'maps');
  const file = normalize(join(root, decodeURIComponent(url.slice(6))));
  if (!file.startsWith(root) || !existsSync(file) || !statSync(file).isFile()) return next();
  res.setHeader('Content-Type', TYPES[extname(file)] ?? 'application/octet-stream');
  res.setHeader('Cache-Control', 'no-cache');
  createReadStream(file).pipe(res);
};

// The audio files present under public/audio when the build (or the dev server) starts, as paths relative to it
// ("sfx/hit0_1.ogg"). The client only fetches these: a sound without its file falls back to the synthesised
// recipe (SFX) or stays off (music, ambience, voices), with no request and no 404. See public/audio/README.md.
const AUDIO_EXT = new Set(['.ogg', '.mp3', '.wav', '.m4a', '.opus', '.flac']);
const audioFiles = (dir: string, rel = ''): string[] => {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? audioFiles(join(dir, e.name), `${rel}${e.name}/`) : AUDIO_EXT.has(extname(e.name).toLowerCase()) ? [`${rel}${e.name}`] : [],
  ).sort();
};
const audio = audioFiles(new URL('public/audio', import.meta.url).pathname);

export default defineConfig({
  base: './',
  plugins: [{ name: 'map-files', configureServer: (s) => void s.middlewares.use(serveFiles), configurePreviewServer: (s) => void s.middlewares.use(serveFiles) }],
  server: { host: true },
  build: { target: 'es2022', chunkSizeWarningLimit: 2500 },
  worker: { format: 'es' },
  define: {
    __DATA_VERSION__: JSON.stringify(dataVersion),
    __AUDIO_FILES__: JSON.stringify(audio),
    __MASTER__: JSON.stringify(clientMaster),
    __TUNING__: JSON.stringify(tuning),
  },
});

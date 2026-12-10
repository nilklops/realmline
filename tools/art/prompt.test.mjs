import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { STYLE, ANCHOR_SUFFIX, FRAME_STYLE, FRAME_ANCHOR_SUFFIX, buildPrompt, buildFramePrompt, checkBatch, loadDenyTitles } from './prompt.mjs';
import { promptFor, finishArgs } from './gen.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const item = { id: 'wind_cut', group: 'vanguard', accent: 'teal', shape: 'crescent', subject: 'a flying crescent blade of wind' };

test('STYLE and ANCHOR_SUFFIX are the style.md text verbatim', () => {
  const md = readFileSync(join(here, 'style.md'), 'utf8');
  assert.ok(STYLE.length > 200);
  assert.ok(md.includes(STYLE));
  assert.ok(md.includes(`"${ANCHOR_SUFFIX}"`));
});

test('buildPrompt carries STYLE, subject and accent, and ends with the reply line', () => {
  const p = buildPrompt(item, { anchor: false, family: 'skills' });
  assert.ok(p.startsWith('Generate one image with your image generation tool. '));
  assert.ok(p.includes(STYLE));
  assert.ok(p.includes('Subject: a flying crescent blade of wind, teal accent.'));
  assert.ok(p.includes('Save it as wind_cut.png in the current directory.'));
  assert.ok(p.endsWith('Reply with the file path only.'));
  assert.ok(!p.includes(ANCHOR_SUFFIX));
});

test('buildPrompt adds the anchor suffix only with anchor:true', () => {
  assert.ok(buildPrompt(item, { anchor: true, family: 'skills' }).includes(ANCHOR_SUFFIX));
  assert.ok(!buildPrompt(item, { anchor: false, family: 'skills' }).includes(ANCHOR_SUFFIX));
});

const batch = (items) => ({ batch: 't', family: 'skills', anchor: 'ART/spike/axe_strike.png', items });

test('checkBatch flags a repeated accent in one group', () => {
  const errs = checkBatch(batch([
    item,
    { ...item, id: 'b', shape: 'ring', subject: 'a ring of light' },
  ]));
  assert.ok(errs.some((e) => /accent/.test(e)), errs.join('\n'));
});

test('checkBatch accepts the same accent in two groups', () => {
  const errs = checkBatch(batch([
    item,
    { ...item, id: 'b', group: 'pyromancer' },
  ]));
  assert.deepEqual(errs, []);
});

test('checkBatch flags a repeated shape and a duplicate id', () => {
  const errs = checkBatch(batch([item, { ...item, accent: 'red' }]));
  assert.ok(errs.some((e) => /duplicate id/.test(e)), errs.join('\n'));
  assert.ok(errs.some((e) => /shape/.test(e)), errs.join('\n'));
});

test('checkBatch flags a figure in the subject', () => {
  const errs = checkBatch(batch([{ ...item, subject: 'a knight swinging a great axe' }]));
  assert.ok(errs.some((e) => /figure/.test(e)), errs.join('\n'));
});

test('checkBatch flags a deny-listed title', () => {
  const errs = checkBatch(batch([{ ...item, subject: 'an axe like in Example Quest' }]), { denyTitles: ['Example Quest'] });
  assert.ok(errs.some((e) => /title/.test(e)), errs.join('\n'));
});

test('loadDenyTitles reads ART_DENY_TITLES and skips blanks', () => {
  assert.deepEqual(loadDenyTitles({ ART_DENY_TITLES: ' Example Quest, ,Other Saga' }, new URL('file:///nonexistent/deny-titles.txt')), ['Example Quest', 'Other Saga']);
});

test('done items count as taken but do not clash with each other', () => {
  const done = [
    { id: 'a', group: 'g', accent: 'orange', shape: 'axe', done: true },
    { id: 'b', group: 'g', accent: 'orange', shape: 'helmet', done: true },
  ];
  assert.deepEqual(checkBatch(batch(done)), []);
  const errs = checkBatch(batch([...done, { id: 'c', group: 'g', accent: 'Orange', shape: 'orb', subject: 'an orb' }]));
  assert.ok(errs.some((e) => /accent/.test(e)), errs.join('\n'));
});

test('every batch file in tools/art/batches passes checkBatch', () => {
  const dir = join(here, 'batches');
  const files = readdirSync(dir).filter((f) => f.endsWith('.json'));
  assert.ok(files.length >= 2);
  for (const f of files) {
    const b = JSON.parse(readFileSync(join(dir, f), 'utf8'));
    assert.deepEqual(checkBatch(b), [], f);
  }
});

test('status debuffs use no gold/yellow accent, so they never read as a buff at 28 px', () => {
  const b = JSON.parse(readFileSync(join(here, 'batches', 'b1-statuses.json'), 'utf8'));
  const warm = /\b(gold|golden|yellow|amber|bronze)\b/i;
  const debuffs = b.items.filter((it) => it.kind === 'debuff');
  assert.ok(debuffs.length >= 11);
  for (const it of debuffs) {
    assert.ok(!warm.test(it.accent), `${it.id} accent "${it.accent}" is a buff colour`);
    assert.ok(!warm.test(it.subject.replace('instead of a golden one', '')), `${it.id} subject names a buff colour`);
    assert.match(it.subject, /dark-red rim light/, it.id);
  }
});

// ---- batch 3: frame variants and the other icon families ----

const frame = { id: 'button', group: 'frames', size: 96, slice: 15, border: 7, subject: 'a raised button frame' };
const frameBatch = (items) => ({ batch: 'f', family: 'frames', kind: 'frame', anchor: 'ART/spike/panel_frame.png', items });

test('FRAME_STYLE and FRAME_ANCHOR_SUFFIX are the style.md text verbatim', () => {
  const md = readFileSync(join(here, 'style.md'), 'utf8');
  assert.ok(FRAME_STYLE.length > 200);
  assert.ok(md.includes(FRAME_STYLE));
  assert.ok(md.includes(`"${FRAME_ANCHOR_SUFFIX}"`));
  assert.ok(/#00FF00/.test(FRAME_STYLE));
});

test('buildFramePrompt carries FRAME_STYLE and the subject, the anchor suffix only with anchor:true', () => {
  const p = buildFramePrompt(frame, { anchor: true });
  assert.ok(p.startsWith('Generate one image with your image generation tool. '));
  assert.ok(p.includes(FRAME_STYLE));
  assert.ok(!p.includes(STYLE));
  assert.ok(p.includes('Subject: a raised button frame.'));
  assert.ok(p.includes(FRAME_ANCHOR_SUFFIX));
  assert.ok(p.includes('Save it as button.png in the current directory.'));
  assert.ok(p.endsWith('Reply with the file path only.'));
  assert.ok(!buildFramePrompt(frame, { anchor: false }).includes(FRAME_ANCHOR_SUFFIX));
});

test('checkBatch: frame items need size, slice and border, not accent or shape', () => {
  assert.deepEqual(checkBatch(frameBatch([frame, { ...frame, id: 'tab' }])), []);
  const errs = checkBatch(frameBatch([{ ...frame, size: undefined }, { ...frame, id: 'tab', slice: 0 }]));
  assert.ok(errs.some((e) => /button: missing "size"/.test(e)), errs.join('\n'));
  assert.ok(errs.some((e) => /tab: missing "slice"/.test(e)), errs.join('\n'));
  const big = checkBatch(frameBatch([{ ...frame, slice: 48 }]));
  assert.ok(big.some((e) => /slice/.test(e)), big.join('\n'));
});

test('gen: a frame batch uses the frame prompt and finishes with frame.py into final/<id>.webp', () => {
  const b = frameBatch([frame]);
  assert.ok(promptFor(b, frame, true).includes(FRAME_STYLE));
  const [script, ...args] = finishArgs(b, frame, { srcDir: '/a/frames/src', finalDir: '/a/frames/final' });
  assert.match(script, /frame\.py$/);
  assert.deepEqual(args, ['/a/frames/src/button.png', '/a/frames/final/button.webp', '96']);
});

test('gen: an icon batch keeps the icon prompt and finish.py', () => {
  const b = batch([item]);
  assert.ok(promptFor(b, item, false).includes(STYLE));
  const [script, ...args] = finishArgs(b, item, { srcDir: '/a/skills/src', finalDir: '/a/skills/final' });
  assert.match(script, /finish\.py$/);
  assert.deepEqual(args, ['skills', '/a/skills/src/wind_cut.png', '--out', '/a/skills/final', '--id', 'wind_cut']);
});

const loadBatches = () => readdirSync(join(here, 'batches')).filter((f) => f.endsWith('.json'))
  .map((f) => JSON.parse(readFileSync(join(here, 'batches', f), 'utf8')));

test('batch 3 covers every building, summon, summon skill and item in data/master.json', () => {
  const master = JSON.parse(readFileSync(join(here, '..', '..', 'data', 'master.json'), 'utf8'));
  for (const fam of ['buildings', 'summons', 'summon_skills', 'items']) {
    const has = new Set(loadBatches().filter((b) => b.family === fam).flatMap((b) => b.items.map((it) => it.id)));
    assert.deepEqual(master[fam].map((r) => r.id).filter((id) => !has.has(id)), [], fam);
  }
});

test('summon skills are grouped by the summon that uses them', () => {
  const master = JSON.parse(readFileSync(join(here, '..', '..', 'data', 'master.json'), 'utf8'));
  const owner = Object.fromEntries(master.summon_skills.map((s) => [s.id, s.summon_id]));
  for (const b of loadBatches().filter((x) => x.family === 'summon_skills')) {
    for (const it of b.items) assert.equal(it.group, owner[it.id], it.id);
  }
});

test('the actions batch lists the match and town actions and one icon per emote, with a Japanese name each', () => {
  const want = ['mine', 'build', 'summon', 'kill', 'channel', 'wardrobe', 'sortie', 'profile', 'chat_near', 'chat_channel',
    'emote_wave', 'emote_sit', 'emote_clap', 'emote_cheer', 'emote_bow', 'emote_point'];
  const acts = loadBatches().filter((b) => b.family === 'actions').flatMap((b) => b.items);
  assert.deepEqual(acts.map((it) => it.id).sort(), [...want].sort());
  for (const it of acts) assert.ok(it.name && /[\u3040-\u30ff\u4e00-\u9fff]/.test(it.name), it.id);
});

test('the frames batch has the five variants at the agreed sizes and slices', () => {
  const fr = loadBatches().filter((b) => b.kind === 'frame');
  assert.equal(fr.length, 1);
  assert.equal(fr[0].family, 'frames');
  assert.equal(fr[0].anchor, 'ART/spike/panel_frame.png');
  const by = Object.fromEntries(fr[0].items.map((it) => [it.id, [it.size, it.slice]]));
  assert.deepEqual(by, { button: [96, 15], button_pressed: [96, 15], tab: [96, 15], tab_on: [96, 15], tooltip: [64, 10] });
});

test('a done id may repeat in other groups (a shared skill), not in one group or when it is to be drawn', () => {
  const shared = { id: 'basic_melee', accent: 'silver', shape: 'slash', done: true };
  assert.deepEqual(checkBatch(batch([{ ...shared, group: 'a' }, { ...shared, group: 'b' }])), []);
  assert.ok(checkBatch(batch([{ ...shared, group: 'a' }, { ...shared, group: 'a', shape: 'x', accent: 'y' }]))
    .some((e) => /duplicate id/.test(e)));
  assert.ok(checkBatch(batch([{ ...shared, group: 'a' }, { ...shared, group: 'b', done: false, subject: 'a slash' }]))
    .some((e) => /duplicate id/.test(e)));
});

// ---- batch 5: crafting (materials, weapons, crafted skills) ----

const crafting = () => JSON.parse(readFileSync(join(here, '..', '..', 'data', 'crafting.json'), 'utf8'));
const batchFile = (name) => JSON.parse(readFileSync(join(here, 'batches', `${name}.json`), 'utf8'));

test('b5-materials and b5-weapons are one group each; crafted skills sit in their style group with that style\'s drawn skills marked done', () => {
  for (const [name, group] of [['b5-materials', 'materials'], ['b5-weapons', 'weapons']]) {
    assert.deepEqual([...new Set(batchFile(name).items.map((it) => it.group))], [group], name);
  }
  const b = batchFile('b5-craft-skills');
  assert.equal(b.anchor, 'ART/spike/axe_strike.png');
  const style = Object.fromEntries(crafting().skills.map((s) => [s.id, s.style_ids[0]]));
  const drawn = new Map(); // style -> ids already drawn in earlier skill batches
  for (const x of loadBatches().filter((x) => x.family === 'skills' && x.batch !== 'b5-craft-skills')) {
    for (const it of x.items) {
      if (!drawn.has(it.group)) drawn.set(it.group, new Set());
      drawn.get(it.group).add(it.id);
    }
  }
  for (const it of b.items.filter((x) => !x.done)) assert.equal(it.group, style[it.id], it.id);
  // the healer (2026-12-09) came later: its censer staff's skills are drawn with its own in b7-mender-skills
  const b5Styles = new Set(b.items.filter((x) => !x.done).map((x) => style[x.id]));
  for (const st of b5Styles) {
    const done = new Set(b.items.filter((x) => x.done && x.group === st).map((x) => x.id));
    assert.deepEqual([...done].sort(), [...drawn.get(st)].sort(), st);
  }
});

test('the healer\'s batch 7 draws its whole loadout and its censer staff\'s skills in one group, and the staff', () => {
  const c = crafting(), master = JSON.parse(readFileSync(join(here, '..', '..', 'data', 'master.json'), 'utf8'));
  const sk = batchFile('b7-mender-skills');
  assert.deepEqual(checkBatch(sk), []);
  const want = [...master.loadouts.find((l) => l.style_id === 'mender').skill_ids, ...c.skills.filter((s) => s.style_ids[0] === 'mender').map((s) => s.id)];
  assert.deepEqual(sk.items.map((it) => it.id).sort(), [...want].sort());
  assert.deepEqual([...new Set(sk.items.map((it) => it.group))], ['mender']);
  const w = batchFile('b7-mender-weapon');
  assert.deepEqual(w.items.map((it) => it.id), c.weapons.filter((x) => x.style === 'mender').map((x) => x.id));
  for (const n of ['b7-mender', 'b7-mender-statuses', 'b7-mender-style', 'b7-mender-weapon']) assert.deepEqual(checkBatch(batchFile(n)), [], n);
});

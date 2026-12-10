#!/usr/bin/env node
// Generate a batch of icons with Codex, then finish them into ART/<family>/final/.
//   node tools/art/gen.mjs <batch.json> [--jobs 5] [--redo id,…] [--only id,…]
// Sources: ART/<family>/src/<id>.png (outside git). Existing sources are skipped unless
// listed in --redo (the old one moves to src/old/). Items with "done": true are never drawn.
// If the batch anchor is one of its own sources (statuses: src/stun.png), that item is
// drawn first without a reference and the rest use it with -i.
// A batch may add "refs": [more reference images] (ART/ paths), sent with the anchor in one -i
// (codex takes several), so the drawing matches the set rather than one icon.
// Frame batches ("kind": "frame", family "frames") use the Frame STYLE prompt and are keyed to
// alpha by frame.py into ART/frames/final/<id>.webp at the item's size.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, createWriteStream } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildPrompt, buildFramePrompt, checkBatch } from './prompt.mjs';

const here = dirname(fileURLToPath(import.meta.url));
// ART: the working folder of sources and finished icons (outside git); default <repo>/.art
export const ART = process.env.ART || resolve(here, '..', '..', '.art');
const TIMEOUT_MS = 4 * 60 * 1000;
const TRIES = 2;

export function expandArt(p) {
  return resolve(String(p).replace(/^\$?ART(?=\/)/, ART));
}

function parseArgs(argv) {
  const a = { batch: null, jobs: 5, redo: new Set(), only: null };
  for (let i = 0; i < argv.length; i++) {
    const v = argv[i];
    if (v === '--jobs') a.jobs = Math.max(1, Number(argv[++i]) || 1);
    else if (v === '--redo') a.redo = new Set(argv[++i].split(',').filter(Boolean));
    else if (v === '--only') a.only = new Set(argv[++i].split(',').filter(Boolean));
    else if (!a.batch) a.batch = v;
    else throw new Error(`unexpected argument ${v}`);
  }
  if (!a.batch) throw new Error('usage: gen.mjs <batch.json> [--jobs 5] [--redo id,…] [--only id,…]');
  return a;
}

/** the Codex prompt for one item of a batch */
export function promptFor(batch, item, anchor) {
  return batch.kind === 'frame'
    ? buildFramePrompt(item, { anchor: !!anchor })
    : buildPrompt(item, { anchor: !!anchor, family: batch.family });
}

/** [script, ...args] that finishes one drawn source into finalDir */
export function finishArgs(batch, item, { srcDir, finalDir }) {
  const src = join(srcDir, `${item.id}.png`);
  return batch.kind === 'frame'
    ? [join(here, 'frame.py'), src, join(finalDir, `${item.id}.webp`), String(item.size)]
    : [join(here, 'finish.py'), batch.family, src, '--out', finalDir, '--id', item.id];
}

function run(cmd, args, { cwd, log, timeoutMs }) {
  return new Promise((res) => {
    const child = spawn(cmd, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    let killed = false;
    const timer = timeoutMs ? setTimeout(() => { killed = true; child.kill('SIGKILL'); }, timeoutMs) : null;
    if (log) { child.stdout.pipe(log, { end: false }); child.stderr.pipe(log, { end: false }); }
    child.on('close', (code) => { if (timer) clearTimeout(timer); res({ code, killed }); });
    child.on('error', (err) => { if (timer) clearTimeout(timer); log?.write(`${err}\n`); res({ code: -1, killed }); });
  });
}

/** the reference images sent with -i: the anchor, then the batch's refs */
export function refsFor(batch, anchor) {
  return anchor ? [anchor, ...(batch.refs ?? []).map(expandArt)] : [];
}

async function draw(item, { batch, srcDir, anchor }) {
  const out = join(srcDir, `${item.id}.png`);
  const prompt = promptFor(batch, item, anchor);
  const args = ['exec', '--skip-git-repo-check', '-s', 'workspace-write'];
  const refs = refsFor(batch, anchor);
  if (refs.length) args.push('-i', ...refs);
  args.push('--', prompt);
  for (let t = 1; t <= TRIES; t++) {
    const log = createWriteStream(join(srcDir, 'logs', `${item.id}.log`), { flags: 'a' });
    log.write(`\n=== ${new Date().toISOString()} try ${t}${refs.length ? ` -i ${refs.join(' ')}` : ''}\n`);
    const r = await run('codex', args, { cwd: srcDir, log, timeoutMs: TIMEOUT_MS });
    log.end();
    if (existsSync(out)) { console.log(`drawn  ${item.id}`); return true; }
    console.log(`retry  ${item.id} (try ${t}: ${r.killed ? 'timeout' : `exit ${r.code}`}, no ${item.id}.png)`);
  }
  console.log(`FAILED ${item.id}`);
  return false;
}

async function finishOne(item, { batch, srcDir, finalDir }) {
  const r = await run('python3', finishArgs(batch, item, { srcDir, finalDir }), { cwd: here });
  if (r.code !== 0) console.log(`FAILED finish ${item.id}`);
  return r.code === 0;
}

async function pool(items, jobs, fn) {
  const queue = [...items];
  const results = [];
  await Promise.all(Array.from({ length: Math.min(jobs, queue.length) }, async () => {
    while (queue.length) { const it = queue.shift(); results.push(await fn(it)); }
  }));
  return results;
}

export async function main(argv) {
  const a = parseArgs(argv);
  const batch = JSON.parse(readFileSync(a.batch, 'utf8'));
  const errs = checkBatch(batch);
  if (errs.length) { console.error(`refusing ${a.batch}:\n  ${errs.join('\n  ')}`); return 1; }
  const family = batch.family;
  const srcDir = join(ART, family, 'src');
  const finalDir = join(ART, family, 'final');
  mkdirSync(join(srcDir, 'logs'), { recursive: true });
  mkdirSync(join(srcDir, 'old'), { recursive: true });
  const anchor = expandArt(batch.anchor);

  const want = batch.items.filter((it) => !it.done && (!a.only || a.only.has(it.id)));
  for (const it of want) {
    const src = join(srcDir, `${it.id}.png`);
    if (a.redo.has(it.id) && existsSync(src)) {
      let n = 1;
      while (existsSync(join(srcDir, 'old', `${it.id}.${n}.png`))) n++;
      renameSync(src, join(srcDir, 'old', `${it.id}.${n}.png`));
    }
  }
  const todo = want.filter((it) => !existsSync(join(srcDir, `${it.id}.png`)));
  const self = todo.find((it) => join(srcDir, `${it.id}.png`) === anchor);
  if (!self && todo.length && !existsSync(anchor)) {
    console.error(`anchor ${anchor} does not exist`);
    return 1;
  }
  const ctx = { batch, srcDir, finalDir };
  let ok = true;
  if (self) ok = (await draw(self, { ...ctx, anchor: null })) && ok;
  const rest = todo.filter((it) => it !== self);
  if (rest.length && !existsSync(anchor)) { console.error(`anchor ${anchor} was not drawn`); return 1; }
  ok = (await pool(rest, a.jobs, (it) => draw(it, { ...ctx, anchor }))).every(Boolean) && ok;

  const drawn = want.filter((it) => existsSync(join(srcDir, `${it.id}.png`)));
  ok = (await pool(drawn, a.jobs, (it) => finishOne(it, ctx))).every(Boolean) && ok;
  console.log(`${drawn.length}/${want.length} finished into ${finalDir}`);
  return ok && drawn.length === want.length ? 0 : 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (err) => {
    console.error(err.message);
    process.exitCode = 2;
  });
}

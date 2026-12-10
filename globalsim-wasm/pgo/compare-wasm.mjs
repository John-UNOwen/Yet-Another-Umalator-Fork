#!/usr/bin/env node
// Byte-compares two globalsim-wasm pkgs over a workload and a deterministic seed sweep.
// Every entry the workload names is compared as the exact string the pkg returns.
//
// Usage: node pgo/compare-wasm.mjs --plain <pkg-dir> --pgo <pkg-dir>
//   [--workload globalsim-native/pgo/workload.holdout.json]
//   [--sweep 20000] [--only item-id] [--out pgo-build/compare-wasm.json]

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const options = {
  plain: null,
  pgo: null,
  workload: path.join(ROOT, '..', 'globalsim-native', 'pgo', 'workload.holdout.json'),
  sweep: 20000,
  only: null,
  out: path.join(ROOT, 'target', 'pgo', 'compare-wasm.json'),
};
const argv = process.argv.slice(2);
for (let index = 0; index < argv.length; index += 1) {
  const arg = argv[index];
  if (arg === '--plain') options.plain = path.resolve(argv[++index]);
  else if (arg === '--pgo') options.pgo = path.resolve(argv[++index]);
  else if (arg === '--workload') options.workload = path.resolve(argv[++index]);
  else if (arg === '--sweep') options.sweep = Number(argv[++index]);
  else if (arg === '--only') options.only = argv[++index];
  else if (arg === '--out') options.out = path.resolve(argv[++index]);
  else throw new Error(`unknown option ${arg}`);
}
for (const key of ['plain', 'pgo']) {
  if (!options[key]) throw new Error(`--${key} <pkg-dir> is required`);
}

const workload = JSON.parse(fs.readFileSync(options.workload, 'utf8'));
const tablePath = path.join(ROOT, '..', workload.skillTable);
const table = fs.readFileSync(tablePath, 'utf8');

let instanceId = 0;
async function loadPkg(dir) {
  const url = pathToFileURL(path.join(dir, 'globalsim_wasm.js')).href + `?pkg=${instanceId++}`;
  const mod = await import(url);
  const init = mod.default ?? mod.init;
  await init({ module_or_path: fs.readFileSync(path.join(dir, 'globalsim_wasm_bg.wasm')) });
  mod.set_skill_table(table);
  return mod;
}
const plain = await loadPkg(options.plain);
const pgo = await loadPkg(options.pgo);

const registered = new Set();
function register(courseId) {
  if (registered.has(courseId)) return;
  const text = fs.readFileSync(path.join(ROOT, '..', 'vendor', 'GlobalSim', 'data', 'course_geometry', `${courseId}.json`), 'utf8');
  for (const mod of [plain, pgo]) mod.register_geometry(courseId, text);
  registered.add(courseId);
}

function call(race, item, seed, entry) {
  const track = item.trackSkillId ?? '';
  const second = item.secondPlayerIndex ?? -1;
  if (entry === 'run_compact') return race.run_compact(seed, track, second, item.distance);
  if (entry === 'run_compact_field') return race.run_compact_field(seed, track, second, item.distance);
  if (entry === 'run_compact_gated') return race.run_compact_gated(seed, Math.abs(seed) % item.fieldSize, track, second, item.distance);
  if (entry === 'fork') return race.run_fork_compact(seed, item.fork.gate, JSON.stringify(item.fork.variants), track, second, item.distance);
  if (entry === 'run') return race.run(seed);
  throw new Error(`unknown entry ${entry}`);
}

function firstDiff(left, right) {
  let at = 0;
  while (at < left.length && at < right.length && left[at] === right[at]) at += 1;
  const from = Math.max(0, at - 40);
  return { at, left: left.slice(from, at + 40), right: right.slice(from, at + 40), leftLength: left.length, rightLength: right.length };
}

const failures = [];
function compare(label, left, right) {
  if (left === right) return true;
  if (failures.length < 10) failures.push({ label, ...firstDiff(left, right) });
  return false;
}

let calls = 0;
let bytes = 0;
const holdoutStarted = performance.now();
const requests = options.only ? workload.requests.filter((item) => item.id === options.only) : workload.requests;
outer:
for (const item of requests) {
  register(item.courseId);
  const leftRace = new plain.PreparedRace(JSON.stringify(item.request));
  const rightRace = new pgo.PreparedRace(JSON.stringify(item.request));
  try {
    for (const seed of item.seeds) {
      for (const entry of item.entries) {
        const left = call(leftRace, item, seed, entry);
        const right = call(rightRace, item, seed, entry);
        calls += 1;
        bytes += left.length + right.length;
        if (!compare(`${item.id} seed=${seed} ${entry}`, left, right)) break outer;
      }
    }
  } finally {
    leftRace.free();
    rightRace.free();
  }
}
const holdoutSeconds = (performance.now() - holdoutStarted) / 1000;

const sweepFields = [];
const sizes = new Map();
for (const item of requests) {
  if (!item.entries.includes('run_compact')) continue;
  const limit = item.fieldSize === 9 ? 3 : 1;
  if ((sizes.get(item.fieldSize) ?? 0) >= limit) continue;
  sizes.set(item.fieldSize, (sizes.get(item.fieldSize) ?? 0) + 1);
  sweepFields.push(item);
  if (sweepFields.length === 5) break;
}
const sweep = { calls: 0, bytes: 0, seconds: 0, fields: [], complete: false };
const sweepStarted = performance.now();
if (options.sweep > 0 && sweepFields.length) {
  const perField = Math.floor(options.sweep / sweepFields.length);
  let state = 1700000000;
  const nextSeed = () => {
    state = (Math.imul(state, 1664525) + 1013904223) | 0;
    return state;
  };
  for (const item of sweepFields) {
    register(item.courseId);
    const leftRace = new plain.PreparedRace(JSON.stringify(item.request));
    const rightRace = new pgo.PreparedRace(JSON.stringify(item.request));
    const fieldStarted = performance.now();
    let fieldCalls = 0;
    try {
      for (let index = 0; index < perField; index += 1) {
        const seed = nextSeed();
        const left = call(leftRace, item, seed, 'run_compact');
        const right = call(rightRace, item, seed, 'run_compact');
        sweep.calls += 1;
        sweep.bytes += left.length + right.length;
        fieldCalls += 1;
        if (!compare(`sweep ${item.id} seed=${seed} run_compact`, left, right)) break;
        if (sweep.calls % 1000 === 0) console.log(`sweep ${sweep.calls}/${options.sweep} races, no differences`);
      }
    } finally {
      leftRace.free();
      rightRace.free();
    }
    sweep.fields.push({ id: item.id, fieldSize: item.fieldSize, seeds: fieldCalls, seconds: +((performance.now() - fieldStarted) / 1000).toFixed(2) });
    if (failures.length) break;
  }
  sweep.seconds = +((performance.now() - sweepStarted) / 1000).toFixed(2);
  sweep.complete = sweep.calls === perField * sweepFields.length && failures.length === 0;
}

const report = {
  schema: 1,
  plain: options.plain,
  pgo: options.pgo,
  workload: { path: options.workload, sha256: sha256File(options.workload), requests: requests.length },
  holdout: { calls, bytes, seconds: +holdoutSeconds.toFixed(2) },
  sweep,
  pass: failures.length === 0 && (!options.sweep || sweep.complete || Boolean(options.only)),
  failures,
};
fs.mkdirSync(path.dirname(options.out), { recursive: true });
fs.writeFileSync(options.out, JSON.stringify(report, null, 2) + '\n');
console.log(`holdout: ${calls} calls, ${bytes} bytes, ${holdoutSeconds.toFixed(2)}s`);
console.log(`sweep: ${sweep.calls} races in ${sweep.seconds}s across ${sweep.fields.length} fields`);
if (failures.length) {
  for (const failure of failures) console.error(`FAIL ${failure.label} at byte ${failure.at}`);
  console.error(`compare-wasm: FAIL (${failures.length} differences), report ${options.out}`);
  process.exit(1);
}
console.log(`compare-wasm: PASS, report ${options.out}`);

function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

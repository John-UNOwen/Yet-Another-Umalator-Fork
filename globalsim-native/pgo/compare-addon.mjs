// Byte-compare the plain and PGO addons over the held-out workloads and a
// deterministic seed sweep. Every entry the workload names is compared as the
// exact string the addon returns.
//
// Usage: node compare-addon.mjs --plain <plain.node> --pgo <pgo.node>
//   [--workload globalsim-native/pgo/workload.holdout.json]
//   [--sweep 20000] [--out globalsim-native/pgo/build/compare-addon.json]

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const options = {
  plain: null,
  pgo: null,
  workload: path.join(HERE, 'workload.holdout.json'),
  sweep: 20000,
  out: path.join(HERE, 'build', 'compare-addon.json'),
};
const argv = process.argv.slice(2);
for (let index = 0; index < argv.length; index += 1) {
  const arg = argv[index];
  if (arg === '--plain') options.plain = path.resolve(argv[++index]);
  else if (arg === '--pgo') options.pgo = path.resolve(argv[++index]);
  else if (arg === '--workload') options.workload = path.resolve(argv[++index]);
  else if (arg === '--sweep') options.sweep = Number(argv[++index]);
  else if (arg === '--out') options.out = path.resolve(argv[++index]);
  else throw new Error(`unknown option ${arg}`);
}
for (const key of ['plain', 'pgo']) {
  if (!options[key]) throw new Error(`--${key} <addon.node> is required`);
}
const workload = JSON.parse(fs.readFileSync(options.workload, 'utf8'));
const tablePath = path.join(ROOT, workload.skillTable);
const table = fs.readFileSync(tablePath, 'utf8');
const require = createRequire(import.meta.url);
const plain = require(options.plain);
const pgo = require(options.pgo);
for (const mod of [plain, pgo]) mod.setSkillTable(table);

const registered = new Set();
function register(courseId) {
  if (registered.has(courseId)) return;
  const text = fs.readFileSync(path.join(ROOT, 'vendor', 'GlobalSim', 'data', 'course_geometry', `${courseId}.json`), 'utf8');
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
  return {
    at,
    left: left.slice(from, at + 40),
    right: right.slice(from, at + 40),
    leftLength: left.length,
    rightLength: right.length,
  };
}

const failures = [];
function compare(label, left, right) {
  if (left === right) return true;
  if (failures.length < 10) failures.push({ label, ...firstDiff(left, right) });
  return false;
}

let calls = 0;
let bytes = 0;
let compared = 0;
const holdoutStarted = performance.now();
outer:
for (const item of workload.requests) {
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
        compared += 1;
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
for (const item of workload.requests) {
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
        if (sweep.calls % 1000 === 0) {
          console.log(`sweep ${sweep.calls}/${options.sweep} races, no differences`);
        }
      }
    } finally {
      leftRace.free();
      rightRace.free();
    }
    sweep.fields.push({ id: item.id, fieldSize: item.fieldSize, seeds: fieldCalls,
      seconds: +((performance.now() - fieldStarted) / 1000).toFixed(2) });
    if (failures.length) break;
  }
  sweep.seconds = +((performance.now() - sweepStarted) / 1000).toFixed(2);
  sweep.complete = sweep.calls === perField * sweepFields.length && failures.length === 0;
}

const sha256 = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const report = {
  schema: 1,
  plain: { path: options.plain, sha256: sha256(options.plain) },
  pgo: { path: options.pgo, sha256: sha256(options.pgo) },
  workload: { path: options.workload, sha256: sha256(options.workload), requests: workload.requests.length },
  holdout: { calls, compared, bytes, seconds: +holdoutSeconds.toFixed(2) },
  sweep,
  pass: failures.length === 0 && (!options.sweep || sweep.complete),
  failures,
};
fs.mkdirSync(path.dirname(options.out), { recursive: true });
fs.writeFileSync(options.out, JSON.stringify(report, null, 2) + '\n');
console.log(`holdout: ${calls} calls, ${bytes} bytes, ${holdoutSeconds.toFixed(2)}s`);
console.log(`sweep: ${sweep.calls} races in ${sweep.seconds}s across ${sweep.fields.length} fields`);
if (failures.length) {
  for (const failure of failures) console.error(`FAIL ${failure.label} at byte ${failure.at}`);
  console.error(`compare-addon: FAIL (${failures.length} differences), report ${options.out}`);
  process.exit(1);
}
console.log(`compare-addon: PASS, report ${options.out}`);

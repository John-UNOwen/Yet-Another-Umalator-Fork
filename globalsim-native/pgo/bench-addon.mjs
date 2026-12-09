// Interleaved ABBA timing of the plain and PGO addons, trained and held out.
// Each round runs plain, plain2, pgo, pgo, plain2, plain so drift has no side.
//
// Usage: node bench-addon.mjs --plain <plain.node> --pgo <pgo.node>
//   [--train globalsim-native/pgo/workload.train.json]
//   [--holdout globalsim-native/pgo/workload.holdout.json]
//   [--rounds 10] [--seeds 16] [--out globalsim-native/pgo/build/bench-addon.json]

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const options = {
  plain: null,
  pgo: null,
  train: path.join(HERE, 'workload.train.json'),
  holdout: path.join(HERE, 'workload.holdout.json'),
  rounds: 10,
  seeds: 16,
  out: path.join(HERE, 'build', 'bench-addon.json'),
};
const argv = process.argv.slice(2);
for (let index = 0; index < argv.length; index += 1) {
  const arg = argv[index];
  if (arg === '--plain') options.plain = path.resolve(argv[++index]);
  else if (arg === '--pgo') options.pgo = path.resolve(argv[++index]);
  else if (arg === '--train') options.train = path.resolve(argv[++index]);
  else if (arg === '--holdout') options.holdout = path.resolve(argv[++index]);
  else if (arg === '--rounds') options.rounds = Number(argv[++index]);
  else if (arg === '--seeds') options.seeds = Number(argv[++index]);
  else if (arg === '--out') options.out = path.resolve(argv[++index]);
  else throw new Error(`unknown option ${arg}`);
}
for (const key of ['plain', 'pgo']) if (!options[key]) throw new Error(`--${key} <addon.node> is required`);

const require = createRequire(import.meta.url);
const plain = require(options.plain);
const pgo = require(options.pgo);
const registered = new Set();
function register(courseId) {
  if (registered.has(courseId)) return;
  const text = fs.readFileSync(path.join(ROOT, 'vendor', 'GlobalSim', 'data', 'course_geometry', `${courseId}.json`), 'utf8');
  for (const mod of [plain, pgo]) mod.register_geometry(courseId, text);
  registered.add(courseId);
}

function loadWorkload(file) {
  const workload = JSON.parse(fs.readFileSync(file, 'utf8'));
  for (const mod of [plain, pgo]) mod.setSkillTable(fs.readFileSync(path.join(ROOT, workload.skillTable), 'utf8'));
  return workload.requests;
}

function select(requests, split) {
  const compact = (item) => item.entries.includes('run_compact');
  const mob = requests.find((item) => item.fieldSize === 9 && compact(item) && item.id.includes('2000'))
    ?? requests.find((item) => item.fieldSize === 9 && compact(item));
  const cm = requests.find((item) => item.id.startsWith('cm-') || item.id.includes('-cm-'));
  const big = requests.find((item) => item.fieldSize === 18 && compact(item));
  const fork = requests.find((item) => item.fork);
  return [
    { name: 'mob-9', item: mob, entry: 'run_compact' },
    { name: 'cm', item: cm, entry: 'run_compact' },
    { name: 'field-18', item: big, entry: 'run_compact' },
    { name: 'fork', item: fork, entry: 'fork' },
  ].filter((test) => test.item).map((test) => ({ ...test, split }));
}

function call(race, item, seed, entry) {
  const track = item.trackSkillId ?? '';
  const second = item.secondPlayerIndex ?? -1;
  if (entry === 'fork') {
    return race.run_fork_compact(seed, item.fork.gate, JSON.stringify(item.fork.variants), track, second, item.distance);
  }
  return race.run_compact(seed, track, second, item.distance);
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

const cases = [...select(loadWorkload(options.train), 'train'), ...select(loadWorkload(options.holdout), 'holdout')];
const reports = [];
for (const test of cases) {
  const item = test.item;
  register(item.courseId);
  const handles = {
    plain: new plain.PreparedRace(JSON.stringify(item.request)),
    plain2: new plain.PreparedRace(JSON.stringify(item.request)),
    pgo: new pgo.PreparedRace(JSON.stringify(item.request)),
  };
  const seeds = Array.from({ length: options.seeds }, (_, index) => item.seeds[index % item.seeds.length]);
  try {
    for (const handle of Object.values(handles)) {
      for (let index = 0; index < 5; index += 1) call(handle, item, seeds[index % seeds.length], test.entry);
    }
    const times = { plain: [], plain2: [], pgo: [] };
    const order = ['plain', 'plain2', 'pgo', 'pgo', 'plain2', 'plain'];
    for (let round = 0; round < options.rounds; round += 1) {
      for (const name of order) {
        const started = performance.now();
        for (const seed of seeds) call(handles[name], item, seed, test.entry);
        times[name].push((performance.now() - started) / seeds.length);
      }
    }
    const plainMs = median(times.plain);
    const pgoMs = median(times.pgo);
    const noiseMs = median(times.plain2);
    reports.push({
      case: `${test.split}-${test.name}`,
      split: test.split,
      workload: item.id,
      fieldSize: item.fieldSize,
      distance: item.distance,
      entry: test.entry,
      rounds: options.rounds,
      seedsPerPass: seeds.length,
      plainMs: +plainMs.toFixed(4),
      pgoMs: +pgoMs.toFixed(4),
      noiseMs: +noiseMs.toFixed(4),
      deltaPct: +(((pgoMs - plainMs) / plainMs) * 100).toFixed(2),
      noisePct: +(((noiseMs - plainMs) / plainMs) * 100).toFixed(2),
    });
  } finally {
    for (const handle of Object.values(handles)) handle.free();
  }
}

const mean = (values) => values.reduce((total, value) => total + value, 0) / values.length;
const trained = reports.filter((report) => report.split === 'train');
const heldout = reports.filter((report) => report.split === 'holdout');
const summary = {
  rounds: options.rounds,
  seedsPerPass: options.seeds,
  trainedDeltaPct: +mean(trained.map((report) => report.deltaPct)).toFixed(2),
  heldoutDeltaPct: +mean(heldout.map((report) => report.deltaPct)).toFixed(2),
  trainedNoisePct: +mean(trained.map((report) => report.noisePct)).toFixed(2),
  heldoutNoisePct: +mean(heldout.map((report) => report.noisePct)).toFixed(2),
  allDeltaPct: +mean(reports.map((report) => report.deltaPct)).toFixed(2),
};
const report = {
  schema: 1,
  plain: options.plain,
  pgo: options.pgo,
  train: options.train,
  holdout: options.holdout,
  summary,
  cases: reports,
};
fs.mkdirSync(path.dirname(options.out), { recursive: true });
fs.writeFileSync(options.out, JSON.stringify(report, null, 2) + '\n');

console.log('case'.padEnd(24) + 'field'.padStart(6) + 'entry'.padStart(14) + 'plain ms'.padStart(10) + 'pgo ms'.padStart(9) + 'delta'.padStart(8) + 'noise'.padStart(7));
for (const row of reports) {
  console.log(row.case.padEnd(24) + String(row.fieldSize).padStart(6) + row.entry.padStart(14)
    + row.plainMs.toFixed(3).padStart(10) + row.pgoMs.toFixed(3).padStart(9)
    + `${row.deltaPct >= 0 ? '+' : ''}${row.deltaPct.toFixed(1)}%`.padStart(8)
    + `${row.noisePct >= 0 ? '+' : ''}${row.noisePct.toFixed(1)}%`.padStart(7));
}
console.log(`summary: trained ${summary.trainedDeltaPct}% (noise ${summary.trainedNoisePct}%), ` +
  `held-out ${summary.heldoutDeltaPct}% (noise ${summary.heldoutNoisePct}%), all ${summary.allDeltaPct}%`);
console.log(`report ${options.out}`);

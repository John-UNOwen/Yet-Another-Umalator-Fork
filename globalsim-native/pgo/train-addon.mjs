// Drive one addon build over a generated workload while it records profiles.
// The PGO build script sets LLVM_PROFILE_FILE, so process exit flushes the raw
// profile. Usage: node train-addon.mjs <addon.node> <workload.json> [--limit N]

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const args = process.argv.slice(2);
const limitAt = args.indexOf('--limit');
const limit = limitAt >= 0 ? Number(args[limitAt + 1]) : Infinity;
const addonPath = path.resolve(args[0] ?? '');
const workloadPath = path.resolve(args[1] ?? '');
if (!args[0] || !args[1]) {
  console.error('usage: node train-addon.mjs <addon.node> <workload.json> [--limit N]');
  process.exit(2);
}

const workload = JSON.parse(fs.readFileSync(workloadPath, 'utf8'));
const tablePath = path.join(ROOT, workload.skillTable);
if (!fs.existsSync(tablePath)) {
  console.error(`missing skill table ${tablePath}: run node tools/globalsim-coverage.mjs --out globalsim/skills.json`);
  process.exit(2);
}
const require = createRequire(import.meta.url);
const mod = require(addonPath);
mod.setSkillTable(fs.readFileSync(tablePath, 'utf8'));

// Registration is per process. Every course the workload names is registered
// once before its first preparation.
const registered = new Set();
function ensureGeometry(courseId) {
  if (registered.has(courseId)) return;
  const file = path.join(ROOT, 'vendor', 'GlobalSim', 'data', 'course_geometry', `${courseId}.json`);
  mod.register_geometry(courseId, fs.readFileSync(file, 'utf8'));
  registered.add(courseId);
}

const counts = {};
const requests = workload.requests.slice(0, Number.isFinite(limit) ? limit : undefined);
const started = performance.now();
let calls = 0;
let forkFallbacks = 0;
for (const item of requests) {
  ensureGeometry(item.courseId);
  const race = new mod.PreparedRace(JSON.stringify(item.request));
  const track = item.trackSkillId ?? '';
  const second = item.secondPlayerIndex ?? -1;
  try {
    for (const seed of item.seeds) {
      for (const entry of item.entries) {
        let text;
        if (entry === 'run_compact') text = race.run_compact(seed, track, second, item.distance);
        else if (entry === 'run_compact_field') text = race.run_compact_field(seed, track, second, item.distance);
        else if (entry === 'run_compact_gated') text = race.run_compact_gated(seed, Math.abs(seed) % item.fieldSize, track, second, item.distance);
        else if (entry === 'fork') text = race.run_fork_compact(seed, item.fork.gate, JSON.stringify(item.fork.variants), track, second, item.distance);
        else if (entry === 'run') text = race.run(seed);
        else throw new Error(`unknown entry ${entry}`);
        if (entry === 'run') {
          if (!text) throw new Error('empty full reply');
        } else {
          const parsed = JSON.parse(text);
          if (parsed && parsed.error) throw new Error(parsed.error);
          if (entry === 'fork' && parsed.forkFallback) forkFallbacks += 1;
        }
        calls += 1;
        counts[entry] = (counts[entry] ?? 0) + 1;
      }
    }
  } catch (error) {
    console.error(`failed ${item.id}: ${error.message}`);
    process.exit(1);
  } finally {
    race.free();
  }
}

const seconds = (performance.now() - started) / 1000;
console.log(JSON.stringify({
  addon: addonPath,
  workload: workloadPath,
  requests: requests.length,
  calls,
  callsPerSecond: +(calls / seconds).toFixed(1),
  seconds: +seconds.toFixed(2),
  forkFallbacks,
  counts,
}, null, 2));

// Browser worker for the wasm PGO ABBA benchmark. Loads both pkgs, runs the
// same cases as pgo/bench-wasm.mjs in this worker, and posts one report.
const params = new URL(location.href).searchParams;
const rounds = Number(params.get('rounds') ?? 10);
const seedsPerPass = Number(params.get('seeds') ?? 16);

let instanceId = 0;
async function loadPkg(name) {
  const mod = await import(`/pkg/${name}/globalsim_wasm.js?v=${instanceId++}`);
  await mod.default();
  return mod;
}
const plain = await loadPkg('plain');
const pgo = await loadPkg('pgo');

const table = await (await fetch('/skills.json')).text();
plain.set_skill_table(table);
pgo.set_skill_table(table);

const registered = new Set();
async function register(courseId) {
  if (registered.has(courseId)) return;
  const text = await (await fetch(`/geometry/${courseId}.json`)).text();
  plain.register_geometry(courseId, text);
  pgo.register_geometry(courseId, text);
  registered.add(courseId);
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
  if (entry === 'fork') return race.run_fork_compact(seed, item.fork.gate, JSON.stringify(item.fork.variants), track, second, item.distance);
  return race.run_compact(seed, track, second, item.distance);
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

try {
  const train = await (await fetch('/workload-train.json')).json();
  const holdout = await (await fetch('/workload-holdout.json')).json();
  const cases = [...select(train.requests, 'train'), ...select(holdout.requests, 'holdout')];
  const reports = [];
  for (const test of cases) {
    const item = test.item;
    await register(item.courseId);
    const handles = {
      plain: new plain.PreparedRace(JSON.stringify(item.request)),
      plain2: new plain.PreparedRace(JSON.stringify(item.request)),
      pgo: new pgo.PreparedRace(JSON.stringify(item.request)),
    };
    const seeds = Array.from({ length: seedsPerPass }, (_, index) => item.seeds[index % item.seeds.length]);
    try {
      for (const handle of Object.values(handles)) {
        for (let index = 0; index < 5; index += 1) call(handle, item, seeds[index % seeds.length], test.entry);
      }
      const times = { plain: [], plain2: [], pgo: [] };
      const order = ['plain', 'plain2', 'pgo', 'pgo', 'plain2', 'plain'];
      for (let round = 0; round < rounds; round += 1) {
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
        entry: test.entry,
        rounds,
        seedsPerPass,
        plainMs: +plainMs.toFixed(4),
        pgoMs: +pgoMs.toFixed(4),
        noiseMs: +noiseMs.toFixed(4),
        deltaPct: +(((pgoMs - plainMs) / plainMs) * 100).toFixed(2),
        noisePct: +(((noiseMs - plainMs) / plainMs) * 100).toFixed(2),
      });
      self.postMessage({ type: 'progress', text: `${test.split}-${test.name} done` });
    } finally {
      for (const handle of Object.values(handles)) handle.free();
    }
  }
  const mean = (values) => values.reduce((total, value) => total + value, 0) / values.length;
  const trained = reports.filter((report) => report.split === 'train');
  const heldout = reports.filter((report) => report.split === 'holdout');
  const summary = {
    rounds,
    seedsPerPass,
    trainedDeltaPct: +mean(trained.map((report) => report.deltaPct)).toFixed(2),
    heldoutDeltaPct: +mean(heldout.map((report) => report.deltaPct)).toFixed(2),
    trainedNoisePct: +mean(trained.map((report) => report.noisePct)).toFixed(2),
    heldoutNoisePct: +mean(heldout.map((report) => report.noisePct)).toFixed(2),
    allDeltaPct: +mean(reports.map((report) => report.deltaPct)).toFixed(2),
  };
  self.postMessage({ type: 'done', report: { summary, cases: reports, userAgent: navigator.userAgent } });
} catch (error) {
  self.postMessage({ type: 'error', error: String(error && error.stack || error) });
}

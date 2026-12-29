/**
 * run_compact parity tests: wasm-side compact extraction (globalsim-wasm
 * run_compact) vs the JS fallback (run + JSON.parse + extractCompact +
 * metrics.samplePlayerTail), on the REAL v77 engine.
 *
 * Run: npm run test:globalsim-compact  (from the repo root)
 *
 * Same bridge trick as compare.acceptance.test.ts. For each setup we drive
 * the real workerCore twice: once with the real pkg (wasm run_compact path)
 * and once with a pkg whose PreparedRace instances have run_compact shadowed
 * out (forcing the JS extractCompact fallback). Every SeedCompactRecord
 * (finish metadata, the 41-sample tail grid, the h2h opp block, the
 * activation counts and places, and the spurt plan point) must deepStrictEqual, bit
 * for bit. If the two paths
 * ever drift, sampling results would change silently when pkg is updated,
 * which is exactly what this test exists to catch.
 */

// Same CC_GLOBAL-before-import trick as adapter.test.ts.
(globalThis as any).CC_GLOBAL = true;

import test from 'tape';
import fs from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';

import { HorseState, SkillSet } from '../../../../components/HorseDefTypes';
import { GroundCondition, Weather, Season, Time } from '../../../../uma-skill-tools/RaceParameters';
import { parseMobPresets } from './mobs';
import { createGlobalsimWorkerCore, WasmApi } from './workerCore';
import { SeedCompactRecord, FullRunData, buildSkillActivationMap, leadMarginL } from './metrics';
import { buildCompareJobs, GlobalsimCompareInput } from './compare';
import { buildGlobalsimChartJobs } from './chart';

const repoRoot = path.resolve(__dirname, '../../../../');
const pkgDir = path.join(repoRoot, 'globalsim-wasm', 'pkg');
const geomDir = path.join(repoRoot, 'vendor', 'GlobalSim', 'data', 'course_geometry');
const courseIds: string[] = Object.keys(require(path.join(repoRoot, 'vendor/GlobalSim/data/course_data.json')));
const mobPreset = parseMobPresets(require('./mob-presets.json')).presets['default'];
const mergedTable = require(path.join(repoRoot, 'globalsim/skills.json'));
const knownSkillIds = new Set<string>(Object.keys(mergedTable));

const COURSE = '10504';
const DISTANCE = 2000;
const BASE_SEED = 20261114;
const N = 24;
const GATE = 3; // fixed single gate group → one job holds all seeds (chunk 25)

let instances = 0;
/** Fresh pkg instance; stripCompact=true shadows run_compact (JS fallback). */
async function loadPkgFresh(stripCompact: boolean): Promise<WasmApi> {
	const dynImport = new Function('u', 'return import(u)') as (u: string) => Promise<any>;
	const mod = await dynImport(pathToFileURL(path.join(pkgDir, 'globalsim_wasm.js')).href + `?w=${instances++}`);
	const init = mod.default ?? mod.init;
	await init({ module_or_path: fs.readFileSync(path.join(pkgDir, 'globalsim_wasm_bg.wasm')) });
	const PreparedRace: any = mod.PreparedRace;
	return {
		register_geometry: (courseId: number, jsonText: string) => mod.register_geometry(courseId, jsonText),
		PreparedRace: stripCompact
			? class extends PreparedRace {
				constructor(json: string) { super(json); (this as any).run_compact = undefined; (this as any).run_compact_field = undefined; }
			}
			: PreparedRace,
	};
}

/** Drive workerCore (mode compact) for one job; resolve with its records. */
function runCore(request: any, seeds: number[], trackSkillId: string | undefined, secondPlayerIndex: number | undefined, stripCompact: boolean, distance = DISTANCE, mode: 'compact' | 'full' = 'compact'): Promise<SeedCompactRecord[]> {
	return new Promise((resolve, reject) => {
		const core = createGlobalsimWorkerCore({
			postMessage: (m: any) => queueMicrotask(() => {
				if (m.type === 'prepared') {
					if (!m.ok) reject(new Error(`prepare failed: ${m.error}`));
					else core.onMessage({ type: 'run', jobId: 'j1', seeds, mode });
				} else if (m.type === 'chunk') {
					if (m.ok) resolve(m.records);
					else reject(new Error(`chunk failed: ${m.error}`));
				}
			}),
			loadWasm: () => loadPkgFresh(stripCompact),
			fetchText: (url) => fs.promises.readFile(path.join(geomDir, path.basename(url)), 'utf8'),
		});
		core.onMessage({ type: 'skillData', skillData: mergedTable });
		core.onMessage({ type: 'prepare', id: 'p1', setupKey: 'k1', request, trackSkillId, secondPlayerIndex, distance });
	});
}

/** Drive workerCore for one gated job (one gate-0 preparation, per-seed gates). */
function runGatedCore(request: any, seeds: number[], gates: number[], trackSkillId: string | undefined): Promise<SeedCompactRecord[]> {
	return new Promise((resolve, reject) => {
		const core = createGlobalsimWorkerCore({
			postMessage: (m: any) => queueMicrotask(() => {
				if (m.type === 'prepared') {
					if (!m.ok) reject(new Error(`prepare failed: ${m.error}`));
					else core.onMessage({ type: 'run', jobId: 'j1', seeds, gates, mode: 'compact' });
				} else if (m.type === 'chunk') {
					if (m.ok) resolve(m.records);
					else reject(new Error(`chunk failed: ${m.error}`));
				}
			}),
			loadWasm: () => loadPkgFresh(false),
			fetchText: (url) => fs.promises.readFile(path.join(geomDir, path.basename(url)), 'utf8'),
		});
		core.onMessage({ type: 'skillData', skillData: mergedTable });
		core.onMessage({ type: 'prepare', id: 'p1', setupKey: 'k1', request, trackSkillId, secondPlayerIndex: -1, distance: DISTANCE });
	});
}
function horseWithSkills(ids: string[]): HorseState {
	return new HorseState({
		speed: 1000, stamina: 1000, power: 900, guts: 800, wisdom: 900,
		strategy: 'Senkou', distanceAptitude: 'A', surfaceAptitude: 'A', strategyAptitude: 'A', mood: 2,
	}).set('skills', SkillSet(ids));
}

function compareInput(uma1: HorseState, uma2: HorseState, over: Partial<GlobalsimCompareInput> = {}): GlobalsimCompareInput {
	return {
		uma1, uma2,
		courseId: COURSE, distance: DISTANCE,
		ground: GroundCondition.Good, weather: Weather.Sunny, season: Season.Spring, time: Time.Midday,
		knownSkillIds, courseIds, mobPreset,
		skillData: mergedTable,
		seedBase: BASE_SEED, sampleCount: N, threads: 1, fixedGate: GATE,
		...over,
	} as GlobalsimCompareInput;
}

// ── pkg sanity: the wasm actually exposes run_compact ────────────────────────

test('pkg exposes wasm run_compact (guards the whole test)', async t => {
	const w = await loadPkgFresh(false);
	t.equal(typeof (w.PreparedRace as any).prototype.run_compact, 'function', 'PreparedRace.prototype.run_compact exists');
	t.end();
});

// ── mob layout: finish metadata + tail grid ──────────────────────────────────

test('mob layout: wasm run_compact records deepStrictEqual JS extractCompact', async t => {
	const h = horseWithSkills(['100011', '100031', '200011', '100051']);
	const built = buildCompareJobs(compareInput(h, h), Array.from({ length: N }, (_, i) => BASE_SEED + i), 'compact');
	t.equal(built.errors.length, 0, `job build errors: ${built.errors.join(' | ')}`);
	const job = built.jobs[0];
	const seeds = job.seeds;
	const viaWasm = await runCore(job.request, seeds, undefined, undefined, false);
	const viaJs = await runCore(job.request, seeds, undefined, undefined, true);
	t.deepEqual(viaWasm, viaJs, 'records bit-identical (wasm vs JS extraction)');
	t.equal(viaWasm.length, seeds.length, 'one record per seed');
	t.ok(viaWasm.every(r => typeof (r as any).finishTimeRaw === 'number'), 'records carry finish metadata');
	t.ok(viaWasm.some(r => Array.isArray(r.tail) && r.tail.length === 41), 'tail grid (41 samples) sampled in both paths');
	// The spurt plan point (the full spurt judge's input): past the final-leg
	// boundary, which is 2/3 of the course.
	t.ok(viaWasm.every(r => typeof r.spurtPlanPos === 'number' && r.spurtPlanPos >= DISTANCE * 2 / 3 && typeof r.spurtPlanHp === 'number'),
		'spurtPlanPos/spurtPlanHp on every record, past the final-leg boundary');
	// §E: the per-skill activation map (drives the optimizer's dead-skill
	// rules and the recommendation's activation rates). deepStrictEqual above
	// already pins wasm == JS; here: present on every record and non-empty
	// somewhere (the field skills do fire).
	t.ok(viaWasm.every(r => r.skillActivations && typeof r.skillActivations === 'object'), 'skillActivations map on every record');
	t.ok(viaWasm.some(r => Object.keys(r.skillActivations!).length > 0), 'at least one seed recorded activations');
	t.ok(viaWasm.every(r => Object.values(r.skillActivations!).every(n => Number.isInteger(n) && n > 0)), 'map values are positive integer counts');
	// Lead-margin proxy field: must be PRESENT (both paths) and usable, not
	// silently skipped — otherwise the optimizer screens on all-null ℓ.
	const leadable = viaWasm.filter(r => !r.error);
	t.ok(leadable.length > 0 && leadable.every(r =>
		typeof r.bestRivalFinishTimeRaw === 'number' && Number.isFinite(r.bestRivalFinishTimeRaw)),
	'bestRivalFinishTimeRaw present and finite on every ok record');
	t.ok(leadable.every(r => {
		const l = leadMarginL(r, 2000);
		// finishOrder is 0-based (lib.rs order_index from enumerate): the winner
		// is 0, and ℓ > 0 ⇔ the player beat every rival ⇔ finishOrder === 0.
		return l !== null && Number.isFinite(l) && Math.sign(l) === (typeof r.finishOrder === 'number' && r.finishOrder === 0 ? 1 : -1);
	}), 'leadMarginL finite and sign-consistent with finishOrder===0 (0-based: 0 = won)');
	t.end();
});

// ── final-leg heals: the redone spurt plans ──────────────────────────────────

test('final-leg heals: spurtHeals deepStrictEqual and present', async t => {
	// Triple 7s heals at 777 m to go, inside the final leg of Nakayama 2500.
	const h = horseWithSkills(['201571', '100011']);
	const built = buildCompareJobs(compareInput(h, h, { courseId: '10506', distance: 2500 }), Array.from({ length: N }, (_, i) => BASE_SEED + i), 'compact');
	t.equal(built.errors.length, 0, `job build errors: ${built.errors.join(' | ')}`);
	const job = built.jobs[0];
	const viaWasm = await runCore(job.request, job.seeds, undefined, undefined, false, 2500);
	const viaJs = await runCore(job.request, job.seeds, undefined, undefined, true, 2500);
	t.deepEqual(viaWasm, viaJs, 'records with heals bit-identical (wasm vs JS extraction)');
	const healed = viaWasm.filter(r => r.spurtHeals?.length);
	t.ok(healed.length > 0, `some races heal after the plan (${healed.length}/${viaWasm.length})`);
	t.ok(healed.every(r => typeof r.spurtMaxHp === 'number' && r.spurtHeals!.every(([pos, before, after]) => pos >= r.spurtPlanPos! && after > before)),
		'each heal is after the plan point and raises HP, with the max HP alongside');
	t.ok(viaWasm.filter(r => !r.spurtHeals).every(r => r.spurtMaxHp === undefined), 'no max HP without heals');
	t.end();
});

// ── HP running out: where it happened ───────────────────────────────────────

test('HP empty point: hpEmptyPos deepStrictEqual, present exactly when HP ran out', async t => {
	// 300 stamina cannot carry a runner through 2500 m.
	const h = new HorseState({
		speed: 1100, stamina: 300, power: 900, guts: 400, wisdom: 900,
		strategy: 'Senkou', distanceAptitude: 'A', surfaceAptitude: 'A', strategyAptitude: 'A', mood: 2,
	}).set('skills', SkillSet(['100011']));
	const built = buildCompareJobs(compareInput(h, h, { courseId: '10506', distance: 2500 }), Array.from({ length: N }, (_, i) => BASE_SEED + i), 'compact');
	t.equal(built.errors.length, 0, `job build errors: ${built.errors.join(' | ')}`);
	const job = built.jobs[0];
	const viaWasm = await runCore(job.request, job.seeds, undefined, undefined, false, 2500);
	const viaJs = await runCore(job.request, job.seeds, undefined, undefined, true, 2500);
	t.deepEqual(viaWasm, viaJs, 'records with HP empty points bit-identical (wasm vs JS extraction)');
	const empty = viaWasm.filter(r => r.hpEmptyOnRace === true);
	t.ok(empty.length > 0, `HP ran out in some races (${empty.length}/${viaWasm.length})`);
	t.ok(viaWasm.every(r => (r.hpEmptyOnRace === true) === (typeof r.hpEmptyPos === 'number')), 'hpEmptyPos exactly when the engine says HP ran out');
	t.ok(empty.every(r => r.hpEmptyPos! > 0 && r.hpEmptyPos! < 2500), 'the point is on the course, before the finish');
	t.end();
});

// ── chart mode: activation counting ──────────────────────────────────────────

test('trackSkillId: activation counts match, and the skill really activates', async t => {
	const h = horseWithSkills(['100011', '100031', '200011', '100051']);
	const built = buildCompareJobs(compareInput(h, h), Array.from({ length: N }, (_, i) => BASE_SEED + i), 'compact');
	const job = built.jobs[0];
	const viaWasm = await runCore(job.request, job.seeds, '200011', undefined, false);
	const viaJs = await runCore(job.request, job.seeds, '200011', undefined, true);
	t.deepEqual(viaWasm, viaJs, 'records with activations deepStrictEqual');
	t.ok(viaWasm.every(r => typeof (r as any).activations === 'number'), 'activations present on every record');
	const total = viaWasm.reduce((n, r) => n + ((r as any).activations || 0), 0);
	t.ok(total > 0, `skill 200011 actually activated (total ${total}) — count path exercised`);
	// §E: the per-skill map must carry exactly the same count for the tracked
	// skill (one source of truth, not two counting rules).
	const mapTotal = viaWasm.reduce((n, r) => n + (r.skillActivations?.['200011'] ?? 0), 0);
	t.equal(mapTotal, total, 'skillActivations["200011"] totals the tracked activations');
	const plain = await runCore(job.request, job.seeds, undefined, undefined, false);
	t.deepEqual(viaWasm.map(({ activations, activationSpans, ...rest }) => rest), plain, 'tracking a skill adds its two fields and changes nothing else');
	t.end();
});

test('activationSpans: deepStrictEqual, one per activation, equal to the full run\'s skill map', async t => {
	// A passive green, which the engine gives no end, a timed corner skill and a heal.
	for (const [id, kind] of [['200011', 'instant'], ['200331', 'timed'], ['200351', 'instant']] as const) {
		const h = horseWithSkills([id]);
		const built = buildCompareJobs(compareInput(h, h), Array.from({ length: N }, (_, i) => BASE_SEED + i), 'compact');
		t.equal(built.errors.length, 0, `job build errors: ${built.errors.join(' | ')}`);
		const job = built.jobs[0];
		for (const distance of [DISTANCE, 0]) {
			const viaWasm = await runCore(job.request, job.seeds, id, undefined, false, distance);
			const viaJs = await runCore(job.request, job.seeds, id, undefined, true, distance);
			t.deepEqual(viaWasm, viaJs, `${id}: records bit-identical (wasm vs JS extraction, distance ${distance})`);
			t.ok(viaWasm.every(r => r.activationSpans!.length === r.activations), `${id}: one span per activation`);
			t.ok(viaWasm.some(r => r.activations! > 0), `${id}: fired in some races`);
			if (!distance) continue; // the chart sends no course length, so only these are capped
			const spans = viaWasm.flatMap(r => r.activationSpans!);
			t.ok(spans.every(([a, b]) => a >= 0 && b >= a && b <= DISTANCE), `${id}: spans stay on the course`);
			t.ok(spans.every(([a, b]) => (kind === 'instant') === (a === b)), `${id}: ${kind} skill, ${kind === 'instant' ? 'start equals end' : 'end after start'}`);
			const full = await runCore(job.request, job.seeds, id, undefined, false, distance, 'full') as unknown as FullRunData[];
			t.deepEqual(viaWasm.map(r => r.activationSpans), full.map(f => (buildSkillActivationMap(f, DISTANCE).get(id) ?? []).map(([a, b]) => [a, b])),
				`${id}: the spans are the places a full run of the same seed shows`);
		}
	}
	t.end();
});

// ── field records: every runner's place and activations ─────────────────────

test('field records: wasm run_compact_field deepStrictEquals the JS fallback', async t => {
	const h = horseWithSkills(['100011', '100031', '200011', '100051']);
	const built = buildCompareJobs(compareInput(h, h), Array.from({ length: N }, (_, i) => BASE_SEED + i), 'compact');
	const job = built.jobs[0];
	const request = { ...(job.request as any), fieldRecord: true };
	const viaWasm = await runCore(request, job.seeds, undefined, undefined, false);
	const viaJs = await runCore(request, job.seeds, undefined, undefined, true);
	t.deepEqual(viaWasm, viaJs, 'field records bit-identical (wasm vs JS extraction)');
	const plain = await runCore(job.request, job.seeds, undefined, undefined, false);
	t.deepEqual(viaWasm.map(({ field, ...rest }) => rest), plain, 'the field flag adds the block and changes nothing else');
	t.ok(viaWasm.every(r => Array.isArray(r.field) && r.field.length === 9), 'one field entry per runner');
	t.ok(viaWasm.every(r => r.field!.map(f => f.finishOrder).sort((a, b) => a! - b!).join() === '0,1,2,3,4,5,6,7,8'), 'finish orders are a permutation of 0-8');
	const pi = (job.request as any).playerHorseIndex as number;
	t.ok(viaWasm.every(r => r.field![pi].finishOrder === r.finishOrder), "the player's entry matches its own finishOrder");
	t.ok(viaWasm.every(r => JSON.stringify(r.field![pi].skillActivations) === JSON.stringify(r.skillActivations)), "the player's entry matches its own skillActivations");
	t.ok(viaWasm.some(r => r.field!.some((f, i) => i !== pi && Object.keys(f.skillActivations).length > 0)), 'mob runners record activations too');
	t.end();
});

test('field records survive a packed multi-part run (the group entry has no field block)', async t => {
	const h = horseWithSkills(['100011', '100031', '200011', '100051']);
	const built = buildCompareJobs(compareInput(h, h), Array.from({ length: N }, (_, i) => BASE_SEED + i), 'compact');
	const req1 = { ...(built.jobs[0].request as any), fieldRecord: true };
	const req2 = { ...(built.jobs[1].request as any), fieldRecord: true };
	const half = built.jobs[0].seeds.slice(0, 6);
	let groupCalls = 0;
	const records: SeedCompactRecord[] = await new Promise((resolve, reject) => {
		const core = createGlobalsimWorkerCore({
			postMessage: (m: any) => queueMicrotask(() => {
				if (m.type === 'prepared') {
					if (!m.ok) reject(new Error(`prepare failed: ${m.error}`));
					else core.onMessage({
						type: 'run', jobId: 'j1', setupKey: 'k1', mode: 'compact', seeds: [...half, ...half],
						parts: [
							{ setupKey: 'k1', request: req1, seeds: half, distance: DISTANCE },
							{ setupKey: 'k2', request: req2, seeds: half, distance: DISTANCE },
						],
					});
				} else if (m.type === 'chunk') {
					if (m.ok) resolve(m.records);
					else reject(new Error(`chunk failed: ${m.error}`));
				}
			}),
			// A lane with the group entry, which answers plain compact records.
			loadWasm: async () => {
				const api = await loadPkgFresh(false);
				const Base: any = api.PreparedRace;
				return { ...api, PreparedRace: class extends Base {
					run_compact_groups(payload: string): string {
						groupCalls += 1;
						const { groups } = JSON.parse(payload);
						return JSON.stringify(groups.flatMap((g: any) => g.seeds.map((seed: number) => ({ seed }))));
					}
				} } as WasmApi;
			},
			fetchText: (url) => fs.promises.readFile(path.join(geomDir, path.basename(url)), 'utf8'),
		});
		core.onMessage({ type: 'skillData', skillData: mergedTable });
		core.onMessage({ type: 'prepare', id: 'p1', setupKey: 'k1', request: req1, distance: DISTANCE });
	});
	t.equal(groupCalls, 0, 'a part asking for the field block skips the group entry');
	t.equal(records.length, 12, 'every seed of both parts answered');
	t.ok(records.every(r => Array.isArray(r.field) && r.field.length === 9), 'every record carries the field block');
	t.end();
});

// ── h2h layout: opp block + both tails ───────────────────────────────────────

test('h2h layout: opp finish + both tails deepStrictEqual', async t => {
	const h1 = horseWithSkills(['100011', '100031', '200011', '100051']);
	const h2 = horseWithSkills(['100011', '100031', '200012', '100051']);
	const built = buildCompareJobs(compareInput(h1, h2, { fieldLayout: 'h2h' } as any), Array.from({ length: N }, (_, i) => BASE_SEED + i), 'compact');
	t.equal(built.errors.length, 0, `h2h job build errors: ${built.errors.join(' | ')}`);
	const job = built.jobs[0];
	const second = (job as any).secondPlayerIndex as number;
	t.ok(second >= 0, `job carries secondPlayerIndex (${second})`);
	const viaWasm = await runCore(job.request, job.seeds, undefined, second, false);
	const viaJs = await runCore(job.request, job.seeds, undefined, second, true);
	t.deepEqual(viaWasm, viaJs, 'h2h records bit-identical (own + opp metadata and tails)');
	t.ok(viaWasm.every(r => typeof (r as any).opp?.finishTimeRaw === 'number'), 'opp finish metadata present');
	t.ok(viaWasm.every(r => Array.isArray(r.opp?.tail) ? r.opp!.tail.length === 41 : r.opp?.tail === null), 'opp tail grid 41 samples or null in both');
	t.ok(viaWasm.every(r => typeof r.spurtPlanPos === 'number' && r.opp?.spurtPlanPos === undefined), 'spurt plan point on the player only');
	t.end();
});

// ── C2: one gate-0 preparation records the same as the per-gate jobs ────────

test('gate batch: one preparation deepStrictEquals the per-gate jobs', async t => {
	const horse = horseWithSkills(['100011', '100031', '200011']);
	const conds: any = {
		courseId: COURSE, distance: DISTANCE,
		ground: GroundCondition.Good, weather: Weather.Sunny, season: Season.Spring, time: Time.Midday,
		knownSkillIds, skillData: mergedTable, courseIds, mobPreset, paired: true,
	};
	const seeds = Array.from({ length: N }, (_, i) => BASE_SEED + i);
	const split = buildGlobalsimChartJobs(conds, 'base', horse, seeds);
	t.equal(split.errors.length, 0, `split build clean: ${split.errors.join(' | ')}`);
	const batch = buildGlobalsimChartJobs({ ...conds, gateBatch: true }, 'base', horse, seeds);
	t.equal(batch.errors.length, 0, `gate batch build clean: ${batch.errors.join(' | ')}`);
	t.ok(split.jobs.length > 1, `seeds span ${split.jobs.length} gates`);
	t.equal(batch.jobs.length, 1, 'the gate batch is one job');
	const bySeed = new Map<number, SeedCompactRecord>();
	for (const job of split.jobs) {
		for (const rec of await runCore(job.request, job.seeds, undefined, undefined, false)) bySeed.set(rec.seed, rec);
	}
	const gatedJob = batch.jobs[0];
	const gated = await runGatedCore(gatedJob.request, gatedJob.seeds, gatedJob.gates!, undefined);
	t.equal(gated.length, bySeed.size, 'every seed answered once');
	let same = 0;
	for (const rec of gated) {
		const splitRec = bySeed.get(rec.seed);
		if (splitRec && JSON.stringify(splitRec) === JSON.stringify(rec)) same++;
	}
	t.equal(same, gated.length, 'every record is byte-identical to its per-gate job record');
	t.end();
});

test('gate batch: tracked skill activations match the per-gate jobs', async t => {
	const horse = horseWithSkills(['100011', '100031', '200011']);
	const conds: any = {
		courseId: COURSE, distance: DISTANCE,
		ground: GroundCondition.Good, weather: Weather.Sunny, season: Season.Spring, time: Time.Midday,
		knownSkillIds, skillData: mergedTable, courseIds, mobPreset, paired: true,
	};
	const seeds = Array.from({ length: N }, (_, i) => BASE_SEED + i);
	const split = buildGlobalsimChartJobs({ ...conds }, 'k200011', horse, seeds, { trackSkillId: '200011' });
	const batch = buildGlobalsimChartJobs({ ...conds, gateBatch: true }, 'k200011', horse, seeds, { trackSkillId: '200011' });
	const splitCount = new Map<number, number>();
	for (const job of split.jobs) {
		for (const rec of await runCore(job.request, job.seeds, '200011', undefined, false)) splitCount.set(rec.seed, (rec as any).activations ?? 0);
	}
	const gatedJob = batch.jobs[0];
	const gated = await runGatedCore(gatedJob.request, gatedJob.seeds, gatedJob.gates!, '200011');
	let matched = 0;
	for (const rec of gated) if (splitCount.get(rec.seed) === ((rec as any).activations ?? 0)) matched++;
	t.equal(matched, gated.length, 'activations identical per seed');
	t.ok([...splitCount.values()].some(n => n > 0), 'the tracked skill did activate in the sample');
	t.end();
});

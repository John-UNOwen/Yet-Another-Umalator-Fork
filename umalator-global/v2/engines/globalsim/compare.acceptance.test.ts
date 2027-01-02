/**
 * GlobalSim compare acceptance tests (Phase 4 of the integration plan).
 *
 * Run: npm run test:globalsim-compare  (from the repo root; ~1 min — this is
 * the real engine end-to-end: real globalsim-wasm pkg + real course geometry).
 *
 * Node has no Web Worker, so the pool's WorkerFactory injects a BRIDGE: a
 * WorkerLike object wired to the REAL workerCore (globalsim.worker.ts is only
 * the self-wiring; the logic lives in workerCore.createGlobalsimWorkerCore)
 * with disk-backed loadWasm/fetchText. globalsim-wasm/pkg runs in node —
 * exactly how globalsim-wasm/test/phase0.mjs drives it.
 *
 * Acceptance criteria from the plan:
 *   (a) identical UMA1/UMA2 ⇒ margin 0 on every seed; ties reported at 50%-
 *       scale separately from win rates; identical placing histograms.
 *   (b) a speed skill (200011) added to UMA2 ⇒ positive mean margin.
 *   (c) determinism: the same seed list twice ⇒ byte-identical aggregates.
 *   (d) both margin methods agree within 0.05 L on frame runs (real wasm).
 *   (e) is covered in pool.test.ts (fake worker factory).
 *   (f) the representative-run pool receives the injected skill table too
 *       (scripted workers; regression — rep requests omit skillData).
 *   (g) streaming paints hand out independent results snapshots (scripted
 *       workers; regression — sharing the live margins array froze the
 *       results-pane histogram at the first progress paint).
 */

// Same CC_GLOBAL-before-import trick as adapter.test.ts.
(globalThis as any).CC_GLOBAL = true;

import test from 'tape';
import fs from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';

import { HorseState, SkillSet } from '../../../../components/HorseDefTypes';
import { GroundCondition, Weather, Season, Time } from '../../../../uma-skill-tools/RaceParameters';
import { parseMobPresets, type MobPreset } from './mobs';
import type { WorkerFactory, WorkerLike } from './pool';
import { createGlobalsimWorkerCore, WasmApi } from './workerCore';
import {
	runGlobalsimCompare, buildCompareJobs, buildCompareSamplingJobs, fieldRecordPlan, fieldRunnerOfHorse,
	FIELD_RECORD_SEED_LIMIT, globalsimSeedList, GlobalsimCompareInput, GlobalsimCompareResults,
} from './compare';
import { runGlobalsimSkillChart } from './chart';
import { browserWorkerFactory } from './simLink';
import { pairMarginFromFull, FullRunData } from './metrics';

// ── engine fixtures ──────────────────────────────────────────────────────────

const repoRoot = path.resolve(__dirname, '../../../../');
const pkgDir = path.join(repoRoot, 'globalsim-wasm', 'pkg');
const geomDir = path.join(repoRoot, 'vendor', 'GlobalSim', 'data', 'course_geometry');
const courseIds: string[] = Object.keys(require(path.join(repoRoot, 'vendor/GlobalSim/data/course_data.json')));
const mobPreset = parseMobPresets(require('./mob-presets.json')).presets['default'];
// The active Phase 2 coverage table (the same file the app's /uma-tools/
// globalsim/skills.json is generated from) — the adapter's skill gate.
const mergedTable = require(path.join(repoRoot, 'globalsim/skills.json'));
const knownSkillIds = new Set<string>(Object.keys(mergedTable));

const COURSE = '10504';          // Nakayama turf mile
const DISTANCE = 2000;           // course_data.json distance for 10504
const BASE_SEED = 20261114;      // deterministic, pinned
const N = 200;                   // plan: acceptance runs 200 paired seeds

let instances = 0;
/** Fresh globalsim-wasm module instance (each browser worker gets its own). */
async function loadPkgFresh(): Promise<WasmApi> {
	// Dynamic-import through Function so ts-node/COMMONJS leaves the native
	// import() call intact (require() would share ONE module instance across
	// "workers"; the ?w= query gives each bridge its own wasm instance).
	const dynImport = new Function('u', 'return import(u)') as (u: string) => Promise<any>;
	const mod = await dynImport(pathToFileURL(path.join(pkgDir, 'globalsim_wasm.js')).href + `?w=${instances++}`);
	const init = mod.default ?? mod.init;
	await init({ module_or_path: fs.readFileSync(path.join(pkgDir, 'globalsim_wasm_bg.wasm')) });
	return {
		register_geometry: (courseId: number, jsonText: string) => mod.register_geometry(courseId, jsonText),
		PreparedRace: mod.PreparedRace,
		setSkillTable: (text: string) => mod.set_skill_table(text),
	};
}

/** The bridge: WorkerLike backed by the real workerCore + real wasm on disk. */
function bridgeFactory(): WorkerFactory {
	return (): WorkerLike => {
		const msgCbs: ((e: { data: any }) => void)[] = [];
		let dead = false;
		const core = createGlobalsimWorkerCore({
			postMessage: (m) => queueMicrotask(() => { if (!dead) for (const cb of msgCbs) cb({ data: m }); }),
			loadWasm: loadPkgFresh,
			fetchText: (url) => fs.promises.readFile(path.join(geomDir, path.basename(url)), 'utf8'),
		});
		return {
			postMessage: (m: any) => queueMicrotask(() => { if (!dead) core.onMessage(m); }),
			addEventListener: (type: string, cb: any) => { if (type === 'message') msgCbs.push(cb); },
			terminate: () => { dead = true; },
		};
	};
}

// ── horses ───────────────────────────────────────────────────────────────────

// A mid-distance Senkou runner — same stats both sides for (a)/(c)/(d); uma2
// gets skill 200011 (a covered speed skill) for (b).
function baseHorse(): HorseState {
	return new HorseState({
		speed: 1000, stamina: 1000, power: 900, guts: 800, wisdom: 900,
		strategy: 'Senkou', distanceAptitude: 'A', surfaceAptitude: 'A', strategyAptitude: 'A', mood: 2,
	});
}
function horseWithSkills(ids: string[]): HorseState {
	return baseHorse().set('skills', SkillSet(ids));
}

function compareInput(uma1: HorseState, uma2: HorseState, over: Partial<GlobalsimCompareInput> = {}): GlobalsimCompareInput {
	return {
		uma1, uma2,
		courseId: COURSE, distance: DISTANCE,
		ground: GroundCondition.Good, weather: Weather.Sunny, season: Season.Spring, time: Time.Midday,
		knownSkillIds, courseIds, mobPreset,
		// Mobs now carry modern skills: without the merged table the worker
		// falls back to the engine's bundled v70 table and prepare fails.
		skillData: mergedTable,
		seedBase: BASE_SEED, sampleCount: N,
		threads: 2,                 // node bridge is single-threaded anyway; keep wasm instances low
		workerFactory: bridgeFactory(),
		...over,
	} as GlobalsimCompareInput;
}

/** Run one full compare and return it (paints progress — ignore partials). */
async function compare(uma1: HorseState, uma2: HorseState, over: Partial<GlobalsimCompareInput> = {}): Promise<GlobalsimCompareResults> {
	let progressPaints = 0;
	const res = await runGlobalsimCompare(compareInput(uma1, uma2, {
		onProgress: () => { progressPaints++; },
		...over,
	}));
	(res as any).progressPaints = progressPaints;
	return res;
}

// ── (a) identical umas: every margin 0, ties separate, identical placings ────

let runA: GlobalsimCompareResults;
test('(a) identical UMA1/UMA2 ⇒ margin 0 on every paired seed', async t => {
	const h = horseWithSkills(['100011', '100031', '200011', '100051']);   // a plausible covered build
	runA = await compare(h, h);
	const gs = runA.globalsim;
	t.equal(gs.doneSeeds, N, 'all 200 seeds paired');
	t.equal(runA.results.length, N, 'classic results array holds one margin per pair');
	t.ok(runA.results.every(m => m === 0), 'every margin exactly 0 (bit-identical engine runs)');
	t.equal(gs.tieRate, 1, 'tieRate 100%');
	t.equal(gs.winRateUma1, 0, 'win rate uma1 reported SEPARATELY at 0');
	t.equal(gs.winRateUma2, 0, 'win rate uma2 reported SEPARATELY at 0');
	t.deepEqual(gs.placing1, gs.placing2, 'placing histograms identical');
	t.equal(gs.seedErrors, 0, 'no per-seed engine errors');
	t.equal(gs.jobErrors.length, 0, 'no chunk failures');
	t.ok((runA as any).progressPaints >= 2, 'partial results streamed during the run');
	t.ok(gs.engineLine.startsWith('GlobalSim v77 · skill table v70 + '), `engine version line: ${gs.engineLine}`);
	t.end();
});

// ── (b) speed skill on UMA 2 ⇒ positive mean margin ─────────────────────────

test('(b) speed skill 200011 added to UMA 2 ⇒ positive mean margin', async t => {
	const plain = horseWithSkills(['100011', '100031', '100051']);
	const boosted = horseWithSkills(['100011', '100031', '100051', '200011']);
	const res = await compare(plain, boosted);
	const gs = res.globalsim;
	t.equal(gs.doneSeeds, N);
	const mean = res.results.reduce((a, b) => a + b, 0) / res.results.length;
	t.ok(mean > 0, `mean margin positive: ${mean.toFixed(3)} L over ${gs.doneSeeds} seeds`);
	t.ok(gs.winRateUma2 > gs.winRateUma1, `uma2 wins more often: ${(gs.winRateUma2 * 100).toFixed(1)}% vs ${(gs.winRateUma1 * 100).toFixed(1)}%`);
	t.ok(gs.ci95[0] > 0 || gs.winRateUma2 > 0.5, 'CI or win rate agrees with the effect');
	t.end();
});

// ── (c) determinism: same seed list twice ⇒ identical aggregates ─────────────

test('(c) same seed list twice ⇒ byte-identical aggregates', async t => {
	const h = horseWithSkills(['100011', '100031']);
	const first = await compare(h, h);
	const second = await compare(h, h);
	t.deepEqual(second.results, first.results, 'margin arrays identical');
	const a = first.globalsim; const b = second.globalsim;
	for (const key of ['winRateUma1', 'winRateUma2', 'tieRate', 'hpEmptyRate1', 'hpEmptyRate2', 'rushingRate1', 'rushingRate2'] as const) {
		t.equal(b[key], a[key], `${key} identical`);
	}
	t.deepEqual(b.placing1, a.placing1, 'placing histogram identical');
	t.deepEqual(b.placing2, a.placing2);
	t.deepEqual(b.ci95, a.ci95, 'CI identical');
	// The per-uma cards: HP survival is the races where HP never ran out, in
	// percent, and full spurt the races the spurt judge called full (its
	// agreement with the engine is spurt.acceptance.test.ts).
	for (const [card, rate] of [[first.staminaStats?.uma1, a.hpEmptyRate1], [first.staminaStats?.uma2, a.hpEmptyRate2]] as const) {
		t.ok(Number.isFinite(rate), `the engine reported HP-empty flags (${rate})`);
		t.equal(card?.staminaSurvivalRate, (1 - rate) * 100, 'HP survival = 100% minus the HP-empty rate');
		const spurt = card?.fullSpurtRate as number;
		t.ok(spurt >= 0 && spurt <= 100, `full spurt is a percentage (${spurt})`);
	}
	t.deepEqual(second.staminaStats, first.staminaStats, 'stamina cards identical');
	t.equal(first.staminaStats?.uma1.fullSpurtRate, first.staminaStats?.uma2.fullSpurtRate, 'same build, same seeds: same full spurt rate');
	t.end();
});

// ── (d) margin-method agreement on frame-bearing runs (direct workerCore) ───

test('(d) frames vs Δt×speed margins agree within 0.05 L on real runs', async t => {
	// Drive ONE bridge per variant directly (mode 'full' ⇒ dense player frames)
	// and compare pairMarginFromFull's two methods per seed.
	const seeds: number[] = [];
	for (let s = 0; seeds.length < 10; s++) seeds.push((BASE_SEED + s * 7919) | 0);

	const plain = horseWithSkills(['100011']);
	const boosted = horseWithSkills(['100011', '200011']);
	const full = await Promise.all([plain, boosted].map((horse, v) => collectFull(horse, v, seeds)));
	const [recA, recB] = full;
	let worst = 0;
	let checked = 0;
	for (const seed of seeds) {
		const a = recA.get(seed), b = recB.get(seed);
		if (!a || !b || a.error || b.error) continue;
		const m = pairMarginFromFull(a, b, DISTANCE);
		worst = Math.max(worst, Math.abs(m.frames - m.deltaSpeed));
		checked++;
	}
	t.equal(checked, seeds.length, 'all 10 seeds produced frame data on both sides');
	t.ok(worst <= 0.05, `worst method disagreement ${worst.toFixed(4)} L ≤ 0.05 L (frames vs Δt×loser-speed)`);
	t.ok(checked >= 10);
	t.end();
});

/** Run 10 seeds through one bridged workerCore in 'full' mode; seed → frames. */
async function collectFull(horse: HorseState, variant: number, seeds: number[]): Promise<Map<number, FullRunData>> {
	const worker = bridgeFactory()();
	const out = new Map<number, FullRunData>();
	// Prepare directly with the same request buildCompareJobs produces.
	const { jobs, errors } = buildCompareJobs(compareInput(horse, horse, { sampleCount: seeds.length }), seeds, 'full');
	const job = jobs.find(j => j.id.startsWith(`${variant}|`));
	if (!job || errors.length) throw new Error(`no full job for variant ${variant}: ${errors.join('; ')}`);
	await new Promise<void>((resolve, reject) => {
		const timer = setTimeout(() => reject(new Error('collectFull timeout')), 120_000);
		worker.addEventListener('message', (e: { data: any }) => {
			const d = e.data;
			if (d.type === 'prepared') {
				if (!d.ok) { clearTimeout(timer); reject(new Error(`prepare failed: ${d.error}`)); return; }
				worker.postMessage({ type: 'run', jobId: job.id, seeds, mode: 'full' });
			} else if (d.type === 'chunk') {
				clearTimeout(timer);
				if (!d.ok) { reject(new Error(`chunk failed: ${d.error}`)); return; }
				for (const r of d.records as FullRunData[]) out.set(r.seed, r);
				worker.terminate();
				resolve();
			}
		});
		worker.postMessage({ type: 'prepare', id: job.id, setupKey: job.setupKey, request: job.request });
	});
	return out;
}

// ── (f) rep-run pool receives the injected skill table (scripted workers) ────

test('(f) representative-run pool receives the injected skill table (scripted workers)', async t => {
	// Scripted bridge implementing the engine's table contract: a prepare
	// request that omits skillData (adapter config.skillData === null — the
	// path buildCompareJobs takes whenever input.skillData is set) only
	// initializes if the worker got the pool's first-message {type:'skillData'}
	// injection; without one the engine falls back to its own legacy table and
	// ids outside it fail prepare ('Missing retail initialization field').
	const table = { __fixture_table__: { name: 'merged table' } };
	interface Rec { firstMsg: any; sawFullPrepare: boolean; fullPrepareWithoutTable: number }
	const workers: Rec[] = [];
	const scriptedFactory: WorkerFactory = (): WorkerLike => {
		const rec: Rec = { firstMsg: null, sawFullPrepare: false, fullPrepareWithoutTable: 0 };
		workers.push(rec);
		let heldSkillData: unknown = null;
		const msgCbs: ((e: { data: any }) => void)[] = [];
		const send = (m: any) => queueMicrotask(() => { for (const cb of msgCbs) cb({ data: m }); });
		return {
			postMessage: (m: any) => {
				if (rec.firstMsg === null) rec.firstMsg = m;
				queueMicrotask(() => {
					if (m.type === 'skillData') { heldSkillData = m.skillData; return; }
					if (m.type === 'prepare') {
						const omitTable = (m.request as any).skillData == null;
						if (String(m.setupKey).includes('|full|')) {
							rec.sawFullPrepare = true;
							if (omitTable && heldSkillData == null) rec.fullPrepareWithoutTable++;
						}
						send({ type: 'prepared', id: m.id, ok: !omitTable || heldSkillData != null });
						return;
					}
					if (m.type === 'run') {
						const variant = Number(String(m.jobId).split('|')[0]);
						const records = (m.seeds as number[]).map((seed: number) => m.mode === 'full'
							? { seed, finishTimeRaw: variant ? 124 : 125, finishOrder: 3, startDelayTime: 0,
								t: [0, 1, 2], pos: [0, 500, 1000], speed: [10, 11, 11], hp: [100, 90, 80], skillEvents: [] }
							: { seed, finishTimeRaw: variant ? 124 : 125, finishOrder: 3, tail: null });
						send({ type: 'chunk', jobId: m.jobId, ok: true, records });
					}
				});
			},
			addEventListener: (type: string, cb: any) => { if (type === 'message') msgCbs.push(cb); },
			terminate: () => { /* scripted: nothing to tear down */ },
		};
	};
	const h = horseWithSkills(['100011']);
	const res = await runGlobalsimCompare(compareInput(h, h, {
		skillData: table, workerFactory: scriptedFactory, sampleCount: 4, threads: 1,
	}));
	const repWorkers = workers.filter(w => w.sawFullPrepare);
	t.ok(repWorkers.length > 0, 'representative-run workers were created');
	t.equal(res.globalsim.doneSeeds, 4, 'sampling pass completed through the scripted bridge');
	for (const w of workers) {
		t.equal(w.firstMsg?.type, 'skillData', 'every pool worker’s first message is the skill-table injection');
		t.equal(w.firstMsg?.skillData, table, 'and carries the exact injected table');
	}
	t.equal(repWorkers.reduce((s, w) => s + w.fullPrepareWithoutTable, 0), 0,
		'no full-mode prepare reached the engine without the table (legacy-table fallback)');
	t.ok(res.runData.minrun && res.runData.maxrun && res.runData.meanrun && res.runData.medianrun,
		'all four representative snapshots built (null = rep runs silently failed)');
	t.end();
});

// ── (g) streaming paints hand out independent results snapshots (scripted workers) ──

test('(g) each progress paint delivers an independent results snapshot (streaming histogram)', async t => {
	// Regression: results-pane buckets `results.results` in a useMemo keyed on
	// ARRAY IDENTITY (results-pane.tsx Histogram), and app-v2 stores each
	// partial straight into state. A paint that hands out the engine’s LIVE
	// margins array by reference therefore keeps the same identity across
	// paints while the array silently grows — the memo never invalidates and
	// the histogram freezes at whatever the first paint contained. (The
	// classic worker posted structured-cloned arrays per message, so identity
	// was fresh every time; that is the contract consumers were written to.)
	// Scripted workers hold back every third chunk past the 100 ms paint
	// throttle so later paints genuinely carry more margins than the first.
	let chunkSeq = 0;
	const scriptedFactory: WorkerFactory = (): WorkerLike => {
		const msgCbs: ((e: { data: any }) => void)[] = [];
		const send = (m: any) => queueMicrotask(() => { for (const cb of msgCbs) cb({ data: m }); });
		return {
			postMessage: (m: any) => queueMicrotask(() => {
				if (m.type === 'skillData') return;
				if (m.type === 'prepare') { send({ type: 'prepared', id: m.id, ok: true }); return; }
				if (m.type === 'run') {
					const variant = Number(String(m.jobId).split('|')[0]);
					const delay = (chunkSeq++ % 3) === 2 ? 220 : 0;
					const records = (m.seeds as number[]).map((seed: number) => ({
						seed, finishTimeRaw: variant ? 124 : 125, finishOrder: 3, tail: null,
					}));
					setTimeout(() => send({ type: 'chunk', jobId: m.jobId, ok: true, records }), delay);
				}
			}),
			addEventListener: (type: string, cb: any) => { if (type === 'message') msgCbs.push(cb); },
			terminate: () => { /* scripted: nothing to tear down */ },
		};
	};
	const h = horseWithSkills(['100011']);
	const snaps: { len: number; ref: number[] }[] = [];
	const res = await runGlobalsimCompare(compareInput(h, h, {
		skillData: { __fixture_table__: {} }, workerFactory: scriptedFactory, sampleCount: 60, threads: 1,
		onProgress: (p) => snaps.push({ len: p.results.length, ref: p.results }),
	}));
	t.equal(res.globalsim.doneSeeds, 60, 'all 60 seeds paired through the scripted bridge');
	t.ok(snaps.length >= 2, `progress streamed ${snaps.length} paints`);
	const first = snaps[0];
	const last = snaps[snaps.length - 1];
	t.ok(last.len > first.len, `later paints carry more margins (${first.len} → ${last.len})`);
	t.notEqual(first.ref, last.ref, 'paints hand out distinct arrays (identity invalidates the pane memo)');
	t.equal(first.ref.length, first.len, 'an early paint’s snapshot does not mutate after delivery');
	t.end();
});

// ── (h) every layout: each build's own places and skill activations ─────────

test('(h) own tallies: one per build, matching the placing histograms', async t => {
	const plain = horseWithSkills(['100011', '100031', '100051']);
	const boosted = horseWithSkills(['100011', '100031', '100051', '200011']);
	const res = await compare(plain, boosted, { sampleCount: 60 });
	const gs = res.globalsim;
	const [own1, own2] = gs.own;
	t.equal(own1.races, gs.doneSeeds, 'Uma 1 tally counts every paired race');
	t.equal(own2.races, gs.doneSeeds, 'Uma 2 tally counts every paired race');
	t.deepEqual(own1.placing, gs.placing1, "Uma 1's places match the placing histogram");
	t.deepEqual(own2.placing, gs.placing2, "Uma 2's places match the placing histogram");
	t.ok(own2.activated['200011'] > 0 && own2.activated['200011'] <= own2.races, 'Uma 2 activates the skill it has');
	t.equal(own1.activated['200011'], undefined, 'Uma 1 never activates a skill it lacks');
	t.deepEqual([...gs.skills[1]].sort(), ['100011', '100031', '100051', '200011'], "Uma 2's skill list is its build");
	t.end();
});

test('(k) reused browser workers: two compares and a chart match fresh workers', async t => {
	const hA = horseWithSkills(['100011', '100031', '100051']);
	const hB = horseWithSkills(['100011', '100031', '100051', '200011']);
	const makeBase = bridgeFactory();
	let made = 0;
	const reused = browserWorkerFactory(() => { made++; return makeBase(); });
	const compareFor = (factory: WorkerFactory, uma2: HorseState) => runGlobalsimCompare(compareInput(hA, uma2, {
		threads: 2, sampleCount: 8, fixedGate: 3, paired: true,
		workerFactory: factory, cpuFactory: factory,
	}));
	const chartFor = (factory: WorkerFactory) => runGlobalsimSkillChart({
		uma: hA, skills: ['200011'], courseId: COURSE, distance: DISTANCE,
		ground: GroundCondition.Good, weather: Weather.Sunny, season: Season.Spring, time: Time.Midday,
		knownSkillIds, skillData: mergedTable, courseIds, mobPreset, fixedGate: 3, paired: true,
		seedBase: BASE_SEED, sampleCount: 8, fastMode: true, threads: 2,
		workerFactory: factory, cpuFactory: factory,
	});
	const digit = (r: GlobalsimCompareResults) => {
		const g = { ...r.globalsim } as any;
		delete g.elapsedMs;
		return { results: r.results.slice().sort((a, b) => a - b), runData: r.runData, globalsim: g };
	};
	const warm1 = await compareFor(reused, hB);
	const created = made;
	t.ok(created > 0, 'the first compare created workers');
	const warm2 = await compareFor(reused, hA);
	t.equal(made, created, 'the second compare created no workers');
	const warmChart = await chartFor(reused);
	t.equal(made, created, 'the chart created no workers');
	t.deepEqual(digit(warm1), digit(await compareFor(bridgeFactory(), hB)), 'first compare matches fresh workers');
	t.deepEqual(digit(warm2), digit(await compareFor(bridgeFactory(), hA)), 'second compare matches fresh workers');
	t.deepEqual(warmChart, await chartFor(bridgeFactory()), 'chart rows match fresh workers');
	t.end();
});

// ── (i) field runner mapping from the built request, opt-in, and the seed cap ──

/** Field runners with distinct speeds, so a horse's runner is readable from the request. */
function distinctPreset(size: number): MobPreset {
	return {
		name: `distinct-${size}`,
		runners: Array.from({ length: size - 1 }, (_, i) => ({
			...JSON.parse(JSON.stringify(mobPreset.runners[i % mobPreset.runners.length])),
			speed: 1000 + i,
			skills: [],
		})),
	};
}

test('(i) fieldRunnerOfHorse reads the built request order at sizes 2, 9 and 18, both layouts, several gates', t => {
	const uma1 = baseHorse().set('speed', 900);
	const uma2 = baseHorse().set('speed', 910);
	for (const size of [2, 9, 18]) {
		const preset = distinctPreset(size);
		const gates = size === 2 ? [0, 1] : [0, 1, Math.floor(size / 2), size - 1];
		for (const layout of ['mob', 'h2h'] as const) {
			for (const gate of gates) {
				const input = compareInput(uma1, uma2, {
					mobPreset: preset, fieldLayout: layout, fixedGate: gate, fieldRecords: true,
				});
				const { jobs, errors } = buildCompareJobs(input, [101], 'compact');
				t.equal(errors.length, 0, `${layout} size ${size} gate ${gate}: no build errors`);
				for (const job of jobs) {
					const req = job.request as any;
					const variant = job.id.startsWith('0|') ? 0 : 1;
					const map = fieldRunnerOfHorse({ ...req, secondPlayerIndex: job.secondPlayerIndex });
					const label = `${layout} size ${size} gate ${gate} v${variant}`;
					t.equal(map.length, size, `${label}: one map entry per horse`);
					t.equal(map[req.playerHorseIndex], -1, `${label}: primary player is not a field runner`);
					if (layout === 'h2h') t.equal(map[job.secondPlayerIndex!], -1, `${label}: second player is not a field runner`);
					else t.equal(map.filter((x) => x === -1).length, 1, `${label}: mob layout has one player`);
					const expected = layout === 'mob' ? size - 1 : size - 2;
					t.deepEqual(map.filter((x) => x >= 0), Array.from({ length: expected }, (_, i) => i), `${label}: field runners in preset order`);
					if (layout === 'h2h') t.ok(!map.includes(size - 2), `${label}: last field runner sits out`);
					for (let h = 0; h < req.horses.length; h++) {
						if (map[h] >= 0) t.equal(req.horses[h].speed, 1000 + map[h], `${label}: horse ${h} is runner ${map[h] + 1}`);
					}
					t.equal(req.horses[req.playerHorseIndex].speed, variant === 0 ? 900 : 910, `${label}: primary is the tested uma`);
					if (layout === 'h2h') {
						t.equal(req.horses[job.secondPlayerIndex!].speed, variant === 0 ? 910 : 900, `${label}: second player is the other build`);
					}
					t.equal(req.fieldRecord, true, `${label}: compact opt-in reaches the request`);
				}
			}
		}
	}
	t.end();
});

test('(i2) field records are an explicit compact opt-in and part of the setupKey', t => {
	const input = compareInput(baseHorse(), baseHorse(), { fixedGate: 3 });
	const seeds = [111, 222];
	for (const layout of ['mob', 'h2h'] as const) {
		const plainCompact = buildCompareJobs({ ...input, fieldLayout: layout }, seeds, 'compact');
		const fieldCompact = buildCompareJobs({ ...input, fieldLayout: layout, fieldRecords: true }, seeds, 'compact');
		const plainFull = buildCompareJobs({ ...input, fieldLayout: layout }, seeds, 'full');
		const fieldFull = buildCompareJobs({ ...input, fieldLayout: layout, fieldRecords: true }, seeds, 'full');
		t.equal(fieldCompact.errors.length, 0, `${layout}: field build has no errors`);
		t.ok(plainCompact.jobs.every((j) => !('fieldRecord' in (j.request as any))), `${layout}: default compact asks no field records`);
		t.ok(fieldCompact.jobs.every((j) => (j.request as any).fieldRecord === true), `${layout}: opt-in compact asks for field records`);
		t.ok(fieldCompact.jobs.every((j) => j.setupKey.includes('|field')), `${layout}: field setupKey carries the flag`);
		t.ok(plainCompact.jobs.every((j) => !j.setupKey.includes('|field')), `${layout}: plain setupKey has no field flag`);
		const plainKeys = new Set(plainCompact.jobs.map((j) => j.setupKey));
		t.ok(fieldCompact.jobs.every((j) => !plainKeys.has(j.setupKey)), `${layout}: no setupKey is shared between field and plain jobs`);
		t.ok(plainFull.jobs.every((j) => !('fieldRecord' in (j.request as any))), `${layout}: full asks no field records`);
		t.ok(fieldFull.jobs.every((j) => !('fieldRecord' in (j.request as any))), `${layout}: full ignores the opt-in`);
		t.deepEqual(fieldFull.jobs.map((j) => j.setupKey), plainFull.jobs.map((j) => j.setupKey), `${layout}: full keys are unchanged`);
	}
	t.end();
});

test('(i3) fieldRecordPlan caps at 20,000 seeds and buildCompareSamplingJobs splits by seed position', t => {
	t.deepEqual(fieldRecordPlan({ fieldRecords: false }, 25000), { count: 0, limit: null }, 'no opt-in: no field seeds');
	t.deepEqual(fieldRecordPlan({ fieldRecords: true }, 25000),
		{ count: FIELD_RECORD_SEED_LIMIT, limit: FIELD_RECORD_SEED_LIMIT }, 'over the cap nothing beyond the constant asks for field records');
	t.deepEqual(fieldRecordPlan({ fieldRecords: true }, 12000), { count: 12000, limit: null }, 'below the cap nothing is cut');

	const seeds = globalsimSeedList(BASE_SEED, 5);
	const input = compareInput(baseHorse(), baseHorse(), { fixedGate: 3 });
	const built = buildCompareSamplingJobs(input, seeds, 2);
	t.equal(built.errors.length, 0, 'split build has no errors');
	const fieldJobs = built.jobs.filter((j) => (j.request as any).fieldRecord === true);
	const plainJobs = built.jobs.filter((j) => !(j.request as any).fieldRecord);
	t.ok(fieldJobs.length > 0 && plainJobs.length > 0, 'both kinds of job are built');
	t.ok(fieldJobs.every((j) => j.seeds.every((s) => seeds.slice(0, 2).includes(s))), 'field jobs carry only the leading seeds by list position');
	t.ok(plainJobs.every((j) => j.seeds.every((s) => seeds.slice(2).includes(s))), 'plain jobs carry the rest');
	t.equal(new Set(built.jobs.map((j) => j.id)).size, built.jobs.length, 'job ids stay unique across the split');
	for (const variant of [0, 1]) {
		const all = built.jobs.filter((j) => j.id.startsWith(`${variant}|`)).flatMap((j) => j.seeds);
		t.deepEqual(all.slice().sort((a, b) => a - b), seeds.slice().sort((a, b) => a - b), `variant ${variant} covers every seed once`);
	}
	t.end();
});

// ── (j) field tallies in the real engine ────────────────────────────────────

test('(j) mob layout field tallies: both races counted per runner, sums agree with own', async t => {
	t.timeoutAfter(300000);
	const plain = horseWithSkills(['100011', '100031', '100051']);
	const boosted = horseWithSkills(['100011', '100031', '100051', '200011']);
	const res = await compare(plain, boosted, { sampleCount: 40, fieldRecords: true });
	const gs = res.globalsim;
	t.equal(gs.field.length, 8, 'one tally per field runner');
	t.equal(gs.fieldSeeds, gs.doneSeeds, 'every paired seed counted its field');
	t.equal(gs.fieldSeedLimit, null, 'no seed cap on this run');
	for (let i = 0; i < gs.field.length; i++) {
		const tally = gs.field[i];
		t.equal(tally.races, 2 * gs.doneSeeds, `runner ${i + 1}: two races per paired seed`);
		t.equal(tally.placing.reduce((a, b) => a + b, 0), tally.races, `runner ${i + 1}: placings sum to its races`);
		t.ok(Object.values(tally.activated).some((n) => n > 0), `runner ${i + 1}: skills were recorded`);
	}
	for (let k = 0; k < 9; k++) {
		const total = gs.own[0].placing[k] + gs.own[1].placing[k] + gs.field.reduce((n, tally) => n + tally.placing[k], 0);
		t.equal(total, 2 * gs.doneSeeds, `place ${k + 1}: tested umas and field runners fill both races`);
	}
	const withoutField = await compare(plain, boosted, { sampleCount: 40 });
	t.deepEqual(withoutField.results, res.results, 'margins identical with field records on and off');
	t.deepEqual(withoutField.globalsim.own, gs.own, 'own tallies identical with field records on and off');
	t.equal(withoutField.globalsim.field.length, 0, 'no opt-in leaves the field empty');
	t.equal(withoutField.globalsim.fieldSeeds, 0, 'no opt-in counts no field seeds');
	t.equal(withoutField.globalsim.fieldSeedLimit, null, 'no opt-in has no seed cap');
	t.end();
});

test('(j2) field tallies are snapshots in progress paints, skip failed pairs, and survive Stop', async t => {
	t.timeoutAfter(120000);
	const h = horseWithSkills(['100011', '100031']);
	const size = 9;
	const seeds = globalsimSeedList(BASE_SEED, 8);
	const fieldFactory = (failSeed: number | null, delayMs: number): WorkerFactory => () => {
		const msgCbs: ((e: { data: any }) => void)[] = [];
		const byKey = new Map<string, { request: any; secondPlayerIndex?: number }>();
		return {
			postMessage: (m: any) => {
				if (m.type === 'skillData') return;
				if (m.type === 'prepare') {
					byKey.set(m.setupKey, { request: m.request, secondPlayerIndex: m.secondPlayerIndex });
					queueMicrotask(() => { for (const cb of msgCbs) cb({ data: { type: 'prepared', id: m.id, ok: true } }); });
					return;
				}
				if (m.type !== 'run') return;
				const prep = byKey.get(m.setupKey);
				const pi = prep?.request?.playerHorseIndex as number;
				const variant = String(m.jobId).startsWith('1|') ? 1 : 0;
				const records = (m.seeds as number[]).map((seed: number) => {
					if (variant === 1 && seed === failSeed) return { seed, error: 'scripted failure' };
					const order = Array.from({ length: size }, (_, horse) => (horse + (seed >>> 0) + variant * 3) % size);
					return {
						seed,
						finishTimeRaw: 100 + order[pi] * 0.1 + variant * 0.05,
						finishOrder: order[pi],
						hpEmptyOnRace: false,
						tail: null,
						field: order.map((finishOrder, horse) => ({
							finishOrder,
							skillActivations: horse === pi ? {} : { fieldSkill: 1 },
						})),
					};
				});
				// Different job ids from the two variants land together so a seed pairs.
				setTimeout(() => { for (const cb of msgCbs) cb({ data: { type: 'chunk', jobId: m.jobId, mode: m.mode, ok: true, records } }); }, delayMs);
			},
			addEventListener: (type: string, cb: any) => { if (type === 'message') msgCbs.push(cb); },
			terminate: () => { /* scripted: nothing to tear down */ },
		};
	};

	const partials: GlobalsimCompareResults[] = [];
	const firstFieldRefs: any[] = [];
	const failed = seeds[2];
	const res = await runGlobalsimCompare(compareInput(h, h, {
		skillData: { __fixture_table__: {} }, workerFactory: fieldFactory(failed, 120), sampleCount: seeds.length,
		threads: 1, fieldRecords: true, chunkSize: 2,
		onProgress: (p) => {
			partials.push(p);
			if (firstFieldRefs.length === 0 && p.globalsim.field.length > 0) {
				firstFieldRefs.push(JSON.stringify(p.globalsim.field));
				firstFieldRefs.push(p.globalsim.field);
				firstFieldRefs.push(p.globalsim.field[0]);
			}
		},
	}));
	const gs = res.globalsim;
	t.equal(gs.doneSeeds, seeds.length - 1, 'the failed pair is left out');
	t.equal(gs.fieldSeeds, gs.doneSeeds, 'field counts only paired seeds');
	for (const tally of gs.field) {
		t.equal(tally.races, 2 * gs.doneSeeds, 'both races of every paired seed counted');
		t.equal(tally.activated.fieldSkill, tally.races, 'field skill activation counted in every race');
	}
	t.ok(partials.length >= 2, `progress streamed ${partials.length} paints`);
	const first = partials[0];
	t.ok(first.globalsim.field.length === 8, 'early paint already carries the field tallies');
	t.equal(JSON.stringify(firstFieldRefs[1]), firstFieldRefs[0], 'an earlier field snapshot does not change after later paints');
	t.equal(JSON.stringify(firstFieldRefs[2]), JSON.stringify(JSON.parse(firstFieldRefs[0])[0]), 'earlier runner tally is a snapshot too');
	t.notEqual(gs.field, first.globalsim.field, 'the final result has its own field array');

	// Stop midway: the last streamed paint keeps what was counted.
	const controller = new AbortController();
	const stopped: GlobalsimCompareResults[] = [];
	let aborted = false;
	try {
		await runGlobalsimCompare(compareInput(h, h, {
			skillData: { __fixture_table__: {} }, workerFactory: fieldFactory(null, 15), sampleCount: 40,
			threads: 1, fieldRecords: true, chunkSize: 2, signal: controller.signal,
			onProgress: (p) => {
				stopped.push(p);
				if (!aborted && p.results.length >= 2) { aborted = true; controller.abort(); }
			},
		}));
		t.fail('the stopped run should reject');
	} catch (e) {
		t.equal((e as any)?.name, 'AbortError', 'Stop rejects with AbortError');
	}
	const last = stopped[stopped.length - 1];
	t.ok(last && last.results.length > 0 && last.results.length < 40, `Stop keeps a partial result (${last?.results.length} seeds)`);
	t.equal(last.globalsim.fieldSeeds, last.globalsim.doneSeeds, 'partial field seeds match its paired seeds');
	for (const tally of last.globalsim.field) {
		t.equal(tally.races, 2 * last.globalsim.doneSeeds, 'partial runner races match the partial paired seeds');
	}
	t.end();
});

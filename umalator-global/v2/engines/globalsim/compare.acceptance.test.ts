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
import { parseMobPresets } from './mobs';
import type { WorkerFactory, WorkerLike } from './pool';
import { createGlobalsimWorkerCore, WasmApi } from './workerCore';
import { runGlobalsimCompare, buildCompareJobs, GlobalsimCompareInput, GlobalsimCompareResults } from './compare';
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
	t.equal(gs.team, undefined, 'no team block outside team mode');
	t.end();
});

// ── (i) team layout (3v3v3): team ids in the requests, team wins counted ─────

const ROW_TEAMS = [0, 0, 1, 1, 1, 2, 2, 2];

test('(i) team layout: every runner carries its team, records carry the field', t => {
	const h = horseWithSkills(['100011', '100031', '100051']);
	const built = buildCompareJobs(compareInput(h, h, { fieldLayout: 'team', teams: ROW_TEAMS, fixedGate: 4 }), [BASE_SEED], 'compact');
	t.equal(built.errors.length, 0, 'jobs build');
	const req = built.jobs[0].request as any;
	t.equal(req.fieldRecord, true, 'the request asks for field records');
	const ids = req.horses.map((x: any) => x.teamId).sort();
	t.deepEqual(ids, [1, 1, 1, 2, 2, 2, 3, 3, 3], 'three teams of three');
	t.equal(req.horses[req.playerHorseIndex].teamId, 1, 'the tested uma is on team 1');
	const slotOf = (built.jobs[0] as any).slotOf as number[];
	t.deepEqual([...slotOf].sort(), [0, 1, 2, 3, 4, 5, 6, 7, 8], 'every slot appears once');
	t.equal(slotOf[req.playerHorseIndex], 0, 'the player is slot 0');
	t.ok(req.horses.every((x: any, hi: number) => hi === req.playerHorseIndex || x.teamId === ROW_TEAMS[slotOf[hi] - 1] + 1), "each runner's teamId is its slot's team");
	const bad = buildCompareJobs(compareInput(h, h, { fieldLayout: 'team' }), [BASE_SEED], 'compact');
	t.ok(bad.errors.length > 0, 'team layout without teams is refused');
	t.end();
});

test('(j) team layout run: team wins and every runner tallied', async t => {
	const h = horseWithSkills(['100011', '100031', '100051']);
	const res = await compare(h, h, { fieldLayout: 'team', teams: ROW_TEAMS, sampleCount: 60 } as any);
	const gs = res.globalsim;
	t.ok(gs.team, 'team block present');
	const [a, b] = gs.team!.tallies;
	t.equal(a.races, gs.doneSeeds, "Uma 1's field tally counts every paired race");
	t.equal(a.teamWins.reduce((x, y) => x + y, 0), a.races, 'exactly one team wins each race');
	t.ok(a.runners.every(r => r.races === a.races && r.placing.reduce((x, y) => x + y, 0) === a.races), 'every runner has one place per race');
	for (let k = 0; k < 9; k++) t.equal(a.runners.reduce((n, r) => n + r.placing[k], 0), a.races, `place ${k + 1} taken once per race`);
	t.deepEqual(a.runners[0].placing, gs.own[0].placing, "slot 0 is Uma 1's own record");
	t.deepEqual(a, b, 'identical builds: identical field tallies');
	t.deepEqual(gs.team!.teamOfSlot, [0, ...ROW_TEAMS], 'team of each slot');
	t.equal(gs.team!.runnerSkills.length, 8, 'skill lists for the 8 field runners');
	t.ok(a.runners.slice(1).some(r => Object.keys(r.activated).length > 0), 'field runners activate skills');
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

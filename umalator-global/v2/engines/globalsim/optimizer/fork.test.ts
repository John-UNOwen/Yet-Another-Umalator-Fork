/**
 * Q3 stage 2 wiring tests: the fork grouping and charge arithmetic, then two
 * end-to-end evaluator batches on the real wasm worker core. The integration
 * cases check that a forked batch lands the same cache values as an ordinary
 * one, that the incumbent's own slot is covered by the fork reply, and that a
 * seed-level refusal falls back to the ordinary gated races.
 *
 * Run: npm run test:optimizer (this file is in the chain).
 */

(globalThis as any).CC_GLOBAL = true;

import test from 'tape';
import fs from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';

import { HorseState, SkillSet } from '../../../../../components/HorseDefTypes';
import { GroundCondition, Season, Time, Weather } from '../../../../../uma-skill-tools/RaceParameters';
import { parseMobPresets } from '../mobs';
import { createGlobalsimWorkerCore, WasmApi } from '../workerCore';
import { WorkerFactory } from '../pool';
import { calculateSkillCost, isPurpleSkill, skillGroups } from '../../../skill-chart-utils';
import { createEvaluator } from './evaluator';
import { NS_SEARCH } from './cache';
import { buildSpace, simIdentity } from './space';
import { ScenarioSpec } from './types';
import { FORK_MIN_GROUP, forkChargeOf, ghostOrderOf, planEnsureForks } from './fork';
import { effortConfig, STANDARD_COUNT } from './config';
import type { EffortConfig } from './config';

const repoRoot = path.resolve(__dirname, '../../../../../');
const pkgDir = path.join(repoRoot, 'globalsim-wasm', 'pkg');
const geomDir = path.join(repoRoot, 'vendor', 'GlobalSim', 'data', 'course_geometry');
const courseIds: string[] = Object.keys(require(path.join(repoRoot, 'vendor/GlobalSim/data/course_data.json')));
const mobPreset = parseMobPresets(require('../mob-presets.json')).presets['default'];
const mergedTable = require(path.join(repoRoot, 'globalsim/skills.json'));
const knownSkillIds = new Set<string>(Object.keys(mergedTable));

const COURSE = '10504';
const DISTANCE = 2000;
const BASE_SEED = 20261115;
const GATE = 3;
const SEEDS = 3;

let instances = 0;
async function loadPkgFresh(): Promise<WasmApi> {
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

function coreFactory(): { factory: WorkerFactory; refuseFork: { on: boolean } } {
	const refuseFork = { on: false };
	const factory: WorkerFactory = () => {
		let closed = false;
		const listeners: Array<(e: { data: any }) => void> = [];
		const core = createGlobalsimWorkerCore({
			postMessage: (m: any) => queueMicrotask(() => { if (!closed) for (const cb of listeners) cb({ data: m }); }),
			loadWasm: loadPkgFresh,
			fetchText: (url: string) => fs.promises.readFile(path.join(geomDir, path.basename(url)), 'utf8'),
		});
		return {
			postMessage: (m: any) => {
				if (refuseFork.on && m && m.type === 'run' && m.fork) {
					queueMicrotask(() => {
						if (closed) return;
						for (const cb of listeners) cb({ data: { type: 'chunk', jobId: m.jobId, mode: m.mode, ok: true, records: [{ seed: m.fork.seed, forkFallback: 'test refusal' }] } });
					});
					return;
				}
				queueMicrotask(() => { if (!closed) core.onMessage(m); });
			},
			addEventListener: (type: string, cb: any) => { if (type === 'message') listeners.push(cb); },
			terminate: () => { closed = true; },
		};
	};
	return { factory, refuseFork };
}

function baseHorse(): HorseState {
	return new HorseState({
		speed: 1000, stamina: 1000, power: 900, guts: 800, wisdom: 900,
		strategy: 'Senkou', distanceAptitude: 'A', surfaceAptitude: 'A', strategyAptitude: 'A', mood: 2,
	}).set('skills', SkillSet([]));
}

/** Cheapest covered tier of each group, enough for a group of six. */
function pickCandidates(count: number): string[] {
	const out: string[] = [];
	const groups = new Set<string>();
	for (const [gid, ids] of skillGroups) {
		if (out.length >= count) break;
		if (groups.has(gid)) continue;
		for (const id of ids) {
			if (isPurpleSkill(id)) continue;
			if (ids[0] !== id) continue;
			if (!knownSkillIds.has(id)) continue;
			if (calculateSkillCost(id, new Map(), new Map()) <= 0) continue;
			out.push(id);
			groups.add(gid);
			break;
		}
	}
	return out;
}

// ── pure planning and accounting ────────────────────────────────────────────

const ref = (id: string) => ({ id, selection: [id] });

test('planEnsureForks: groups by incumbent and seed, covers the incumbent slot', t => {
	const inc = ref('inc');
	const seed = (position: number) => 1000 + position;
	const units = [inc, ref('a'), ref('b'), ref('c'), ref('d'), ref('e')].map((b, i) => ({
		key: `s\u00010\u0001${b.id}`, ns: 's', scenarioIdx: 0, buildId: b.id,
		incumbent: b.id === 'inc' ? inc : inc,
		pending: [{ position: 0, seed: seed(0) }, { position: 1, seed: seed(1) }],
	}));
	// Seed 0 has five variants, seed 1 only three.
	for (const u of units) if (u.buildId === 'd' || u.buildId === 'e') u.pending = u.pending.filter(p => p.position === 0);
	const plan = planEnsureForks(units);
	t.equal(plan.groups.length, 1, 'one seed clears the gate');
	t.deepEqual(plan.groups[0].variantIds, ['a', 'b', 'c', 'd', 'e'], 'variants sorted');
	t.equal(plan.groups[0].position, 0, 'group carries its seed position');
	t.deepEqual(plan.coveredIncumbents.map(c => c.position), [0], 'the incumbent slot on the forked seed is covered');
	const plain = new Map(plan.plain.map(p => [p.key, p.pending.map(x => x.position)]));
	t.deepEqual(plain.get('s\u00010\u0001a'), [1], 'the other seed stays plain');
	t.deepEqual(plain.get('s\u00010\u0001inc'), [1], 'the incumbent is still raced on the plain seed');
	t.end();
});

test('planEnsureForks: mixed incumbents never merge, allow() keeps a seed plain', t => {
	const units = [
		...['a', 'b', 'c', 'd'].map(id => ({ key: `s\u00010\u0001${id}`, ns: 's', scenarioIdx: 0, buildId: id, incumbent: ref('x'), pending: [{ position: 0, seed: 7 }] })),
		...['e', 'f', 'g', 'h'].map(id => ({ key: `s\u00010\u0001${id}`, ns: 's', scenarioIdx: 0, buildId: id, incumbent: ref('y'), pending: [{ position: 0, seed: 7 }] })),
	];
	const plan = planEnsureForks(units);
	t.equal(plan.groups.length, 2, 'one group per incumbent');
	t.equal(plan.groups[0].variantIds.length + plan.groups[1].variantIds.length, 8, 'no variant crosses incumbents');
	const blocked = planEnsureForks(units, FORK_MIN_GROUP, (_ns, _si, incId, seed) => incId !== 'x' || seed !== 7);
	t.equal(blocked.groups.length, 1, 'a refused incumbent seed is not planned');
	t.equal(blocked.groups[0].incumbent.id, 'y', 'the other group still forms');
	t.ok(blocked.plain.find(p => p.key === 's\u00010\u0001a')!.pending.length === 1, 'refused slots return to the ordinary path');
	t.end();
});

test('forkChargeOf reads the reply and derives the K+2 charge when absent', t => {
	const all = forkChargeOf({ races: 7, variants: [{}, {}, {}, {}, {}] });
	t.deepEqual(all, { variants: 5, forked: 5, copied: 0, fallback: 0, races: 7 }, 'K+2 from the reply');
	const mixed = forkChargeOf({ variants: [{ copied: true }, { fallback: 'changes at tick 0', races: 1 }, {}] });
	t.deepEqual(mixed, { variants: 3, forked: 1, copied: 1, fallback: 1, races: 4 }, 'derived charge without a races key');
	t.end();
});

test('ghostOrderOf clamps to the incumbent wire list', t => {
	t.equal(ghostOrderOf(['1', '2', '3'], '2', 3), 1, 'canonical index');
	t.equal(ghostOrderOf(['1', '2', '3'], '9', 3), 3, 'past the end clamps to the list length');
	t.equal(ghostOrderOf(['1', '2', '3'], '1', 3), 0, 'first');
	t.end();
});

// ── end to end on the real worker core ──────────────────────────────────────

const candidates = pickCandidates(6);
if (candidates.length < 6) throw new Error(`expected 6+ candidates, got ${candidates.length}`);
const space = buildSpace({ purchasable: candidates, ownedByGroup: new Map(), fixedIds: [], hints: new Map(), budget: 5000 });
const conds: any = {
	courseId: COURSE, distance: DISTANCE,
	ground: GroundCondition.Good, weather: Weather.Sunny, season: Season.Spring, time: Time.Midday,
	knownSkillIds, courseIds, mobPreset, skillData: mergedTable, fixedGate: GATE,
};
const scenarios: ScenarioSpec[] = [{ id: '0', label: 'test', conds, mobPreset }];
const horse = baseHorse();
const incumbent = { id: simIdentity(space, []), selection: [] as string[] };
const adds = candidates.map(id => ({ id: simIdentity(space, [id]), selection: [id] }));
const positions = Array.from({ length: SEEDS }, (_, i) => i);
const reqs = [incumbent, ...adds].map(b => ({ ns: NS_SEARCH, scenarioIdx: 0, build: b, positions, incumbent }));
const apply = async (forkOn: boolean | undefined, effort: EffortConfig) => {
	(globalThis as any).OPT_FORK = forkOn;
	const { factory } = coreFactory();
	const ev = createEvaluator({
		workerFactory: factory, threads: 2, space, baseHorse: horse, scenarios, baseSeed: BASE_SEED,
		skillData: mergedTable, paired: true, effort,
	});
	await ev.ensure(reqs);
	const slots = new Map<string, any>([[incumbent.id, ev.slots(NS_SEARCH, 0, incumbent.id)], ...adds.map(b => [b.id, ev.slots(NS_SEARCH, 0, b.id)] as [string, any])]);
	const out = { ev, slots, races: ev.racesRun(), stats: ev.forkStats() };
	return out;
};

test('a forked batch lands the same cache values as the ordinary path', async t => {
	const off = await apply(false, STANDARD_COUNT);
	t.equal(off.stats.groups, 0, 'fork off plans no group');
	const on = await apply(undefined, STANDARD_COUNT);
	try {
		t.equal(on.stats.groups, SEEDS, `every seed forked from the count effort (${on.stats.groups})`);
		t.equal(on.stats.variants, SEEDS * adds.length, 'every variant answered once');
		t.equal(on.stats.forked + on.stats.copied + on.stats.fallback, on.stats.variants, 'variant outcomes partition');
		t.ok(on.stats.chargedRaces >= SEEDS * 2, 'the charge counts the incumbent and prefix passes');
		for (const b of [incumbent, ...adds]) {
			t.deepEqual(on.slots.get(b.id), off.slots.get(b.id), `${b.selection.length ? b.selection[0] : 'incumbent'} slots identical`);
		}
		t.equal(on.races, off.races, 'count mode sees the same number of evaluations');
		t.ok(off.races === (adds.length + 1) * SEEDS, `one evaluation per (build, seed) (${off.races})`);
	} finally {
		(globalThis as any).OPT_FORK = undefined;
		off.ev.dispose();
		on.ev.dispose();
	}
	t.end();
});

test('a timed effort on its clock keeps the fork off', async t => {
	// Custom runs on a clock and has no count counterpart, so it never opens the gate.
	const custom = effortConfig('custom');
	const off = await apply(false, custom);
	const timed = await apply(undefined, custom);
	try {
		t.equal(timed.stats.groups, 0, 'a timed effort plans no group');
		t.equal(timed.stats.variants, 0, 'and no variant');
		t.equal(timed.races, off.races, 'the ordinary evaluation count');
		for (const b of [incumbent, ...adds]) {
			t.deepEqual(timed.slots.get(b.id), off.slots.get(b.id), `${b.selection.length ? b.selection[0] : 'incumbent'} slots identical`);
		}
	} finally {
		(globalThis as any).OPT_FORK = undefined;
		off.ev.dispose();
		timed.ev.dispose();
	}
	t.end();
});

test('a seed-level fork refusal falls back to the ordinary gated races', async t => {
	const off = await apply(false, STANDARD_COUNT);
	(globalThis as any).OPT_FORK = undefined;
	const { factory, refuseFork } = coreFactory();
	refuseFork.on = true;
	const ev = createEvaluator({
		workerFactory: factory, threads: 2, space, baseHorse: horse, scenarios, baseSeed: BASE_SEED,
		skillData: mergedTable, paired: true, effort: STANDARD_COUNT,
	});
	try {
		await ev.ensure(reqs);
		const stats = ev.forkStats();
		t.equal(stats.fallbackSeeds, SEEDS, 'every refused seed retried');
		t.equal(stats.groups, 0, 'a refusal charges no fork group');
		t.equal(ev.racesRun(), off.races, 'the retry fills the same evaluations');
		for (const b of [incumbent, ...adds]) {
			t.deepEqual(ev.slots(NS_SEARCH, 0, b.id), off.slots.get(b.id), `${b.selection.length ? b.selection[0] : 'incumbent'} slots identical after fallback`);
		}
	} finally {
		(globalThis as any).OPT_FORK = undefined;
		refuseFork.on = false;
		ev.dispose();
		off.ev.dispose();
	}
	t.end();
});

test('the count preset still counts evaluations, not the engine charge', t => {
	t.equal(STANDARD_COUNT.raceBudget, 276_000, 'unchanged budget');
	t.ok(FORK_MIN_GROUP === 4, 'the measured gate');
	t.end();
});

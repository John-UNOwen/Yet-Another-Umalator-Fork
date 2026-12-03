/**
 * The device branch's deadline behaviour (§G1, review findings 5 to 7) and the
 * Stage G device split (GPU-3).
 *
 * A branch batch can be capped or skipped when the time left cannot pay for it.
 * That must close the ladder rather than look like a completed round, and a
 * branch that never answers must not hold the run past restartsEnd. The tests
 * drive the real runOptimizer with a synthetic evaluator whose foreground
 * ensure is instant and whose background ensure never settles. The Stage G
 * tests use a count-mode run, where the same evaluator answers both lanes, so
 * the split must leave the result byte-identical.
 */

// HorseDefTypes reads the build-time define at module scope (via evaluator →
// chart.ts). ts-node has no bundler. Put this before any import, because TS
// compiles imports to requires in source order.
(globalThis as any).CC_GLOBAL = true;

import test from 'tape';
import { banditVsIncumbent, raceWave } from './bandit';
import { CLIMB_TARGET_SEEDS, EffortConfig } from './config';
import { BuildRefLite, EnsureReq, objectiveOf, pairedOf, SearchEvaluator, statsOf } from './evaluator';
import { NS_SEARCH, NS_VERIFY } from './cache';
import { createController, runOptimizer, splitStageG } from './search';
import { BuildSpace, OptOption, simIdentity } from './space';
import { OptimizerProgress, SeedSlot, SeedValue } from './types';

function gauss(i: number): number {
	let h = i | 0;
	h = Math.imul(h ^ (h >>> 16), 0x45d9f3b);
	h = Math.imul(h ^ (h >>> 13), 0x45d9f3b);
	h ^= h >>> 16;
	const u1 = ((h >>> 0) + 0.5) / 4294967296;
	h = Math.imul(h ^ 0x9e3779b9, 0x85ebca6b);
	const u2 = ((h >>> 0) + 0.5) / 4294967296;
	return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

// A small space: six independent options, each its own group, budget for all of
// them. The value of a build is the sum of its options' values.
const OPTION_VALUES: Record<string, number> = { a: 2.0, b: 1.6, c: 1.2, d: 0.7, e: 0.3, f: -0.4 };
function makeSpace(): BuildSpace {
	const options: OptOption[] = Object.keys(OPTION_VALUES).map(id => ({ id, groupId: 'g' + id, cost: 100, tierIndex: 0, forced: false }));
	return {
		ownedByGroup: new Map(), fixedIds: [], forcedCost: 0, options,
		byId: new Map(options.map(o => [o.id, o] as const)),
		groups: new Map(options.map(o => [o.groupId, [o]] as const)),
		budget: 350, warnings: [],
	};
}
const muOf = (selection: string[]) => selection.reduce((a, id) => a + (OPTION_VALUES[id] ?? 0), 0);

/** Instant foreground, a background route that never answers. */
class BranchEval implements SearchEvaluator {
	private table = new Map<string, SeedSlot[]>();
	races = 0;
	bgCalls = 0;
	aborts = 0;
	pins: string[][] = [];
	constructor(private deadline: number) { }

	seeds(_ns: string, _si: number, n: number): number[] { return Array.from({ length: n }, (_, i) => i); }

	async ensure(reqs: EnsureReq[]) {
		for (const r of reqs) {
			const key = `${r.ns}|${r.build.id}`;
			let arr = this.table.get(key);
			if (!arr) { arr = []; this.table.set(key, arr); }
			const mu = muOf(r.build.selection);
			for (const p of r.positions) {
				if (arr[p] === undefined) {
					arr[p] = { lead: mu + 0.2 * gauss(p * 11), win: 0, top3: 0, placing: 5, hpEmpty: 0, rushed: 0 };
					this.races++;
				}
			}
		}
		return { jobErrors: [] };
	}

	ensureBackground(_reqs: EnsureReq[]): Promise<{ jobErrors: Array<{ jobId: string; error: string }> }> {
		this.bgCalls++;
		return new Promise(() => { /* the device never answers */ });
	}
	abortBackground(): void { this.aborts++; }
	backgroundWarm(): boolean { return true; }
	slots(ns: string, _si: number, id: string): SeedSlot[] { return this.table.get(`${ns}|${id}`) ?? []; }
	racesRun(_route?: 'foreground' | 'background'): number { return this.races; }
	stats(ns: string, _si: number, b: BuildRefLite) { const arr = this.slots(ns, 0, b.id); return arr.some(s => s != null) ? statsOf(arr) : null; }
	paired(ns: string, _si: number, a: BuildRefLite, b: BuildRefLite, pick: (v: SeedValue) => number | null) {
		return pairedOf(this.slots(ns, 0, a.id), this.slots(ns, 0, b.id), pick);
	}
	objective(ns: string, _si: number, b: BuildRefLite, o: Parameters<SearchEvaluator['objective']>[3], vs?: BuildRefLite) {
		const st = this.stats(ns, 0, b);
		if (!st) return null;
		const gain = o === 'gainVsCurrent' && vs ? this.paired(ns, 0, b, vs, v => v.lead) : null;
		return objectiveOf(st, o, gain);
	}
	pinBuilds(_ns: string, _si: number, ids: readonly string[]): void { this.pins.push([...ids]); }
	dispose(): void { this.table.clear(); }
}

/** Every ensure reports a capped batch, so the ladder stops at its first rung. */
class TruncatedEval implements SearchEvaluator {
	private table = new Map<string, SeedSlot[]>();
	races = 0;
	seeds(_ns: string, _si: number, n: number): number[] { return Array.from({ length: n }, (_, i) => i); }
	async ensure(reqs: EnsureReq[]) {
		for (const r of reqs) {
			const key = `${r.ns}|${r.build.id}`;
			let arr = this.table.get(key);
			if (!arr) { arr = []; this.table.set(key, arr); }
			const mu = muOf(r.build.selection);
			for (const p of r.positions) if (arr[p] === undefined) { arr[p] = { lead: mu + 0.2 * gauss(p * 11), win: 0, top3: 0, placing: 5, hpEmpty: 0, rushed: 0 }; this.races++; }
		}
		return { jobErrors: [], truncated: true };
	}
	slots(ns: string, _si: number, id: string): SeedSlot[] { return this.table.get(`${ns}|${id}`) ?? []; }
	racesRun(): number { return this.races; }
	stats(ns: string, _si: number, b: BuildRefLite) { const arr = this.slots(ns, 0, b.id); return arr.some(s => s != null) ? statsOf(arr) : null; }
	paired(ns: string, _si: number, a: BuildRefLite, b: BuildRefLite, pick: (v: SeedValue) => number | null) {
		return pairedOf(this.slots(ns, 0, a.id), this.slots(ns, 0, b.id), pick);
	}
	objective(ns: string, _si: number, b: BuildRefLite, o: Parameters<SearchEvaluator['objective']>[3], vs?: BuildRefLite) {
		const st = this.stats(ns, 0, b);
		if (!st) return null;
		const gain = o === 'gainVsCurrent' && vs ? this.paired(ns, 0, b, vs, v => v.lead) : null;
		return objectiveOf(st, o, gain);
	}
	dispose(): void { this.table.clear(); }
}

const BUDGET_MS = 1200;
const CFG: EffortConfig = {
	preset: 'quick',
	deltaMinL: 0.05, restarts: 3, dMaxIters: 1, kicks: 0, climbRaces: 2000,
	gSeedsMin: 100, gSeedsCap: 200, batchCap: 200, surrogate: false, timeBudgetMs: BUDGET_MS,
	concurrentRestarts: true,
	screenRound1Seeds: 10, screenRound2Seeds: 20, screenFilterMaxL: 0.5, screenFilterSpreadL: 0.5,
	noiseSeeds: 20, noiseVariants: 2,
};

test('branch: a background route that never answers does not hold the run past restartsEnd', async t => {
	const space = makeSpace();
	const ev = new BranchEval(0);
	const ctrl = createController();
	const t0 = Date.now();
	const res = await runOptimizer(ev, { space, scenarioIdx: 0, objective: 'meanLead', aggregation: 'mean', effort: CFG, bookStarts: [['d'], ['d', 'e']] }, ctrl,
		(_p: OptimizerProgress) => undefined);
	const wall = Date.now() - t0;
	// CLIMB_POLISH_SHARE keeps the last quarter for the polish, so the branch's
	// deadline is three quarters of the budget. A second of slack covers the
	// truncated batch unwinding and Stage G.
	const restartsEnd = BUDGET_MS * 0.75;
	t.ok(wall <= restartsEnd + 1500, `run ended in ${wall} ms, within restartsEnd (${restartsEnd}) plus 1500 ms`);
	t.ok(ev.bgCalls > 0, 'the branch asked for work');
	t.ok(ev.aborts > 0, 'the batch in flight was aborted at the deadline');
	t.ok(res.best.build.selection.length > 0, 'the run still returned a build');
	t.end();
});

test('branch: nothing the branch never raced can reach the result', async t => {
	const space = makeSpace();
	const ev = new BranchEval(0);
	const ctrl = createController();
	const res = await runOptimizer(ev, { space, scenarioIdx: 0, objective: 'meanLead', aggregation: 'mean', effort: CFG, bookStarts: [['d'], ['d', 'e']] }, ctrl,
		(_p: OptimizerProgress) => undefined);
	const measured = (b: BuildRefLite) => ev.slots(NS_SEARCH, 0, b.id).filter(s => s != null).length;
	t.ok(measured(res.best.build) > 0, 'the recommended build has foreground races behind it');
	for (const b of res.shortlist) t.ok(measured(b.build) > 0, `shortlisted ${b.build.id} has foreground races`);
	t.end();
});

test('branch: a capped batch closes the wave instead of counting as a round', async t => {
	const space = makeSpace();
	const ev = new TruncatedEval();
	const inc: BuildRefLite = { id: simIdentity(space, []), selection: [] };
	const moves = space.options.slice(0, 3).map(o => {
		const selection = [o.id];
		return { b: { id: simIdentity(space, selection), selection } as BuildRefLite };
	});
	const w = await raceWave(ev, {
		ns: NS_SEARCH, scenarioIdx: 0, incumbent: inc, candidates: moves.map(m => m.b), pick: (v: SeedValue) => v.lead,
		cfg: CFG, targetOf: () => ({ g: CFG.deltaMinL, nMax: 400 }), prefix: (n: number) => Array.from({ length: n }, (_, i) => i),
		range: (lo: number, hi: number) => Array.from({ length: hi - lo }, (_, i) => lo + i),
	});
	t.equal(w.cut, true, 'the wave reports itself cut');
	t.equal(w.adopted, null, 'nothing is adopted from a capped batch');
	t.end();
});

test('branch: a capped bandit batch reports truncated and no survivors', async t => {
	const space = makeSpace();
	const ev = new TruncatedEval();
	const inc: BuildRefLite = { id: simIdentity(space, []), selection: [] };
	const cands = space.options.slice(0, 3).map(o => ({ id: simIdentity(space, [o.id]), selection: [o.id] }));
	const bres = await banditVsIncumbent(ev, {
		ns: NS_SEARCH, scenarioIdx: 0, incumbent: inc, candidates: cands, pick: (v: SeedValue) => v.lead, cfg: CFG,
	});
	t.equal(bres.truncated, true, 'the batch reports itself truncated');
	t.equal(bres.survivors.length, 0, 'no survivors from a capped batch');
	t.end();
});

test('branch: the run pins one incumbent per restart in flight', async t => {
	const space = makeSpace();
	const ev = new BranchEval(0);
	const ctrl = createController();
	const res = await runOptimizer(ev, { space, scenarioIdx: 0, objective: 'meanLead', aggregation: 'mean', effort: CFG, bookStarts: [['d'], ['d', 'e']] }, ctrl,
		(_p: OptimizerProgress) => undefined);
	t.ok(ev.pins.length > 0, 'the run registered pin sets');
	const last = ev.pins[ev.pins.length - 1];
	t.ok(last.includes(res.best.build.id), 'the last pin set holds the recommended build (Stage G entry)');
	t.end();
});

/** Both lanes write the same table, like the evaluator's shared cache. */
class StageGDeviceEval implements SearchEvaluator {
	private table = new Map<string, SeedSlot[]>();
	races = 0;
	bgRaces = 0;
	bgCalls = 0;
	seeds(_ns: string, _si: number, n: number): number[] { return Array.from({ length: n }, (_, i) => i); }
	private fill(reqs: EnsureReq[], background: boolean) {
		for (const r of reqs) {
			const key = `${r.ns}|${r.build.id}`;
			let arr = this.table.get(key);
			if (!arr) { arr = []; this.table.set(key, arr); }
			const mu = muOf(r.build.selection);
			for (const p of r.positions) {
				if (arr[p] === undefined) {
					arr[p] = { lead: mu + 0.2 * gauss(p * 11), win: 0, top3: 0, placing: 5, hpEmpty: 0, rushed: 0 };
					this.races++;
					if (background) this.bgRaces++;
				}
			}
		}
		return { jobErrors: [] };
	}
	async ensure(reqs: EnsureReq[]) { return this.fill(reqs, false); }
	async ensureBackground(reqs: EnsureReq[]) { this.bgCalls++; return this.fill(reqs, true); }
	slots(ns: string, _si: number, id: string): SeedSlot[] { return this.table.get(`${ns}|${id}`) ?? []; }
	racesRun(route?: 'foreground' | 'background'): number {
		return route === 'background' ? this.bgRaces : route === 'foreground' ? this.races - this.bgRaces : this.races;
	}
	stats(ns: string, _si: number, b: BuildRefLite) { const arr = this.slots(ns, 0, b.id); return arr.some(s => s != null) ? statsOf(arr) : null; }
	paired(ns: string, _si: number, a: BuildRefLite, b: BuildRefLite, pick: (v: SeedValue) => number | null) {
		return pairedOf(this.slots(ns, 0, a.id), this.slots(ns, 0, b.id), pick);
	}
	objective(ns: string, _si: number, b: BuildRefLite, o: Parameters<SearchEvaluator['objective']>[3], vs?: BuildRefLite) {
		const st = this.stats(ns, 0, b);
		if (!st) return null;
		const gain = o === 'gainVsCurrent' && vs ? this.paired(ns, 0, b, vs, v => v.lead) : null;
		return objectiveOf(st, o, gain);
	}
	dispose(): void { this.table.clear(); }
}

/** Count mode: a fixed race budget and no clock, so two runs of one seed with
 *  the same evaluator data must end on the same numbers. */
const COUNT_CFG: EffortConfig = {
	...CFG, timeBudgetMs: Infinity, raceBudget: 2500, concurrentRestarts: false,
};

test('stage G device: the split gives the device whole requests and keeps one on the CPU', t => {
	const reqs: EnsureReq[] = Array.from({ length: 5 }, (_, i) => ({
		ns: NS_VERIFY, scenarioIdx: 0, build: { id: `build${i}`, selection: [] }, positions: [0, 1, 2, 3],
	}));
	const [cpu, dev] = splitStageG(reqs);
	const ids = (rs: EnsureReq[]) => rs.flatMap(r => r.positions.map(p => `${r.build.id}|${p}`));
	const all = [...ids(cpu), ...ids(dev)].sort();
	t.deepEqual(all, ids(reqs).sort(), 'the two halves hold exactly the requested positions');
	t.equal(new Set(all).size, all.length, 'no position is raced twice');
	t.equal(dev.length, 1, 'one of the five requests goes to the device');
	t.equal(cpu.length, 4, 'the other four stay on the CPU');
	const many: EnsureReq[] = Array.from({ length: 20 }, (_, i) => ({
		ns: NS_SEARCH, scenarioIdx: 0, build: { id: `drop${i}`, selection: [] }, positions: [0, 1],
	}));
	const [cpuMany, devMany] = splitStageG(many);
	t.equal(devMany.length, 3, 'a twenty request batch gives the device three');
	t.equal(cpuMany.length, 17, 'and the CPU seventeen');
	const [cpuOne, devOne] = splitStageG([many[0]]);
	t.equal(devOne.length, 0, 'a single request never goes to the device');
	t.equal(cpuOne.length, 1, 'it stays on the CPU');
	t.end();
});

test('stage G device: a count-mode run with the split returns the same result', async t => {
	const space = makeSpace();
	const input = { space, scenarioIdx: 0, objective: 'meanLead' as const, aggregation: 'mean' as const, bookStarts: [] };
	const cpu = new StageGDeviceEval();
	const resCpu = await runOptimizer(cpu, { ...input, effort: COUNT_CFG }, createController(), (_p: OptimizerProgress) => undefined);
	const dev = new StageGDeviceEval();
	const resDev = await runOptimizer(dev, { ...input, effort: { ...COUNT_CFG, stageGOnDevice: true } }, createController(), (_p: OptimizerProgress) => undefined);
	t.ok(dev.bgCalls > 0, 'Stage G asked the device for work');
	t.ok(dev.bgRaces > 0, `the device raced ${dev.bgRaces} of ${dev.races} seeds`);
	t.equal(resDev.best.build.id, resCpu.best.build.id, 'same recommended build');
	t.deepEqual(resDev.best.selection, resCpu.best.selection, 'same skills');
	t.equal(resDev.verificationSeeds, resCpu.verificationSeeds, 'same verify depth');
	t.deepEqual(resDev.shortlist.map(r => [r.build.id, r.obj.mean]), resCpu.shortlist.map(r => [r.build.id, r.obj.mean]), 'same shortlist and objectives');
	t.deepEqual(resDev.contributions, resCpu.contributions, 'same skill worth numbers');
	t.end();
});

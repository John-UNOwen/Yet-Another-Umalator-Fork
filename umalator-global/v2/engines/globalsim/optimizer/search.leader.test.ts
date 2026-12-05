/**
 * `OPT_LEADER_PICK`: Stage G hands back its verification leader instead of the
 * most-SP-left build of the leader's tie group. The choice is tested on
 * synthetic rows, then a count-mode run proves the flag moves the final pick
 * and nothing in the search.
 */

// HorseDefTypes reads the build-time define at module scope (via evaluator →
// chart.ts). ts-node has no bundler. Put this before any import, because TS
// compiles imports to requires in source order.
(globalThis as any).CC_GLOBAL = true;

import test from 'tape';
import { EffortConfig } from './config';
import { BuildRefLite, EnsureReq, objectiveOf, pairedOf, SearchEvaluator, statsOf } from './evaluator';
import { chooseRecommendation, createController, leaderPickOn, runOptimizer } from './search';
import { BuildSpace, OptOption } from './space';
import { OptimizerProgress, OptimizerResult, ScoredBuild, SeedSlot, SeedValue } from './types';

const savedFlag = (globalThis as any).OPT_LEADER_PICK;
const setFlag = (on: boolean | undefined) => {
	if (on === undefined) delete (globalThis as any).OPT_LEADER_PICK;
	else (globalThis as any).OPT_LEADER_PICK = on;
};

/** A Stage G row with the fields the recommendation reads. */
function row(id: string, leftover: number, skillCount: number, mean: number, tiedWithBest: boolean): ScoredBuild {
	return {
		build: { id, selection: Array.from({ length: skillCount }, (_, i) => `${id}-${i}`) },
		sp: 200 - leftover, leftover, skillCount, obj: { mean, sem: 0.01, n: 1000 },
		provisional: false, tiedWithBest,
	};
}
/** The shipped SP-left order, which both arms use inside their group. */
const spLeft = (a: ScoredBuild, b: ScoredBuild): number => b.leftover - a.leftover
	|| a.skillCount - b.skillCount || b.obj.mean - a.obj.mean || (a.build.id < b.build.id ? -1 : 1);

test('leader pick: on for a converted run, off elsewhere, unless the override says otherwise', t => {
	try {
		setFlag(undefined);
		t.equal(leaderPickOn(false), false, 'a timed run on its clock keeps the shipped pick');
		t.equal(leaderPickOn(true), true, 'a converted run takes the verification leader');
		setFlag(1 as any);
		t.equal(leaderPickOn(true), true, 'a non-boolean override is ignored');
		setFlag(true);
		t.equal(leaderPickOn(false), true, 'on with a true override, even without a conversion');
		setFlag(false);
		t.equal(leaderPickOn(true), false, 'and an explicit false turns the default off');
	} finally {
		setFlag(savedFlag);
	}
	t.end();
});

test('leader pick: off keeps the most SP left inside the tie group', t => {
	// The leader spends everything. A tied build keeps 50 SP, and a build far
	// below the leader keeps more still but is not in the group.
	const leader = row('leader', 0, 20, -1.0, false);
	const tied = row('tied', 50, 19, -1.01, true);
	const other = row('other', 80, 18, -1.5, false);
	try {
		setFlag(undefined);
		t.equal(chooseRecommendation([leader, tied, other], r => r.obj.mean, spLeft, false).build.id, 'tied',
			'off picks the tied build with more SP left');
		setFlag(false);
		t.equal(chooseRecommendation([leader, tied, other], r => r.obj.mean, spLeft, false).build.id, 'tied',
			'an explicit false is the same arm');
	} finally {
		setFlag(savedFlag);
	}
	t.end();
});

test('leader pick: a converted run takes the leader, SP left only for exact ties', t => {
	const leader = row('leader', 0, 20, -1.0, false);
	const tied = row('tied', 50, 19, -1.01, true);
	const equal = row('equal', 60, 19, -1.0, false);
	try {
		setFlag(undefined);
		t.equal(chooseRecommendation([leader, tied], r => r.obj.mean, spLeft, true).build.id, 'leader',
			'a converted run picks the leader over a tied build with more SP left');
		t.equal(chooseRecommendation([leader, equal], r => r.obj.mean, spLeft, true).build.id, 'equal',
			'an exact objective tie falls back to more SP left');
		t.equal(chooseRecommendation([leader], r => r.obj.mean, spLeft, true).build.id, 'leader',
			'a single verified build is its own leader');
	} finally {
		setFlag(savedFlag);
	}
	t.end();
});

test('leader pick: on takes the leader and uses SP left only for exact ties', t => {
	const leader = row('leader', 0, 20, -1.0, false);
	const tied = row('tied', 50, 19, -1.01, true);
	const equal = row('equal', 60, 19, -1.0, false);
	try {
		setFlag(true);
		t.equal(chooseRecommendation([leader, tied], r => r.obj.mean, spLeft, false).build.id, 'leader',
			'on picks the leader over a tied build with more SP left');
		t.equal(chooseRecommendation([leader, equal], r => r.obj.mean, spLeft, false).build.id, 'equal',
			'an exact objective tie falls back to more SP left');
		t.equal(chooseRecommendation([leader], r => r.obj.mean, spLeft, false).build.id, 'leader',
			'a single verified build is its own leader');
	} finally {
		setFlag(savedFlag);
	}
	t.end();
});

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
/** A per-build noise salt, so a pair's difference varies across positions and
 *  gets an honest CI instead of one constant offset. */
function saltOf(id: string): number {
	let h = 0x811c9dc5;
	for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 0x01000193);
	return h >>> 0;
}

const TIE_VALUES: Record<string, number> = { cheap: 0.99, dear: 1.0 };
function makeTieSpace(): BuildSpace {
	const options: OptOption[] = [
		{ id: 'cheap', groupId: 'gcheap', cost: 60, tierIndex: 0, forced: false },
		{ id: 'dear', groupId: 'gdear', cost: 100, tierIndex: 0, forced: false },
	];
	return {
		ownedByGroup: new Map(), fixedIds: [], forcedCost: 0, options,
		byId: new Map(options.map(o => [o.id, o] as const)),
		groups: new Map(options.map(o => [o.groupId, [o]] as const)),
		budget: 100, warnings: [],
	};
}
const meanOf = (selection: string[]) => selection.reduce((a, id) => a + (TIE_VALUES[id] ?? 0), 0);

/** Two builds within one verification CI of each other, with different costs
 *  and therefore different SP left. */
class TiedEval implements SearchEvaluator {
	private table = new Map<string, SeedSlot[]>();
	races = 0;
	seeds(_ns: string, _si: number, n: number): number[] { return Array.from({ length: n }, (_, i) => i); }
	async ensure(reqs: EnsureReq[]) {
		for (const r of reqs) {
			const key = `${r.ns}|${r.build.id}`;
			let arr = this.table.get(key);
			if (!arr) { arr = []; this.table.set(key, arr); }
			const mu = meanOf(r.build.selection);
			const salt = saltOf(r.build.id);
			for (const p of r.positions) {
				if (arr[p] === undefined) {
					arr[p] = { lead: mu + 0.2 * gauss(p * 11 + salt), win: 0, top3: 0, placing: 5, hpEmpty: 0, rushed: 0 };
					this.races++;
				}
			}
		}
		return { jobErrors: [] };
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

const CFG: EffortConfig = {
	preset: 'quick', deltaMinL: 0.05, restarts: 3, dMaxIters: 1, kicks: 0, climbRaces: 2500,
	gSeedsMin: 100, gSeedsCap: 200, batchCap: 200, surrogate: false,
	timeBudgetMs: Infinity, raceBudget: 2500, concurrentRestarts: false,
	screenRound1Seeds: 20, screenRound2Seeds: 40, screenFilterMaxL: 5, screenFilterSpreadL: 5,
	noiseSeeds: 20, noiseVariants: 2,
};

test('leader pick: a count-mode run changes only the recommendation', async t => {
	const input = {
		space: makeTieSpace(), scenarioIdx: 0, objective: 'meanLead' as const, aggregation: 'mean' as const,
		bookStarts: [['cheap'], ['dear']],
	};
	let off: OptimizerResult;
	let on: OptimizerResult;
	try {
		setFlag(false);
		off = await runOptimizer(new TiedEval(), { ...input, effort: CFG }, createController(), (_p: OptimizerProgress) => undefined);
		setFlag(true);
		on = await runOptimizer(new TiedEval(), { ...input, effort: CFG }, createController(), (_p: OptimizerProgress) => undefined);
	} finally {
		setFlag(savedFlag);
	}
	// The recommendation is reordered to the front, so compare the rows as a set.
	const rowsOf = (r: OptimizerResult) => r.shortlist.map(s => `${s.build.id}:${s.obj.mean.toFixed(6)}:${s.obj.n}`).sort();
	t.deepEqual(rowsOf(on), rowsOf(off), 'the shortlist and every verification number are the same');
	t.equal(on.verificationSeeds, off.verificationSeeds, 'the same verification depth');
	t.equal(off.best.build.id, 'cheap', 'off recommends the tied build with more SP left');
	t.equal(on.best.build.id, 'dear', 'on recommends the verification leader');
	t.ok((on.best.leftover ?? 0) < (off.best.leftover ?? 0), 'the leader keeps less SP left');
	t.end();
});

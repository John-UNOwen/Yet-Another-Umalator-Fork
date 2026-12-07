/**
 * `OPT_QUICK_POLISH`: a converted Quick queues the timed schedule's final
 * polish of its best restart end, funded by the climb reserve and the reprice
 * growth. The clock is faked so the conversion's warm-up, projection and wall
 * guard are reproducible, which also pins "deterministic given the budget".
 */

// HorseDefTypes reads the build-time define at module scope (via evaluator →
// chart.ts). ts-node has no bundler. Put this before any import, because TS
// compiles imports to requires in source order.
(globalThis as any).CC_GLOBAL = true;

import test from 'tape';
import { effortConfig } from './config';
import { BuildRefLite, EnsureReq, objectiveOf, pairedOf, SearchEvaluator, statsOf } from './evaluator';
import { createController, runOptimizer } from './search';
import { BuildSpace, OptOption } from './space';
import { QUICK_POLISH_RATE_SHARE } from './timeAsRaces';
import { OptimizerProgress, OptimizerResult, SeedSlot, SeedValue } from './types';

/** Fake clock: time moves only when the evaluator races, at a fixed rate, so
 *  the warm-up and every projection are the same on any machine. */
const MS_PER_RACE = 0.25;
const realNow = Date.now;
let fakeNow = realNow();
const installClock = (): void => { fakeNow = realNow(); Date.now = () => fakeNow; };
const restoreClock = (): void => { Date.now = realNow; };

const N_OPTIONS = 41;
const VALUE_OF = (id: string): number => 0.05 + 0.01 * (Number(id.slice(1)) % 3);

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
/** A per-build noise salt, so a pair's difference varies across positions. */
function saltOf(id: string): number {
	let h = 0x811c9dc5;
	for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 0x01000193);
	return h >>> 0;
}

/** One independent priced option per group, all affordable. */
function makeSpace(): BuildSpace {
	const options: OptOption[] = Array.from({ length: N_OPTIONS }, (_, i) => ({
		id: `s${String(i).padStart(2, '0')}`, groupId: `g${i}`, cost: 1, tierIndex: 0, forced: false,
	}));
	return {
		ownedByGroup: new Map(), fixedIds: [], forcedCost: 0, options,
		byId: new Map(options.map(o => [o.id, o] as const)),
		groups: new Map(options.map(o => [o.groupId, [o]] as const)),
		budget: N_OPTIONS, warnings: [],
	};
}

/** Paired synthetic races with a deterministic per-position noise. */
class PolishEval implements SearchEvaluator {
	private table = new Map<string, SeedSlot[]>();
	races = 0;
	seeds(_ns: string, _si: number, n: number): number[] { return Array.from({ length: n }, (_, i) => i); }
	async ensure(reqs: EnsureReq[]) {
		for (const r of reqs) {
			const key = `${r.ns}|${r.build.id}`;
			let arr = this.table.get(key);
			if (!arr) { arr = []; this.table.set(key, arr); }
			const mu = r.build.selection.reduce((a, id) => a + VALUE_OF(id), 0);
			const salt = saltOf(r.build.id);
			for (const p of r.positions) {
				if (arr[p] !== undefined) continue;
				arr[p] = { lead: mu + 0.25 * gauss(p * 13 + salt), win: 0, top3: 0, placing: 5, hpEmpty: 0, rushed: 0 };
				this.races++;
				fakeNow += MS_PER_RACE;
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

interface Ev { stage: string; racesRun: number; note?: string }
const saved = { tar: (globalThis as any).OPT_TIME_AS_RACES, polish: (globalThis as any).OPT_QUICK_POLISH };

/** One converted Quick run, 60 s ahead of the fake clock, with the flag set. */
async function run(withPolish: boolean): Promise<{ res: OptimizerResult; events: Ev[] }> {
	(globalThis as any).OPT_TIME_AS_RACES = true;
	(globalThis as any).OPT_QUICK_POLISH = withPolish;
	const events: Ev[] = [];
	try {
		const res = await runOptimizer(new PolishEval(), {
			space: makeSpace(), scenarioIdx: 0, objective: 'meanLead', aggregation: 'mean', bookStarts: [],
			// A finer target than Quick's 0.05 L keeps both climbs budget-limited
			// on this small space, which is the regime the polish exists for.
			effort: { ...effortConfig('quick'), deltaMinL: 0.005 },
		}, createController(), (p: OptimizerProgress) => events.push({ stage: p.stage, racesRun: p.racesRun, note: p.note }));
		return { res, events };
	} finally {
		(globalThis as any).OPT_TIME_AS_RACES = saved.tar;
		(globalThis as any).OPT_QUICK_POLISH = saved.polish;
	}
}

const isPolish = (e: Ev): boolean => e.stage === 'local' && String(e.note ?? '').startsWith('final polish');
/** The polish's races, summed from the event deltas. */
function polishRaces(events: Ev[]): number {
	let prev = 0, sum = 0;
	for (const e of events) {
		if (isPolish(e)) sum += e.racesRun - prev;
		prev = e.racesRun;
	}
	return sum;
}
const eventKeys = (events: Ev[]): string[] => events.map(e => `${e.stage}|${e.racesRun}|${e.note ?? ''}`);

test('quick polish: a converted Quick runs the polish after its climb, and only with the flag', async t => {
	installClock();
	try {
		const off = await run(false);
		const on = await run(true);
		t.equal(off.res.timeAsRaces?.converted, true, 'the off arm converts');
		t.equal(on.res.timeAsRaces?.converted, true, 'the on arm converts');
		t.equal(off.events.some(isPolish), false, 'no final polish without the flag');
		t.equal(on.events.some(isPolish), true, 'the flag queues one');
		t.ok(polishRaces(on.events) > 0, `the polish raced (${polishRaces(on.events)} races)`);
		// The polish's first event sits at the restart's climb end.
		const climbEnd = on.events.filter(e => e.stage === 'local' && !isPolish(e)).pop()?.racesRun ?? 0;
		const first = on.events.find(isPolish);
		t.ok(first !== undefined && first.racesRun >= climbEnd, 'the polish starts at the restart end');
		t.ok(on.res.restartEnds.some(b => b.id === on.res.best.build.id), 'the recommendation is a restart end');
	} finally {
		restoreClock();
	}
	t.end();
});

test('quick polish: the same budget gives the same run', async t => {
	installClock();
	try {
		const a = await run(true);
		const b = await run(true);
		t.deepEqual(eventKeys(b.events), eventKeys(a.events), 'the same stage events at the same race counts');
		t.deepEqual(b.res.shortlist.map(r => r.build.id), a.res.shortlist.map(r => r.build.id), 'the same shortlist order');
		t.equal(b.res.timeAsRaces?.budget, a.res.timeAsRaces?.budget, 'the same first budget');
		t.equal(b.res.timeAsRaces?.finalBudget, a.res.timeAsRaces?.finalBudget, 'the same final budget');
		t.equal(b.res.best.build.id, a.res.best.build.id, 'the same recommendation');
	} finally {
		restoreClock();
	}
	t.end();
});

test('quick polish: the first restart is repriced at the polish rate', async t => {
	installClock();
	try {
		const { res } = await run(true);
		const first = (res.timeAsRaces?.repricing ?? [])[0];
		t.ok(first, 'the first restart repriced');
		if (first) {
			t.equal(first.trigger, 'first-restart', 'at the first restart end');
			t.equal(first.direction, 'grow', 'the projection left wall unused');
			t.equal(first.tailRaces, 13_000, 'the tail is the verify seeds plus the measured worth');
			t.ok(first.pricedRatePerSecond !== undefined, 'the projection rate is recorded');
			t.ok(Math.abs((first.pricedRatePerSecond ?? 0) - first.ratePerSecond * QUICK_POLISH_RATE_SHARE) < 1e-9,
				'priced at 0.774 of the climb-lane sample');
			t.ok((first.pricedRatePerSecond ?? 0) < first.ratePerSecond, 'below the measured rate');
		}
		const off = await run(false);
		const offFirst = (off.res.timeAsRaces?.repricing ?? [])[0];
		t.ok(offFirst === undefined || offFirst.pricedRatePerSecond === undefined,
			'without the polish the climb rate is the price');
	} finally {
		restoreClock();
	}
	t.end();
});

test('quick polish: the flag stays off for a count run', async t => {
	installClock();
	try {
		(globalThis as any).OPT_QUICK_POLISH = true;
		const events: Ev[] = [];
		const res = await runOptimizer(new PolishEval(), {
			space: makeSpace(), scenarioIdx: 0, objective: 'meanLead', aggregation: 'mean', bookStarts: [],
			effort: effortConfig('quick', undefined, 'count'),
		}, createController(), (p: OptimizerProgress) => events.push({ stage: p.stage, racesRun: p.racesRun, note: p.note }));
		t.equal(res.timeAsRaces, undefined, 'a count run does not convert');
		t.equal(events.some(isPolish), false, 'and queues no polish');
	} finally {
		(globalThis as any).OPT_QUICK_POLISH = saved.polish;
		restoreClock();
	}
	t.end();
});

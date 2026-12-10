/**
 * User settings on top of the effort presets (applyTuning): no settings leaves
 * a preset untouched, values clamp to TUNING_LIMITS, and each setting lands on
 * the field the search reads. Also the count-mode presets, which are the timed
 * ones with fixed work, the pane's default goal, and the two choices the pane
 * remembers in storage: the Timed / Fixed work mode and the worth races.
 */

import test from 'tape';
import {
	applyTuning, DEFAULT_CUSTOM, DEFAULT_OBJECTIVE, DEFAULT_WORTH_RACES, EFFORT_MODE_STORAGE_KEY, effortConfig, forkRacesEnabled, isCountEffort, KICK_GROW_AFTER, kickLevelOf,
	loadEffortMode, loadWorthRaces, parseEffortMode, parseWorthRaces, QUICK_COUNT, saveEffortMode, saveWorthRaces, SEED_LIST_SIZE, STANDARD, STANDARD_COUNT, THOROUGH, TUNING_LIMITS,
	UNTIL_STOPPED, WORTH_RACES_STORAGE_KEY, THOROUGH_COUNT, CUSTOM_RACES_PER_START, CUSTOM_RACES_MIN,
} from './config';
import type { EffortPreset } from './types';

/** Every field each timed preset ships with, written out so a change to one of
 *  them fails here. */
const TIMED_SNAPSHOT: Record<string, unknown> = {
	quick: {
		preset: 'quick', deltaMinL: 0.05, restarts: 1, dMaxIters: 1, kicks: 0, climbRaces: 40_000,
		gSeedsMin: 200, gSeedsCap: 800, batchCap: 400, surrogate: false, timeBudgetMs: 60_000,
		screenRound1Seeds: 25, screenRound2Seeds: 175, screenFilterMaxL: 0.1, screenFilterSpreadL: 0.1,
		noiseSeeds: 400, noiseVariants: 4,
	},
	standard: {
		preset: 'standard', deltaMinL: 0.03, restarts: 3, dMaxIters: 4, kicks: 4, climbRaces: 80_000,
		gSeedsMin: 500, gSeedsCap: 2000, batchCap: 1000, surrogate: true, timeBudgetMs: 300_000,
		screenRound1Seeds: 25, screenRound2Seeds: 175, screenFilterMaxL: 0.1, screenFilterSpreadL: 0.1,
		noiseSeeds: 400, noiseVariants: 4,
	},
	thorough: {
		preset: 'thorough', deltaMinL: 0.02, restarts: 5, dMaxIters: 6, kicks: 10, climbRaces: 180_000,
		gSeedsMin: 1000, gSeedsCap: 4000, batchCap: 2000, surrogate: true, timeBudgetMs: 1_200_000,
		screenRound1Seeds: 25, screenRound2Seeds: 175, screenFilterMaxL: 0.1, screenFilterSpreadL: 0.1,
		noiseSeeds: 400, noiseVariants: 4,
	},
	untilStopped: {
		preset: 'untilStopped', deltaMinL: 0.02, restarts: 5, dMaxIters: 6, kicks: Infinity, climbRaces: Infinity,
		gSeedsMin: 1000, gSeedsCap: 4000, batchCap: 2000, surrogate: true, timeBudgetMs: Infinity,
		screenRound1Seeds: 25, screenRound2Seeds: 175, screenFilterMaxL: 0.1, screenFilterSpreadL: 0.1,
		noiseSeeds: 400, noiseVariants: 4,
	},
};

test('the pane defaults to Margin vs winner', t => {
	t.equal(DEFAULT_OBJECTIVE, 'meanLead', 'the default goal is the lead margin');
	t.end();
});

test('the timed presets keep their exact fields', t => {
	for (const [preset, expected] of Object.entries(TIMED_SNAPSHOT)) {
		t.deepEqual(effortConfig(preset as EffortPreset), expected, `${preset}: unchanged`);
	}
	t.end();
});

test('count presets are the timed ones plus a race budget and fixed verify seeds', t => {
	const expected: Partial<Record<EffortPreset, { raceBudget: number; gSeedsMin: number; gSeedsCap: number }>> = {
		quick: { raceBudget: 68_000, gSeedsMin: 700, gSeedsCap: 800 },
		standard: { raceBudget: 276_000, gSeedsMin: 2000, gSeedsCap: 2000 },
		thorough: { raceBudget: 635_000, gSeedsMin: 2000, gSeedsCap: 4000 },
	};
	for (const [preset, e] of Object.entries(expected) as [EffortPreset, { raceBudget: number; gSeedsMin: number; gSeedsCap: number }][]) {
		const timed = effortConfig(preset);
		const count = effortConfig(preset, DEFAULT_CUSTOM, 'count');
		const keys = [...new Set([...Object.keys(timed), ...Object.keys(count)])];
		const changed = keys.filter(k => (timed as any)[k] !== (count as any)[k]);
		const allowed = ['concurrentRestarts', 'gSeedsCap', 'gSeedsMin', 'raceBudget', 'timeBudgetMs'];
		t.deepEqual(changed.filter(k => !allowed.includes(k)), [], `${preset}: only the listed fields differ`);
		t.equal(count.raceBudget, e.raceBudget, `${preset}: calibrated race budget`);
		t.equal(count.gSeedsMin, e.gSeedsMin, `${preset}: verification floor`);
		t.equal(count.gSeedsCap, e.gSeedsCap, `${preset}: verification cap`);
		t.equal(count.timeBudgetMs, Infinity, `${preset}: no clock`);
		t.equal(count.concurrentRestarts, false, `${preset}: restarts never pair on the device`);
		t.equal(count.climbRaces, timed.climbRaces, `${preset}: the climb race budget is unchanged`);
		t.equal(count.preset, timed.preset, `${preset}: same preset name`);
		t.ok(isCountEffort(count) && !isCountEffort(timed), `${preset}: only the count version is count mode`);
	}
	const custom = effortConfig('custom', { starts: 10, minutes: 40 }, 'count');
	t.deepEqual(custom, {
		...THOROUGH_COUNT, preset: 'custom', restarts: 10, raceBudget: 1_270_000,
		splitRacesPerStart: true, racesPerStart: CUSTOM_RACES_PER_START,
	}, 'Custom count: Thorough count at the user starts, 127,000 races each, split per start, no clock');
	const typed = effortConfig('custom', { starts: 3, minutes: 0, races: 500_000 }, 'count');
	t.equal(typed.racesPerStart, undefined, 'a typed count stays the total: no per-start resize');
	t.equal(typed.splitRacesPerStart, true, 'a typed count is still split per start');
	for (const p of ['quick', 'standard', 'thorough'] as EffortPreset[]) {
		const c = effortConfig(p, DEFAULT_CUSTOM, 'count');
		t.ok(!c.splitRacesPerStart && c.racesPerStart == null, `${p}: the calibrated count preset is not split`);
	}
	t.ok(isCountEffort(custom), 'Custom count is count mode');
	t.equal(effortConfig('custom', { starts: 1, minutes: 0 }, 'count').raceBudget, CUSTOM_RACES_PER_START, 'one start: one share');
	t.equal(effortConfig('custom', { starts: 3, minutes: 0, races: 500_000 }, 'count').raceBudget, 500_000, 'a set count wins');
	t.equal(effortConfig('custom', { starts: 3, minutes: 0, races: 5 }, 'count').raceBudget, CUSTOM_RACES_MIN, 'a tiny count is raised to the floor');
	t.equal(effortConfig('custom', { starts: 3, minutes: 0, races: 0 }, 'count').raceBudget, 3 * CUSTOM_RACES_PER_START, '0 means the default');
	t.notOk(isCountEffort(effortConfig('custom', { starts: 3, minutes: 0, races: 500_000 })), 'timed Custom ignores the race count');
	t.deepEqual(effortConfig('untilStopped', DEFAULT_CUSTOM, 'count'), effortConfig('untilStopped'), 'Until stopped has no count version');
	// A timed preset a caller hands a race budget keeps its clock, so its Stage G
	// tail still follows the time. That is not count mode.
	t.notOk(isCountEffort({ ...STANDARD, raceBudget: 50_000 }), 'a timed preset with a race budget is not count mode');
	t.end();
});

test('the Q3 fork is on for a count effort or a converted timed run', t => {
	try {
		t.equal(forkRacesEnabled(STANDARD_COUNT), true, 'Standard count: on');
		t.equal(forkRacesEnabled(QUICK_COUNT), true, 'Quick count: on');
		t.equal(forkRacesEnabled(STANDARD), true, 'Standard timed: on, it prices its limit in races');
		t.equal(forkRacesEnabled(effortConfig('quick')), true, 'Quick timed: on, it prices its limit in races');
		t.equal(forkRacesEnabled(effortConfig('thorough')), true, 'Thorough timed: on, it prices its limit in races');
		t.equal(forkRacesEnabled(UNTIL_STOPPED), false, 'Until stopped: off');
		t.equal(forkRacesEnabled({ ...STANDARD, timeBudgetMs: Infinity }), false, 'no race budget: off even without a clock');
		t.equal(forkRacesEnabled(undefined), false, 'no effort: off');
		(globalThis as any).OPT_FORK = true;
		t.equal(forkRacesEnabled(effortConfig('custom')), true, 'OPT_FORK=true turns a timed run that would not convert on');
		(globalThis as any).OPT_FORK = false;
		t.equal(forkRacesEnabled(STANDARD_COUNT), false, 'OPT_FORK=false turns a count run off');
		(globalThis as any).OPT_FORK = undefined;
		t.equal(forkRacesEnabled(STANDARD_COUNT), true, 'clearing the override restores the gate');
	} finally {
		(globalThis as any).OPT_FORK = undefined;
	}
	t.end();
});

test('applyTuning without settings returns the preset unchanged', t => {
	for (const p of ['quick', 'standard', 'thorough', 'custom', 'untilStopped'] as const) {
		const cfg = effortConfig(p);
		t.deepEqual(applyTuning(cfg), cfg, `${p}: identical`);
		t.deepEqual(applyTuning(cfg, { deltaMinL: undefined, verifySeeds: NaN }), cfg, `${p}: blank and NaN fields are ignored`);
	}
	t.end();
});

test('applyTuning puts each setting on the field the search reads', t => {
	const c = applyTuning(STANDARD, {
		deltaMinL: 0.01, verifySeeds: 800, contribSeeds: 500, buildsShown: 8,
		kicksPerStart: 6, kickGrowAfter: 2, spreadMinDiff: 4, spreadNoise: 0.5,
	});
	t.equal(c.deltaMinL, 0.01, 'smallest gain');
	t.equal(c.gSeedsMin, 800, 'verification races');
	t.equal(c.gSeedsCap, 3200, 'verification cap grows to 4x');
	t.equal(c.contribSeeds, 500, 'worth races');
	t.equal(c.shortlistSize, 8, 'builds shown');
	t.equal(c.kicks, 6, 'a finite preset takes the kick count directly');
	t.equal(c.kicksPerVisit, undefined, 'and has no per-visit count');
	t.equal(c.kickGrowAfter, 2, 'kick growth');
	t.equal(c.spreadMinDiff, 4, 'start spread');
	t.equal(c.spreadNoise, 0.5, 'spread noise');
	t.equal(STANDARD.deltaMinL, 0.03, 'the preset object itself is not changed');
	const u = applyTuning(UNTIL_STOPPED, { kicksPerStart: 4 });
	t.equal(u.kicks, Infinity, 'Until stopped keeps kicking pass after pass');
	t.equal(u.kicksPerVisit, 4, 'so the setting is the count per visit');
	t.equal(applyTuning(UNTIL_STOPPED, { kicksPerStart: 0 }).kicksPerVisit, 0, 'and 0 there means no kicks, as on a finite preset');
	t.end();
});

test('applyTuning clamps to TUNING_LIMITS and rounds counts', t => {
	const lo = applyTuning(THOROUGH, {
		deltaMinL: 0, verifySeeds: 1, contribSeeds: 1, buildsShown: 0,
		kicksPerStart: -3, kickGrowAfter: 0, spreadMinDiff: 0, spreadNoise: -1,
	});
	const L = TUNING_LIMITS;
	t.equal(lo.deltaMinL, L.deltaMinL.min, 'smallest gain floor');
	t.equal(lo.gSeedsMin, L.verifySeeds.min, 'verification floor');
	t.equal(lo.contribSeeds, L.contribSeeds.min, 'worth floor');
	t.equal(lo.shortlistSize, L.buildsShown.min, 'builds shown floor');
	t.equal(lo.kicks, L.kicksPerStart.min, 'kicks floor');
	t.equal(lo.kickGrowAfter, L.kickGrowAfter.min, 'growth floor');
	t.equal(lo.spreadMinDiff, L.spreadMinDiff.min, 'spread floor');
	t.equal(lo.spreadNoise, L.spreadNoise.min, 'noise floor');
	const hi = applyTuning(THOROUGH, { verifySeeds: 1e9, buildsShown: 7.6 });
	t.equal(hi.gSeedsMin, L.verifySeeds.max, 'verification ceiling');
	t.ok(hi.gSeedsCap <= SEED_LIST_SIZE, 'the cap stays inside the verify seed list');
	// Finding 1: every allowed setting, not just the ceiling.
	for (const v of [5_001, 8_000, L.verifySeeds.max]) {
		const c = applyTuning(THOROUGH, { verifySeeds: v });
		t.ok(c.gSeedsCap <= SEED_LIST_SIZE && c.gSeedsMin <= c.gSeedsCap, `verifySeeds ${v}: cap ${c.gSeedsCap} fits the list`);
	}
	t.equal(hi.shortlistSize, 8, 'counts round');
	t.end();
});

test('kickLevelOf takes the growth setting', t => {
	t.equal(kickLevelOf(KICK_GROW_AFTER), 1, 'default threshold');
	t.equal(kickLevelOf(2, 2), 1, 'grows after 2 with a setting of 2');
	t.equal(kickLevelOf(1, 2), 0, 'not before');
	t.equal(kickLevelOf(5, 0), 2, 'a setting of 0 counts as 1');
	t.end();
});

test('the Timed / Fixed work choice defaults to Timed on a missing or bad value', t => {
	class MemStore {
		private m = new Map<string, string>();
		getItem(k: string) { return this.m.has(k) ? this.m.get(k)! : null; }
		setItem(k: string, v: string) { this.m.set(k, v); }
	}
	const store = new MemStore();
	t.equal(loadEffortMode(store), 'timed', 'nothing stored');
	t.equal(loadEffortMode(undefined as never), 'timed', 'no localStorage');
	t.equal(parseEffortMode(undefined), 'timed', 'undefined');
	t.equal(parseEffortMode(null), 'timed', 'null');
	t.equal(parseEffortMode(''), 'timed', 'empty string');
	t.equal(parseEffortMode('COUNT'), 'timed', 'only the exact stored value counts');
	t.equal(parseEffortMode('fixed'), 'timed', 'an unknown value');
	t.equal(parseEffortMode('count'), 'count', 'the stored count value');
	saveEffortMode('count', store);
	t.equal(store.getItem(EFFORT_MODE_STORAGE_KEY), 'count', 'saved under the optimizer key');
	t.equal(loadEffortMode(store), 'count', 'read back');
	const bad = {
		getItem: () => { throw new Error('storage denied'); },
		setItem: () => { throw new Error('storage denied'); },
	};
	t.equal(loadEffortMode(bad), 'timed', 'a throwing store reads as Timed');
	saveEffortMode('count', bad);
	t.pass('a throwing store takes the write silently');
	t.end();
});

test('the worth races default to 200 and read back only a count inside the limits', t => {
	class MemStore {
		private m = new Map<string, string>();
		getItem(k: string) { return this.m.has(k) ? this.m.get(k)! : null; }
		setItem(k: string, v: string) { this.m.set(k, v); }
	}
	const store = new MemStore();
	t.equal(DEFAULT_WORTH_RACES, 200, 'the default is 200 races');
	t.equal(loadWorthRaces(store), 200, 'nothing stored');
	t.equal(loadWorthRaces(undefined as never), 200, 'no localStorage');
	t.equal(parseWorthRaces(undefined), 200, 'undefined');
	t.equal(parseWorthRaces(null), 200, 'null');
	t.equal(parseWorthRaces(''), 200, 'empty string');
	t.equal(parseWorthRaces('  '), 200, 'blank text');
	t.equal(parseWorthRaces('abc'), 200, 'text that is not a number');
	t.equal(parseWorthRaces('{"races":700}'), 200, 'a JSON blob');
	t.equal(parseWorthRaces('49'), 200, 'under the 50 floor');
	t.equal(parseWorthRaces('5001'), 200, 'over the 5,000 ceiling');
	t.equal(parseWorthRaces('50'), 50, 'the floor itself');
	t.equal(parseWorthRaces('5000'), 5000, 'the ceiling itself');
	t.equal(parseWorthRaces('200'), 200, 'the default count');
	t.equal(parseWorthRaces('700'), 700, 'a typed count inside the limits');
	saveWorthRaces(1000, store);
	t.equal(store.getItem(WORTH_RACES_STORAGE_KEY), '1000', 'saved under the worth key');
	t.equal(loadWorthRaces(store), 1000, 'read back');
	saveWorthRaces(NaN, store);
	t.equal(store.getItem(WORTH_RACES_STORAGE_KEY), '1000', 'a non-finite count writes nothing');
	saveWorthRaces(200, store);
	t.equal(loadWorthRaces(store), 200, 'a pick replaces the stored count');
	const bad = {
		getItem: () => { throw new Error('storage denied'); },
		setItem: () => { throw new Error('storage denied'); },
	};
	t.equal(loadWorthRaces(bad), 200, 'a throwing store reads as 200');
	saveWorthRaces(200, bad);
	t.pass('a throwing store takes the write silently');
	t.end();
});

/**
 * Timed mode priced in races (`OPT_TIME_AS_RACES`): the projection arithmetic,
 * the floor fallback, the count schedule it switches to, and the flag gates.
 * The measured constants are pinned so a silent recalibration fails here.
 */

import test from 'tape';
import {
	applyTuning, countSchedule, effortConfig, forkRacesEnabled, isCountEffort, STANDARD, STANDARD_COUNT,
	timeAsRacesRequested, UNTIL_STOPPED,
} from './config';
import { projectRaceBudget, repriceForWall, TIME_AS_RACES_DEFAULT_PRESETS, TIME_AS_RACES_PLAN, timeAsRacesDefault, timeAsRacesOn, WALL_MIN_SAMPLE_MS, WALL_MIN_SAMPLE_RACES } from './timeAsRaces';

const withFlag = <T>(on: boolean | undefined, fn: () => T): T => {
	const g = globalThis as { OPT_TIME_AS_RACES?: unknown };
	const saved = g.OPT_TIME_AS_RACES;
	g.OPT_TIME_AS_RACES = on;
	try { return fn(); } finally { g.OPT_TIME_AS_RACES = saved; }
};

test('Standard converts by default and the global override wins', t => {
	const g = globalThis as { OPT_TIME_AS_RACES?: unknown };
	const saved = g.OPT_TIME_AS_RACES;
	try {
		delete g.OPT_TIME_AS_RACES;
		t.deepEqual(TIME_AS_RACES_DEFAULT_PRESETS, ['standard'], 'Standard is the only preset that converts');
		t.equal(timeAsRacesDefault('standard'), true, 'Standard prices its limit in races');
		t.equal(timeAsRacesDefault('quick'), false, 'Quick keeps the timed schedule');
		t.equal(timeAsRacesDefault('thorough'), false, 'so does Thorough');
		t.equal(timeAsRacesOn('standard'), true, 'the getter agrees on Standard');
		t.equal(timeAsRacesOn('quick'), false, 'and on Quick');
		g.OPT_TIME_AS_RACES = true;
		t.equal(timeAsRacesOn('quick'), true, 'the global turns Quick on');
		g.OPT_TIME_AS_RACES = false;
		t.equal(timeAsRacesOn('standard'), false, 'and turns Standard off');
	} finally {
		g.OPT_TIME_AS_RACES = saved;
	}
	t.end();
});

test('the plan constants are the measured ones', t => {
	t.equal(TIME_AS_RACES_PLAN.quick.bias, 1.198, 'Quick: the forked checkpoint overpredicts by 19.8 percent');
	t.equal(TIME_AS_RACES_PLAN.quick.reserveMs, 4_800, 'Quick: 8 percent of 60 s, for its noisy tail');
	t.equal(TIME_AS_RACES_PLAN.quick.roundTo, 5_000, 'Quick: 5,000-race buckets');
	t.equal(TIME_AS_RACES_PLAN.quick.floor, 40_000, 'Quick: the low-rate floor');
	t.equal(TIME_AS_RACES_PLAN.standard.bias, 1.396, 'Standard: the forked checkpoint overpredicts by 39.6 percent');
	t.equal(TIME_AS_RACES_PLAN.standard.worthRaces, 10_425, 'Standard: the measured worth tail');
	t.equal(TIME_AS_RACES_PLAN.standard.reserveMs, 6_000, 'Standard: 2 percent of 300 s');
	t.equal(TIME_AS_RACES_PLAN.standard.roundTo, 5_000, 'Standard: 5,000-race buckets');
	t.equal(TIME_AS_RACES_PLAN.standard.floor, 200_000, 'Standard: the research floor');
	t.equal(TIME_AS_RACES_PLAN.thorough.floor, 450_000, 'Thorough: keeps the floor to budget ratio');
	for (const p of ['quick', 'standard', 'thorough'] as const) {
		t.equal(TIME_AS_RACES_PLAN[p].hardStopFactor, 1.5, `${p}: a half-limit hard stop`);
		t.equal(TIME_AS_RACES_PLAN[p].wallTolerance, 1.03, `${p}: a projection 3 percent past the wall acts`);
		t.equal(TIME_AS_RACES_PLAN[p].wallTarget, 0.99, `${p}: a reprice aims at 99 percent of the limit`);
		t.equal(TIME_AS_RACES_PLAN[p].wallMinRemainingRaces, 10_000, `${p}: under 10k search races ends the search`);
		t.equal(TIME_AS_RACES_PLAN[p].wallGrowBelow, 0.95, `${p}: a finish under 95 percent grows at a restart end`);
		t.equal(TIME_AS_RACES_PLAN[p].wallGrowthCap, 1.35, `${p}: growth stops at 135 percent of the Stage B budget`);
		t.equal(TIME_AS_RACES_PLAN[p].wallMinGrowthRaces, 5_000, `${p}: and a growth under 5k races is skipped`);
	}
	t.equal(WALL_MIN_SAMPLE_RACES, 25_000, 'a climb rate needs 25,000 races');
	t.equal(WALL_MIN_SAMPLE_MS, 15_000, 'and 15 seconds');
	t.end();
});

test('the projection reproduces the forked lane checkpoints', t => {
	// Standard: Stage 0 plus Stage B on career B, forked, 9,100 evaluations in
	// 5.10 s, limit 300 s, 5 builds at the 2,000-seed count cap.
	const s = projectRaceBudget(TIME_AS_RACES_PLAN.standard, { races: 9_100, elapsedMs: 5_100, limitMs: 300_000, tailRaces: 10_000 });
	t.equal(s.usable, true, 'Standard: above the floor');
	t.equal(s.reason, 'ok', 'the reason says so');
	t.equal(s.ratePerSecond, (9_100 / 5_100) * 1000, 'the rate is races over the measured wall');
	t.equal(s.budget, 340_000, 'Standard: the checkpoint prices to 340,000 races');
	t.equal(s.budget % TIME_AS_RACES_PLAN.standard.roundTo, 0, 'rounded down to the bucket');
	t.equal(s.tailRaces, 20_425, 'the count tail is the verify seeds plus the worth reserve');
	t.ok(s.reserveRaces > 0, 'the reserve is priced at the measured rate');
	t.ok(s.correctedTotal < s.projectedTotal, 'the bias correction lowers the total');
	// Quick: 9,100 evaluations in 5.02 s of a 60 s limit, 4 builds at its 800 cap.
	const q = projectRaceBudget(TIME_AS_RACES_PLAN.quick, { races: 9_100, elapsedMs: 5_022, limitMs: 60_000, tailRaces: 4_000 });
	t.equal(q.usable, true, 'Quick: above the floor');
	t.equal(q.budget, 70_000, 'Quick: the checkpoint prices to 70,000 races');
	t.equal(q.tailRaces, 8_000, 'Quick: its own verify and worth tail');
	t.end();
});

test('the projection moves the way the inputs do', t => {
	const plan = TIME_AS_RACES_PLAN.standard;
	const base = { races: 9_100, elapsedMs: 7_820, limitMs: 300_000, tailRaces: 10_000 };
	const at = (over: Partial<typeof base>) => projectRaceBudget(plan, { ...base, ...over });
	const b = at({}).budget;
	t.ok(at({ races: 12_000 }).budget > b, 'more races in the same wall raises the budget');
	t.ok(at({ elapsedMs: 9_000 }).budget < b, 'a slower pipeline lowers it');
	t.ok(at({ limitMs: 600_000 }).budget > b, 'a longer limit raises it');
	t.ok(at({ tailRaces: 40_000 }).budget < b, 'a bigger tail lowers it');
	t.ok(projectRaceBudget({ ...plan, bias: 2 }, base).budget < b, 'a bigger bias correction lowers it');
	t.ok(projectRaceBudget({ ...plan, safety: 0.5 }, base).budget < b, 'a smaller safety factor lowers it');
	t.ok(projectRaceBudget({ ...plan, reserveMs: 30_000 }, base).budget < b, 'a bigger reserve lowers it');
	t.end();
});

test('a projection under the floor falls back', t => {
	const plan = TIME_AS_RACES_PLAN.standard;
	const low = projectRaceBudget(plan, { races: 1_000, elapsedMs: 20_000, limitMs: 300_000, tailRaces: 10_000 });
	t.equal(low.usable, false, 'the budget is under the floor');
	t.equal(low.reason, 'below-floor', 'and says why');
	t.equal(low.budget, 0, 'nothing to spend');
	const none = projectRaceBudget(plan, { races: 0, elapsedMs: 0, limitMs: 300_000, tailRaces: 10_000 });
	t.equal(none.usable, false, 'no rate at all is not usable');
	t.equal(none.ratePerSecond, 0, 'zero rate');
	// The floor itself is usable, one bucket under it is not.
	const synthetic = { ...plan, bias: 1, worthRaces: 0, reserveMs: 0, safety: 1, floor: 200_000 };
	const exactly = projectRaceBudget(synthetic, { races: 200_000, elapsedMs: 1_000, limitMs: 1_000, tailRaces: 0 });
	t.equal(exactly.budget, 200_000, 'exactly the floor');
	t.equal(exactly.usable, true, 'is usable');
	const under = projectRaceBudget(synthetic, { races: 199_999, elapsedMs: 1_000, limitMs: 1_000, tailRaces: 0 });
	t.equal(under.budget, 195_000, 'one race under rounds to the bucket below');
	t.equal(under.usable, false, 'and falls back');
	t.end();
});

test('the conversion is requested only where it can run', t => {
	withFlag(undefined, () => {
		t.equal(timeAsRacesRequested(STANDARD), true, 'a timed Standard run converts by default');
		t.equal(timeAsRacesRequested(effortConfig('quick')), false, 'Quick keeps the shipped timed schedule');
		t.equal(timeAsRacesRequested(effortConfig('thorough')), false, 'so does Thorough');
		t.equal(forkRacesEnabled(STANDARD), true, 'the fork gate opens for the count schedule it will run');
		t.equal(forkRacesEnabled(effortConfig('quick')), false, 'and stays closed on the timed schedule');
	});
	withFlag(true, () => {
		const custom = effortConfig('custom');
		t.equal(timeAsRacesRequested(effortConfig('quick')), true, 'the override prices a timed Quick run');
		t.equal(timeAsRacesRequested(effortConfig('thorough')), true, 'and a timed Thorough run');
		t.equal(timeAsRacesRequested(STANDARD_COUNT), false, 'an explicit count run has nothing to price');
		t.equal(timeAsRacesRequested(UNTIL_STOPPED), false, 'Until stopped has no limit');
		t.equal(timeAsRacesRequested(custom), false, 'Custom has no count counterpart');
		t.equal(timeAsRacesRequested({ ...STANDARD, raceBudget: 50_000 }), false, 'a timed run already given a budget');
		t.equal(timeAsRacesRequested(undefined), false, 'no effort');
		t.equal(forkRacesEnabled(STANDARD), true, 'the fork gate opens for the count schedule it will run');
	});
	withFlag(false, () => {
		t.equal(timeAsRacesRequested(STANDARD), false, 'the override turns the Standard default off');
		t.equal(forkRacesEnabled(STANDARD), false, 'and stays closed with the flag off');
	});
	t.end();
});

test('the count schedule is the count preset with the timed tunables kept', t => {
	const s = countSchedule(STANDARD, 250_000);
	t.equal(s.raceBudget, 250_000, 'the projected budget');
	t.equal(s.timeBudgetMs, Infinity, 'no clock');
	t.equal(s.gSeedsMin, 2_000, 'the count verify floor');
	t.equal(s.gSeedsCap, 2_000, 'the count verify cap');
	t.equal(s.concurrentRestarts, false, 'restarts stay sequential');
	t.equal(s.climbRaces, STANDARD.climbRaces, 'the climb budget is unchanged');
	t.equal(s.deltaMinL, STANDARD.deltaMinL, 'the rest of the preset is unchanged');
	t.equal(s.preset, 'standard', 'same preset name');
	t.ok(isCountEffort(s), 'it is a count effort');
	const tuned = countSchedule(applyTuning(STANDARD, { verifySeeds: 800, contribSeeds: 500, buildsShown: 5 }), 250_000);
	t.equal(tuned.gSeedsMin, 800, 'a user verify setting survives the conversion');
	t.equal(tuned.gSeedsCap, 3_200, 'and so does its cap');
	t.equal(tuned.contribSeeds, 500, 'as do the worth races');
	const q = countSchedule(effortConfig('quick'), 60_000);
	t.equal(q.gSeedsMin, 700, 'Quick takes its own count verify floor');
	t.equal(q.timeBudgetMs, Infinity, 'and no clock');
	t.end();
});

// The wall reprice: a climb-lane rate projects the finish. The shrink path is
// the in-climb guard (growth off); the growth path is a restart-end check.
// The fixture's target is 0.97 so the arithmetic is easy to check, while the
// plan's 0.99 and 1.03 are pinned above.
const wallBase = {
	limitMs: 100_000, elapsedMs: 40_000, racesUsed: 20_000, budget: 60_000,
	tailRaces: 10_000, ratePerSecond: 1_000,
	tolerance: 1.03, target: 0.97, roundTo: 1_000, minRemainingRaces: 10_000,
	growBelow: 0, maxBudget: 60_000, minGrowthRaces: 5_000,
};
const wall = (over: Partial<typeof wallBase>) => repriceForWall({ ...wallBase, ...over });

test('a projection inside the wall leaves the budget alone', t => {
	const r = wall({});
	t.equal(r.repriced, false, 'no reprice');
	t.equal(r.ended, false, 'no end');
	t.equal(r.budget, 60_000, 'same budget');
	t.equal(r.remainingRaces, 40_000, 'same remaining work');
	t.equal(r.projectedFinishMs, 90_000, '40 s of wall plus 50,000 races at 1,000/s');
	// Exactly the tolerance is still inside: 40 s + 63,000 races at 1,000/s.
	const edge = wall({ budget: 73_000 });
	t.equal(edge.projectedFinishMs, 103_000, 'the projection is exactly limit × 1.03');
	t.equal(edge.repriced, false, 'the boundary does not act');
	const over = wall({ budget: 74_000 });
	t.equal(over.projectedFinishMs, 104_000, 'one bucket more is past it');
	t.equal(over.repriced, true, 'so it reprices');
	t.end();
});

test('a reprice aims at the target and rounds down', t => {
	const r = wall({ budget: 74_000 });
	t.equal(r.budget, 67_000, '20,000 used plus (97 - 40) s × 1,000/s minus the 10,000 tail, rounded down');
	t.equal(r.remainingRaces, 47_000, 'the search keeps 47,000 races');
	t.ok(r.budget % 1_000 === 0, 'the budget is on the bucket');
	const noisy = wall({ budget: 74_000, ratePerSecond: 1_010 });
	t.equal(noisy.budget, 67_000, 'a rate that does not land on the bucket rounds down');
	t.end();
});

test('the tail is priced into the projection and the reprice', t => {
	const withTail = wall({ tailRaces: 30_000 });
	t.equal(withTail.projectedFinishMs, 110_000, 'the bigger tail pushes the projection past the wall');
	t.equal(withTail.repriced, true, 'so the check acts');
	t.equal(withTail.budget, 47_000, 'and keeps (97 - 40) s × 1,000/s minus the 30,000 tail');
	t.end();
});

test('too little room ends the search instead of shrinking it', t => {
	// 60 s in at 300/s: the target wall pays for 11,100 races, and the 10,000
	// tail leaves 1,100, under the minimum, so the search ends.
	const r = wall({ elapsedMs: 60_000, budget: 80_000, ratePerSecond: 300 });
	t.equal(r.repriced, true, 'the budget is cut to what has already run');
	t.equal(r.ended, true, 'the search ends');
	t.equal(r.budget, 20_000, 'the budget equals the races already used');
	t.equal(r.remainingRaces, 0, 'no search races left');
	t.equal(wall({ ratePerSecond: 0 }).repriced, false, 'no rate, no check');
	t.equal(wall({ ratePerSecond: 0 }).projectedFinishMs, Infinity, 'and no projection');
	// Already past the wall: the target is behind the clock, so nothing is left.
	const late = wall({ elapsedMs: 105_000, budget: 20_000 });
	t.equal(late.ended, true, 'a run already past the wall ends');
	t.equal(late.remainingRaces, 0, 'with no search races');
	t.end();
});

test('the reprice only shrinks, across a falling rate', t => {
	const first = wall({ elapsedMs: 40_000, racesUsed: 20_000, budget: 200_000, ratePerSecond: 800 });
	t.equal(first.budget, 55_000, 'the first check cuts the 200,000 budget');
	const second = repriceForWall({
		...wallBase, elapsedMs: 50_000, racesUsed: 30_000, budget: first.budget, ratePerSecond: 600,
	});
	t.equal(second.budget, 48_000, 'a lower rate cuts it again');
	t.ok(second.budget < first.budget, 'the budget never grows');
	for (const rate of [200, 400, 800, 1_200, 2_000]) {
		const r = wall({ ratePerSecond: rate });
		t.ok(r.budget <= wallBase.budget, `rate ${rate}: the budget is at most the old one`);
		t.ok(r.budget >= wallBase.racesUsed, `rate ${rate}: the budget covers the races already run`);
	}
	t.end();
});

test('a short finish grows the budget at a restart end', t => {
	// 40 s in, 20,000 used, 60,000 budget, a 10,000 tail at 1,000/s: 90 s
	// projected, so the 97 s target affords 47,000 more search races.
	const r = wall({ growBelow: 0.95, maxBudget: 100_000 });
	t.equal(r.repriced, true, 'the budget moves');
	t.equal(r.grew, true, 'upward');
	t.equal(r.budget, 67_000, 'to 67,000 races');
	t.equal(r.remainingRaces, 47_000, 'the search keeps the extra 47,000');
	t.equal(wall({}).repriced, false, 'the in-climb guard never grows');
	// Inside the growth band (95 s or more) nothing moves.
	const inside = wall({ growBelow: 0.95, maxBudget: 100_000, ratePerSecond: 900 });
	t.ok(inside.projectedFinishMs >= 95_000, 'the projection is inside the band');
	t.equal(inside.repriced, false, 'no growth');
	// A projection just under the band pays for only 2,000 more races, under
	// the 5,000 minimum, so the restart boundary is not created for it.
	const tiny = wall({ budget: 64_000, growBelow: 0.95, maxBudget: 100_000 });
	t.equal(tiny.projectedFinishMs, 94_000, 'just short of the band');
	t.equal(tiny.repriced, false, 'the 3,000-race growth is skipped');
	// The growth cap binds before the wall's affordability.
	const capped = wall({ growBelow: 0.95, maxBudget: 65_000 });
	t.equal(capped.budget, 65_000, 'capped at 65,000');
	t.equal(capped.remainingRaces, 45_000, 'with 45,000 search races left');
	// And the grown budget still targets the wall, not the cap.
	t.ok(capped.budget < 67_000, 'the cap is below the affordable budget');
	t.end();
});

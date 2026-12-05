/**
 * Timed mode as a rate-estimated count budget (PERF-PLAN "Phase 4 research
 * round 3"). A timed preset's schedule is three shallow restarts cut by the
 * clock, and the count schedule's one deep restart measured +0.0925 L (t 4.00,
 * 7 of 8 seeds) at less wall on the same tree. This module prices a timed
 * preset's limit in races, so a run that starts timed can switch to the count
 * schedule with the budget its own measured rate affords.
 *
 * The first budget is read at the end of Stage B's screening. On the forked
 * lane that the count schedule uses, the fork bundles those screening batches
 * far more than the climb, so the checkpoint's projection overpredicts a
 * Standard run's final total by 39.6 percent (4 seeds, SD 3.6) and a Quick
 * run's by 19.8 percent (4 seeds, SD 10.3). The projection is divided by the
 * measured bias. The budget then subtracts the count schedule's tail (verify
 * seeds plus a worth reserve), subtracts a safety reserve in races, applies the
 * safety factor and rounds down. A budget under the preset's floor falls back
 * to the shipped timed schedule.
 *
 * That first budget is provisional. The screening rate barely moves with
 * thread count while the climb does, so a run priced at 6 threads can overrun
 * its wall by 15 percent (PERF-PLAN Phase 4 iteration 1). Once a counted
 * restart has climbed, the run has a steady-state rate on the climb lane. The
 * remaining budget is repriced from that rate. A projection past the limit by
 * more than the tolerance shrinks the budget so the search ends at the limit
 * instead of at the 1.5x hard stop, and a projection with no room left ends
 * the search. The same check runs inside a climb, so the first restart cannot
 * run the wall out before a restart boundary. At a restart end a projection
 * short of the target grows the budget toward it, capped at the Stage B
 * projection times the growth cap and only when the growth pays for another
 * start, since growing a climb only extends the basin it is already in.
 *
 * On for Standard by default: its confirmation A/B held on both careers
 * (+0.0387 L on career B, +0.0011 L on career A, every converted wall within
 * 6 percent of the limit). Quick's A/B lost on career A and Thorough has none,
 * so those keep the shipped timed schedule. globalThis.OPT_TIME_AS_RACES
 * overrides the preset's default for a run.
 */

/** Timed presets that have a count counterpart to switch to. */
export type TimeAsRacesPreset = 'quick' | 'standard' | 'thorough';

export interface TimeAsRacesPlan {
	/** Earliest elapsed time the rate may be read, in ms. The run reads it at
	 *  the first gate after this, which for Standard is the end of Stage B. */
	warmupMs: number;
	/** The measured ratio of the projection to the run's final total. Above 1
	 *  the projection overpredicts and the budget is divided by it. Measured on
	 *  the forked lane at the Stage B checkpoint: Standard 1.396 (4 seeds, SD
	 *  3.6), Quick 1.198 (4 seeds, SD 10.3). */
	bias: number;
	/** The count schedule's worth races, the part of its tail the budget sets
	 *  aside beyond the verify seeds. Measured from the count calibration. */
	worthRaces: number;
	/** Wall-clock reserve in ms, converted to races at the measured rate. */
	reserveMs: number;
	/** Applied to everything above, so a projection error does not overrun. */
	safety: number;
	/** Downward rounding step for the budget. */
	roundTo: number;
	/** Below this the run keeps the shipped timed schedule. */
	floor: number;
	/** Hard wall stop as a multiple of the preset's limit, once converted. */
	hardStopFactor: number;
	/** A climb-lane projection past limit × this shrinks the budget. A few
	 *  percent of slack keeps a noisy sample from cutting a run that lands
	 *  inside the wall. */
	wallTolerance: number;
	/** What a repriced budget aims to finish at, as a fraction of the limit.
	 *  Below the tolerance so one reprice lands inside the clause. */
	wallTarget: number;
	/** A reprice that leaves less search than this ends the search and goes to
	 *  Stage G, since a shorter restart cannot change the recommendation. */
	wallMinRemainingRaces: number;
	/** A finish projected under limit × this grows the budget toward the
	 *  target. The check runs at restart ends only: growth after the first
	 *  restart buys another start, while growing a climb extends the same
	 *  basin. */
	wallGrowBelow: number;
	/** The largest budget a restart-end reprice may grow to, as a multiple of
	 *  the Stage B projection. */
	wallGrowthCap: number;
	/** A growth smaller than this is not worth a new restart boundary. */
	wallMinGrowthRaces: number;
}

/** The presets that price their limit in races by default. Standard only: its
 *  confirmation A/B held on both careers, Quick's lost on career A (PERF-PLAN
 *  Phase 4, Quick conversion plus leader pick) and Thorough has no A/B. */
export const TIME_AS_RACES_DEFAULT_PRESETS: readonly TimeAsRacesPreset[] = ['standard'];

/** Whether a preset converts before the run's override. */
export function timeAsRacesDefault(preset: string): boolean {
	return (TIME_AS_RACES_DEFAULT_PRESETS as readonly string[]).includes(preset);
}

/** The flag for one preset, overridable per run. */
export function timeAsRacesOn(preset: string): boolean {
	const v = (globalThis as { OPT_TIME_AS_RACES?: unknown }).OPT_TIME_AS_RACES;
	return typeof v === 'boolean' ? v : timeAsRacesDefault(preset);
}

/**
 * Per-preset pricing. Standard and Quick are measured on this tree's forked
 * lane, 4 seeds each. The tails come from the N19 count calibration (Standard:
 * 5 builds at 2,000 seeds plus 10,425 worth races. Quick: 4,000 verify plus
 * 4,000 worth, against the 8,388-race count tail N19 measured). Thorough has
 * no A/B, so its bias is Standard's and its floor keeps the research's ratio to
 * the count budget. The floors come from the low-rate measurements reported in
 * the plan.
 */
export const TIME_AS_RACES_PLAN: Record<TimeAsRacesPreset, TimeAsRacesPlan> = {
	quick: {
		warmupMs: 5_000, bias: 1.198, worthRaces: 4_000, reserveMs: 4_800,
		safety: 0.97, roundTo: 5_000, floor: 40_000, hardStopFactor: 1.5,
		wallTolerance: 1.03, wallTarget: 0.99, wallMinRemainingRaces: 10_000,
		wallGrowBelow: 0.95, wallGrowthCap: 1.35, wallMinGrowthRaces: 5_000,
	},
	standard: {
		warmupMs: 5_000, bias: 1.396, worthRaces: 10_425, reserveMs: 6_000,
		safety: 0.97, roundTo: 5_000, floor: 200_000, hardStopFactor: 1.5,
		wallTolerance: 1.03, wallTarget: 0.99, wallMinRemainingRaces: 10_000,
		wallGrowBelow: 0.95, wallGrowthCap: 1.35, wallMinGrowthRaces: 5_000,
	},
	thorough: {
		warmupMs: 5_000, bias: 1.396, worthRaces: 25_000, reserveMs: 24_000,
		safety: 0.97, roundTo: 25_000, floor: 450_000, hardStopFactor: 1.5,
		wallTolerance: 1.03, wallTarget: 0.99, wallMinRemainingRaces: 10_000,
		wallGrowBelow: 0.95, wallGrowthCap: 1.35, wallMinGrowthRaces: 5_000,
	},
};

/** A climb-lane sample smaller than this is too noisy to reprice on: the first
 *  waves are the slowest and run about 20 percent under the climb's own mean
 *  (the iteration-2 smoke trimmed a 315,000-race budget to 281,749 on a 10,000
 *  race sample at 931/s and finished at 265 s). The guard waits for a sample
 *  that has the mean in it. */
export const WALL_MIN_SAMPLE_RACES = 25_000;
export const WALL_MIN_SAMPLE_MS = 15_000;

/** The plan for a timed preset, or null when it has no count counterpart. */
export function timeAsRacesPlan(preset: string): TimeAsRacesPlan | null {
	return (TIME_AS_RACES_PLAN as Record<string, TimeAsRacesPlan | undefined>)[preset] ?? null;
}

export interface TimeAsRacesBudget {
	/** The budget is usable (at or above the floor). */
	usable: boolean;
	reason: 'ok' | 'below-floor';
	races: number;
	elapsedMs: number;
	/** Measured evaluations per second. */
	ratePerSecond: number;
	/** rate × limit, the projection before the bias correction. */
	projectedTotal: number;
	/** The projection after the bias correction: what the limit should buy. */
	correctedTotal: number;
	/** What the projection set aside beyond the verify seeds. */
	tailRaces: number;
	reserveRaces: number;
	/** The search budget the projection chose, rounded down. It stays on the
	 *  result when it is under the floor, so the A/B can read what was rejected. */
	budget: number;
}

/**
 * Price the time limit in races. `tailRaces` is the count schedule's verify
 * tail ((shortlist + reference) × gSeedsCap), the worth reserve comes from the
 * plan. Pure so the projection can be tested without a run.
 */
export function projectRaceBudget(
	plan: TimeAsRacesPlan,
	input: { races: number; elapsedMs: number; limitMs: number; tailRaces: number },
): TimeAsRacesBudget {
	const races = Math.max(0, input.races);
	const elapsedMs = Math.max(0, input.elapsedMs);
	const ratePerSecond = elapsedMs > 0 ? (races / elapsedMs) * 1000 : 0;
	const projectedTotal = ratePerSecond * (Math.max(0, input.limitMs) / 1000);
	const correctedTotal = plan.bias > 0 ? projectedTotal / plan.bias : projectedTotal;
	const tailRaces = Math.max(0, input.tailRaces) + Math.max(0, plan.worthRaces);
	const reserveRaces = ratePerSecond * (Math.max(0, plan.reserveMs) / 1000);
	const raw = Math.max(0, correctedTotal - tailRaces - reserveRaces) * plan.safety;
	const budget = plan.roundTo > 0 ? Math.floor(raw / plan.roundTo) * plan.roundTo : Math.floor(raw);
	const usable = ratePerSecond > 0 && budget >= plan.floor;
	return {
		usable, reason: usable ? 'ok' : 'below-floor',
		races, elapsedMs, ratePerSecond, projectedTotal, correctedTotal,
		tailRaces, reserveRaces, budget,
	};
}

export interface WallRepriceInput {
	/** The preset's wall in ms. */
	limitMs: number;
	/** Wall elapsed since the run started. */
	elapsedMs: number;
	/** Evaluations since the run started, the absolute counter the count
	 *  schedule's race budget is measured on. */
	racesUsed: number;
	/** The budget in force before this check. */
	budget: number;
	/** Verify seeds plus the worth reserve still to run after the search. */
	tailRaces: number;
	/** The measured climb-lane rate in evaluations per second. */
	ratePerSecond: number;
	/** Act when the projection is past limit × tolerance. */
	tolerance: number;
	/** Aim the repriced budget at limit × target. */
	target: number;
	/** Round the new budget down to this step. */
	roundTo: number;
	/** A reprice leaving less search than this ends the search. */
	minRemainingRaces: number;
	/** A finish projected under limit × this grows the budget toward the
	 *  target. 0 disables growth, which is what the in-climb guard passes. */
	growBelow: number;
	/** The largest budget a growth may reach. */
	maxBudget: number;
	/** A growth smaller than this is not worth a new restart boundary. */
	minGrowthRaces: number;
}

export interface WallReprice {
	/** The budget changed. */
	repriced: boolean;
	/** The budget grew (repriced is true). */
	grew: boolean;
	/** The search has no useful races left and should go to Stage G. */
	ended: boolean;
	/** The budget to use (unchanged when `repriced` is false). */
	budget: number;
	/** The finish the measured rate projected at the old budget. */
	projectedFinishMs: number;
	/** Search races the new budget leaves (0 when `ended`). */
	remainingRaces: number;
}

/**
 * Reprice a converted run's remaining search from its measured climb rate. The
 * projection is the current wall plus the budget's remaining races and the
 * Stage G tail, at the climb-lane rate.
 *
 * Past limit × tolerance the budget shrinks to the target, and a remainder
 * under the minimum ends the search. Under limit × `growBelow` the budget
 * grows to what the target wall affords, capped at `maxBudget` and only when
 * the growth pays for a restart. The growth runs at restart ends only: a
 * bigger budget there buys another start, while growing a climb only extends
 * the basin it is already in. `maxBudget` is the Stage B projection times the
 * plan's growth cap, so an inflated climb sample cannot promise a budget the
 * wall was never priced for. Pure, so the guard's arithmetic is tested without
 * a run.
 */
export function repriceForWall(input: WallRepriceInput): WallReprice {
	const budget = Math.max(0, input.budget);
	const racesUsed = Math.max(0, input.racesUsed);
	const remaining = Math.max(0, budget - racesUsed);
	const projectedFinishMs = input.ratePerSecond > 0
		? Math.max(0, input.elapsedMs) + ((remaining + Math.max(0, input.tailRaces)) / input.ratePerSecond) * 1000
		: Infinity;
	const unchanged: WallReprice = { repriced: false, grew: false, ended: false, budget, projectedFinishMs, remainingRaces: remaining };
	if (!(input.ratePerSecond > 0)) return unchanged;
	const limitMs = Math.max(0, input.limitMs);
	const step = input.roundTo > 0 ? input.roundTo : 1;
	const targetMs = limitMs * input.target;
	const affordable = Math.max(0,
		((targetMs - Math.max(0, input.elapsedMs)) / 1000) * input.ratePerSecond - Math.max(0, input.tailRaces));
	if (projectedFinishMs <= limitMs * input.tolerance) {
		// Inside the band but short of the target: grow toward it when this is a
		// restart-end check and the growth pays for a restart boundary.
		if (!(input.growBelow > 0) || projectedFinishMs >= limitMs * input.growBelow) return unchanged;
		const grown = Math.min(Math.max(0, input.maxBudget), racesUsed + Math.floor(affordable / step) * step);
		if (grown - budget < input.minGrowthRaces) return unchanged;
		return { repriced: true, grew: true, ended: false, budget: grown, projectedFinishMs, remainingRaces: Math.max(0, grown - racesUsed) };
	}
	if (affordable < input.minRemainingRaces) {
		return { repriced: racesUsed < budget, grew: false, ended: true, budget: Math.min(budget, racesUsed), projectedFinishMs, remainingRaces: 0 };
	}
	const wanted = Math.min(budget, racesUsed + Math.floor(affordable / step) * step);
	return {
		repriced: wanted < budget, grew: false, ended: false, budget: wanted,
		projectedFinishMs, remainingRaces: Math.max(0, wanted - racesUsed),
	};
}


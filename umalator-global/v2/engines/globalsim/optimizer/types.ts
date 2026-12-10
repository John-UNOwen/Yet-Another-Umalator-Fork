/**
 * Skill-optimizer shared vocabulary (SKILL-OPTIMIZER-PLAN §12). Types only —
 * no stage logic, so every module (and the UI) can import this leaf.
 */

import type { ChartRaceConditions } from '../chart';
import type { MobPreset } from '../mobs';

export type ObjectiveKind =
	/** P(1st) — mean of 1[ℓ > 0]. Default. */
	| 'p1'
	/** Mean lead margin ℓ (lengths). */
	| 'meanLead'
	/** P(top 3) — the engine's finishOrder is 0-based (winner = 0, and
	 *  compact-parity pins the sign of ℓ against finishOrder === 0), so
	 *  top-3 is finishOrder ≤ 2. */
	| 'pTop3'
	/** Mean placing, LOWER is better (sign-flipped when ranking). */
	| 'meanPlacing'
	/** Mean length gain vs the user's current build (paired ℓ difference). */
	| 'gainVsCurrent';

export type AggregationKind = 'mean' | 'maximin' | 'blend';

export type EffortPreset = 'quick' | 'standard' | 'thorough' | 'untilStopped' | 'custom';

/** How an effort preset is bounded: by the clock, or by a fixed amount of work
 *  (count mode, a race budget with no time limit). */
export type EffortMode = 'timed' | 'count';

/** A scenario = one (mob preset, ground, weather, …) race setup (§6.3). */
export interface ScenarioSpec {
	id: string;
	label: string;
	conds: ChartRaceConditions;
	mobPreset: MobPreset;
}

/**
 * Per-seed, per-build measured value — what the transposition table stores
 * (~40 B; the full SeedCompactRecord's tail grid is consumed by leadMarginL
 * and dropped, §7.1). Null seed = the seed errored on the engine side.
 * The §G aggregatedEvaluator builds the same shape as a DERIVED view over a
 * scenario set, where the indicator fields hold the run's aggregation of the
 * per-scenario values (fractions) — noted on each field below.
 */
export interface SeedValue {
	/** Lead margin ℓ in lengths (metrics.leadMarginL); null when the record
	 *  predates bestRivalFinishTimeRaw — such seeds are unusable and dropped
	 *  from ℓ statistics (never coerced to 0). Win/top3/placing stay valid. */
	lead: number | null;
	/** 1 when finishOrder === 0 — the engine's finishOrder is 0-based (winner = 0).
	 *  A measured seed always holds 0 or 1; only the §G aggregated view
	 *  (search.ts aggregatedEvaluator) writes fractions here — the per-scenario
	 *  indicators combined by the run's aggregation. */
	win: number;
	/** 1 when finishOrder ≤ 2 (0-based finishOrder ⇒ top-3). Fractions only in
	 *  the §G aggregated view, like `win`. */
	top3: number;
	/** Human placing, 1-based (engine finishOrder + 1 ⇒ a win places 1, never 0). */
	placing: number;
	/** 1 when the HP bar ran empty mid-race (plain mean in the §G view). */
	hpEmpty: number;
	/** 1 when the runner rushed (plain mean in the §G view). */
	rushed: number;
}

export interface MeanSem {
	mean: number;
	/** Standard error of the mean (sd/√n); NaN when n < 2. */
	sem: number;
	n: number;
}

/**
 * Cache slot state: measured value, 'err' (engine-errored on this seed —
 * deterministic, never refetched), or null (not evaluated yet).
 */
export type SeedSlot = SeedValue | 'err' | null;

/**
 * §E per-build activation telemetry, folded from the compact records'
 * per-seed skillActivations maps (cache.ts). A skill's activation rate is
 * known from the races already run, not from extra ones. A skill id absent
 * from counts recorded zero activations over those seeds; that zero is what
 * the search's dead-skill rules read (search.ts).
 */
export interface ActivationTelemetry {
	/** Seeds of this build whose records carried per-skill counts. */
	seeds: number;
	/** Skill id → total activations over those seeds. */
	counts: Record<string, number>;
	/** Skill id → seeds on which it activated at least once. The rate shown
	 *  in the report is fired[id] / seeds (same rule as the skill chart). */
	fired: Record<string, number>;
}

export interface BuildStats {
	n: number;
	lead: MeanSem;
	win: MeanSem;
	top3: MeanSem;
	placing: MeanSem;
	hpEmpty: MeanSem;
	rushed: MeanSem;
}

/** A resolved candidate build: the skill ids SELECTED from the purchasable
 *  space (owned + fixed skills are implicit, space.ts owns the expansion). */
export type Selection = readonly string[];

export interface BuildRef {
	/** Simulation identity = sorted simulated skill ids joined (cache key core;
	 *  hints/costs never appear, §5). */
	id: string;
	selection: Selection;
}

/** Result row for one build, aggregated per the chosen objective/aggregation. */
export interface ScoredBuild {
	build: BuildRef;
	/** SP spent and left over (budget invariant: leftover ≥ 0). */
	sp: number;
	leftover: number;
	skillCount: number;
	/** Objective value on VERIFICATION seeds (final rows) or search seeds
	 *  (provisional rows) — the row says which via `provisional`. */
	obj: MeanSem;
	/** Secondary metrics (verification seeds on final rows). */
	stats?: BuildStats;
	/** Per-scenario objective values before aggregation (maximin bookkeeping). */
	perScenario?: { id: string; obj: MeanSem }[];
	provisional: boolean;
	/** Stage G tie flag vs the recommended build (CI of the pair diff contains 0). */
	tiedWithBest?: boolean;
	/** Final rows: what each skill of this build is worth (the build against
	 *  itself minus that skill), ordered like `build.selection`. */
	contributions?: SkillContribution[];
	/** Final rows: activation telemetry from the search races of this build. */
	activations?: ActivationTelemetry;
}

/** A paired difference the run already holds: the effect, its 95% interval and
 *  the shared seed count it rests on. */
export interface ContributionDiff {
	mean: number;
	ci95: [number, number];
	seeds: number;
}

/** What one skill of the recommended build is worth: that build against the
 *  same build without the skill, measured from the races the search already
 *  ran (its last round raced this neighbourhood), so it costs no extra races.
 *  A null row means that drop was never raced: pruned before its first race,
 *  or evicted from the cache. */
export interface SkillContribution {
	/** The skill option whose drop was measured. */
	id: string;
	/** Δ clipped lead in lengths, the currency the search decided on. */
	lead: ContributionDiff | null;
	/** Δ P(1st) as a fraction, same seeds, noisier. */
	win: ContributionDiff | null;
}

/** Live progress events for the anytime UI (P5). */
export interface OptimizerProgress {
	stage: 'noise' | 'screen' | 'knapsack' | 'incontext' | 'local' | 'verify' | 'done' | 'stopped';
	racesRun: number;
	racesPlanned: number;
	/** Current best (search seeds, provisional) — visible within ~20 s and ever-improving. */
	best?: ScoredBuild;
	elapsedMs: number;
	/** Time to the end of the run, the checking stage included. Missing while
	 *  nothing bounds the run (Until stopped, or no race budget and no finished
	 *  starting build to time). */
	etaMs?: number;
	/** The time limit, not the work left, ends the search: etaMs is the limit
	 *  plus the checking stage, and a longer limit would let it try more. */
	etaCapped?: boolean;
	/** Count mode: races still ahead, the search budget left plus Stage G's
	 *  estimate, so the pane can show a wait from the measured race rate.
	 *  Absent when nothing sets a race budget. */
	racesLeft?: number;
	note?: string;
}

/** Final outcome of one optimization run. */
export interface OptimizerResult {
	/** Recommended build (tie-break: most SP left, then fewer skills, §G). */
	best: ScoredBuild;
	/** Top builds incl. best, each with CIs and `tiedWithBest`. */
	shortlist: ScoredBuild[];
	noise: NoiseInfo;
	/** How many verification seeds actually ran (per scenario). */
	verificationSeeds: number;
	/** Seeds used by the search (reported honestly, never in the numbers). */
	searchSeedsPerScenario: number;
	/** True when Stop truncated the run (results are the short Stage G). */
	stoppedEarly: boolean;
	/** §C certificate: every feasible N1 move (drop, add, swap, 2-for-1, 1-for-2)
	 *  had its upper confidence bound on Δ vs the recommendation below δ_min. */
	certified1MovePeak: boolean;
	/** §C certificate: the N2 screen (2-for-2 swaps among the 8 lowest-value owned
	 *  × the 8 best free options) was also screened clean. */
	certified2MovePeak: boolean;
	/** ℓ-rank vs P(1st)-rank agreement on the shortlist (plan §6.1 debug log). */
	orderingCorrelation?: number;
	/** §E: activation telemetry of the recommended build, folded from the
	 *  search races already run (no extra races). The pane shows each skill's
	 *  rate fired/seed next to it and flags one under 5%. Absent when the
	 *  engine reported no activation counts. */
	bestActivations?: ActivationTelemetry;
	/** Per-skill worth of the recommendation, read from the search races already
	 *  run (no extra races). Ordered like `best.build.selection`. Absent when
	 *  the run had nothing to read. */
	contributions?: SkillContribution[];
	/** gainVsCurrent: the user's current build, verified on the same seeds as
	 *  the rows. Reported here instead of as a row, unless it won. */
	reference?: ScoredBuild;
	/** The objective was a rate (P(1st) or P(top 3)) that came out exactly 0 for
	 *  every verified build, so the rows were ordered and tied by the lead
	 *  instead. The row scores still show the objective. */
	rankedByLead?: boolean;
	/** The §C climb over the run: its mode (SearchInput.climb), the largest
	 *  target gain a race wave used (δ_min on the certify climb), and how many
	 *  waves, adoptions and patience stops it had. */
	climbStats?: { mode: 'race' | 'certify'; targetL: number; waves: number; adoptions: number; stalls: number };
	/** Each restart's climb end, in restart order (the polish included). A
	 *  measurement reads which restart reached the recommendation and how far
	 *  the ends sit apart, so restart diversity is visible without a rerun. */
	restartEnds?: { id: string; selection: string[] }[];
	/** Starting builds: asked for (the preset's restarts), distinct after the
	 *  knapsack dropped duplicates, and begun before the budget, the clock or
	 *  Stop ended the search. Absent when the run stopped before Stage C. */
	starts?: { asked: number; distinct: number; ran: number };
	/** What bounded the run and where it came from: the mode (a clock or a race
	 *  budget), the preset and the run seed, so a saved or shared result can be
	 *  reproduced. The seed is absent when the caller ran without one. A timed
	 *  preset priced in races reports `count` here, with the final budget (after
	 *  any wall reprice) and the steady rate it chose, and the full projection
	 *  in `timeAsRaces`. */
	run?: { mode: EffortMode; preset: EffortPreset; seed?: number; raceBudget?: number; ratePerSecond?: number };
	/** `OPT_TIME_AS_RACES`: the timed preset's limit priced in races. Present on
	 *  a run that measured its rate. A run below the floor records the
	 *  projection and keeps the timed schedule (`converted` false). */
	timeAsRaces?: TimeAsRacesRunInfo;
}

/** One timed run's conversion to the count schedule (PERF-PLAN Phase 4 round
 *  3). The projection is the pure timeAsRaces.ts arithmetic on the rate the
 *  run measured after Stage B's screening. */
export interface TimeAsRacesRunInfo {
	/** The timed preset that was priced. */
	preset: EffortPreset;
	converted: boolean;
	reason: 'ok' | 'below-floor';
	/** Evaluations and wall time the rate rests on. */
	races: number;
	elapsedMs: number;
	ratePerSecond: number;
	/** rate × limit, before the measured bias correction. */
	projectedTotal: number;
	/** After the bias correction: what the limit should buy. */
	correctedTotal: number;
	/** Verify races plus the worth reserve the budget set aside. */
	tailRaces: number;
	reserveRaces: number;
	/** The search budget the projection chose, rounded down. */
	budget: number;
	/** The preset's fallback floor. */
	floor: number;
	/** Wall-clock hard stop, set once converted, in ms after the start. */
	hardStopMs?: number;
	/** The hard stop ended the search (Stage G still ran its floor). */
	stoppedByWall?: boolean;
	/** The climb-lane rate the wall guard last measured, in evaluations per
	 *  second. The screening rate above prices the first budget, this one
	 *  prices the rest of the run. */
	steadyRatePerSecond?: number;
	/** The budget in force after the last reprice. `budget` is the first
	 *  Stage B projection, this is what the search actually ran on. */
	finalBudget?: number;
	/** A wall check shrank the budget or ended the search. */
	repriced?: boolean;
	/** Every reprice, in order (the first restart's check and any in-climb
	 *  guard stop). The search after the last one is a plain count schedule on
	 *  `finalBudget`, so a rerun with that budget reproduces the work. */
	repricing?: TimeAsRacesRepricing[];
}

/** One wall check on a converted run (Phase 4 iteration 2). */
export interface TimeAsRacesRepricing {
	/** What asked for the check: the end of the first counted restart, the end
	 *  of a later one, a climb that projected past the wall, or a converted
	 *  Quick's polish (which samples its own, shorter window). */
	trigger: 'first-restart' | 'restart-end' | 'wall-guard' | 'polish';
	/** The budget moved toward the target wall: down from an overrun, or up
	 *  from a finish that would leave the wall unused. */
	direction: 'shrink' | 'grow';
	atMs: number;
	races: number;
	/** The rate the check sampled, in evaluations per second. */
	ratePerSecond: number;
	/** The rate the projection used when it differs from the sample: a
	 *  converted Quick's climb-lane sample is priced at the polish's share of
	 *  it, measured because the polish and the tail run slower than the climb. */
	pricedRatePerSecond?: number;
	/** Finish projected at the budget before the check. */
	projectedFinishMs: number;
	fromBudget: number;
	toBudget: number;
	tailRaces: number;
	/** The check left less than the minimum search, so the search ended. */
	ended: boolean;
}

/** §7.3 noise calibration output. */
export interface NoiseInfo {
	/** sd of per-seed ℓ of the base build. */
	sigmaLead: number;
	/** Mean per-seed ℓ of the base build (the §F clip's lower edge sits below it). */
	baseLead: number;
	/** Paired sd of ℓ differences (base vs single-skill variants); the §C
	 *  climb's ladder ceiling sizes from it (§D.4), and the pane prints it. */
	sigmaDeltaLead: number;
	baseP1: number;
	nSeeds: number;
	/** Smallest difference worth chasing that this σ resolves at the preset's
	 *  verification seed count (δ_min check, §7.3). */
	resolvedDeltaL: number;
}

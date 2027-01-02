/**
 * Search pipeline orchestration (SKILL-OPTIMIZER-PLAN §8). Stages B–D + F + G
 * live here; Stage A (book) ships with Phase 5 and Stage E (surrogate) plugs in
 * to the same loop. Everything measurable runs
 * through the evaluator (P7); every comparison is paired over identical seed
 * positions (P2); final numbers come only from the verification namespace (P3);
 * progress events make the run anytime (P5); all inputs are deterministic (P6).
 * With a time limit the race climb shares it out by the clock (restartDeadline),
 * so only a run without one repeats exactly.
 */

import { banditVsIncumbent, BanditOpts, BanditOutcome, betaOf, raceWave } from './bandit';
import {
	BANDIT_CHUNK_SIZE, BANDIT_MAX_ALIVE, BANDIT_RUNG_MIN_SEEDS, BANDIT_START_SEEDS, CLIMB_NMAX_FACTOR, CLIMB_PATIENCE, CLIMB_POLISH_LEVELS, CLIMB_POLISH_SHARE, CLIMB_STAGE_D_SHARE, CLIMB_TARGET_SEEDS, CLIMB_TARGET_SEEDS_MULTI, CLIMB_WIDTH_UNIT, CLIMB_WAVE,
	CONTRIB_SEEDS, countSchedule, DEAD_SKILL_MIN_SEEDS,
	EffortConfig, isCountEffort, KAPPA, KICKS_PER_VISIT, kickLevelOf, kickSizeRange, LAMBDA_MAXIMIN, PRUNE_KAPPA, SEQ_ADOPT_Z,
	SURROGATE_MIN_FIT, SURROGATE_MIN_R2, SURROGATE_PAIR_CAP, SURROGATE_PAIR_MIN_COOC, SURROGATE_REFIT_EVERY, timeAsRacesRequested,
} from './config';
import { POLISH_WALL_MIN_SAMPLE_MS, POLISH_WALL_MIN_SAMPLE_RACES, POLISH_WALL_TOLERANCE, projectRaceBudget, quickPolishFund, quickPolishOn, quickPolishPricedRate, quickPolishReserveRaces, repriceForWall, TimeAsRacesPreset, timeAsRacesPlan, WALL_MIN_SAMPLE_MS, WALL_MIN_SAMPLE_RACES } from './timeAsRaces';
import { BuildRefLite, calibrateNoise, objectiveOf, pairedOf, PairedDiff, SearchEvaluator, SEED_LIST_SIZE, statsOf } from './evaluator';
import { NS_SEARCH, NS_VERIFY } from './cache';
import { currentGpuFit, gpuOpenCostMs } from '../pool';
import { contributionsOf } from './contributions';
import { KnapGroup, mckpSolve, mckpSpreadStarts, mckpTopK } from './knapsack';
import { affordable, affordableAdds, assertFeasible, assertOnePerGroup, BuildSpace, costOf, OptOption, simIdentity } from './space';
import { fitSurrogate, SurrogateModel, SurrogateSample } from './surrogate';
import {
	ActivationTelemetry, AggregationKind, BuildStats, MeanSem, NoiseInfo, ObjectiveKind, OptimizerProgress,
	OptimizerResult, ScoredBuild, SeedSlot, SeedValue, TimeAsRacesRepricing, TimeAsRacesRunInfo,
} from './types';

/** F1: how much of the time left a branch batch must not spend, so it lands
 *  inside the deadline instead of holding Stage G past it. */
const BRANCH_BATCH_RESERVE_MS = 1_000;

/** Objective metric as a per-seed pick: a positive Δ must ALWAYS mean "better"
 *  (meanPlacing sign-flipped; gainVsCurrent reduces to lead under pairing —
 *  the shared reference build cancels). */
export function objPick(obj: ObjectiveKind): (v: SeedValue) => number | null {
	switch (obj) {
		case 'p1': return v => v.win;
		case 'meanLead': return v => v.lead;
		case 'pTop3': return v => v.top3;
		case 'meanPlacing': return v => -v.placing;
		case 'gainVsCurrent': return v => v.lead;
	}
}

// ── §F: the search currency ──────────────────────────────────────────────────

/**
 * §F: how far past 0 a per-seed lead still counts, as a multiple of the measured
 * σ(ℓ). P(1st) is Φ(μ/σ), so a build sitting 2.5 σ ahead of the field has a win
 * rate of 0.994: everything beyond that is a lead the objective cannot see, and
 * paying for it is the §F misalignment (mean ℓ rewarding winning bigger). The
 * clip starts there, and the whole band below it keeps ℓ's slope of 1.
 */
export const LEAD_CLIP_SIGMAS = 2.5;

/** Floor so a noise-free scenario cannot collapse the clip to zero width (at
 *  this width the currency is effectively the hard win indicator, which is what
 *  a noise-free scenario's P(1st) actually is). */
export const LEAD_CLIP_MIN_L = 0.05;

/**
 * §F: the win-rate search currency, the lead clipped to ±clipL. Inside the band it IS
 * ℓ, so every adoption test, the bandit's indifference zone and δ_min read the
 * same numbers they always did; outside it the credit stops growing, which is
 * where P(1st) stopped growing too. Monotone in the lead (non-decreasing,
 * strictly increasing inside the band), so the search can never prefer a
 * smaller lead at the same point.
 */
export function clipLeadL(leadL: number, clipL: number, floorL?: number): number {
	const c = Math.max(LEAD_CLIP_MIN_L, clipL);
	const lo = floorL == null ? -c : Math.min(-c, floorL);
	return leadL > c ? c : leadL < lo ? lo : leadL;
}

/** The clip width for a measured σ(ℓ) (§7.3). */
export function leadClipL(sigmaLeadL: number): number {
	return Math.max(LEAD_CLIP_MIN_L, LEAD_CLIP_SIGMAS * (Number.isFinite(sigmaLeadL) ? sigmaLeadL : LEAD_CLIP_MIN_L / LEAD_CLIP_SIGMAS));
}

/**
 * The clip's lower edge for a base build whose mean lead is `baseLeadL`: the
 * same width below the base as the band reaches below the finish line, and
 * never inside the band. A base at or ahead of the finish line keeps the band
 * as it was, and one a little behind it moves the edge by that much. A uma far behind the field would otherwise have
 * every seed of every build clipped to −clip, which leaves the search nothing
 * to rank: P(1st) is 0 for all of them, and the lead is the only signal that
 * points toward the finish line. Below the base it reads ℓ, so a build that
 * closes the gap is credited for it.
 */
export function leadFloorL(clipL: number, baseLeadL: number): number {
	const c = Math.max(LEAD_CLIP_MIN_L, clipL);
	return Number.isFinite(baseLeadL) ? Math.min(-c, baseLeadL - c) : -c;
}

/**
 * Which per-seed value the search screens, adopts and certifies against.
 *  - `aligned` (default, §F): the objective's own shape. The win-rate
 *    objectives (p1, pTop3) search the clipped lead, the handoff's other
 *    form, and the one the A/B acceptance supports: the smoothed win
 *    Φ(ℓ/τ) at a fixed τ = 0.5 L sits BELOW this race noise (σ(ℓ) ≈ 1.6 L),
 *    so it flattens the band where the objective still moves and lost hard
 *    P(1st) on 3 of 24 oracle instances (search.oracle.test.ts). P(top-3) has
 *    no lead threshold of its own (it turns on the 3rd rival, not the best
 *    one), so it gets the same clipped lead. The other objectives keep ℓ.
 *  - `lead`: ℓ for every objective, the pre-§F behaviour kept as the A/B arm
 *    of the acceptance test, and what a §G aggregated run uses, because there
 *    the currency has already been applied per scenario by the adapter.
 * A null lead (a record predating bestRivalFinishTimeRaw) stays null: the seed
 * is unusable, never a zero (§7.1).
 */
export type SearchCurrency = 'aligned' | 'lead';

export function searchPickOf(objective: ObjectiveKind, currency: SearchCurrency = 'aligned', clipL = Infinity, floorL?: number): (v: SeedValue) => number | null {
	if (currency === 'lead') return v => v.lead;
	switch (objective) {
		case 'p1':
		case 'pTop3': return v => (v.lead == null ? null : clipLeadL(v.lead, clipL, floorL));
		// meanLead / gainVsCurrent / meanPlacing: ℓ is still the currency (§6.1).
		default: return v => v.lead;
	}
}

/**
 * Aggregate a build's per-scenario objective means into one comparable value
 * (§6.4). Higher is always better (the caller's pick already sign-normalises).
 *  - mean: plain average across scenarios.
 *  - maximin: the worst scenario (robust "must not collapse anywhere").
 *  - blend: (1−λ)·mean + λ·min, λ = LAMBDA_MAXIMIN by default.
 * Empty input → −Infinity (an unmeasurable build loses, never wins).
 */
export function aggregateValues(values: readonly number[], aggregation: AggregationKind, lambda = LAMBDA_MAXIMIN): number {
	const v = values.filter(Number.isFinite);
	if (!v.length) return -Infinity;
	const mean = v.reduce((a, b) => a + b, 0) / v.length;
	if (aggregation === 'mean' || v.length === 1) return mean;
	const min = Math.min(...v);
	if (aggregation === 'maximin') return min;
	return (1 - lambda) * mean + lambda * min;
}

/**
 * §E dead skills: purchased options of this build whose recorded activation
 * count is zero over ≥ DEAD_SKILL_MIN_SEEDS measured seeds of the very same
 * build (telemetry folded from the compact records, cache.ts). Such a skill
 * never switched on, so the build minus it performs identically (paired
 * draws: only the skill's own draws differ and were never taken) while
 * costing SP. Returns [] when the build has no telemetry yet, so the rule
 * simply stands down on engines/pipelines that never report counts.
 */
function deadSkills(ev: SearchEvaluator, si: number, b: BuildRefLite): string[] {
	const t = ev.activations?.(NS_SEARCH, si, b.id);
	if (!t || t.seeds < DEAD_SKILL_MIN_SEEDS) return [];
	return b.selection.filter(id => !t.counts[id]);
}

/**
 * §E never-add: adding `id` to `b` is pointless when b itself (the build the
 * add would create) already has telemetry showing id never activated — the
 * zero is measured in that context, so a prerequisite-gated skill that fires
 * in richer builds stays a legal add there.
 */
function addKnownDead(ev: SearchEvaluator, si: number, b: BuildRefLite, id: string): boolean {
	const t = ev.activations?.(NS_SEARCH, si, b.id);
	return !!t && t.seeds >= DEAD_SKILL_MIN_SEEDS && !t.counts[id];
}

export interface SearchInput {
	space: BuildSpace;
	/** Scenario to optimize against. When `scenarioIdxs` is absent, this single
	 *  scenario is the whole scenario set (the common default, §6.3). */
	scenarioIdx: number;
	/** Scenario set for robustness (§6.3). With a mean aggregation each is
	 *  searched and the shortlists are merged and re-verified across all of them;
	 *  with maximin/blend one aggregated search runs over the whole set unless
	 *  `aggregatedSearch: false` (§G). Either way the recommendation aggregates
	 *  by `aggregation` (§6.4). Empty/omitted → [scenarioIdx]. */
	scenarioIdxs?: number[];
	/** Internal: the climb's first target seed count. The multi-scenario
	 *  planner sets the multi constant here, single-scenario runs leave it
	 *  unset: a multi run resolves less per seed and keeps the finer target. */
	climbTargetSeeds?: number;
	/** Internal: this scenario's share of the run's race budget. The
	 *  multi-scenario apart path splits one budget evenly, since each scenario
	 *  verifies before the next searches. Omitted everywhere else. */
	scenarioRaceBudget?: number;
	/** The run seed the evaluator races, recorded on the result so a saved run
	 *  can be reproduced. */
	runSeed?: number;
	objective: ObjectiveKind;
	aggregation: AggregationKind;
	effort: EffortConfig;
	/** §F: which per-seed currency the search decides on (default 'aligned').
	 *  'lead' runs the pre-§F search on ℓ for every objective — the A/B arm of
	 *  the acceptance test, and the mode a §G aggregated run uses because the
	 *  adapter has already applied the currency per scenario. */
	searchCurrency?: SearchCurrency;
	/**
	 * §G: with more than one scenario AND a maximin/blend aggregation, run ONE
	 * search on the aggregated objective (every candidate simulated in every
	 * scenario, Stage D and the §C climb adopting on the aggregated value)
	 * instead of searching each scenario apart and picking afterwards.
	 * Default true; false keeps the §6.3 per-scenario path.
	 */
	aggregatedSearch?: boolean;
	/** The user's current build (gainVsCurrent pairs against it). */
	current?: BuildRefLite;
	/** Stage A opening-book starts (§8 A): affordable prior builds used as extra
	 *  restart points. They only seed the search; every decision is still made
	 *  by simulation (P1). Affordability is re-checked against the current space. */
	bookStarts?: readonly string[][];
	/** `OPT_TIME_AS_RACES` for this run. Absent means the preset's own default,
	 *  which the flag overrides. The multi-scenario paths pass false: the time
	 *  limit belongs to the whole run, so each scenario pricing it in full would
	 *  run several limits over. */
	timeAsRaces?: boolean;
	/** Wider search, off by default. Starting builds are held further apart
	 *  and half come from a knapsack on shuffled values (mckpSpreadStarts), and
	 *  ILS kicks swap more skills the longer they keep failing (kickSizeRange),
	 *  also from peaks the climb could not certify. */
	wideSearch?: boolean;
	/** Seeds the shuffled starts (the run seed), so a wide run repeats. */
	wideSearchSeed?: number;
	/**
	 * The §C climb's round (default 'race').
	 *  - 'race': bandit.ts raceWave. The first move that passes the sequential
	 *    test and then a confirm test on positions it has not raced is
	 *    adopted, and moves are set aside under a target gain g that starts
	 *    where a no-gain move falls after ~400 seeds at the measured noise and
	 *    halves while the climb has room, down to δ_min. A climb that cannot
	 *    afford the rest of its neighbourhood stops after CLIMB_PATIENCE empty
	 *    waves and kicks from there. With a time limit the restarts share most
	 *    of it and the rest polishes the best restart end.
	 *  - 'certify': the certified climb as it was. Every wave ladders until
	 *    each move is ruled out under δ_min or reaches the ceiling, and kicks
	 *    follow only a certified peak. Kept as the A/B arm.
	 */
	climb?: 'race' | 'certify';
}

export interface SearchController {
	/** Stop pressed (UI): finish the current batch, then a short Stage G on top 3. */
	stop(): void;
	stopped(): boolean;
}

export function createController(): SearchController {
	let isStopped = false;
	return { stop: () => { isStopped = true; }, stopped: () => isStopped };
}

// A non-finite CI (one common seed: SEM undefined) proves nothing, so it is a
// tie — the same honest answer as no common seeds at all.
const isTie = (ci: [number, number]) => !(Number.isFinite(ci[0]) && Number.isFinite(ci[1])) || (ci[0] <= 0 && ci[1] >= 0);

/** Stage G measures the empty build for the "Buying nothing" line only when
 *  one more build at the verification seed count is at most 1% of the run. */
export const REFERENCE_MAX_SHARE = 0.01;
export function referenceAffordable(extraRaces: number, runRaces: number): boolean {
	return Number.isFinite(extraRaces) && Number.isFinite(runRaces) && extraRaces > 0 && runRaces > 0
		&& extraRaces <= runRaces * REFERENCE_MAX_SHARE;
}
/** §D.3 sequential-test bounds at SEQ_ADOPT_Z (config.ts): the adoption tests
 *  peek at a growing sample, so they use the corrected boundary, not 1.96. A
 *  diff under two common seeds has no SEM and never counts as significant. */
const seqLo = (d: PairedDiff): number => (d.n >= 2 && Number.isFinite(d.sem) ? d.mean - SEQ_ADOPT_Z * d.sem : -Infinity);
const seqHi = (d: PairedDiff): number => (d.n >= 2 && Number.isFinite(d.sem) ? d.mean + SEQ_ADOPT_Z * d.sem : Infinity);

/**
 * `OPT_LEADER_PICK`: Stage G recommends its verification leader, the build
 * with the best measured objective, instead of the most-SP-left build of the
 * leader's tie group. The SP-left rule then only breaks exact ties in that
 * objective. On for a timed run that converted to a race budget, where the
 * A/B gained +0.0436 L on career B and +0.0407 L on career A (PERF-PLAN
 * Phase 4 leader pick). Off for count mode: its replay of the same rule was
 * flat (+0.0091 L over 32 seeds, 4 cells below t -1). A timed run on its clock
 * keeps the shipped pick too. `globalThis.OPT_LEADER_PICK` overrides it for a
 * run.
 */
export function leaderPickOn(converted: boolean): boolean {
	const v = (globalThis as { OPT_LEADER_PICK?: unknown }).OPT_LEADER_PICK;
	return typeof v === 'boolean' ? v : converted;
}

/**
 * The Stage G recommendation from rows ranked by the measured objective
 * (`rows[0]` is the leader). Count mode and a timed run: the most SP left
 * inside the leader's tie group, then fewer skills (§G). A converted run
 * (`OPT_LEADER_PICK`): the leader itself, with the same SP-left order only
 * breaking exact ties in `keyOf`.
 */
export function chooseRecommendation(
	rows: ScoredBuild[], keyOf: (r: ScoredBuild) => number, spLeft: (a: ScoredBuild, b: ScoredBuild) => number,
	converted = false,
): ScoredBuild {
	const leader = rows[0];
	const group = leaderPickOn(converted)
		? rows.filter(r => keyOf(r) === keyOf(leader))
		: rows.filter(r => r.tiedWithBest || r.build.id === leader.build.id);
	return group.slice().sort(spLeft)[0];
}

/** Harness-gated trace (the oracle test toggles it for one instance). */
const dbg = (...a: unknown[]) => { if ((globalThis as any).OPT_DBG) console.error('[opt]', ...a); };

/** Harness-gated traces for the oracle tests (like OPT_DBG): every adoption
 *  (with its path: Stage D resolve/fallback, the §C climb, or a §E dead-skill
 *  sale, which is adopted without a test) and every restart's final build. */
const traceAdopt = (b: BuildRefLite, via: 'resolve' | 'fallback' | 'climb' | 'dead'): void => {
	const a = (globalThis as any).OPT_ADOPTIONS as { build: BuildRefLite; via: string }[] | undefined;
	if (a) a.push({ build: b, via });
};
const traceRestartEnd = (b: BuildRefLite): void => {
	const a = (globalThis as any).OPT_RESTART_ENDS as BuildRefLite[] | undefined;
	if (a) a.push(b);
};

/** §I.5: the bandit's prior from the surrogate — each candidate's predicted Δ
 *  vs the batch incumbent, SE from the COVARIANCE of that difference
 *  (predictDiff, §I.1). Unlike the ordering/acquisition use (gated on r2), the
 *  prior runs on the raw fit: its authority is its own posterior SE — a cut
 *  needs gain + κ·SE < δ_min, and an unidentified model has honest, wide SEs,
 *  so it self-silences instead of mispruning. Null (no opinion) when either
 *  build holds features the model never saw: a prior may only cut what it knows. */
function diffPrior(sm: SurrogateModel | null, inc: BuildRefLite): BanditOpts['prior'] {
	if (!sm) return undefined;
	const model = sm; // non-null for the closure
	return (b: BuildRefLite) => {
		if (!model.covers(b.selection) || !model.covers(inc.selection)) return null;
		const p = model.predictDiff(b.selection, inc.selection);
		return { gain: p.mean, se: p.se };
	};
}

/** A resolved build reference (identity + selection) for a selection. */
function buildRef(space: BuildSpace, selection: readonly string[]): BuildRefLite {
	return { id: simIdentity(space, selection), selection: [...selection] };
}

/**
 * §7.3: the builds the noise calibration reads, the cheapest affordable single
 * adds on top of the base build. Shared by the pipeline (which measures them)
 * and by the §G aggregated branch (which only re-reads them from the real
 * evaluator, so the reported σΔ(ℓ) stays a lead margin in lengths).
 */
function noiseVariantSelections(space: BuildSpace, cfg: EffortConfig): string[][] {
	const out: string[][] = [];
	for (const o of space.options.filter(o => !o.forced).sort((a, b) => a.cost - b.cost)) {
		if (out.length >= cfg.noiseVariants) break;
		if (affordable(space, [o.id])) out.push([o.id]);
	}
	return out;
}

/** Count measured (non-null, non-err) slots of a cached build. */
function filled(ev: SearchEvaluator, ns: string, si: number, b: BuildRefLite): number {
	let n = 0;
	for (const s of ev.slots(ns, si, b.id)) if (s != null && s !== 'err') n++;
	return n;
}

/** GPU-3: share of a Stage G batch the device takes, in whole requests. The
 *  device's server path measured 250 to 322 races/s on these batches against
 *  the 19-lane pool's 1,050 to 1,300, so 15 percent of the requests keeps the
 *  two lanes on one finishing time. Whole requests matter: splitting a
 *  request's positions multiplies the texts to prepare and drops the device to
 *  about 200 races/s. */
export const STAGE_G_DEVICE_SHARE = 0.15;

/** Give the device `share` of Stage G's requests and the CPU the rest. Whole
 *  requests only: both lanes then run the same build and seed shapes, and the
 *  records are the same races either way. One request always stays on the CPU. */
export function splitStageG(reqs: readonly EnsureReq[], share = STAGE_G_DEVICE_SHARE): [EnsureReq[], EnsureReq[]] {
	const n = reqs.length;
	if (n < 2) return [[...reqs], []];
	const want = Math.round(n * Math.max(0, Math.min(1, share)));
	const nDev = Math.max(1, Math.min(n - 1, want));
	const step = Math.max(1, Math.round(n / nDev));
	const cpu: EnsureReq[] = [];
	const dev: EnsureReq[] = [];
	reqs.forEach((r, i) => {
		if (dev.length < nDev && i % step === 0) dev.push(r);
		else cpu.push(r);
	});
	return [cpu, dev];
}

/** Spearman rank correlation (average ranks for ties). */
function spearman(xs: number[], ys: number[]): number {
	const ranks = (xs: number[]) => {
		const idx = [...xs.keys()].sort((a, b) => xs[a] - xs[b]);
		const r = new Array<number>(xs.length);
		for (let i = 0; i < idx.length;) {
			let j = i;
			while (j + 1 < idx.length && xs[idx[j + 1]] === xs[idx[i]]) j++;
			const avg = (i + j) / 2 + 1;
			for (let k = i; k <= j; k++) r[idx[k]] = avg;
			i = j + 1;
		}
		return r;
	};
	const rx = ranks(xs), ry = ranks(ys);
	const n = xs.length;
	if (n < 3) return NaN;
	const mx = rx.reduce((a, b) => a + b, 0) / n, my = ry.reduce((a, b) => a + b, 0) / n;
	let sxy = 0, sxx = 0, syy = 0;
	for (let i = 0; i < n; i++) { const dx = rx[i] - mx, dy = ry[i] - my; sxy += dx * dy; sxx += dx * dx; syy += dy * dy; }
	return sxx && syy ? sxy / Math.sqrt(sxx * syy) : NaN;
}

/** Full B–F+G pipeline for ONE scenario (§6.3: the scenario set loops this). */
async function runSingleScenario(
	ev: SearchEvaluator,
	input: SearchInput,
	ctrl: SearchController,
	onProgress: (p: OptimizerProgress) => void,
): Promise<OptimizerResult> {
	const { space, scenarioIdx: si, objective, effort: effortIn } = input;
	/** `OPT_TIME_AS_RACES`: a timed preset starts on its clock and switches to
	 *  its count schedule once Stage B has measured the rate (Phase 4 round 3).
	 *  The plan is captured once. `cfg` is the copy the run mutates. */
	const asRaces = input.timeAsRaces === false ? null
		: timeAsRacesRequested(effortIn) ? timeAsRacesPlan(effortIn.preset as TimeAsRacesPreset) : null;
	const cfg: EffortConfig = asRaces ? { ...effortIn } : effortIn;
	/** The limit the caller gave, before a conversion replaces the clock. */
	const timeLimitMs = cfg.timeBudgetMs;
	/** Count mode: a fixed race budget and no clock, so nothing here may depend
	 *  on machine speed. A timed run priced in races becomes one at conversion. */
	let countMode = isCountEffort(cfg);
	// Conversion state, read by the gates below and reported on the result.
	let converted = false;
	let fellBack = false;
	let hardStopAt = Infinity;
	let wallStopped = false;
	let asRacesInfo: TimeAsRacesRunInfo | undefined;
	/** The run's own clock and race count when the conversion priced it, so the
	 *  climb lane's steady rate can be read apart from the screening spike. */
	let convertAt = 0;
	let convertRaces = 0;
	/** Climb-lane rate of the last counted restart, in evaluations per second. */
	let lastClimbRate = 0;
	/** `OPT_QUICK_POLISH`: races a converted Quick's climb holds back for the
	 *  timed schedule's final polish. 0 when the flag is off or the run is not a
	 *  converted Quick. */
	let quickPolishReserved = 0;
	/** Every wall reprice, in order, reported on the result. */
	const repricingEvents: TimeAsRacesRepricing[] = [];
	const t0 = Date.now();
	/** Past the preset time budget (never for Until stopped or count mode). Every
	 *  search ladder and the verify loop check it, not only the loop boundaries,
	 *  so a long wave cannot run the clock several times over. Once converted the
	 *  count schedule has no clock. This becomes the hard wall that a machine
	 *  slowing mid-run would need. */
	const overTime = (): boolean => {
		if (converted) {
			if (Date.now() <= hardStopAt) return false;
			if (!wallStopped) { wallStopped = true; dbg('fixed work: hard wall stop at', Date.now() - t0, 'ms'); }
			return true;
		}
		return !countMode && Date.now() - t0 > cfg.timeBudgetMs;
	};
	/** Count-gated mode: one search race budget instead of the wall clock. The
	 *  verify tail still runs after it, as Stage G does past the time budget. */
	let budgetRaces = input.scenarioRaceBudget ?? cfg.raceBudget ?? Infinity;
	const races0 = ev.racesRun();
	const overBudget = (): boolean => {
		if (asRaces && !converted && !fellBack) maybeConvert();
		return overTime()
			|| (Number.isFinite(budgetRaces) && ev.racesRun() - races0 >= budgetRaces);
	};
	/**
	 * Price the limit in races, then take the count schedule or keep the clock.
	 * Reads the rate the pipeline itself produced (Stage 0 and Stage B are
	 * already spent and count toward the budget), which is what the measured
	 * 3.4 percent bias was calibrated on. Called at the end of Stage B and from
	 * every gate after it, so a slow screening converts at the first gate past
	 * the plan's warm-up instead of missing its moment.
	 */
	const maybeConvert = (): void => {
		if (!asRaces || converted || fellBack) return;
		const elapsedMs = Date.now() - t0;
		if (elapsedMs < asRaces.warmupMs) return;
		const races = ev.racesRun() - races0;
		if (races <= 0) return;
		const schedule = countSchedule(cfg, 0);
		const tailSeeds = (cfg.shortlistSize ?? 5) + (input.current ? 1 : 0);
		const p = projectRaceBudget(asRaces, {
			races, elapsedMs, limitMs: timeLimitMs, tailRaces: tailSeeds * schedule.gSeedsCap,
		});
		asRacesInfo = {
			preset: cfg.preset, converted: false, reason: p.reason,
			races: p.races, elapsedMs: p.elapsedMs, ratePerSecond: p.ratePerSecond,
			projectedTotal: p.projectedTotal, correctedTotal: p.correctedTotal,
			tailRaces: p.tailRaces, reserveRaces: p.reserveRaces, budget: p.budget,
			floor: asRaces.floor, finalBudget: p.budget, repricing: repricingEvents,
		};
		if (!p.usable) {
			fellBack = true;
			emit('local', `keeping the timed schedule: ${Math.round(p.budget).toLocaleString()} races is under the ${asRaces.floor.toLocaleString()} floor at this rate`);
			return;
		}
		Object.assign(cfg, countSchedule(cfg, p.budget));
		budgetRaces = p.budget;
		countMode = true;
		converted = true;
		convertAt = Date.now();
		convertRaces = races;
		if (quickPolishOn() && cfg.preset === 'quick') quickPolishReserved = quickPolishReserveRaces(climbRacesFor(cfg.climbRaces));
		hardStopAt = t0 + timeLimitMs * asRaces.hardStopFactor;
		finalPolish = false;
		searchEnd = Infinity;
		restartsEnd = Infinity;
		asRacesInfo.converted = true;
		asRacesInfo.hardStopMs = hardStopAt - t0;
		emit('local', `fixed work: ${p.budget.toLocaleString()} races from ${Math.round(p.ratePerSecond).toLocaleString()}/s (${p.races.toLocaleString()} in ${(p.elapsedMs / 1000).toFixed(1)} s)`);
	};
	/** The Stage G tail still to run after the search: verify seeds plus the
	 *  worth reserve, at the count schedule's cap. */
	const wallTailRaces = (): number => {
		if (!asRaces) return 0;
		const tailSeeds = (cfg.shortlistSize ?? 5) + (input.current ? 1 : 0);
		return tailSeeds * cfg.gSeedsCap + (asRaces.wallWorthRaces ?? asRaces.worthRaces);
	};
	/**
	 * Price the rest of the run from the measured climb rate: shrink the fixed
	 * budget when the projection is past the wall, grow it toward the wall when
	 * the projection is short and this is a restart-end check, or end the
	 * search when the remainder is too small to matter. `ratePerSecond` is a
	 * climb-lane sample (steady state), not the screening rate the first budget
	 * used. Returns true when no search races are left. The final budget is an
	 * upper bound recorded on the result: the search after the last reprice is
	 * a plain count schedule on it.
	 */
	const wallGuard = (trigger: TimeAsRacesRepricing['trigger'], ratePerSecond: number, canGrow: boolean): boolean => {
		if (!converted || !asRacesInfo || !(ratePerSecond > 0)) return false;
		const now = Date.now();
		const races = ev.racesRun() - races0;
		// At a restart end the races left are the polish's, which runs at
		// QUICK_POLISH_RATE_SHARE of this sample. Inside a climb the sample is
		// the rate the rest runs at, the polish's included.
		const pricedRate = canGrow && quickPolishReserved > 0 ? quickPolishPricedRate(ratePerSecond) : ratePerSecond;
		// The polish's short sample projects a full budget at the rate it saw,
		// and a polish that settles early finishes well under that. Every check
		// that prices the polish acts wider, still inside the limit's slack.
		const tolerance = quickPolishReserved > 0 ? Math.max(asRaces!.wallTolerance, POLISH_WALL_TOLERANCE) : asRaces!.wallTolerance;
		const r = repriceForWall({
			limitMs: timeLimitMs, elapsedMs: now - t0, racesUsed: races, budget: budgetRaces,
			tailRaces: wallTailRaces(), ratePerSecond: pricedRate,
			tolerance, target: asRaces!.wallTarget,
			roundTo: 1000, minRemainingRaces: asRaces!.wallMinRemainingRaces,
			growBelow: canGrow ? asRaces!.wallGrowBelow : 0,
			maxBudget: canGrow ? asRacesInfo.budget * asRaces!.wallGrowthCap : budgetRaces,
			minGrowthRaces: asRaces!.wallMinGrowthRaces,
		});
		if (!r.repriced && !r.ended) return false;
		const from = budgetRaces;
		budgetRaces = r.budget;
		asRacesInfo.steadyRatePerSecond = ratePerSecond;
		asRacesInfo.finalBudget = budgetRaces;
		asRacesInfo.repriced = true;
		if (repricingEvents.length < 64) {
			repricingEvents.push({
				trigger, direction: r.grew ? 'grow' : 'shrink', atMs: now - t0, races, ratePerSecond,
				...(pricedRate !== ratePerSecond ? { pricedRatePerSecond: pricedRate } : {}),
				projectedFinishMs: r.projectedFinishMs, fromBudget: from, toBudget: budgetRaces,
				tailRaces: wallTailRaces(), ended: r.ended,
			});
		}
		const rateNote = pricedRate !== ratePerSecond ? ` (polish ${Math.round(pricedRate).toLocaleString()}/s)` : '';
		dbg('wall guard', trigger, r.grew ? 'grow' : 'shrink', 'at', now - t0, 'ms', from, '->', budgetRaces, 'races, project', Math.round(r.projectedFinishMs), 'ms');
		emit('local', r.ended
			? `wall guard: ${Math.round(ratePerSecond).toLocaleString()}/s${rateNote} projects ${(r.projectedFinishMs / 1000).toFixed(0)} s, search ends and Stage G runs`
			: `wall guard: ${Math.round(ratePerSecond).toLocaleString()}/s${rateNote} projects ${(r.projectedFinishMs / 1000).toFixed(0)} s, budget ${from.toLocaleString()} to ${budgetRaces.toLocaleString()} races`);
		return budgetRaces <= races;
	};
	/** A climb-lane or post-conversion rate for the reprice after a restart. */
	const restartRate = (): number => {
		if (lastClimbRate > 0) return lastClimbRate;
		if (!convertAt) return 0;
		const ms = Date.now() - convertAt;
		const races = ev.racesRun() - races0 - convertRaces;
		return ms > 0 && races > 0 ? (races / ms) * 1000 : 0;
	};
	// A wider pool has more moves to screen before the clock binds, so the climb
	// race budget grows with the option count. Rounding to 1,000 keeps the budget
	// a plain number and reproduces the arms that measured the rule.
	const widthScale = Math.max(1, space.options.length / CLIMB_WIDTH_UNIT);
	const climbRacesFor = (races: number): number => Math.round(races * widthScale / 1000) * 1000;
	const pick = objPick(objective);
	// Builds to verify and report: the setting when given, else 5 (3 after Stop).
	const shortK = cfg.shortlistSize ?? 5;
	const stopK = cfg.shortlistSize ?? 3;
	// With a set build count the current build is reported apart, so it must
	// not take one of the shortlist's filler slots.
	const fillSkip = cfg.shortlistSize != null ? input.current?.id : undefined;
	// What the search screens, adopts and certifies against is built right after
	// the §7.3 noise calibration below (§F: the win-rate objectives search the
	// lead clipped to the band the objective can still see, the rest keep ℓ, the
	// §6.1 currency). The selected objective drives the shortlist, verification
	// and the final rows either way.
	const vs = input.current;

	const refOf = (selection: readonly string[]): BuildRefLite => buildRef(space, selection);
	/** selection + option, honouring group exclusivity (drop the group's old pick). */
	const withOption = (selection: readonly string[], opt: OptOption): BuildRefLite =>
		refOf([...selection.filter(s => space.byId.get(s)?.groupId !== opt.groupId), opt.id]);
	/** Knapsack picks → selection: forced ids are implicit in fixedIds/simIds. */
	const selFromKnap = (ids: Iterable<string>): string[] => [...ids].filter(id => !space.byId.get(id)?.forced);

	const evaluated = new Map<string, BuildRefLite>();
	const remember = (b: BuildRefLite): BuildRefLite => { if (!evaluated.has(b.id)) evaluated.set(b.id, b); return b; };

	// §E activation telemetry, folded from the compact records of the races
	// this pipeline already ran (cache.ts). Two rules read it: a purchased
	// skill that recorded zero activations on ≥ DEAD_SKILL_MIN_SEEDS seeds of
	// its own build is sold without a test and without spending races (its Δ
	// vs the leaner build is 0 by construction under paired draws), and an
	// add is never offered when the build it would create already shows the
	// skill recorded zero. Both zeros are measured in that exact build, so a
	// skill gated on activate_count_* conditions that does fire in richer
	// builds stays a legal add there. Without telemetry (no counts reported),
	// both rules stand down.
	const tele = (b: BuildRefLite): ActivationTelemetry | null => ev.activations?.(NS_SEARCH, si, b.id) ?? null;
	const addDead = (b: BuildRefLite, id: string): boolean => addKnownDead(ev, si, b, id);
	/** Sell every known-dead skill of b (free: no test, no new races). */
	const sellDead = (b: BuildRefLite): BuildRefLite => {
		const dead = deadSkills(ev, si, b);
		if (!dead.length) return b;
		const leaner = remember(refOf(b.selection.filter(id => !dead.includes(id))));
		assertFeasible(space, leaner.selection);
		traceAdopt(leaner, 'dead');
		dbg('  §E dead-skill sale', dead.join('+'), '→', leaner.id || '(base)');
		return leaner;
	};

	// ── §K: the race plan (racesPlanned) ──────────────────────────────────────
	// The old plan (`restarts × dMaxIters × batchCap`) assumed a capped climb
	// that no longer exists: the §C climb has no round cap. What bounds the
	// search now is the per-restart climbRaces budget (config: "keep race
	// budgets instead"), the dMaxIters-capped Stage D rounds, and the ladder's
	// own stopping condition, so the plan reflects those: a preset budget per
	// not-yet-run restart up front, replaced by the MEASURED per-restart cost
	// once restarts complete (the running estimate), plus the verification
	// slack. untilStopped (climbRaces = Infinity) has no budget to plan from:
	// no ETA until the first restart ends tells us what a restart costs (the
	// anytime UI already tolerates a missing etaMs / racesPlanned).
	const perRestartPlan = (): number | undefined =>
		Number.isFinite(cfg.climbRaces) ? cfg.dMaxIters * cfg.batchCap + climbRacesFor(cfg.climbRaces) : undefined;
	let startCount = Math.max(1, cfg.restarts); // Stage C replaces it with the real restart count
	let searchRaces0 = 0; // races spent before the restart loop starts
	const restartRaceMarks: number[] = []; // total races at each completed restart
	const planOf = (races: number): number | undefined => {
		const done = restartRaceMarks.length;
		const rest = Math.max(0, startCount - done);
		if (rest > 0) {
			const per = done ? (restartRaceMarks[done - 1] - searchRaces0) / done : perRestartPlan();
			return per === undefined ? undefined : Math.round(races + per * rest);
		}
		// All restarts in: what remains is Stage G verification (pool ≈ 5 + vs,
		// gSeedsMin each; any growth beyond that stays visible in racesRun).
		const at = done ? restartRaceMarks[done - 1] : searchRaces0;
		return Math.round(at + Math.max(races - at, 6 * cfg.gSeedsMin));
	};
	// ── §K: time left on the progress line ────────────────────────────────────
	// The race plan charges the start in progress the average of the finished
	// ones, however long it has already run. A start's cost swings tenfold (a
	// climb can end after one round or adopt ten times, and kicks follow only a
	// certified peak), so after a cheap first start the bar sat full and "1 s
	// left" held through a long second one. The time left works from the
	// finished starts' durations instead. The start in progress is charged the
	// larger of what the average still leaves and as long again as it has run
	// (the median guess for a task of unknown length), so an overrun raises the
	// figure instead of pinning it at zero. The preset's time limit caps the
	// search part, and Stage G's races are added at the race rate so far.
	const restartMs: number[] = []; // each finished start's duration
	let restartAt: number | null = null; // when the start in progress began
	let skillsGuess = 0; // skills in the latest provisional best, for the pre-verify worth guess
	let verifyRacesLeft: (() => number) | null = null; // Stage G's own count, once it runs
	const endless = !Number.isFinite(cfg.timeBudgetMs) && !Number.isFinite(cfg.kicks); // Until stopped
	const race = (input.climb ?? 'race') === 'race';
	// Declared before Stage B because the race conversion there replaces them.
	// A converted run has no clock, so the timed final-polish flag and the
	// restart slices are off. A converted Quick queues its polish separately.
	let finalPolish = race && Number.isFinite(cfg.timeBudgetMs) && Number.isFinite(cfg.kicks);
	let searchEnd = t0 + cfg.timeBudgetMs;
	let restartsEnd = finalPolish ? t0 + cfg.timeBudgetMs * (1 - CLIMB_POLISH_SHARE) : searchEnd;
	// The climb's record over the run (OptimizerResult.climbStats).
	const climbStats = { targetL: 0, waves: 0, adoptions: 0, stalls: 0 };
	// A race climb's restart ends its climb here: the time left shared by the
	// restarts still to run (set per restart, Infinity otherwise).
	let restartDeadline = Infinity;
	const contribSeeds = cfg.contribSeeds ?? CONTRIB_SEEDS;
	/** Search time left, capped by the time limit, or undefined with nothing to go on. */
	const searchMsLeft = (now: number, msPerRace: number): { ms: number; capped: boolean } | undefined => {
		if (verifyRacesLeft) return { ms: 0, capped: false };
		if (endless) return undefined;
		// A converted run reports the races left on its budget, not a clock ETA.
		if (converted) return undefined;
		const prior = perRestartPlan();
		const avg = restartMs.length
			? restartMs.reduce((a, b) => a + b, 0) / restartMs.length
			: prior === undefined ? undefined : prior * msPerRace;
		if (avg === undefined) return undefined;
		let ms = 0;
		let perStart = avg;
		let inProgress = 0;
		if (restartAt !== null) {
			const spent = now - restartAt;
			const left = Math.max(avg - spent, spent);
			ms += left;
			inProgress = 1;
			// The starts still ahead cost the average of the finished ones and this one's projection.
			perStart = (avg * restartMs.length + spent + left) / (restartMs.length + 1);
		}
		ms += Math.max(0, startCount - restartMs.length - inProgress) * perStart;
		const cap = cfg.timeBudgetMs - (now - t0);
		return ms > cap ? { ms: Math.max(0, cap), capped: true } : { ms, capped: false };
	};
	/** Stage G's races before it starts: every shortlisted build at the seed
	 *  floor and a drop per skill for every reported row at the worth setting
	 *  (drops the climb already ran cost less, so this leans long). Count mode
	 *  sizes the verify growth at the cap: it runs the fixed ladder to the end,
	 *  so the cap is what the tail can cost. */
	const verifyRacesGuess = (count = false): number =>
		(shortK + (vs ? 1 : 0)) * (count ? cfg.gSeedsCap : cfg.gSeedsMin)
		+ shortK * skillsGuess * contribSeeds;
	const emit = (stage: OptimizerProgress['stage'], note?: string, best?: ScoredBuild): void => {
		const races = ev.racesRun();
		const planned = planOf(races);
		const now = Date.now();
		if (best) skillsGuess = best.build.selection.length;
		let etaMs: number | undefined;
		let etaCapped: boolean | undefined;
		let racesLeft: number | undefined;
		if (stage === 'done') etaMs = 0;
		else if (races > 100) {
			const msPerRace = (now - t0) / races;
			const search = searchMsLeft(now, msPerRace);
			if (search) {
				// A search the time budget caps reaches Stage G past it.
				const stageG = verifyRacesLeft ? verifyRacesLeft() : verifyRacesGuess();
				etaMs = Math.round(search.ms + stageG * msPerRace);
				if (search.capped) etaCapped = true;
			}
		}
		if (Number.isFinite(budgetRaces)) {
			// Once Stage G runs, the search budget left is not work ahead: only
			// the tail remains.
			const stageG = verifyRacesLeft ? verifyRacesLeft() : verifyRacesGuess(countMode);
			const searchLeft = verifyRacesLeft ? 0 : Math.max(0, budgetRaces - (races - races0));
			racesLeft = Math.round(searchLeft + stageG);
		}
		onProgress({
			stage, racesRun: races, racesPlanned: planned ?? 0, elapsedMs: now - t0,
			etaMs, etaCapped, racesLeft, best, note,
		});
	};
	const provisional = (b: BuildRefLite): ScoredBuild | undefined => {
		const obj = ev.objective(NS_SEARCH, si, b, objective, vs);
		if (!obj || obj.n === 0 || !Number.isFinite(obj.mean)) return undefined;
		const sp = costOf(space, b.selection, true);
		return { build: b, sp, leftover: space.budget - sp, skillCount: b.selection.length, obj, provisional: true };
	};

	// §3.B.2: every restart's final build; the shortlist always includes them
	// (Stage G can only choose among the builds it is given).
	const restartEnds: BuildRefLite[] = [];
	/** Starting builds asked for, found distinct by Stage C, and begun. */
	const startsInfo = { asked: Math.max(1, cfg.restarts), distinct: 0, ran: 0 };
	// §C certificates per restart end: p1 = every feasible N1 move (drop, add,
	// swap, 2-for-1, 1-for-2) had its UCB on Δ below δ_min; p2 = the N2 screen
	// (2-for-2 among the 8 lowest-value owned × the 8 best free) was clean too.
	const peakCerts = new Map<string, { p1: boolean; p2: boolean }>();

	// §K: what the cache must never evict (handoff §K, the pin-less
	// evict(new Set()) that CACHE_PIN_TOP was written for): the current
	// incumbent (every bandit rung compares against it), every restart end
	// (the shortlist's mandatory slots), and the Stage G shortlist once it
	// exists (verification grows the same slots round by round). Re-registered
	// at every incumbent change and at Stage G; the evaluator enforces the
	// CACHE_PIN_TOP cap per namespace.
	const pinnedShort = new Set<string>();
	// Every result reports the restart ends, a stopped run's too (Until
	// stopped only ever ends by Stop).
	const withEnds = <R extends { restartEnds?: unknown; starts?: unknown }>(res: R): R => {
		res.restartEnds = restartEnds.map(b => ({ id: b.id, selection: [...b.selection] }));
		if (startsInfo.distinct > 0) res.starts = { ...startsInfo };
		return res;
	};
	// F5: two restarts run at once on a timed run, so one incumbent per restart
	// stays pinned. Pinning only the caller's would let it evict the other's.
	// A restart's entry goes when it ends (its end is pinned as a restart end),
	// so the map holds only the restarts still running. The evaluator keeps the
	// first CACHE_PIN_TOP ids, so the running incumbents come first and the
	// newest restart ends next: a long Until-stopped run drops its oldest ends,
	// never the build the next ladder compares against.
	const pinnedInc = new Map<number, BuildRefLite>();
	const pinSearch = (restart?: number, inc?: BuildRefLite): void => {
		if (!ev.pinBuilds) return;
		if (restart !== undefined && inc) pinnedInc.set(restart, inc);
		const ids = new Set<string>();
		for (const b of pinnedInc.values()) ids.add(b.id);
		for (let i = restartEnds.length - 1; i >= 0; i--) ids.add(restartEnds[i].id);
		for (const id of pinnedShort) ids.add(id);
		ev.pinBuilds(NS_SEARCH, si, [...ids]);
	};

	// ── Stage 0: noise calibration (§7.3; search-namespace seeds, reused later) ──
	const base = remember(refOf([]));
	emit('noise');
	const noiseVariants: BuildRefLite[] = noiseVariantSelections(space, cfg).map(sel => remember(refOf(sel)));
	const noise: NoiseInfo = await calibrateNoise(ev, cfg, si, base, noiseVariants);
	// §F: now the σ(ℓ) is known, the search currency: ℓ inside ±2.5 σ of the
	// finish line, flat beyond it, which is where P(1st) stopped growing too.
	const clipL = leadClipL(noise.sigmaLead);
	const searchPick = searchPickOf(objective, input.searchCurrency, clipL, leadFloorL(clipL, noise.baseLead));

	// ── Stage G machinery (also the Stop path): verify a shortlist fresh ──────
	const verify = async (short: BuildRefLite[], nMinIn: number, nCapIn: number, stoppedEarly: boolean): Promise<OptimizerResult> => {
		// Growth past the verify list would throw after the whole search budget
		// was spent, so both bounds stay inside it whatever the config says.
		const nCap = Math.min(SEED_LIST_SIZE, nCapIn);
		const nMin = Math.min(nCap, nMinIn);
		const pool = [...short];
		if (vs && !pool.some(b => b.id === vs.id)) pool.push(vs); // gainVsCurrent needs the reference row verified too
		// §K: pin the verification pool (every growth round re-ensures the same
		// slots, so an eviction is a re-fetch), and keep the shortlist's search
		// data warm too (orderingCorrelation / bestActivations read it here).
		if (ev.pinBuilds) {
			for (const b of pool) pinnedShort.add(b.id);
			ev.pinBuilds(NS_VERIFY, si, pool.map(b => b.id));
			pinSearch();
		}
		const rowsOf = (b: BuildRefLite) => ({ obj: ev.objective(NS_VERIFY, si, b, objective, vs), stats: ev.stats(NS_VERIFY, si, b) });
		// GPU-3: Stage G is the run's tail, so the device can take a quarter of
		// every verify and worth batch beside the CPU pool. The two halves run at
		// once and race the same positions either way, so the result cannot move.
		const ensureG = cfg.stageGOnDevice === true && typeof ev.ensureBackground === 'function'
			? async (reqs: EnsureReq[]) => {
				const [cpuReqs, devReqs] = splitStageG(reqs);
				const [cpuRes, devRes] = await Promise.all([ev.ensure(cpuReqs), ev.ensureBackground!(devReqs)]);
				return {
					jobErrors: [...cpuRes.jobErrors, ...devRes.jobErrors],
					truncated: cpuRes.truncated === true || devRes.truncated === true,
				};
			}
			: (reqs: EnsureReq[]) => ev.ensure(reqs);
		// A rate objective that is exactly 0 for every verified build (a uma that
		// never wins or places against this field) cannot order them: every pair
		// ties, the loop grows to the cap, and the tie rule then hands back the
		// build with the most SP left, usually the empty one. Then the builds are
		// ordered, tied and resolved by the lead instead, the search's own signal.
		let byLead = false;
		const vpick = (v: SeedValue): number | null => (byLead ? v.lead : pick(v));
		const keyOf = (x: { obj: MeanSem | null; stats?: BuildStats | null }): number =>
			byLead ? (x.stats?.lead.mean ?? -Infinity) : x.obj!.mean;
		const rankedOf = () => {
			const rs = pool
				.map(b => ({ b, ...rowsOf(b) }))
				.filter(x => x.obj && x.obj.n > 0 && Number.isFinite(x.obj!.mean));
			byLead = (objective === 'p1' || objective === 'pTop3') && rs.length > 0 && rs.every(x => x.obj!.mean === 0);
			return rs.sort((a, b) => keyOf(b) - keyOf(a) || (a.b.id < b.b.id ? -1 : 1));
		};
		let n = nMin;
		// §K time left: the races this stage still has to run. Growth past the
		// current seed count only happens on a tie, so it is not counted ahead.
		// Every reported row's worth is charged unless the user stopped the run.
		const reportRows = Math.min(pool.length, cfg.shortlistSize ?? pool.length);
		let worthLeft = (): number => reportRows * skillsGuess * contribSeeds;
		verifyRacesLeft = () => pool.reduce((a, b) => a + Math.max(0, n - filled(ev, NS_VERIFY, si, b)), 0)
			+ (ctrl.stopped() ? 0 : worthLeft());
		for (;;) {
			emit('verify', `verifying ${n}/${nCap} seeds`);
			const positions = Array.from({ length: n }, (_, i) => i);
			await ensureG(pool.map(b => ({ ns: NS_VERIFY, scenarioIdx: si, build: b, positions })));
			// One build has no #2 to resolve, so more races cannot change anything.
			if (pool.length < 2) break;
			const ranked = rankedOf();
			if (ranked.length >= 2) {
				// The loop looks again after every growth step, so it stops on the
				// sequential boundary (SEQ_ADOPT_Z), not 1.96: at 1.96 a true tie
				// was called resolved 10 to 15% of the time over the presets' 3 to
				// 7 looks, against 4 to 5.5% at SEQ_ADOPT_Z.
				const top = ev.paired(NS_VERIFY, si, ranked[0].b, ranked[1].b, vpick);
				if (top && (seqLo(top) > 0 || seqHi(top) < 0)) break; // #1 vs #2 resolved (§G)
			}
			// Stop mid-verify: truncate on the spot like verifyAcross (anytime, P5).
			if (ctrl.stopped() || overTime() || n >= nCap) break;
			n = Math.min(nCap, n + Math.max(500, Math.floor(cfg.gSeedsMin / 4)));
		}
		const ranked = rankedOf();
		if (!ranked.length) throw new Error('optimizer: verification produced no measurable builds');
		// The empty build is already a candidate (gainVsCurrent pairs against it,
		// or it made the shortlist), so only a normal run that stopped short of
		// measuring it pays for the extra verification races, and only when cheap.
		let extraReference: ScoredBuild | undefined;
		if (!vs && !stoppedEarly && !ctrl.stopped() && !ranked.some(({ b }) => b.selection.length === 0)) {
			const spent = ev.racesRun();
			const tail = pool.length * n + pool.length * Math.max(0, skillsGuess) * contribSeeds;
			if (referenceAffordable(n, spent + tail + n)) {
				const refBuild = remember(refOf([]));
				await ensureG([{ ns: NS_VERIFY, scenarioIdx: si, build: refBuild, positions: Array.from({ length: n }, (_, i) => i) }]);
				const obj = ev.objective(NS_VERIFY, si, refBuild, objective, undefined);
				const stats = ev.stats(NS_VERIFY, si, refBuild);
				if (obj && obj.n > 0 && Number.isFinite(obj.mean)) {
					const sp = costOf(space, [], true);
					extraReference = {
						build: refBuild, sp, leftover: space.budget - sp, skillCount: 0,
						obj, stats: stats ?? undefined, provisional: false,
					};
				}
			}
		}
		const pairedCiVs = (b: BuildRefLite): [number, number] => {
			const p = ev.paired(NS_VERIFY, si, ranked[0].b, b, vpick);
			return p ? p.ci95 : [0, 0]; // no common seeds ⇒ cannot claim a difference: honest tie
		};
		let rows: ScoredBuild[] = ranked.map(({ b, obj, stats }) => {
			const sp = costOf(space, b.selection, true);
			return {
				build: b, sp, leftover: space.budget - sp, skillCount: b.selection.length,
				obj: obj!, stats: stats ?? undefined, provisional: false,
				tiedWithBest: b.id !== ranked[0].b.id && isTie(pairedCiVs(b)),
			};
		});
		// Recommendation: SP left inside the tie group, or the leader on a converted run.
		const best = chooseRecommendation(rows, keyOf, (a, b) =>
			b.leftover - a.leftover || a.skillCount - b.skillCount || b.obj.mean - a.obj.mean
			|| (byLead ? (b.stats?.lead.mean ?? -Infinity) - (a.stats?.lead.mean ?? -Infinity) : 0)
			|| (a.build.id < b.build.id ? -1 : 1), converted);
		rows = [best, ...rows.filter(r => r.build.id !== best.build.id)];
		for (const r of rows) {
			if (r.build.id === best.build.id) { r.tiedWithBest = false; continue; }
			const p = ev.paired(NS_VERIFY, si, best.build, r.build, vpick);
			r.tiedWithBest = p ? isTie(p.ci95) : true; // no common seeds ⇒ honest tie
		}
		// §13.3 invariants — an over-budget or double-group build must never escape.
		assertFeasible(space, best.build.selection);
		assertOnePerGroup(space, best.build.selection);
		// §6.1 debug log: ℓ-rank vs P(1st)-rank agreement over the shortlist.
		const lens = rows.map(r => ev.stats(NS_SEARCH, si, r.build)?.lead.mean ?? NaN);
		const wins = rows.map(r => ev.stats(NS_SEARCH, si, r.build)?.win.mean ?? NaN);
		// Keep only rows with BOTH numbers: filtering each array on its own
		// paired one build's lead with another build's win rate.
		const both = lens.map((l, i) => [l, wins[i]] as const).filter(([l, w]) => Number.isFinite(l) && Number.isFinite(w));
		const orderingCorrelation = spearman(both.map(([l]) => l), both.map(([, w]) => w));
		// The user's own build rides along as the gainVsCurrent reference and is
		// reported apart (`reference`) unless it won. A set `shortlistSize` takes
		// it out of the rows and cuts them to that many builds (restart ends can
		// outnumber it). Without the setting the rows stay as they were.
		const reference = vs ? (best.build.id !== vs.id ? rows.find(r => r.build.id === vs.id) : undefined) : extraReference;
		if (cfg.shortlistSize != null) rows = rows.filter(r => r !== reference).slice(0, Math.max(1, cfg.shortlistSize));
		// Per-skill worth of every reported build, from races already run plus the
		// drops the setting still owes. The worth pass runs after the search, so
		// the ranking and the recommendation are already fixed.
		const worthRows = rows.filter(r => r.build.selection.length > 0);
		const sharedSeeds = (r: ScoredBuild, id: string): number =>
			ev.paired(NS_SEARCH, si, r.build, refOf(r.build.selection.filter((x) => x !== id)), searchPick)?.n ?? 0;
		// The worth races each row still needs, for the time left (the loop
		// reads the cache again, since one row's races can cover another's drop).
		const needs = worthRows.map(r => r.build.selection.reduce((a, id) => a + Math.max(0, contribSeeds - sharedSeeds(r, id)), 0));
		let worthAt = 0;
		worthLeft = () => needs.slice(worthAt).reduce((a, b) => a + b, 0);
		for (let i = 0; i < worthRows.length; i++) {
			const r = worthRows[i];
			worthAt = i;
			const dropOf = (id: string) => refOf(r.build.selection.filter((x) => x !== id));
			// A STOP ends the worth pass, so rows it does not reach report only
			// what the cache holds.
			if (!ctrl.stopped()) {
				const thin = r.build.selection.filter((id) => sharedSeeds(r, id) < contribSeeds);
				if (thin.length) {
					emit('verify', `measuring skill worth · build ${i + 1} of ${worthRows.length}`);
					const positions = Array.from({ length: contribSeeds }, (_, k) => k);
					await ensureG([r.build, ...thin.map(dropOf)].map(b => ({ ns: NS_SEARCH, scenarioIdx: si, build: b, positions })));
				}
			}
			r.contributions = contributionsOf(r.build.selection, (id) => {
				const without = dropOf(id);
				return {
					lead: ev.paired(NS_SEARCH, si, r.build, without, searchPick),
					win: ev.paired(NS_SEARCH, si, r.build, without, (v) => v.win),
				};
			});
			r.activations = tele(r.build) ?? undefined;
		}
		const contributions = best.contributions ?? contributionsOf(best.build.selection, () => ({ lead: null, win: null }));
		worthAt = worthRows.length;
		emit('done');
		let maxSearchFilled = 0;
		for (const b of evaluated.values()) maxSearchFilled = Math.max(maxSearchFilled, filled(ev, NS_SEARCH, si, b));
		const cert = peakCerts.get(best.build.id);
		return {
			best, shortlist: rows, noise,
			verificationSeeds: n,
			searchSeedsPerScenario: maxSearchFilled,
			stoppedEarly: stoppedEarly || ctrl.stopped(),
			certified1MovePeak: cert?.p1 === true,
			certified2MovePeak: cert?.p2 === true,
			orderingCorrelation: Number.isFinite(orderingCorrelation) ? orderingCorrelation : undefined,
			// §E: per-skill activation report of the recommendation, from the
			// search races already run (the pane shows the rate next to each
			// skill and flags one under 5%).
			bestActivations: tele(best.build) ?? undefined,
			contributions,
			reference,
			rankedByLead: byLead || undefined,
			climbStats: { mode: race ? 'race' : 'certify', ...climbStats, targetL: race ? climbStats.targetL : cfg.deltaMinL },
			...(asRacesInfo ? { timeAsRaces: { ...asRacesInfo, ...(wallStopped ? { stoppedByWall: true } : {}) } } : {}),
		};
	};

	if (ctrl.stopped()) return withEnds(await verify(await shortlistBy(ev, si, evaluated, restartEnds, objective, vs, stopK, space, fillSkip, cfg.shortlistSize != null), Math.min(1000, cfg.gSeedsCap), Math.min(1000, cfg.gSeedsCap), true));

	// ── Stage B: screening chart — out-of-context v⁰ (chart-parity filter) ──
	emit('screen', `screening ${space.options.filter(o => !o.forced).length} options`);
	const adds = new Map<string, BuildRefLite>();
	for (const o of space.options) if (!o.forced) adds.set(o.id, remember(withOption([], o)));
	const v0 = new Map<string, MeanSem>();
	{
		const measured = (id: string, b: BuildRefLite) => {
			const d = ev.paired(NS_SEARCH, si, b, base, searchPick); // the search currency, same as every later decision (§6.1, §F)
			if (d) v0.set(id, { mean: d.mean, sem: d.sem, n: d.n });
		};
		const r1 = Array.from({ length: cfg.screenRound1Seeds }, (_, i) => i);
		await ev.ensure([
			{ ns: NS_SEARCH, scenarioIdx: si, build: base, positions: r1, incumbent: base },
			...[...adds.values()].map(b => ({ ns: NS_SEARCH, scenarioIdx: si, build: b, positions: r1, incumbent: base })),
		]);
		adds.forEach((b, id) => measured(id, b));
		let survivors = [...adds.keys()];
		if (survivors.length > 40) { // chart's two-round filter, only when it pays
			// (The floor is a length floor and v0 is the search currency: near the
			// finish line the two are the same number, and past it a real effect
			// that the objective cannot see is exactly what this filter drops.)
			survivors = survivors.filter(id => {
				const v = v0.get(id)!;
				const spread = Number.isFinite(v.sem) ? Math.sqrt(Math.max(1, v.n)) * v.sem : Infinity;
				return Math.abs(v.mean) >= cfg.screenFilterMaxL || spread >= cfg.screenFilterSpreadL;
			}).sort((a, b) => Math.abs(v0.get(b)!.mean) - Math.abs(v0.get(a)!.mean)).slice(0, 40);
		}
		if (survivors.length) {
			const r2 = Array.from({ length: cfg.screenRound2Seeds }, (_, i) => i);
			await ev.ensure([
				{ ns: NS_SEARCH, scenarioIdx: si, build: base, positions: r2, incumbent: base },
				...survivors.map(id => ({ ns: NS_SEARCH, scenarioIdx: si, build: adds.get(id)!, positions: r2, incumbent: base })),
			]);
			for (const id of survivors) measured(id, adds.get(id)!);
		}
	}
	dbg('v0', [...v0.entries()].map(([k, v]) => k + ':' + v.mean.toFixed(2) + '±' + v.sem.toFixed(2)).join(' '));
	if (ctrl.stopped()) return withEnds(await verify(await shortlistBy(ev, si, evaluated, restartEnds, objective, vs, stopK, space, fillSkip, cfg.shortlistSize != null), Math.min(1000, cfg.gSeedsCap), Math.min(1000, cfg.gSeedsCap), true));
	// OPT_TIME_AS_RACES: Stage 0 and Stage B have spent the warm-up, so the rate
	// here is the one the projection was calibrated on.
	if (asRaces) maybeConvert();

	// ── Stage C: starting builds by multiple-choice knapsack ──────────────────
	emit('knapsack');
	const knapGroups = (): KnapGroup[] => [...space.groups.entries()].map(([groupId, opts]) => ({
		groupId,
		// Forced options stay in the item list: mckpSolve looks the forcedId up
		// among the group's items, pre-commits it, shrinks the capacity, and
		// skips the group (its selFromKnap strips the forced picks back out).
		options: opts.map(o => ({ id: o.id, cost: o.cost, value: v0.get(o.id)?.mean ?? 0 })),
		forcedId: opts.find(o => o.forced)?.id,
	}));
	dbg('starts');
	// §3.B.4: restarts start from the knapsack solutions and opening-book
	// entries only — an empty restart just re-runs restart 1's first re-solve
	// and wastes a restart slot.
	const startBuilds: BuildRefLite[] = [];
	// Wider search: starts held further apart, half of them from a knapsack
	// re-solved on shuffled values. Seeded from the run seed, so a run repeats.
	const knapStarts = input.wideSearch
		? mckpSpreadStarts(knapGroups(), space.budget, Math.max(1, cfg.restarts), mulberry32(fnv1a(`spread\u0000${input.wideSearchSeed ?? 0}`)), {
			minDiff: cfg.spreadMinDiff, noise: cfg.spreadNoise,
		})
		: mckpTopK(knapGroups(), space.budget, Math.max(1, cfg.restarts));
	for (const sol of knapStarts) {
		const b = remember(refOf(selFromKnap(sol.selection.values())));
		if (!startBuilds.some(s => s.id === b.id)) startBuilds.push(b);
	}
	const distinctStarts = startBuilds.length;
	// Stage A opening book (§8 A): prior strong builds become extra restart
	// points when still affordable + legal. Re-filtered against the CURRENT
	// space, so a stale book entry can only ever be skipped, never misused.
	for (const sel of input.bookStarts ?? []) {
		if (startBuilds.length >= cfg.restarts + 5) break;
		const clean = sel.filter(id => space.byId.has(id) && !space.byId.get(id)?.forced);
		if (!clean.length) continue;
		const b = remember(refOf(clean));
		if (!affordable(space, b.selection)) continue;
		if (!startBuilds.some(s => s.id === b.id)) startBuilds.push(b);
	}
	emit('knapsack', `${startBuilds.length} restart points`, startBuilds.length ? provisional(startBuilds[startBuilds.length - 1]) : undefined);
	startsInfo.distinct = distinctStarts;
	// Custom fixed work with no race count set pays for the starts the knapsack
	// really found, which can be fewer than asked once duplicates are dropped.
	if (cfg.racesPerStart && input.scenarioRaceBudget == null) {
		budgetRaces = Math.max(1, startBuilds.length) * cfg.racesPerStart;
		dbg('race budget from', startBuilds.length, 'distinct starts:', budgetRaces);
	}

	// ── Stage E: surrogate model state (§8 E) ─────────────────────────────────
	// Every cached build with a decent search-ℓ estimate becomes a training
	// row (mean = ℓ, weight = inverse variance of that mean = n/var). One global
	// model across restarts (all builds share the cache); refit as the set
	// grows. Below the R² gate the surrogate stops driving Stage F ordering and
	// the pipeline falls back to in-context ctxVal (§8 E, plan risk row).
	const surrTrain = new Map<string, SurrogateSample>();
	let surrogate: SurrogateModel | null = null;
	let surrSinceFit = 0;
	const surrHarvest = (b: BuildRefLite) => {
		if (!cfg.surrogate || surrTrain.has(b.id)) return;
		const s = ev.stats(NS_SEARCH, si, b)?.lead;
		if (!s || s.n < 20 || !Number.isFinite(s.mean) || !Number.isFinite(s.sem)) return;
		surrTrain.set(b.id, { selection: b.selection, mean: s.mean, weight: 1 / (s.sem * s.sem + 1e-6) });
		surrSinceFit++;
	};
	const surrModel = (): SurrogateModel | null => (surrogate && surrogate.r2 >= SURROGATE_MIN_R2) ? surrogate : null;
	const surrRefit = () => {
		if (!cfg.surrogate || surrTrain.size < SURROGATE_MIN_FIT) return;
		if (surrSinceFit < SURROGATE_REFIT_EVERY && surrogate) return;
		const m = fitSurrogate([...surrTrain.values()], { minPairCooccur: SURROGATE_PAIR_MIN_COOC, pairCap: SURROGATE_PAIR_CAP });
		if (m.ok) { surrogate = m; surrSinceFit = 0; dbg('surrogate fit', 'n', m.n, 'R2', m.r2.toFixed(3), 'terms', m.terms); }
	};
	// A live surrogate + the incumbent's actual ℓ lets Stage F order moves by
	// acquisition (gain + κ·SE) and prune on the optimistic bound (§8F α/β).
	const surrScore = (E: BuildRefLite) => {
		const m = surrModel();
		return m ? { model: m, xL: ev.stats(NS_SEARCH, si, E)?.lead.mean ?? m.predict(E.selection).mean } : undefined;
	};
	// Seed the first fit from everything already measured (screening adds carry
	// real out-of-context ℓ), then keep feeding it as D/F measure more.
	surrHarvest(base);
	adds.forEach(b => surrHarvest(b));
	for (const b of startBuilds) surrHarvest(b);
	surrRefit();

	// ── Stage D+F: in-context search per restart (plan §8: restarts run D–F
	//    from each start while the budget remains; global best across them) ──
	startBuilds.forEach((b, i) => dbg('start', i, b.id || '(base)'));
	const histAdopted = new Set<string>(); // §8F history heuristic: skills that already paid off
	// §K: the running-estimate baseline: everything before the loop is measured
	// now; the loop's forward plan uses the real restart count.
	searchRaces0 = ev.racesRun();
	startCount = startBuilds.length;
	// Kicks per visit to a starting build. A preset with a finite kick count
	// visits each start once. Until stopped (kicks = Infinity) caps every visit
	// at KICKS_PER_VISIT, so all starts get their turn, and then queues another
	// pass over the peaks the last pass reached. Without the cap the first start
	// kicked until Stop and the others never ran.
	const kicksPerVisit = cfg.kicksPerVisit ?? (Number.isFinite(cfg.kicks) ? cfg.kicks : KICKS_PER_VISIT);
	const passOf: number[] = startBuilds.map(() => 0);
	const passEnds: BuildRefLite[] = [];
	let passRaces0 = ev.racesRun();
	// Race climb with a time limit (and a finite kick count, so no passes):
	// the restarts share the first 1 − CLIMB_POLISH_SHARE of the limit at the
	// first target gain, and the rest, plus whatever they leave, polishes the
	// best restart end at finer targets. The deep look is paid for once, for
	// the build most likely to be recommended. Without a time limit each
	// restart has its own race budget, so each polishes its own peak instead.
	let polishIdx = -1; // the final polish's slot in startBuilds, once queued
	let pendingBranch: Promise<void> | null = null; // §G1: the branch restart still running
	/** The restart end with the best mean search value on its seeds. */
	const bestEnd = (): BuildRefLite | undefined => {
		let best: BuildRefLite | undefined, bestV = -Infinity;
		for (const b of restartEnds) {
			let sum = 0, n = 0;
			for (const v of ev.slots(NS_SEARCH, si, b.id)) {
				if (v == null || v === 'err') continue;
				const x = searchPick(v);
				if (x != null) { sum += x; n++; }
			}
			if (n && sum / n > bestV) { bestV = sum / n; best = b; }
		}
		return best;
	};
	const tagOf = (s: number): string => s === polishIdx ? 'final polish'
		: `restart ${s + 1}/${polishIdx >= 0 ? polishIdx : startBuilds.length}${passOf[s] ? ` (pass ${passOf[s] + 1})` : ''}`;
	/** One restart's whole search: Stage D, the climb, the ILS and its end. The
	 *  clock and the route view belong to this restart, so two restarts can run on
	 *  different pools at the same time without sharing a budget. */
	const runRestart = async (s: number, sev: SearchEvaluator, clock: { at: number; deadline: number; raceEnd?: number }, isPolish: boolean): Promise<void> => {
		if (!isPolish && !passOf[s]) startsInfo.ran++;
		const dDeadline = Number.isFinite(clock.deadline) ? clock.at + CLIMB_STAGE_D_SHARE * (clock.deadline - clock.at) : Infinity;
		/** The race count this restart stops at (its share of a split budget). */
		const raceEnd = clock.raceEnd ?? Infinity;
		const overShare = (): boolean => sev.racesRun() >= raceEnd;
		let X = startBuilds[s];
		const value = new Map<string, number>();   // in-context option values (ℓ deltas)
		const valueN = new Map<string, number>();  // …and the seed count each was measured at
		// In-context value for knapsack/move estimates: a measurement at n seeds
		// is shrunk toward the out-of-context v⁰ (pseudo-count 25) — deep-ladder
		// survivors are trusted, 50-seed strays are damped.
		const ctxVal = (id: string): number => {
			const m = value.get(id);
			if (m == null) return v0.get(id)?.mean ?? 0;
			const p = v0.get(id);
			if (!p) return m;
			const n = valueN.get(id) ?? 0;
			return (n * m + 25 * p.mean) / (n + 25);
		};
		/** Fold bandit outcomes into the value maps (D and the §C climb share the
		 *  semantics). `replaced`/`extraDrop` are the skills a move sold;
		 *  `pairWith` marks a 1-for-2-style double add. */
		const applyMeasured = (
			outcomes: { build: BuildRefLite; diff: PairedDiff }[],
			dropOf: Map<string, string>,
			addedOf: Map<string, { opt: string; replaced?: string; extraDrop?: string; pairWith?: string }>,
		) => {
			const backOf = (id?: string): number =>
				id ? (value.get(id) ?? v0.get(id)?.mean ?? 0) : 0;
			for (const out of outcomes) {
				const drop = dropOf.get(out.build.id);
				if (drop != null) { value.set(drop, -out.diff.mean); valueN.set(drop, out.diff.n); } // ℓ(X) − ℓ(X−i)
			}
			// Singles first, then pairs (a direct single measurement always
			// beats the pair's half-split floor estimate — two passes, no race).
			for (const out of outcomes) {
				const add = addedOf.get(out.build.id);
				if (!add || add.pairWith) continue;
				// Δ of (X minus what it sold, plus opt) vs X is v_opt − Σv_sold;
				// put the sold values back (measured, or fall back to the
				// out-of-context v⁰) so the knapsack gets v_opt.
				const back = backOf(add.replaced) + backOf(add.extraDrop);
				value.set(add.opt, out.diff.mean + back); valueN.set(add.opt, out.diff.n);
			}
			for (const out of outcomes) {
				const add = addedOf.get(out.build.id);
				if (!add || !add.pairWith) continue;
				// Pair add Δ splits half/half as a floor estimate — never
				// overwrite a direct single-option measurement. A pair that sold
				// one or two skills puts their values back before halving.
				const half = (out.diff.mean + backOf(add.replaced) + backOf(add.extraDrop)) / 2;
				if (!value.has(add.opt)) { value.set(add.opt, half); valueN.set(add.opt, out.diff.n); }
				if (!value.has(add.pairWith)) { value.set(add.pairWith, half); valueN.set(add.pairWith, out.diff.n); }
			}
		};
		for (let it = 0; it < (isPolish ? 0 : cfg.dMaxIters); it++) {
			if (overBudget() || overShare() || (!converted && Date.now() > dDeadline)) break;
			// §E: sell known-dead skills before weighing the round (free).
			X = sellDead(X);
			pinSearch(s, X); // §K: the incumbent of this round's ladders is pinned
			emit('incontext', `${tagOf(s)} round ${it + 1}/${cfg.dMaxIters}`, provisional(X));
			// ── §K: over-budget adds are measured for the knapsack re-solve ────
			// An over-budget "X+j" is never adopted (the fallback filter below
			// refuses it); its only consumer is the value the re-solve sees for
			// j. So measure one only when its value could actually change that
			// solution (§K.3, after §I.5: "measure only options whose
			// predictions are uncertain or near the cutoff"; with a budget for
			// ~20 skills nearly every plain add is over-budget, and measuring
			// the lot was the expensive part). One probe solve answers it:
			// the re-solve's groups at the same values, but j valued OPTIMISTIC
			// (predictDiff(X+j, X).mean + the displaced pick's ctxVal +
			// PRUNE_KAPPA·SE, the same α/β optimism the §I.5 prior cut uses).
			// Knapsack solutions are monotone in item values: an option that
			// loses at its optimistic value loses at its true one too and can
			// never enter the solution, so measuring it changes nothing (an
			// option that cannot even fit the capacity is cut the same way:
			// mckpSolve drops it from the DP before the first cell). No model,
			// or one that has not seen these builds: measure. A model may only
			// certify what it has seen, and a weak fit carries huge SEs
			// (predScale, §I), so it self-silences here.
			const dSm = surrModel();
			// In-context value for the re-solve (see the re-solve comment
			// below). id + group parameters: the space's option list and the
			// re-solve's item view share one value function.
			const dValue = (id: string, groupId: string): number => {
				if (value.has(id) || !dSm || !dSm.covers(X.selection)) return ctxVal(id);
				const opt = space.byId.get(id);
				if (!opt) return ctxVal(id);
				const b = withOption(X.selection, opt);
				if (!dSm.covers(b.selection)) return ctxVal(id);
				const covering = X.selection.find(x => space.byId.get(x)?.groupId === groupId);
				return dSm.predictDiff(b.selection, X.selection).mean + (covering ? ctxVal(covering) : 0);
			};
			let dView: KnapGroup[] | null = null; // the re-solve's groups, pre-bandit values (lazily, first probe only)
			const overBudgetCut = (o: OptOption, b: BuildRefLite, covering: string | undefined): boolean => {
				const raw = surrogate;
				if (!raw || !raw.covers(X.selection) || !raw.covers(b.selection)) return false;
				const pd = raw.predictDiff(b.selection, X.selection);
				const vOpt = pd.mean + (covering ? ctxVal(covering) : 0) + PRUNE_KAPPA * pd.se;
				dView ??= knapGroups().map(g => ({ ...g, options: g.options.map(x => ({ ...x, value: dValue(x.id, g.groupId) })) }));
				const probe: KnapGroup[] = dView.map(g => g.groupId === o.groupId
					? { ...g, options: g.options.map(x => x.id === o.id ? { ...x, value: vOpt } : x) }
					: g);
				const sol = mckpSolve(probe, space.budget);
				if (!sol || sol.selection.get(o.groupId) === o.id) return false; // still wins optimistically (or no opinion): measure
				dbg('  §K over-budget skip', o.id, 'optimistic value', vOpt.toFixed(3), 'cannot take the re-solve');
				return true;
			};
			// Neighbourhood: drop each owned pick, add each uncovered option
			// (over-budget adds evaluated too, their numbers feed the re-solve;
			// §K: only the ones that can change it).
			const cands: BuildRefLite[] = [];
			const dropOf = new Map<string, string>(); // build id → dropped option
			const addedOf = new Map<string, { opt: string; replaced?: string; extraDrop?: string; pairWith?: string }>();
			for (const id of X.selection) {
				const b = remember(refOf(X.selection.filter(x => x !== id)));
				dropOf.set(b.id, id);
				cands.push(b);
			}
			for (const o of space.options) {
				if (o.forced || X.selection.includes(o.id)) continue;
				// Uncovered group: plain add. Covered group (i = current pick):
				// evaluate X − i + j — §8D "X + j (with tier replacement)", the
				// in-context number the knapsack re-solve needs to flip a group.
				const b = remember(withOption(X.selection, o));
				if (addDead(b, o.id)) continue; // §E never-add: recorded never to fire in this build
				const covering = X.selection.find(x => space.byId.get(x)?.groupId === o.groupId);
				if (!affordable(space, b.selection) && overBudgetCut(o, b, covering)) continue; // §K
				addedOf.set(b.id, covering ? { opt: o.id, replaced: covering } : { opt: o.id });
				cands.push(b);
			}
			// Pair adds (§8F move 4, early via the trivial v⁰>0 flag — Stage E
			// later replaces this flag with surrogate synergy detection): builds
			// where TWO individually-small options pay off together. On round 0
			// of each restart the seed set widens to best-positive × every free
			// option — a synergy can hide behind a partner whose own Δ looks
			// negative (overlap masking), so don't gate on its sign there.
			{
				const valOf = (id: string) => value.get(id) ?? v0.get(id)?.mean ?? 0;
				const free = space.options.filter(o => !o.forced && !X.selection.includes(o.id));
				const pos = free.filter(o => valOf(o.id) > 0).sort((a, b) => valOf(b.id) - valOf(a.id));
				const pairSet = new Set<string>();
				const addPair = (a: OptOption, c: OptOption) => {
					if (a.groupId === c.groupId) return;
					const key = a.id < c.id ? a.id + '|' + c.id : c.id + '|' + a.id;
					if (pairSet.has(key)) return;
					pairSet.add(key);
					const [A, C] = a.id < c.id ? [a, c] : [c, a];
					const b = remember(withOption(withOption(X.selection, A).selection, C));
					if (addDead(b, A.id) || addDead(b, C.id)) return; // §E never-add
					// Either add can be an upgrade of a group X already holds, which
					// sells X's pick there: record it so the split puts it back.
					const sold = X.selection.filter(x => {
						const gid = space.byId.get(x)?.groupId;
						return gid === A.groupId || gid === C.groupId;
					});
					addedOf.set(b.id, { opt: A.id, pairWith: C.id, replaced: sold[0], extraDrop: sold[1] });
					cands.push(b);
				};
				for (let a = 0; a < pos.length && a < 3; a++) for (let c = a + 1; c < pos.length; c++) addPair(pos[a], pos[c]);
				if (it === 0) for (const a of pos.slice(0, 2)) for (const c of free) if (a.id !== c.id) addPair(a, c);
			}
			// §I.5: the surrogate enters this batch as the bandit's PRIOR (the
			// old α/β prune did the same job on inflated marginals — §I.1:
			// sqrt(se² + se²) counts every shared feature twice): a candidate
			// whose predicted Δ vs X, with the SE of the DIFFERENCE from
			// predictDiff, has an optimistic bound (gain + PRUNE_KAPPA·SE, the
			// same α/β rule §8 E used) under δ_min is cut before its first
			// race. No opinion (either build holds unseen features) → it races;
			// everything that races lives and dies by the §9/§D ladder exactly
			// as before. This decides what to simulate (P1) — the re-solve
			// below still runs on measured values plus the model's in-context
			// values (§I.5).
			dbg('D s', s, 'it', it, 'X', X.id || '(base)', 'cands', cands.length);
			const bres = await banditVsIncumbent(sev, {
				ns: NS_SEARCH, scenarioIdx: si, incumbent: X,
				candidates: cands.sort((a, b) => (a.id < b.id ? -1 : 1)), pick: searchPick, cfg,
				prior: diffPrior(surrogate, X), // the raw fit, not the r2-gated one (see diffPrior)
				stopped: () => ctrl.stopped() || overBudget() || overShare() || (!converted && Date.now() > dDeadline),
			});
			if (bres.truncated) { dbg('  D batch truncated, the branch window is over'); break; }
			if (bres.priorCut) dbg('  prior-cut', bres.priorCut, 'of', cands.length, 'candidates (Δ-SE bound under δ_min)');
			const outcomes = bres.measured; // eliminated candidates' numbers feed the re-solve too (§8D)
			if (bres.capCut) { // §D.4: the alive cap bound this batch, not the indifference zone
				dbg('  D alive cap cut', bres.capCut, 'candidates beyond', BANDIT_MAX_ALIVE);
				emit('incontext', `${tagOf(s)} · alive cap cut ${bres.capCut}`, provisional(X));
			}
			applyMeasured(outcomes, dropOf, addedOf);
			for (const out of outcomes) surrHarvest(out.build);
			surrHarvest(X); surrRefit();
			for (const out of outcomes) dbg('  meas', out.survived ? '+' : '-', out.build.id || '(base)', 'Δ', out.diff.mean.toFixed(3), 'n', out.diff.n);
			// Re-solve the knapsack with in-context values. §I.5 value provider:
			// measured value (shrunk toward v⁰) wins; else, when the model saw
			// both builds, its IN-CONTEXT option value — predictDiff(X+o, X)
			// reads the option coefficient together with its pair terms against
			// the incumbent's own skills — replaces the out-of-context v⁰
			// (adding back the displaced pick's value, same arithmetic as
			// applyMeasured). Uncovered options keep the old v⁰ fallback.
			// (The value function itself, dValue, is defined with the §K
			// probe above; it reads the `value` map, so calling it now sees
			// this round's measurements.)
			const groups: KnapGroup[] = knapGroups().map(g => ({
				...g,
				options: g.options.map(o => ({ ...o, value: dValue(o.id, g.groupId) })),
			}));
			const sol = mckpSolve(groups, space.budget);
			const Y = sol ? remember(refOf(selFromKnap(sol.selection.values()))) : X;
			surrHarvest(Y); surrRefit();
			if (Y.id === X.id) { dbg('  Y==X, stop'); break; } // the build stopped changing
			dbg('  re-solve Y', Y.id || '(base)');
			// Adopt only on a significant improvement (lower CI bound > 0, §8D).
			// §D.3: sequential test, one candidate. Grow Y vs X in rungs and
			// stop as soon as the SEQ_ADOPT_Z band excludes 0 either way or Y's
			// 95% upper bound falls under δ_min (indifference zone: the best case
			// is below what is worth chasing, so no more races). On the app's
			// own ℓ unit (finish speed, σΔ ≈ 0.20 L live) the 150-seed first
			// rung resolves to 1.96·0.20/√150 ≈ 0.032 L — just above the
			// Standard δ_min of 0.03 L, so a dead candidate usually takes one
			// more rung before the zone drops it.
			let d: PairedDiff | null = null;
			let held = Math.min(cfg.batchCap, Math.max(150, filled(sev, NS_SEARCH, si, X)));
			for (;;) {
				const pos = Array.from({ length: held }, (_, i) => i);
				await sev.ensure([
					{ ns: NS_SEARCH, scenarioIdx: si, build: X, positions: pos, incumbent: X },
					{ ns: NS_SEARCH, scenarioIdx: si, build: Y, positions: pos, incumbent: X },
				]);
				d = sev.paired(NS_SEARCH, si, Y, X, searchPick);
				if (!d || held >= cfg.batchCap || ctrl.stopped()) break;
				if (seqLo(d) > 0 || seqHi(d) < 0) break; // significant either way, §8D (sequential bound)
				if (d.ci95[1] < cfg.deltaMinL) break; // Y cannot show an improvement worth having
				held = Math.min(cfg.batchCap, Math.max(held + BANDIT_RUNG_MIN_SEEDS, Math.ceil(held * 1.5)));
			}
			dbg('  adopt test Δ', d ? d.mean.toFixed(3) : 'null', 'ci', d ? JSON.stringify(d.ci95.map(x => +x.toFixed(3))) : '');
			let adoptedNow = false;
			// §E never-add: a build whose own telemetry already shows one of
			// its skills recorded zero is not adopted, significant or not (a
			// dead skill only ever "wins" on noise).
			if (d && seqLo(d) > 0 && !deadSkills(sev, si, Y).length) {
				X = Y;
				assertFeasible(space, X.selection); // §3.B.1: an over-budget build can never be X
				traceAdopt(X, 'resolve');
				adoptedNow = true;
			} else {
				// Fallback (plan §8F "adopt the best significant improvement"
				// honored inside D): a bandit survivor with a significant Δ is a
				// safer step than the combined re-solve; hill-climb one move.
				// §3.B.1: only AFFORDABLE survivors qualify — over-budget "X + j"
				// candidates are measured for their knapsack numbers, never
				// adopted (they walked X out of budget and lost the restart).
				const sure = outcomes.filter(out => out.survived && out.diff.n >= 2 && out.diff.ci95[0] > 0
					&& affordable(space, out.build.selection) && !deadSkills(sev, si, out.build).length)
					.sort((a, b) => b.diff.mean - a.diff.mean);
				if (sure.length) {
					X = sure[0].build;
					assertFeasible(space, X.selection);
					traceAdopt(X, 'fallback');
					adoptedNow = true;
					dbg('  fallback adopt', X.id || '(base)', sure[0].diff.mean.toFixed(3));
				}
			}
			if (adoptedNow) {
				for (const id of X.selection) if (!histAdopted.has(id)) histAdopted.add(id);
				emit('incontext', `adopted`, provisional(X));
			} else break;
		}

		// ── Stage F: certified local search + iterated local search (§C) ──────
		// Replaces the old capped sweep (3 rounds × 14 estimate-batched moves
		// pruned by the additive estimate). Now the whole feasible N1
		// neighbourhood — drop, add, swap (same-group = tier move; also every
		// drop's refill), 2-for-1 (which contains the upgrade-and-sell shape:
		// sell a filler, buy the higher tier) and 1-for-2 — is enumerated every
		// round — every build within one such move of X. That is NOT every
		// feasible build: pure pair adds (two in, none out — Stage D races
		// those) and 2-for-2 or wider moves (N2 / kicks) are outside it, so a
		// certified 1-move peak certifies these move shapes only. Screening is
		// the §D bandit with its indifference zone, run in waves of CLIMB_WAVE:
		// bad moves die at the first rung, seeds go to contenders. Move order
		// (surrogate acquisition / Σ ctxVal) only sequences the waves; it never
		// excludes a move. The one bound-based exception is §I.5's Δ-SE prior:
		// a wave candidate the model certifies hopeless under δ_min never races,
		// and it counts as resolved for the wave's certification.
		// A round ends three ways:
		//  - adopt the strongest significant improver (one move per round; N1
		//    is rebuilt against the new incumbent next round, and the waves the
		//    round never screened get re-enumerated anyway), or
		//  - every screened candidate's UCB sits under δ_min with no improver:
		//    a CERTIFIED peak, the §C stop certificate. The waves run with the
		//    LUCB rival cut off (only the indifference zone may drop a
		//    candidate) and maxAlive ≥ wave size (no candidate can be cap-cut
		//    out of the proof), so "the round is clean" really bounds every Δ.
		//    Or
		//  - a candidate the zone could not resolve within the ladder ceiling
		//    (§D.4: the indifference zone stopped separating this
		//    neighbourhood): keep the best build, uncertified, and no kicks.
		// There is no round cap (§C): ctrl.stopped(), the preset time budget
		// and the per-restart climbRaces budget bound the loop. After a
		// certified peak the ILS kicks cfg.kicks times (k = 2–4 random
		// feasible swaps biased toward low in-build value) and re-climbs; the
		// new peak is accepted only on a significantly better paired Δ. The
		// peak is finally screened against N2 (2-for-2 swaps among the 8
		// lowest-value owned × the 8 best free options, §C's final-
		// recommendation check) before Stage G.
		const climbRaces0 = sev.racesRun();
		const climbAt = Date.now();
		// The preset climbRaces, raised per climb so it buys at least TWO full
		// first-rung screens of the N1 the climb starts from (one adopting
		// round + one certifying round). At Standard, 80k races is only ~1,600
		// candidates at 50 seeds each while realistic N1s run 1,000–5,000, so
		// every round was cut mid-screen and the peak could never certify. The
		// preset time budget still bounds the run.

		// A converted Quick's climb leaves the polish's reserve unspent. The
		// timed polish and every other run keep their whole budget.
		let climbBudget = Math.max(0, climbRacesFor(cfg.climbRaces) - (isPolish ? 0 : quickPolishReserved));
		// The converted polish runs on the reserve plus the reprice growth, read
		// here because the restart-end check has already grown the budget.
		if (isPolish && converted && quickPolishReserved > 0 && asRacesInfo && asRaces) {
			climbBudget = quickPolishFund({
				reserve: quickPolishReserved, firstBudget: asRacesInfo.budget,
				budget: budgetRaces, racesUsed: sev.racesRun() - races0,
			}).races;
		}
		const restartRaces0 = sev.racesRun();
		// A converted Quick's climb stops where the polish's reserve begins: its
		// own climbRaces budget is raised to two full N1 screens on a real pool,
		// so the run budget is the part that has room to hold back.
		const climbStopAt = converted && !isPolish && quickPolishReserved > 0
			? Math.max(0, budgetRaces - quickPolishReserved)
			: Infinity;
		// A converted run's wall is checked inside the climb too, so the first
		// restart cannot spend the whole budget before a boundary sees it. The
		// polish reads a shorter window, when it still has races to give back.
		const climbOut = (): boolean => {
			if (ctrl.stopped() || overBudget() || overShare()) return true;
			if (converted) {
				const races = sev.racesRun() - climbRaces0;
				const ms = Date.now() - climbAt;
				const minRaces = isPolish ? POLISH_WALL_MIN_SAMPLE_RACES : WALL_MIN_SAMPLE_RACES;
				const minMs = isPolish ? POLISH_WALL_MIN_SAMPLE_MS : WALL_MIN_SAMPLE_MS;
				if (races >= minRaces && ms >= minMs) {
					if (wallGuard(isPolish ? 'polish' : 'wall-guard', (races / ms) * 1000, false)) return true;
					// A shrink inside the polish also caps the polish's own race
					// budget, so its later waves size to the wall the guard set.
					if (isPolish) climbBudget = Math.min(climbBudget, races + Math.max(0, budgetRaces - (sev.racesRun() - races0)));
				}
			}
			return (!converted && Date.now() > clock.deadline) || sev.racesRun() - climbRaces0 >= climbBudget
				|| sev.racesRun() - races0 >= climbStopAt;
		};

		/** Races this restart's climb may still run: its race budget, and the
		 *  time left in its slice at this restart's own rate. A fresh restart has
		 *  no rate yet, so the race budget alone decides until one is measured. */
		const climbRoom = (): number => {
			const byRaces = Math.min(climbBudget - (sev.racesRun() - climbRaces0), raceEnd - sev.racesRun());
			if (converted || !Number.isFinite(clock.deadline)) return byRaces;
			const measured = sev.racesRun() - restartRaces0;
			if (measured <= 0) return byRaces;
			const rate = measured / Math.max(1, Date.now() - clock.at);
			return Math.min(byRaces, Math.max(0, clock.deadline - Date.now()) * rate);
		};
		// Ladder ceiling (§D.4 sizing): past ~4× the measured-σΔ δ-resolve
		// count ((2·1.96·σΔ/δ_min)²) growth cannot flip a δ-zone verdict, so a
		// candidate at the ceiling with UCB ≥ δ_min is reported unresolved
		// instead of burning seeds to the preset batch cap. The §C climb makes
		// climbRaces, not batchCap, its race budget. σΔ here is the calibrated
		// ℓ one (§7.3) while the ladder decides on the §F currency: near the
		// finish line the two are the same number (slope 1), and this is a
		// ceiling on growth, not a decision — a currency with less noise simply
		// resolves before reaching it.
		// Never past the seed list: a larger ceiling made a long-lived
		// candidate throw "position … beyond s list" instead of ending
		// unresolved at the ceiling.
		const climbRungCeil = Math.min(SEED_LIST_SIZE, Number.isFinite(noise.sigmaDeltaLead)
			? Math.max(BANDIT_START_SEEDS * 2, Math.ceil(4 * Math.pow((2 * 1.96 * noise.sigmaDeltaLead) / cfg.deltaMinL, 2)))
			: cfg.batchCap);
		const significantBetter = async (better: BuildRefLite, against: BuildRefLite): Promise<boolean> => {
			// The same sequential test Stage D's adoption test runs: grow the
			// held common prefix until the paired CI excludes 0 either way, the
			// gain falls under δ_min, or the batch cap holds.
			let d: PairedDiff | null = null;
			let held = Math.min(cfg.batchCap, Math.max(150, filled(sev, NS_SEARCH, si, better), filled(sev, NS_SEARCH, si, against)));
			for (;;) {
				const pos = Array.from({ length: held }, (_, i) => i);
				await sev.ensure([
					{ ns: NS_SEARCH, scenarioIdx: si, build: better, positions: pos, incumbent: against },
					{ ns: NS_SEARCH, scenarioIdx: si, build: against, positions: pos, incumbent: against },
				]);
				d = sev.paired(NS_SEARCH, si, better, against, searchPick);
				if (!d || held >= cfg.batchCap || ctrl.stopped()) break;
				if (seqLo(d) > 0 || seqHi(d) < 0) break; // significant either way, §8D (sequential bound)
				if (d.ci95[1] < cfg.deltaMinL) break; // cannot show an improvement worth having
				held = Math.min(cfg.batchCap, Math.max(held + BANDIT_RUNG_MIN_SEEDS, Math.ceil(held * 1.5)));
			}
			return !!d && seqLo(d) > 0;
		};
		const makeKick = (Xc: BuildRefLite, kickIdx: number, level = 0): BuildRefLite => {
			// k = 2–4 random feasible swaps (§C), drop side skewed toward low
			// in-build value. The PRNG is keyed by identity+restart+kick index,
			// so a kick depends only on those (P6). A wide search raises
			// `level` after failed kicks: more swaps, and the sold skill is
			// picked uniformly, so a strong skill can go too.
			const rng = mulberry32(fnv1a(`${Xc.id}\u0000${s}\u0000${kickIdx}`));
			const valOf = (id: string): number => value.get(id) ?? v0.get(id)?.mean ?? 0;
			let sel = [...Xc.selection];
			const [kLo, kHi] = kickSizeRange(level);
			const k = kLo + Math.floor(rng() * (kHi - kLo + 1));
			let moved = 0;
			for (let step = 0; step < k; step++) {
				const owned = sel.filter(id => !space.byId.get(id)?.forced);
				if (!owned.length) break;
				const asc = [...owned].sort((a, b) => valOf(a) - valOf(b) || (a < b ? -1 : 1));
				// squared rng: low-value skew (uniform at a raised level)
				const drop = asc[Math.floor(asc.length * (level > 0 ? rng() : rng() * rng()))];
				const afterDrop = sel.filter(id => id !== drop);
				// §E never-add: skip a refill whose add is recorded never to
				// fire in the build it would create.
				const free = affordableAdds(space, afterDrop)
					.filter(o => !addDead(refOf(applyMove(space, afterDrop, [], [o.id])), o.id));
				if (!free.length) { sel = afterDrop; moved++; continue; } // nothing affordable: a pure sell
				const desc = [...free].sort((a, b) => valOf(b.id) - valOf(a.id) || (a.id < b.id ? -1 : 1));
				const take = desc[Math.floor(desc.length * rng() * rng())]; // random, better end weighted
				sel = applyMove(space, afterDrop, [], [take.id]);
				moved++;
			}
			if (!moved && sel.length) sel = sel.slice(1); // never kick to the same build: sell something
			const b = remember(refOf(sel));
			assertFeasible(space, b.selection); // affordableAdds/applyMove keep budget + one-per-group
			return b;
		};
		/** What each move of a wave sold and bought, for applyMeasured. */
		const moveMaps = (wave: FMove[]) => {
			const dropOf = new Map<string, string>();
			const addedOf = new Map<string, { opt: string; replaced?: string; extraDrop?: string; pairWith?: string }>();
			for (const mv of wave) {
				if (mv.adds.length === 0 && mv.drops.length === 1) dropOf.set(mv.b.id, mv.drops[0]);
				else if (mv.adds.length === 1) addedOf.set(mv.b.id,
					mv.drops.length >= 2 ? { opt: mv.adds[0], replaced: mv.drops[0], extraDrop: mv.drops[1] }
						: mv.drops.length === 1 ? { opt: mv.adds[0], replaced: mv.drops[0] } : { opt: mv.adds[0] });
				else if (mv.adds.length === 2) addedOf.set(mv.b.id, mv.drops.length === 1
					? { opt: mv.adds[0], pairWith: mv.adds[1], replaced: mv.drops[0] }
					: { opt: mv.adds[0], pairWith: mv.adds[1] });
			}
			return { dropOf, addedOf };
		};
		const screenWaves = async (inc: BuildRefLite, moves: FMove[], tag: string): Promise<{ best: BanditOutcome | null; unresolved: number }> => {
			let best: BanditOutcome | null = null;
			let unresolved = 0;
			let cut = false;
			for (let w0 = 0; w0 < moves.length; w0 += CLIMB_WAVE) {
				if (w0 > 0 && climbOut()) { cut = true; break; } // budget/Stop mid-round: nothing this round is certified
				const wave = moves.slice(w0, w0 + CLIMB_WAVE);
				// Per-wave rung ceiling: the ladder may never outgrow the restart's
				// remaining climb budget — the bandit cannot check races mid-ladder,
				// so the budget is converted into a per-candidate seed cap here.
				const remain = Math.min(climbBudget - (sev.racesRun() - climbRaces0), raceEnd - sev.racesRun());
				const rungCeil = Number.isFinite(remain)
					? Math.min(climbRungCeil, Math.max(BANDIT_CHUNK_SIZE * 5, Math.floor(remain / (wave.length + 1))))
					: climbRungCeil;
				const { dropOf, addedOf } = moveMaps(wave);
				climbStats.waves++;
				emit('local', `${tag} · ${Math.min(w0 + CLIMB_WAVE, moves.length)}/${moves.length} moves screened`, provisional(inc));
				const bres = await banditVsIncumbent(sev, {
					ns: NS_SEARCH, scenarioIdx: si, incumbent: inc,
					candidates: wave.map(m => m.b), pick: searchPick, cfg,
					rungMin: BANDIT_CHUNK_SIZE, rungCeil,
					maxAlive: wave.length, lucbCut: false,
					prior: diffPrior(surrogate, inc), // §I.5 (see Stage D): a bound-certified wave candidate never races
					// STOP, the time budget or the climb's race budget ends the
					// ladder before its next rung. Only a ladder that really ended
					// early marks the round cut: it certifies nothing.
					stopped: () => (climbOut() ? (cut = true) : false),
				});
				if (bres.truncated) cut = true; // an unscreened wave certifies nothing
				applyMeasured(bres.measured, dropOf, addedOf);
				for (const out of bres.measured) surrHarvest(out.build);
				for (const out of bres.measured) {
					// Adopt: a significant improvement (Z-CI lower bound above 0,
					// at least two common seeds).
					if (out.diff.n >= 2 && out.diff.ci95[0] > 0) {
						if (!best || out.diff.mean > best.diff.mean) best = out;
						continue;
					}
					// Certifiably hopeless: the ladder's own optimism β(n) — floored
					// at Z (bandit.ts) — already puts the optimistic Δ under δ_min (that is
					// what a δ-zone drop means). Anything else (still alive at the
					// ceiling, or never measured) blocks certification.
					const upb = out.diff.mean + betaOf(out.diff.n) * (out.diff.sem || 0);
					if (out.diff.n < 2 || upb >= cfg.deltaMinL) unresolved++;
				}
				// A candidate that errored out of `measured` cannot be certified
				// either — but a §I.5 prior cut can: the Δ-SE bound certifies it
				// hopeless (the one sanctioned exception to "race everything"),
				// so it is resolved and comes off the unresolved head count.
				unresolved += Math.max(0, wave.length - bres.measured.length - bres.priorCut);
				if (best) break; // significant improver: adopt without screening the rest
			}
			if (cut) unresolved = Math.max(unresolved, 1); // an unscreened round certifies nothing
			surrHarvest(inc);
			surrRefit();
			return { best, unresolved };
		};
		/** The race wave's target gain and seed cap at a refinement level: g is
		 *  the gain a no-gain move is set aside under after CLIMB_TARGET_SEEDS
		 *  seeds at the noise this wave measured, halved per level and never
		 *  below δ_min. A move gets CLIMB_NMAX_FACTOR times the seeds that show
		 *  a gain of g, within the seed list and the restart's room. */
		const targetSeeds = input.climbTargetSeeds ?? CLIMB_TARGET_SEEDS;
		const targetOf = (waveLen: number, level: number) => (sigma: number) => {
			const g = Number.isFinite(sigma)
				? Math.max(cfg.deltaMinL, (SEQ_ADOPT_Z * sigma) / Math.sqrt(targetSeeds) / 2 ** level)
				: cfg.deltaMinL;
			const byNoise = Number.isFinite(sigma) ? Math.ceil(CLIMB_NMAX_FACTOR * Math.pow((SEQ_ADOPT_Z * sigma) / g, 2)) : cfg.batchCap;
			const room = climbRoom();
			const byRoom = Number.isFinite(room) ? Math.max(BANDIT_CHUNK_SIZE * 5, Math.floor(room / (waveLen + 1))) : Infinity;
			return { g, nMax: Math.min(SEED_LIST_SIZE, byNoise, byRoom) };
		};
		/**
		 * The race climb's round (`climb: 'race'`): one raceWave per wave, the
		 * first confirmed improver adopted. A climb that cannot afford the rest
		 * of its neighbourhood (the empty waves' average cost times the waves
		 * left, against climbRoom less what is held back for the polish) stops
		 * after CLIMB_PATIENCE empty waves in a row and is settled at its
		 * target gain: the move order put the likely
		 * improvers first. One that can afford it screens every wave, so a small
		 * pool or an unbounded run can still certify its peak.
		 */
		const raceWaves = async (inc: BuildRefLite, movesIn: FMove[], tag: string, level: number, reserve = 0): Promise<{ best: BanditOutcome | null; unresolved: number; cut: boolean; g: number }> => {
			let unresolved = 0, empties = 0, emptyRaces = 0, g = cfg.deltaMinL;
			let cut = false;
			let best: BanditOutcome | null = null;
			// A finer level is a second look at a neighbourhood already raced: the
			// moves with the best optimistic Δ on the seeds they have go first
			// (unraced ones keep their order, after them), and the waves halve
			// per level, so the room goes to the near misses of the coarser pass.
			let moves = movesIn;
			if (level > 0) {
				const keyOf = (m: FMove): number => {
					const d = sev.paired(NS_SEARCH, si, m.b, inc, searchPick);
					return d && d.n >= 2 && Number.isFinite(d.sem) ? d.mean + SEQ_ADOPT_Z * d.sem : -Infinity;
				};
				const keyed = movesIn.map((m, i) => ({ m, i, k: keyOf(m) }));
				keyed.sort((a, b) => (b.k - a.k) || (a.i - b.i));
				moves = keyed.map(x => x.m);
			}
			const waveLen = Math.max(16, CLIMB_WAVE >> level);
			for (let w0 = 0; w0 < moves.length; w0 += waveLen) {
				if (w0 > 0 && climbOut()) { cut = true; unresolved += moves.length - w0; break; }
				const wave = moves.slice(w0, w0 + waveLen);
				const { dropOf, addedOf } = moveMaps(wave);
				emit('local', `${tag} · ${Math.min(w0 + waveLen, moves.length)}/${moves.length} moves screened`, provisional(inc));
				const r = await raceWave(sev, {
					ns: NS_SEARCH, scenarioIdx: si, incumbent: inc,
					candidates: wave.map(m => m.b), pick: searchPick, cfg,
					targetOf: targetOf(wave.length, level),
					prior: diffPrior(surrogate, inc), // §I.5, as the certify climb
					stopped: climbOut,
				});
				climbStats.waves++;
				climbStats.targetL = Math.max(climbStats.targetL, r.g);
				g = Math.max(g, r.g);
				applyMeasured(r.measured, dropOf, addedOf);
				for (const out of r.measured) surrHarvest(out.build);
				if (r.adopted) { best = r.adopted; break; }
				unresolved += r.unresolved;
				const left = moves.length - w0 - wave.length;
				if (r.cut) { cut = true; unresolved += left; break; }
				empties++;
				emptyRaces += r.races;
				if (left > 0 && empties >= CLIMB_PATIENCE) {
					const need = (emptyRaces / empties) * Math.ceil(left / waveLen);
					if (need > climbRoom() - reserve) {
						dbg(`  ${tag}: ${empties} empty waves, the other ${left} moves need ~${Math.round(need)} races, settled at g = ${r.g.toFixed(3)} L`);
						climbStats.stalls++;
						unresolved += left;
						break;
					}
				}
			}
			surrHarvest(inc);
			surrRefit();
			return { best, unresolved, cut, g };
		};
		/** Climb from startX. A race climb starts at refinement level levelMin
		 *  and, settled there, halves its target gain (level + 1) while it can go
		 *  lower, up to levelMax; an adoption starts it over at levelMin. */
		const climbToPeak = async (startX: BuildRefLite, tag: string, levelMin = 0, levelMax = 0, reserve = 0): Promise<{ X: BuildRefLite; p1: boolean; p2: boolean; settled?: boolean; g?: number }> => {
			let Xc = startX;
			let level = levelMin;
			const adopt = (out: BanditOutcome): void => {
				Xc = remember(out.build);
				climbStats.adoptions++;
				assertFeasible(space, Xc.selection); // §3.B.1: X stays affordable at every adoption
				for (const id of Xc.selection) histAdopted.add(id);
				traceAdopt(Xc, 'climb');
			};
			let firstRound = true;
			for (;;) {
				// §E dead-skill drops come first: adopted without a test and
				// without spending races. The top-up (the only thing this can
				// cost, cached seeds free) is spent just to READ the floor: a
				// build measured thinner than DEAD_SKILL_MIN_SEEDS must not be
				// judged on its first handful of seeds.
				Xc = sellDead(Xc);
				const t = tele(Xc);
				if (t && t.seeds < DEAD_SKILL_MIN_SEEDS && Xc.selection.some(id => !t.counts[id]) && !climbOut()) {
					await sev.ensure([{ ns: NS_SEARCH, scenarioIdx: si, build: Xc, positions: Array.from({ length: DEAD_SKILL_MIN_SEEDS }, (_, i) => i) }]);
					Xc = sellDead(Xc);
				}
				pinSearch(s, Xc); // §K: the climb's incumbent is pinned for this round's ladders
				if (climbOut()) return { X: Xc, p1: false, p2: false };
				const moves = n1Moves(space, Xc, ctxVal, cfg.deltaMinL, histAdopted, surrScore(Xc), addDead);
				if (!moves.length) return { X: Xc, p1: true, p2: true }; // degenerate space: X is the only build
				if (firstRound && Number.isFinite(climbBudget)) {
					const screen = (moves.length + 1) * BANDIT_CHUNK_SIZE * 5; // bandit start rung, every candidate + X
					climbBudget = Math.max(climbBudget, sev.racesRun() - climbRaces0 + 2 * screen);
				}
				firstRound = false;
				const r: { best: BanditOutcome | null; unresolved: number; cut?: boolean; g?: number } = race
					? await raceWaves(Xc, moves, level ? `${tag} · finer ×${2 ** level}` : tag, level, reserve)
					: await screenWaves(Xc, moves, tag);
				if (r.best) { adopt(r.best); level = levelMin; continue; }
				// A cut round certifies nothing, whatever its count says.
				if (r.unresolved > 0 || r.cut) {
					// A race climb settled at a target above δ_min refines while
					// it has room: the same neighbourhood at half the target.
					if (race && !r.cut && level < levelMax && (r.g ?? 0) > cfg.deltaMinL && !climbOut()) { level++; continue; }
					dbg(`  ${tag}: ${r.unresolved} N1 candidate(s) unresolved, kept uncertified`);
					// A race climb is settled here (patience, or moves set aside
					// above δ_min) unless the budget cut it, so its kicks run.
					return { X: Xc, p1: false, p2: false, settled: race && !r.cut, g: r.g };
				}
				// Certified N1 peak (§C). Screen the recommendation against N2.
				const n2 = n2Moves(space, Xc, ctxVal, cfg.deltaMinL, histAdopted, addDead);
				if (!n2.length) return { X: Xc, p1: true, p2: true };
				if (climbOut()) return { X: Xc, p1: true, p2: false };
				const r2 = race ? await raceWaves(Xc, n2, `${tag} N2`, level, reserve) : await screenWaves(Xc, n2, `${tag} N2`);
				if (r2.best) { adopt(r2.best); level = levelMin; continue; } // a 2-for-2 improves: re-climb from there
				return { X: Xc, p1: true, p2: r2.unresolved === 0 };
			}
		};
		// Race climb: with kicks to run, the climb and every kick climb stay at
		// the first target and the end of the restart refines the final peak.
		// Without kicks the climb refines right away. With no limit at all
		// (Until stopped), a visit refines CLIMB_POLISH_LEVELS halvings per
		// pass it has had, so the other starts still get their turn.
		const room0 = climbRoom();
		const levelCap = Number.isFinite(room0) ? Infinity : CLIMB_POLISH_LEVELS * (passOf[s] + 1);
		const polishLater = race && !finalPolish && kicksPerVisit > 0;
		const polishReserve = polishLater && Number.isFinite(room0) ? CLIMB_POLISH_SHARE * room0 : 0;
		let peak = isPolish
			? await climbToPeak(X, tagOf(s), 1, levelCap)
			: await climbToPeak(X, `${tagOf(s)} climb`, 0, race && !polishLater && !finalPolish ? levelCap : 0, polishReserve);
		let kickIdx = 0;
		let failedKicks = 0; // in a row; a wide search grows the kick with it
		const wide = !!input.wideSearch;
		// A wide search also kicks a peak the climb could not certify: that peak
		// is where the search would otherwise stop looking.
		while (!isPolish && (peak.p1 || wide || !!peak.settled) && kickIdx < kicksPerVisit && !climbOut() && (!race || climbRoom() > polishReserve)) {
			const level = wide ? kickLevelOf(failedKicks, cfg.kickGrowAfter) : 0;
			const Xk = makeKick(peak.X, kickIdx, level);
			kickIdx++;
			// Degenerate space (nothing kickable): the kick could not change the
			// build, so no later kick can either — stop kicking this restart.
			// A wide search only stops when nothing is owned: a kick that swapped
			// back to the same build counts as a failed kick, and the next one is
			// bigger.
			if (Xk.id === peak.X.id) {
				if (wide && peak.X.selection.some(id => !space.byId.get(id)?.forced)) { failedKicks++; continue; }
				dbg('  ILS kick impossible (nothing owned), stopping'); break;
			}
			const size = wide ? ` · ${kickSizeRange(level).join('-')} swaps` : '';
			emit('local', `${tagOf(s)} ILS kick ${kickIdx}/${kicksPerVisit}${size}`, provisional(Xk));
			const r = await climbToPeak(Xk, `restart ${s + 1} kick ${kickIdx} climb`, 0, 0, polishReserve);
			// Accept only a certified peak that beats the current one
			// significantly (§C); anything else falls back to the old peak. A
			// wide search kicks uncertified peaks too, so it takes an uncertified
			// one on the same significance test.
			if ((r.p1 || wide || !!r.settled) && (await significantBetter(r.X, peak.X))) {
				dbg('  ILS kick accepted', r.X.id || '(base)');
				peak = r;
				failedKicks = 0;
			} else {
				dbg('  ILS kick rejected');
				failedKicks++;
			}
		}
		// The race climb's polish: the final peak at finer targets, with the
		// room the kicks left. It only moves on tested adoptions, so its end is
		// never a step back from the peak it starts at.
		if (polishLater && (peak.g ?? 0) > cfg.deltaMinL && !climbOut()) {
			peak = await climbToPeak(peak.X, `${tagOf(s)} polish`, 1, levelCap);
		}
		// The climb lane's rate: steady-state work, past the screening spike and
		// the cache-heavy Stage D. Wall repricing and the guard read it.
		{
			const climbed = ev.racesRun() - climbRaces0;
			const climbedMs = Date.now() - climbAt;
			if (climbed >= WALL_MIN_SAMPLE_RACES && climbedMs >= WALL_MIN_SAMPLE_MS) lastClimbRate = (climbed / climbedMs) * 1000;
		}
		X = peak.X;
		remember(X);
		if (!restartEnds.some(e => e.id === X.id)) restartEnds.push(X);
		if (!passEnds.some(e => e.id === X.id)) passEnds.push(X);
		traceRestartEnd(X);
		peakCerts.set(X.id, { p1: peak.p1, p2: peak.p2 });
		pinnedInc.delete(s); // this restart is over: its end is pinned as a restart end
		pinSearch(); // §K: the end just reached is pinned from here on
		restartRaceMarks.push(ev.racesRun()); // §K plan: all routes, the estimate for the rest
	};
	for (let s = 0; s < startBuilds.length; s++) {
		if (ctrl.stopped()) break;
		if (overBudget()) { dbg('budget hit at restart', s); break; }
		const isPolish = s === polishIdx;
		// A budget for each restart (race climb): the time left, shared by the
		// restarts still to run, so the first climb cannot spend the whole run.
		// Whatever a restart leaves unused carries over to the next one.
		const at = Date.now();
		const deadline = !(race && Number.isFinite(cfg.timeBudgetMs)) ? Infinity
			: isPolish ? searchEnd
				: at + Math.max(0, restartsEnd - at) / Math.max(1, startBuilds.length - s);
		restartAt = at; // §K time left: the start in progress
		// G1: the next restart runs on the branch pool while the foreground
		// carries the restarts after it. The device works for the whole window
		// instead of one slice, since a device race is slower than a CPU race.
		// Off for a race budget: shared cache would change the races each restart
		// is charged for and break fixed-budget determinism, so untimed runs never
		// pair. Only time-bounded runs, which are not repeatable, ever do.
		// F7: a cold branch session pays its open inside the first batch, so a pair
		// whose window cannot cover about three opens would spend it on nothing.
		const pairWorthOpen = (ev.backgroundWarm?.() ?? false) || restartsEnd - Date.now() >= 3 * gpuOpenCostMs();
		const pair = !!cfg.concurrentRestarts && !isPolish && Number.isFinite(cfg.timeBudgetMs)
			&& s + 1 < startBuilds.length && s + 1 !== polishIdx && typeof ev.ensureBackground === 'function'
			&& pairWorthOpen;
		if (pair) {
			// F1: the branch only takes work the time left can pay for. A launch
			// that starts before restartsEnd would otherwise run past it and hold
			// Stage G; with less than one launch floor left the restart stays put.
			// F2: a batch still in flight at restartsEnd is left behind, so the run
			// closes on the branch's last adopted end instead of waiting for it.
			const limited = (reqs: EnsureReq[]): Promise<{ jobErrors: Array<{ jobId: string; error: string }>; truncated?: boolean }> => {
				const left = restartsEnd - Date.now();
				if (left <= 0) { ev.abortBackground?.(); return Promise.resolve({ jobErrors: [], truncated: true }); }
				const run = ev.ensureBackground!(reqs);
				run.catch(() => { /* the aborted batch reports nothing */ });
				return new Promise(resolve => {
					const timer = setTimeout(() => { ev.abortBackground?.(); resolve({ jobErrors: [], truncated: true }); }, left);
					run.then(r => { clearTimeout(timer); resolve(r); }, () => { clearTimeout(timer); resolve({ jobErrors: [], truncated: true }); });
				});
			};
			const capBranch = async (reqs: EnsureReq[]) => {
				const left = restartsEnd - Date.now();
				const asked = reqs.reduce((n, r) => n + r.positions.length, 0);
				if (left <= 0 || asked <= 0) return { jobErrors: [], truncated: true };
				const fit = currentGpuFit();
				if (!fit) return limited(reqs);
				const room = left - BRANCH_BATCH_RESERVE_MS - fit.floor;
				const fits = Math.floor(room / Math.max(1e-6, fit.slope));
				if (fits < reqs.length) return { jobErrors: [], truncated: true };
				const projected = fit.floor + fit.slope * asked;
				if (projected <= left - BRANCH_BATCH_RESERVE_MS) return limited(reqs);
				const per = Math.max(1, Math.floor(fits / reqs.length));
				const capped = reqs.map(r => r.positions.length > per ? { ...r, positions: r.positions.slice(0, per) } : r);
				const cut = await limited(capped);
				return { ...cut, truncated: true };
			};
			const branch: SearchEvaluator = {
				...ev,
				ensure: capBranch,
				racesRun: () => ev.racesRun('background'),
			};
			const at2 = Date.now();
			const branchRun = runRestart(s + 1, branch, { at: at2, deadline: restartsEnd }, false);
			pendingBranch = branchRun;
			await runRestart(s, ev, { at, deadline }, false);
			restartMs.push(Date.now() - at);
			// F6: the branch is still running. Its duration joins the average
			// when it actually ends, not when the foreground start does.
			void branchRun.then(() => { restartMs.push(Date.now() - at2); }, () => { /* a failed branch restart reports nothing */ });
			restartAt = null;
			s++;
		} else {
			// Custom fixed work: each start gets the races left over the starts
			// left, so an early start cannot spend the later ones' share and what
			// one leaves carries to the next. Races, not time, keep it repeatable.
			const raceEnd = cfg.splitRacesPerStart && Number.isFinite(budgetRaces) && !isPolish
				? ev.racesRun() + Math.max(0, budgetRaces - (ev.racesRun() - races0)) / Math.max(1, startBuilds.length - s)
				: undefined;
			await runRestart(s, ev, { at, deadline, raceEnd }, isPolish);
			restartMs.push(Date.now() - at); // §K time left: and its duration
			restartAt = null;
		}
		// Plan the rest of the run on the climb-lane rate: the first restart's
		// check is what this iteration exists for, later ones catch a falling
		// rate. The polish is the last slot, so nothing follows to price.
		if (converted && !isPolish && !ctrl.stopped()) wallGuard(s === 0 ? 'first-restart' : 'restart-end', restartRate(), true);
		// Until stopped: the pass is over, so queue its peaks for another pass.
		// A pass that ran no new races found nothing left to try (every move is
		// cached), so the search ends there and Stage G takes over.
		if (s === startBuilds.length - 1 && !Number.isFinite(cfg.kicks)
			&& !ctrl.stopped() && !overBudget()) {
			const spent = ev.racesRun() - passRaces0;
			passRaces0 = ev.racesRun();
			if (spent === 0) { dbg('pass ran no new races, search ends'); break; }
			const next = passOf[s] + 1;
			for (const e of passEnds) { startBuilds.push(e); passOf.push(next); }
			passEnds.length = 0;
			startCount = startBuilds.length;
			dbg('pass', next + 1, 'queued', startBuilds.length - s - 1, 'peaks');
		}
		// The restarts are done: queue the final polish of the best end.
		if (finalPolish && polishIdx < 0 && s === startBuilds.length - 1 && !ctrl.stopped() && Date.now() < searchEnd) {
			const b = bestEnd();
			if (b) {
				polishIdx = startBuilds.length;
				startBuilds.push(b);
				passOf.push(0);
				startCount = startBuilds.length;
				dbg('final polish queued from', b.id || '(base)');
			}
		}
		// A converted Quick queues the same polish (`OPT_QUICK_POLISH`), funded by
		// its climb reserve and the reprice growth. Under the guard's minimum
		// room it is not worth a slot, so Stage G goes ahead.
		if (quickPolishReserved > 0 && asRaces && polishIdx < 0 && s === startBuilds.length - 1 && !ctrl.stopped() && !overBudget()) {
			const b = bestEnd();
			const fund = quickPolishFund({
				reserve: quickPolishReserved, firstBudget: asRacesInfo?.budget ?? budgetRaces,
				budget: budgetRaces, racesUsed: ev.racesRun() - races0,
			});
			if (b && fund.races >= asRaces.wallMinRemainingRaces) {
				polishIdx = startBuilds.length;
				startBuilds.push(b);
				passOf.push(0);
				startCount = startBuilds.length;
				dbg('final polish queued from', b.id || '(base)', 'on', fund.races, 'races');
			}
		}
	}
	if (pendingBranch) await pendingBranch; // the branch restart's end must be in restartEnds before Stage G
	if (ctrl.stopped()) return withEnds(await verify(await shortlistBy(ev, si, evaluated, restartEnds, objective, vs, stopK, space, fillSkip, cfg.shortlistSize != null), Math.min(1000, cfg.gSeedsCap), Math.min(1000, cfg.gSeedsCap), true));

	// ── Stage G: verification on fresh seeds (the only numbers reported) ──────
	const short = await shortlistBy(ev, si, evaluated, restartEnds, objective, vs, shortK, space, fillSkip, cfg.shortlistSize != null);
	return withEnds(await verify(short, cfg.gSeedsMin, cfg.gSeedsCap, wallStopped));
}

/**
 * §G: the scenario set shown to the search as ONE scenario, so Stage B–F run
 * once on the aggregated objective instead of once per scenario.
 *
 * The adapter answers the pipeline's calls on a virtual scenario whose seed
 * positions map onto the SAME positions of every real scenario's seed list (the
 * lists are per scenario and fixed-size, so position p is one seed there and
 * one seed here: pairing per scenario, P2, and one batch per ensure for the
 * whole set). Each virtual seed slot is the scenarios combined:
 *  - `lead` carries the run's §F currency of every scenario, combined by the
 *    run's aggregation (aggregateValues, §6.4). That is the number the bandit,
 *    Stage D's adoption test, the §C climb and the ILS acceptance compare, so a
 *    candidate is only adopted when it improves the ROBUST value, and a
 *    compromise build that is top-5 in no single scenario is reachable;
 *  - `win`/`top3`/`placing` carry the same aggregation of the per-scenario
 *    indicators (so the shortlist, the provisional progress rows and the
 *    internal verification read the aggregated objective, in the reporting
 *    objective's own units), `hpEmpty`/`rushed` the plain mean;
 *  - a position is measured only once every scenario has it (null = still
 *    pending, 'err' = some scenario cannot score this seed at all).
 *
 * Because the currency is already applied here, the pipeline runs this view
 * with `searchCurrency: 'lead'` (read the slot's value as-is) and the reporting
 * objective unchanged. The §F clip width comes from the caller's measured σ(ℓ)
 * (§7.3), the same number a single-scenario run would use.
 *
 * §E activation telemetry is pooled over the scenarios: a skill counts as
 * never-firing only when no scenario ever saw it fire, so a skill that pays off
 * in one footing is never sold on another's zero.
 */
export interface AggregatedView extends SearchEvaluator {
	/** Every build the search asked this view to measure. */
	seen(): BuildRefLite[];
}

export function aggregatedEvaluator(
	ev: SearchEvaluator, scenarioIdxs: readonly number[], aggregation: AggregationKind, objective: ObjectiveKind,
	currency: SearchCurrency = 'aligned', clipL = Infinity, floorL?: number,
): AggregatedView {
	const sis = [...scenarioIdxs];
	if (sis.length < 2) throw new Error('optimizer: aggregatedEvaluator needs at least two scenarios');
	const one = searchPickOf(objective, currency, clipL, floorL);
	const merged = new Map<string, SeedSlot[]>(); // `${ns}|${identity}`, rebuilt on every ensure
	const dropMerged = (): void => { merged.clear(); };

	const combine = (ns: string, identity: string): SeedSlot[] => {
		const key = `${ns}|${identity}`;
		const hit = merged.get(key);
		if (hit) return hit;
		const parts = sis.map(si => ev.slots(ns, si, identity));
		const len = Math.min(...parts.map(p => p.length));
		const out: SeedSlot[] = new Array<SeedSlot>(len).fill(null);
		for (let p = 0; p < len; p++) {
			const cur: number[] = [];
			const win: number[] = []; const top3: number[] = []; const plac: number[] = [];
			const hp: number[] = []; const rush: number[] = [];
			let pending = false, err = false;
			for (const part of parts) {
				const s = part[p];
				if (s == null) { pending = true; break; } // a later ensure fills it
				if (s === 'err') { err = true; break; }
				const c = one(s);
				if (c == null) { err = true; break; } // a scenario with no usable ℓ cannot score this seed
				cur.push(c); win.push(s.win); top3.push(s.top3); plac.push(-s.placing); hp.push(s.hpEmpty); rush.push(s.rushed);
			}
			if (pending) continue; // stays null: not measurable in every scenario yet
			if (err) { out[p] = 'err'; continue; }
			// placing is sign-flipped in and out, so maximin means "worst placing".
			out[p] = {
				lead: aggregateValues(cur, aggregation),
				win: aggregateValues(win, aggregation),
				top3: aggregateValues(top3, aggregation),
				placing: -aggregateValues(plac, aggregation),
				hpEmpty: aggregateValues(hp, 'mean'),
				rushed: aggregateValues(rush, 'mean'),
			};
		}
		merged.set(key, out);
		return out;
	};

	const statsFor = (ns: string, identity: string): ReturnType<SearchEvaluator['stats']> => {
		const slots = combine(ns, identity);
		return slots.some(s => s != null) ? statsOf(slots) : null;
	};
	const pairedFor = (ns: string, a: BuildRefLite, b: BuildRefLite, pick: (v: SeedValue) => number | null) =>
		pairedOf(combine(ns, a.id), combine(ns, b.id), pick);
	const pairedField = (ns: string, _si: number, a: BuildRefLite, b: BuildRefLite, pick: (v: SeedValue) => number | null) =>
		pairedFor(ns, a, b, pick);

	const seenBuilds = new Map<string, BuildRefLite>();
	return {
		seeds(ns, _si, n) { return ev.seeds(ns, sis[0], n); }, // the virtual scenario has no single list; pairing is by position
		async ensure(reqs) {
			for (const r of reqs) if (!seenBuilds.has(r.build.id)) seenBuilds.set(r.build.id, r.build);
			const fan = reqs.flatMap(r => sis.map(si => ({ ns: r.ns, scenarioIdx: si, build: r.build, positions: r.positions })));
			const res = await ev.ensure(fan);
			dropMerged();
			return res;
		},
		/** Every build the search asked this view to measure (§G): one search
		 *  measured every candidate in every scenario, so each scenario's own
		 *  champion among them is known without spending another race. */
		seen() { return [...seenBuilds.values()]; },
		slots(ns, _si, identity) { return combine(ns, identity); },
		racesRun() { return ev.racesRun(); },
		stats(ns, _si, build) { return statsFor(ns, build.id); },
		paired: pairedField,
		objective(ns, _si, build, obj, vs) {
			const st = statsFor(ns, build.id);
			if (!st) return null;
			const gain = obj === 'gainVsCurrent' && vs ? pairedFor(ns, build, vs, v => v.lead) : null;
			return objectiveOf(st, obj, gain);
		},
		activations(ns, _si, identity) {
			// Pool the scenarios (§E): seeds, counts and fired-seed counts add up,
			// so a skill is only "never fired" when no scenario recorded it.
			let out: ActivationTelemetry | null = null;
			for (const si of sis) {
				const a = ev.activations?.(ns, si, identity);
				if (!a) continue;
				const m = out ?? (out = { seeds: 0, counts: Object.create(null) as Record<string, number>, fired: Object.create(null) as Record<string, number> });
				m.seeds += a.seeds;
				for (const id in a.counts) m.counts[id] = (m.counts[id] ?? 0) + a.counts[id];
				for (const id in a.fired) m.fired[id] = (m.fired[id] ?? 0) + a.fired[id];
			}
			return out;
		},
		pinBuilds(ns, _si, identities) {
			// The virtual scenario pins every real one: ensure fans out to the
			// same slots, so eviction must not clear them either (§K).
			for (const si of sis) ev.pinBuilds?.(ns, si, identities);
		},
		dispose() { ev.dispose(); },
	};
}

/**
 * Optimize one build against a scenario set (§6.3–6.4). One scenario → the
 * classic pipeline, unchanged. Several with a mean aggregation → each is
 * searched independently (its own anytime recommendation), then the shortlists
 * are merged and re-verified on fresh seeds ACROSS all scenarios, ranked by the
 * chosen aggregation. Several with a maximin/blend aggregation → one search on
 * the aggregated objective (§G, `aggregatedSearch`): every candidate is
 * simulated in every scenario and Stage D + the §C climb adopt on the aggregated
 * value, so a robust compromise that is top-5 in no single scenario can still be
 * found. Cost scales with the scenario count either way (§G).
 */
export async function runOptimizer(
	ev: SearchEvaluator,
	input: SearchInput,
	ctrl: SearchController,
	onProgress: (p: OptimizerProgress) => void,
): Promise<OptimizerResult> {
	// gainVsCurrent is a PAIRED objective: its value is the ℓ difference against
	// input.current. Without the reference every objective value is a diff
	// against nothing (NaN), so no build is ever measurable — fail before
	// burning a search budget, not with an opaque "no measurable builds" at G.
	if (input.objective === 'gainVsCurrent' && !input.current) {
		throw new Error('optimizer: objective "gainVsCurrent" requires input.current (the reference build to measure gain against)');
	}
	const sidxs = input.scenarioIdxs && input.scenarioIdxs.length ? [...new Set(input.scenarioIdxs)] : [input.scenarioIdx];
	// What bounded this run, recorded on every result path so a saved result
	// names the mode, the preset and the seed that produced it.
	const run: NonNullable<OptimizerResult['run']> = {
		mode: isCountEffort(input.effort) ? 'count' : 'timed', preset: input.effort.preset,
		...(input.runSeed == null ? {} : { seed: input.runSeed }),
	};
	const withRun = (r: OptimizerResult): OptimizerResult => {
		// A timed preset priced in races ran the count schedule: the race budget
		// is what bounded it, and the projection is on the result too.
		const tar = r.timeAsRaces;
		if (tar && tar.converted) {
			return {
				...r,
				run: {
					...run, mode: 'count', preset: tar.preset,
					raceBudget: tar.finalBudget ?? tar.budget,
					ratePerSecond: tar.steadyRatePerSecond ?? tar.ratePerSecond,
				},
			};
		}
		return { ...r, run };
	};
	if (sidxs.length <= 1) {
		return withRun(await runSingleScenario(ev, { ...input, scenarioIdx: sidxs[0] ?? 0, scenarioIdxs: undefined }, ctrl, onProgress));
	}
	// §G: a maximin/blend run searches the scenario set as ONE objective, so a
	// compromise build that is top-5 in no single scenario can still be the
	// recommendation. A mean keeps the §6.3 path (each scenario's own optimum
	// is already a good mean candidate, and the merged shortlist ranks by that
	// mean). The search runs on the adapter; verification and the reported rows
	// still run on the REAL evaluator, so the numbers stay the selected
	// objective on each scenario's own disjoint verify seeds (§6.4, P3).
	if (input.aggregation !== 'mean' && input.aggregatedSearch !== false) {
		// §7.3 says the reported noise is a LEAD margin in lengths, and §F needs
		// σ(ℓ) before the search starts (it sizes the clip). Read it from the
		// REAL evaluator on the first scenario; the pipeline's own Stage 0 below
		// asks the adapter for exactly these builds at these positions, which
		// fans out to exactly these slots, so this is not extra races. One
		// scenario is enough: the clip is a width, and the combined value is
		// never noisier than its parts, so this width is the generous one. It is
		// a fixed cost before the budget starts, so a count run's schedule cannot
		// depend on when it ran.
		const noiseVariants = noiseVariantSelections(input.space, input.effort).map(sel => buildRef(input.space, sel));
		const rawNoise = await calibrateNoise(ev, input.effort, sidxs[0], buildRef(input.space, []), noiseVariants);
		const rawClipL = leadClipL(rawNoise.sigmaLead);
		const aggEv = aggregatedEvaluator(ev, sidxs, input.aggregation, input.objective, input.searchCurrency,
			rawClipL, leadFloorL(rawClipL, rawNoise.baseLead));
		// The adapter has already applied the §F currency per scenario and
		// combined it by the aggregation, so the pipeline reads its slots as-is.
		const agg = await runSingleScenario(
			aggEv, { ...input, scenarioIdx: 0, scenarioIdxs: undefined, searchCurrency: 'lead', climbTargetSeeds: CLIMB_TARGET_SEEDS_MULTI, timeAsRaces: false }, ctrl, onProgress);
		// One search measured every candidate in every scenario, so each
		// scenario's own champion among them costs nothing to name. Stage G
		// sees those too: the pool would otherwise be only what the aggregated
		// ranking happened to like, and the fresh-seed verification, not the
		// search, is what decides the recommendation (§6.4).
		const pool: BuildRefLite[] = [];
		for (const si of sidxs) {
			const own = aggEv.seen()
				.filter(b => affordable(input.space, b.selection) && !deadSkills(ev, si, b).length)
				.map(b => ({ b, obj: ev.objective(NS_SEARCH, si, b, input.objective, input.current) }))
				.filter(x => x.obj && x.obj.n >= SHORTLIST_MIN_SEEDS && Number.isFinite(x.obj!.mean))
				.map(x => ({ b: x.b, lcb: x.obj!.mean - 1.96 * (Number.isFinite(x.obj!.sem) ? x.obj!.sem : 0) }))
				.sort((x, y) => y.lcb - x.lcb || (x.b.id < y.b.id ? -1 : 1))[0];
			if (own) pool.push(own.b);
		}
		return withRun(await verifyAcross(ev, input, sidxs, [{ ...agg, noise: rawNoise }], ctrl, pool));
	}
	const ranIdxs: number[] = [];
	const per: OptimizerResult[] = [];
	// One race budget covers the whole run. The apart path splits it evenly
	// because each scenario's Stage G runs before the next scenario searches,
	// so any other share would starve the later scenarios.
	const budget = input.effort.raceBudget;
	const share = sidxs.length > 1 && typeof budget === 'number' && Number.isFinite(budget)
		? Math.floor(budget / sidxs.length) : undefined;
	for (const si of sidxs) {
		per.push(await runSingleScenario(ev, { ...input, scenarioIdx: si, scenarioIdxs: undefined, scenarioRaceBudget: share, climbTargetSeeds: CLIMB_TARGET_SEEDS_MULTI, timeAsRaces: false }, ctrl, onProgress));
		ranIdxs.push(si);
		if (ctrl.stopped()) break; // Stop: aggregate on what finished (anytime, P5)
	}
	return withRun(await verifyAcross(ev, input, ranIdxs, per, ctrl));
}

/** Merge each scenario's shortlist and verify the pooled candidates fresh
 *  across every scenario, then rank by the aggregation (§6.4). A build tied
 *  with the leader in ANY scenario is reported as a tie (conservative: a win
 *  is claimed only where every scenario agrees). `extra` names more candidates
 *  for the pool (§G: the one aggregated search's per-scenario champions); they
 *  are verified on fresh seeds like everything else in it. */
async function verifyAcross(
	ev: SearchEvaluator, input: SearchInput, ranIdxs: number[], per: OptimizerResult[], ctrl: SearchController,
	extra: readonly BuildRefLite[] = [],
): Promise<OptimizerResult> {
	const { space, objective, aggregation, effort: cfg } = input;
	const vs = input.current;
	const pick = objPick(objective);
	const ids = ranIdxs.map(si => `S${si}`);
	const pool = new Map<string, BuildRefLite>();
	for (const b of extra) if (affordable(space, b.selection)) pool.set(b.id, b);
	for (const r of per) for (const row of r.shortlist.slice(0, 5)) {
		if (affordable(space, row.build.selection)) pool.set(row.build.id, row.build);
	}
	if (vs && affordable(space, vs.selection)) pool.set(vs.id, vs);
	const builds = [...pool.values()];
	if (!builds.length) return per[per.length - 1]; // degenerate: return the last single result
	const gSeeds = Math.max(1, cfg.gSeedsMin);
	const allMeasured = (b: BuildRefLite) => ranIdxs.every(si => {
		const o = ev.objective(NS_VERIFY, si, b, objective, vs);
		return !!o && o.n > 0 && Number.isFinite(o.mean);
	});
	const aggOf = (b: BuildRefLite) => {
		const objs = ranIdxs.map(si => ev.objective(NS_VERIFY, si, b, objective, vs)!);
		const vals = objs.map(o => o.mean);
		const perScenario = objs.map((obj, i) => ({ id: ids[i], obj }));
		const sem = objs.reduce((m, o) => Math.max(m, Number.isFinite(o.sem) ? o.sem : 0), 0);
		const n = objs.reduce((m, o) => Math.min(m, o.n), Infinity);
		return { agg: aggregateValues(vals, aggregation), perScenario, sem, n: Number.isFinite(n) ? n : 0 };
	};
	// A tie in any one scenario makes the pair a tie.
	const tieInAnyVs = (best: BuildRefLite, b: BuildRefLite) => ranIdxs.some(si => {
		const p = ev.paired(NS_VERIFY, si, best, b, pick);
		return p ? isTie(p.ci95) : true; // a scenario with no common seed cannot prove a difference
	});
	// The growth loop's stop: every scenario resolves the pair on the
	// sequential boundary, since the loop looks again after each step.
	const resolvedSeq = (best: BuildRefLite, b: BuildRefLite) => ranIdxs.every(si => {
		const p = ev.paired(NS_VERIFY, si, best, b, pick);
		return !!p && (seqLo(p) > 0 || seqHi(p) < 0);
	});
	// Secondary columns (P(1st)/P(top-3)/mean ℓ) pool every scenario's fresh
	// verification slots into ONE real BuildStats — verification seeds only
	// (P3), identical across scenarios, so the pooled means equal the means of
	// the per-scenario stats. Null leads stay excluded per metric (§7.1).
	const pooledStats = (b: BuildRefLite) =>
		statsOf(ranIdxs.flatMap(si => ev.slots(NS_VERIFY, si, b.id)));
	// Stop path: mirror runSingleScenario's truncated Stage G — verify on one
	// short round (min(1000, gSeedsCap)) instead of burning a full gSeedsMin
	// across every scenario after the user pressed Stop (anytime, P5).
	const gCap = Math.min(SEED_LIST_SIZE, cfg.gSeedsCap); // never past the verify list
	let n = Math.min(gCap, ctrl.stopped() ? 1000 : gSeeds);
	let rows: ScoredBuild[];
	let best: ScoredBuild;
	for (;;) {
		const positions = Array.from({ length: n }, (_, i) => i);
		await ev.ensure(builds.flatMap(b => ranIdxs.map(si => ({ ns: NS_VERIFY, scenarioIdx: si, build: b, positions }))));
		const ranked = builds.filter(allMeasured)
			.map(b => ({ b, ...aggOf(b) }))
			.sort((a, z) => z.agg - a.agg || (a.b.id < z.b.id ? -1 : 1));
		if (!ranked.length) throw new Error('optimizer: cross-scenario verification produced no measurable builds');
		rows = ranked.map(({ b, agg, sem, n: nn, perScenario }) => {
			const sp = costOf(space, b.selection, true);
			return {
				build: b, sp, leftover: space.budget - sp, skillCount: b.selection.length,
				obj: { mean: agg, sem, n: nn }, perScenario, provisional: false,
				stats: pooledStats(b),
				tiedWithBest: b.id !== ranked[0].b.id && tieInAnyVs(ranked[0].b, b),
			};
		});
		best = chooseRecommendation(rows, r => r.obj.mean, (a, b) => b.leftover - a.leftover || a.skillCount - b.skillCount
			|| b.obj.mean - a.obj.mean || (a.build.id < b.build.id ? -1 : 1));
		rows = [best, ...rows.filter(r => r.build.id !== best.build.id)];
		for (const r of rows) r.tiedWithBest = r.build.id === best.build.id ? false : tieInAnyVs(best.build, r.build);
		// Resolve the top two on the aggregation before stopping (§G).
		const two = ranked.filter(x => x.b.id !== best.build.id)[0];
		if (!two) break; // one build: nothing left to resolve
		if (resolvedSeq(best.build, two.b)) break; // every scenario agrees on the winner
		if (ctrl.stopped() || n >= gCap) break;
		n = Math.min(gCap, n + Math.max(500, Math.floor(gSeeds / 4)));
	}
	assertFeasible(space, best.build.selection);
	assertOnePerGroup(space, best.build.selection);
	// §C certificates: only carry through when every scenario agreed on the same
	// best build AND certified it (conservative — a tie-break across scenarios
	// with different peaks certifies nothing).
	const certsOf = (key: 'p1' | 'p2'): boolean =>
		per.every(r => r.best.build.id === best.build.id && (key === 'p1' ? r.certified1MovePeak : r.certified2MovePeak));
	// §E: the winning build's activation report, pooled over the scenarios that
	// ran. Read directly for the build Stage G actually recommends (on the §G
	// path the search's own best may not be it), falling back to what each
	// per-scenario result carried.
	let bestActivations: ActivationTelemetry | undefined;
	{
		const merged: ActivationTelemetry = { seeds: 0, counts: Object.create(null) as Record<string, number>, fired: Object.create(null) as Record<string, number> };
		const add = (a: ActivationTelemetry | null | undefined): void => {
			if (!a) return;
			merged.seeds += a.seeds;
			for (const id in a.counts) merged.counts[id] = (merged.counts[id] ?? 0) + a.counts[id];
			for (const id in a.fired) merged.fired[id] = (merged.fired[id] ?? 0) + a.fired[id];
		};
		for (const si of ranIdxs) add(ev.activations?.(NS_SEARCH, si, best.build.id));
		if (merged.seeds === 0) for (const r of per) if (r.best.build.id === best.build.id) add(r.bestActivations);
		if (merged.seeds > 0) bestActivations = merged;
	}
	return {
		best, shortlist: rows, noise: per[0].noise,
		verificationSeeds: n,
		searchSeedsPerScenario: per.reduce((m, r) => Math.max(m, r.searchSeedsPerScenario), 0),
		stoppedEarly: ctrl.stopped(),
		certified1MovePeak: certsOf('p1'),
		certified2MovePeak: certsOf('p2'),
		orderingCorrelation: per[0].orderingCorrelation,
		bestActivations,
		// A breakdown belongs to one scenario's search cache: carry the scenario whose
		// own recommendation is the merged one, and none when the scenarios differ.
		contributions: per.find(r => r.best.build.id === best.build.id)?.contributions,
	};
}

/** Minimum search seeds a build must have to be ranked into the shortlist by
 *  its lower confidence bound (§3.B.2): below this the mean is mostly luck. */
const SHORTLIST_MIN_SEEDS = 200;

/**
 * The shortlist feeding Stage G (§3.B.2). Stage G can only choose among the
 * builds it is given, so:
 *  - every restart's final feasible build and the global incumbent are the
 *    mandatory slots; §E keeps out of them any build carrying a never-firing
 *    skill, and a thin restart end is measured up to DEAD_SKILL_MIN_SEEDS first
 *    so its slot is refused on the same evidence the climb uses;
 *  - the remaining slots are filled by LOWER CONFIDENCE BOUND (mean − 1.96·SE)
 *    restricted to well-measured builds (n ≥ SHORTLIST_MIN_SEEDS);
 *  - raw search means are never ranked across builds with wildly different
 *    seed counts — that is how lucky 50-seed bandit strays crowded out the
 *    well-measured restart ends.
 * Feasibility is a hard gate throughout: over-budget neighbours are evaluated
 * for their knapsack numbers only and must never reach the report (§13.3).
 * Deterministic order.
 */
async function shortlistBy(ev: SearchEvaluator, si: number, evaluated: Map<string, BuildRefLite>, restartEnds: readonly BuildRefLite[], objective: ObjectiveKind, vs: BuildRefLite | undefined, k: number, space: BuildSpace, fillSkip?: string, relaxFill = false): Promise<BuildRefLite[]> {
	/** §E: a skill of this build its telemetry never recorded firing. */
	const neverFired = (b: BuildRefLite): boolean => {
		const t = ev.activations?.(NS_SEARCH, si, b.id);
		return !!t && b.selection.some(id => !t.counts[id]);
	};
	/** §E: below DEAD_SKILL_MIN_SEEDS the dead-skill rule stands down, so on a thin build a
	 *  never-firing skill is invisible and would ride a mandatory slot into the report. Read
	 *  the floor first (the §C climb's top-up), so the rule decides on measured seeds. */
	const readDeadFloor = async (b: BuildRefLite): Promise<void> => {
		const t = ev.activations?.(NS_SEARCH, si, b.id);
		if (!t || t.seeds >= DEAD_SKILL_MIN_SEEDS || !neverFired(b)) return;
		await ev.ensure([{ ns: NS_SEARCH, scenarioIdx: si, build: b, positions: Array.from({ length: DEAD_SKILL_MIN_SEEDS }, (_, i) => i) }]);
	};
	const measured = [...evaluated.values()]
		.filter(b => affordable(space, b.selection))
		.map(b => ({ b, obj: ev.objective(NS_SEARCH, si, b, objective, vs) }))
		.filter(x => x.obj && x.obj.n > 0 && Number.isFinite(x.obj!.mean))
		// §E: a build carrying a skill its own telemetry shows never fired is
		// dominated by the same build minus it (identical races, less SP), so
		// it never enters the report. (The empty build has no skill to fail —
		// the list can never empty out this way.)
		.filter(x => !deadSkills(ev, si, x.b).length);
	const out: BuildRefLite[] = [];
	const take = (b: BuildRefLite) => { if (!out.some(o => o.id === b.id)) out.push(b); };
	// The user's current build (fillSkip) can take a mandatory slot below, and
	// the report takes it back out as the reference, so it does not count
	// toward k. Counted, a set build count came back one short.
	const full = (): boolean => out.filter(o => o.id !== fillSkip).length >= k;
	for (const e of restartEnds) {
		await readDeadFloor(e);
		if (affordable(space, e.selection) && !deadSkills(ev, si, e).length) take(e);
	}
	// The global incumbent (the best search objective measured so far) keeps a slot
	// even below the seed floor; it is one raw-mean pick, not a ranking. Taken
	// without measuring, it cannot read the floor, so it refuses any build whose own
	// seeds already show a skill that never fired (the empty build has none to fail).
	const incumbent = measured
		.sort((x, y) => y.obj!.mean - x.obj!.mean || (x.b.id < y.b.id ? -1 : 1))
		.filter(x => !neverFired(x.b))[0];
	if (incumbent) take(incumbent.b);
	const fill = measured
		.filter(x => x.obj!.n >= SHORTLIST_MIN_SEEDS && x.b.id !== fillSkip && !out.some(o => o.id === x.b.id))
		.map(x => ({ b: x.b, lcb: x.obj!.mean - 1.96 * (Number.isFinite(x.obj!.sem) ? x.obj!.sem : 0) }))
		.sort((x, y) => y.lcb - x.lcb || (x.b.id < y.b.id ? -1 : 1));
	for (const f of fill) { if (full()) break; take(f.b); }
	// A set build count (relaxFill) fills what is still open from builds
	// under the seed floor, ranked by the same lower bound: a thin build pays
	// for its noise there, and Stage G re-races every pick on fresh seeds, so
	// this only adds rows the user asked for and cannot displace the slots above.
	if (relaxFill) {
		const thin = measured
			.filter(x => x.obj!.n >= 2 && Number.isFinite(x.obj!.sem) && x.b.id !== fillSkip && !neverFired(x.b) && !out.some(o => o.id === x.b.id))
			.map(x => ({ b: x.b, lcb: x.obj!.mean - 1.96 * x.obj!.sem }))
			.sort((x, y) => y.lcb - x.lcb || (x.b.id < y.b.id ? -1 : 1));
		for (const f of thin) { if (full()) break; take(f.b); }
	}
	return out;
}

/** Tie flag vs the recommendation itself (post tie-break reorder). */
function evPairedBest(ev: SearchEvaluator, si: number, best: BuildRefLite, b: BuildRefLite, pick: (v: SeedValue) => number | null): PairedDiff | null {
	return ev.paired(NS_VERIFY, si, best, b, pick);
}

// ── §C move space: the climb's full N1 + the recommendation's N2 ─────────────

/** A candidate move relative to the current build X: the resulting build plus
 *  its own drops/adds (post group-exclusivity) and the acquisition estimate.
 *  The estimate only sequences screening waves — it never excludes a move
 *  (§C: an additive estimate is too noisy AND biased to drop moves by). */
interface FMove { b: BuildRefLite; est: number; drops: string[]; adds: string[]; }

/** Apply a move (drop ids then add ids) to a selection, honouring group
 *  exclusivity: adding j first evicts any current pick of j's group. Forced
 *  skills are implicit (never in `selection`), so locks are untouched. */
function applyMove(space: BuildSpace, sel: readonly string[], drops: readonly string[], adds: readonly string[]): string[] {
	const dropSet = new Set(drops);
	let out = sel.filter(s => !dropSet.has(s));
	for (const j of adds) {
		const gj = space.byId.get(j)?.groupId;
		if (gj == null) continue;
		out = out.filter(s => space.byId.get(s)?.groupId !== gj);
		if (!out.includes(j)) out.push(j);
	}
	return out.sort();
}

/** Shared tail of the move generators: canonicalize, dedup, budget-gate
 *  (feasibility is the only filter, §13.3), estimate, and order deterministically.
 *  The estimate — surrogate acquisition `predicted gain + κ·SE` (§8 E) when the
 *  model clears the R² gate, else Σ ctxVal_added − Σ ctxVal_removed with a
 *  history nudge for skills that paid off earlier — sequences screening waves
 *  only. Nothing is pruned by it: §C put an end to estimate-based pruning
 *  (the additive estimate is too noisy AND biased; bug §B.1). */
function movesFrom(
	space: BuildSpace,
	X: BuildRefLite,
	raw: readonly { drops: string[]; adds: string[] }[],
	ctxVal: (id: string) => number,
	deltaMinL: number,
	hist: ReadonlySet<string>,
	surr?: { model: SurrogateModel; xL: number },
	addDead?: (b: BuildRefLite, id: string) => boolean,
): FMove[] {
	const Xsel = X.selection;
	const seen = new Set<string>([X.id]);
	const out: FMove[] = [];
	for (const mv of raw) {
		const sel = applyMove(space, Xsel, mv.drops, mv.adds);
		// Budget first: it is a sum, the identity is a sorted ~200-char join.
		if (!affordable(space, sel)) continue;               // §13.3: never over budget
		const b: BuildRefLite = { id: simIdentity(space, sel), selection: sel };
		if (seen.has(b.id)) continue;
		seen.add(b.id);
		const added = sel.filter(s => !Xsel.includes(s));
		const removed = Xsel.filter(s => !sel.includes(s));
		// §E never-add: the resulting build already has telemetry showing this
		// add never activated in it, so the move can only waste budget; never
		// offered.
		if (addDead && added.some((id: string) => addDead(b, id))) continue;
		let est: number;
		if (surr) {
			// §I.1: acquisition on the move's own unit — the predicted DIFFERENCE
			// vs X with the SE of that difference (predictDiff; the marginals in
			// quadrature counted every shared feature twice and blurred the
			// ordering across the whole neighbourhood).
			const pd = surr.model.predictDiff(sel, Xsel);
			est = pd.mean + KAPPA * pd.se;                                             // acquisition ordering (§8 E)
			for (const id of added) if (hist.has(id)) est += deltaMinL;        // history tiebreak (§8F)
		} else {
			est = 0;
			for (const id of added) est += ctxVal(id) + (hist.has(id) ? deltaMinL : 0); // history heuristic (§8F)
			for (const id of removed) est -= ctxVal(id);
		}
		out.push({ b, est, drops: removed, adds: added });
	}
	return out.sort((a, b) => b.est - a.est || (a.b.id < b.b.id ? -1 : 1));
}

/**
 * The FULL N1 neighbourhood of X (§C): drop, add, swap (cross-group; same-group
 * = tier move), 2-for-1 (every owned pair out, every free option in — this is
 * the upgrade-and-sell shape: sell a filler, buy the higher tier), 1-for-2
 * (every owned option out, every affordable pair of free options in), and the
 * §K refill move: a drop with its FULL top-up, the best-estimated affordable
 * add bought over and over until nothing is affordable: a single-add refill
 * can leave SP unspent that another affordable option could have bought, and
 * three-or-more-add refills have no other representative in the move space.
 * Pure pair adds (two in, none out) are not: see the note at the arm below.
 * Every move of these shapes that fits the budget is offered: no move caps, no
 * estimate pruning — the bandit's indifference zone (§D) screens, nothing
 * else decides what deserves seeds.
 */
function n1Moves(
	space: BuildSpace,
	X: BuildRefLite,
	ctxVal: (id: string) => number,
	deltaMinL: number,
	hist: ReadonlySet<string>,
	surr?: { model: SurrogateModel; xL: number },
	addDead?: (b: BuildRefLite, id: string) => boolean,
): FMove[] {
	const Xsel = X.selection;
	const free = space.options.filter(o => !o.forced && !Xsel.includes(o.id));
	const owned = Xsel.filter(id => !space.byId.get(id)?.forced);
	const raw: { drops: string[]; adds: string[] }[] = [];
	// Exact post-move cost without building the move (applyMove semantics: an
	// add also sells X's option in its own group). The two-add arms are
	// O(owned × free²) — ~700k raw moves on the app's ~290-option pool, nearly
	// all unaffordable on a full build — so they are budget-gated here, before
	// any allocation, instead of canonicalized and thrown away in movesFrom.
	const costOfId = (id: string) => space.byId.get(id)?.cost ?? 0;
	const ownerOf = new Map<string, string>();
	for (const id of Xsel) { const g = space.byId.get(id)?.groupId; if (g != null) ownerOf.set(g, id); }
	const costX = costOf(space, Xsel, true);
	const sold = (o: OptOption, dropped?: string) => { const w = ownerOf.get(o.groupId); return w != null && w !== dropped ? costOfId(w) : 0; };
	const pairFits = (a: OptOption, c: OptOption, dropped?: string) =>
		costX - (dropped ? costOfId(dropped) : 0) - sold(a, dropped) - sold(c, dropped) + a.cost + c.cost <= space.budget;
	// add (includes refills: an add is a drop's other half done the other way)
	for (const j of free) raw.push({ drops: [], adds: [j.id] });
	// Pure pair adds (two in, none out) are deliberately NOT in N1: adding them
	// was measured on search.oracle's §I instances to cost quality (instance 2:
	// μ 2.090 → 1.893 with the surrogate on) and ~2× races. Stage D still races
	// pair adds; the certificate below does not cover that class.
	// drop
	for (const i of owned) raw.push({ drops: [i], adds: [] });
	// swap: 1-for-1 (cross-group; same-group = tier move; the refill move)
	for (const i of owned) for (const j of free) raw.push({ drops: [i], adds: [j.id] });
	// 2-for-1 / upgrade-and-sell: every owned pair out, every free option in
	for (let a = 0; a < owned.length; a++) for (let c = a + 1; c < owned.length; c++)
		for (const j of free) raw.push({ drops: [owned[a], owned[c]], adds: [j.id] });
	// 1-for-2: every owned option out, every distinct-group pair in. The pair
	// may include i's own group — dropping i leaves that group open, and
	// "sell i, buy its better tier plus a filler" is part of the §C vocabulary.
	for (const i of owned)
		for (let a = 0; a < free.length; a++) for (let c = a + 1; c < free.length; c++)
			if (free[a].groupId !== free[c].groupId && pairFits(free[a], free[c], i))
				raw.push({ drops: [i], adds: [free[a].id, free[c].id] });
	// §K refill: a drop with its full top-up. Sell i, then buy the
	// best-estimated affordable free add again and again until nothing is
	// affordable, so the resulting build leaves no SP that another affordable
	// option could still spend. (Single-add refills are swaps and two-add ones
	// are 1-for-2 above; those cover i's group re-opening too. Deeper refills
	// are this move's alone.) Greedy by ctxVal, the in-context number, ties by
	// id; `free` excludes what X already owns, so i is never re-bought.
	for (const i of owned) {
		const sel = Xsel.filter(x => x !== i);
		const adds: string[] = [];
		for (;;) {
			const used = new Set(sel.map(x => space.byId.get(x)?.groupId));
			const spare = space.budget - costOf(space, sel, true);
			let best: OptOption | undefined;
			for (const o of free) {
				if (used.has(o.groupId) || o.cost > spare) continue;
				if (!best) best = o;
				else {
					const vBest = ctxVal(best.id), vO = ctxVal(o.id);
					if (vO > vBest || (vO === vBest && o.id < best.id)) best = o;
				}
			}
			if (!best) break;
			sel.push(best.id);
			adds.push(best.id);
		}
		if (adds.length) raw.push({ drops: [i], adds });
	}
	return movesFrom(space, X, raw, ctxVal, deltaMinL, hist, surr, addDead);
}

/** The §C final-recommendation screen: every feasible 2-for-2 swap among the 8
 *  lowest-value owned options × the 8 best free options (the move class beyond
 *  N1 worth checking before reporting the peak). */
function n2Moves(
	space: BuildSpace,
	X: BuildRefLite,
	ctxVal: (id: string) => number,
	deltaMinL: number,
	hist: ReadonlySet<string>,
	addDead?: (b: BuildRefLite, id: string) => boolean,
): FMove[] {
	const Xsel = X.selection;
	const owned = Xsel.filter(id => !space.byId.get(id)?.forced);
	const free = space.options.filter(o => !o.forced && !Xsel.includes(o.id));
	const low = [...owned].sort((a, b) => ctxVal(a) - ctxVal(b) || (a < b ? -1 : 1)).slice(0, 8);
	const best = [...free].sort((a, b) => ctxVal(b.id) - ctxVal(a.id) || (a.id < b.id ? -1 : 1)).slice(0, 8);
	const raw: { drops: string[]; adds: string[] }[] = [];
	for (let a = 0; a < low.length; a++) for (let c = a + 1; c < low.length; c++)
		for (let x = 0; x < best.length; x++) for (let y = x + 1; y < best.length; y++)
			if (space.byId.get(best[x].id)?.groupId !== space.byId.get(best[y].id)?.groupId)
				raw.push({ drops: [low[a], low[c]], adds: [best[x].id, best[y].id] });
	return movesFrom(space, X, raw, ctxVal, deltaMinL, hist, undefined, addDead);
}

/** Deterministic PRNG for ILS kicks (P6): FNV-1a over the build identity +
 *  restart + kick index, then mulberry32. */
function fnv1a(s: string): number {
	let h = 0x811c9dc5;
	for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
	return h >>> 0;
}
function mulberry32(seed: number): () => number {
	let a = seed >>> 0;
	return () => {
		a = (a + 0x6D2B79F5) | 0;
		let t = Math.imul(a ^ (a >>> 15), 1 | a);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}



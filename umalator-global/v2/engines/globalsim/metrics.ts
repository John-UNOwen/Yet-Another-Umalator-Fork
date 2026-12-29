/**
 * GlobalSim compare metrics (Phase 4 of the GlobalSim integration plan).
 *
 * All functions here are pure and free of Worker/wasm imports so the pool and
 * the browser worker entry can share them, and node tests can exercise them
 * against real engine replies (see compare.acceptance.test.ts).
 *
 * ## Margin convention
 *
 * The margin for one paired seed is the classic バ身 (length) difference with
 * EXACTLY the sign convention of umalator/compare.ts: positive = UMA 2 ahead
 * (compare.ts computes `posDifference / 2.5` where posDifference is uma2's
 * position minus uma1's at the chosen sample frame; the skill chart relies on
 * positive = the tested variant's gain, and the Phase 4 acceptance requires
 * "adding a speed skill to uma2 ⇒ positive mean margin"). 1 length = 2.5 m,
 * same as compare.ts. A tie is margin === 0 and is counted separately from
 * both win rates.
 *
 * ## Margin methods
 *
 * - `marginFromFrames` (preferred, used for every sampling seed): the slower
 *   runner's position at the winner's finish moment, read from the frame data
 *   the engine returns. The wasm wrapper always emits dense frames
 *   (profile-v77.json keeps retainAllFrames: true), so the worker compresses
 *   them to a fixed per-seed tail grid (TAIL_STEP back from the player's
 *   finish, TAIL_WINDOW long) and this module interpolates linearly in it —
 *   sub-decimetre error on 0.25 s steps.
 * - `marginDeltaSpeed` (the Δt × final-speed fallback): Δt × the SLOWER
 *   runner's speed at the winner's finish moment. The per-runner GlobalSim
 *   results fields (finishOrder/finishTime/finishTimeRaw/gutsOrder/wizOrder/
 *   hpEmptyOnRace/startDelayTime/lastSpurtStart…/rushingStartCount/
 *   rushingPenaltyCount) contain NO final-speed field, so the speed is taken
 *   from the tail samples (a last-two-frames speed estimate at the winner's
 *   finish time — equivalent to the plan's "1-frame tail capture"). We use the
 *   SLOWER runner's speed rather than the winner's final speed because the
 *   gap the loser still has to cover at tA is covered at the LOSER's speed;
 *   that makes the two methods agree to O(a·Δt²) instead of
 *   Δt·(vWinner−vLoser), which is what the acceptance test checks.
 * - If the gap exceeds TAIL_WINDOW (only absurdly large margins; > 100 m),
 *   the loser's mean race speed (distance / finishTime) is used and the
 *   method is reported as 'delta-avg'.
 *
 * ## Warmup
 *
 * None. Every prepared race is a full retail race from the gate — nothing is
 * excluded (plan Phase 4 (e)).
 */

/** Length unit shared with umalator/compare.ts (1 バ身 = 2.5 m). */
export const LENGTH_M = 2.5;

/** Tail sample grid: step and window (seconds) the worker records backwards from the player's finish. */
export const TAIL_STEP = 0.25;
export const TAIL_WINDOW = 10.0;
export const TAIL_SAMPLES = Math.floor(TAIL_WINDOW / TAIL_STEP) + 1; // 41 samples, k = 0 … 40

/** One runner of a field record: its place (0-based) and skill activations in that race. */
export interface FieldRunnerRecord {
	finishOrder: number | null;
	skillActivations: Record<string, number>;
}

/** Compact per-seed record the worker streams back for the sampling pass. */
export interface SeedCompactRecord {
	seed: number;
	/** Engine error text when this seed failed (all other fields then absent). */
	error?: string;
	finishTimeRaw?: number;
	finishOrder?: number;
	hpEmptyOnRace?: boolean | null;
	rushingStartCount?: number;
	rushingPenaltyCount?: number;
	lastSpurtStartDistance?: number;
	startDelayTime?: number;
	/**
	 * Position and HP on the tick the engine plans the last spurt
	 * (spurtPlanPoint). Present only when the preparation carried the course
	 * length (compare does). Compare judges the full spurt from them.
	 */
	spurtPlanPos?: number;
	spurtPlanHp?: number;
	/** Position (m) where the player's HP ran out; absent when it never did. */
	hpEmptyPos?: number;
	/** Final-leg heals that redo the plan (spurtPlanPoint), only when there are
	 *  any, with the runner's starting (maximum) HP that sizes each heal. */
	spurtHeals?: SpurtHeal[];
	spurtMaxHp?: number;
	/**
	 * Set on the main thread by compare (spurt.ts fullSpurtJudge), never by the
	 * worker: true when the engine's plan at the final leg was the maximum
	 * spurt speed from that point, null when it cannot be judged.
	 */
	fullSpurt?: boolean | null;
	/**
	 * Phase 5 chart: the player's activation count of the preparation's
	 * trackSkillId (see workerCore PrepareMsg). Present only when the job
	 * tracked a skill; per-seed count of THAT skill's activations.
	 */
	activations?: number;
	/**
	 * Where each of those activations started and ended (activationSpans), in
	 * activation order, empty when it never fired. Absent from a native addon
	 * built before the field and from the GPU group lane.
	 */
	activationSpans?: ActivationSpan[];
	/**
	 * §E: per-skill activation counts for the player runner of THIS race
	 * (workerCore extractCompact / wasm run_compact, both paths). Skill id →
	 * times activated; a skill with no entry never activated. The optimizer
	 * cache folds the stream into a per-build ActivationTelemetry, so
	 * activation rates come from the races already run.
	 */
	skillActivations?: Record<string, number>;
	/**
	 * Team-mode compare only (request key fieldRecord): every runner of the race
	 * in horse order, with its 0-based finishOrder (null when the reply had
	 * none) and its own skill activation counts.
	 */
	field?: FieldRunnerRecord[];
	/**
	 * Fixed grid sampled backwards from the player's own finish:
	 * [dtBeforeFinish, pos, speed] for dtBeforeFinish = k * TAIL_STEP,
	 * k = 0 … TAIL_SAMPLES-1 (clamped at t = 0). Null when the reply had no
	 * usable frames for the player (then only the Δt-avg method applies).
	 */
	tail?: number[][] | null;
	/**
	 * Skill-optimizer lead-margin proxy (SKILL-OPTIMIZER-PLAN §6.1): the best
	 * (minimum) finishTimeRaw among the OTHER field runners in this race. The
	 * optimizer's screening objective ℓ (a continuous proxy for finish order
	 * that keeps working against a strong field, where a "win" is rare) derives
	 * from it; compare/chart ignore it. Absent on old pkg / errored seeds.
	 */
	bestRivalFinishTimeRaw?: number;
	/**
	 * Q3 stage 1 (request key ghostSkills): each ghost's first would-fire tick,
	 * [skillId, tick] with -1 for never, in request order.
	 */
	ghostTicks?: [string, number][];
	/**
	 * Q3 stage 1: each owned player skill's first fire tick, [skillId, tick]
	 * ascending by id, -1 for never. Present when the request asked for the
	 * tick fields, including with an empty ghost list.
	 */
	skillFirstFire?: [string, number][];
	/**
	 * Head-to-head layout only: the OTHER player's finish metadata + tail from
	 * the SAME race (workerCore's secondPlayerIndex extraction). Its `error`
	 * marks a race whose second player could not be read.
	 */
	opp?: Omit<SeedCompactRecord, 'seed' | 'opp'>;
}

/** Player frame slice the worker returns for representative runs. */
export interface FullRunData {
	seed: number;
	error?: string;
	finishTimeRaw?: number;
	finishOrder?: number;
	hpEmptyOnRace?: boolean | null;
	startDelayTime?: number;
	/** Player-only frame arrays, truncated at the frame whose t ≥ finishTimeRaw. */
	t?: number[];
	pos?: number[];
	speed?: number[];
	hp?: number[];
	/** Player skill activations (seconds); 'kakari' string events filtered out. */
	skillEvents?: { skillId: string; t: number; duration: number }[];
	/** Head-to-head layout only: the other player's frame arrays from the same race. */
	opp?: Omit<FullRunData, 'seed' | 'opp'>;
}

// ── tail sampling (runs in the worker; pure) ─────────────────────────────────

/**
 * Compress one engine reply's frames into the fixed per-seed tail grid.
 * frames is the reply's `frames` array ([{t, horses:[…9 tuples…]}], request
 * order after restore_request_order); playerIndex is reply.playerHorseIndex.
 */
export function samplePlayerTail(
	frames: { t: number; horses: { pos: number; speed: number }[] }[],
	playerIndex: number,
	finishTimeRaw: number,
): number[][] {
	// Player [t, pos, speed] samples inside the window [finish−WINDOW, finish].
	const from = Math.max(0, finishTimeRaw - TAIL_WINDOW);
	const slice: number[][] = [];
	for (let i = 0; i < frames.length; i++) {
		const t = frames[i].t;
		if (t < from) continue;
		if (t > finishTimeRaw) break;
		const h = frames[i].horses[playerIndex];
		if (!h) break;
		slice.push([t, h.pos, h.speed]);
	}
	const out: number[][] = [];
	if (slice.length === 0) return out;
	const n = slice.length;
	// A lone retained frame carries no slope to interpolate or extrapolate: every
	// grid point resolves to that constant sample (matches the old w=0 collapse).
	if (n === 1) {
		for (let k = 0; k < TAIL_SAMPLES; k++) out.push([k * TAIL_STEP, slice[0][1], slice[0][2]]);
		return out;
	}
	// The grid walks BACKWARDS in time (k grows ⇒ t falls from finishTimeRaw), while
	// slice is time-ASCENDING. Walk the bracket's LEFT index DOWN in lockstep with
	// the grid so each point interpolates the segment that actually brackets it;
	// only points outside the retained span extrapolate (finish end past
	// slice[n-1], oldest end before slice[0]).
	let lo = n - 2;
	for (let k = 0; k < TAIL_SAMPLES; k++) {
		const t = Math.max(0, finishTimeRaw - k * TAIL_STEP);
		while (lo > 0 && slice[lo][0] > t) lo--;
		const a = slice[lo];
		const b = slice[lo + 1];
		const w = b[0] > a[0] ? (t - a[0]) / (b[0] - a[0]) : 0;
		out.push([k * TAIL_STEP, a[1] + w * (b[1] - a[1]), a[2] + w * (b[2] - a[2])]);
	}
	return out;
}

/**
 * A runner's position and HP on the tick the engine plans its last spurt
 * (globalsim-wasm spurt_plan_point is the exact port). A tick sets the
 * final-leg phase from the position before that tick's move, and the plan runs
 * at the start of the next tick, so this is the frame after the first one at
 * or past the final-leg boundary: section × 16 in float32, as the engine's
 * retail_physics::phase_boundaries computes it. Null without a course length
 * or when the frames end first.
 */
export function spurtPlanPoint(
	frames: { horses: { pos: number; hp: number }[] }[],
	index: number,
	distance: number | undefined,
): { pos: number; hp: number; heals: SpurtHeal[]; maxHp: number } | null {
	if (!(distance != null && distance > 0)) return null;
	const boundary = Math.fround(Math.fround(distance / 24) * 16);
	let crossed = false;
	for (let i = 0; i < frames.length; i++) {
		const h = frames[i].horses[index];
		if (!h) return null;
		if (crossed) return { pos: h.pos, hp: h.hp, heals: spurtHeals(frames, index, i, distance), maxHp: frames[0].horses[index].hp };
		if (h.pos >= boundary) crossed = true;
	}
	return null;
}

/**
 * Where the runner's HP ran out: its position on the first frame whose HP is
 * spent (the tick the engine sets hpEmptyOnRace), or null when it finished
 * with HP left. globalsim-wasm hp_empty_point is the exact port.
 */
export function hpEmptyPoint(frames: { horses: { pos: number; hp: number }[] }[], index: number): number | null {
	for (const f of frames) {
		const h = f.horses[index];
		if (!h) return null;
		if (h.hp <= 0) return h.pos;
	}
	return null;
}

/**
 * A runner's position at time t, linear between the two frames around it and
 * capped at the course length when known. globalsim-wasm position_at is the
 * exact port.
 */
function positionAt(n: number, timeAt: (i: number) => number, posAt: (i: number) => number, t: number, distanceM?: number): number {
	const cap = (pos: number) => (distanceM != null && distanceM > 0 && pos > distanceM ? distanceM : pos);
	if (t <= timeAt(0)) return cap(posAt(0));
	if (t >= timeAt(n - 1)) return cap(posAt(n - 1));
	let lo = 0, hi = n - 1;
	while (lo + 1 < hi) { const m = (lo + hi) >> 1; if (timeAt(m) <= t) lo = m; else hi = m; }
	const w = (t - timeAt(lo)) / (timeAt(hi) - timeAt(lo));
	return cap(posAt(lo) + w * (posAt(hi) - posAt(lo)));
}

/** Where one activation started and ended, in metres. Equal for an instant skill. */
export type ActivationSpan = [number, number];

/** The spans of one skill's activations by one runner, from a reply's frames and skill events. */
export function activationSpans(
	frames: { t: number; horses: { pos: number }[] }[],
	index: number,
	events: { t?: number; duration?: number }[],
	distanceM?: number,
): ActivationSpan[] {
	const out: ActivationSpan[] = [];
	if (!frames.length || !frames[0].horses[index]) return out;
	const at = (t: number) => positionAt(frames.length, i => frames[i].t, i => frames[i].horses[index].pos, t, distanceM);
	for (const ev of events) {
		if (typeof ev.t !== 'number') continue;
		const start = at(ev.t);
		out.push([start, (ev.duration ?? 0) > 0 ? at(ev.t + ev.duration!) : start]);
	}
	return out;
}

/** One HP jump after the first spurt plan: [pos, hp before, hp after, drain the tick before]. */
export type SpurtHeal = [number, number, number, number];

/**
 * The ticks that redo the spurt plan after the first one. A heal in the final
 * leg sets the plan to be redone (race_solver_retail.rs, pending HP), and the
 * tick that applies it plans with the position before its move and the HP
 * after the heal, before that tick's drain. The frames show the heal as an HP
 * rise, so each rise from frame J-1 to J (J after the plan frame) is one redo:
 * frame J-1's position and HP, frame J's HP, and the drain from J-2 to J-1
 * (spurt.ts uses it to tell which heal fired). Stops once the runner is past
 * the finish.
 */
function spurtHeals(frames: { horses: { pos: number; hp: number }[] }[], index: number, planFrame: number, distance: number): SpurtHeal[] {
	const out: SpurtHeal[] = [];
	for (let j = planFrame + 1; j < frames.length; j++) {
		const prev = frames[j - 1].horses[index], cur = frames[j].horses[index];
		if (!prev || !cur || prev.pos >= distance) break;
		if (cur.hp > prev.hp) out.push([prev.pos, prev.hp, cur.hp, frames[j - 2].horses[index].hp - prev.hp]);
	}
	return out;
}

/** Linear interpolation of one tail column (1 = pos, 2 = speed) at `dtBefore` seconds before finish. */
function tailAt(tail: number[][], dtBefore: number, col: number): number {
	const kf = dtBefore / TAIL_STEP;
	const k = Math.floor(kf);
	if (k >= tail.length - 1) return tail[tail.length - 1][col];
	const w = kf - k;
	return tail[k][col] + w * (tail[k + 1][col] - tail[k][col]);
}

// ── margin (pure; runs on the main thread per paired seed) ──────────────────

export type MarginMethod = 'tie' | 'frames' | 'delta-speed' | 'delta-avg';

export interface PairMargin {
	/** Lengths, positive = UMA 2 ahead (see the file header). */
	marginL: number;
	method: MarginMethod;
	/** Signed finish-time difference t(uma1) − t(uma2) (seconds). */
	deltaT: number;
}

/**
 * Margin for one paired seed. recA is the race with UMA 1 in the field,
 * recB the race with UMA 2 (same seed ⇒ same mob field and gate).
 */
export function pairMargin(recA: SeedCompactRecord, recB: SeedCompactRecord, distanceM: number): PairMargin {
	const tA = recA.finishTimeRaw as number;
	const tB = recB.finishTimeRaw as number;
	const deltaT = tA - tB; // > 0 ⇒ uma2 finished earlier ⇒ positive margin
	if (Math.abs(deltaT) < 1e-9) return { marginL: 0, method: 'tie', deltaT };
	const sign = deltaT > 0 ? 1 : -1; // margin>0 = uma2 ahead (deltaT>0 ⇒ uma2's time is shorter)
	const loser = tA < tB ? recB : recA;
	const gap = Math.abs(deltaT);
	// Position method (preferred): the loser's position at the winner's finish time.
	if (loser.tail && loser.tail.length > 1 && gap <= TAIL_WINDOW) {
		const posAt = tailAt(loser.tail, gap, 1);
		return { marginL: sign * (distanceM - posAt) / LENGTH_M, method: 'frames', deltaT };
	}
	// The Δt × final-speed variant needs a speed the compact record may not
	// have (no per-runner final-speed field exists in the engine reply);
	// pairMarginFromFull / the worker-computed speed cover the frame-bearing
	// cases, so here the last resort is the loser's mean race speed.
	const meanSpeed = distanceM / Math.max(tA, tB);
	return { marginL: sign * meanSpeed * gap / LENGTH_M, method: 'delta-avg', deltaT };
}

/**
 * The Δt × final-speed margin computed straight from FullRunData frames — the
 * two-method comparison of acceptance test (d): frames margin vs the Δt
 * method, both evaluated on frame-bearing runs. Speed = slower runner's speed
 * at the winner's finish time interpolated from its dense frames.
 */
export function pairMarginFromFull(fullA: FullRunData, fullB: FullRunData, distanceM: number):
	{ frames: number; deltaSpeed: number; deltaT: number } {
	const tA = fullA.finishTimeRaw as number;
	const tB = fullB.finishTimeRaw as number;
	const deltaT = tA - tB;
	const sign = Math.abs(deltaT) < 1e-9 ? 0 : (deltaT > 0 ? 1 : -1); // >0 ⇒ uma2's time shorter ⇒ uma2 ahead
	const loser = tA < tB ? fullB : fullA;
	const at = (f: FullRunData, t: number, col: 'pos' | 'speed') => {
		const ts = f.t as number[]; const vals = f[col] as number[];
		let lo = 0, hi = ts.length - 1;
		while (lo + 1 < hi) { const m = (lo + hi) >> 1; if (ts[m] <= t) lo = m; else hi = m; }
		const w = ts[hi] > ts[lo] ? (t - ts[lo]) / (ts[hi] - ts[lo]) : 0;
		return vals[lo] + Math.min(1, Math.max(0, w)) * (vals[hi] - vals[lo]);
	};
	const tWin = Math.min(tA, tB);
	const framesL = sign * (distanceM - at(loser, tWin, 'pos')) / LENGTH_M;
	// Δt × final-speed: winner's finish time minus loser's finish time is how
	// long the loser still needs; multiply the loser's speed at the winner's
	// finish (final-speed sample of its own frames at that instant).
	const deltaSpeedL = sign * at(loser, tWin, 'speed') * Math.abs(deltaT) / LENGTH_M;
	return { frames: framesL, deltaSpeed: deltaSpeedL, deltaT };
}

// ── aggregates (order-independent merge; main thread) ───────────────────────

export interface CompareAggregate {
	n: number;                       // paired seeds with a margin
	margins: number[];               // every margin (median/quantiles; merge = concat → order-independent)
	ties: number;
	win2: number;                    // margin > 0 (uma2 ahead)
	win1: number;                    // margin < 0
	placing1: number[];              // finishOrder histograms (0-based place → count), one bin per racer
	placing2: number[];
	hpEmpty1: number; hpEmpty2: number;   // hpEmptyOnRace === true count, per uma
	hpEmptyN1: number; hpEmptyN2: number; // non-null hpEmptyOnRace count, per uma
	/** Where HP ran out, per uma: index = whole metres still to run, value = races. */
	hpEmptyLeft1: number[]; hpEmptyLeft2: number[];
	/** Races whose HP ran out with no position on the record (an older native addon). */
	hpEmptyUnplaced1: number; hpEmptyUnplaced2: number;
	fullSpurt1: number; fullSpurt2: number;   // fullSpurt === true count, per uma
	fullSpurtN1: number; fullSpurtN2: number; // non-null fullSpurt count, per uma
	rushSeeds1: number; rushSeeds2: number;       // seeds with rushingStartCount > 0
	rushStarts1: number; rushStarts2: number;     // total rushingStartCount
	/** Streaming running totals — fold in arrival order, so their last bits DO depend on
	 *  chunk delivery order; summarizeAggregate ignores them and re-sums the sorted margins. */
	marginSum: number; marginSumSq: number;
	minMargin: number; maxMargin: number;
	methodCounts: { frames: number; 'delta-speed': number; 'delta-avg': number; tie: number };
	seedErrors: number;              // per-seed engine errors (both variants counted)
}

export function newAggregate(fieldSize = 9): CompareAggregate {
	return {
		n: 0, margins: [], ties: 0, win2: 0, win1: 0,
		placing1: new Array(fieldSize).fill(0), placing2: new Array(fieldSize).fill(0),
		hpEmpty1: 0, hpEmpty2: 0, hpEmptyN1: 0, hpEmptyN2: 0,
		hpEmptyLeft1: [], hpEmptyLeft2: [], hpEmptyUnplaced1: 0, hpEmptyUnplaced2: 0,
		fullSpurt1: 0, fullSpurt2: 0, fullSpurtN1: 0, fullSpurtN2: 0,
		rushSeeds1: 0, rushSeeds2: 0, rushStarts1: 0, rushStarts2: 0,
		marginSum: 0, marginSumSq: 0, minMargin: Infinity, maxMargin: -Infinity,
		methodCounts: { frames: 0, 'delta-speed': 0, 'delta-avg': 0, tie: 0 },
		seedErrors: 0,
	};
}

/** Record one paired seed into the aggregate (idempotent per call; merge order irrelevant). */
export function addPair(agg: CompareAggregate, recA: SeedCompactRecord, recB: SeedCompactRecord, distanceM: number): void {
	if (recA.error || recB.error) { agg.seedErrors += (recA.error ? 1 : 0) + (recB.error ? 1 : 0); return; }
	const m = pairMargin(recA, recB, distanceM);
	agg.n += 1;
	agg.margins.push(m.marginL);
	agg.marginSum += m.marginL;
	agg.marginSumSq += m.marginL * m.marginL;
	if (m.marginL < agg.minMargin) agg.minMargin = m.marginL;
	if (m.marginL > agg.maxMargin) agg.maxMargin = m.marginL;
	if (m.method === 'tie') agg.ties += 1;
	else if (m.marginL > 0) agg.win2 += 1;
	else agg.win1 += 1;
	agg.methodCounts[m.method] += 1;
	const oA = recA.finishOrder as number, oB = recB.finishOrder as number;
	if (oA >= 0 && oA < agg.placing1.length) agg.placing1[oA] += 1;
	if (oB >= 0 && oB < agg.placing2.length) agg.placing2[oB] += 1;
	countHpEmpty(agg, recA, 0, distanceM);
	countHpEmpty(agg, recB, 1, distanceM);
	countFullSpurt(agg, recA, 0);
	countFullSpurt(agg, recB, 1);
	if ((recA.rushingStartCount ?? 0) > 0) agg.rushSeeds1 += 1;
	if ((recB.rushingStartCount ?? 0) > 0) agg.rushSeeds2 += 1;
	agg.rushStarts1 += recA.rushingStartCount ?? 0;
	agg.rushStarts2 += recB.rushingStartCount ?? 0;
}

/**
 * Record one head-to-head paired seed into the aggregate.
 *
 * A head-to-head seed is a MIRRORED pair of races (same seed, same 9-runner
 * field, the two players on adjacent gates g/g+1, swapped in the second
 * race). Both players run in BOTH races, so each uma contributes two
 * placements and two HP samples per seed (the placing histograms sum to 2·n
 * and the HP rate is per race); the rushing flag stays per seed.
 *
 *   raceA: [uma1 record, uma2 record]   (uma1 at the seed's base gate)
 *   raceB: [uma1 record, uma2 record]   (gates swapped)
 *
 * The combined margin is the average of the two per-race frame margins — the
 * adjacent-stall residue cancels in expectation; its noise is inside the CI,
 * which is computed over the COMBINED margins (per-seed samples, n unchanged).
 */
export function addPairH2H(
	agg: CompareAggregate,
	raceA: [SeedCompactRecord, SeedCompactRecord],
	raceB: [SeedCompactRecord, SeedCompactRecord],
	distanceM: number,
): void {
	const recs = [...raceA, ...raceB];
	const errs = recs.filter(r => r.error).length;
	if (errs) { agg.seedErrors += errs; return; }
	const mA = pairMargin(raceA[0], raceA[1], distanceM);
	const mB = pairMargin(raceB[0], raceB[1], distanceM);
	const marginL = (mA.marginL + mB.marginL) / 2;
	// Identical mirrored runs cancel to ULP float noise (~1e-15 lengths).
	// Anything below a nanometre is a tie, so mirrored builds report ties
	// exactly like mob mode's bit-identical pairing does.
	const tieByNoise = !Number.isFinite(marginL) ? false : Math.abs(marginL) < 1e-9;
	const method: MarginMethod =
		tieByNoise || (mA.method === 'tie' && mB.method === 'tie') ? 'tie'
		: mA.method === 'frames' || mB.method === 'frames' ? 'frames'
		: mA.method === 'delta-speed' || mB.method === 'delta-speed' ? 'delta-speed'
		: 'delta-avg';
	const margin = method === 'tie' ? 0 : marginL;
	agg.n += 1;
	agg.margins.push(margin);
	agg.marginSum += margin;
	agg.marginSumSq += margin * margin;
	if (margin < agg.minMargin) agg.minMargin = margin;
	if (margin > agg.maxMargin) agg.maxMargin = margin;
	if (method === 'tie') agg.ties += 1;
	else if (margin > 0) agg.win2 += 1;
	else agg.win1 += 1;
	agg.methodCounts[method] += 1;
	for (const race of [raceA, raceB]) {
		for (let side = 0; side < 2; side++) {
			const r = race[side];
			const placing = side ? agg.placing2 : agg.placing1;
			const o = r.finishOrder as number;
			if (o >= 0 && o < placing.length) placing[o] += 1;
			countHpEmpty(agg, r, side, distanceM);
		}
	}
	countFullSpurt(agg, raceA[0], 0);
	countFullSpurt(agg, raceB[1], 1);
	// Rushing stays SEED-level (like mob mode): "this uma rushed in either
	// mirrored race"; the per-race start counts are summed for the totals.
	for (let side = 0; side < 2; side++) {
		const rushA = raceA[side].rushingStartCount ?? 0;
		const rushB = raceB[side].rushingStartCount ?? 0;
		if (rushA > 0 || rushB > 0) { if (side) agg.rushSeeds2 += 1; else agg.rushSeeds1 += 1; }
		if (side) agg.rushStarts2 += rushA + rushB;
		else agg.rushStarts1 += rushA + rushB;
	}
}

/**
 * One race's full-spurt verdict. h2h counts each uma's own player race only
 * (race A for UMA 1, race B for UMA 2): compare judges the player record,
 * whose skill activations rebuild its in-race stats.
 */
/** One record's HP verdict, counted against its own uma (side 0 = UMA 1).
 *  Each uma has its own denominator, so head-to-head (two races per uma per
 *  seed) and mob mode (one) both give that uma's share of its own races. */
function countHpEmpty(agg: CompareAggregate, r: SeedCompactRecord, side: number, distanceM: number): void {
	if (r.hpEmptyOnRace == null) return;
	if (side) { agg.hpEmptyN2 += 1; if (r.hpEmptyOnRace) agg.hpEmpty2 += 1; }
	else { agg.hpEmptyN1 += 1; if (r.hpEmptyOnRace) agg.hpEmpty1 += 1; }
	if (!r.hpEmptyOnRace) return;
	if (typeof r.hpEmptyPos !== 'number') {
		if (side) agg.hpEmptyUnplaced2 += 1; else agg.hpEmptyUnplaced1 += 1;
		return;
	}
	bump(side ? agg.hpEmptyLeft2 : agg.hpEmptyLeft1, Math.max(0, Math.floor(distanceM - r.hpEmptyPos)));
}

function bump(hist: number[], i: number): void {
	while (hist.length <= i) hist.push(0);
	hist[i] += 1;
}

function addHist(a: number[], b: number[]): number[] {
	const out = new Array(Math.max(a.length, b.length)).fill(0);
	for (let i = 0; i < a.length; i++) out[i] += a[i];
	for (let i = 0; i < b.length; i++) out[i] += b[i];
	return out;
}

/**
 * Share of an uma's races where HP lasted until `metres` from the finish:
 * running out inside the last `metres` counts as lasting. NaN when no race
 * can be judged (no HP verdicts, or none with a position).
 */
export function hpSurvivalRate(left: number[], judged: number, metres: number): number {
	if (!(judged > 0)) return NaN;
	let out = 0;
	for (let i = Math.max(0, Math.ceil(metres)); i < left.length; i++) out += left[i];
	return (judged - out) / judged;
}

function countFullSpurt(agg: CompareAggregate, r: SeedCompactRecord, side: number): void {
	if (r.fullSpurt == null) return;
	if (side) { agg.fullSpurtN2 += 1; if (r.fullSpurt) agg.fullSpurt2 += 1; }
	else { agg.fullSpurtN1 += 1; if (r.fullSpurt) agg.fullSpurt1 += 1; }
}

/** Merge two aggregates (commutative — the merge of streamed partials is order-independent). */
export function mergeAggregates(a: CompareAggregate, b: CompareAggregate): CompareAggregate {
	const out = newAggregate();
	out.n = a.n + b.n;
	out.margins = a.margins.concat(b.margins);
	out.ties = a.ties + b.ties; out.win2 = a.win2 + b.win2; out.win1 = a.win1 + b.win1;
	out.placing1 = addHist(a.placing1, b.placing1); out.placing2 = addHist(a.placing2, b.placing2);
	out.hpEmpty1 = a.hpEmpty1 + b.hpEmpty1; out.hpEmpty2 = a.hpEmpty2 + b.hpEmpty2;
	out.hpEmptyN1 = a.hpEmptyN1 + b.hpEmptyN1; out.hpEmptyN2 = a.hpEmptyN2 + b.hpEmptyN2;
	out.hpEmptyLeft1 = addHist(a.hpEmptyLeft1, b.hpEmptyLeft1); out.hpEmptyLeft2 = addHist(a.hpEmptyLeft2, b.hpEmptyLeft2);
	out.hpEmptyUnplaced1 = a.hpEmptyUnplaced1 + b.hpEmptyUnplaced1; out.hpEmptyUnplaced2 = a.hpEmptyUnplaced2 + b.hpEmptyUnplaced2;
	out.fullSpurt1 = a.fullSpurt1 + b.fullSpurt1; out.fullSpurt2 = a.fullSpurt2 + b.fullSpurt2;
	out.fullSpurtN1 = a.fullSpurtN1 + b.fullSpurtN1; out.fullSpurtN2 = a.fullSpurtN2 + b.fullSpurtN2;
	out.rushSeeds1 = a.rushSeeds1 + b.rushSeeds1; out.rushSeeds2 = a.rushSeeds2 + b.rushSeeds2;
	out.rushStarts1 = a.rushStarts1 + b.rushStarts1; out.rushStarts2 = a.rushStarts2 + b.rushStarts2;
	out.marginSum = a.marginSum + b.marginSum; out.marginSumSq = a.marginSumSq + b.marginSumSq;
	out.minMargin = Math.min(a.minMargin, b.minMargin); out.maxMargin = Math.max(a.maxMargin, b.maxMargin);
	(out.methodCounts as any).frames = a.methodCounts.frames + b.methodCounts.frames;
	(out.methodCounts as any)['delta-speed'] = a.methodCounts['delta-speed'] + b.methodCounts['delta-speed'];
	(out.methodCounts as any)['delta-avg'] = a.methodCounts['delta-avg'] + b.methodCounts['delta-avg'];
	out.methodCounts.tie = a.methodCounts.tie + b.methodCounts.tie;
	out.seedErrors = a.seedErrors + b.seedErrors;
	return out;
}

/** Normal-approximation 95% CI half-width for the mean of n samples (z = 1.96). */
export function ci95(mean: number, stdDev: number, n: number): [number, number] {
	if (n <= 0) return [NaN, NaN];
	const half = 1.96 * stdDev / Math.sqrt(n);
	return [mean - half, mean + half];
}

/**
 * Skill-optimizer lead margin ℓ in LENGTHS (SKILL-OPTIMIZER-PLAN §6.1) — a
 * CONTINUOUS proxy for finish order against a 9-strong field:
 *
 *     ℓ = (bestRivalT − ownT) × player finishing speed / LENGTH_M
 *
 * The Δt→m conversion is metrics.ts's own rule (pairMargin's delta form); the
 * speed is the player's tail speed AT the finish (tail[0], dtBefore = 0), or
 * the mean race speed (distance / ownT) when the record has no tail.
 * ℓ > 0 ⇔ the player finished 1st; magnitude scales the gap instead of
 * saturating at 0/1 the way raw win-rate does at strong fields. Only the
 * ORDERING it induces is load-bearing (P1: it never reports a result —
 * verification uses the selected objective on fresh seeds). Returns null when
 * the record predates the field or errored; callers treat null as "seed
 * unusable", never as 0.
 */
export function leadMarginL(rec: SeedCompactRecord, distanceM: number): number | null {
	const own = rec.finishTimeRaw;
	const rival = rec.bestRivalFinishTimeRaw;
	if (typeof own !== 'number' || typeof rival !== 'number'
		|| !Number.isFinite(own) || !Number.isFinite(rival)
		|| !(distanceM > 0) || !(own > 0)) {
		return null;
	}
	const deltaT = rival - own; // > 0 ⇒ the player beat the best rival
	if (Math.abs(deltaT) < 1e-9) return 0;
	const speed = rec.tail && rec.tail.length > 0 && Number.isFinite(rec.tail[0][2])
		? rec.tail[0][2]
		: distanceM / own;
	return deltaT * speed / LENGTH_M;
}

export interface CompareSummary {
	n: number;
	mean: number; median: number; min: number; max: number; stdDev: number;
	ci95: [number, number];
	winRateUma1: number; winRateUma2: number; tieRate: number;   // fractions of n
	placing1: number[]; placing2: number[];
	hpEmptyRate1: number; hpEmptyRate2: number;                  // fractions of hpEmptyN1/N2
	/** Where HP ran out (whole metres to go → races) and the races that can be judged by it. */
	hpEmptyLeft1: number[]; hpEmptyLeft2: number[];
	hpSurvivalN1: number; hpSurvivalN2: number;
	fullSpurtRate1: number; fullSpurtRate2: number;              // fractions of fullSpurtN1/N2, NaN without verdicts
	rushingRate1: number; rushingRate2: number;                   // fractions of n
	methodCounts: CompareAggregate['methodCounts'];
	seedErrors: number;
}

export function medianOf(sorted: number[]): number {
	const n = sorted.length;
	if (n === 0) return NaN;
	const mid = Math.floor(n / 2);
	return n % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** Finalise an aggregate into display stats. */
export function summarizeAggregate(agg: CompareAggregate): CompareSummary {
	const n = agg.n;
	// Sum over the SORTED margins (also the median's array), not over the
	// streaming agg.marginSum/marginSumSq: float addition is not associative, and
	// those running totals fold in pool chunk-arrival order, so two runs of the
	// same seed list with different arrival orders could differ by last-ULP bits
	// in mean/stdDev/CI. The sorted multiset is identical for any arrival order,
	// which makes the displayed mean/CI schedule-independent.
	const sorted = agg.margins.slice().sort((a, b) => a - b);
	let marginSum = 0, marginSumSq = 0;
	for (const m of sorted) { marginSum += m; marginSumSq += m * m; }
	const mean = n > 0 ? marginSum / n : NaN;
	// Sample (Bessel ÷(n−1)) variance: streaming n is small (chart round 1 = 25) and the
	// population ÷n σ makes the CI too narrow there. n === 1 keeps σ = 0 → zero-width [mean, mean] CI.
	const variance = n > 1 ? Math.max(0, (marginSumSq - n * mean * mean) / (n - 1)) : 0;
	const stdDev = Math.sqrt(variance);
	return {
		n, mean, median: medianOf(sorted),
		min: n > 0 ? agg.minMargin : NaN, max: n > 0 ? agg.maxMargin : NaN,
		stdDev, ci95: ci95(mean, stdDev, n),
		winRateUma1: n ? agg.win1 / n : NaN, winRateUma2: n ? agg.win2 / n : NaN, tieRate: n ? agg.ties / n : NaN,
		placing1: agg.placing1.slice(), placing2: agg.placing2.slice(),
		hpEmptyRate1: agg.hpEmptyN1 ? agg.hpEmpty1 / agg.hpEmptyN1 : NaN,
		hpEmptyRate2: agg.hpEmptyN2 ? agg.hpEmpty2 / agg.hpEmptyN2 : NaN,
		hpEmptyLeft1: agg.hpEmptyLeft1.slice(), hpEmptyLeft2: agg.hpEmptyLeft2.slice(),
		hpSurvivalN1: agg.hpEmptyN1 - agg.hpEmptyUnplaced1, hpSurvivalN2: agg.hpEmptyN2 - agg.hpEmptyUnplaced2,
		fullSpurtRate1: agg.fullSpurtN1 ? agg.fullSpurt1 / agg.fullSpurtN1 : NaN,
		fullSpurtRate2: agg.fullSpurtN2 ? agg.fullSpurt2 / agg.fullSpurtN2 : NaN,
		rushingRate1: n ? agg.rushSeeds1 / n : NaN,
		rushingRate2: n ? agg.rushSeeds2 / n : NaN,
		methodCounts: { ...agg.methodCounts },
		seedErrors: agg.seedErrors,
	};
}

/** Representative-run seeds: min / median / mean / max margin (by margin, tied to the seed holding it). */
export function representativeSeeds(marginBySeed: Map<number, number>): { min: number; median: number; mean: number; max: number } {
	const entries = [...marginBySeed.entries()].sort((a, b) => a[1] - b[1]);
	const n = entries.length;
	if (n === 0) return { min: NaN, median: NaN, mean: NaN, max: NaN };
	const closest = (target: number): number => {
		let best = entries[0];
		for (const e of entries) if (Math.abs(e[1] - target) < Math.abs(best[1] - target)) best = e;
		return best[0];
	};
	const meanM = entries.reduce((s, e) => s + e[1], 0) / n;
	return { min: entries[0][0], median: closest(medianOf(entries.map(e => e[1]))), mean: closest(meanM), max: entries[n - 1][0] };
}

// ── representative-run snapshot building ─────────────────────────────────────

/**
 * Build the classic skill-activation map (RaceSnapshot.sk format: skillId →
 * [activationPos, endPos]) for one full run. endPos is the player's position
 * at t + duration clamped to the course distance (mirrors compare.ts's
 * getActivator/getDeactivator, which also stores Math.min(pos, distance)).
 */
export function buildSkillActivationMap(
	full: FullRunData,
	distanceM: number,
): Map<string, number[][]> {
	const map = new Map<string, number[][]>();
	if (!full.skillEvents || !full.t || !full.pos) return map;
	const ts = full.t, ps = full.pos;
	const posAt = (t: number): number => positionAt(ts.length, i => ts[i], i => ps[i], t, distanceM);
	for (const ev of full.skillEvents) {
		const start = posAt(ev.t);
		const end = ev.duration > 0 ? posAt(ev.t + ev.duration) : start;
		const row = map.get(ev.skillId) || [];
		row.push([start, end, Math.round(ev.duration * 100) / 100]);
		map.set(ev.skillId, row);
	}
	return map;
}

/**
 * One full run → the per-uma frame arrays the classic RaceSnapshot uses
 * (t/p/v/hp per runner index). The compare facade combines the two races'
 * arrays into the classic pair snapshot ([uma1 arrays from race A, uma2
 * arrays from race B]; velocity-overlay scales each index independently,
 * exactly like the classic path).
 */
export interface SnapshotHalf {
	t: number[]; p: number[]; v: number[]; hp: number[];
	sdly: number; sk: Map<string, number[][]>;
}

export function buildSnapshotHalf(full: FullRunData, distanceM: number): SnapshotHalf {
	return {
		t: full.t ? full.t.slice() : [],
		p: full.pos ? full.pos.slice() : [],
		v: full.speed ? full.speed.slice() : [],
		hp: full.hp ? full.hp.slice() : [],
		sdly: full.startDelayTime ?? 0,
		sk: buildSkillActivationMap(full, distanceM),
	};
}

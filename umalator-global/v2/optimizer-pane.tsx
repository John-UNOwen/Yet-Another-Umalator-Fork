/**
 * Skill Optimizer pane.
 *
 * Setup (SP, goal, effort, settings), the skill pool (each skill Off, Allowed
 * or Must have), live progress, and the verified results: one card per build,
 * and for the selected build what each of its skills is worth. The app's RUN
 * button starts and stops a run (controlRef).
 *
 * The pane owns only UI state. Every reported number comes from runOptimizer's
 * Stage G verification or from its per-build worth measurement, never from
 * the search's provisional estimates.
 */

import { h, Fragment, createContext } from 'preact';
import { useState, useRef, useEffect, useMemo, useContext } from 'preact/hooks';
import { Wand2 } from 'lucide-react';

import { buildSpace, BuildSpace, activationCountSkill, simIdentity } from './engines/globalsim/optimizer/space';
import { BuildRefLite, createEvaluator, Evaluator } from './engines/globalsim/optimizer/evaluator';
import { createController, runOptimizer, SearchController } from './engines/globalsim/optimizer/search';
import { NS_SEARCH } from './engines/globalsim/optimizer/cache';
import { branchCanPair, plannedBranchThreads } from './engines/globalsim/lanePlan';

import { bookCount, bookKey, clearBook, saveBook, selectStarts } from './engines/globalsim/optimizer/book';
import { wideCareerHint } from './engines/globalsim/optimizer/career-hint';
import {
	applyTuning, CUSTOM_RACES_MIN, CUSTOM_RACES_PER_START, CUSTOM_STARTS_MAX, customRaceBudget, DEFAULT_CUSTOM, DEFAULT_OBJECTIVE, DEFAULT_WORTH_RACES, effortConfig, FIXED_WORK_PRESETS, isCountEffort, KICK_GROW_AFTER, KICKS_PER_VISIT,
	loadEffortMode, loadWorthRaces, MAX_SP_BUDGET, saveEffortMode, saveWorthRaces, SearchTuning, SEED_LIST_SIZE, timeAsRacesRequested, TUNING_LIMITS,
} from './engines/globalsim/optimizer/config';
import { SPREAD_MIN_DIFF_PICKS, SPREAD_NOISE } from './engines/globalsim/optimizer/knapsack';
import { pushRateSample, raceRateOf, waitLeftMs } from './engines/globalsim/optimizer/wait';
import type {
	ActivationTelemetry, ContributionDiff, EffortMode, EffortPreset, MeanSem, ObjectiveKind, OptimizerProgress, OptimizerResult,
	ScenarioSpec, ScoredBuild,
} from './engines/globalsim/optimizer/types';
import { ciHalfWidth, resolvedDiff } from './engines/globalsim/optimizer/contributions';
import type { ChartRaceConditions } from './engines/globalsim/chart';
import type { MobPreset } from './engines/globalsim/mobs';
import { ci95 } from './engines/globalsim/metrics';
import type { WorkerFactory } from './engines/globalsim/pool';
import { resolveThreadCount } from './engines/globalsim/pool';
import { loadGlobalsimCourseIds } from './engines/globalsim/courses';
import { applyExclusions, calculateSkillCost, FAST_LEARNER_PERCENT, hintDiscountPercent, hintLinkedIds, MAX_HINT_LEVEL, type PoolExclusion } from './skill-chart-utils';
import { filterOptimizerPool } from './optimizer-pool';
import { revealOnce } from './run-view';
import { PoolExclusionList } from './pool-exclusions';
import { UmaBrief } from './uma-brief';
import { STRATEGY_LABELS } from './uma-panel';
import { applyCareerCourse, careerSummaryText, pickCareerDump, type CareerImport } from './career-import';
import {
	activeCareer, budgetEdit, budgetFor, loadOptimizerRecord, NO_ADVANCED, saveOptimizerRecord,
	storedCareerFromImport, type AdvancedSettings, type RunSnapshot, type StoredCareer, type StoredSettings,
} from './optimizer-store';
import { convertUmaStateForWorker } from './simulation-utils';
import { mobPresetKey, stripForcedSkillPositions } from './run-setup';
import {
	Badge, Button, Checkbox, CustomSelect, Dice5, HelpTip, Input, NumberInput, RotateCcw, Search, SegmentedControl, Switch, Trash2, Upload,
} from './components';
import { dismissPrompt, isDismissed, subscribeDismissed, undismissPrompt } from './dismissed-prompts';
import { HorseState } from '../../components/HorseDefTypes';
import { skillIconUrl } from './icon-urls';
import { Grade } from '../../uma-skill-tools/RaceParameters';
import { fromJS, Map as ImmMap } from 'immutable';
import { skillDisplayName } from './skill-name';
import skillmeta from '../../skill_meta.json';
import { track } from './analytics';
import { evolutionsFor } from './evolved-skills';

/** GPU-2 measures concurrent restarts on a time-bound run before this opens.
 *  Until then every run keeps the foreground lane and the full thread count. */
const PAIR_RESTARTS_ON_DEVICE: boolean = false;

/** GPU-3: Stage G's verify and worth batches split between the CPU pool and the
 *  device. Measured, not shipped: off keeps every run on the CPU lanes. */
const STAGE_G_ON_DEVICE: boolean = false;

export interface OptimizerPaneProps {
	/** GlobalSim worker-pool factory (app-v2 globalsimWorkerFactory). */
	workerFactory: WorkerFactory;
	/** The extra gpu lane's factory, passed only when the server reports a
	 *  usable GPU. Absent keeps the optimizer's pool all-CPU. */
	gpuFactory?: WorkerFactory;
	/** The device branch factory (app-v2 globalsimGpuFactory). When present the
	 *  second restart runs on the device pool beside the CPU lanes. */
	gpuBranchFactory?: WorkerFactory & { prewarm?: () => void };
	/** CPU-lane factory for the gpu lane's fallback reruns (app-v2 passes the
	 *  same worker factory). */
	cpuFactory?: WorkerFactory;
	/** The UmaState to optimize, converted to HorseState here like the chart run. It is Uma 1,
	 *  or the uma Uma 1 held before one of its builds was opened there. */
	uma: any;
	/** Uma 1 holds a build opened from here, so `uma` is not what its panel shows. */
	buildInUma1?: boolean;
	/** Offerable skill ids, already coverage-filtered by the caller. */
	candidates: string[];
	/** Skills the caller left out of `candidates`, each with its reason (skill-chart-utils partitionPool). */
	excluded: PoolExclusion[];
	/** Merged GlobalSim skill table, null while the engine assets load. */
	skillData: unknown | null;
	/** courseData[courseId], only .distance is read here. */
	course: { distance: number } & any;
	/** app-v2 holds courseId as a number, ChartRaceConditions accepts both. */
	courseId: string | number;
	/** Current UI race-condition values (same numeric enums the app holds). */
	conditions: { ground: number; weather: number; season: number; time: number };
	/** Running-style focus: writes uma.strategy, the one value both the pool
	 *  filter (skill-chart-utils partitionPool) and the search's races read, so
	 *  they cannot end up filtered for one style and raced for another. */
	onStrategyChange?: (style: string) => void;
	/** Turn Fast Learner on or off on Uma 1, and on the opened build when shown. */
	onFastLearnerChange?: (on: boolean) => void;
	mobPreset: MobPreset;
	/** Fixed gate field index (app-v2 globalsimGate, "auto" is undefined): the
	 *  optimizer races on the SAME gate the compare and chart runs use. */
	fixedGate?: number;
	/** groupId → learned skill id (app-v2 hasSkills). */
	ownedByGroup: Map<string, string>;
	/** skillHints (skill id → hint level). */
	hints: Map<string, number>;
	/** App base seed. With onSeedChange the pane's Seed box edits it, so the
	 *  header Seed box and the pane's show one number; without it, it only
	 *  pre-fills a seed of the pane's own. */
	seed: number;
	onSeedChange?: (seed: number) => void;
	/** "Open in Compare": hand a build's added skills and the uma the run
	 *  optimized to the app, which loads them as Uma 1 (optional). */
	onOpenInCompare?: (addedSkillIds: string[], baseUma: any) => void;
	/** Put the uma the shown run used back in Uma 1 (with Undo in the app). */
	onRestoreUma?: (baseUma: any) => void;
	/** Opens the uma the optimizer works from. */
	onEditUma?: () => void;
	/** A Hachimi career dump was imported: the app owns the uma and hint state, so
	 *  it applies those (stats, aptitudes, outfit, learned skills, hint levels). */
	onImportCareer?: (imp: CareerImport, career: StoredCareer, previousCareer: StoredCareer | null) => void;
	/** The active career was cleared: the app drops its parked hint set. */
	onClearCareer?: (previousCareer: StoredCareer | null) => void;
	/** Renders the one-click grades offer for the selected course. */
	onRenderCareerFix?: (career: StoredCareer, setCareer: (career: StoredCareer) => void) => any;
	/** Set one skill's hint level (0 to 5) in the app's shared hint state, the
	 *  same state the Skill tab's hint buttons write. */
	onHintChange?: (id: string, level: number) => void;
	/** Clear every hint level (the Skill tab's Reset Hints). */
	onResetHints?: () => void;
	/** Filled with this pane's run and stop, so the app's RUN button drives the
	 *  optimizer (the pane has no run button of its own). */
	controlRef?: { current: OptimizerControl | null };
	/** Called when a run starts and when it ends (also on unmount). */
	onRunningChange?: (running: boolean) => void;
}

interface PoolUndoSnapshot {
	chosen: string[];
	mustHave: string[];
	parkedMust: string[];
	pooled: string[];
}

/** What the app's RUN button calls while the Optimizer tab is open. */
export interface OptimizerControl {
	/** `seed` overrides the seed shown, for a run the app just re-rolled. */
	run(seed?: number): void;
	stop(): void;
	/** Run preflight: returns and shows the blocking message. */
	preflight(): string | null;
	/** Undo of a career import puts back the stored career it replaced. */
	restoreCareer(career: StoredCareer | null): void;
}

// ── skill display helpers ───────────────────────────────────────────────────

const meta = skillmeta as Record<string, { iconId?: string | number; groupId?: string }>;

const skillName = (id: string): string => skillDisplayName(id);

// A skill without an icon keeps its slot, so names stay aligned.
const SkillImg = ({ id }: { id: string }) => {
	const src = skillIconUrl(meta[id]?.iconId);
	return <img src={src} alt="" loading="lazy" style={src ? undefined : { visibility: 'hidden' }} />;
};

/** Skill kinds for the pool's groups. Inherited uniques (9xxxxx ids) get their
 *  own group, the rest go by the icon family the game uses for the skill
 *  (1xxxx stat boosts, 2001x speed, 2002x recovery, 2004x acceleration, 3xxxx
 *  debuffs). */
type SkillKind = 'speed' | 'accel' | 'recovery' | 'debuff' | 'green' | 'other' | 'unique';
const KIND_ORDER: SkillKind[] = ['speed', 'accel', 'recovery', 'debuff', 'green', 'other', 'unique'];
const KIND_LABEL: Record<SkillKind, string> = {
	speed: 'Speed', accel: 'Acceleration', recovery: 'Recovery', debuff: 'Debuffs', green: 'Stat boosts', other: 'Other',
	unique: 'Inherited uniques',
};
function kindOf(id: string): SkillKind {
	if (id.startsWith('9')) return 'unique';
	const icon = String(meta[id]?.iconId ?? '');
	if (icon.startsWith('1')) return 'green';
	if (icon.startsWith('3')) return 'debuff';
	if (icon.startsWith('2001')) return 'speed';
	if (icon.startsWith('2002')) return 'recovery';
	if (icon.startsWith('2004')) return 'accel';
	return 'other';
}

/** The outfit's evolutions (base → evolved), so a bought skill shows what it races as. */
const EvolveContext = createContext<ReadonlyMap<string, string>>(new Map());

/** A bought skill's name, with the evolution it races as. */
function boughtName(evolve: ReadonlyMap<string, string>, id: string): string {
	const evo = evolve.get(id);
	return evo ? `${skillName(id)} → ${skillName(evo)}` : skillName(id);
}

function SkillChip(props: { id: string; tone?: 'added' | 'missing' | 'must' }) {
	const { id, tone } = props;
	const name = boughtName(useContext(EvolveContext), id);
	return (
		<span class={`v2-opt-chip${tone ? ` ${tone}` : ''}`} title={`${name} (${id})`}>
			<SkillImg id={id} />
			<span>{name}</span>
		</span>
	);
}

/** A pool row's cost with the Skill tab's hint buttons around it. A hint lowers
 *  the SP cost (10, 20, 30, 35, 40% at levels 1 to 5), and a ○ / ◎ pair moves
 *  together (withHintLevel). Without a setter it is the plain cost. */
function HintCost(props: { id: string; cost: number; hint: number; disabled: boolean; fastLearner?: boolean; onChange?: (level: number) => void }) {
	const { id, cost, hint, disabled, fastLearner, onChange } = props;
	if (!onChange) return <span class="v2-opt-skill-cost">{cost} SP</span>;
	const name = skillName(id);
	const step = (d: 1 | -1) => onChange(Math.max(0, Math.min(MAX_HINT_LEVEL, hint + d)));
	const downOff = disabled || hint <= 0;
	const upOff = disabled || hint >= MAX_HINT_LEVEL;
	const partner = hintLinkedIds(id).find((x) => x !== id);
	const title = (hint > 0 ? `Hint level ${hint}: ${hintDiscountPercent(hint)}% off` : 'No hint')
		+ (fastLearner ? `, Fast Learner ${FAST_LEARNER_PERCENT}% off` : '')
		+ (hint === 0 && !fastLearner ? ': full price' : '')
		+ (partner ? `. Shared with ${skillName(partner)}` : '');
	return (
		<span class="v2-opt-hint" title={title}>
			<button type="button" class={`v2-hint-btn v2-hint-down${downOff ? ' disabled' : ''}`} disabled={downOff}
				aria-label={`Lower the hint level of ${name}`} onClick={() => step(-1)}>
				<div class="v2-hint-btn-bg"></div>
				<span class="v2-hint-btn-text">−</span>
			</button>
			<span class="v2-opt-skill-cost">{cost} SP</span>
			<button type="button" class={`v2-hint-btn v2-hint-up${upOff ? ' disabled' : ''}`} disabled={upOff}
				aria-label={`Raise the hint level of ${name}`} onClick={() => step(1)}>
				<div class="v2-hint-btn-bg"></div>
				<span class="v2-hint-btn-text">+</span>
			</button>
			<span class={`v2-opt-hint-level${hint > 0 ? '' : ' none'}`}>
				{hint > 0 ? `Lv${hint} −${hintDiscountPercent(hint)}%` : 'no hint'}
			</span>
		</span>
	);
}

// ── number formatting ───────────────────────────────────────────────────────

const fmtN = (x: number | undefined | null, d = 2): string =>
	x != null && Number.isFinite(x) ? x.toFixed(d).replace(/^-0\.(0+)$/, '0.$1') : '—';
const fmtPct = (x: number | undefined | null): string =>
	x != null && Number.isFinite(x) ? `${(x * 100).toFixed(1)}%` : '—';

/** Mean ± 95% CI half-width from a MeanSem. ci95 takes the STANDARD DEVIATION,
 *  so it is rebuilt from the SEM (sd = sem·√n), the same math as search.ts pairedOf. */
const fmtMeanCi = (m: MeanSem | undefined, d = 2, scale = 1, unit = ''): string => {
	if (!m || !Number.isFinite(m.mean)) return '—';
	const sd = (Number.isFinite(m.sem) ? m.sem : 0) * Math.sqrt(Math.max(1, m.n));
	const [lo, hi] = ci95(m.mean, sd, m.n);
	const half = Number.isFinite(hi) ? (hi - lo) / 2 : NaN;
	return `${fmtN(m.mean * scale, d)} ± ${fmtN(half * scale, d)}${unit}`;
};

/** Everything about the uma a run depends on, compared with the saved snapshot. */
const UMA_COMPARE_KEYS = [
	'outfitId', 'starCount', 'uniqueLv', 'speed', 'stamina', 'power', 'guts', 'wisdom',
	'strategy', 'distanceAptitude', 'surfaceAptitude', 'strategyAptitude', 'mood', 'skills',
	'fastLearner', 'rosterRating',
] as const;
function umaKey(u: any): string {
	const fields: Record<string, unknown> = {};
	for (const k of UMA_COMPARE_KEYS) fields[k] = u?.[k] ?? null;
	return JSON.stringify(fields);
}

/** A saved run's time, in the reader's own locale. */
function fmtWhen(ms: number): string {
	try {
		return new Date(ms).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
	} catch {
		return new Date(ms).toISOString();
	}
}

const LEAVE_PROMPT = 'leave-during-run';

/** 75 s → "1 min 15 s", 3,700 s → "1 h 1 min". */
function fmtDuration(ms: number): string {
	const sec = Math.max(0, Math.round(ms / 1000));
	if (sec < 60) return `${sec} s`;
	const min = Math.floor(sec / 60);
	if (min < 60) return `${min} min ${sec % 60} s`;
	return `${Math.floor(min / 60)} h ${min % 60} min`;
}

/** A time estimate, rounded to what it can promise: 5 s steps under a minute,
 *  10 s steps under 10 minutes, whole minutes after that. */
function fmtEstimate(ms: number): string {
	const sec = Math.max(0, ms / 1000);
	if (sec < 60) return `${Math.max(5, Math.round(sec / 5) * 5)} s`;
	if (sec < 600) {
		const s = Math.round(sec / 10) * 10;
		return `${Math.floor(s / 60)} min${s % 60 ? ` ${s % 60} s` : ''}`;
	}
	const min = Math.round(sec / 60);
	return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h${min % 60 ? ` ${min % 60} min` : ''}`;
}

// ── goal, effort and stage vocabulary ───────────────────────────────────────

interface GoalInfo { id: ObjectiveKind; label: string; short: string; rate: boolean; unit: string }
const GOALS: GoalInfo[] = [
	{ id: 'p1', label: 'Win rate', short: 'Win rate', rate: true, unit: '' },
	{ id: 'pTop3', label: 'Top-3 rate', short: 'Top-3 rate', rate: true, unit: '' },
	{ id: 'meanLead', label: 'Margin vs winner', short: 'Margin', rate: false, unit: ' L' },
	{ id: 'meanPlacing', label: 'Average placing', short: 'Avg placing', rate: false, unit: '' },
	{ id: 'gainVsCurrent', label: 'Gain over current', short: 'Gain', rate: false, unit: ' L' },
];
const goalOf = (o: ObjectiveKind): GoalInfo => GOALS.find((g) => g.id === o) ?? GOALS[0];
/** A goal's value as shown: rates as percentages, the rest in their own unit. */
const fmtGoal = (m: MeanSem | undefined, o: ObjectiveKind): string => {
	const g = goalOf(o);
	// The search maximises, so it carries average placing negated: show it as a placing again.
	const shown = o === 'meanPlacing' && m ? { ...m, mean: -m.mean } : m;
	return g.rate ? fmtMeanCi(shown, 1, 100, '%') : fmtMeanCi(shown, 2, 1, g.unit);
};

const PRESETS: { value: EffortPreset; label: string }[] = [
	{ value: 'quick', label: 'Quick' },
	{ value: 'standard', label: 'Standard' },
	{ value: 'thorough', label: 'Thorough' },
	{ value: 'custom', label: 'Custom' },
	{ value: 'untilStopped', label: 'Until stopped' },
];
const presetLabel = (p: EffortPreset): string => PRESETS.find((x) => x.value === p)?.label ?? p;
/** Quick picks beside the worth box: the count, what it costs, and what it buys. */
const WORTH_PICKS: { value: number; label: string; title: string }[] = [
	{ value: DEFAULT_WORTH_RACES, label: `Default ${DEFAULT_WORTH_RACES}`, title: 'The default' },
	{ value: 500, label: 'Balanced 500', title: 'More precise than Default, slower run' },
	{ value: 1_000, label: 'Precise 1,000', title: 'Most precise, slowest run' },
];
/** Until stopped is a time preset only: it has no end to count to. */
const countPreset = (p: EffortPreset): boolean => FIXED_WORK_PRESETS.includes(p);
function effortHint(preset: EffortPreset, starts: number, minutes: number, mode: EffortMode, races: number | null): string {
	if (mode === 'count' && countPreset(preset)) {
		const cfg = effortConfig(preset, { starts, minutes, races: races ?? 0 }, 'count');
		return `${(cfg.raceBudget ?? 0).toLocaleString('en-US')} races of searching, ${cfg.restarts} starting build${cfg.restarts === 1 ? '' : 's'}.`;
	}
	switch (preset) {
		case 'quick': return 'About 1 minute of searching, 1 starting build.';
		case 'standard': return 'About 5 minutes of searching, 3 starting builds.';
		case 'thorough': return 'About 20 minutes of searching, 5 starting builds.';
		case 'custom': return minutes > 0
			? `About ${minutes} minutes of searching, ${starts} starting builds.`
			: `${starts} starting builds, no time limit.`;
		case 'untilStopped': return 'Keeps searching until you press STOP.';
	}
}

const STAGE_LABEL: Record<OptimizerProgress['stage'], string> = {
	noise: 'Measuring race noise',
	screen: 'Testing each skill alone',
	knapsack: 'Picking starting builds',
	incontext: 'Testing skills inside builds',
	local: 'Improving builds',
	verify: 'Checking the best builds on new races',
	done: 'Done',
	stopped: 'Stopped',
};
/** The order the pipeline runs its stages in, for the "step k of n" label. */
const STAGE_ORDER: OptimizerProgress['stage'][] = ['noise', 'screen', 'knapsack', 'incontext', 'local', 'verify'];

/** The engine's progress notes in the pane's words. */
const plainNote = (note?: string): string | undefined => note
	?.replace(/\brestart (\d+)\/(\d+)/g, 'start $1 of $2')
	.replace(/\brestart (\d+)\b/g, 'start $1')
	.replace(/(\d+) restart points/, '$1 starting builds')
	.replace(/ILS kick (\d+)\/(\d+)/g, 'shake-up $1 of $2')
	.replace(/ILS kick/g, 'shake-up')
	.replace(/ N2\b/g, ' two-skill swaps')
	.replace(/\bclimb\b/g, 'improving')
	.replace(/(\d+)\/(\d+) moves screened/, '$1 of $2 changes tested')
	.replace(/verifying (\d+)\/(\d+) seeds/, 'checking on $1 of up to $2 races');

// ── result cells ────────────────────────────────────────────────────────────

/** 95% half-width of one skill's worth × √races, from a real end-of-career
 *  run (200 races gave about ±0.25 L), so the hint can say how tight a count is. */
const WORTH_SPREAD_L = 3.5;

/** An activation rate under this share of the races run gets flagged. */
const LOW_ACTIVATION = 0.05;

/** One skill's activation share in the races already run for its build (fired
 *  per race, the skill chart's rule). Zero reads "never", under 5% is flagged. */
function activationCell(id: string, act: ActivationTelemetry | undefined) {
	if (!act || act.seeds <= 0) {
		return <span class="v2-opt-muted" title="Activations not counted">—</span>;
	}
	const fired = act.fired[id] ?? 0;
	const races = act.seeds.toLocaleString();
	if (fired === 0) return <span class="v2-opt-warn" title={`Never activated in ${races} races`}>never</span>;
	const rate = fired / act.seeds;
	return rate < LOW_ACTIVATION
		? <span class="v2-opt-warn" title={`Activated in only ${fmtPct(rate)} of ${races} races`}>{fmtPct(rate)}</span>
		: <span title={`Activated in ${fmtPct(rate)} of ${races} races`}>{fmtPct(rate)}</span>;
}

/** One skill's worth as a bar on a shared scale: the bar is the mean, the thin
 *  line the 95% interval, and the vertical line zero. An interval over zero is
 *  drawn faint: the run cannot tell that skill from no effect. */
function WorthBar(props: { d: ContributionDiff | null; lo: number; hi: number }) {
	const { d, lo, hi } = props;
	if (!d) return <span class="v2-opt-muted" title="Not raced without this skill">not measured</span>;
	const span = hi - lo || 1;
	const pos = (x: number) => `${(((Math.min(hi, Math.max(lo, x)) - lo) / span) * 100).toFixed(2)}%`;
	const zero = pos(0);
	const resolved = resolvedDiff(d.ci95);
	const left = d.mean >= 0 ? zero : pos(d.mean);
	const width = `${((Math.abs(d.mean) / span) * 100).toFixed(2)}%`;
	return (
		<div class={`v2-opt-worth-cell${resolved ? '' : ' unresolved'}`}
			title={`${d.seeds.toLocaleString()} shared races${resolved ? '' : ', no clear effect'}`}>
			<div class="v2-opt-bar">
				<span class="v2-opt-bar-ci" style={{ left: pos(d.ci95[0]), width: `${((Math.min(hi, d.ci95[1]) - Math.max(lo, d.ci95[0])) / span * 100).toFixed(2)}%` }} />
				<span class={`v2-opt-bar-fill${d.mean < 0 ? ' neg' : ''}`} style={{ left, width }} />
				<span class="v2-opt-bar-zero" style={{ left: zero }} />
			</div>
			<span class="v2-opt-worth-text">
				{fmtN(d.mean)} ± {fmtN(ciHalfWidth(d.ci95))} L{resolved ? '' : ' ≈0'}
			</span>
		</div>
	);
}

type PoolState = 'off' | 'allow' | 'must';
const POOL_OPTIONS = (disabled: boolean) => [
	{ value: 'off' as PoolState, label: 'Off', title: 'Never buy this skill', disabled },
	{ value: 'allow' as PoolState, label: 'Allow', title: 'The search may buy this skill', disabled },
	{ value: 'must' as PoolState, label: 'Must', title: 'Buy this skill in every build', disabled },
];

export function OptimizerPane(props: OptimizerPaneProps) {
	const { workerFactory, uma, skillData, course, courseId, conditions, mobPreset, fixedGate, ownedByGroup, hints, excluded } = props;
	/** Fast Learner changes every price on this pane and the search's budget. */
	const fastLearner = uma?.fastLearner === true;
	const outfitNow = String((uma as any)?.outfitId ?? '');
	const knownSkills = useMemo(() => new Set(Object.keys(skillmeta as Record<string, unknown>)), []);
	const [loaded] = useState(() => loadOptimizerRecord(undefined, knownSkills));
	const loadedSettings = loaded?.settings ?? null;
	const restoredRef = useRef<RunSnapshot | null>(loaded?.snapshot ?? null);

	// ── UI state ──────────────────────────────────────────────────────────────
	/** Allowed skills. A must-have skill lives in `mustHave` instead. */
	/** Only user edits in this pane write the shared optimizer record. */
	const settingsEditedRef = useRef(false);
	const settingsBaseRef = useRef<StoredSettings | null>(loadedSettings);
	const markSettingsEdited = () => { settingsEditedRef.current = true; };
	const [chosen, setChosen] = useState<Set<string>>(() => new Set(loadedSettings ? loadedSettings.chosen : props.candidates));
	const [mustHave, setMustHave] = useState<Set<string>>(() => new Set(loadedSettings?.mustHave ?? []));
	const [filter, setFilter] = useState('');
	const [ownBudget, setOwnBudget] = useState(loadedSettings?.ownBudget ?? 4000);
	const [reserve, setReserve] = useState(loadedSettings?.reserve ?? 0);
	/** The imported career, active while Uma 1 has its outfit and parked otherwise. */
	const [career, setCareer] = useState<StoredCareer | null>(loadedSettings?.career ?? null);
	const activeCareerNow = useMemo(() => activeCareer(career, outfitNow), [career, outfitNow]);
	const budget = budgetFor(ownBudget, career, outfitNow);
	const changeBudget = (v: number | null) => {
		markSettingsEdited();
		const edit = budgetEdit(ownBudget, career, outfitNow, v ?? 0);
		setOwnBudget(edit.ownBudget);
		if (edit.career !== career) setCareer(edit.career ?? null);
	};
	const [objective, setObjective] = useState<ObjectiveKind>(loadedSettings?.objective ?? DEFAULT_OBJECTIVE);
	const [preset, setPreset] = useState<EffortPreset>(loadedSettings?.preset ?? 'standard');
	/** Timed presets stop on a clock, fixed-work presets on a race count. */
	const [effortMode, setEffortMode] = useState<EffortMode>(() => loadedSettings?.effortMode ?? loadEffortMode());
	const chooseMode = (m: EffortMode) => {
		markSettingsEdited();
		setEffortMode(m);
		saveEffortMode(m);
	};
	/** The toggle's choice applies to every preset but Until stopped. */
	const fixedWork = effortMode === 'count' && countPreset(preset);
	/** Custom effort: starting builds and a time limit in minutes (0 = none). */
	const [customStarts, setCustomStarts] = useState(loadedSettings?.customStarts ?? DEFAULT_CUSTOM.starts);
	const [customMinutes, setCustomMinutes] = useState(loadedSettings?.customMinutes ?? DEFAULT_CUSTOM.minutes);
	/** Fixed-work Custom: search races, null for the per-start default. */
	const [customRaces, setCustomRaces] = useState<number | null>(loadedSettings?.customRaces ?? null);
	const customNow = { starts: customStarts, minutes: customMinutes, races: customRaces ?? 0 };
	const [buildsShown, setBuildsShown] = useState(loadedSettings?.buildsShown ?? 5);
	const [worthRaces, setWorthRaces] = useState(() => loadedSettings?.worthRaces ?? loadWorthRaces());
	/** Set the worth count and remember it for this browser, like the work choice. */
	const chooseWorthRaces = (v: number) => {
		markSettingsEdited();
		setWorthRaces(v);
		saveWorthRaces(v);
	};
	const [advanced, setAdvanced] = useState<AdvancedSettings>(loadedSettings?.advanced ?? { ...NO_ADVANCED });
	const [ownSeed, setOwnSeed] = useState(props.seed);
	const seed = props.onSeedChange ? props.seed : ownSeed;
	const setSeed = props.onSeedChange ?? setOwnSeed;
	const [useBook, setUseBook] = useState(loadedSettings?.useBook ?? true);
	/** Wider search: spread-out starting builds and kicks that grow. */
	const [wideSearch, setWideSearch] = useState(loadedSettings?.wideSearch ?? false);
	const [running, setRunningState] = useState(false);
	const onRunningChange = props.onRunningChange;
	const setRunning = (v: boolean) => {
		setRunningState(v);
		onRunningChange?.(v);
	};
	const [progress, setProgress] = useState<LiveProgress | null>(null);
	const [runResult, setRunResult] = useState<RunSnapshot | null>(() => restoredRef.current);
	const [warnings, setWarnings] = useState<string[]>([]);
	// Engine job failures while the run is going. The full list joins the
	// warnings at the end, but a run whose engine cannot race may not end soon.
	const [liveJobErrors, setLiveJobErrors] = useState<{ count: number; error: string } | null>(null);
	const [message, setMessage] = useState<string | null>(null); // errors and hints share one line
	useEffect(() => {
		if (!message) return;
		return revealOnce(() => document.querySelector('.v2-opt-notice.error'));
	}, [message]);
	/** Exclusion list: the master switch and the ids put back by hand. */
	const [focusOn, setFocusOn] = useState(loadedSettings?.focusOn ?? true);
	const [included, setIncluded] = useState<Set<string>>(() => new Set(loadedSettings?.included ?? []));
	/** Bumped when the opening book changes, so its count re-reads. */
	const [bookTick, setBookTick] = useState(0);

	/** How an imported career narrows the pool: the skills that career could buy, and the
	 *  skills it cannot learn. A Hachimi dump reports its offer list, a snapshot rebuilds one. */
	const poolFilter = useMemo<Set<string> | null>(
		() => (activeCareerNow && activeCareerNow.offered.length ? new Set(activeCareerNow.offered) : null),
		[activeCareerNow],
	);
	const poolBlock = useMemo(() => new Set(activeCareerNow?.blocked ?? []), [activeCareerNow]);

	/** The caller's candidates plus whatever the user took back from the exclusions. */
	const withBack = useMemo(
		() => applyExclusions(props.candidates, excluded, focusOn, included),
		[props.candidates, excluded, focusOn, included],
	);
	/** The pool this pane offers. The career rule is applied here, not to the
	 *  selection, so a skill that career cannot buy cannot come back through
	 *  "Allow all" or a later re-derivation of the candidate list. */
	const candidates = useMemo(
		() => filterOptimizerPool(
			withBack.filter((id) => (!poolFilter || poolFilter.has(id)) && !poolBlock.has(id)),
			ownedByGroup,
		),
		[withBack, poolFilter, poolBlock, ownedByGroup],
	);
	const leftOut = excluded.length - (withBack.length - props.candidates.length);

	// ── run machinery ─────────────────────────────────────────────────────────
	const evRef = useRef<Evaluator | null>(null);
	const ctrlRef = useRef<SearchController | null>(null);
	const runningRef = useRef(false);
	const lastUiRef = useRef(0); // progress-throttle timestamp
	const heldUiRef = useRef<OptimizerProgress | null>(null); // newest event the throttle held back
	const flushUiRef = useRef<number | null>(null); // timer that shows it when the gap ends
	/** Recent (races, time) samples for the fixed-work wait estimate. */
	const rateRef = useRef<{ races: number; at: number }[]>([]);
	// False once unmounted. app-v2 keeps this pane mounted (hidden) in the other
	// modes, so a run carries on across a tab switch and the app's RUN button
	// stops it from any mode. Unmounting still happens when the app itself goes
	// away, so every post-await setState below is gated on this.
	const mountedRef = useRef(true);
	/** When the current run began, so a double click cannot start and stop it. */
	const runStartedAtRef = useRef(0);
	const runResultRef = useRef<RunSnapshot | null>(runResult);
	runResultRef.current = runResult;
	const pendingSaveRef = useRef<number | null>(null);
	const settingsMountedRef = useRef(false);
	const latestSettingsRef = useRef<StoredSettings | null>(null);

	// The branch session opens with the run (see the run setup below). A mount
	// prewarm would arm the 10 s idle close before a cold open finishes, so it
	// rarely survived; the in-run warm-up covers the case that matters.

	// If the pane unmounts mid-run, mark it unmounted, then hard-stop the
	// in-flight work:
	//  - dispose() only RESOLVES the running pool batch, which does NOT stop the
	//    search, so the orphaned runOptimizer would keep going.
	//  - ctrl.stop() winds the pipeline down, abort() REJECTS the running batch so
	//    the current ensure() throws and the run unwinds immediately.
	// The pool THIS run created is released in run()'s finally, on the local ev.
	useEffect(() => () => {
		mountedRef.current = false;
		props.onRunningChange?.(false);
		if (props.controlRef) props.controlRef.current = null;
		ctrlRef.current?.stop();
		evRef.current?.abort();
		evRef.current = null;
		if (pendingSaveRef.current != null) {
			window.clearTimeout(pendingSaveRef.current);
			pendingSaveRef.current = null;
		}
	}, []);

	/** Leaving during a run warns, unless the user turned that off. */
	const [leaveWarn, setLeaveWarnState] = useState(() => !isDismissed(LEAVE_PROMPT));
	const setLeaveWarn = (on: boolean) => {
		setLeaveWarnState(on);
		if (on) undismissPrompt(LEAVE_PROMPT);
		else dismissPrompt(LEAVE_PROMPT);
	};
	useEffect(() => subscribeDismissed(() => setLeaveWarnState(!isDismissed(LEAVE_PROMPT))), []);
	useEffect(() => {
		if (!running || !leaveWarn) return;
		const handler = (e: BeforeUnloadEvent) => {
			e.preventDefault();
			e.returnValue = '';
		};
		window.addEventListener('beforeunload', handler);
		return () => window.removeEventListener('beforeunload', handler);
	}, [running, leaveWarn]);

	// candidates arrives async (the skill table loads after mount): the first
	// non-empty list defaults to all allowed. A skill newly in the pool (put
	// back, or freed by a focus change) joins as allowed, and one leaving drops
	// out of both sets.
	const seededRef = useRef(loadedSettings != null);
	const pooledRef = useRef<Set<string>>(new Set(loadedSettings?.poolIds ?? []));
	/** Must-haves the current pool leaves out, restored when it brings them back. */
	const parkedMustRef = useRef<Set<string>>(new Set(loadedSettings?.parkedMust ?? []));
	// The same set for rendering: a parked must-have has no row in the pool, so the note under the
	// pool buttons is the only place it shows, and where it can be forgotten.
	const [parkedMust, setParkedMust] = useState<string[]>(loadedSettings?.parkedMust ?? []);
	const poolUndoRef = useRef<PoolUndoSnapshot | null>(null);
	const capturePool = (): PoolUndoSnapshot => ({
		chosen: [...chosen],
		mustHave: [...mustHave],
		parkedMust: [...parkedMust],
		pooled: [...pooledRef.current],
	});
	const restorePool = (snap: PoolUndoSnapshot) => {
		setChosen(new Set(snap.chosen));
		setMustHave(new Set(snap.mustHave));
		parkedMustRef.current = new Set(snap.parkedMust);
		setParkedMust([...snap.parkedMust]);
		pooledRef.current = new Set(snap.pooled);
	};
	useEffect(() => {
		// The app passes an empty list for a moment while it re-derives the pool
		// (a layout change does it). Remembering that empty list would make every
		// skill "new" on the next one and allow them all again, wiping the
		// user's choices, so an empty list is skipped.
		if (!candidates.length) return;
		const before = pooledRef.current;
		const now = new Set(candidates);
		pooledRef.current = now;
		if (!seededRef.current) {
			seededRef.current = true;
			setChosen(new Set(candidates));
			return;
		}
		// A must-have the new pool leaves out is parked, not forgotten: when a
		// later pool brings it back it is a must-have again. Dropped, it came
		// back as a plain allowed skill and the next run missed the constraint.
		const parked = parkedMustRef.current;
		for (const id of mustHave) if (!now.has(id)) parked.add(id);
		const back = [...parked].filter((id) => now.has(id));
		for (const id of back) parked.delete(id);
		// A returning must-have goes back to the must-have set only, or the
		// pool line counted it (and its SP) twice.
		const backSet = new Set(back);
		setChosen((prev) => {
			const next = new Set([...prev].filter((id) => now.has(id)));
			for (const id of candidates) if (!before.has(id) && !mustHave.has(id) && !backSet.has(id)) next.add(id);
			return next.size === prev.size && [...next].every((id) => prev.has(id)) ? prev : next;
		});
		setParkedMust((prev) => (prev.length === parked.size && prev.every((id) => parked.has(id)) ? prev : [...parked]));
		setMustHave((prev) => {
			const next = new Set([...prev].filter((id) => now.has(id)));
			for (const id of back) next.add(id);
			return next.size === prev.size && [...next].every((id) => prev.has(id)) ? prev : next;
		});
	}, [candidates, excluded]);

	const stateOf = (id: string): PoolState => (mustHave.has(id) ? 'must' : chosen.has(id) ? 'allow' : 'off');
	const setState = (id: string, s: PoolState) => {
		markSettingsEdited();
		setChosen((prev) => {
			const next = new Set(prev);
			if (s === 'allow') next.add(id); else next.delete(id);
			return next;
		});
		setMustHave((prev) => {
			const next = new Set(prev);
			if (s === 'must') next.add(id); else next.delete(id);
			return next;
		});
	};

	const filtered = useMemo(() => {
		const q = filter.trim().toLowerCase();
		if (!q) return candidates;
		return candidates.filter((id) => id.includes(q) || skillName(id).toLowerCase().includes(q));
	}, [candidates, filter]);

	/** The filtered pool, grouped by skill kind, cheapest first inside a group. */
	const grouped = useMemo(() => {
		const by = new Map<SkillKind, { id: string; cost: number }[]>();
		for (const id of filtered) {
			const k = kindOf(id);
			if (!by.has(k)) by.set(k, []);
			by.get(k)!.push({ id, cost: calculateSkillCost(id, hints, ownedByGroup, fastLearner) });
		}
		for (const list of by.values()) list.sort((a, b) => skillName(a.id).localeCompare(skillName(b.id)));
		return KIND_ORDER.filter((k) => by.has(k)).map((k) => ({ kind: k, skills: by.get(k)! }));
	}, [filtered, hints, ownedByGroup, fastLearner]);

	const costOfIds = (ids: Iterable<string>) => {
		let c = 0;
		for (const id of ids) c += calculateSkillCost(id, hints, ownedByGroup, fastLearner);
		return c;
	};
	const allowedCost = useMemo(() => costOfIds(chosen), [chosen, hints, ownedByGroup, fastLearner]);
	/** Pool skills with a hint level set. */
	const hintedInPool = useMemo(() => candidates.filter((id) => (hints.get(id) ?? 0) > 0).length, [candidates, hints]);
	const mustCost = useMemo(() => costOfIds(mustHave), [mustHave, hints, ownedByGroup, fastLearner]);
	const spendable = Math.max(0, (Number(budget) || 0) - (Number(reserve) || 0));
	/** This outfit's evolutions: buying the base races the evolved skill. */
	const evolve = useMemo(() => evolutionsFor(String((uma as any)?.outfitId ?? '')), [uma]);
	/** What the wide-career hint counts when no career is imported: the option
	 *  space the run will search, so Off choices change it. */
	const optionCount = useMemo(() => {
		const space = buildSpace({
			purchasable: [...chosen, ...mustHave], include: [...mustHave], ownedByGroup, fixedIds: [], hints, fastLearner, evolve,
			budget: Math.max(0, Math.min(MAX_SP_BUDGET, Math.floor(Number(budget) || 0)) - Math.max(0, Math.floor(Number(reserve) || 0))),
		});
		return space.error ? 0 : space.options.length;
	}, [chosen, mustHave, ownedByGroup, hints, fastLearner, budget, reserve, evolve]);

	const stop = () => {
		ctrlRef.current?.stop();
	};

	/** Everything a run's result depends on, to tell when shown results are out of date. */
	const setupKey = useMemo(() => JSON.stringify({
		uma: stripForcedSkillPositions(uma), courseId, conditions, mobPreset: mobPresetKey(mobPreset), fixedGate, budget, reserve, objective,
		hints: [...hints].filter(([, v]) => v > 0).sort(), owned: [...ownedByGroup].sort(),
		chosen: [...chosen].sort(), must: [...mustHave].sort(),
	}), [uma, courseId, conditions, mobPreset, fixedGate, budget, reserve, objective, hints, ownedByGroup, chosen, mustHave]);

	// ── opening book ──────────────────────────────────────────────────────────
	/** The book's key for the race as set up now (the run computes the same). */
	const bookKeyNow = (): string | null => course ? bookKey({
		courseId: String(courseId), distance: course.distance,
		strategy: String((uma as any)?.strategy ?? ''), mobPresetId: String((mobPreset as any)?.id ?? (mobPreset as any)?.name ?? 'default'),
		ground: conditions.ground,
	}) : null;
	const bk = bookKeyNow();
	const savedBuilds = useMemo(() => (bk ? bookCount(bk) : 0), [bk, bookTick]);
	/** Saved builds a run could start from now: the run drops those the pool
	 *  or the budget no longer allows. */
	const usableBuilds = useMemo(() => {
		if (!bk || !savedBuilds) return 0;
		const must = [...mustHave];
		const space = buildSpace({
			purchasable: [...chosen, ...must], include: must, ownedByGroup, fixedIds: [], hints, fastLearner, evolve,
			budget: Math.max(0, Math.min(MAX_SP_BUDGET, Math.floor(Number(budget) || 0)) - Math.floor(Number(reserve) || 0)),
		});
		return space.error ? 0 : selectStarts(space, bk).length;
	}, [bk, bookTick, savedBuilds, chosen, mustHave, ownedByGroup, hints, fastLearner, budget, reserve, evolve]);

	// ── career import ─────────────────────────────────────────────────────────
	const clearCareer = () => {
		const previousCareer = career;
		poolUndoRef.current = capturePool();
		markSettingsEdited();
		setCareer(null);
		props.onClearCareer?.(previousCareer);
	};
	/** Of the skills the app would offer, how many that career cannot learn. */
	const blockedOut = useMemo(
		() => withBack.filter((id) => poolBlock.has(id)).length,
		[withBack, poolBlock],
	);

	const importCareer = async () => {
		if (runningRef.current) return;
		const imp = await pickCareerDump((why) => setMessage(why));
		if (!imp) return;
		setMessage(null);
		applyCareerCourse(imp, props.course);
		const stored = storedCareerFromImport(imp, outfitNow, knownSkills);
		const previousCareer = career;
		poolUndoRef.current = capturePool();
		markSettingsEdited();
		setCareer(stored);
		props.onImportCareer?.(imp, stored, previousCareer); // outfit, stats, aptitudes, learned skills, hint levels
	};

	const settingsNow = (): StoredSettings => ({
		chosen: [...chosen],
		mustHave: [...mustHave],
		parkedMust: [...parkedMust],
		poolIds: [...candidates],
		ownBudget,
		reserve,
		objective,
		preset,
		effortMode,
		customStarts,
		customMinutes,
		customRaces,
		buildsShown,
		worthRaces,
		advanced,
		useBook,
		wideSearch,
		focusOn,
		included: [...included],
		career,
	});
	latestSettingsRef.current = settingsNow();
	if (!settingsEditedRef.current) settingsBaseRef.current = latestSettingsRef.current;

	const persistNow = (snapshot: RunSnapshot | null) => {
		if (pendingSaveRef.current != null) {
			window.clearTimeout(pendingSaveRef.current);
			pendingSaveRef.current = null;
		}
		const settings = latestSettingsRef.current;
		if (!settings) return;
		if (saveOptimizerRecord(settings, snapshot, undefined, settingsBaseRef.current)) {
			settingsBaseRef.current = settings;
			settingsEditedRef.current = false;
		}
	};

	useEffect(() => {
		if (!settingsMountedRef.current) {
			settingsMountedRef.current = true;
			return;
		}
		if (!settingsEditedRef.current) return;
		if (pendingSaveRef.current != null) window.clearTimeout(pendingSaveRef.current);
		pendingSaveRef.current = window.setTimeout(() => {
			pendingSaveRef.current = null;
			persistNow(runResultRef.current);
		}, 400);
	}, [
		chosen, mustHave, parkedMust, candidates, ownBudget, reserve, objective, preset, effortMode,
		customStarts, customMinutes, customRaces, buildsShown, worthRaces, advanced, useBook, wideSearch,
		focusOn, included, career,
	]);

	/** The user's settings for applyTuning. Blank advanced fields keep the preset. */
	const tuningNow = (): SearchTuning => ({
		buildsShown, contribSeeds: worthRaces,
		deltaMinL: advanced.deltaMinL ?? undefined,
		verifySeeds: advanced.verifySeeds ?? undefined,
		kicksPerStart: advanced.kicksPerStart ?? undefined,
		kickGrowAfter: advanced.kickGrowAfter ?? undefined,
		spreadMinDiff: advanced.spreadMinDiff ?? undefined,
		spreadNoise: advanced.spreadNoise ?? undefined,
	});

	const prepareSpace = () => {
		const reserveUse = Math.max(0, Math.floor(Number(reserve) || 0));
		const budgetCap = Math.max(0, Math.min(MAX_SP_BUDGET, Math.floor(Number(budget) || 0)));
		const budgetUse = Math.max(0, budgetCap - reserveUse);
		const runMust = [...mustHave];
		// Must-haves are always in and reserved once, so never in a selection.
		const space: BuildSpace = buildSpace({
			purchasable: [...chosen, ...runMust], include: runMust, ownedByGroup, fixedIds: [], hints, fastLearner, budget: budgetUse, evolve,
		});
		return { reserveUse, budgetCap, budgetUse, runMust, space };
	};

	const preflightMessage = (): string | null => {
		if (!skillData || !workerFactory) return 'Sim engine still loading.';
		const { reserveUse, budgetCap, budgetUse, runMust, space } = prepareSpace();
		if (reserveUse > 0 && reserveUse >= budgetCap) {
			return `Reserve (${reserveUse.toLocaleString()} SP) covers the whole budget (${budgetCap.toLocaleString()} SP).`;
		}
		// Before space.error, which reports the same overrun with reserve subtracted.
		if (space.forcedCost > budgetUse) {
			return reserveUse
				? `Must-haves cost ${space.forcedCost} SP, over the ${budgetUse} SP left.`
				: `Must-haves cost ${space.forcedCost} SP, over the ${budgetUse} SP budget.`;
		}
		if (space.error) return space.error;
		if (space.options.length === 0 && !runMust.length) {
			return 'No skill in the pool can be bought.';
		}
		if (!runMust.length && space.options.every((o) => o.cost > budgetUse)) {
			const cheapest = Math.min(...space.options.map((o) => o.cost));
			return `Cheapest skill costs ${cheapest.toLocaleString()} SP, over the ${budgetUse.toLocaleString()} SP to spend.`;
		}
		if (!course) return 'Course data unavailable.';
		return null;
	};

	const preflight = (): string | null => {
		const msg = preflightMessage();
		if (msg) {
			setMessage(msg);
			revealOnce(() => document.querySelector('.v2-opt-notice.error'));
		}
		return msg;
	};

	const run = async (seedOverride?: number) => {
		if (runningRef.current || !skillData || !workerFactory) return;
		const pre = preflightMessage();
		if (pre) {
			setMessage(pre);
			return;
		}
		runningRef.current = true;
		runStartedAtRef.current = Date.now();
		setRunning(true);
		setMessage(null);
		setProgress(null);
		setWarnings([]);
		setLiveJobErrors(null);
		rateRef.current = [];
		// A previous run's pool must not linger (dispose before each new run).
		evRef.current?.dispose();
		evRef.current = null;

		const { reserveUse, runMust, space } = prepareSpace();
		const runLeftOut = leftOut;
		const runHints = new Map(hints);
		const runOwned = new Map(ownedByGroup);
		const runFastLearner = fastLearner;
		const seedUse = Math.floor(Number(seedOverride ?? seed) || 0);
		const setupKeyRun = setupKey;
		const umaRun = uma;
		setWarnings(space.warnings);
		// Counted only past the checks above, so a run that stops at once with a message is not one.
		track('optimizer-run');

		// UmaState → HorseState, the exact chart-run conversion (app-v2).
		const w: any = convertUmaStateForWorker(uma);
		const baseHorse = new HorseState({
			...w,
			starCount: (uma as any).starCount,
			uniqueLv: (uma as any).uniqueLv,
		})
			.set('skills', fromJS(w.skills))
			.set('forcedSkillPositions', ImmMap(w.forcedSkillPositions || {}));

		const ctrl = createController();
		ctrlRef.current = ctrl;
		// Hoisted so the finally disposes THIS run's pool, not evRef.current: an
		// unmount nulls evRef.current, so disposing through the ref would strand
		// whatever pool the (possibly orphaned) run still ends up creating.
		let ev: Evaluator | null = null;
		try {
			const courseIds = await loadGlobalsimCourseIds();
			if (!courseIds) {
				throw new Error(
					"Course data didn't load. Reload the page.",
				);
			}
			const conds: ChartRaceConditions = {
				courseId,
				distance: course.distance,
				ground: conditions.ground as ChartRaceConditions['ground'],
				weather: conditions.weather as ChartRaceConditions['weather'],
				season: conditions.season as ChartRaceConditions['season'],
				time: conditions.time as ChartRaceConditions['time'],
				grade: Grade.G1,
				knownSkillIds: new Set(Object.keys(skillData as Record<string, unknown>)),
				skillData: skillData as Record<string, unknown>,
				courseIds,
				mobPreset,
				// The user's fixed gate (undefined = auto-paired per seed), the same
				// wiring the compare and chart runs use in app-v2.
				fixedGate,
			};
			// One scenario: the race the user set up.
			const scenarios: ScenarioSpec[] = [{ id: 'main', label: 'Current setup', conds, mobPreset }];
			const branchCores = Math.max(1, Math.floor((typeof navigator !== 'undefined' && navigator.hardwareConcurrency) || 8));
			const effort = applyTuning(effortConfig(preset, customNow, effortMode), tuningNow());
			// Opening book: seed the search from prior strong builds for this race
			// (re-filtered to today's roster).
			const key = bookKeyNow()!;
			// Saved builds change after every run, so a fixed-work run, which must
			// repeat, never starts from them.
			const bookStarts = useBook && !isCountEffort(effort) ? selectStarts(space, key) : [];
			// GPU-2 pairs restarts on the device and GPU-3 races Stage G there. Both
			// flags are off, and the app passes no gpuFactory here, so an Optimizer
			// run is CPU-only either way.
			const deviceFactory = (PAIR_RESTARTS_ON_DEVICE || STAGE_G_ON_DEVICE) && props.gpuBranchFactory
				? props.gpuBranchFactory : undefined;
			const branchFactory = PAIR_RESTARTS_ON_DEVICE && deviceFactory
				&& branchCanPair(effort, bookStarts.length) ? deviceFactory : undefined;
			ev = createEvaluator({
				workerFactory, cpuFactory: props.cpuFactory, gpuFactory: props.gpuFactory,
				// The branch restart runs during the search, so its pool keeps one
				// thread free for its host. A Stage G only device needs none.
				...(deviceFactory
					? { gpuBranchFactory: deviceFactory, gpuBranchThreads: 1, ...(branchFactory ? { threads: plannedBranchThreads(resolveThreadCount(), branchCores) } : {}) }
					: {}),
				space, baseHorse, scenarios, baseSeed: seedUse, skillData,
				// Every optimizer race runs paired: the search is a chain of paired
				// comparisons, and paired draws cut σΔ(ℓ) about 10×.
				paired: true,
				// Count mode's decisions must not read a batch that a failed job
				// left short: every race the search asked for comes back first. A timed run
				// priced in races makes the same decisions once it converts.
				completeBatches: isCountEffort(effort) || timeAsRacesRequested(effort),
				// The Q3 fork is on exactly for a count effort.
				effort,
			});
			evRef.current = ev;
			// Open the branch session now. Its engine start takes about half a minute,
			// which the screening stages can cover instead of the climb.
			if (branchFactory) {
				void ev.ensureBackground?.([{ ns: NS_SEARCH, scenarioIdx: 0, build: { id: simIdentity(space, []), selection: [] }, positions: [0] }]).catch(() => { /* the run stays on the CPU lanes */ });
			}

			// gainVsCurrent pairs every build against the user's ACTUAL build. That
			// build is the base build: learned skills ride on baseHorse and
			// must-have skills join fixedIds, so an empty selection is the
			// reference (a must-have id in `selection` would double-charge it).
			let current: BuildRefLite | undefined;
			if (objective === 'gainVsCurrent') {
				current = { id: simIdentity(space, []), selection: [] };
			}

			const seenJobErrors = new Map<string, number>();
			let latestJobError = '';
			const res = await runOptimizer(
				ev,
				{
					space, scenarioIdx: 0, objective, aggregation: 'mean',
					bookStarts, current,
					effort: {
						...effort,
						// With a device branch the restarts pair up.
						...(branchFactory ? { concurrentRestarts: true } : {}),
						// GPU-3: Stage G splits with the device pool when one exists.
						stageGOnDevice: STAGE_G_ON_DEVICE && deviceFactory != null,
					},
					wideSearch, wideSearchSeed: seedUse, runSeed: seedUse,
				},
				ctrl,
				(p) => {
					// A mid-run unmount can still emit before the abort unwinds the run.
					if (!mountedRef.current) return;
					// Stage events fire often: cap state updates at about 10/s. The
					// newest event held back is shown when the gap ends, so a long
					// quiet stretch never leaves an older one on screen (the terminal
					// 'done' event always passes straight through).
					const show = (q: OptimizerProgress) => {
						lastUiRef.current = Date.now();
						// Fixed-work wait: the rate spans a long window, so a short
						// stalled stretch does not collapse it.
						const samples = rateRef.current;
						pushRateSample(samples, { races: q.racesRun, at: lastUiRef.current });
						setProgress({ ...q, receivedAt: lastUiRef.current, raceRate: raceRateOf(samples) ?? undefined });
						// Fork fallbacks re-race their seeds the ordinary way, so nothing
						// is lost and they are no alarm. The log is keyed by message in
						// first-seen order, so the latest failure is the message whose
						// count grew most since the last update.
						let count = 0;
						let grew = 0;
						for (const f of ev?.jobErrorLog() ?? []) {
							if (f.error.startsWith('fork fallback:')) continue;
							count += f.count;
							const delta = f.count - (seenJobErrors.get(f.error) ?? 0);
							if (delta > grew) { grew = delta; latestJobError = f.error; }
							seenJobErrors.set(f.error, f.count);
						}
						setLiveJobErrors(count ? { count, error: latestJobError } : null);
					};
					const wait = 100 - (Date.now() - lastUiRef.current);
					if (p.stage === 'done' || wait <= 0) {
						if (flushUiRef.current != null) window.clearTimeout(flushUiRef.current);
						flushUiRef.current = null;
						show(p);
						return;
					}
					heldUiRef.current = p;
					if (flushUiRef.current == null) {
						flushUiRef.current = window.setTimeout(() => {
							flushUiRef.current = null;
							const q = heldUiRef.current;
							heldUiRef.current = null;
							if (q && mountedRef.current && runningRef.current) show(q);
						}, wait);
					}
				},
			);
			if (!mountedRef.current) return;
			console.log('[optimizer]', res);
			const snapshot: RunSnapshot = {
				result: res, objective, leftOut: runLeftOut, reserve: reserveUse, mustHave: runMust, hints: runHints, fastLearner: runFastLearner, owned: runOwned,
				setupKey: setupKeyRun, uma: umaRun,
				// What produced this result, read back from the run itself.
				mode: res.run?.mode ?? (fixedWork ? 'count' : 'timed'), preset: effort.preset, seed: seedUse,
				ranAt: Date.now(),
			};
			restoredRef.current = null;
			runResultRef.current = snapshot;
			setRunResult(snapshot);
			persistNow(snapshot);
			setProgress(null);
			if (useBook) {
				saveBook(key, res.shortlist.slice(0, 5).map(r => ({
					selection: [...r.build.selection], value: r.obj.mean, savedAt: Date.now(),
					mode: res.run?.mode ?? (fixedWork ? 'count' : 'timed'), preset: effort.preset, seed: seedUse,
				})));
				setBookTick((t) => t + 1);
			}
		} catch (e) {
			// A mid-run unmount routes the abort rejection here: never setState
			// once the component is gone. The finally still releases the pool.
			if (mountedRef.current) setMessage(e instanceof Error ? e.message : String(e));
		} finally {
			// Engine job failures the search worked around: never silent.
			const jobErrors = ev?.jobErrorLog() ?? [];
			if (jobErrors.length && mountedRef.current) {
				setWarnings((prev) => [...prev, ...jobErrors.map(({ error, count }) =>
					`Engine job failed ${count}× (seeds retried, then dropped after 3 failures): ${error}`)]);
			}
			ev?.dispose();
			if (evRef.current === ev) evRef.current = null;
			if (flushUiRef.current != null) window.clearTimeout(flushUiRef.current);
			flushUiRef.current = null;
			heldUiRef.current = null;
			ctrlRef.current = null;
			runningRef.current = false;
			if (mountedRef.current) setRunning(false);
		}
	};
	// The app's RUN button reaches the latest run and stop through this ref.
	if (props.controlRef) props.controlRef.current = {
		run: (s) => { void run(s); },
		stop,
		preflight,
		restoreCareer: (next) => {
			markSettingsEdited();
			setCareer(next);
			const pool = poolUndoRef.current;
			if (pool) {
				poolUndoRef.current = null;
				restorePool(pool);
			}
		},
	};

	// ── guards ────────────────────────────────────────────────────────────────
	if (!skillData || !workerFactory) {
		return (
			<div class="v2-optimizer">
				<div class="v2-opt-card v2-opt-empty">
					<div class="v2-results-placeholder">
						<Wand2 size={40} />
						<h2>Skill optimizer</h2>
						<p>Loading the race engine…</p>
					</div>
					{message && <div class="v2-opt-notice error" role="alert">{message}</div>}
				</div>
			</div>
		);
	}
	const exclusionList = (
		<PoolExclusionList
			excluded={excluded} included={included}
			summary={(n) => `${n} skill${n === 1 ? '' : 's'} left out of the pool`}
			onToggle={(id) => {
				markSettingsEdited();
				setIncluded((prev) => {
					const next = new Set(prev);
					if (next.has(id)) next.delete(id); else next.add(id);
					return next;
				});
			}}
			focusOn={focusOn} onFocusChange={(v) => { markSettingsEdited(); setFocusOn(v); }} disabled={running}
		/>
	);

	const cfgNow = effortConfig(preset, customNow, effortMode);
	// A timed Quick, Standard or Thorough run switches to its fixed-work schedule
	// once it has measured its speed, and checks on that schedule's races.
	const verifyCfg = timeAsRacesRequested(cfgNow) ? effortConfig(preset, customNow, 'count') : cfgNow;
	const verifyN = advanced.verifySeeds ?? verifyCfg.gSeedsMin;
	const verifyCap = advanced.verifySeeds != null ? Math.min(SEED_LIST_SIZE, 4 * advanced.verifySeeds) : verifyCfg.gSeedsCap;
	// An imported career reports the skills its skill screen offered, and the hint
	// names that count. Without one, the run's option space is the pool in play.
	const wideHint = wideCareerHint(preset, activeCareerNow ? activeCareerNow.offered.length : optionCount, !!activeCareerNow);
	const fieldName = mobPreset?.name ? (/field$/i.test(mobPreset.name) ? mobPreset.name : `${mobPreset.name} field`) : `${mobPreset.runners.length + 1}-uma field`;
	const setAdv = (k: keyof AdvancedSettings) => (v: number | null) => {
		markSettingsEdited();
		setAdvanced((a) => ({ ...a, [k]: v }));
	};
	const advancedChanged = Object.values(advanced).some((v) => v != null);
	const L = TUNING_LIMITS;

	return (
		<EvolveContext.Provider value={evolve}>
		<div class="v2-optimizer">
			<div class="v2-opt-top">
				<UmaBrief uma={uma} onEdit={() => props.onEditUma?.()} />
				<div class="v2-opt-import">
					<Button size="sm" variant="secondary" icon={<Upload size={14} />} disabled={running} onClick={importCareer}
						title="Load a umadump career: uma, SP, hints and skill pool">
						Import career
					</Button>
					<HelpTip ariaLabel="How to get a career file">
						<h4>Get your career file</h4>
						<ol>
							<li>
								Download <a href="https://github.com/Werseter/umadump/releases/latest" target="_blank" rel="noopener noreferrer">umadump</a>, run <code>umadump-gui.exe</code> and click Start.
							</li>
							<li>Open your career in the game while umadump is running.</li>
							<li>In umadump, click Open output folder to see where the files are.</li>
							<li>
								Click Import career here and pick the newest file in <code>career_data</code>, then your career's folder, then <code>turns</code>.
							</li>
						</ol>
						<p class="v2-help-tip-note">This fills in your uma, SP, skill hints and skill pool.</p>
					</HelpTip>
					<Switch
						checked={fastLearner}
						disabled={running}
						onChange={(v) => props.onFastLearnerChange?.(v)}
						label="Fast Learner"
						title="Skills cost 10% less"
						className="v2-opt-fl"
					/>
				</div>
			</div>
			{activeCareerNow && (
				<div class="v2-opt-career v2-opt-career-top">
					<div class="v2-opt-career-row">
						<span>{careerSummaryText(activeCareerNow.summary).replace(/(?:^| · )Fast Learner(?= ·|$)/, '')}</span>
						<Button size="sm" variant="ghost" disabled={running}
							title="Clear pool limits, SP budget and hints. Uma 1 stays."
							onClick={clearCareer}>Clear career</Button>
						{activeCareerNow.note && <span class="v2-opt-muted"> · {activeCareerNow.note}</span>}
					</div>
					{poolFilter && <span class="v2-opt-muted">Pool: {activeCareerNow.format === 'snapshot' ? "what that career could buy" : 'what that career offered'}.</span>}
					{blockedOut > 0 && <span class="v2-opt-muted"> · {blockedOut} skill{blockedOut === 1 ? '' : 's'} it can't learn left out.</span>}
					{activeCareerNow.warnings.length > 0 && (
						<details class="v2-opt-inline-details">
							<summary>{activeCareerNow.warnings.length} import note{activeCareerNow.warnings.length > 1 ? 's' : ''}</summary>
							<ul>{activeCareerNow.warnings.map((w) => <li>{w}</li>)}</ul>
						</details>
					)}
					{props.onRenderCareerFix?.(activeCareerNow, (next) => { markSettingsEdited(); setCareer(next); })}
				</div>
			)}
			{props.buildInUma1 && (
				<div class="v2-opt-notice" role="status">
					Uma 1 has the opened build. The optimizer still uses your uma from before it.
				</div>
			)}
			{/* ── Setup ── */}
			<section class="v2-opt-card v2-opt-setup">
				<header class="v2-opt-card-header">
					<h2>Skill optimizer</h2>
					<span class="v2-opt-subtitle">Finds the best skills for your SP against the {fieldName}.</span>
				</header>
				<div class="v2-opt-fields">
					<NumberInput label="SP budget" value={budget} min={0} max={MAX_SP_BUDGET} step={50} suffix="SP" disabled={running}
						onChange={changeBudget} />
					<NumberInput label="Keep in reserve" value={reserve} min={0} step={50} suffix="SP" disabled={running}
						helperText="Not spent by any build"
						onChange={(v) => { markSettingsEdited(); setReserve(v ?? 0); }} />
					<div class="v2-input-field">
						<label class="v2-input-label">Running style</label>
						<CustomSelect value={String(uma.strategy)} disabled={running}
							options={Object.entries(STRATEGY_LABELS).map(([v, l]) => ({ value: v, label: l as string }))}
							onChange={(v) => props.onStrategyChange?.(String(v))} ariaLabel="Running style" />
					</div>
					<div class="v2-input-field">
						<label class="v2-input-label">Goal</label>
						<CustomSelect value={objective} disabled={running}
							options={GOALS.map((g) => ({ value: g.id, label: g.label }))}
							onChange={(v) => { markSettingsEdited(); setObjective(v as ObjectiveKind); }} ariaLabel="Goal" />
					</div>
					<NumberInput label="Builds shown" value={buildsShown} min={L.buildsShown.min} max={L.buildsShown.max} step={1} disabled={running}
						helperText="Best builds checked and listed"
						onChange={(v) => { markSettingsEdited(); setBuildsShown(v ?? 5); }} />
					<div class="v2-opt-worth-group">
						<NumberInput label="Races per skill" value={worthRaces} min={L.contribSeeds.min} max={L.contribSeeds.max} step={100} disabled={running}
							helperText={`Worth is accurate to about ±${fmtN(WORTH_SPREAD_L / Math.sqrt(Math.max(1, worthRaces)), 2)} L`}
							onChange={(v) => chooseWorthRaces(v ?? DEFAULT_WORTH_RACES)} />
						<div class="v2-input-field v2-opt-worth-picks">
							<span class="v2-input-label">Quick picks</span>
							<SegmentedControl<number> value={worthRaces} size="sm" ariaLabel="Races per skill quick picks"
								options={WORTH_PICKS.map((p) => ({ ...p, disabled: running }))}
								onChange={chooseWorthRaces} />
						</div>
					</div>
				</div>

				<div class="v2-opt-effort">
					<div class="v2-input-field">
						<label class="v2-input-label">Effort</label>
						<SegmentedControl<EffortPreset> value={preset} size="sm" ariaLabel="Effort"
							options={PRESETS.map((p) => ({ ...p, disabled: running }))}
							onChange={(v) => { markSettingsEdited(); setPreset(v); }} />
						<div class="v2-input-helper">{effortHint(preset, customStarts, customMinutes, effortMode, customRaces)} Checking the results comes after.</div>
						{wideHint && <div class="v2-input-helper">{wideHint}</div>}
					</div>
					{countPreset(preset) && (
						<div class="v2-input-field">
							<label class="v2-input-label">Work limit</label>
							<SegmentedControl<EffortMode> value={effortMode} size="sm" ariaLabel="Work limit"
								options={[
									{ value: 'timed', label: 'Timed', disabled: running, title: 'The search stops when the time is up' },
									{ value: 'count', label: 'Fixed work', disabled: running, title: 'The search runs a fixed number of races, so the same run repeats' },
								]}
								onChange={chooseMode} />
							<div class="v2-input-helper">
								{effortMode === 'count' ? 'Same races on any PC, but the time varies' : 'The search stops when the time is up'}
							</div>
						</div>
					)}
					{preset === 'custom' && (
						<Fragment>
							<NumberInput label="Starting builds" value={customStarts} min={1} max={CUSTOM_STARTS_MAX} step={1} disabled={running}
								onChange={(v) => { markSettingsEdited(); setCustomStarts(v ?? 1); }} />
							{effortMode === 'count'
								? <NumberInput label="Search races" value={customRaces} allowEmpty min={CUSTOM_RACES_MIN} step={10_000} disabled={running}
									placeholder={String(customRaceBudget({ ...customNow, races: 0 }))}
									helperText={`Empty gives ${CUSTOM_RACES_PER_START.toLocaleString('en-US')} per starting build`}
									onChange={(v) => { markSettingsEdited(); setCustomRaces(v); }} />
								: <NumberInput label="Time limit" value={customMinutes} min={0} step={5} suffix="min" disabled={running}
									helperText="0 means no limit"
									onChange={(v) => { markSettingsEdited(); setCustomMinutes(v ?? 0); }} />}
						</Fragment>
					)}
				</div>

				<div class="v2-opt-switches">
					<Switch checked={wideSearch} disabled={running} onChange={(v) => { markSettingsEdited(); setWideSearch(v); }}
						label={<span title="Spread the starting builds further apart. Give the run more time.">Wider search</span>} />
					<Switch checked={useBook} disabled={running} onChange={(v) => { markSettingsEdited(); setUseBook(v); }}
						label={<span title="Start from past builds for this race, then add this run's. Fixed work only adds.">Use past builds{usableBuilds ? ` (${usableBuilds})` : ''}</span>} />
				</div>

				<details class="v2-opt-advanced">
					<summary>Advanced settings{advancedChanged ? ' · changed' : ''}</summary>
					<div class="v2-opt-fields">
						<NumberInput label="Smallest gain" value={advanced.deltaMinL} allowEmpty precision={3}
							min={L.deltaMinL.min} max={L.deltaMinL.max} step={0.01} suffix="L" placeholder={String(cfgNow.deltaMinL)} disabled={running}
							helperText="Ignores smaller gains. Lower finds more but needs more races"
							onChange={setAdv('deltaMinL')} />
						<NumberInput label="Checking races" value={advanced.verifySeeds} allowEmpty
							min={L.verifySeeds.min} max={L.verifySeeds.max} step={500} placeholder={String(verifyCfg.gSeedsMin)} disabled={running}
							helperText={verifyCap > verifyN
								? `Per build. Grows up to ${verifyCap.toLocaleString()} while the top two stay tied`
								: 'Per build'}
							onChange={setAdv('verifySeeds')} />
						<NumberInput label="Shake-ups per start" value={advanced.kicksPerStart} allowEmpty
							min={L.kicksPerStart.min} max={L.kicksPerStart.max} step={1}
							placeholder={String(Number.isFinite(cfgNow.kicks) ? cfgNow.kicks : KICKS_PER_VISIT)} disabled={running}
							helperText="Random swaps to get unstuck"
							onChange={setAdv('kicksPerStart')} />
						<NumberInput label="Grow shake-ups after" value={advanced.kickGrowAfter} allowEmpty
							min={L.kickGrowAfter.min} max={L.kickGrowAfter.max} step={1} suffix="fails" placeholder={String(KICK_GROW_AFTER)}
							disabled={running || !wideSearch} helperText="Wider search only"
							onChange={setAdv('kickGrowAfter')} />
						<NumberInput label="Start spread" value={advanced.spreadMinDiff} allowEmpty
							min={L.spreadMinDiff.min} max={L.spreadMinDiff.max} step={1} suffix="skills" placeholder={String(SPREAD_MIN_DIFF_PICKS)}
							disabled={running || !wideSearch} helperText="Wider search only: how different starts must be"
							onChange={setAdv('spreadMinDiff')} />
						<NumberInput label="Shuffle strength" value={advanced.spreadNoise} allowEmpty precision={2}
							min={L.spreadNoise.min} max={L.spreadNoise.max} step={0.25} placeholder={String(SPREAD_NOISE)}
							disabled={running || !wideSearch} helperText="Wider search only: how random the starts are"
							onChange={setAdv('spreadNoise')} />
						<NumberInput label="Seed" value={seed} step={1} disabled={running} className="v2-opt-seed"
							helperText={Number.isFinite(cfgNow.timeBudgetMs)
								// The search shares its time limit out by the clock, so a
								// timed run moves with machine speed and load.
								? 'Repeats a run only without a time limit'
								: 'The same seed and settings repeat a run'}
							suffix={
								<button type="button" class="v2-opt-seed-dice" disabled={running} title="New random seed" aria-label="New random seed"
									onClick={() => setSeed(Math.floor(Math.random() * 0xffffffff))}>
									<Dice5 size={16} />
								</button>
							}
							onChange={(v) => setSeed(v ?? 0)} />
						<div class="v2-input-field">
							<label class="v2-input-label">Past builds</label>
							<div class="v2-opt-inline v2-opt-input-row">
								<span class="v2-opt-muted">{savedBuilds} saved{usableBuilds < savedBuilds ? `, ${usableBuilds} usable with this pool and budget` : ''}</span>
								<Button size="sm" variant="ghost" disabled={running || !savedBuilds || !bk} icon={<Trash2 size={14} />}
									onClick={() => { if (bk) { clearBook(bk); setBookTick((t) => t + 1); } }}>Forget</Button>
							</div>
							<div class="v2-input-helper">For this race. Timed runs start from them when "Use past builds" is on</div>
						</div>
					</div>
					{advancedChanged && (
						<Button size="sm" variant="ghost" icon={<RotateCcw size={14} />} disabled={running}
							onClick={() => { markSettingsEdited(); setAdvanced(NO_ADVANCED); }}>Reset to preset</Button>
					)}
				</details>
			</section>

			{/* ── Skill pool ── */}
			<section class="v2-opt-card v2-opt-pool">
				<header class="v2-opt-card-header">
					<h3>Skill pool</h3>
					<span class="v2-opt-subtitle">
						{chosen.size} allowed · {mustHave.size} must have{hintedInPool ? ` · ${hintedInPool} hinted` : ''}{fastLearner ? ' · Fast Learner 10% off' : ''} · {allowedCost.toLocaleString()} SP for all allowed
						{mustHave.size ? ` · must-haves cost ${mustCost.toLocaleString()} SP` : ''} · {spendable.toLocaleString()} SP to spend
					</span>
				</header>
				{mustCost > spendable && (
					<div class="v2-opt-notice warn">Must-haves cost more than the SP left after the reserve.</div>
				)}
				<div class="v2-opt-toolbar">
					<Input value={filter} placeholder="Filter skills…" iconLeft={<Search size={14} />} disabled={running}
						className="v2-opt-filter" onInput={setFilter} />
					<Button size="sm" variant="ghost" disabled={running}
						onClick={() => { markSettingsEdited(); setChosen((prev) => new Set([...prev, ...filtered.filter((id) => !mustHave.has(id))])); }}>Allow all</Button>
					<Button size="sm" variant="ghost" disabled={running}
						onClick={() => {
							markSettingsEdited();
							const shown = new Set(filtered);
							setChosen((prev) => new Set([...prev].filter((id) => !shown.has(id))));
							setMustHave((prev) => new Set([...prev].filter((id) => !shown.has(id))));
						}}>None</Button>
					{props.onResetHints && hintedInPool > 0 && (
						<Button size="sm" variant="ghost" disabled={running} title="Clear every hint level, here and in Skill mode"
							onClick={props.onResetHints}>Clear hints</Button>
					)}
				</div>
				{parkedMust.length > 0 && (
					<div class="v2-opt-muted" style={{ fontSize: 12, margin: '4px 0', display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
						<span>
							Must-have{parkedMust.length > 1 ? 's' : ''} not in this pool: {parkedMust.map(skillName).join(', ')}.
							{' '}{parkedMust.length > 1 ? 'They return' : 'It returns'} if a later pool has {parkedMust.length > 1 ? 'them' : 'it'}.
						</span>
						<Button size="sm" variant="ghost" disabled={running}
							onClick={() => { markSettingsEdited(); parkedMustRef.current.clear(); setParkedMust([]); }}>Forget</Button>
					</div>
				)}
				{candidates.length === 0 ? (
					<div class="v2-opt-muted">No skills to optimize for this uma and course.</div>
				) : (
					<div class="v2-opt-pool-list">
						{grouped.map(({ kind, skills }) => (
							<div class="v2-opt-pool-group" key={kind}>
								<div class="v2-opt-pool-group-title">{KIND_LABEL[kind]} · {skills.length}</div>
								{skills.map(({ id, cost }) => {
									const st = stateOf(id);
									return (
										<div class={`v2-opt-skill ${st}`} key={id}>
											<SkillImg id={id} />
											<span class="v2-opt-skill-name" title={boughtName(evolve, id)}>{boughtName(evolve, id)}</span>
											<HintCost id={id} cost={cost} hint={hints.get(id) ?? 0} disabled={running} fastLearner={fastLearner}
												onChange={props.onHintChange && ((lv) => props.onHintChange!(id, lv))} />
											<SegmentedControl<PoolState> value={st} size="sm" ariaLabel={`${skillName(id)}: off, allow or must have`}
												options={POOL_OPTIONS(running)} onChange={(s) => setState(id, s)} />
										</div>
									);
								})}
							</div>
						))}
					</div>
				)}
				{exclusionList}
				{warnings.length > 0 && (
					<details class="v2-opt-inline-details">
						<summary>{warnings.length} warning{warnings.length > 1 ? 's' : ''}</summary>
						<ul>{warnings.map((wmsg) => <li>{wmsg}</li>)}</ul>
					</details>
				)}
			</section>

			{message && <div class="v2-opt-notice error" role="alert">{message}</div>}

			{/* ── Live progress ── */}
			{running && (
				<section class="v2-opt-card v2-opt-progress">
					{progress ? <ProgressView progress={progress} objective={objective} untilStopped={preset === 'untilStopped'}
						limitMs={cfgNow.timeBudgetMs} />
						: <div class="v2-opt-muted">Starting the engine…</div>}
					{liveJobErrors && (
						<div class="v2-opt-notice error" role="alert">
							{liveJobErrors.count} batch{liveJobErrors.count === 1 ? '' : 'es'} of races failed. Latest: {liveJobErrors.error}
						</div>
					)}
					<div class="v2-opt-muted">Press STOP to end the run early and check what it has found.</div>
					<div style={{ marginTop: '6px', display: 'flex', alignItems: 'center', minHeight: '44px' }}>
						<Checkbox checked={!leaveWarn} onChange={(checked) => setLeaveWarn(!checked)}
							label="Don't warn me if I leave during a run" />
					</div>
				</section>
			)}

			{/* ── Results (from the frozen snapshot, never live state) ── */}
			{runResult ? (
				<OptimizerResults snapshot={runResult} hints={runResult.hints} ownedByGroup={runResult.owned} onOpenInCompare={props.onOpenInCompare}
					stale={!running && runResult.setupKey !== setupKey}
					previous={running}
					restored={runResult === restoredRef.current}
					umaChanged={umaKey(uma) !== umaKey(runResult.uma)}
					onRestoreUma={props.onRestoreUma} />
			) : !running && (
				<section class="v2-opt-card v2-opt-empty">
					<div class="v2-results-placeholder">
						<Wand2 size={40} />
						<p>Set the SP and the skill pool, then press RUN.</p>
					</div>
				</section>
			)}
		</div>
		</EvolveContext.Provider>
	);
}

/** A progress event and when the pane received it, plus the race rate of the
 *  events just before it, so the clock can tick on between events. */
type LiveProgress = OptimizerProgress & { receivedAt: number; raceRate?: number };

/** Live progress: the stage, a bar of time spent against the estimated total,
 *  timing and the provisional best build. The clock and the time left tick
 *  every second between events. Until stopped has no end, so its bar only
 *  names the stage. A count run, and a timed run priced in races, show the
 *  races still ahead instead of a clock, estimated from the same recent-batch
 *  rate. The search moves back and forth between the testing and improving
 *  stages for every starting build, so the step shows where it is now, not how
 *  much is done. */
function ProgressView(props: { progress: LiveProgress; objective: ObjectiveKind; untilStopped: boolean; limitMs: number }) {
	const { progress, objective, untilStopped, limitMs } = props;
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => {
		const id = window.setInterval(() => setNow(Date.now()), 1000);
		return () => window.clearInterval(id);
	}, []);
	const since = Math.max(0, now - progress.receivedAt);
	const elapsed = progress.elapsedMs + since;
	// Before two events are a second apart the run's own average is the only rate.
	const rate = progress.raceRate && progress.raceRate > 0 ? progress.raceRate
		: progress.elapsedMs >= 1000 && progress.racesRun > 0 ? progress.racesRun / (progress.elapsedMs / 1000) : null;
	const countLeft = progress.racesLeft != null && rate
		? waitLeftMs(progress.racesLeft, rate, since) : null;
	// A race budget has no clock estimate of its own: its wait is the races left
	// over the measured rate, and nothing until that is known.
	const left = progress.racesLeft != null ? countLeft : (progress.etaMs != null ? Math.max(0, progress.etaMs - since) : null);
	const step = STAGE_ORDER.indexOf(progress.stage);
	const done = progress.stage === 'done';
	const frac = done ? 1 : left != null ? Math.min(0.99, elapsed / Math.max(1, elapsed + left)) : null;
	const note = plainNote(progress.note);
	return (
		<Fragment>
			<div class="v2-opt-progress-head">
				<strong>{STAGE_LABEL[progress.stage]}</strong>
				<span class="v2-opt-muted">
					{step >= 0 ? `step ${step + 1} of ${STAGE_ORDER.length} · ` : ''}
					{progress.racesRun.toLocaleString()} races · {fmtDuration(elapsed)}
					{left != null ? ` of about ${fmtEstimate(elapsed + left)} · ${left < 5000 ? 'finishing' : `about ${fmtEstimate(left)} left`}` : ''}
					{progress.racesLeft != null ? ` · ${progress.racesLeft.toLocaleString()} races left` : ''}
				</span>
			</div>
			<div class={`v2-opt-progressbar${frac == null ? ' indeterminate' : ''}`} role="progressbar"
				aria-valuemin={0} aria-valuemax={100} aria-valuenow={frac == null ? undefined : Math.round(frac * 100)}>
				<span style={{ width: frac == null ? '100%' : `${(frac * 100).toFixed(1)}%` }} />
			</div>
			{(note || (frac == null && untilStopped)) && (
				<div class="v2-opt-muted">{note}{frac == null && untilStopped ? `${note ? ' · ' : ''}runs until you press STOP` : ''}</div>
			)}
			{progress.etaCapped && Number.isFinite(limitMs) && (
				<div class="v2-opt-muted">
					The {fmtEstimate(limitMs)} limit will likely cut the search short. A longer one would try more.
				</div>
			)}
			{progress.best && (
				<div class="v2-opt-provisional">
					<span class="v2-opt-muted">Best so far: {fmtGoal(progress.best.obj, objective)} · {progress.best.sp} SP (not yet checked)</span>
					<div class="v2-opt-chips">
						{progress.best.build.selection.length
							? progress.best.build.selection.map((id) => <SkillChip id={id} key={id} />)
							: <span class="v2-opt-muted">no skills added</span>}
					</div>
				</div>
			)}
		</Fragment>
	);
}

function OptimizerResults(props: {
	snapshot: RunSnapshot; hints: Map<string, number>; ownedByGroup: Map<string, string>;
	onOpenInCompare?: (ids: string[], baseUma: any) => void; stale?: boolean;
	previous?: boolean; restored?: boolean; umaChanged?: boolean;
	onRestoreUma?: (baseUma: any) => void;
}) {
	const { snapshot, hints, ownedByGroup, stale, previous, restored, umaChanged } = props;
	const onOpenInCompare = props.onOpenInCompare && ((ids: string[]) => props.onOpenInCompare!(ids, snapshot.uma));
	const { result, objective, leftOut, reserve, mustHave, fastLearner } = snapshot;
	const goal = goalOf(objective);
	const refId = result.reference?.build.id;
	const builds = result.shortlist.filter((r) => r.build.id !== refId);
	const [sel, setSel] = useState(0);
	const selected = builds[Math.min(sel, builds.length - 1)] ?? builds[0];
	const best = builds[0];
	const bestSet = new Set(best?.build.selection ?? []);
	// A timed run priced in races reports count mode, since the race budget is
	// what bounded it, so the footnote names the conversion and its budget.
	const modeLabel = result.timeAsRaces?.converted ? 'Timed'
		: result.run?.mode === 'count' ? 'Fixed work' : 'Timed';
	const budgetLabel = result.run?.raceBudget != null ? ` · ${result.run.raceBudget.toLocaleString()} search races` : '';
	const st = result.starts;
	const startsNote = !st ? null
		: st.distinct < st.asked
			? `Only ${st.distinct} of ${st.asked} starting builds were different${st.ran < st.distinct ? `, and the search ended after ${st.ran} of them` : ''}.`
			: st.ran < st.distinct ? `The search ended after ${st.ran} of ${st.distinct} starting builds.` : null;

	// Win rate and top-3 rate can only rank builds that sometimes win or place.
	// An end-of-career uma with nothing bought often does neither against a
	// full field, and then every build ties at 0.
	const allZero = goal.rate && builds.length > 0 && builds.every((r) => r.obj.mean === 0);
	const bestLead = Math.max(...builds.map((r) => r.stats?.lead.mean ?? -Infinity));
	const buyingNothing = result.reference
		?? builds.find((r) => r.build.selection.length === 0)
		?? (result.best.build.selection.length === 0 ? result.best : undefined);
	// Stage G hands back the build with the most SP left inside a tie group, so
	// #1 can be cheaper than the raw objective leader. Say so above the cards.
	const tieByCheaper = best && builds.slice(1).some((r) => r.tiedWithBest && r.obj.mean > best.obj.mean);

	return (
		<section class="v2-opt-card v2-opt-results">
			<header class="v2-opt-card-header">
				<h3>Results</h3>
				<span class="v2-opt-subtitle">
					Ranked by {(result.rankedByLead ? goalOf('meanLead') : goal).label.toLowerCase()}, checked on {result.verificationSeeds.toLocaleString()} new races per build.
					Click a build to see what each skill is worth.
				</span>
			</header>
			{restored && (
				<div class="v2-opt-muted">Restored from a run on {fmtWhen(snapshot.ranAt)}.</div>
			)}
			{previous && (
				<div class="v2-opt-notice" role="status">Results from the previous run.</div>
			)}
			{allZero && (
				<div class="v2-opt-notice warn" role="status">
					<strong>No build {objective === 'p1' ? 'won' : 'placed in the top 3 in'} a race against this field.</strong>{' '}
					{Number.isFinite(bestLead) ? `The best finished ${fmtN(Math.abs(bestLead), 1)} lengths behind the winner on average. ` : ''}
					{result.rankedByLead
						? <>They are ranked by <strong>Margin vs winner</strong> instead.</>
						: <>They are tied. Set the goal to <strong>Margin vs winner</strong> to rank them.</>}
				</div>
			)}
			{stale && (
				<div class="v2-opt-notice warn" role="status">
					Setup changed since this run. Press RUN to update.
					{umaChanged && props.onRestoreUma && (
						<div style={{ marginTop: '6px' }}>
							<Button size="sm" variant="secondary" onClick={() => props.onRestoreUma!(snapshot.uma)}>
								Use the uma from this run
							</Button>
						</div>
					)}
				</div>
			)}
			{startsNote && <div class="v2-opt-muted">{startsNote}</div>}
			{result.stoppedEarly && (
				<div class="v2-opt-notice warn">Stopped early: builds were checked on fewer races.</div>
			)}
			{mustHave.length > 0 && (
				<div class="v2-opt-must">
					<span class="v2-opt-muted">In every build (must have):</span>
					<div class="v2-opt-chips">{mustHave.map((id) => <SkillChip id={id} tone="must" key={id} />)}</div>
				</div>
			)}
			{tieByCheaper && (
				<div class="v2-opt-muted">
					#1 is the cheapest of the tied builds.
				</div>
			)}
			{buyingNothing && (
				<div class="v2-opt-reference v2-opt-buy-nothing">
					<span class="v2-opt-muted">Buying nothing:</span>{' '}
					<strong>{fmtGoal(buyingNothing.obj, objective)}</strong>{' '}
					<span class="v2-opt-muted">on {buyingNothing.obj.n.toLocaleString()} races</span>
				</div>
			)}

			<div class="v2-opt-builds">
				{builds.map((row, i) => {
					const isSel = row === selected;
					const missing = i > 0 ? [...bestSet].filter((id) => !row.build.selection.includes(id)) : [];
					const pick = () => setSel(i);
					return (
						<div class={`v2-opt-build${isSel ? ' selected' : ''}`} key={row.build.id} role="button" tabIndex={0}
							aria-pressed={isSel} onClick={pick}
							onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } }}>
							<div class="v2-opt-build-head">
								<span class="v2-opt-build-rank">#{i + 1}</span>
								{i === 0 && <Badge variant="primary" size="sm">Recommended</Badge>}
								{i > 0 && row.tiedWithBest && (
									<Badge variant="neutral" size="sm" outline title="Too close to #1 to call">
										Tie with #1
									</Badge>
								)}
								<span class="v2-opt-build-score" title={`${goal.label}, mean ± 95% interval`}>{fmtGoal(row.obj, objective)}</span>
							</div>
							<div class="v2-opt-build-stats">
								<span>Win {fmtPct(row.stats?.win.mean)}</span>
								<span>Top-3 {fmtPct(row.stats?.top3.mean)}</span>
								<span>Margin {fmtN(row.stats?.lead.mean)} L</span>
								<span>{row.sp.toLocaleString()} SP · {row.leftover.toLocaleString()} spare{reserve ? ` + ${reserve.toLocaleString()} reserved` : ''}</span>
								<span>{row.build.selection.length} skill{row.build.selection.length === 1 ? '' : 's'}</span>
							</div>
							<div class="v2-opt-chips">
								{row.build.selection.length
									? row.build.selection.map((id) => <SkillChip id={id} key={id} tone={i > 0 && !bestSet.has(id) ? 'added' : undefined} />)
									: <span class="v2-opt-muted">no skills added</span>}
							</div>
							{missing.length > 0 && (
								<MissingSkills ids={missing} />
							)}
						</div>
					);
				})}
			</div>

			{result.reference && (
				<div class="v2-opt-reference">
					<span class="v2-opt-muted">Your current build{mustHave.length ? ' (with the must-have skills)' : ''}:</span>{' '}
					margin {fmtN(result.reference.stats?.lead.mean)} L · win {fmtPct(result.reference.stats?.win.mean)} · top-3 {fmtPct(result.reference.stats?.top3.mean)}
				</div>
			)}

			{selected && (
				<BuildBreakdown row={selected} rank={builds.indexOf(selected) + 1} mustHave={mustHave}
					hints={hints} ownedByGroup={ownedByGroup} fastLearner={fastLearner} onOpenInCompare={onOpenInCompare} />
			)}

			<div class="v2-opt-footnote">
				{result.run
					? `${modeLabel} · ${presetLabel(result.run.preset)}${result.run.seed != null ? ` · seed ${result.run.seed}` : ''}${budgetLabel} · `
					: ''}
				{result.verificationSeeds.toLocaleString()} checking races per build
				{leftOut > 0 ? ` · ${leftOut} skill${leftOut === 1 ? '' : 's'} left out of the pool` : ''}
			</div>
		</section>
	);
}

// A build far behind #1 can miss most of its skills, and the full list buried the builds under it.
const MISSING_SHOWN = 8;

/** The #1 skills a build lacks: the first few, and the rest behind a toggle. */
function MissingSkills({ ids }: { ids: string[] }) {
	const [all, setAll] = useState(false);
	const shown = all ? ids : ids.slice(0, MISSING_SHOWN);
	const hidden = ids.length - shown.length;
	return (
		<div class="v2-opt-missing">
			<span class="v2-opt-muted">Not in this build, but in #1 ({ids.length}):</span>
			<div class="v2-opt-chips">
				{shown.map((id) => <SkillChip id={id} key={id} tone="missing" />)}
				{(hidden > 0 || all) && ids.length > MISSING_SHOWN && (
					<button type="button" class="v2-link-btn v2-opt-missing-more"
						onClick={(e) => { e.stopPropagation(); setAll(!all); }}
						onKeyDown={(e) => e.stopPropagation()}>
						{all ? 'Show fewer' : `+${hidden} more`}
					</button>
				)}
			</div>
		</div>
	);
}

/** What each skill of one build is worth: the build against the same build
 *  without that skill, on shared races, sorted from most to least. */
function BuildBreakdown(props: {
	row: ScoredBuild; rank: number; mustHave: string[];
	hints: Map<string, number>; ownedByGroup: Map<string, string>; fastLearner: boolean; onOpenInCompare?: (ids: string[]) => void;
}) {
	const { row, rank, mustHave, hints, ownedByGroup, fastLearner, onOpenInCompare } = props;
	const evolve = useContext(EvolveContext);
	const contribs = new Map((row.contributions ?? []).map((c) => [c.id, c]));
	const items = row.build.selection.map((id) => {
		const cost = calculateSkillCost(id, hints, ownedByGroup, fastLearner);
		const d = contribs.get(id)?.lead ?? null;
		return { id, cost, d, win: contribs.get(id)?.win ?? null };
	}).sort((a, b) => (b.d?.mean ?? -Infinity) - (a.d?.mean ?? -Infinity));
	const ends = items.flatMap((x) => (x.d ? [x.d.ci95[0], x.d.ci95[1]] : [])).filter(Number.isFinite);
	const lo = Math.min(0, ...ends);
	const hi = Math.max(0, ...ends, 0.1);
	if (!row.build.selection.length) {
		return <div class="v2-opt-breakdown v2-opt-muted">Build #{rank} adds no skills.</div>;
	}
	return (
		<div class="v2-opt-breakdown">
			<div class="v2-opt-breakdown-head">
				<h4>Build #{rank} · {row.build.selection.length} skill{row.build.selection.length === 1 ? '' : 's'} · {row.sp.toLocaleString()} SP</h4>
				{onOpenInCompare && (
					<Button size="sm" variant="secondary" title="Load this build as Uma 1 to compare it with Uma 2"
						onClick={() => onOpenInCompare([...mustHave, ...row.build.selection].map((id) => evolve.get(id) ?? id))}>
						Open in Compare
					</Button>
				)}
			</div>
			<div class="v2-opt-table-wrap">
				<table class="v2-opt-worth">
					<thead>
						<tr>
							<th>Skill</th>
							<th class="num">SP</th>
							<th class="num" title="Share of races where it activated. Under 5% is flagged">Activation</th>
							<th title="Lengths lost without this skill. Bar: mean, line: 95% range, faint: no clear effect">Worth</th>
							<th class="num" title="Worth per 100 SP spent on the skill">Per 100 SP</th>
						</tr>
					</thead>
					<tbody>
						{items.map(({ id, cost, d, win }) => (
							<tr key={id} title={win ? `Win rate change if dropped: ${fmtN(-win.mean * 100, 1)} ± ${fmtN(ciHalfWidth(win.ci95) * 100, 1)} points` : undefined}>
								<td>
									<div class="v2-opt-skill-cell">
										<SkillImg id={id} />
										<span>{boughtName(evolve, id)}</span>
										{activationCountSkill(id) && <span class="v2-opt-muted" title="Activates only after other skills, so this rate is measured, not predicted">*</span>}
									</div>
								</td>
								<td class="num">{cost}</td>
								<td class="num">{activationCell(id, row.activations)}</td>
								<td><WorthBar d={d} lo={lo} hi={hi} /></td>
								<td class="num">{d && cost > 0 ? `${fmtN((d.mean / cost) * 100)} L` : '—'}</td>
							</tr>
						))}
					</tbody>
				</table>
			</div>
			<div class="v2-opt-footnote">
				Worth compares the same races with and without the skill. Skills overlap, so worths don't add up.
				{row.build.selection.some(activationCountSkill) ? ' * activates only after other skills, so its rate comes from races.' : ''}
			</div>
		</div>
	);
}


/**
 * Saved optimizer state: the pane's settings, the last finished run and the
 * app's hint levels. One versioned localStorage record each, validated on load
 * so old, foreign or corrupt data is dropped without touching a run.
 *
 * The measured snapshot of a real 5-build run is about 7 KB, so localStorage
 * (limit about 300 KB here) holds it comfortably. A snapshot past the cap is
 * not written, so a huge result can never crowd out the rest of the site.
 */

import type { CareerImport } from './career-import';
import type { CourseAptitudeGrades, CourseAptitudeState } from '../../components/course-aptitudes';
import type { EffortMode, EffortPreset, MeanSem, ObjectiveKind, OptimizerResult, ScoredBuild, SkillContribution } from './engines/globalsim/optimizer/types';
import {
	CUSTOM_STARTS_MAX, DEFAULT_CUSTOM, DEFAULT_OBJECTIVE, DEFAULT_WORTH_RACES, MAX_SP_BUDGET,
	TUNING_LIMITS,
} from './engines/globalsim/optimizer/config';
import { MAX_HINT_LEVEL } from './skill-chart-utils';
import { sameValue } from './session-sync';
import { validateAndParseUmaJson } from './storage';

export const OPTIMIZER_RECORD_KEY = 'umalator_v2_optimizer';
export const SKILL_HINTS_KEY = 'umalator_v2_skill_hints';
export const OPTIMIZER_RECORD_VERSION = 1;
export const HINTS_RECORD_VERSION = 2;
/** Largest optimizer record kept. A full run measured about 7 KB. */
export const MAX_RECORD_BYTES = 300 * 1024;

export interface AdvancedSettings {
	deltaMinL: number | null;
	verifySeeds: number | null;
	kicksPerStart: number | null;
	kickGrowAfter: number | null;
	spreadMinDiff: number | null;
	spreadNoise: number | null;
}
export const NO_ADVANCED: AdvancedSettings = {
	deltaMinL: null, verifySeeds: null, kicksPerStart: null, kickGrowAfter: null, spreadMinDiff: null, spreadNoise: null,
};

/** A career import kept apart from the raw file: just what the pane shows and
 *  what limits the pool. Hints live in the app's shared, saved hint map. */
export interface StoredCareer {
	outfitId: string;
	format: 'dump' | 'snapshot';
	summary: string;
	warnings: string[];
	offered: string[];
	blocked: string[];
	/** SP the career had left, capped to what the optimizer accepts. */
	budget: number | null;
	/** Note for a budget the optimizer capped. */
	note: string | null;
	/** Raw grades and the course applied from them, kept for the course offer. */
	aptitudes?: CourseAptitudeState;
}

export interface StoredSettings {
	chosen: string[];
	mustHave: string[];
	parkedMust: string[];
	/** The pool's candidate ids when saved, so reload only adds real newcomers. */
	poolIds: string[];
	/** The pane's own budget, used when no career is active for Uma 1. */
	ownBudget: number;
	reserve: number;
	objective: ObjectiveKind;
	preset: EffortPreset;
	effortMode: EffortMode;
	customStarts: number;
	customMinutes: number;
	customRaces: number | null;
	buildsShown: number;
	worthRaces: number;
	advanced: AdvancedSettings;
	useBook: boolean;
	wideSearch: boolean;
	focusOn: boolean;
	included: string[];
	career: StoredCareer | null;
}

export interface StoredRun {
	result: OptimizerResult;
	objective: ObjectiveKind;
	mode: EffortMode;
	preset: EffortPreset;
	seed: number;
	leftOut: number;
	reserve: number;
	mustHave: string[];
	hints: [string, number][];
	fastLearner: boolean;
	owned: [string, string][];
	setupKey: string;
	uma: any;
	/** When the run finished (ms since the epoch). */
	ranAt: number;
}

export interface StoredOptimizerRecord {
	version: typeof OPTIMIZER_RECORD_VERSION;
	settings: StoredSettings;
	run: StoredRun | null;
}

/** A finished run with its Maps, ready for the pane. */
export interface RunSnapshot {
	result: OptimizerResult;
	objective: ObjectiveKind;
	mode: EffortMode;
	preset: EffortPreset;
	seed: number;
	leftOut: number;
	reserve: number;
	mustHave: string[];
	hints: Map<string, number>;
	fastLearner: boolean;
	owned: Map<string, string>;
	setupKey: string;
	uma: any;
	ranAt: number;
}

export const DEFAULT_SETTINGS: StoredSettings = {
	chosen: [],
	mustHave: [],
	parkedMust: [],
	poolIds: [],
	ownBudget: 4000,
	reserve: 0,
	objective: DEFAULT_OBJECTIVE,
	preset: 'standard',
	effortMode: 'timed',
	customStarts: DEFAULT_CUSTOM.starts,
	customMinutes: DEFAULT_CUSTOM.minutes,
	customRaces: null,
	buildsShown: 5,
	worthRaces: DEFAULT_WORTH_RACES,
	advanced: { ...NO_ADVANCED },
	useBook: true,
	wideSearch: false,
	focusOn: true,
	included: [],
	career: null,
};

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const bool = (v: unknown, fallback: boolean): boolean => (typeof v === 'boolean' ? v : fallback);
const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
const inRange = (v: unknown, lo: number, hi: number, fallback: number): number =>
	finite(v) ? clamp(v, lo, hi) : fallback;
const intInRange = (v: unknown, lo: number, hi: number, fallback: number): number =>
	finite(v) ? clamp(Math.round(v), lo, hi) : fallback;

const OBJECTIVES: readonly ObjectiveKind[] = ['p1', 'pTop3', 'meanLead', 'meanPlacing', 'gainVsCurrent'];
const PRESETS: readonly EffortPreset[] = ['quick', 'standard', 'thorough', 'custom', 'untilStopped'];
const objectiveOf = (v: unknown): ObjectiveKind =>
	typeof v === 'string' && (OBJECTIVES as readonly string[]).includes(v) ? v as ObjectiveKind : DEFAULT_OBJECTIVE;
const presetOf = (v: unknown): EffortPreset =>
	typeof v === 'string' && (PRESETS as readonly string[]).includes(v) ? v as EffortPreset : 'standard';
const effortModeOf = (v: unknown): EffortMode =>
	(v === 'count' || v === 'timed') ? v : 'timed';

function stringArray(v: unknown, known?: ReadonlySet<string> | null): string[] {
	if (!Array.isArray(v)) return [];
	const out: string[] = [];
	for (const x of v) {
		if (typeof x !== 'string' || out.includes(x)) continue;
		if (known && !known.has(x)) continue;
		out.push(x);
	}
	return out;
}

/** The note for a career SP budget the pane had to cap. */
export function careerBudgetNote(rawBudget: number | null): string | null {
	if (rawBudget == null || rawBudget <= MAX_SP_BUDGET) return null;
	return `The career has ${rawBudget.toLocaleString()} SP, so the budget was set to the ${MAX_SP_BUDGET.toLocaleString()} SP the optimizer accepts.`;
}

const COURSE_GRADE_KEYS: (keyof CourseAptitudeGrades)[] = [
	'distanceShort', 'distanceMile', 'distanceMiddle', 'distanceLong', 'groundTurf', 'groundDirt',
];

function parseCareerAptitudes(raw: unknown): CourseAptitudeState | undefined {
	if (!isObj(raw) || !isObj(raw.grades)) return undefined;
	const g = raw.grades;
	const grades = {} as CourseAptitudeGrades;
	for (const key of COURSE_GRADE_KEYS) {
		const value = g[key];
		grades[key] = finite(value) && value >= 1 && value <= 8 ? clamp(Math.round(value), 1, 8) : null;
	}
	const appliedRaw = raw.applied;
	let applied: CourseAptitudeState['applied'];
	if (isObj(appliedRaw)
		&& typeof appliedRaw.label === 'string'
		&& typeof appliedRaw.surface === 'string'
		&& typeof appliedRaw.distance === 'string') {
		applied = { label: appliedRaw.label.slice(0, 120), surface: appliedRaw.surface, distance: appliedRaw.distance };
	}
	return applied ? { grades, applied } : { grades };
}

/** The career record an import keeps: no raw file, only what the pane uses. */
export function storedCareerFromImport(imp: CareerImport, fallbackOutfit: string, knownSkills?: ReadonlySet<string> | null): StoredCareer {
	const rawBudget = finite(imp.budget) ? Math.max(0, imp.budget) : null;
	const aptitudes = parseCareerAptitudes(imp.aptitudes);
	return {
		outfitId: String(imp.uma?.outfitId ?? fallbackOutfit ?? ''),
		format: imp.format === 'dump' ? 'dump' : 'snapshot',
		summary: typeof imp.summary === 'string' ? imp.summary : '',
		warnings: Array.isArray(imp.warnings) ? imp.warnings.filter((w): w is string => typeof w === 'string') : [],
		offered: stringArray(imp.offered, knownSkills),
		blocked: stringArray(imp.blocked, knownSkills),
		budget: rawBudget == null ? null : clamp(Math.round(rawBudget), 0, MAX_SP_BUDGET),
		note: careerBudgetNote(rawBudget),
		...(aptitudes ? { aptitudes } : {}),
	};
}

/** The career active for an outfit, or null when it is parked for another. */
export function activeCareer(career: StoredCareer | null | undefined, outfitId: string): StoredCareer | null {
	return career && career.outfitId === outfitId ? career : null;
}

/** The SP budget to show: the active career's own one, else the pane's own.
 *  A parked career never lends its budget to another uma. */
export function budgetFor(ownBudget: number, career: StoredCareer | null | undefined, outfitId: string): number {
	const active = activeCareer(career, outfitId);
	return active && active.budget != null ? active.budget : ownBudget;
}

/** Where a budget edit goes: into the active career's budget, else into the
 *  pane's own, so returning to the career brings its own budget back. */
export function budgetEdit(
	ownBudget: number, career: StoredCareer | null | undefined, outfitId: string, value: number,
): { ownBudget: number; career: StoredCareer | null | undefined } {
	const next = clamp(Math.round(finite(value) ? value : 0), 0, MAX_SP_BUDGET);
	const active = activeCareer(career, outfitId);
	if (active && active.budget != null) return { ownBudget, career: { ...active, budget: next } };
	return { ownBudget: next, career };
}

function parseCareer(raw: unknown, known?: ReadonlySet<string> | null): StoredCareer | null {
	if (!isObj(raw)) return null;
	if (typeof raw.outfitId !== 'string') return null;
	const outfitId = raw.outfitId;
	if (raw.format !== 'dump' && raw.format !== 'snapshot') return null;
	const budget = finite(raw.budget) ? clamp(Math.round(raw.budget), 0, MAX_SP_BUDGET) : null;
	const aptitudes = parseCareerAptitudes(raw.aptitudes);
	return {
		outfitId,
		format: raw.format,
		summary: typeof raw.summary === 'string' ? raw.summary.slice(0, 500) : '',
		warnings: stringArray(raw.warnings),
		offered: stringArray(raw.offered, known),
		blocked: stringArray(raw.blocked, known),
		budget,
		note: typeof raw.note === 'string' ? raw.note.slice(0, 300) : null,
		...(aptitudes ? { aptitudes } : {}),
	};
}

function parseAdvanced(raw: unknown): AdvancedSettings {
	if (!isObj(raw)) return { ...NO_ADVANCED };
	const L = TUNING_LIMITS;
	const pick = (v: unknown, lim: { min: number; max: number }, int = false): number | null => {
		if (!finite(v)) return null;
		return int ? clamp(Math.round(v), lim.min, lim.max) : clamp(v, lim.min, lim.max);
	};
	return {
		deltaMinL: pick(raw.deltaMinL, L.deltaMinL),
		verifySeeds: pick(raw.verifySeeds, L.verifySeeds, true),
		kicksPerStart: pick(raw.kicksPerStart, L.kicksPerStart, true),
		kickGrowAfter: pick(raw.kickGrowAfter, L.kickGrowAfter, true),
		spreadMinDiff: pick(raw.spreadMinDiff, L.spreadMinDiff, true),
		spreadNoise: pick(raw.spreadNoise, L.spreadNoise),
	};
}

export function parseSettings(raw: unknown, known?: ReadonlySet<string> | null): StoredSettings | null {
	if (!isObj(raw)) return null;
	const chosen = stringArray(raw.chosen, known);
	const mustHave = stringArray(raw.mustHave, known).filter((id) => !chosen.includes(id));
	const L = TUNING_LIMITS;
	return {
		chosen,
		mustHave,
		parkedMust: stringArray(raw.parkedMust, known),
		poolIds: stringArray(raw.poolIds, known),
		ownBudget: clamp(Math.round(inRange(raw.ownBudget, 0, MAX_SP_BUDGET, DEFAULT_SETTINGS.ownBudget)), 0, MAX_SP_BUDGET),
		reserve: Math.max(0, Math.round(finite(raw.reserve) ? raw.reserve : DEFAULT_SETTINGS.reserve)),
		objective: objectiveOf(raw.objective),
		preset: presetOf(raw.preset),
		effortMode: effortModeOf(raw.effortMode),
		customStarts: intInRange(raw.customStarts, 1, CUSTOM_STARTS_MAX, DEFAULT_SETTINGS.customStarts),
		customMinutes: Math.max(0, finite(raw.customMinutes) ? raw.customMinutes : DEFAULT_SETTINGS.customMinutes),
		customRaces: finite(raw.customRaces) ? Math.max(0, Math.round(raw.customRaces)) : null,
		buildsShown: intInRange(raw.buildsShown, L.buildsShown.min, L.buildsShown.max, DEFAULT_SETTINGS.buildsShown),
		worthRaces: intInRange(raw.worthRaces, L.contribSeeds.min, L.contribSeeds.max, DEFAULT_SETTINGS.worthRaces),
		advanced: parseAdvanced(raw.advanced),
		useBook: bool(raw.useBook, DEFAULT_SETTINGS.useBook),
		wideSearch: bool(raw.wideSearch, DEFAULT_SETTINGS.wideSearch),
		focusOn: bool(raw.focusOn, DEFAULT_SETTINGS.focusOn),
		included: stringArray(raw.included, known),
		career: parseCareer(raw.career, known),
	};
}

const meanSemOf = (raw: unknown): MeanSem | null => {
	if (!isObj(raw) || !finite(raw.mean)) return null;
	const sem = finite(raw.sem) ? raw.sem : 0;
	const n = finite(raw.n) ? Math.max(0, Math.round(raw.n)) : 0;
	return { mean: raw.mean, sem, n };
};

const meanSemRequired = (raw: unknown): MeanSem | null => {
	if (!isObj(raw) || !finite(raw.mean)) return null;
	const sem = finite(raw.sem) ? raw.sem : 0;
	if (!finite(raw.n) || raw.n < 0) return null;
	return { mean: raw.mean, sem, n: Math.round(raw.n) };
};

function parseStats(raw: unknown): ScoredBuild['stats'] | undefined {
	if (!isObj(raw)) return undefined;
	const n = finite(raw.n) ? Math.max(0, Math.round(raw.n)) : 0;
	const keys: ('lead' | 'win' | 'top3' | 'placing' | 'hpEmpty' | 'rushed')[] = ['lead', 'win', 'top3', 'placing', 'hpEmpty', 'rushed'];
	const out: any = { n };
	for (const k of keys) {
		const m = meanSemOf(raw[k]);
		if (!m) return undefined;
		out[k] = m;
	}
	return out;
}

const parseCi95 = (raw: unknown): [number, number] => {
	if (!Array.isArray(raw) || raw.length < 2) return [NaN, NaN];
	const a = finite(raw[0]) ? raw[0] : NaN;
	const b = finite(raw[1]) ? raw[1] : NaN;
	return [a, b];
};

function parseDiff(raw: unknown): { mean: number; ci95: [number, number]; seeds: number } | null {
	if (!isObj(raw) || !finite(raw.mean)) return null;
	return {
		mean: raw.mean,
		ci95: parseCi95(raw.ci95),
		seeds: finite(raw.seeds) ? Math.max(0, Math.round(raw.seeds)) : 0,
	};
}

function parseContribution(raw: unknown, known?: ReadonlySet<string> | null): SkillContribution | null {
	if (!isObj(raw) || typeof raw.id !== 'string') return null;
	if (known && !known.has(raw.id)) return null;
	return {
		id: raw.id,
		lead: parseDiff(raw.lead),
		win: parseDiff(raw.win),
	};
}

function parseActivations(raw: unknown, known?: ReadonlySet<string> | null): ScoredBuild['activations'] | undefined {
	if (!isObj(raw) || !finite(raw.seeds)) return undefined;
	const numMap = (v: unknown): Record<string, number> => {
		const out: Record<string, number> = {};
		if (!isObj(v)) return out;
		for (const [id, n] of Object.entries(v)) {
			if (typeof n !== 'number' || !Number.isFinite(n)) continue;
			if (known && !known.has(id)) continue;
			out[id] = n;
		}
		return out;
	};
	return {
		seeds: Math.max(0, Math.round(raw.seeds)),
		counts: numMap(raw.counts),
		fired: numMap(raw.fired),
	};
}

/** One build row. A selection holding a skill id the current tables lack marks
 *  the whole saved result unusable, so the caller drops it instead of showing
 *  a build priced with a skill that no longer exists. */
function parseRow(raw: unknown, known?: ReadonlySet<string> | null): ScoredBuild | null {
	if (!isObj(raw) || !isObj(raw.build)) return null;
	const b = raw.build;
	if (typeof b.id !== 'string' || !Array.isArray(b.selection)) return null;
	const selection: string[] = [];
	for (const id of b.selection) {
		if (typeof id !== 'string') return null;
		if (known && !known.has(id)) return null;
		selection.push(id);
	}
	const obj = meanSemRequired(raw.obj);
	if (!obj) return null;
	if (!finite(raw.sp) || !finite(raw.leftover)) return null;
	const row: ScoredBuild = {
		build: { id: b.id, selection },
		sp: raw.sp,
		leftover: raw.leftover,
		skillCount: finite(raw.skillCount) ? Math.max(0, Math.round(raw.skillCount)) : selection.length,
		obj,
		provisional: raw.provisional === true,
	};
	if (typeof raw.tiedWithBest === 'boolean') row.tiedWithBest = raw.tiedWithBest;
	const stats = parseStats(raw.stats);
	if (stats) row.stats = stats;
	if (Array.isArray(raw.contributions)) {
		const c = raw.contributions.map((x) => parseContribution(x, known)).filter((x): x is SkillContribution => x != null);
		row.contributions = c;
	}
	const act = parseActivations(raw.activations, known);
	if (act) row.activations = act;
	return row;
}

function sanitizeResult(raw: unknown, known?: ReadonlySet<string> | null): OptimizerResult | null {
	if (!isObj(raw)) return null;
	const best = parseRow(raw.best, known);
	if (!best) return null;
	if (!Array.isArray(raw.shortlist) || raw.shortlist.length === 0) return null;
	const shortlist: ScoredBuild[] = [];
	for (const r of raw.shortlist) {
		const row = parseRow(r, known);
		if (!row) return null;
		shortlist.push(row);
	}
	let reference: ScoredBuild | undefined;
	if (raw.reference != null) {
		const ref = parseRow(raw.reference, known);
		if (!ref) return null;
		reference = ref;
	}
	if (!isObj(raw.noise) || !finite(raw.verificationSeeds)) return null;
	const noiseRaw = raw.noise;
	const noise: OptimizerResult['noise'] = {
		sigmaLead: finite(noiseRaw.sigmaLead) ? noiseRaw.sigmaLead : 0,
		baseLead: finite(noiseRaw.baseLead) ? noiseRaw.baseLead : 0,
		sigmaDeltaLead: finite(noiseRaw.sigmaDeltaLead) ? noiseRaw.sigmaDeltaLead : NaN,
		baseP1: finite(noiseRaw.baseP1) ? noiseRaw.baseP1 : 0,
		nSeeds: finite(noiseRaw.nSeeds) ? Math.max(0, Math.round(noiseRaw.nSeeds)) : 0,
		resolvedDeltaL: finite(noiseRaw.resolvedDeltaL) ? noiseRaw.resolvedDeltaL : NaN,
	};
	const out: OptimizerResult = {
		best,
		shortlist,
		noise,
		verificationSeeds: Math.max(0, Math.round(raw.verificationSeeds)),
		searchSeedsPerScenario: finite(raw.searchSeedsPerScenario) ? Math.max(0, Math.round(raw.searchSeedsPerScenario)) : 0,
		stoppedEarly: raw.stoppedEarly === true,
		certified1MovePeak: raw.certified1MovePeak === true,
		certified2MovePeak: raw.certified2MovePeak === true,
		...(typeof raw.rankedByLead === 'boolean' ? { rankedByLead: raw.rankedByLead } : {}),
	};
	if (reference) out.reference = reference;
	if (finite(raw.orderingCorrelation)) out.orderingCorrelation = raw.orderingCorrelation;
	if (Array.isArray(raw.contributions)) {
		const c = raw.contributions.map((x) => parseContribution(x, known)).filter((x): x is SkillContribution => x != null);
		out.contributions = c;
	}
	if (raw.bestActivations != null) {
		const act = parseActivations(raw.bestActivations, known);
		if (act) out.bestActivations = act;
	}
	if (isObj(raw.climbStats)) {
		const cs = raw.climbStats;
		if (typeof cs.mode === 'string' && finite(cs.targetL) && finite(cs.waves) && finite(cs.adoptions) && finite(cs.stalls)) {
			out.climbStats = {
				mode: cs.mode === 'certify' ? 'certify' : 'race',
				targetL: cs.targetL, waves: cs.waves, adoptions: cs.adoptions, stalls: cs.stalls,
			};
		}
	}
	if (Array.isArray(raw.restartEnds)) {
		const ends: { id: string; selection: string[] }[] = [];
		let ok = true;
		for (const e of raw.restartEnds) {
			if (!isObj(e) || typeof e.id !== 'string' || !Array.isArray(e.selection) || e.selection.some((x) => typeof x !== 'string')) { ok = false; break; }
			ends.push({ id: e.id, selection: e.selection as string[] });
		}
		if (ok) out.restartEnds = ends;
	}
	if (isObj(raw.starts) && finite(raw.starts.asked) && finite(raw.starts.distinct) && finite(raw.starts.ran)) {
		out.starts = { asked: Math.round(raw.starts.asked), distinct: Math.round(raw.starts.distinct), ran: Math.round(raw.starts.ran) };
	}
	if (isObj(raw.run) && (raw.run.mode === 'timed' || raw.run.mode === 'count')) {
		out.run = {
			mode: raw.run.mode,
			preset: presetOf(raw.run.preset),
			...(finite(raw.run.seed) ? { seed: raw.run.seed } : {}),
			...(finite(raw.run.raceBudget) ? { raceBudget: raw.run.raceBudget } : {}),
			...(finite(raw.run.ratePerSecond) ? { ratePerSecond: raw.run.ratePerSecond } : {}),
		};
	}
	if (isObj(raw.timeAsRaces) && typeof raw.timeAsRaces.converted === 'boolean') {
		// Only converted is read by the pane, the rest rides along as stored.
		out.timeAsRaces = raw.timeAsRaces as unknown as OptimizerResult['timeAsRaces'];
	}
	return out;
}

function parsePairs(raw: unknown): [string, number][] {
	if (!Array.isArray(raw)) return [];
	const out: [string, number][] = [];
	for (const pair of raw) {
		if (!Array.isArray(pair) || pair.length < 2) continue;
		const [id, level] = pair;
		if (typeof id !== 'string' || !finite(level)) continue;
		const lv = Math.round(level);
		if (lv < 1 || lv > MAX_HINT_LEVEL) continue;
		if (!out.some(([x]) => x === id)) out.push([id, lv]);
	}
	return out;
}

export function runSnapshotToStored(snap: RunSnapshot): StoredRun {
	return {
		result: snap.result,
		objective: snap.objective,
		mode: snap.mode,
		preset: snap.preset,
		seed: snap.seed,
		leftOut: snap.leftOut,
		reserve: snap.reserve,
		mustHave: [...snap.mustHave],
		hints: [...snap.hints.entries()].filter(([, v]) => v > 0),
		fastLearner: snap.fastLearner,
		owned: [...snap.owned.entries()],
		setupKey: snap.setupKey,
		uma: snap.uma,
		ranAt: snap.ranAt,
	};
}

export function storedRunToSnapshot(run: StoredRun): RunSnapshot {
	return {
		result: run.result,
		objective: run.objective,
		mode: run.mode,
		preset: run.preset,
		seed: run.seed,
		leftOut: run.leftOut,
		reserve: run.reserve,
		mustHave: [...run.mustHave],
		hints: new Map(run.hints),
		fastLearner: run.fastLearner,
		owned: new Map(run.owned),
		setupKey: run.setupKey,
		uma: run.uma,
		ranAt: run.ranAt,
	};
}

function parseStoredRun(raw: unknown, known?: ReadonlySet<string> | null): StoredRun | null {
	if (!isObj(raw) || !finite(raw.ranAt)) return null;
	const result = sanitizeResult(raw.result, known);
	if (!result) return null;
	if (typeof raw.setupKey !== 'string') return null;
	const uma = validateAndParseUmaJson(raw.uma);
	if (!uma) return null;
	const hints: [string, number][] = [];
	for (const [id, level] of parsePairs(raw.hints)) {
		if (known && !known.has(id)) continue;
		hints.push([id, Math.min(MAX_HINT_LEVEL, level)]);
	}
	const owned: [string, string][] = [];
	if (Array.isArray(raw.owned)) {
		for (const pair of raw.owned) {
			if (!Array.isArray(pair) || pair.length < 2) continue;
			const [group, id] = pair;
			if (typeof group !== 'string' || typeof id !== 'string') continue;
			if (known && !known.has(id)) continue;
			owned.push([group, id]);
		}
	}
	return {
		result,
		objective: objectiveOf(raw.objective),
		mode: effortModeOf(raw.mode),
		preset: presetOf(raw.preset),
		seed: finite(raw.seed) ? raw.seed : 0,
		leftOut: finite(raw.leftOut) ? Math.max(0, Math.round(raw.leftOut)) : 0,
		reserve: finite(raw.reserve) ? Math.max(0, raw.reserve) : 0,
		mustHave: stringArray(raw.mustHave, known),
		hints,
		fastLearner: raw.fastLearner === true,
		owned,
		setupKey: raw.setupKey,
		uma,
		ranAt: raw.ranAt,
	};
}

export function encodeRecord(settings: StoredSettings, snapshot: RunSnapshot | null): StoredOptimizerRecord {
	return {
		version: OPTIMIZER_RECORD_VERSION,
		settings,
		run: snapshot ? runSnapshotToStored(snapshot) : null,
	};
}

export function parseRecord(raw: unknown, known?: ReadonlySet<string> | null): { settings: StoredSettings; snapshot: RunSnapshot | null } | null {
	if (!isObj(raw) || raw.version !== OPTIMIZER_RECORD_VERSION) return null;
	const settings = parseSettings(raw.settings, known);
	if (!settings) return null;
	const run = parseStoredRun(raw.run, known);
	return { settings, snapshot: run ? storedRunToSnapshot(run) : null };
}

function localStore(): Pick<Storage, 'getItem' | 'setItem'> | null {
	try {
		return typeof localStorage === 'undefined' ? null : localStorage;
	} catch {
		return null;
	}
}

export function loadOptimizerRecord(
	store?: Pick<Storage, 'getItem'> | null,
	known?: ReadonlySet<string> | null,
): { settings: StoredSettings; snapshot: RunSnapshot | null } | null {
	try {
		const s = store === undefined ? localStore() : store;
		const text = s?.getItem?.(OPTIMIZER_RECORD_KEY);
		if (!text) return null;
		return parseRecord(JSON.parse(text), known);
	} catch {
		return null;
	}
}

const SETTINGS_KEYS = Object.keys(DEFAULT_SETTINGS) as (keyof StoredSettings)[];
const POOL_SETTINGS = ['poolIds', 'chosen', 'mustHave', 'parkedMust'] as const;
const POOL_SET = new Set<string>(POOL_SETTINGS);

/** Keep stored settings this tab did not edit. Settings and the pool move as units. */
export function mergeOptimizerSettings(
	base: StoredSettings | null,
	ours: StoredSettings,
	theirs: StoredSettings | null,
): StoredSettings {
	if (!theirs || !base) return ours;
	const out: Record<string, unknown> = { ...theirs };
	const poolChanged = POOL_SETTINGS.some((key) => !sameValue(base[key], ours[key]));
	for (const key of SETTINGS_KEYS) {
		if (POOL_SET.has(key)) continue;
		if (!sameValue(base[key], ours[key])) out[key] = ours[key];
	}
	// A reload compares chosen with poolIds, so a pool edit carries all four.
	if (poolChanged) for (const key of POOL_SETTINGS) out[key] = ours[key];
	return out as unknown as StoredSettings;
}

/** Write the record. A failure (storage off, quota, or a record past the cap)
 *  returns false and never throws, so a run is never broken by saving it. */
export function saveOptimizerRecord(
	settings: StoredSettings,
	snapshot: RunSnapshot | null,
	store?: Pick<Storage, 'setItem' | 'getItem'> | null,
	base?: StoredSettings | null,
): boolean {
	try {
		const s = store === undefined ? localStore() : store;
		// Another tab may have saved a newer run or settings this tab did not
		// touch while it was open.
		let existing: { settings: StoredSettings; snapshot: RunSnapshot | null } | null = null;
		try {
			const raw = s?.getItem?.(OPTIMIZER_RECORD_KEY);
			if (raw) existing = parseRecord(JSON.parse(raw), null);
		} catch {
			existing = null;
		}
		const mergedSettings = mergeOptimizerSettings(base ?? null, settings, existing?.settings ?? null);
		const record = encodeRecord(mergedSettings, snapshot);
		let existingRun: StoredRun | null = null;
		if (existing?.snapshot && existing.snapshot.ranAt > (record.run?.ranAt ?? -Infinity)) {
			existingRun = runSnapshotToStored(existing.snapshot);
		}
		const finalRecord: StoredOptimizerRecord = { ...record, run: existingRun ?? record.run };
		const text = JSON.stringify(finalRecord);
		if (text.length > MAX_RECORD_BYTES) {
			const withoutRun = JSON.stringify({ ...finalRecord, run: null });
			if (withoutRun.length > MAX_RECORD_BYTES) return false;
			s?.setItem?.(OPTIMIZER_RECORD_KEY, withoutRun);
			return true;
		}
		s?.setItem?.(OPTIMIZER_RECORD_KEY, text);
		return true;
	} catch {
		return false;
	}
}

export interface StoredCareerHints {
	outfitId: string;
	hints: [string, number][];
}

/** Skill hints: the user's own set plus the set that belongs to one career.
 *  Version 1 had one active map and no owner, so it migrates on load. */
export interface StoredHints {
	version: typeof HINTS_RECORD_VERSION;
	hints: [string, number][];
	career: StoredCareerHints | null;
}

export interface HintSets {
	own: Map<string, number>;
	career: { outfitId: string; hints: Map<string, number> } | null;
}

function hintPairs(hints: ReadonlyMap<string, number>): [string, number][] {
	return [...hints.entries()]
		.filter(([, v]) => Number.isFinite(v) && Math.round(v) >= 1 && Math.round(v) <= MAX_HINT_LEVEL)
		.map(([id, v]) => [id, Math.min(MAX_HINT_LEVEL, Math.round(v))]);
}

function hintMap(pairs: unknown, known?: ReadonlySet<string> | null): Map<string, number> {
	const out = new Map<string, number>();
	for (const [id, level] of parsePairs(pairs)) {
		if (known && !known.has(id)) continue;
		out.set(id, level);
	}
	return out;
}

export function encodeHints(hints: ReadonlyMap<string, number>): StoredHints {
	return { version: HINTS_RECORD_VERSION, hints: hintPairs(hints), career: null };
}

export function encodeHintSets(sets: HintSets): StoredHints {
	return {
		version: HINTS_RECORD_VERSION,
		hints: hintPairs(sets.own),
		career: sets.career ? { outfitId: sets.career.outfitId, hints: hintPairs(sets.career.hints) } : null,
	};
}

export function parseHints(raw: unknown, known?: ReadonlySet<string> | null): Map<string, number> {
	if (!isObj(raw) || (raw.version !== 1 && raw.version !== HINTS_RECORD_VERSION)) return new Map();
	return hintMap(raw.hints, known);
}

/** Read both hint sets. A version 1 map belongs to the career when one exists. */
export function parseHintSets(
	raw: unknown,
	known?: ReadonlySet<string> | null,
	savedCareerOutfit?: string | null,
): HintSets {
	const careerFor = (hints: Map<string, number>): { outfitId: string; hints: Map<string, number> } | null =>
		savedCareerOutfit != null ? { outfitId: savedCareerOutfit, hints } : null;
	if (!isObj(raw) || (raw.version !== 1 && raw.version !== HINTS_RECORD_VERSION)) {
		return { own: new Map(), career: careerFor(new Map()) };
	}
	if (raw.version === 1) {
		const legacy = hintMap(raw.hints, known);
		if (savedCareerOutfit != null) return { own: new Map(), career: { outfitId: savedCareerOutfit, hints: legacy } };
		return { own: legacy, career: null };
	}
	const own = hintMap(raw.hints, known);
	let stored: { outfitId: string; hints: Map<string, number> } | null = null;
	if (isObj(raw.career) && typeof raw.career.outfitId === 'string') {
		stored = { outfitId: raw.career.outfitId, hints: hintMap(raw.career.hints, known) };
	}
	if (savedCareerOutfit === undefined) return { own, career: stored };
	if (savedCareerOutfit === null) return { own, career: null };
	if (stored && stored.outfitId === savedCareerOutfit) return { own, career: stored };
	return { own, career: { outfitId: savedCareerOutfit, hints: new Map() } };
}

export function loadHintSets(
	store?: Pick<Storage, 'getItem'> | null,
	known?: ReadonlySet<string> | null,
	savedCareerOutfit?: string | null,
): HintSets {
	let raw: unknown = null;
	try {
		const s = store === undefined ? localStore() : store;
		const text = s?.getItem?.(SKILL_HINTS_KEY);
		if (text) raw = JSON.parse(text);
	} catch {
		raw = null;
	}
	return parseHintSets(raw, known, savedCareerOutfit);
}

export function saveHintSets(
	sets: HintSets,
	store?: Pick<Storage, 'setItem'> | null,
): boolean {
	try {
		const s = store === undefined ? localStore() : store;
		s?.setItem?.(SKILL_HINTS_KEY, JSON.stringify(encodeHintSets(sets)));
		return true;
	} catch {
		return false;
	}
}

function sameHintMap(a: ReadonlyMap<string, number>, b: ReadonlyMap<string, number>): boolean {
	if (a.size !== b.size) return false;
	for (const [id, level] of a) if (b.get(id) !== level) return false;
	return true;
}

function sameCareerHints(
	a: HintSets['career'],
	b: HintSets['career'],
): boolean {
	if (!a || !b) return a === b;
	return a.outfitId === b.outfitId && sameHintMap(a.hints, b.hints);
}

export function sameHintSets(a: HintSets, b: HintSets): boolean {
	return sameHintMap(a.own, b.own) && sameCareerHints(a.career, b.career);
}

/** Keep the hint set this tab did not change. Own and career sets are whole units. */
export function mergeHintSets(base: HintSets, ours: HintSets, theirs: HintSets): HintSets {
	const own = sameHintMap(base.own, ours.own) ? new Map(theirs.own) : new Map(ours.own);
	const career = sameCareerHints(base.career, ours.career)
		? (theirs.career ? { outfitId: theirs.career.outfitId, hints: new Map(theirs.career.hints) } : null)
		: (ours.career ? { outfitId: ours.career.outfitId, hints: new Map(ours.career.hints) } : null);
	return { own, career };
}

export function saveHintSetsMerged(
	base: HintSets | null,
	sets: HintSets,
	store?: Pick<Storage, 'setItem' | 'getItem'> | null,
): boolean {
	try {
		if (base && sameHintSets(base, sets)) return true;
		const s = store === undefined ? localStore() : store;
		let theirs: HintSets | null = null;
		try {
			const text = s?.getItem?.(SKILL_HINTS_KEY);
			if (text) theirs = parseHintSets(JSON.parse(text));
		} catch {
			theirs = null;
		}
		const merged = base && theirs ? mergeHintSets(base, sets, theirs) : sets;
		s?.setItem?.(SKILL_HINTS_KEY, JSON.stringify(encodeHintSets(merged)));
		return true;
	} catch {
		return false;
	}
}

/** The career set active for an outfit, else null when it is parked or absent. */
export function activeCareerHints(sets: HintSets, outfitId: string) {
	return sets.career && sets.career.outfitId === outfitId ? sets.career : null;
}

/** The hint map the Skill chart and optimizer share for this outfit. */
export function hintsFor(sets: HintSets, outfitId: string): Map<string, number> {
	return activeCareerHints(sets, outfitId)?.hints ?? sets.own;
}

/** Apply a hint edit to the active set, the career's or the user's own. */
export function editHintsFor(
	sets: HintSets,
	outfitId: string,
	edit: (prev: Map<string, number>) => Map<string, number>,
): HintSets {
	const active = activeCareerHints(sets, outfitId);
	if (active) return { ...sets, career: { ...active, hints: edit(active.hints) } };
	return { ...sets, own: edit(sets.own) };
}

export function setCareerHints(
	sets: HintSets,
	outfitId: string,
	hints: ReadonlyMap<string, number>,
): HintSets {
	return { ...sets, career: { outfitId, hints: new Map(hints) } };
}

export function clearCareerHints(sets: HintSets): HintSets {
	return sets.career ? { ...sets, career: null } : sets;
}

export function loadHints(
	store?: Pick<Storage, 'getItem'> | null,
	known?: ReadonlySet<string> | null,
): Map<string, number> {
	return loadHintSets(store, known).own;
}

/** Best-effort save of the user's own hints, like the optimizer record. */
export function saveHints(
	hints: ReadonlyMap<string, number>,
	store?: Pick<Storage, 'setItem'> | null,
): boolean {
	return saveHintSets({ own: new Map(hints), career: null }, store);
}

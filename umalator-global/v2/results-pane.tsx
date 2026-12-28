/**
 * v2 Results Pane
 * Displays simulation results inline below the track
 *
 * Copyright (c) 2026 TheCing (https://github.com/TheCing/uma-tools)
 * Licensed under GPL-3.0-or-later
 * Compare mode only (chart mode deferred)
 */

import { h, Fragment, ComponentChildren } from 'preact';
import { useMemo, useState } from 'preact/hooks';
import { Clock, Zap, Heart, Shield, Swords, Flag, TrendingUp } from 'lucide-react';
import { skillDisplayName } from './skill-name';
import { CompareRoster, RunnerDetailsCard, TeamResults } from './compare-details';
import type { RunnerTally, FieldTally } from './engines/globalsim/field-stats';
import { hpSurvivalRate } from './engines/globalsim/metrics';
import { DISPLAYED_TIME_SCALE } from '../../components/RaceSummaryUtils';

// ============================================
// TYPES
// ============================================

// Skill activation data
export interface SkillActivation {
	pos: number;
	endPos: number;
}

// Race snapshot from a single run
export interface RaceSnapshot {
	t: [number[], number[]];  // Times at each frame
	p: [number[], number[]];  // Positions (m)
	v: [number[], number[]];  // Velocities (m/s)
	hp: [number[], number[]]; // HP values
	sk: [Map<string, number[][]>, Map<string, number[][]>]; // Skill activations [pos, endPos]
	sdly: [number, number];   // Start delays
	rushed: [[number, number][], [number, number][]]; // Rushed periods
	posKeep: any[];           // Position keep events
	competeFight: [[number, number], [number, number]]; // Dueling periods
	leadCompetition: [[number, number], [number, number]]; // Spot struggle
	downhillActivations: [[number, number][], [number, number][]];
	pacerGap?: [(number | undefined)[], (number | undefined)[]]; // Gap to virtual pacemaker
}

// Aggregated stats across all runs
export interface AggregatedStats {
	min: number;
	max: number;
	mean: number;
	frequency: number;
}

// All runs data
export interface AllRunsData {
	sk: [Map<string, number[][]>, Map<string, number[][]>];
	skBasinn: [Map<string, [number, number][]>, Map<string, [number, number][]>];
	totalRuns: number;
	rushed: [AggregatedStats, AggregatedStats];
	leadCompetition: [AggregatedStats, AggregatedStats];
	competeFight: [AggregatedStats, AggregatedStats];
}

// HP/Stamina position stats
export interface PositionStats {
	count: number;
	min: number | null;
	max: number | null;
	mean: number | null;
	median: number | null;
}

// Stamina stats per uma
export interface UmaStaminaStats {
	staminaSurvivalRate: number;
	fullSpurtRate: number;
	hpDiedPositionStatsFullSpurt: PositionStats;
	hpDiedPositionStatsNonFullSpurt: PositionStats;
	nonFullSpurtVelocityStats: PositionStats;
	nonFullSpurtDelayStats: PositionStats;
}

// First place stats
export interface FirstUmaStats {
	uma1: { firstPlaceRate: number };
	uma2: { firstPlaceRate: number };
}

// Full comparison results
export interface CompareResults {
	results: number[];  // Sorted bashin differences
	runData: {
		minrun: RaceSnapshot | null;
		maxrun: RaceSnapshot | null;
		meanrun: RaceSnapshot | null;
		medianrun: RaceSnapshot | null;
		allruns?: AllRunsData;
	};
	staminaStats: {
		uma1: UmaStaminaStats;
		uma2: UmaStaminaStats;
	};
	firstUmaStats: FirstUmaStats;
	/**
	 * GlobalSim engine extension block (integration plan Phase 4). Present only
	 * when engine === 'globalsim'; the classic engine leaves it undefined so
	 * classic rendering is untouched. Panes with no GlobalSim source (stamina
	 * survival, pacer gap) keep the existing per-engine unavailable state.
	 */
	globalsim?: GlobalSimStats;
}

/** Mirror of engines/globalsim/compare.ts GlobalsimStatsBlock (structural; type-only). */
export interface GlobalSimStats {
	engineLine: string;
	/** Compare field layout that produced this run (older partials may omit it). */
	fieldLayout?: 'team' | 'mob' | 'h2h';
	ci95: [number, number];
	winRateUma1: number; winRateUma2: number; tieRate: number;
	placing1: number[]; placing2: number[];
	hpEmptyRate1: number; hpEmptyRate2: number;
	/** Where HP ran out (whole metres to go → races); older partials omit these. */
	hpEmptyLeft1?: number[]; hpEmptyLeft2?: number[];
	hpSurvivalN1?: number; hpSurvivalN2?: number;
	fullSpurtRate1?: number; fullSpurtRate2?: number;
	rushingRate1: number; rushingRate2: number;
	methodCounts: { frames: number; 'delta-speed': number; 'delta-avg': number; tie: number };
	seedErrors: number;
	jobErrors: Array<{ jobId: string; error: string }>;
	threads: number;
	elapsedMs: number;
	distanceM: number;
	sampleCount: number;
	doneSeeds: number;
	own?: [RunnerTally, RunnerTally];
	skills?: [string[], string[]];
	team?: { tallies: [FieldTally, FieldTally]; teamOfSlot: number[]; runnerSkills: string[][] };
}

// ============================================
// UTILITY FUNCTIONS
// ============================================

function formatTime(seconds: number): string {
	const minutes = Math.floor(seconds / 60);
	const remainingSeconds = seconds % 60;
	return `${minutes}:${remainingSeconds.toFixed(3).padStart(6, '0')}`;
}

function formatBashin(bashin: number): string {
	const sign = bashin >= 0 ? '+' : '';
	return `${sign}${bashin.toFixed(2)}L`;
}

/** Aggregated finish-margin stats (min/max/mean/median). Sorts defensively —
 *  the engine's margin array arrives in chunk-arrival order, not sorted.
 *  Exported so the Race Summary drawer headline reads the same aggregated
 *  median the summary tiles report (app-v2.tsx). */
export function calcStats(results: number[]) {
	if (results.length === 0) return { min: 0, max: 0, mean: 0, median: 0 };
	const sorted = [...results].sort((a, b) => a - b);
	const min = sorted[0];
	const max = sorted[sorted.length - 1];
	const mean = sorted.reduce((a, b) => a + b, 0) / sorted.length;
	const mid = Math.floor(sorted.length / 2);
	const median = sorted.length % 2 === 0
		? (sorted[mid - 1] + sorted[mid]) / 2
		: sorted[mid];
	return { min, max, mean, median };
}

function getFinishTime(snapshot: RaceSnapshot, umaIndex: 0 | 1): number {
	const times = snapshot.t[umaIndex];
	return times[times.length - 1] || 0;
}

function getMaxVelocity(snapshot: RaceSnapshot, umaIndex: 0 | 1): number {
	return Math.max(...snapshot.v[umaIndex]);
}

// ============================================
// COMPONENTS
// ============================================

interface ResultsSummaryProps {
	stats: { min: number; max: number; mean: number; median: number };
	samples: number;
	displayRun: 'mean' | 'median' | 'min' | 'max';
}

function ResultsSummary({ stats, samples, displayRun }: ResultsSummaryProps) {
	return (
		<>
		<div class="v2-results-summary" title="Finish margin in lengths: + Uma 2 ahead, - Uma 1 ahead">
			<div class={`v2-results-stat${displayRun === 'min' ? ' highlight' : ''}`}>
				<span class="v2-results-stat-label">Min</span>
				<span class="v2-results-stat-value uma1">{formatBashin(stats.min)}</span>
			</div>
			<div class={`v2-results-stat${displayRun === 'max' ? ' highlight' : ''}`}>
				<span class="v2-results-stat-label">Max</span>
				<span class="v2-results-stat-value uma2">{formatBashin(stats.max)}</span>
			</div>
			<div class={`v2-results-stat${displayRun === 'mean' ? ' highlight' : ''}`}>
				<span class="v2-results-stat-label">Mean</span>
				<span class="v2-results-stat-value">{formatBashin(stats.mean)}</span>
			</div>
			<div class={`v2-results-stat${displayRun === 'median' ? ' highlight' : ''}`}>
				<span class="v2-results-stat-label">Median</span>
				<span class="v2-results-stat-value">{formatBashin(stats.median)}</span>
			</div>
			<div class="v2-results-stat muted">
				<span class="v2-results-stat-label">Samples</span>
				<span class="v2-results-stat-value">{samples}</span>
			</div>
		</div>
		<div class="v2-results-sign-note">Finish margin in lengths: + means Uma 2 finished ahead, - means Uma 1 did.</div>
		</>
	);
}

interface HistogramProps {
	results: number[];
	width?: number;
	height?: number;
	markerValue?: number;
}

function Histogram({ results, width = 400, height = 100, markerValue }: HistogramProps) {
	const { bins, maxCount } = useMemo(() => {
		if (results.length === 0) return { bins: [], maxCount: 0 };

		// A loop, not Math.min(...results): spreading over ~130k margins overflows the call stack.
		let min = Infinity, max = -Infinity;
		for (const v of results) { if (v < min) min = v; if (v > max) max = v; }
		const range = max - min || 1;
		const binCount = 30;
		const binWidth = range / binCount;

		const bins: { start: number; end: number; count: number }[] = [];
		for (let i = 0; i < binCount; i++) {
			bins.push({
				start: min + i * binWidth,
				end: min + (i + 1) * binWidth,
				count: 0
			});
		}

		results.forEach(val => {
			const idx = Math.min(Math.floor((val - min) / binWidth), binCount - 1);
			bins[idx].count++;
		});

		const maxCount = Math.max(...bins.map(b => b.count));
		return { bins, maxCount };
	}, [results]);

	if (bins.length === 0) {
		return <div class="v2-histogram-empty">No data</div>;
	}

	const barWidth = width / bins.length;
	const padding = 2;

	return (
		<svg class="v2-histogram" width={width} height={height} viewBox={`0 0 ${width} ${height}`}>
			{bins.map((bin, i) => {
				const barHeight = maxCount > 0 ? (bin.count / maxCount) * (height - 20) : 0;
				const isPositive = bin.start >= 0;
				return (
					<rect
						key={i}
						x={i * barWidth + padding / 2}
						y={height - 20 - barHeight}
						width={barWidth - padding}
						height={barHeight}
						class={isPositive ? 'uma2' : 'uma1'}
					/>
				);
			})}
			{/* Zero line */}
			{bins[0].start < 0 && bins[bins.length - 1].end > 0 && (
				<line
					x1={((-bins[0].start) / (bins[bins.length - 1].end - bins[0].start)) * width}
					y1={0}
					x2={((-bins[0].start) / (bins[bins.length - 1].end - bins[0].start)) * width}
					y2={height - 20}
					class="zero-line"
				/>
			)}
			{/* Marker line for selected run */}
			{markerValue !== undefined && bins.length > 0 && (() => {
				const minVal = bins[0].start;
				const maxVal = bins[bins.length - 1].end;
				const range = maxVal - minVal;
				if (range > 0 && markerValue >= minVal && markerValue <= maxVal) {
					const x = ((markerValue - minVal) / range) * width;
					return (
						<line
							x1={x}
							y1={0}
							x2={x}
							y2={height - 20}
							class="marker-line"
						/>
					);
				}
				return null;
			})()}
			{/* X axis labels */}
			<text x={5} y={height - 5} class="axis-label">{bins[0].start.toFixed(1)}L</text>
			<text x={width - 5} y={height - 5} class="axis-label" text-anchor="end">{bins[bins.length - 1].end.toFixed(1)}L</text>
		</svg>
	);
}

interface UmaStatsCardProps {
	label: string;
	snapshot: RaceSnapshot;
	umaIndex: 0 | 1;
	staminaStats: UmaStaminaStats;
	allruns: AllRunsData;
	colorClass: 'uma1' | 'uma2';
}

function UmaStatsCard({ label, snapshot, umaIndex, staminaStats, allruns, colorClass }: UmaStatsCardProps) {
	const finishTime = getFinishTime(snapshot, umaIndex);
	const maxSpeed = getMaxVelocity(snapshot, umaIndex);
	const startDelay = snapshot.sdly[umaIndex];
	// Engine v1 (vendored upstream) simulates position keep and kakari but emits no
	// cross-run aggregates, so `allruns` is absent there. Fall back to zeroed stats: the
	// mechanics block below is frequency-gated and simply doesn't render.
	const NO_STATS = {frequency: 0, mean: 0} as any;
	// v1 reports no spurt/stamina aggregates either; show em-dashes rather than crashing.
	const stamina = staminaStats ?? {fullSpurtRate: NaN, staminaSurvivalRate: NaN} as any;
	const rushed = allruns?.rushed?.[umaIndex] ?? NO_STATS;
	const leadComp = allruns?.leadCompetition?.[umaIndex] ?? NO_STATS;
	const duel = allruns?.competeFight?.[umaIndex] ?? NO_STATS;

	// Get skill activations from the snapshot
	const skillActivations = snapshot.sk[umaIndex];

	// The scoreboard time, the same figure the Race Summary drawer prints.
	const displayedFinishTime = finishTime * DISPLAYED_TIME_SCALE;

	return (
		<div class={`v2-uma-stats-card ${colorClass}`}>
			<div class="v2-uma-stats-header">
				<span class="v2-uma-stats-label">{label}</span>
			</div>

			<div class="v2-uma-stats-details">
				{/* Primary stats row */}
				<div class="v2-stats-primary">
					<div class="v2-stat-item">
						<Clock size={14} />
						<span class="value">{formatTime(displayedFinishTime)}</span>
						<span class="label">Finish</span>
					</div>
					<div class="v2-stat-item">
						<Zap size={14} />
						<span class="value">{maxSpeed.toFixed(2)}</span>
						<span class="label">Max m/s</span>
					</div>
					<div class="v2-stat-item">
						<Heart size={14} />
						<span class="value">{Number.isNaN(stamina.fullSpurtRate) ? '—' : stamina.fullSpurtRate.toFixed(0) + '%'}</span>
						<span class="label">Full Spurt</span>
					</div>
					<div class="v2-stat-item">
						<Shield size={14} />
						<span class="value">{Number.isNaN(stamina.staminaSurvivalRate) ? '—' : stamina.staminaSurvivalRate.toFixed(1) + '%'}</span>
						<span class="label">HP Survival</span>
					</div>
				</div>

				{/* Secondary stats */}
				<div class="v2-stats-secondary">
					<div class="v2-stat-row">
						<span class="label">Start Delay</span>
						<span class="value">{startDelay.toFixed(3)}s</span>
					</div>
				</div>

				{/* Race mechanics */}
				{(rushed.frequency > 0 || leadComp.frequency > 0 || duel.frequency > 0) && (
					<div class="v2-mechanics-section">
						<h4>Race Mechanics</h4>
						<div class="v2-stats-secondary">
							{rushed.frequency > 0 && (
								<div class="v2-stat-row">
									<span class="label">
										<TrendingUp size={12} /> Rushed
									</span>
									<span class="value">{rushed.frequency.toFixed(1)}% ({rushed.mean.toFixed(0)}m)</span>
								</div>
							)}
							{leadComp.frequency > 0 && (
								<div class="v2-stat-row">
									<span class="label">
										<Flag size={12} /> Spot Struggle
									</span>
									<span class="value">{leadComp.frequency.toFixed(1)}%</span>
								</div>
							)}
							{duel.frequency > 0 && (
								<div class="v2-stat-row">
									<span class="label">
										<Swords size={12} /> Dueling
									</span>
									<span class="value">{duel.frequency.toFixed(1)}%</span>
								</div>
							)}
						</div>
					</div>
				)}

				{/* Skills */}
				{skillActivations && skillActivations.size > 0 && (
					<div class="v2-skills-section">
						<h4>Skills ({skillActivations.size})</h4>
						<div class="v2-skill-activations">
							{Array.from(skillActivations.entries()).map(([skillId, activations]) => {
								const roll = activations[0]?.[3];
								const rollLabel = roll != null ? (roll === 0 ? ' [0% drain]' : ` [-${(roll * 100).toFixed(0)}% HP]`) : '';
								return (
								<div key={skillId} class="v2-skill-activation">
									<span class="skill-id">{skillDisplayName(skillId)}</span>
									<span class="skill-pos">
										{activations[0]?.[0]?.toFixed(0)}m – {activations[0]?.[1]?.toFixed(0)}m{activations[0]?.[1] !== -1 && activations[0]?.[2] != null && ` (${activations[0][2].toFixed(1)}s)`}{rollLabel}
									</span>
								</div>
								);
							})}
						</div>
					</div>
				)}
			</div>
		</div>
	);
}

// ============================================
// GLOBALSIM EXTENSION BLOCK (Phase 4)
// ============================================

function pct(x: number): string {
	return Number.isFinite(x) ? `${(x * 100).toFixed(1)}%` : '—';
}

const ORDINAL = (k: number) => `${k + 1}${k === 0 ? 'st' : k === 1 ? 'nd' : k === 2 ? 'rd' : 'th'}`;

/** How often an uma finished in each place, one bar per racer. */
function PlacingBars({ label, counts, colorClass }: { label: string; counts: number[]; colorClass: string }) {
	const total = counts.reduce((a, b) => a + b, 0) || 1;
	const max = Math.max(1, ...counts);
	return (
		<div className={`v2-gs-placing ${colorClass}`}>
			<span className="v2-gs-placing-label">{label}</span>
			<div className={`v2-gs-placing-bars${counts.length > 9 ? ' many' : ''}`} style={{ '--places': counts.length } as any}>
				{counts.map((c, i) => (
					<div key={i} className="v2-gs-placing-bar" title={`${ORDINAL(i)}: ${c.toLocaleString()} race${c === 1 ? '' : 's'} (${pct(c / total)})`}>
						<span className="v2-gs-placing-n">{c > 0 ? pct(c / total) : ''}</span>
						<div className="v2-gs-placing-track"><div className="v2-gs-placing-fill" style={{ height: `${Math.round((c / max) * 100)}%` }} /></div>
						<span className="v2-gs-placing-k">{ORDINAL(i)}</span>
					</div>
				))}
			</div>
		</div>
	);
}

/** One stat tile: a label and one value, or one value per uma. */
function GsTile({ label, children, tone, wide, note }: { label: ComponentChildren; children: ComponentChildren; tone?: 'positive' | 'negative'; wide?: boolean; note?: ComponentChildren }) {
	return (
		<div class={`v2-gs-tile${tone ? ` ${tone}` : ''}${wide ? ' wide' : ''}`}>
			<span class="v2-gs-tile-label">{label}</span>
			<span class="v2-gs-tile-value">{children}</span>
			{note && <span class="v2-gs-tile-note">{note}</span>}
		</div>
	);
}

/** The HP survival tile's distance from the finish, kept per browser. */
const SURVIVAL_KEY = 'umalator_v2_hp_survival_m';
const SURVIVAL_DEFAULT = 50;
function readSurvivalMetres(): number {
	try {
		const v = Number(localStorage.getItem(SURVIVAL_KEY));
		return Number.isFinite(v) && v >= 0 && localStorage.getItem(SURVIVAL_KEY) !== null ? v : SURVIVAL_DEFAULT;
	} catch { return SURVIVAL_DEFAULT; }
}

function GlobalSimStatsBlock({ gs, isRunning }: { gs: GlobalSimStats; isRunning: boolean }) {
	const fmtL = (x: number) => Number.isFinite(x) ? `${x >= 0 ? '+' : ''}${x.toFixed(2)}` : '—';
	const ciTone = gs.ci95[0] > 0 ? 'positive' : gs.ci95[1] < 0 ? 'negative' : undefined;
	const [survivalM, setSurvivalM] = useState(readSurvivalMetres);
	const onSurvivalInput = (e: Event) => {
		const v = Math.round(Number((e.target as HTMLInputElement).value));
		if (!Number.isFinite(v) || v < 0) return;
		const m = Math.min(v, Math.max(0, Math.round(gs.distanceM)));
		setSurvivalM(m);
		try { localStorage.setItem(SURVIVAL_KEY, String(m)); } catch { /* private mode */ }
	};
	const survival = (left: number[] | undefined, n: number | undefined) => left && n != null ? hpSurvivalRate(left, n, survivalM) : NaN;
	const hasSpurt = Number.isFinite(gs.fullSpurtRate1 ?? NaN) || Number.isFinite(gs.fullSpurtRate2 ?? NaN);
	const racers = gs.placing1.length;
	const layoutNote = gs.fieldLayout === 'h2h'
		? `Head-to-head: both umas in every race + ${racers - 2} mob${racers === 3 ? '' : 's'}, mirrored gate pairs; margin = averaged finish difference.`
		: gs.fieldLayout === 'team'
			? 'Team (3v3v3): each uma races its own race with the same teammates and rivals; margin = full-field finish difference.'
			: `${racers}-racer field; margin = full-field finish difference.`;
	return (
		<div className="v2-gs-card">
			<div className="v2-gs-card-header">
				<Flag size={15} />
				<span>Full-field race stats</span>
				<span className="v2-gs-progress">
					{isRunning
						? `${gs.doneSeeds.toLocaleString()} / ${gs.sampleCount.toLocaleString()} pairs · ${gs.threads} threads`
						: gs.elapsedMs > 0 ? `${(gs.elapsedMs / 1000).toFixed(1)} s · ${gs.threads} threads` : ''}
				</span>
			</div>
			<div className="v2-gs-tiles">
				<GsTile label="Uma 1 ahead"><span class="uma1">{pct(gs.winRateUma1)}</span></GsTile>
				<GsTile label="Uma 2 ahead"><span class="uma2">{pct(gs.winRateUma2)}</span></GsTile>
				{/* A tie is a pair of bit-identical races: on that seed the two builds'
				    difference never touched the race (a skill that did not fire). Shown
				    only when a run has one. */}
				{gs.tieRate > 0 && <GsTile label="Ties">{pct(gs.tieRate)}</GsTile>}
				<GsTile label="Mean margin · 95% CI" tone={ciTone} wide>
					{Number.isFinite(gs.ci95[0]) ? <>{fmtL(gs.ci95[0])} <span class="v2-gs-tile-sep">to</span> {fmtL(gs.ci95[1])} <span class="v2-gs-tile-unit">L</span></> : '—'}
				</GsTile>
				{hasSpurt && (
					<GsTile label="Full spurt" wide><span class="uma1">{pct(gs.fullSpurtRate1 ?? NaN)}</span><span class="v2-gs-tile-sep">/</span><span class="uma2">{pct(gs.fullSpurtRate2 ?? NaN)}</span></GsTile>
				)}
				{gs.hpEmptyLeft1 ? (
					<GsTile
						wide
						label={<>HP lasted to{' '}
							<input
								type="number"
								class="v2-gs-tile-input"
								min={0}
								max={Math.round(gs.distanceM)}
								step={10}
								value={survivalM}
								onInput={onSurvivalInput}
								aria-label="Metres from the finish"
								title="HP running out this close to the finish still counts as lasting"
							/>{' '}m from the finish</>}
						note={<>HP ran out at all: {pct(gs.hpEmptyRate1)} / {pct(gs.hpEmptyRate2)}</>}
					>
						<span class="uma1">{pct(survival(gs.hpEmptyLeft1, gs.hpSurvivalN1))}</span><span class="v2-gs-tile-sep">/</span><span class="uma2">{pct(survival(gs.hpEmptyLeft2, gs.hpSurvivalN2))}</span>
					</GsTile>
				) : (
					<GsTile label="HP ran out" wide><span class="uma1">{pct(gs.hpEmptyRate1)}</span><span class="v2-gs-tile-sep">/</span><span class="uma2">{pct(gs.hpEmptyRate2)}</span></GsTile>
				)}
				<GsTile label="Rushed" wide><span class="uma1">{pct(gs.rushingRate1)}</span><span class="v2-gs-tile-sep">/</span><span class="uma2">{pct(gs.rushingRate2)}</span></GsTile>
			</div>
			<div className="v2-gs-placings">
				<span className="v2-gs-section-title">Finishing place</span>
				<PlacingBars label="Uma 1" counts={gs.placing1} colorClass="uma1" />
				<PlacingBars label="Uma 2" counts={gs.placing2} colorClass="uma2" />
			</div>
			{(gs.seedErrors > 0 || gs.jobErrors.length > 0) && (
				<div className="v2-gs-warn">
					{gs.seedErrors > 0 && <span>{gs.seedErrors} race(s) failed in the engine and were left out; </span>}
					{gs.jobErrors.length > 0 && <span>{gs.jobErrors.length} chunk(s) failed twice: {gs.jobErrors.slice(0, 2).map(j => j.error).join('; ')}</span>}
				</div>
			)}
			<div className="v2-gs-engine-line">
				<span>{gs.engineLine}</span>
				<span>{layoutNote} + means Uma 2 ahead.</span>
			</div>
		</div>
	);
}

// ============================================
// MAIN COMPONENT
// ============================================

interface V2ResultsPaneProps {
	results: CompareResults | null;
	isRunning: boolean;
	progress?: number;
	courseId?: string | number; // Keep for potential future use
	onRunSimulation?: () => void;
	displayRun: 'mean' | 'median' | 'min' | 'max';
	onDisplayRunChange: (run: 'mean' | 'median' | 'min' | 'max') => void;
	/** Who raced the Compare on screen (names and stats for the runner details). */
	roster?: CompareRoster | null;
	/** The umas, course, conditions or field changed since these results were run. */
	dirty?: boolean;
	/** Uma 1 and Uma 2 are the same build (the run's, or the current ones before a run). */
	sameUmas?: boolean;
	/** Opens the uma editor, from the same-build notice. */
	onEditUmas?: () => void;
}

/** Two identical builds tie every race, which a first run otherwise shows as a page of zeros. */
function SameUmasNotice({ onEditUmas }: { onEditUmas?: () => void }) {
	return (
		<div class="v2-opt-notice" role="status">
			Uma 1 and Uma 2 are the same build, so every race is a tie. Change one of them to compare.
			{onEditUmas && <> <button type="button" class="v2-link-btn" onClick={onEditUmas}>Edit umas</button></>}
		</div>
	);
}

export function V2ResultsPane({ results, isRunning, progress, onRunSimulation, displayRun, onDisplayRunChange, roster, dirty, sameUmas, onEditUmas }: V2ResultsPaneProps) {

	const stats = useMemo(() => {
		if (!results) return null;
		return calcStats(results.results);
	}, [results]);

	const currentSnapshot = useMemo(() => {
		if (!results) return null;
		switch (displayRun) {
			case 'min': return results.runData.minrun;
			case 'max': return results.runData.maxrun;
			case 'mean': return results.runData.meanrun;
			case 'median': return results.runData.medianrun;
		}
	}, [results, displayRun]);

	if (!results) {
		return (
			<div class="v2-results-pane v2-results-empty">
				{isRunning ? (
					<div class="v2-results-running">
						<div class="v2-results-spinner" />
						<span>Running simulation{progress ? ` ${progress}%` : '...'}</span>
					</div>
				) : (
					<div class="v2-results-start">
						{sameUmas && <SameUmasNotice onEditUmas={onEditUmas} />}
						{onRunSimulation && (
							<button class="v2-button v2-button-primary v2-button-md" onClick={onRunSimulation}>
								Run Simulation
							</button>
						)}
					</div>
				)}
			</div>
		);
	}

	return (
		<div class="v2-results-pane">
			{dirty && !isRunning && (
				<div class="v2-opt-notice warn" role="status">
					The umas, course, conditions or field changed since this run, so these results are for the old setup. Press RUN to update them.
				</div>
			)}
			{sameUmas && !isRunning && <SameUmasNotice onEditUmas={onEditUmas} />}
			{/* Summary stats */}
			<ResultsSummary stats={stats!} samples={results.results.length} displayRun={displayRun} />

			{/* Histogram */}
			<div class="v2-results-histogram">
				<Histogram results={results.results} width={500} height={80} markerValue={stats![displayRun]} />
			</div>

			{/* GlobalSim full-field stats (engine extension; absent for v1/v2) */}
			{results.globalsim && <GlobalSimStatsBlock gs={results.globalsim} isRunning={isRunning} />}

			{/* Team mode: the three teams; otherwise the two builds' places and skills */}
			{results.globalsim?.own && results.globalsim.skills && (
				results.globalsim.team
					? <TeamResults tallies={results.globalsim as any} roster={roster ?? null} />
					: <RunnerDetailsCard tallies={results.globalsim as any} roster={roster ?? null} />
			)}

			{/* Run selector */}
			<div class="v2-run-selector">
				<span class="label">Viewing:</span>
				{(['mean', 'median', 'min', 'max'] as const).map(run => (
					<button
						key={run}
						class={displayRun === run ? 'active' : ''}
						onClick={() => onDisplayRunChange(run)}
					>
						{run.charAt(0).toUpperCase() + run.slice(1)}
					</button>
				))}
			</div>

			{/* Per-uma stats */}
			{currentSnapshot && (
				<div class="v2-uma-stats-container">
					<UmaStatsCard
						label="Uma 1"
						snapshot={currentSnapshot}
						umaIndex={0}
						staminaStats={results.staminaStats?.uma1}
						allruns={results.runData.allruns}
						colorClass="uma1"
					/>
					<UmaStatsCard
						label="Uma 2"
						snapshot={currentSnapshot}
						umaIndex={1}
						staminaStats={results.staminaStats?.uma2}
						allruns={results.runData.allruns}
						colorClass="uma2"
					/>
				</div>
			)}

			{/* Race Summary Timeline - moved to separate drawer */}
			{/* Velocity Chart - moved to track overlay */}
		</div>
	);
}

/**
 * Compare's runner details, shared with Team mode.
 *
 * Every run keeps each runner's own places and skill activations
 * (engines/globalsim/field-stats.ts). RunnerDetailsCard lists the two Compare
 * builds with their win, podium and top-5 rates, and View details opens the
 * full picture: the exact placements and each skill's activation rate.
 *
 * Team mode reuses RunnerRow and RunnerDetails for each team's runners.
 *
 * Licensed under GPL-3.0-or-later
 */

import { h, Fragment } from 'preact';
import { useMemo, useState } from 'preact/hooks';
import { Trophy } from 'lucide-react';
import { HelpTip, Modal } from './components';
import { skillDisplayName } from './skill-name';
import { skillIconUrl, mobIconUrl } from './icon-urls';
import { umaDisplayName } from './trainee-card-preview';
import { STRATEGY_LABELS } from './uma-panel';
import type { UmaState } from './uma-state';
import { runnerAvgPlace, summarizeFieldByStyle, type RunnerTally } from './engines/globalsim/field-stats';
import { skillActivationNote } from './compare-display';
import { resolveBase } from '../../components/base-path';
import icons from '../../icons.json';
import skillmeta from '../../skill_meta.json';

/** Who raced the Compare on screen: both builds and the field's runners, as they were at the start. */
export interface CompareRoster {
	uma1: UmaState;
	uma2: UmaState;
	/** The field's runners, in field order (slot i + 1). */
	runners: UmaState[];
	layout: 'mob' | 'h2h';
}

/** The run's tallies (a structural mirror of compare.ts GlobalsimStatsBlock's fields). */
export interface CompareTallies {
	own: [RunnerTally, RunnerTally];
	field?: RunnerTally[];
	fieldSeeds?: number;
	fieldSeedLimit?: number | null;
	skills: [string[], string[]];
	/** Races where the skill activations were counted, when below own races. */
	activationRaces?: [number, number];
}

const STAT_LABELS: [keyof UmaState, string][] = [['speed', 'SPD'], ['stamina', 'STA'], ['power', 'POW'], ['guts', 'GUT'], ['wisdom', 'WIT']];

const pct = (n: number, d: number, digits = 0) => (d > 0 ? `${((n / d) * 100).toFixed(digits)}%` : '—');
const fmtPlace = (x: number) => (Number.isFinite(x) ? x.toFixed(2) : '–');
const sum = (a: number[], to = a.length) => a.slice(0, to).reduce((x, y) => x + y, 0);

/** A runner's portrait, or a mob icon when the build has no outfit. */
export function runnerPortrait(u: UmaState, seed: number): string {
	const own = u.outfitId ? resolveBase((icons as Record<string, string>)[u.outfitId]) : '';
	return own || mobIconUrl(seed * 79);
}

/** One runner to show: its build, the tally of its races and the skills it carried. */
export interface RunnerView {
	key: string;
	name: string;
	/** Small label beside the name: "Uma 1", "Teammate"… */
	tag?: string;
	/** Running style shown beside the name in field rows. */
	styleLabel?: string;
	uma: UmaState;
	portrait: string;
	tally: RunnerTally;
	/** Primary-race count for skill activation shares when below tally.races. */
	activationRaces?: number;
	skills: string[];
	colorClass?: string;
}

function StatLine({ uma }: { uma: UmaState }) {
	return (
		<div class="v2-cd-stats">
			{STAT_LABELS.map(([k, label]) => (
				<span key={label} class="v2-cd-stat"><span class="v2-cd-stat-label">{label}</span>{String(uma[k])}</span>
			))}
		</div>
	);
}

// ── Runner details (the full view) ───────────────────────────────────────────

export function RunnerDetails({ runner, onClose }: { runner: RunnerView | null; onClose: () => void }) {
	const t = runner?.tally;
	const rows = useMemo(() => {
		if (!runner || !t) return [];
		const ids = Array.from(new Set([...runner.skills, ...Object.keys(t.activated)]));
		return ids
			.map((id) => ({ id, n: t.activated[id] ?? 0 }))
			.sort((a, b) => b.n - a.n || skillDisplayName(a.id).localeCompare(skillDisplayName(b.id)));
	}, [runner, t]);
	if (!runner || !t) return null;
	const fired = rows.filter((r) => r.n > 0).length;
	const skillRaces = runner?.activationRaces ?? t.races;
	const activationNote = skillActivationNote(skillRaces, t.races);
	const maxPlace = Math.max(1, ...t.placing);
	return (
		<Modal isOpen onClose={onClose} title={runner.name} size="lg" className="v2-cd-modal">
			<div class="v2-cd-head">
				<img class="v2-cd-portrait lg" src={runner.portrait} alt="" />
				<div>
					<div class="v2-cd-sub">
						{runner.tag && <span class="v2-cd-tag">{runner.tag}</span>}
						{STRATEGY_LABELS[runner.uma.strategy] ?? runner.uma.strategy} · {runner.uma.surfaceAptitude}/{runner.uma.distanceAptitude}/{runner.uma.strategyAptitude}
					</div>
					<StatLine uma={runner.uma} />
				</div>
			</div>

			<div class="v2-cd-tiles">
				<div class="v2-cd-tile"><span class="v2-cd-tile-value">{pct(t.placing[0], t.races)}</span><span class="v2-cd-tile-label">Win</span></div>
				<div class="v2-cd-tile"><span class="v2-cd-tile-value">{pct(sum(t.placing, 3), t.races)}</span><span class="v2-cd-tile-label">Podium</span></div>
				<div class="v2-cd-tile"><span class="v2-cd-tile-value">{pct(sum(t.placing, 5), t.races)}</span><span class="v2-cd-tile-label">Top 5</span></div>
				<div class="v2-cd-tile muted"><span class="v2-cd-tile-value">{t.races.toLocaleString()}</span><span class="v2-cd-tile-label">Races</span></div>
			</div>

			<section class="v2-cd-section">
				<h4 class="v2-cd-section-title">Exact placements</h4>
				<div class={`v2-cd-places${t.placing.length > 9 ? ' many' : ''}`} style={{ '--places': t.placing.length } as any}>
					{t.placing.map((n, k) => (
						<div key={k} class="v2-cd-place" title={`${n.toLocaleString()} race${n === 1 ? '' : 's'}`}>
							<span class="v2-cd-place-pct">{pct(n, t.races)}</span>
							<div class="v2-cd-place-track"><div class={`v2-cd-place-fill ${runner.colorClass ?? ''}`} style={{ height: `${(n / maxPlace) * 100}%` }} /></div>
							<span class="v2-cd-place-k">{k + 1}{k === 0 ? 'st' : k === 1 ? 'nd' : k === 2 ? 'rd' : 'th'}</span>
							<span class="v2-cd-place-n">{n.toLocaleString()}</span>
						</div>
					))}
				</div>
			</section>

			<section class="v2-cd-section">
				<h4 class="v2-cd-section-title">
					Skill activations
					<span class="v2-cd-section-note" title={activationNote.title || undefined}>{fired} of {rows.length} activated · {activationNote.text}</span>
				</h4>
				{rows.length === 0 ? (
					<p class="v2-cd-empty">No skills.</p>
				) : (
					<div class="v2-cd-skills">
						{rows.map(({ id, n }) => {
							const src = skillIconUrl((skillmeta as Record<string, { iconId?: string }>)[id]?.iconId);
							const rate = skillRaces > 0 ? n / skillRaces : 0;
							return (
								<div key={id} class={`v2-cd-skill${n === 0 ? ' never' : ''}`}>
									{src ? <img src={src} alt="" /> : <span class="v2-cd-skill-icon-blank" />}
									<span class="v2-cd-skill-name">{skillDisplayName(id)}</span>
									<span class="v2-cd-skill-bar"><span style={{ width: `${rate * 100}%` }} /></span>
									<span class="v2-cd-skill-pct">{pct(n, skillRaces)}</span>
								</div>
							);
						})}
					</div>
				)}
			</section>
		</Modal>
	);
}

// ── A runner row (team columns and the two-build card) ───────────────────────

export function RunnerRow({ runner, share, shareLabel, place, onDetails }: { runner: RunnerView; share: string; shareLabel: string; place?: string; onDetails: () => void }) {
	return (
		<div class={`v2-cd-row ${runner.colorClass ?? ''}`}>
			<img class="v2-cd-portrait" src={runner.portrait} alt="" loading="lazy" />
			<div class="v2-cd-row-main">
				<div class="v2-cd-row-name">
					{runner.name}
					{runner.tag && <span class="v2-cd-tag">{runner.tag}</span>}
					{runner.styleLabel && <span class="v2-cd-row-style">{runner.styleLabel}</span>}
				</div>
				<StatLine uma={runner.uma} />
			</div>
			<div class="v2-cd-row-side">
				<div class="v2-cd-row-share" title={shareLabel}>
					<span class="v2-cd-row-share-value">{share}</span>
					<span class="v2-cd-row-share-label">{shareLabel}</span>
					{place && <span class="v2-cd-row-share-label">{place}</span>}
				</div>
				<button type="button" class="v2-cd-details-btn" onClick={onDetails}>Details</button>
			</div>
		</div>
	);
}

// ── Regular compare: the two builds ──────────────────────────────────────────

export function RunnerDetailsCard({ tallies, roster }: { tallies: CompareTallies; roster: CompareRoster | null }) {
	const [open, setOpen] = useState<RunnerView | null>(null);
	const [showAll, setShowAll] = useState(false);
	if (!roster) return null;
	const views: RunnerView[] = [0, 1].map((i) => {
		const uma = i === 0 ? roster.uma1 : roster.uma2;
		return {
			key: `uma${i + 1}`,
			name: umaDisplayName(uma.outfitId, `Uma ${i + 1}`),
			tag: `Uma ${i + 1}`,
			uma,
			portrait: runnerPortrait(uma, 90 + i),
			tally: tallies.own[i],
			activationRaces: tallies.activationRaces?.[i],
			skills: tallies.skills[i],
			colorClass: `uma${i + 1}`,
		};
	});
	const fieldTallies = tallies.field ?? [];
	const fieldEntries = roster.runners
		.map((uma, index) => ({ uma, index, tally: fieldTallies[index] }))
		.filter((e): e is { uma: UmaState; index: number; tally: RunnerTally } => !!e.tally && e.tally.races > 0);
	fieldEntries.sort((a, b) => {
		const winA = a.tally.races > 0 ? a.tally.placing[0] / a.tally.races : 0;
		const winB = b.tally.races > 0 ? b.tally.placing[0] / b.tally.races : 0;
		const placeA = runnerAvgPlace(a.tally);
		const placeB = runnerAvgPlace(b.tally);
		return winB - winA || (Number.isFinite(placeA) && Number.isFinite(placeB) ? placeA - placeB : 0) || a.index - b.index;
	});
	const fieldViews: RunnerView[] = fieldEntries.map(({ uma, index, tally }) => ({
		key: `field-${index}`,
		name: umaDisplayName(uma.outfitId, 'Mob'),
		tag: `Runner ${index + 1}`,
		styleLabel: STRATEGY_LABELS[uma.strategy] ?? uma.strategy,
		uma,
		portrait: runnerPortrait(uma, index),
		tally,
		skills: uma.skills,
	}));
	const styles = summarizeFieldByStyle(fieldEntries.map(({ uma, tally }) => ({ strategy: uma.strategy, tally })));
	const fieldRaces = fieldViews.reduce((m, v) => Math.max(m, v.tally.races), 0);
	const fieldSize = roster.runners.length + 1;
	const lastRunner = roster.runners[roster.runners.length - 1];
	const lastLabel = lastRunner
		? `Runner ${roster.runners.length} (${umaDisplayName(lastRunner.outfitId, 'Mob')})`
		: `Runner ${roster.runners.length}`;
	const racedLine = roster.layout === 'h2h'
		? `From the head-to-head races with Uma 1 and Uma 2 together. ${lastLabel} sits out.`
		: 'From the races with Uma 1 and with Uma 2 together.';
	const raceLine = `Each runner's numbers cover ${fieldRaces.toLocaleString('en-US')} races.`;
	const limitLine = tallies.fieldSeedLimit != null
		? ` Only the first ${tallies.fieldSeedLimit.toLocaleString('en-US')} samples include the other umas.`
		: '';
	const visibleViews = showAll ? fieldViews : fieldViews.slice(0, 8);
	const showField = fieldViews.length > 0 && styles.length > 0;
	return (
		<div class="v2-cd-card">
			<div class="v2-cd-card-header">
				<Trophy size={15} />
				<span>Placements and skill activations</span>
			</div>
			<div class="v2-cd-pair">
				{views.map((v) => (
					<RunnerRow
						key={v.key}
						runner={v}
						share={pct(v.tally.placing[0], v.tally.races)}
						shareLabel="win"
						onDetails={() => setOpen(v)}
					/>
				))}
			</div>
			{showField && (
				<section class="v2-cd-field">
					<div class="v2-cd-field-head">
						<h4 class="v2-cd-section-title">By running style</h4>
						<span class="v2-opt-muted">Chance 1 in {fieldSize} ({pct(1, fieldSize, 1)})</span>
						<HelpTip ariaLabel="About field umas">
							<p>These are the field's umas, not your builds. The numbers also depend on each runner's stats and skills, so a fair style test needs runners with equal builds.</p>
						</HelpTip>
					</div>
					<div class="v2-league-table-wrap">
						<table class="v2-league-table v2-cd-style-table">
							<thead>
								<tr>
									<th class="name">Style</th>
									<th>Umas</th>
									<th>Win rate</th>
									<th>Podium</th>
									<th>Avg place</th>
								</tr>
							</thead>
							<tbody>
								{styles.map((row) => (
									<tr key={row.strategy}>
										<td class="name">{STRATEGY_LABELS[row.strategy] ?? row.strategy}</td>
										<td>{row.umas}</td>
										<td>{pct(row.wins, row.races, 1)}</td>
										<td>{pct(row.podium, row.races, 1)}</td>
										<td>{fmtPlace(row.avgPlace)}</td>
									</tr>
								))}
							</tbody>
						</table>
					</div>
					<h4 class="v2-cd-section-title v2-cd-field-sub">Other umas</h4>
					<div class="v2-cd-field-list">
						{visibleViews.map((v) => (
							<RunnerRow
								key={v.key}
								runner={v}
								share={pct(v.tally.placing[0], v.tally.races, 1)}
								shareLabel="win"
								place={`Avg place ${fmtPlace(runnerAvgPlace(v.tally))}`}
								onDetails={() => setOpen(v)}
							/>
						))}
					</div>
					{fieldViews.length > 8 && (
						<button
							type="button"
							class="v2-cd-show-all"
							aria-expanded={showAll}
							onClick={() => setShowAll(!showAll)}
						>
							{showAll ? 'Show fewer' : `Show all ${fieldViews.length}`}
						</button>
					)}
					<div class="v2-cd-card-note v2-cd-field-note">{racedLine} {raceLine}{limitLine}</div>
				</section>
			)}
			<RunnerDetails runner={open} onClose={() => setOpen(null)} />
		</div>
	);
}



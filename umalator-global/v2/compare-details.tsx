/**
 * Compare's runner details and team results.
 *
 * Every Compare keeps Uma 1's and Uma 2's own places and skill activations
 * (engines/globalsim/field-stats.ts). RunnerDetailsCard lists the two builds
 * with their win, podium and top-5 rates, and View details opens the full
 * picture: the exact placements and each skill's activation rate.
 *
 * In team mode (3v3v3) the races also count the whole field, and TeamResults
 * shows the three teams side by side: each team's win rate, each runner's
 * share of the wins, and the same details for every runner.
 *
 * Licensed under GPL-3.0-or-later
 */

import { h, Fragment } from 'preact';
import { useMemo, useState } from 'preact/hooks';
import { Trophy, Users } from 'lucide-react';
import { Modal } from './components';
import { skillDisplayName } from './skill-name';
import { skillIconUrl, mobIconUrl } from './icon-urls';
import { umaDisplayName } from './trainee-card-preview';
import { STRATEGY_LABELS } from './uma-panel';
import type { UmaState } from './uma-state';
import type { RunnerTally, FieldTally } from './engines/globalsim/field-stats';
import { resolveBase } from '../../components/base-path';
import icons from '../../icons.json';
import skillmeta from '../../skill_meta.json';

/** Who raced the Compare on screen: both builds and the field's runners, as they were at the start. */
export interface CompareRoster {
	uma1: UmaState;
	uma2: UmaState;
	/** The field's runners, in field order (slot i + 1). */
	runners: UmaState[];
	layout: 'team' | 'mob' | 'h2h';
}

/** The run's tallies (a structural mirror of compare.ts GlobalsimStatsBlock's fields). */
export interface CompareTallies {
	own: [RunnerTally, RunnerTally];
	skills: [string[], string[]];
	team?: {
		tallies: [FieldTally, FieldTally];
		teamOfSlot: number[];
		runnerSkills: string[][];
	};
}

const TEAM_NAMES = ['Your team', 'Rival A', 'Rival B'];
const STAT_LABELS: [keyof UmaState, string][] = [['speed', 'SPD'], ['stamina', 'STA'], ['power', 'POW'], ['guts', 'GUT'], ['wisdom', 'WIT']];

const pct = (n: number, d: number, digits = 0) => (d > 0 ? `${((n / d) * 100).toFixed(digits)}%` : '—');
const sum = (a: number[], to = a.length) => a.slice(0, to).reduce((x, y) => x + y, 0);

function portrait(u: UmaState, seed: number): string {
	const own = u.outfitId ? resolveBase((icons as Record<string, string>)[u.outfitId]) : '';
	return own || mobIconUrl(seed * 79);
}

/** One runner to show: its build, the tally of its races and the skills it carried. */
interface RunnerView {
	key: string;
	name: string;
	/** Small label beside the name: "Uma 1", "Teammate"… */
	tag?: string;
	uma: UmaState;
	portrait: string;
	tally: RunnerTally;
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

function RunnerDetails({ runner, onClose }: { runner: RunnerView | null; onClose: () => void }) {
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
					<span class="v2-cd-section-note">{fired} of {rows.length} activated · share of races</span>
				</h4>
				{rows.length === 0 ? (
					<p class="v2-cd-empty">No skills.</p>
				) : (
					<div class="v2-cd-skills">
						{rows.map(({ id, n }) => {
							const src = skillIconUrl((skillmeta as Record<string, { iconId?: string }>)[id]?.iconId);
							const rate = t.races > 0 ? n / t.races : 0;
							return (
								<div key={id} class={`v2-cd-skill${n === 0 ? ' never' : ''}`}>
									{src ? <img src={src} alt="" /> : <span class="v2-cd-skill-icon-blank" />}
									<span class="v2-cd-skill-name">{skillDisplayName(id)}</span>
									<span class="v2-cd-skill-bar"><span style={{ width: `${rate * 100}%` }} /></span>
									<span class="v2-cd-skill-pct">{pct(n, t.races)}</span>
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

function RunnerRow({ runner, share, shareLabel, onDetails }: { runner: RunnerView; share: string; shareLabel: string; onDetails: () => void }) {
	return (
		<div class={`v2-cd-row ${runner.colorClass ?? ''}`}>
			<img class="v2-cd-portrait" src={runner.portrait} alt="" loading="lazy" />
			<div class="v2-cd-row-main">
				<div class="v2-cd-row-name">
					{runner.name}
					{runner.tag && <span class="v2-cd-tag">{runner.tag}</span>}
				</div>
				<StatLine uma={runner.uma} />
			</div>
			<div class="v2-cd-row-share" title={shareLabel}>
				<span class="v2-cd-row-share-value">{share}</span>
				<span class="v2-cd-row-share-label">{shareLabel}</span>
			</div>
			<button type="button" class="v2-cd-details-btn" onClick={onDetails}>Details</button>
		</div>
	);
}

// ── Regular compare: the two builds ──────────────────────────────────────────

export function RunnerDetailsCard({ tallies, roster }: { tallies: CompareTallies; roster: CompareRoster | null }) {
	const [open, setOpen] = useState<RunnerView | null>(null);
	if (!roster) return null;
	const views: RunnerView[] = [0, 1].map((i) => {
		const uma = i === 0 ? roster.uma1 : roster.uma2;
		return {
			key: `uma${i + 1}`,
			name: umaDisplayName(uma.outfitId, `Uma ${i + 1}`),
			tag: `Uma ${i + 1}`,
			uma,
			portrait: portrait(uma, 90 + i),
			tally: tallies.own[i],
			skills: tallies.skills[i],
			colorClass: `uma${i + 1}`,
		};
	});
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
			<RunnerDetails runner={open} onClose={() => setOpen(null)} />
		</div>
	);
}

// ── Team mode: the three teams ───────────────────────────────────────────────

export function TeamResults({ tallies, roster }: { tallies: CompareTallies; roster: CompareRoster | null }) {
	const [build, setBuild] = useState<0 | 1>(0);
	const [open, setOpen] = useState<RunnerView | null>(null);
	const team = tallies.team;
	if (!team || !roster) return null;
	const field = team.tallies[build];
	const other = team.tallies[build === 0 ? 1 : 0];
	const you = build === 0 ? roster.uma1 : roster.uma2;

	const view = (slot: number): RunnerView => {
		const uma = slot === 0 ? you : roster.runners[slot - 1];
		const teamOf = team.teamOfSlot[slot];
		return {
			key: `slot${slot}`,
			name: umaDisplayName(uma.outfitId, slot === 0 ? `Uma ${build + 1}` : `Runner ${slot} · ${STRATEGY_LABELS[uma.strategy] ?? uma.strategy}`),
			tag: slot === 0 ? `You · Uma ${build + 1}` : teamOf === 0 ? 'Teammate' : undefined,
			uma,
			portrait: portrait(uma, slot === 0 ? 90 + build : slot - 1),
			tally: field.runners[slot],
			skills: slot === 0 ? tallies.skills[build] : team.runnerSkills[slot - 1] ?? [],
			colorClass: slot === 0 ? `uma${build + 1}` : undefined,
		};
	};

	return (
		<div class="v2-cd-card v2-cd-teams">
			<div class="v2-cd-card-header">
				<Users size={15} />
				<span>Team win rate</span>
				<span class="v2-cd-card-note">{field.races.toLocaleString()} races</span>
				<div class="v2-mode-toggle v2-cd-build-toggle" role="group" aria-label="Build in your slot">
					<button type="button" class={build === 0 ? 'active' : ''} onClick={() => setBuild(0)}>Uma 1</button>
					<button type="button" class={build === 1 ? 'active' : ''} onClick={() => setBuild(1)}>Uma 2</button>
				</div>
			</div>
			<div class="v2-cd-team-grid">
				{[0, 1, 2].map((t) => {
					const slots = team.teamOfSlot.map((tt, s) => (tt === t ? s : -1)).filter((s) => s >= 0);
					return (
						<div key={t} class={`v2-cd-team team-${t}`}>
							<div class="v2-cd-team-head">
								<span class="v2-cd-team-name">{TEAM_NAMES[t]}</span>
								<span class="v2-cd-team-pct">{pct(field.teamWins[t], field.races)}</span>
							</div>
							{slots.map((s) => {
								const v = view(s);
								return (
									<RunnerRow
										key={v.key}
										runner={v}
										share={pct(v.tally.placing[0], v.tally.races)}
										shareLabel="of races won"
										onDetails={() => setOpen(v)}
									/>
								);
							})}
							{t === 0 && (
								<div class="v2-cd-team-vs">With Uma {build === 0 ? 2 : 1} instead: {pct(other.teamWins[0], other.races)}</div>
							)}
						</div>
					);
				})}
			</div>
			<RunnerDetails runner={open} onClose={() => setOpen(null)} />
		</div>
	);
}

/**
 * Team mode: format, saved teams, run setup and results.
 *
 * The pane owns no run state. The app keeps the teams, ticked ids, run and
 * the last finished setup, so switching modes or reloading does not lose them.
 *
 * Licensed under GPL-3.0-or-later
 */

import { h, Fragment } from 'preact';
import { createPortal } from 'preact/compat';
import { useState } from 'preact/hooks';
import { ChevronDown, ChevronRight, Copy, Pencil, Plus, Trash2, Users } from 'lucide-react';
import { Button, CustomSelect, HelpTip, Modal, NumberInput, Tooltip } from './components';
import { themePortalRoot } from './components/portal-root';
import type { UmaState } from './uma-state';
import type { MobPreset } from './engines/globalsim/mobs';
import {
	MAX_RUNNERS_PER_TEAM, MAX_TEAMS_PER_RACE, MIN_RUNNERS_PER_TEAM, MIN_TEAMS_PER_RACE,
	RACES_PER_LINEUP_MAX, RACES_PER_LINEUP_MIN, TeamFormat, h2hOutcome, lineupCount, plannedRaceCount,
	runProblem, teamSizeProblem, tickLimitProblem,
} from './engines/globalsim/league';
import type { LeagueResults } from './engines/globalsim/league-run';
import type { LeagueTeam } from './league-teams';
import { planTeamsFromField, type FieldTeamPlan } from './league-teams';
import { mobRunnerToUma, type TeamPreset } from './team-presets';
import { RunnerDetails, RunnerRow, runnerPortrait, type RunnerView } from './compare-details';
import { runnerAvgPlace } from './engines/globalsim/field-stats';
import { umaDisplayName } from './trainee-card-preview';
import { STRATEGY_LABELS } from './uma-panel';

export interface TeamPaneProps {
	teams: LeagueTeam[];
	format: TeamFormat;
	formatNotice: string | null;
	racesPerLineup: number;
	ticked: Set<string>;
	results: LeagueResults | null;
	/** Latest partial result for progress counts. */
	live?: LeagueResults | null;
	/** Previous run's results while a new run runs. */
	previous?: boolean;
	/** The teams as the run started, in results index order. */
	roster: LeagueTeam[] | null;
	/** Win rate change by current team id, when the run compares to one. */
	changes: Record<string, number> | null;
	running: boolean;
	dirty: boolean;
	saveError: string | null;
	courseLabel: string;
	fields: TeamPreset[];
	builtins: Record<string, MobPreset>;
	onFormatChange: (change: { runnersPerTeam?: number; teamsPerRace?: number }) => void;
	onRacesChange: (value: number) => void;
	onTickToggle: (teamId: string, tick: boolean) => void;
	onNewTeam: () => void;
	onDuplicateTeam: (team: LeagueTeam) => void;
	onDeleteTeam: (team: LeagueTeam) => void;
	onPadTeam: (team: LeagueTeam) => void;
	onAddFromField: (value: string) => void;
	onEditTeam: (teamId: string, runnerIndex?: number) => void;
}

const pct = (x: number, digits = 1) => (Number.isFinite(x) ? `${(x * 100).toFixed(digits)}%` : '–');
const fmtPlace = (x: number) => (Number.isFinite(x) ? x.toFixed(2) : '–');
const signedPct = (x: number) => `${x >= 0 ? '+' : ''}${(x * 100).toFixed(1)}`;

function tickProblem(team: LeagueTeam, tickedCount: number, format: TeamFormat, racesPerLineup: number): string | null {
	const size = teamSizeProblem(team.runners.length, format.runnersPerTeam);
	if (size) return size;
	return tickLimitProblem(tickedCount + 1, format, racesPerLineup);
}

function planRunnerName(r: { runnerIndex: number; uma: UmaState }): string {
	const name = umaDisplayName(r.uma.outfitId, '');
	return name ? `Runner ${r.runnerIndex + 1} (${name})` : `Runner ${r.runnerIndex + 1}`;
}

export function TeamPane(props: TeamPaneProps) {
	const {
		teams, format, formatNotice, racesPerLineup, ticked, results, live, previous, roster, changes, running, dirty, saveError,
		courseLabel, fields, builtins, onFormatChange, onRacesChange, onTickToggle, onNewTeam,
		onDuplicateTeam, onDeleteTeam, onPadTeam, onAddFromField, onEditTeam,
	} = props;
	const [expanded, setExpanded] = useState<Set<number>>(() => new Set());
	const [openRunner, setOpenRunner] = useState<RunnerView | null>(null);
	const [preview, setPreview] = useState<{ value: string; name: string; plan: FieldTeamPlan } | null>(null);

	const fieldSource = (value: string): { name: string; runners: UmaState[] } | null => {
		if (value.startsWith('builtin:')) {
			const key = value.slice('builtin:'.length);
			const p = Object.prototype.hasOwnProperty.call(builtins, key) ? builtins[key] : null;
			return p ? { name: p.name, runners: p.runners.map(mobRunnerToUma) } : null;
		}
		if (value.startsWith('team:')) {
			const f = fields.find((x) => `team:${x.id}` === value);
			return f ? { name: f.name, runners: f.runners } : null;
		}
		return null;
	};

	const chosen = teams.filter((t) => ticked.has(t.id));
	const lineups = lineupCount(chosen.length, format.teamsPerRace);
	const races = plannedRaceCount(chosen.length, format, racesPerLineup);
	const issue = runProblem(chosen.length, format, racesPerLineup);
	const fieldOptions = [
		{ value: '', label: 'Add from field' },
		...Object.entries(builtins).map(([value, p]) => {
			const problem = planTeamsFromField(p.runners.map(mobRunnerToUma), format.runnersPerTeam).problem;
			return {
				value: `builtin:${value}`,
				label: problem ? `${p.name} (built-in): ${problem}` : `${p.name} (built-in)`,
				disabled: !!problem,
			};
		}),
		...fields.map((f) => {
			const problem = planTeamsFromField(f.runners, format.runnersPerTeam).problem;
			return {
				value: `team:${f.id}`,
				label: problem ? `${f.name}: ${problem}` : f.name,
				disabled: !!problem,
			};
		}),
	];
	const resultTeams = roster ?? teams;
	const maxRacers = MAX_TEAMS_PER_RACE;
	const racers = format.teamsPerRace * format.runnersPerTeam;
	const summary = `${format.teamsPerRace} teams of ${format.runnersPerTeam}, ${racers} umas per race. ${chosen.length} ticked, ${lineups.toLocaleString('en-US')} lineup${lineups === 1 ? '' : 's'}, ${races.toLocaleString('en-US')} races.`;
	const chance = results ? 1 / results.teamsPerRace : 1 / format.teamsPerRace;
	const stoppedEarly = !!results && !running && results.countedRaces < results.plannedRaces;

	const toggleExpanded = (teamIndex: number) => {
		setExpanded((prev) => {
			const next = new Set(prev);
			if (next.has(teamIndex)) next.delete(teamIndex);
			else next.add(teamIndex);
			return next;
		});
	};

	const runnerView = (teamIndex: number, runnerIndex: number, team: LeagueTeam): RunnerView | null => {
		const tally = results?.runners[teamIndex]?.[runnerIndex];
		const uma = team.runners[runnerIndex];
		if (!tally || !uma) return null;
		return {
			key: `${team.id}-${runnerIndex}`,
			name: umaDisplayName(uma.outfitId, `Uma ${runnerIndex + 1}`),
			tag: `Uma ${runnerIndex + 1}`,
			uma,
			portrait: runnerPortrait(uma, runnerIndex),
			tally,
			skills: uma.skills,
		};
	};

	const h2h = results && results.teamsPerRace > 2 ? results.headToHead : null;
	const h2hOrder = h2h ? results!.standings.map((row) => row.team) : [];

	return (
		<div class="v2-optimizer">
			<section class="v2-opt-card">
				<header class="v2-opt-card-header">
					<h2>Team race</h2>
					<span class="v2-opt-muted">{courseLabel}</span>
					<HelpTip ariaLabel="About team races">
						<h4>Team race</h4>
						<p>Each race has {format.teamsPerRace} teams of {format.runnersPerTeam}. At most {maxRacers} umas race, so raising one number can lower the other.</p>
						<p>Saved teams keep every uma. Umas past the first {format.runnersPerTeam} sit out.</p>
						<p>Every group of {format.teamsPerRace} ticked teams is a lineup. Each lineup runs {racesPerLineup} races.</p>
					</HelpTip>
				</header>
				<div class="v2-opt-fields">
					<NumberInput
						label="Umas per team"
						value={format.runnersPerTeam}
						min={MIN_RUNNERS_PER_TEAM}
						max={MAX_RUNNERS_PER_TEAM}
						stepper
						disabled={running}
						onChange={(v) => { if (v !== null) onFormatChange({ runnersPerTeam: v }); }}
					/>
					<NumberInput
						label="Teams per race"
						value={format.teamsPerRace}
						min={MIN_TEAMS_PER_RACE}
						max={MAX_TEAMS_PER_RACE}
						stepper
						disabled={running}
						onChange={(v) => { if (v !== null) onFormatChange({ teamsPerRace: v }); }}
					/>
					<NumberInput
						label="Races per lineup"
						value={racesPerLineup}
						min={RACES_PER_LINEUP_MIN}
						max={RACES_PER_LINEUP_MAX}
						stepper
						disabled={running}
						onChange={(v) => { if (v !== null) onRacesChange(v); }}
					/>
				</div>
				{issue
					? <div class="v2-opt-notice warn" role="status">{issue}</div>
					: <div class="v2-opt-muted">{summary}</div>}
				{formatNotice && <div class="v2-opt-notice" role="status">{formatNotice}</div>}
			</section>

			<section class="v2-opt-card">
				<header class="v2-opt-card-header">
					<h2>Teams</h2>
					<span class="v2-opt-muted">{teams.length} saved</span>
				</header>
				<div class="v2-team-toolbar">
					<Button variant="secondary" size="sm" icon={<Plus size={12} />} disabled={running} onClick={onNewTeam}>
						New team
					</Button>
					<CustomSelect
						value=""
						onChange={(v) => {
							if (typeof v !== 'string' || !v) return;
							const source = fieldSource(v);
							if (!source) return;
							const plan = planTeamsFromField(source.runners, format.runnersPerTeam);
							if (plan.problem) return;
							setPreview({ value: v, name: source.name, plan });
						}}
						options={fieldOptions}
						disabled={running}
						className="v2-team-select v2-league-field-select"
						ariaLabel="Add from field"
					/>
				</div>
				{saveError && <div class="v2-team-error" role="alert">{saveError}</div>}
				{teams.length === 0 ? (
					<div class="v2-results-placeholder">
						<Users size={36} />
						<span>No teams yet. Make one or add some from a field.</span>
					</div>
				) : (
					<div class="v2-league-teams">
						{teams.map((team) => {
							const on = ticked.has(team.id);
							const problem = on ? null : tickProblem(team, chosen.length, format, racesPerLineup);
							const limitProblem = on ? null : tickLimitProblem(chosen.length + 1, format, racesPerLineup);
							const missing = Math.max(0, format.runnersPerTeam - team.runners.length);
							const sitOut = Math.max(0, team.runners.length - format.runnersPerTeam);
							const racing = team.runners.slice(0, format.runnersPerTeam);
							const sitting = team.runners.slice(format.runnersPerTeam);
							return (
								<div key={team.id} class={`v2-league-team${on ? ' on' : ''}`}>
									<div class="v2-league-team-main v2-team-info">
										<label class="v2-league-team-pick" title={problem ?? (on ? 'Included in runs. Click to untick.' : 'Race this team')}>
											<input
												type="checkbox"
												checked={on}
												disabled={running || (!on && !!problem)}
												onChange={() => onTickToggle(team.id, !on)}
												aria-label={`Race ${team.name}`}
											/>
											<span class="v2-league-team-name">{team.name}</span>
										</label>
										<div class="v2-league-team-runners">
											{racing.map((u, i) => (
												<button
													type="button"
													key={i}
													class="v2-team-portrait-btn"
													title={`Edit ${umaDisplayName(u.outfitId, `Uma ${i + 1}`)} · ${STRATEGY_LABELS[u.strategy] ?? u.strategy}`}
													aria-label={`Edit ${team.name} uma ${i + 1}`}
													onClick={() => onEditTeam(team.id, i)}
												>
													<img src={runnerPortrait(u, i)} alt="" loading="lazy" />
												</button>
											))}
											{sitting.map((u, i) => (
												<button
													type="button"
													key={format.runnersPerTeam + i}
													class="v2-team-portrait-btn sit-out"
													title={`${umaDisplayName(u.outfitId, `Uma ${format.runnersPerTeam + i + 1}`)} sits out at ${format.runnersPerTeam} umas per team`}
													aria-label={`Edit ${team.name} uma ${format.runnersPerTeam + i + 1}`}
													onClick={() => onEditTeam(team.id, format.runnersPerTeam + i)}
												>
													<img src={runnerPortrait(u, format.runnersPerTeam + i)} alt="" loading="lazy" />
												</button>
											))}
										</div>
									</div>
									<div class="v2-team-actions">
										<Button variant="secondary" size="sm" icon={<Pencil size={12} />} disabled={running} onClick={() => onEditTeam(team.id)}>
											Edit
										</Button>
										<Button variant="secondary" size="sm" icon={<Copy size={12} />} disabled={running} onClick={() => onDuplicateTeam(team)}>
											Duplicate
										</Button>
										<Button variant="secondary" className="v2-team-delete-btn" size="sm" icon={<Trash2 size={12} />} disabled={running} onClick={() => onDeleteTeam(team)}>
											Delete
										</Button>
									</div>
									{missing > 0 && (
										<div class="v2-team-card-note">
											<span>Needs {missing} more uma{missing === 1 ? '' : 's'} ({team.runners.length} of {format.runnersPerTeam}).</span>
											<Button variant="secondary" size="sm" disabled={running} onClick={() => onPadTeam(team)}>
												Add {missing} uma{missing === 1 ? '' : 's'}
											</Button>
										</div>
									)}
									{sitOut > 0 && (
										<div class="v2-opt-muted v2-team-card-note">
											{sitOut} uma{sitOut === 1 ? '' : 's'} {sitOut === 1 ? 'sits' : 'sit'} out at {format.runnersPerTeam} umas per team.
										</div>
									)}
									{limitProblem && (
										<div class="v2-opt-muted v2-team-card-note">Can't tick: {limitProblem}</div>
									)}
								</div>
							);
						})}
					</div>
				)}
			</section>

			<section class="v2-opt-card v2-team-results">
				<header class="v2-opt-card-header">
					<h2>Results</h2>
					<span class="v2-opt-muted">Chance 1 in {results?.teamsPerRace ?? format.teamsPerRace} ({pct(chance)})</span>
					{results && <HelpTip ariaLabel="About team results">
						<h4>Team results</h4>
						<p>Win rate is the share of races won. The true rate is likely inside the 95% range.</p>
						<p>Open a team to see its umas. Their numbers cover every lineup the team raced.</p>
					</HelpTip>}
				</header>
				{running && (
					<>
						<div class="v2-opt-progress-head">
							<strong>Racing</strong>
							<span class="v2-opt-muted">
								{live ? `${live.countedRaces.toLocaleString('en-US')} of ${live.plannedRaces.toLocaleString('en-US')} races` : 'Starting...'}
							</span>
						</div>
						<div
							class={`v2-opt-progressbar${live ? '' : ' indeterminate'}`}
							role="progressbar"
							aria-valuemin={0}
							aria-valuemax={100}
							aria-valuenow={live ? Math.round((live.countedRaces / Math.max(1, live.plannedRaces)) * 100) : undefined}
						>
							<span style={{ width: live ? `${(live.countedRaces / Math.max(1, live.plannedRaces)) * 100}%` : '100%' }} />
						</div>
					</>
				)}
				{results ? (
					<>
						{previous && running && (
							<div class="v2-opt-notice" role="status">
								Results from the previous run.
							</div>
						)}
						{dirty && !running && (
							<div class="v2-opt-notice warn" role="status">
								Setup changed since this run. Press RUN to update.
							</div>
						)}
						{stoppedEarly && (
							<div class="v2-opt-notice" role="status">
								Stopped at {results.countedRaces.toLocaleString('en-US')} of {results.plannedRaces.toLocaleString('en-US')} races.
							</div>
						)}
						{results.droppedSkills > 0 && (
							<div class="v2-opt-notice">
								{results.droppedSkills} skill{results.droppedSkills === 1 ? '' : 's'} can't be simulated yet, so the teams raced without {results.droppedSkills === 1 ? 'it' : 'them'}.
							</div>
						)}
						<div class="v2-league-table-wrap">
							<table class="v2-league-table">
								<thead>
									<tr>
										<th>#</th>
										<th class="name">Team</th>
										<th>Win rate</th>
										<th>95% range</th>
										<th title="Average place of the team's best uma">Avg best place</th>
										<th title="Average place of all its umas">Avg place</th>
										<th>Races</th>
									</tr>
								</thead>
								<tbody>
									{results.standings.map((row) => {
										const team = resultTeams[row.team];
										const teamId = team?.id;
										const name = team?.name ?? results.teamNames[row.team] ?? `Team ${row.team + 1}`;
										const delta = teamId !== undefined && changes && !stoppedEarly ? changes[teamId] : undefined;
										const open = expanded.has(row.team);
										return (
											<Fragment key={row.team}>
												<tr class={row.winRate > chance ? 'above' : ''}>
													<td>{row.rank}</td>
													<td class="name">
														<button
															type="button"
															class="v2-team-expand"
															aria-expanded={open}
															title={name}
															onClick={() => toggleExpanded(row.team)}
														>
															{open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
															<span>{name}</span>
														</button>
													</td>
													<td class="winrate">
														{row.races > 0 ? pct(row.winRate) : '–'}
														{delta !== undefined && (
															<Tooltip content={`Win rate change from the previous run: ${signedPct(delta)}`}>
																<span class={`v2-team-delta${delta > 0 ? ' up' : delta < 0 ? ' down' : ''}`}>{signedPct(delta)}</span>
															</Tooltip>
														)}
													</td>
													<td class="muted">{row.races > 0 ? `${pct(row.ci95[0])} to ${pct(row.ci95[1])}` : '–'}</td>
													<td>{fmtPlace(row.avgBestPlace)}</td>
													<td>{fmtPlace(row.avgPlace)}</td>
													<td>{row.races.toLocaleString('en-US')}</td>
												</tr>
												{open && (
													<tr class="v2-team-expand-row">
														<td colspan={7}>
															{team ? (
																<div class="v2-team-expanded">
																	{Array.from({ length: results.runnersPerTeam }, (_, i) => runnerView(row.team, i, team))
																		.filter((v): v is RunnerView => v !== null)
																		.map((v) => (
																			<RunnerRow
																				key={v.key}
																				runner={v}
																				share={pct(v.tally.placing[0] / Math.max(1, v.tally.races))}
																				shareLabel="of races won"
																				place={`Avg place ${fmtPlace(runnerAvgPlace(v.tally))}`}
																				onDetails={() => setOpenRunner(v)}
																			/>
																		))}
																</div>
															) : (
																<div class="v2-opt-muted">No runner data for this team.</div>
															)}
														</td>
													</tr>
												)}
											</Fragment>
										);
									})}
								</tbody>
							</table>
						</div>
						{h2h && (
							<>
								<h3 class="v2-team-subhead">Head-to-head</h3>
								<div class="v2-league-table-wrap">
									<table class="v2-league-table v2-league-h2h">
										<thead>
											<tr>
												<th class="name">Team</th>
												{h2hOrder.map((teamIndex) => {
													const name = resultTeams[teamIndex]?.name ?? results.teamNames[teamIndex] ?? `Team ${teamIndex + 1}`;
													return <th key={teamIndex} title={name}>{name}</th>;
												})}
											</tr>
										</thead>
										<tbody>
											{h2hOrder.map((rowTeam) => {
												const rowName = resultTeams[rowTeam]?.name ?? results.teamNames[rowTeam] ?? `Team ${rowTeam + 1}`;
												return (
												<tr key={rowTeam}>
													<td class="name" title={rowName}>{rowName}</td>
													{h2hOrder.map((colTeam) => {
														if (colTeam === rowTeam) return <td key={colTeam} class="self">–</td>;
														const value = h2h.share[rowTeam][colTeam];
														const met = h2h.met[rowTeam][colTeam];
														const ahead = h2h.ahead[rowTeam][colTeam];
														return (
															<td
																key={colTeam}
																class={Number.isFinite(value) ? (h2hOutcome(ahead, met) ?? '') : ''}
																title={`${ahead} of ${met} races`}
															>
																{pct(value)}
															</td>
														);
													})}
												</tr>
												);
											})}
										</tbody>
									</table>
								</div>
								<div class="v2-opt-muted">
									How often the row team's best uma beat the column team's.
								</div>
							</>
						)}
					</>
				) : (
					<div class="v2-results-placeholder">
						<Users size={36} />
						<span>{running ? 'Racing...' : 'Set up and tick teams, then press RUN.'}</span>
					</div>
				)}
			</section>
			<RunnerDetails runner={openRunner} onClose={() => setOpenRunner(null)} />
			{preview && createPortal(
				<Modal
					isOpen
					onClose={() => setPreview(null)}
					title={`Add teams from "${preview.name}"`}
					size="sm"
					footer={
						<div class="v2-modal-actions">
							<Button variant="ghost" onClick={() => setPreview(null)}>Cancel</Button>
							<Button
								variant="primary"
								onClick={() => {
									const value = preview.value;
									setPreview(null);
									onAddFromField(value);
								}}
							>
								Add {preview.plan.teams.length} team{preview.plan.teams.length === 1 ? '' : 's'}
							</Button>
						</div>
					}
				>
					<div class="v2-team-plan">
						<div class="v2-team-plan-list">
							{preview.plan.teams.map((team, ti) => (
								<div class="v2-team-plan-team" key={ti}>
									<strong>Team {ti + 1}</strong>
									<ul class="v2-team-plan-runners">
										{team.runners.map((r) => (
											<li key={r.runnerIndex}>{planRunnerName(r)}</li>
										))}
									</ul>
								</div>
							))}
						</div>
						{preview.plan.leftOut.length > 0 && (
							<div class="v2-team-plan-left">
								<strong>Left out ({preview.plan.leftOut.length})</strong>
								<ul class="v2-team-plan-runners">
									{preview.plan.leftOut.map((r) => (
										<li key={r.runnerIndex}>{planRunnerName(r)}</li>
									))}
								</ul>
							</div>
						)}
					</div>
				</Modal>,
				themePortalRoot(),
			)}
		</div>
	);
}

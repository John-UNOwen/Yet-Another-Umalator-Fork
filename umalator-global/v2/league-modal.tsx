/**
 * Team league: build teams of 3, then race every 3-team combination 3v3v3 on
 * the current course and rank the teams. The teams are their own saved list
 * (league-teams.ts), so the league never changes the field Compare races.
 *
 * Licensed under GPL-3.0-or-later
 */

import { h, Fragment } from 'preact';
import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { Plus, Copy, Trash2, Pencil, LayoutGrid, ClipboardCopy, ClipboardPaste, Play, Square } from 'lucide-react';
import { Modal, Button, CustomSelect, Input, NumberInput } from './components';
import { V2UmaPanel, UmaState, STRATEGY_LABELS } from './uma-panel';
import { TraineesTab } from './trainees-tab';
import { UmasTab, UmasTabState } from './roster/umas-tab';
import { UmasHub, UmasView } from './umas-hub';
import type { RosterCourse } from './roster/roster-mapping';
import { umaDisplayName } from './trainee-card-preview';
import { resolveBase } from '../../components/base-path';
import { mobIconUrl } from './icon-urls';
import icons from '../../icons.json';
import { defaultUmaState } from './uma-state';
import { MAX_NAME, TeamPreset, mobRunnerToUma } from './team-presets';
import type { MobPreset } from './engines/globalsim/mobs';
import {
	LeagueTeam, LEAGUE_STORAGE_KEY, loadLeagueTeams, saveLeagueTeams, makeLeagueTeam,
	leagueRivalsFromField, leagueRivalNames,
} from './league-teams';
import {
	LEAGUE_MAX_TEAMS, LEAGUE_MIN_TEAMS, LEAGUE_TEAM_SIZE, LEAGUE_SAMPLES_DEFAULT, LEAGUE_SAMPLES_MAX,
	LEAGUE_SAMPLES_MIN, LEAGUE_CHANCE_WIN_RATE, lineupCount, clampSamplesPerLineup,
} from './engines/globalsim/league';
import type { LeagueResults, LeagueRunRequest } from './engines/globalsim/league-run';

type EditorTab = 'edit' | 'umas';

interface LeagueModalProps {
	isOpen: boolean;
	onClose: () => void;
	/** Saved fields, for "Add from field". */
	fields: TeamPreset[];
	builtins: Record<string, MobPreset>;
	/** With a fixed gate a saved field's own team tags apply, as in Compare. */
	fixedGate: boolean;
	uma1: UmaState;
	uma2: UmaState;
	course: RosterCourse;
	courseDistance?: number;
	/** The course and conditions the league will race, for the summary line. */
	raceLabel: string;
	hideNotInGame: boolean;
	globalsimSkillIds?: ReadonlySet<string> | null;
	umasState: UmasTabState;
	setUmasState: (s: UmasTabState) => void;
	/** Another run holds the workers. */
	busy: boolean;
	/** The app runs the league on its course, conditions, seed and workers. */
	onRun: (req: LeagueRunRequest) => Promise<LeagueResults>;
	/** Tells the app a league run started or ended, so its own Run waits. */
	onRunningChange?: (running: boolean) => void;
}

function portraitFor(outfitId: string, index: number): string {
	const own = outfitId ? resolveBase((icons as Record<string, string>)[outfitId]) : '';
	return own || mobIconUrl(index * 79);
}

const pct = (v: number, digits = 1) => (Number.isFinite(v) ? `${(v * 100).toFixed(digits)}%` : '–');
const num = (v: number, digits = 2) => (Number.isFinite(v) ? v.toFixed(digits) : '–');

/** Three default runners, one per running style, so a new team is valid at once. */
function starterRunners(): UmaState[] {
	return (['Nige', 'Senkou', 'Sasi'] as const).map((strategy) => ({ ...defaultUmaState, strategy, forcedSkillPositions: {} }));
}

export function LeagueModal(props: LeagueModalProps) {
	const { isOpen, onClose, fields, builtins, uma1, uma2 } = props;

	const [teams, setTeams] = useState<LeagueTeam[]>(() => loadLeagueTeams());
	const [saveError, setSaveError] = useState<string | null>(null);
	const [selected, setSelected] = useState<Set<string>>(() => new Set(loadLeagueTeams().slice(0, LEAGUE_MAX_TEAMS).map((t) => t.id)));
	const [editingId, setEditingId] = useState<string | null>(null);
	const [sel, setSel] = useState<number | null>(null);
	const [tab, setTab] = useState<EditorTab>('edit');
	const [umasView, setUmasView] = useState<UmasView>('saved');
	const [clip, setClip] = useState<UmaState | null>(null);
	const [notice, setNotice] = useState('');
	const [fieldPick, setFieldPick] = useState('');
	const [samples, setSamples] = useState<number>(LEAGUE_SAMPLES_DEFAULT);
	const [running, setRunning] = useState(false);
	const [results, setResults] = useState<LeagueResults | null>(null);
	/** The team names of the shown results, as they were when the run started. */
	const [resultNames, setResultNames] = useState<string[]>([]);
	const [runError, setRunError] = useState<string | null>(null);
	const abortRef = useRef<AbortController | null>(null);

	const commit = useCallback((next: LeagueTeam[]) => {
		setTeams(next);
		const ok = saveLeagueTeams(next);
		setSaveError(ok ? null : 'Could not save your league teams: the browser refused to store them (storage full or blocked). They last until you reload.');
	}, []);

	// Another tab changed the list: take it, so this tab's next write keeps that tab's teams.
	useEffect(() => {
		const onStorage = (e: StorageEvent) => {
			if (e.key === LEAGUE_STORAGE_KEY || e.key === null) setTeams(loadLeagueTeams());
		};
		window.addEventListener('storage', onStorage);
		return () => window.removeEventListener('storage', onStorage);
	}, []);

	useEffect(() => { setNotice(''); }, [editingId, isOpen]);
	useEffect(() => () => abortRef.current?.abort(), []);

	const editing = editingId ? teams.find((t) => t.id === editingId) ?? null : null;
	const chosen = useMemo(() => teams.filter((t) => selected.has(t.id)), [teams, selected]);
	const lineups = lineupCount(chosen.length);
	const races = lineups * clampSamplesPerLineup(samples);

	const updateTeam = useCallback((id: string, fn: (t: LeagueTeam) => LeagueTeam) => {
		commit(teams.map((t) => (t.id === id ? fn(t) : t)));
	}, [teams, commit]);

	const setRunner = useCallback((i: number, u: UmaState) => {
		if (!editing) return;
		updateTeam(editing.id, (t) => ({ ...t, runners: t.runners.map((r, j) => (j === i ? { ...u, forcedSkillPositions: {} } : r)) }));
	}, [editing, updateTeam]);

	/** Add teams and select them while there is room under the cap. */
	const addTeams = useCallback((added: LeagueTeam[], edit: boolean) => {
		commit([...teams, ...added]);
		setSelected((prev) => {
			const next = new Set(prev);
			for (const t of added) if (next.size < LEAGUE_MAX_TEAMS) next.add(t.id);
			return next;
		});
		if (edit && added.length) { setEditingId(added[0].id); setSel(null); }
	}, [teams, commit]);

	const handleNew = () => addTeams([makeLeagueTeam(teams, `Team ${teams.length + 1}`, starterRunners())], true);
	const handleDuplicate = (t: LeagueTeam) => {
		const copy = makeLeagueTeam(teams, `${t.name.slice(0, MAX_NAME - ' copy'.length).trimEnd()} copy`, t.runners);
		addTeams([copy], true);
	};
	const handleDelete = (t: LeagueTeam) => {
		if (!confirm(`Delete "${t.name}"?`)) return;
		commit(teams.filter((x) => x.id !== t.id));
		setSelected((prev) => { const next = new Set(prev); next.delete(t.id); return next; });
		if (editingId === t.id) setEditingId(null);
	};
	const toggleSelected = (id: string) => {
		setSelected((prev) => {
			const next = new Set(prev);
			if (next.has(id)) next.delete(id);
			else if (next.size < LEAGUE_MAX_TEAMS) next.add(id);
			return next;
		});
	};

	const fieldOptions = useMemo(() => [
		{ value: '', label: 'Add from field…' },
		...Object.entries(builtins).map(([value, p]) => ({ value: `builtin:${value}`, label: `${p.name} (built-in)` })),
		...fields.map((f) => ({ value: `team:${f.id}`, label: f.name })),
	], [builtins, fields]);

	const handleAddFromField = (value: string) => {
		setFieldPick('');
		if (!value) return;
		let source: { name: string; runners: UmaState[]; teams?: TeamPreset['teams'] } | null = null;
		if (value.startsWith('builtin:')) {
			const key = value.slice('builtin:'.length);
			const p = Object.prototype.hasOwnProperty.call(builtins, key) ? builtins[key] : null;
			if (p) source = { name: p.name, runners: p.runners.map(mobRunnerToUma) };
		} else if (value.startsWith('team:')) {
			const f = fields.find((x) => `team:${x.id}` === value);
			if (f) source = f;
		}
		if (!source) return;
		const rivals = leagueRivalsFromField(source, props.fixedGate);
		if (!rivals) {
			setNotice(`"${source.name}" has no two rival teams of 3.`);
			return;
		}
		const [nameA, nameB] = leagueRivalNames(source.name, teams.map((t) => t.name));
		const a = makeLeagueTeam(teams, nameA, rivals.rivalA);
		const b = makeLeagueTeam([...teams, a], nameB, rivals.rivalB);
		addTeams([a, b], false);
		setNotice(`Added Rival A and Rival B of "${source.name}" as two teams.`);
	};

	const pickInto = useCallback((u: UmaState) => {
		if (sel === null) return;
		setRunner(sel, u);
		const next = sel + 1 < LEAGUE_TEAM_SIZE ? sel + 1 : null;
		setNotice(next !== null ? `Runner ${sel + 1} set. Pick runner ${next + 1} next, or choose another runner.` : `Runner ${sel + 1} set.`);
		setSel(next);
	}, [sel, setRunner]);

	const handleRun = async () => {
		if (running) { abortRef.current?.abort(); return; }
		if (chosen.length < LEAGUE_MIN_TEAMS || props.busy) return;
		const controller = new AbortController();
		abortRef.current = controller;
		setRunError(null);
		setResults(null);
		setResultNames(chosen.map((t) => t.name));
		setRunning(true);
		props.onRunningChange?.(true);
		try {
			const res = await props.onRun({
				teams: chosen,
				samplesPerLineup: clampSamplesPerLineup(samples),
				signal: controller.signal,
				onProgress: (partial) => setResults(partial),
			});
			setResults(res);
		} catch (e) {
			// Stop keeps the races that already came in.
			if ((e as { name?: string } | null)?.name !== 'AbortError') setRunError(e instanceof Error ? e.message : String(e));
		} finally {
			if (abortRef.current === controller) abortRef.current = null;
			setRunning(false);
			props.onRunningChange?.(false);
		}
	};

	const selRunner = editing && sel !== null ? editing.runners[sel] : null;
	const done = results ? results.countedRaces + results.skippedRaces : 0;

	return (
		<Modal isOpen={isOpen} onClose={onClose} title="Team league" size="xl" className="v2-team-modal v2-league-modal">
			<p class="v2-team-hint">
				Every group of 3 teams you tick races 3v3v3 on the current course, with random gates. Each team meets every other team equally often, so the win rates rank them fairly.
			</p>
			<div class="v2-team-toolbar">
				<div class="v2-team-actions">
					<Button variant="secondary" size="sm" onClick={handleNew} icon={<Plus size={12} />} disabled={running}>New team</Button>
				</div>
				<CustomSelect value={fieldPick} onChange={(v) => handleAddFromField(String(v))} options={fieldOptions} className="v2-team-select v2-league-field-select" />
			</div>
			{saveError && <div class="v2-team-error" role="alert">{saveError}</div>}
			{notice && !editing && <div class="v2-team-notice" role="status">{notice}</div>}

			{teams.length === 0 ? (
				<p class="v2-team-hint">No teams yet. Make one with New team, or add the two rival teams of a saved field.</p>
			) : (
				<div class="v2-league-teams">
					{teams.map((t) => {
						const on = selected.has(t.id);
						const full = !on && selected.size >= LEAGUE_MAX_TEAMS;
						return (
							<div key={t.id} class={`v2-league-team${editingId === t.id ? ' editing' : ''}${on ? ' on' : ''}`}>
								<label class="v2-league-team-pick" title={full ? `At most ${LEAGUE_MAX_TEAMS} teams: ${LEAGUE_MAX_TEAMS} make ${lineupCount(LEAGUE_MAX_TEAMS)} lineups` : 'Race this team in the league'}>
									<input type="checkbox" checked={on} disabled={full || running} onChange={() => toggleSelected(t.id)} />
								</label>
								<button type="button" class="v2-league-team-main" onClick={() => { setEditingId(editingId === t.id ? null : t.id); setSel(null); }}>
									<span class="v2-league-team-name">{t.name}</span>
									<span class="v2-league-team-runners">
										{t.runners.map((u, i) => (
											<img key={i} src={portraitFor(u.outfitId, i)} alt={umaDisplayName(u.outfitId, 'Uma')} title={`${umaDisplayName(u.outfitId, 'Uma')} · ${STRATEGY_LABELS[u.strategy] ?? u.strategy}`} loading="lazy" />
										))}
									</span>
								</button>
								<div class="v2-team-actions">
									<Button variant="secondary" size="sm" onClick={() => { setEditingId(editingId === t.id ? null : t.id); setSel(null); }} icon={<Pencil size={12} />} ariaLabel={`Edit ${t.name}`}>Edit</Button>
									<Button variant="secondary" size="sm" onClick={() => handleDuplicate(t)} icon={<Copy size={12} />} disabled={running} ariaLabel={`Duplicate ${t.name}`}>Duplicate</Button>
									<Button variant="danger" size="sm" onClick={() => handleDelete(t)} icon={<Trash2 size={12} />} disabled={running} ariaLabel={`Delete ${t.name}`}>Delete</Button>
								</div>
							</div>
						);
					})}
				</div>
			)}

			{editing && (
				<div class="v2-team-editor v2-league-editor">
					<div class="v2-team-name">
						<Input
							label="Team name"
							value={editing.name}
							onInput={(v) => updateTeam(editing.id, (t) => ({ ...t, name: v.slice(0, MAX_NAME) }))}
							onBlur={() => { if (!editing.name.trim()) updateTeam(editing.id, (t) => ({ ...t, name: 'Team' })); }}
						/>
					</div>
					<div class="v2-team-grid">
						{editing.runners.map((u, i) => (
							<button
								type="button"
								key={i}
								class={`v2-team-cell${sel === i ? ' selected' : ''}`}
								onClick={() => setSel(sel === i ? null : i)}
								aria-pressed={sel === i}
							>
								<span class="v2-team-cell-gate">Runner {i + 1}</span>
								<img class="v2-team-cell-portrait" src={portraitFor(u.outfitId, i)} alt="" loading="lazy" />
								<span class="v2-team-cell-name">{umaDisplayName(u.outfitId, 'Uma')}</span>
								<span class="v2-team-cell-style">{STRATEGY_LABELS[u.strategy] ?? u.strategy} · {u.surfaceAptitude}/{u.distanceAptitude}/{u.strategyAptitude}</span>
								<span class="v2-team-cell-stats">{u.speed}/{u.stamina}/{u.power}/{u.guts}/{u.wisdom}</span>
							</button>
						))}
					</div>
					{notice && <div class="v2-team-notice" role="status">{notice}</div>}
					{sel === null ? (
						<p class="v2-team-hint v2-team-pick-hint">Choose a runner to edit it or fill it from Umas.</p>
					) : selRunner && (
						<>
							<div class="v2-team-editor-header">
								<strong>Runner {sel + 1}</strong>
								<div class="v2-team-actions">
									<Button variant="secondary" size="sm" onClick={() => { setClip(selRunner); setNotice(`Copied runner ${sel + 1}.`); }} icon={<ClipboardCopy size={12} />}>Copy</Button>
									<Button variant="secondary" size="sm" disabled={!clip} onClick={() => clip && setRunner(sel, clip)} icon={<ClipboardPaste size={12} />}>Paste</Button>
									<Button variant="secondary" size="sm" onClick={() => setRunner(sel, uma1)}>Copy Uma 1</Button>
									<Button variant="secondary" size="sm" onClick={() => setRunner(sel, uma2)}>Copy Uma 2</Button>
								</div>
							</div>
							<div class="v2-uma-tabs v2-team-tabs">
								<button type="button" class={tab === 'edit' ? 'active' : ''} onClick={() => setTab('edit')}><Pencil size={14} /> Edit</button>
								<button type="button" class={`v2-uma-tab-umas ${tab === 'umas' ? 'active' : ''}`} onClick={() => setTab('umas')}><LayoutGrid size={14} /> Umas</button>
							</div>
							<div class="v2-team-editor-body">
								{tab === 'edit' && (
									<V2UmaPanel
										key={`${editing.id}-${sel}`}
										state={selRunner}
										onChange={(upd) => setRunner(sel, { ...selRunner, ...upd })}
										onLoad={(s) => setRunner(sel, s)}
										title={`Runner ${sel + 1}`}
										courseDistance={props.courseDistance}
										hideNotInGame={props.hideNotInGame}
										globalsimSkillIds={props.globalsimSkillIds}
									/>
								)}
								{tab === 'umas' && (
									<UmasHub
										view={umasView}
										onViewChange={setUmasView}
										saved={() => (
											<TraineesTab
												onLoadToUma1={pickInto}
												onLoadToUma2={pickInto}
												currentMode="skill"
												currentUma1={uma1}
												currentUma2={uma2}
												pickLabel={`Use for runner ${sel + 1}`}
											/>
										)}
										roster={() => (
											<UmasTab
												state={props.umasState}
												onStateChange={props.setUmasState}
												onLoadToUma1={pickInto}
												onLoadToUma2={pickInto}
												currentMode="skill"
												course={props.course}
												pickLabel={`Use for runner ${sel + 1}`}
											/>
										)}
									/>
								)}
							</div>
						</>
					)}
				</div>
			)}

			<div class="v2-league-run">
				<div class="v2-league-run-row">
					<div class="v2-league-samples">
						<NumberInput
							label="Races per lineup"
							value={samples}
							onChange={(v) => setSamples(clampSamplesPerLineup(v ?? LEAGUE_SAMPLES_DEFAULT))}
							min={LEAGUE_SAMPLES_MIN}
							max={LEAGUE_SAMPLES_MAX}
							step={10}
							disabled={running}
						/>
					</div>
					<Button
						variant={running ? 'danger' : 'primary'}
						onClick={handleRun}
						disabled={!running && (chosen.length < LEAGUE_MIN_TEAMS || props.busy)}
						icon={running ? <Square size={14} /> : <Play size={14} />}
					>
						{running ? 'Stop' : 'Run league'}
					</Button>
				</div>
				<p class="v2-team-hint">
					{chosen.length < LEAGUE_MIN_TEAMS
						? `Tick at least ${LEAGUE_MIN_TEAMS} teams (${chosen.length} ticked).`
						: `${chosen.length} teams, ${lineups.toLocaleString()} lineup${lineups === 1 ? '' : 's'}, ${races.toLocaleString()} races on ${props.raceLabel}.`}
					{selected.size >= LEAGUE_MAX_TEAMS && ` At most ${LEAGUE_MAX_TEAMS} teams, since ${LEAGUE_MAX_TEAMS} already make ${lineupCount(LEAGUE_MAX_TEAMS)} lineups.`}
					{props.busy && !running && ' Another run is using the simulator. Wait for it or stop it first.'}
				</p>
				{runError && <div class="v2-team-error" role="alert">{runError}</div>}
				{results && (
					<div class="v2-league-progress" aria-label="League progress">
						<div class="v2-league-progress-bar" style={{ width: `${results.plannedRaces ? Math.min(100, (100 * done) / results.plannedRaces) : 0}%` }} />
						<span class="v2-league-progress-text">
							{done.toLocaleString()} / {results.plannedRaces.toLocaleString()} races
							{results.skippedRaces > 0 && ` · ${results.skippedRaces.toLocaleString()} failed`}
							{!running && results.elapsedMs > 0 && ` · ${(results.elapsedMs / 1000).toFixed(1)} s`}
						</span>
					</div>
				)}
				{results && results.droppedSkills > 0 && (
					<div class="v2-team-warning">{results.droppedSkills} skill{results.droppedSkills === 1 ? '' : 's'} of these teams are not in the engine yet, so their runners race without them.</div>
				)}
			</div>

			{results && results.countedRaces > 0 && (
				<>
					<h3 class="v2-cd-section-title">Standings</h3>
					<div class="v2-league-table-wrap">
						<table class="v2-league-table">
							<thead>
								<tr>
									<th>#</th>
									<th class="name">Team</th>
									<th title="Races the winner was on this team. Chance with three equal teams is 33.3%.">Win rate</th>
									<th title="95% interval of the win rate">95% range</th>
									<th title="Average finishing place of the team's best runner">Best place</th>
									<th title="Average finishing place of all 3 runners">Avg place</th>
									<th>Races</th>
								</tr>
							</thead>
							<tbody>
								{results.standings.map((r) => (
									<tr key={r.team} class={r.winRate > LEAGUE_CHANCE_WIN_RATE ? 'above' : 'below'}>
										<td>{r.rank}</td>
										<td class="name">{resultNames[r.team] ?? `Team ${r.team + 1}`}</td>
										<td><strong>{pct(r.winRate)}</strong></td>
										<td class="muted">{pct(r.ci95[0])} to {pct(r.ci95[1])}</td>
										<td>{num(r.avgBestPlace)}</td>
										<td>{num(r.avgPlace)}</td>
										<td class="muted">{r.races.toLocaleString()}</td>
									</tr>
								))}
							</tbody>
						</table>
					</div>
					<p class="v2-team-hint">Chance level is {pct(LEAGUE_CHANCE_WIN_RATE)}: a team above it wins more than its share of 3-team races.</p>

					<h3 class="v2-cd-section-title">Head-to-head</h3>
					<p class="v2-team-hint">How often the row team's best runner finished ahead of the column team's best runner, in the races where both ran.</p>
					<div class="v2-league-table-wrap">
						<table class="v2-league-table v2-league-h2h">
							<thead>
								<tr>
									<th class="name" />
									{results.standings.map((c) => <th key={c.team} title={resultNames[c.team]}>{c.rank}</th>)}
								</tr>
							</thead>
							<tbody>
								{results.standings.map((r) => (
									<tr key={r.team}>
										<td class="name">{r.rank}. {resultNames[r.team] ?? `Team ${r.team + 1}`}</td>
										{results.standings.map((c) => {
											const v = results.headToHead.share[r.team]?.[c.team];
											const cls = r.team === c.team ? 'self' : !Number.isFinite(v) ? 'muted' : v > 0.5 ? 'win' : v < 0.5 ? 'loss' : '';
											return <td key={c.team} class={cls} title={r.team === c.team ? '' : `${results.headToHead.ahead[r.team][c.team]} of ${results.headToHead.met[r.team][c.team]} races`}>{r.team === c.team ? '' : pct(v, 0)}</td>;
										})}
									</tr>
								))}
							</tbody>
						</table>
					</div>
				</>
			)}
		</Modal>
	);
}

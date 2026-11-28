/**
 * Configure team: make, edit and delete the mob fields (team presets), and lay
 * out the 9 gates on a 3×3 grid. One cell is the tested uma; the other 8 are
 * the runners it races against. A runner is edited with the uma panel, or
 * picked from the Saved and Umas tabs.
 *
 * Licensed under GPL-3.0-or-later
 */

import { h, Fragment } from 'preact';
import { useCallback, useEffect, useMemo, useState } from 'preact/hooks';
import { Plus, Copy, Trash2, Flag, ArrowLeftRight, ClipboardPaste, ClipboardCopy, LayoutGrid, Pencil } from 'lucide-react';
import { Modal, Button, CustomSelect, Input } from './components';
import { V2UmaPanel, UmaState, STRATEGY_LABELS } from './uma-panel';
import { TraineesTab } from './trainees-tab';
import { UmasTab, UmasTabState } from './roster/umas-tab';
import { UmasHub, UmasView } from './umas-hub';
import type { RosterCourse } from './roster/roster-mapping';
import { umaDisplayName } from './trainee-card-preview';
import { BASE_PATH, resolveBase } from '../../components/base-path';
import icons from '../../icons.json';
import type { MobPreset } from './engines/globalsim/mobs';
import {
	TeamPreset, TEAM_SIZE, isTeamId, teamFieldId, mobRunnerToUma, newTeamId, uniqueName,
	gridCells, swapCells, moveYou, GridCell, isBuiltinField, fieldGate, MAX_NAME,
} from './team-presets';

type Layout = 'mob' | 'h2h';
type EditorTab = 'edit' | 'umas';
/** A selected cell: a runner index, or the tested uma. */
type Sel = number | 'you' | null;

interface TeamModalProps {
	isOpen: boolean;
	onClose: () => void;
	builtins: Record<string, MobPreset>;
	teams: TeamPreset[];
	onTeamsChange: (teams: TeamPreset[]) => void;
	fieldId: string;
	onFieldChange: (id: string) => void;
	gate: number | 'auto';
	setGate: (g: number | 'auto') => void;
	layout: Layout;
	setLayout: (l: Layout) => void;
	uma1: UmaState;
	uma2: UmaState;
	onImportRace: () => void;
	/** Skills of this team the engine lacks (left out of its races). */
	droppedSkills: number;
	teamErrors: string[];
	/** Set when the browser refused to store the fields. */
	saveError?: string | null;
	course: RosterCourse;
	courseDistance?: number;
	hideNotInGame: boolean;
	globalsimSkillIds?: ReadonlySet<string> | null;
	umasState: UmasTabState;
	setUmasState: (s: UmasTabState) => void;
}

function portraitFor(outfitId: string, index: number): string {
	const own = outfitId ? resolveBase((icons as Record<string, string>)[outfitId]) : '';
	return own || `${BASE_PATH}/icons/mob/trained_mob_chr_icon_${8000 + ((index * 79) % 624)}_000001_01.png`;
}

/** The character's name; a runner without one is a mob. */
function runnerName(u: UmaState, fallback = 'Mob'): string {
	return umaDisplayName(u.outfitId, fallback);
}

export function TeamModal(props: TeamModalProps) {
	const {
		isOpen, onClose, builtins, teams, onTeamsChange, fieldId, onFieldChange,
		gate, setGate, layout, setLayout, uma1, uma2, onImportRace,
	} = props;

	const team = isTeamId(fieldId) ? teams.find((t) => teamFieldId(t) === fieldId) ?? null : null;
	const builtin = team ? null : isBuiltinField(builtins, fieldId) ? builtins[fieldId] : builtins.default;
	const runners: UmaState[] = useMemo(
		() => (team ? team.runners : builtin.runners.map(mobRunnerToUma)),
		[team, builtin],
	);
	const editable = !!team;
	const fixed = gate !== 'auto';
	const h2h = layout === 'h2h';
	const shownGate = fieldGate(gate) ?? 0;
	const cells = useMemo(() => gridCells(shownGate, h2h), [shownGate, h2h]);
	const sitsOut = h2h ? TEAM_SIZE - 1 : null;

	const [sel, setSel] = useState<Sel>(null);
	const [swapping, setSwapping] = useState(false);
	const [tab, setTab] = useState<EditorTab>('edit');
	const [umasView, setUmasView] = useState<UmasView>('saved');
	const [clip, setClip] = useState<UmaState | null>(null);
	const [notice, setNotice] = useState('');

	useEffect(() => { setSel(null); setSwapping(false); setNotice(''); }, [fieldId, isOpen]);
	useEffect(() => { setSwapping(false); }, [sel]);

	const options = useMemo(() => [
		...Object.entries(builtins).map(([value, p]) => ({ value, label: `${p.name} (built-in)` })),
		...teams.map((t) => ({ value: teamFieldId(t), label: t.name })),
	], [builtins, teams]);

	const updateTeam = useCallback((fn: (t: TeamPreset) => TeamPreset) => {
		if (!team) return;
		onTeamsChange(teams.map((t) => (t.id === team.id ? fn(t) : t)));
	}, [team, teams, onTeamsChange]);

	const setRunner = useCallback((i: number, u: UmaState) => {
		updateTeam((t) => ({ ...t, runners: t.runners.map((r, j) => (j === i ? u : r)) }));
	}, [updateTeam]);

	const addTeam = useCallback((name: string, from: UmaState[]) => {
		const t: TeamPreset = {
			id: newTeamId(teams.map((x) => x.id)),
			name: uniqueName(name, teams.map((x) => x.name)),
			runners: from.map((u) => ({ ...u, forcedSkillPositions: {} })),
		};
		onTeamsChange([...teams, t]);
		onFieldChange(teamFieldId(t));
	}, [teams, onTeamsChange, onFieldChange]);

	const handleNew = () => addTeam('Custom field', builtins.default.runners.map(mobRunnerToUma));
	const handleDuplicate = () => {
		const base = team ? team.name : builtin.name;
		addTeam(`${base.slice(0, MAX_NAME - ' copy'.length).trimEnd()} copy`, runners);
	};
	const handleDelete = () => {
		if (!team || !confirm(`Delete "${team.name}"?`)) return;
		onTeamsChange(teams.filter((t) => t.id !== team.id));
		onFieldChange('default');
	};

	// Swap the selected cell with cell `target` (a gate index on the grid, or the sit-out slot).
	const swapWith = useCallback((target: GridCell) => {
		setSwapping(false);
		if (sel === null || target === 'uma2') return;
		const a = sel, b = target;
		if (a === b) return;
		if (a === 'you' || b === 'you') {
			if (!fixed) return;
			const other = (a === 'you' ? b : a) as number;
			const otherGate = cells.indexOf(other);
			if (otherGate < 0) return; // the sit-out runner has no gate
			if (!h2h && editable) {
				const res = swapCells(runners, shownGate, shownGate, otherGate);
				updateTeam((t) => ({ ...t, runners: res.runners }));
				setGate(res.gate);
			} else if (editable) {
				// Head-to-head: you and Uma 2 move together, and the runners in
				// the way take the gates you left. Everyone else stays put.
				const next = moveYou(runners, shownGate, otherGate, true);
				updateTeam((t) => ({ ...t, runners: next }));
				setGate(otherGate);
			} else {
				// A built-in field can't be reordered: only your gate moves.
				setGate(otherGate);
			}
			setSel('you');
			return;
		}
		if (!editable) return;
		updateTeam((t) => {
			const next = t.runners.slice();
			[next[a as number], next[b as number]] = [next[b as number], next[a as number]];
			return { ...t, runners: next };
		});
		setSel(b);
	}, [sel, fixed, cells, h2h, editable, runners, shownGate, updateTeam, setGate]);

	const clickCell = (c: GridCell) => {
		if (swapping) { swapWith(c); return; }
		if (c === 'uma2') return;
		setSel(sel === c ? null : c);
	};

	const pickInto = useCallback((u: UmaState) => {
		if (typeof sel !== 'number') return;
		setRunner(sel, { ...u, forcedSkillPositions: {} });
		const next = sel + 1 < TEAM_SIZE ? sel + 1 : null;
		setNotice(next !== null ? `Runner ${sel + 1} set. Pick runner ${next + 1} next, or choose another cell.` : `Runner ${sel + 1} set.`);
		setSel(next);
	}, [sel, setRunner]);

	const cellView = (c: GridCell, g: number | null) => {
		const isYou = c === 'you', isUma2 = c === 'uma2';
		const u = isYou ? uma1 : isUma2 ? uma2 : runners[c as number];
		const label = g === null ? 'Sits out' : fixed ? `Gate ${g + 1}` : isYou ? 'Random gate' : isUma2 ? 'Next gate' : `Runner ${(c as number) + 1}`;
		const who = isYou ? 'You' : isUma2 ? 'Uma 2' : null;
		const selected = sel === c;
		// Only cells a tap would actually swap with: your cell needs a fixed
		// gate, and the sit-out runner has no gate to trade with you.
		const target = swapping && !selected && !isUma2 && (
			isYou ? fixed
				: sel === 'you' ? fixed && g !== null
				: editable
		);
		return (
			<button
				type="button"
				key={String(c)}
				class={`v2-team-cell${isYou ? ' you' : ''}${isUma2 ? ' uma2' : ''}${selected ? ' selected' : ''}${target ? ' target' : ''}${g === null ? ' out' : ''}`}
				onClick={() => clickCell(c)}
				disabled={isUma2}
				aria-pressed={selected}
			>
				<span class="v2-team-cell-gate">{label}{who && <span class="v2-team-cell-who">{who}</span>}</span>
				<img class="v2-team-cell-portrait" src={portraitFor(u.outfitId, typeof c === 'number' ? c : 99)} alt="" loading="lazy" />
				<span class="v2-team-cell-name">{runnerName(u, isYou ? 'Uma 1' : isUma2 ? 'Uma 2' : 'Mob')}</span>
				<span class="v2-team-cell-style">{STRATEGY_LABELS[u.strategy] ?? u.strategy} · {u.surfaceAptitude}/{u.distanceAptitude}/{u.strategyAptitude}</span>
				<span class="v2-team-cell-stats">{u.speed}/{u.stamina}/{u.power}/{u.guts}/{u.wisdom}</span>
			</button>
		);
	};

	const selRunner = typeof sel === 'number' ? runners[sel] : null;

	return (
		<Modal isOpen={isOpen} onClose={onClose} title="Configure team" size="xl" className="v2-team-modal">
			<div class="v2-team-toolbar">
				<CustomSelect value={fieldId} onChange={(v) => onFieldChange(v as string)} options={options} className="v2-team-select" />
				<div class="v2-team-actions">
					<Button variant="secondary" size="sm" onClick={handleNew} icon={<Plus size={12} />}>New</Button>
					<Button variant="secondary" size="sm" onClick={handleDuplicate} icon={<Copy size={12} />}>Duplicate</Button>
					{team && <Button variant="danger" size="sm" onClick={handleDelete} icon={<Trash2 size={12} />}>Delete</Button>}
					<Button variant="secondary" size="sm" onClick={onImportRace} icon={<Flag size={12} />}>Import race</Button>
				</div>
			</div>

			{team ? (
				<div class="v2-team-name">
					<Input
						label="Name"
						value={team.name}
						onInput={(v) => updateTeam((t) => ({ ...t, name: v.slice(0, MAX_NAME) }))}
						onBlur={() => { if (!team.name.trim()) updateTeam((t) => ({ ...t, name: 'Custom field' })); }}
					/>
				</div>
			) : (
				<div class="v2-team-note">
					Built-in field, read-only. Duplicate it to make your own. A copy races its runners'
					skills at level 3, like your own umas, where the built-in races them at level 1.
				</div>
			)}

			<div class="v2-team-settings">
				<div class="v2-team-setting">
					<span class="v2-team-setting-label">Gate</span>
					<div class="v2-mode-toggle v2-field-layout-toggle" role="group" aria-label="Gate">
						<button type="button" class={fixed ? 'active' : ''} onClick={() => { if (!fixed) setGate(0); }}>Fixed</button>
						<button type="button" class={!fixed ? 'active' : ''} onClick={() => setGate('auto')}>Random</button>
					</div>
				</div>
				<div class="v2-team-setting">
					<span class="v2-team-setting-label">Layout</span>
					<div class="v2-mode-toggle v2-field-layout-toggle" role="group" aria-label="Layout">
						<button type="button" class={!h2h ? 'active' : ''} onClick={() => setLayout('mob')}>Mob field</button>
						<button type="button" class={h2h ? 'active' : ''} onClick={() => setLayout('h2h')}>Head-to-head</button>
					</div>
				</div>
			</div>
			<p class="v2-team-hint">
				{fixed
					? 'The grid is the starting order: you start in your cell and each runner in theirs.'
					: 'Your gate is drawn for each seed; the runners fill the other gates in this order.'}
				{h2h && ' Head-to-head puts Uma 2 in the gate after yours, and runner 8 sits out. Each seed is raced twice, once as shown and once with you and Uma 2 trading gates, and the margin averages both. It applies to Compare; the skill chart and optimizer race the mob field.'}
			</p>
			{props.saveError && (
				<div class="v2-team-error" role="alert">{props.saveError}</div>
			)}
			{props.teamErrors.length > 0 && (
				<div class="v2-team-error" role="alert">This field can't run: {props.teamErrors.join(' ')}</div>
			)}
			{props.droppedSkills > 0 && (
				<div class="v2-team-warning">{props.droppedSkills} skill{props.droppedSkills === 1 ? '' : 's'} of this field are not in the engine yet, so its runners race without them.</div>
			)}

			<div class="v2-team-grid">
				{cells.map((c, g) => cellView(c, g))}
			</div>
			{sitsOut !== null && (
				<div class="v2-team-sitout">
					{cellView(sitsOut, null)}
				</div>
			)}

			{sel !== null && (
				<div class="v2-team-editor">
					<div class="v2-team-editor-header">
						<strong>
							{sel === 'you' ? 'You (Uma 1)' : `Runner ${sel + 1}`}
							{fixed && sel !== 'you' && cells.indexOf(sel) >= 0 && ` · Gate ${cells.indexOf(sel) + 1}`}
						</strong>
						<div class="v2-team-actions">
							{(sel !== 'you' ? editable : fixed) && (
								<Button variant={swapping ? 'primary' : 'secondary'} size="sm" onClick={() => setSwapping(!swapping)} icon={<ArrowLeftRight size={12} />}>
									{swapping ? 'Tap a cell…' : 'Swap'}
								</Button>
							)}
							{selRunner && (
								<Button variant="secondary" size="sm" onClick={() => { setClip(selRunner); setNotice(`Copied runner ${(sel as number) + 1}.`); }} icon={<ClipboardCopy size={12} />}>Copy</Button>
							)}
							{selRunner && editable && (
								<>
									<Button variant="secondary" size="sm" disabled={!clip} onClick={() => clip && setRunner(sel as number, clip)} icon={<ClipboardPaste size={12} />}>Paste</Button>
									<Button variant="secondary" size="sm" onClick={() => setRunner(sel as number, { ...uma1, forcedSkillPositions: {} })}>Copy Uma 1</Button>
									<Button variant="secondary" size="sm" onClick={() => setRunner(sel as number, { ...uma2, forcedSkillPositions: {} })}>Copy Uma 2</Button>
								</>
							)}
						</div>
					</div>
					{notice && <div class="v2-team-notice" role="status">{notice}</div>}
					{sel === 'you' ? (
						<p class="v2-team-hint">
							This is the uma you test. Edit it in Configure Uma.
							{fixed ? ' Swap moves your gate.' : ' Switch the gate to Fixed to choose where you start.'}
						</p>
					) : !editable ? (
						<div class="v2-team-readonly">
							<p class="v2-team-hint">Built-in runners can't be changed.</p>
							<Button variant="primary" size="sm" onClick={handleDuplicate} icon={<Copy size={12} />}>Duplicate to edit</Button>
						</div>
					) : (
						<>
							<div class="v2-uma-tabs v2-team-tabs">
								<button type="button" class={tab === 'edit' ? 'active' : ''} onClick={() => setTab('edit')}><Pencil size={14} /> Edit</button>
								<button type="button" class={`v2-uma-tab-umas ${tab === 'umas' ? 'active' : ''}`} onClick={() => setTab('umas')}><LayoutGrid size={14} /> Umas</button>
							</div>
							<div class="v2-team-editor-body">
								{tab === 'edit' && selRunner && (
									<V2UmaPanel
										key={sel}
										state={selRunner}
										onChange={(upd) => setRunner(sel as number, { ...selRunner, ...upd })}
										onLoad={(s) => setRunner(sel as number, { ...s, forcedSkillPositions: {} })}
										title={`Runner ${(sel as number) + 1}`}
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
												pickLabel={`Use for runner ${(sel as number) + 1}`}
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
												pickLabel={`Use for runner ${(sel as number) + 1}`}
											/>
										)}
									/>
								)}
							</div>
						</>
					)}
				</div>
			)}
			{sel === null && (
				<p class="v2-team-hint v2-team-pick-hint">
					{editable ? 'Choose a runner to edit it, fill it from Umas, or swap it.' : 'Choose a cell to see its runner.'}
				</p>
			)}
		</Modal>
	);
}

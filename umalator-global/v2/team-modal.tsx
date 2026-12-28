/**
 * Edit field: make, edit and delete the mob fields (team presets), and lay
 * out the gates on a grid. One cell is the tested uma; the others are
 * the runners it races against. A runner is edited with the uma panel, or
 * picked from the Saved and Umas tabs.
 *
 * Licensed under GPL-3.0-or-later
 */

import { h, Fragment } from 'preact';
import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { Plus, Copy, Trash2, Flag, ArrowLeftRight, ClipboardPaste, ClipboardCopy, LayoutGrid, Pencil } from 'lucide-react';
import { Modal, Button, CustomSelect, Input } from './components';
import { V2UmaPanel, UmaState, STRATEGY_LABELS } from './uma-panel';
import { TraineesTab } from './trainees-tab';
import { UmasTab, UmasTabState } from './roster/umas-tab';
import { UmasHub, UmasView } from './umas-hub';
import type { RosterCourse } from './roster/roster-mapping';
import { umaDisplayName } from './trainee-card-preview';
import { resolveBase } from '../../components/base-path';
import { mobIconUrl } from './icon-urls';
import icons from '../../icons.json';
import { FIELD_SIZE, MAX_FIELD_SIZE, MIN_FIELD_SIZE, MobPreset } from './engines/globalsim/mobs';
import {
	TeamPreset, isTeamId, teamFieldId, mobRunnerToUma, newTeamId, uniqueName,
	gridCells, swapCells, moveYou, GridCell, isBuiltinField, fieldGate, MAX_NAME,
	TeamTag, TEAM_LABELS, activeTeamTags, rowTeams, pairTags, unpairTags, resizeField, sameRunners,
} from './team-presets';
import { validateAndParseUmaJson } from './storage';
import { FieldLayout, LAYOUT_OPTIONS, layoutProblem } from './conditions';

type Layout = FieldLayout;
const SIZE_OPTIONS = Array.from({ length: MAX_FIELD_SIZE - MIN_FIELD_SIZE + 1 }, (_, i) => ({ value: i + MIN_FIELD_SIZE, label: String(i + MIN_FIELD_SIZE) }));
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
	/** Team layout: why the teams can't race 3v3v3, or null. */
	teamProblem?: string | null;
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
	return own || mobIconUrl(index * 79);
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
	const size = runners.length + 1;
	const teamMode = layout === 'team' && !layoutProblem(layout, size);
	const shownGate = fieldGate(gate, size) ?? 0;
	// Team layout: each runner's team. A random gate always races the grid
	// rows; a fixed gate races the field's own tags, which only a saved field has.
	const tags: TeamTag[] = useMemo(() => activeTeamTags(team, fixed), [team, fixed]);
	const tagsEditable = teamMode && fixed && editable;
	const cells = useMemo(() => gridCells(shownGate, h2h, size), [shownGate, h2h, size]);
	const sitsOut = h2h ? runners.length - 1 : null;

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

	const setRunnerTeam = useCallback((i: number, tag: TeamTag) => {
		updateTeam((t) => ({ ...t, teams: (t.teams ?? rowTeams()).map((x, j) => (j === i ? tag : x)) }));
	}, [updateTeam]);

	const addTeam = useCallback((name: string, from: UmaState[], tags?: TeamTag[]) => {
		const t: TeamPreset = {
			id: newTeamId(teams.map((x) => x.id)),
			name: uniqueName(name, teams.map((x) => x.name)),
			runners: from.map((u) => ({ ...u, forcedSkillPositions: {} })),
			// A copy keeps the source field's team picks.
			...(tags ? { teams: tags.slice() } : {}),
		};
		onTeamsChange([...teams, t]);
		onFieldChange(teamFieldId(t));
	}, [teams, onTeamsChange, onFieldChange]);

	const handleNew = () => addTeam('Custom field', builtins.default.runners.map(mobRunnerToUma));
	const handleDuplicate = () => {
		const base = team ? team.name : builtin.name;
		addTeam(`${base.slice(0, MAX_NAME - ' copy'.length).trimEnd()} copy`, runners, team?.teams);
	};
	const handleResize = (next: number) => {
		if (next === size) return;
		const fill = builtins.default.runners.map(mobRunnerToUma);
		const resized = resizeField({ runners, teams: team?.teams }, next, fill);
		if (!team) {
			addTeam(`${builtin!.name.slice(0, MAX_NAME - ' copy'.length).trimEnd()} copy`, resized.runners);
			return;
		}
		// Runners the default fill would bring back unchanged are no loss.
		const same = (a: UmaState, b: UmaState) => sameRunners([validateAndParseUmaJson(a)!], [validateAndParseUmaJson(b)!]);
		const lost = runners.slice(next - 1).some((u, i) => !same(u, fill[(next - 1 + i) % fill.length]));
		const warnings = [
			lost ? (next === size - 1 ? `Runner ${runners.length} is removed.` : `Runners ${next} to ${runners.length} are removed.`) : '',
			team.teams && !resized.teams ? 'The field\'s team picks are cleared.' : '',
		].filter(Boolean);
		if (warnings.length && !confirm(`Change "${team.name}" to ${next} racers? ${warnings.join(' ')}`)) return;
		updateTeam((t) => ({ id: t.id, name: t.name, ...resized }));
		if (typeof sel === 'number' && sel >= next - 1) setSel(null);
	};
	const handleDelete = () => {
		if (!team || !confirm(`Delete "${team.name}"?`)) return;
		onTeamsChange(teams.filter((t) => t.id !== team.id));
		onFieldChange('default');
	};

	// Whether cell `a` can trade places with cell `b`: your cell moves only with a
	// fixed gate (and not onto the sit-out runner, who has no gate), runners
	// only in a saved field, and Uma 2 rides with you.
	const canSwap = useCallback((a: GridCell, b: GridCell): boolean => {
		if (a === b || a === 'uma2' || b === 'uma2') return false;
		if (a === 'you' || b === 'you') return fixed && cells.indexOf(a === 'you' ? b : a) >= 0;
		return editable;
	}, [fixed, cells, editable]);

	// Trade cell `a` with cell `b` (a gate index on the grid, or the sit-out slot);
	// `a` stays selected at its new place when `select` is set.
	const swapCellsAB = useCallback((a: GridCell, b: GridCell, select: boolean) => {
		if (!canSwap(a, b)) return;
		if (a === 'you' || b === 'you') {
			const other = (a === 'you' ? b : a) as number;
			const otherGate = cells.indexOf(other);
			if (!h2h && editable) {
				// Each runner keeps its team as it moves.
				updateTeam((t) => {
					const res = swapCells(pairTags(t.runners, t.teams), shownGate, shownGate, otherGate);
					return { ...t, ...unpairTags(res.runners, !!t.teams) };
				});
				setGate(otherGate); // swapping you into a cell puts you at its gate
			} else if (editable) {
				// Head-to-head: you and Uma 2 move together, and the runners in
				// the way take the gates you left. Everyone else stays put.
				updateTeam((t) => ({ ...t, ...unpairTags(moveYou(pairTags(t.runners, t.teams), shownGate, otherGate, true), !!t.teams) }));
				setGate(otherGate);
			} else {
				// A built-in field can't be reordered: only your gate moves.
				setGate(otherGate);
			}
			if (select) setSel('you');
			return;
		}
		updateTeam((t) => {
			const next = pairTags(t.runners, t.teams);
			[next[a as number], next[b as number]] = [next[b as number], next[a as number]];
			return { ...t, ...unpairTags(next, !!t.teams) };
		});
		if (select) setSel(b);
	}, [canSwap, cells, h2h, editable, shownGate, updateTeam, setGate]);

	const swapWith = (target: GridCell) => {
		setSwapping(false);
		if (sel !== null) swapCellsAB(sel, target, true);
	};

	// Drag a cell onto another to swap them: a mouse drags at once, a finger
	// after a short press (so a quick swipe still scrolls the dialog).
	const [drag, setDrag] = useState<{ from: GridCell; over: GridCell | null; x: number; y: number } | null>(null);
	const dragRef = useRef<{ from: GridCell; x0: number; y0: number; armed: boolean; timer?: number; over: GridCell | null } | null>(null);
	const suppressClick = useRef(false);
	const cellAt = (x: number, y: number): GridCell | null => {
		const el = (document.elementFromPoint(x, y) as HTMLElement | null)?.closest('[data-cell]') as HTMLElement | null;
		const v = el?.dataset.cell;
		return v == null ? null : v === 'you' || v === 'uma2' ? v : Number(v);
	};
	const endDrag = useCallback(() => {
		const d = dragRef.current;
		if (d?.timer) clearTimeout(d.timer);
		dragRef.current = null;
		setDrag(null);
	}, []);
	useEffect(() => endDrag, [endDrag]);
	const startDrag = (c: GridCell, e: PointerEvent) => {
		if (c === 'uma2' || e.button !== 0) return;
		if (!(c === 'you' ? fixed : editable || fixed)) return;
		const d = { from: c, x0: e.clientX, y0: e.clientY, armed: false, over: null as GridCell | null, timer: undefined as number | undefined };
		dragRef.current = d;
		// Near the dialog's top or bottom edge the body scrolls, so a cell out of
		// view can still be reached (an armed finger can't scroll it).
		const body = (e.currentTarget as HTMLElement | null)?.closest('.v2-modal-body') as HTMLElement | null;
		let last = { x: e.clientX, y: e.clientY };
		const scrollStep = () => {
			if (dragRef.current !== d || !d.armed) return;
			if (body) {
				const r = body.getBoundingClientRect();
				const edge = 48;
				const dy = last.y < r.top + edge ? -(r.top + edge - last.y) : last.y > r.bottom - edge ? last.y - (r.bottom - edge) : 0;
				if (dy) {
					body.scrollTop += Math.max(-16, Math.min(16, dy / 3));
					track(last.x, last.y);
				}
			}
			requestAnimationFrame(scrollStep);
		};
		const track = (x: number, y: number) => {
			const over = cellAt(x, y);
			d.over = over !== null && canSwap(d.from, over) ? over : null;
			setDrag({ from: d.from, over: d.over, x, y });
		};
		const arm = (x: number, y: number) => {
			d.armed = true;
			setDrag({ from: c, over: null, x, y });
			requestAnimationFrame(scrollStep);
		};
		if (e.pointerType !== 'mouse') d.timer = window.setTimeout(() => { if (dragRef.current === d) arm(d.x0, d.y0); }, 280);
		const move = (ev: PointerEvent) => {
			if (dragRef.current !== d) return;
			if (!d.armed) {
				const far = Math.hypot(ev.clientX - d.x0, ev.clientY - d.y0) > 6;
				if (!far) return;
				// A finger that moves before the press arms is a scroll.
				if (e.pointerType !== 'mouse') { cleanup(); endDrag(); return; }
				arm(ev.clientX, ev.clientY);
			}
			last = { x: ev.clientX, y: ev.clientY };
			track(ev.clientX, ev.clientY);
		};
		const noScroll = (ev: TouchEvent) => { if (d.armed) ev.preventDefault(); };
		// A long press would open the context menu on a phone.
		const noMenu = (ev: Event) => { if (d.armed || d.timer) ev.preventDefault(); };
		const up = () => {
			cleanup();
			if (dragRef.current !== d) return;
			if (d.armed) {
				// The click a drag ends with is not a tap; clear the flag after it
				// in case the drag ended off the cell and no click comes.
				suppressClick.current = true;
				window.setTimeout(() => { suppressClick.current = false; }, 0);
				if (d.over !== null) swapCellsAB(d.from, d.over, false);
			}
			endDrag();
		};
		const cleanup = () => {
			window.removeEventListener('pointermove', move);
			window.removeEventListener('pointerup', up);
			window.removeEventListener('pointercancel', up);
			window.removeEventListener('touchmove', noScroll);
			window.removeEventListener('contextmenu', noMenu);
		};
		window.addEventListener('pointermove', move);
		window.addEventListener('pointerup', up);
		window.addEventListener('pointercancel', up);
		window.addEventListener('touchmove', noScroll, { passive: false });
		window.addEventListener('contextmenu', noMenu);
	};

	const clickCell = (c: GridCell) => {
		if (suppressClick.current) { suppressClick.current = false; return; }
		if (swapping) { swapWith(c); return; }
		if (c === 'uma2') return;
		setSel(sel === c ? null : c);
	};

	const pickInto = useCallback((u: UmaState) => {
		if (typeof sel !== 'number') return;
		setRunner(sel, { ...u, forcedSkillPositions: {} });
		const next = sel + 1 < runners.length ? sel + 1 : null;
		setNotice(next !== null ? `Runner ${sel + 1} set. Pick runner ${next + 1} next, or choose another cell.` : `Runner ${sel + 1} set.`);
		setSel(next);
	}, [sel, setRunner, runners.length]);

	const cellView = (c: GridCell, g: number | null) => {
		const isYou = c === 'you', isUma2 = c === 'uma2';
		const u = isYou ? uma1 : isUma2 ? uma2 : runners[c as number];
		const tag: TeamTag | null = !teamMode ? null : isYou ? 0 : typeof c === 'number' ? tags[c] : null;
		const label = g === null ? 'Sits out' : fixed ? `Gate ${g + 1}` : isYou ? 'Random gate' : isUma2 ? 'Next gate' : `Runner ${(c as number) + 1}`;
		const who = isYou ? 'You' : isUma2 ? 'Uma 2' : null;
		const selected = sel === c;
		// Only cells a tap would actually swap with.
		const target = swapping && sel !== null && canSwap(sel, c);
		const dragging = drag?.from === c;
		const dropOn = drag !== null && drag.over === c;
		return (
			<button
				type="button"
				key={String(c)}
				class={`v2-team-cell${isYou ? ' you' : ''}${isUma2 ? ' uma2' : ''}${selected ? ' selected' : ''}${target ? ' target' : ''}${g === null ? ' out' : ''}${tag !== null ? ` team-${tag}` : ''}${dragging ? ' dragging' : ''}${dropOn ? ' drop-on' : ''}`}
				data-cell={String(c)}
				onPointerDown={(e) => startDrag(c, e as unknown as PointerEvent)}
				onDragStart={(e) => e.preventDefault()}
				onClick={() => clickCell(c)}
				disabled={isUma2}
				aria-pressed={selected}
			>
				<span class="v2-team-cell-gate">{label}{who && <span class="v2-team-cell-who">{who}</span>}</span>
				<img class="v2-team-cell-portrait" src={portraitFor(u.outfitId, typeof c === 'number' ? c : 99)} alt="" loading="lazy" />
				<span class="v2-team-cell-name">{runnerName(u, isYou ? 'Uma 1' : isUma2 ? 'Uma 2' : 'Mob')}</span>
				<span class="v2-team-cell-style">{STRATEGY_LABELS[u.strategy] ?? u.strategy} · {u.surfaceAptitude}/{u.distanceAptitude}/{u.strategyAptitude}</span>
				<span class="v2-team-cell-stats">{u.speed}/{u.stamina}/{u.power}/{u.guts}/{u.wisdom}</span>
				{tag !== null && <span class={`v2-team-cell-team team-${tag}`}>{TEAM_LABELS[tag]}</span>}
			</button>
		);
	};

	const selRunner = typeof sel === 'number' ? runners[sel] : null;

	return (
		<Modal isOpen={isOpen} onClose={onClose} title="Edit field" size="xl" className="v2-team-modal">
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
					Built-in field, read-only. Duplicate it to make your own, or change its racers to get a copy of that size.
				</div>
			)}

			<div class="v2-team-settings">
				<div class="v2-team-setting">
					<span class="v2-team-setting-label">Racers</span>
					<CustomSelect value={size} onChange={(v) => handleResize(Number(v))} options={SIZE_OPTIONS} className="v2-team-size-select" />
				</div>
				<div class="v2-team-setting">
					<span class="v2-team-setting-label">Gate</span>
					<div class="v2-mode-toggle v2-field-layout-toggle" role="group" aria-label="Gate">
						<button type="button" class={fixed ? 'active' : ''} onClick={() => { if (!fixed) setGate(0); }}>Fixed</button>
						<button type="button" class={!fixed ? 'active' : ''} onClick={() => setGate('auto')}>Auto (per seed)</button>
					</div>
				</div>
				<div class="v2-team-setting">
					<span class="v2-team-setting-label">Layout</span>
					<div class="v2-mode-toggle v2-field-layout-toggle" role="group" aria-label="Layout">
						{LAYOUT_OPTIONS.map((o) => (
							<button type="button" key={o.value} title={layoutProblem(o.value, size) ?? o.title} disabled={layoutProblem(o.value, size) !== null} class={layout === o.value ? 'active' : ''} onClick={() => setLayout(o.value)}>{o.label}</button>
						))}
					</div>
				</div>
			</div>
			<p class="v2-team-hint">
				{fixed
					? 'The grid is the starting order: you start in your cell and each runner in theirs.'
					: 'Your gate is drawn for each seed; the runners fill the other gates in this order.'}
				{h2h && ' Head-to-head puts Uma 2 in the gate after yours, and runner ' + runners.length + ' sits out. Each seed is raced twice, once as shown and once with you and Uma 2 trading gates, and the margin averages both. It applies to Compare; the skill chart and optimizer race the mob field.'}
				{teamMode && (fixed
					? editable
						? ' Team mode: pick each runner\'s team below; each team needs 3 runners, you included. Uma 1 and Uma 2 each race with the same teammates and rivals. It applies to Compare; the skill chart and optimizer race the mob field.'
						: ' Team mode: a built-in field races its grid rows as teams. Duplicate it to choose the teams yourself. It applies to Compare; the skill chart and optimizer race the mob field.'
					: ' Team mode: each row is a team, so your row is you and your 2 teammates. Swap runners to change the teams. It applies to Compare; the skill chart and optimizer race the mob field.')}
				{size > FIELD_SIZE && ' Bigger fields take longer to run: 18 racers take about twice as long as 9.'}
			</p>
			{props.teamProblem && (
				<div class="v2-team-error" role="alert">Team mode can't run: {props.teamProblem}</div>
			)}
			{props.saveError && (
				<div class="v2-team-error" role="alert">{props.saveError}</div>
			)}
			{props.teamErrors.length > 0 && (
				<div class="v2-team-error" role="alert">This field can't run: {props.teamErrors.join(' ')}</div>
			)}
			{props.droppedSkills > 0 && (
				<div class="v2-team-warning">{props.droppedSkills} skill{props.droppedSkills === 1 ? '' : 's'} of this field are not in the engine yet, so its runners race without them.</div>
			)}

			<div class={`v2-team-grid${drag ? ' is-dragging' : ''}`}>
				{cells.map((c, g) => cellView(c, g))}
			</div>
			{drag && (() => {
				const u = drag.from === 'you' ? uma1 : drag.from === 'uma2' ? uma2 : runners[drag.from as number];
				return (
					<div class="v2-team-drag-ghost" style={{ left: `${drag.x}px`, top: `${drag.y}px` }} aria-hidden="true">
						<img src={portraitFor(u.outfitId, typeof drag.from === 'number' ? drag.from : 99)} alt="" />
						<span>{runnerName(u, drag.from === 'you' ? 'Uma 1' : 'Mob')}</span>
					</div>
				);
			})()}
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
					{tagsEditable && typeof sel === 'number' && (
							<div class="v2-team-setting v2-team-pick">
								<span class="v2-team-setting-label">Team</span>
								<div class="v2-mode-toggle v2-field-layout-toggle" role="group" aria-label={`Runner ${sel + 1}'s team`}>
									{TEAM_LABELS.map((label, t) => (
										<button type="button" key={label} class={tags[sel] === t ? 'active' : ''} onClick={() => setRunnerTeam(sel as number, t as TeamTag)}>{label}</button>
									))}
								</div>
							</div>
					)}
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
					{editable ? 'Choose a runner to edit it, fill it from Umas, or swap it. Drag a runner onto another cell to trade places (press and hold on a touch screen).' : 'Choose a cell to see its runner.'}
				</p>
			)}
		</Modal>
	);
}

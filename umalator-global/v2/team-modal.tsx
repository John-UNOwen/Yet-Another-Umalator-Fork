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
import { useConfirmPrompt } from './components/ConfirmDialog';
import { showUndoNotice, UNDO_NOTICE_MS } from './components/UndoNotice';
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
	resizeField, sameRunners,
} from './team-presets';
import { validateAndParseUmaJson } from './storage';
import { loadTeamPresets } from './team-presets';
import { mergeListsById } from './session-sync';
import { FieldLayout, LAYOUT_OPTIONS } from './conditions';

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
	const teamsRef = useRef(teams);
	teamsRef.current = teams;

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
	const shownGate = fieldGate(gate, size) ?? 0;
	const cells = useMemo(() => gridCells(shownGate, h2h, size), [shownGate, h2h, size]);
	const sitsOut = h2h ? runners.length - 1 : null;

	const [sel, setSel] = useState<Sel>(null);
	const [swapping, setSwapping] = useState(false);
	const [tab, setTab] = useState<EditorTab>('edit');
	const [umasView, setUmasView] = useState<UmasView>('saved');
	const [clip, setClip] = useState<UmaState | null>(null);
	const [notice, setNotice] = useState('');
	const editorRef = useRef<HTMLDivElement>(null);
	const prevSelRef = useRef<Sel>(null);
	const { ask: askConfirm, dialog: confirmDialog } = useConfirmPrompt();

	useEffect(() => { setSel(null); setSwapping(false); setNotice(''); }, [fieldId, isOpen]);
	useEffect(() => { setSwapping(false); }, [sel]);

	// Bring the editor into view and focus it when a runner sits below the fold.
	useEffect(() => {
		const prev = prevSelRef.current;
		prevSelRef.current = sel;
		if (sel === null || prev === sel) return;
		const editor = editorRef.current;
		if (!editor) return;
		const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
		const body = editor.closest('.v2-modal-body') as HTMLElement | null;
		if (body) {
			const er = editor.getBoundingClientRect();
			const br = body.getBoundingClientRect();
			const inView = er.top >= br.top - 1 && er.top < br.bottom - 40;
			if (!inView) editor.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
		}
		editor.focus({ preventScroll: true });
	}, [sel]);

	const backToGrid = useCallback(() => {
		if (sel === null) return;
		const editor = editorRef.current;
		const body = editor?.closest('.v2-modal-body') as HTMLElement | null;
		const cell = body?.querySelector<HTMLElement>(`[data-cell="${sel}"]`) ?? null;
		if (!cell || !body) return;
		const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
		const cr = cell.getBoundingClientRect();
		const br = body.getBoundingClientRect();
		const inView = cr.top >= br.top && cr.bottom <= br.bottom;
		if (!inView) cell.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'center' });
		cell.focus({ preventScroll: true });
	}, [sel]);

	const options = useMemo(() => [
		...Object.entries(builtins).map(([value, p]) => ({ value, label: `${p.name} (built-in)` })),
		...teams.map((t) => ({ value: teamFieldId(t), label: t.name })),
	], [builtins, teams]);

	const updateTeam = useCallback((fn: (t: TeamPreset) => TeamPreset) => {
		if (!team) return;
		onTeamsChange(teams.map((t) => (t.id === team.id ? fn(t) : t)));
	}, [team, teams, onTeamsChange]);

	const restoreFieldRecord = useCallback((record: TeamPreset, index: number, wasSelected: boolean) => {
		const memory = teamsRef.current;
		const current = mergeListsById(memory, loadTeamPresets());
		const copy = JSON.parse(JSON.stringify(record)) as TeamPreset;
		const at = current.findIndex((t) => t.id === record.id);
		if (at >= 0 && memory.some((t) => t.id === record.id)) {
			current[at] = copy;
		} else {
			const rest = current.filter((t) => t.id !== record.id);
			rest.splice(Math.min(Math.max(index, 0), rest.length), 0, copy);
			onTeamsChange(rest);
			if (wasSelected) onFieldChange(teamFieldId(record));
			return;
		}
		onTeamsChange(current);
		if (wasSelected) onFieldChange(teamFieldId(record));
	}, [onTeamsChange, onFieldChange]);

	const setRunner = useCallback((i: number, u: UmaState) => {
		updateTeam((t) => ({ id: t.id, name: t.name, runners: t.runners.map((r, j) => (j === i ? u : r)) }));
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
	const handleResize = (next: number) => {
		if (next === size) return;
		const fill = builtins.default.runners.map(mobRunnerToUma);
		const resized = resizeField({ runners }, next, fill);
		if (!team) {
			addTeam(`${builtin!.name.slice(0, MAX_NAME - ' copy'.length).trimEnd()} copy`, resized.runners);
			return;
		}
		// Runners the default fill would bring back unchanged are no loss.
		const same = (a: UmaState, b: UmaState) => sameRunners([validateAndParseUmaJson(a)!], [validateAndParseUmaJson(b)!]);
		const lost = runners.slice(next - 1).some((u, i) => !same(u, fill[(next - 1 + i) % fill.length]));
		const warnings = [
			lost ? (next === size - 1 ? `Runner ${runners.length} is removed from "${team.name}".` : `Runners ${next} to ${runners.length} are removed from "${team.name}".`) : '',
		].filter(Boolean);
		const previous = JSON.parse(JSON.stringify(team)) as TeamPreset;
		const index = teams.findIndex((t) => t.id === team.id);
		const wasSelected = fieldId === teamFieldId(team);
		const apply = () => {
			updateTeam((t) => ({ id: t.id, name: t.name, runners: resized.runners }));
			if (typeof sel === 'number' && sel >= next - 1) setSel(null);
			if (next >= size) return;
			showUndoNotice({
				text: `Field "${team.name}" resized to ${next}.`,
				actionLabel: 'Undo',
				timeout: UNDO_NOTICE_MS,
				onAction: () => restoreFieldRecord(previous, index, wasSelected),
			});
		};
		if (!warnings.length) {
			apply();
			return;
		}
		askConfirm({
			promptId: 'resize-field',
			title: 'Remove runners?',
			message: warnings.join(' '),
			confirmLabel: 'Remove runners',
			danger: true,
			onConfirm: apply,
		});
	};
	const handleDelete = () => {
		if (!team) return;
		const previous = JSON.parse(JSON.stringify(team)) as TeamPreset;
		const index = teams.findIndex((t) => t.id === team.id);
		const wasSelected = fieldId === teamFieldId(team);
		askConfirm({
			promptId: 'delete-field',
			title: 'Delete field?',
			message: `"${team.name}" is deleted, and Default takes its place.`,
			confirmLabel: 'Delete',
			danger: true,
			onConfirm: () => {
				onTeamsChange(teams.filter((t) => t.id !== team.id));
				onFieldChange('default');
				showUndoNotice({
					text: `Field "${team.name}" deleted.`,
					actionLabel: 'Undo',
					timeout: UNDO_NOTICE_MS,
					onAction: () => restoreFieldRecord(previous, index, wasSelected),
				});
			},
		});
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
				updateTeam((t) => {
					const res = swapCells(t.runners, shownGate, shownGate, otherGate);
					return { id: t.id, name: t.name, runners: res.runners };
				});
				setGate(otherGate); // swapping you into a cell puts you at its gate
			} else if (editable) {
				// Head-to-head: you and Uma 2 move together, and the runners in
				// the way take the gates you left. Everyone else stays put.
				updateTeam((t) => ({ id: t.id, name: t.name, runners: moveYou(t.runners, shownGate, otherGate, true) }));
				setGate(otherGate);
			} else {
				// A built-in field can't be reordered: only your gate moves.
				setGate(otherGate);
			}
			if (select) setSel('you');
			return;
		}
		updateTeam((t) => {
			const next = t.runners.slice();
			[next[a as number], next[b as number]] = [next[b as number], next[a as number]];
			return { id: t.id, name: t.name, runners: next };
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
		setNotice(next !== null ? `Runner ${sel + 1} set. Now pick runner ${next + 1}.` : `Runner ${sel + 1} set.`);
		setSel(next);
	}, [sel, setRunner, runners.length]);

	const cellView = (c: GridCell, g: number | null) => {
		const isYou = c === 'you', isUma2 = c === 'uma2';
		const u = isYou ? uma1 : isUma2 ? uma2 : runners[c as number];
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
				class={`v2-team-cell${isYou ? ' you' : ''}${isUma2 ? ' uma2' : ''}${selected ? ' selected' : ''}${target ? ' target' : ''}${g === null ? ' out' : ''}${dragging ? ' dragging' : ''}${dropOn ? ' drop-on' : ''}`}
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
			</button>
		);
	};

	const selRunner = typeof sel === 'number' ? runners[sel] : null;

	return (
		<Modal isOpen={isOpen} onClose={onClose} title="Edit field" size="xl" className="v2-team-modal">
			{confirmDialog}
			<div class="v2-team-toolbar">
				<CustomSelect value={fieldId} onChange={(v) => onFieldChange(v as string)} options={options} className="v2-team-select" ariaLabel="Field" />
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
					Built-in field. Duplicate it or change its size to get your own copy.
				</div>
			)}

			<div class="v2-team-settings">
				<div class="v2-team-setting">
					<span class="v2-team-setting-label">Field size</span>
					<CustomSelect value={size} onChange={(v) => handleResize(Number(v))} options={SIZE_OPTIONS} className="v2-team-size-select" ariaLabel="Field size" />
				</div>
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
						{LAYOUT_OPTIONS.map((o) => (
							<button type="button" key={o.value} title={o.title} class={layout === o.value ? 'active' : ''} onClick={() => setLayout(o.value)}>{o.label}</button>
						))}
					</div>
				</div>
			</div>
			<p class="v2-team-hint">
				{fixed
					? 'The grid is the starting order.'
					: 'You get a random gate each race. Runners fill the rest in this order.'}
				{h2h && ' Head-to-head (Compare only): Uma 2 takes the next gate and runner ' + runners.length + ' sits out. Each race runs twice, with your two gates swapped.'}
				{size > FIELD_SIZE && ' A field of 18 takes about twice as long as 9.'}
			</p>
			{props.saveError && (
				<div class="v2-team-error" role="alert">{props.saveError}</div>
			)}
			{props.teamErrors.length > 0 && (
				<div class="v2-team-error" role="alert">This field can't run: {props.teamErrors.join(' ')}</div>
			)}
			{props.droppedSkills > 0 && (
				<div class="v2-team-warning">{props.droppedSkills} skill{props.droppedSkills === 1 ? '' : 's'} can't be simulated yet, so runners race without {props.droppedSkills === 1 ? 'it' : 'them'}.</div>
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
				<div
					class="v2-team-editor"
					ref={editorRef}
					tabIndex={-1}
					role="region"
					aria-label={sel === 'you' ? 'Your editor' : `Runner ${sel + 1} editor`}
				>
					<div class="v2-team-editor-header">
						<strong>
							{sel === 'you' ? 'You (Uma 1)' : `Runner ${sel + 1}`}
							{fixed && sel !== 'you' && cells.indexOf(sel) >= 0 && ` · Gate ${cells.indexOf(sel) + 1}`}
						</strong>
						<div class="v2-team-actions">
							<Button variant="secondary" size="sm" onClick={backToGrid} icon={<LayoutGrid size={12} />}>
								Back to grid
							</Button>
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
							This is the uma you test. Change it in Edit umas.
							{fixed ? ' Swap moves your gate.' : ' Set Gate to Fixed to choose your start.'}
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
								<button type="button" class={`v2-uma-tab-umas ${tab === 'umas' ? 'active' : ''}`} onClick={() => setTab('umas')}><LayoutGrid size={14} /> My umas</button>
							</div>
							<div class="v2-team-editor-body">
								{tab === 'edit' && selRunner && (
									<V2UmaPanel
										key={sel}
										course={props.course}
										state={selRunner}
										onChange={(upd) => setRunner(sel as number, { ...selRunner, ...upd })}
										onLoad={(s) => setRunner(sel as number, { ...s, forcedSkillPositions: {} })}
										title={`Runner ${(sel as number) + 1}`}
										courseDistance={props.courseDistance}
										hideNotInGame={props.hideNotInGame}
										globalsimSkillIds={props.globalsimSkillIds}
										onOpenAllSaved={() => { setTab('umas'); setUmasView('saved'); }}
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
					{editable ? 'Pick a runner to edit it. Drag one onto another to swap them (press and hold on touch).' : 'Pick a cell to see its runner.'}
				</p>
			)}
		</Modal>
	);
}

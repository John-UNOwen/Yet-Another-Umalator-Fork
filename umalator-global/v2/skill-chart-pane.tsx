/**
 * Skill Chart Pane Component
 *
 * Copyright (c) 2026 TheCing (https://github.com/TheCing/uma-tools)
 * Licensed under GPL-3.0-or-later
 *
 * Main table for skill chart mode with TanStack table
 */

import { h, Fragment, createContext } from 'preact';
import { memo } from 'preact/compat';
import { useState, useMemo, useEffect, useId, useCallback, useContext, useRef } from 'preact/hooks';
import { EyeOff } from 'lucide-react';
import {
	type ColumnDef, type SortingState, type Row,
	useReactTable, flexRender, getSortedRowModel, getCoreRowModel
} from '@tanstack/react-table';

import type { SkillChartResult } from './skill-chart-types';
import { calculateSkillCost, isInheritedSkill, isPurpleSkill, umaForUniqueSkill } from './skill-chart-utils';
import { skillDisplayName } from './skill-name';
import skillmeta from '../../skill_meta.json';
import umas from '../../umas.json';
import icons from '../../icons.json';
// The game's gold ring icons, uncropped. Outfits the asset dump lacks fall back to icons.json.
import ringIcons from '../../icons-ring.json';
import notInGame from '../not-in-game.json';
import { resolveBase } from '../../components/base-path';
import { skillIconUrl } from './icon-urls';
import { hidesOwnedSkill, noEffectText, showsNoEffect, winRateChangeCell, winRateChangeOf } from './chart-fixes';
import { sameChartResult } from './skill-chart-rows';

interface SkillChartPaneProps {
	data: SkillChartResult[];
	courseDistance: number;
	hints: Map<string, number>;
	hasSkills: Map<string, string>;
	/** The uma's Fast Learner condition: every price is 10% lower. */
	fastLearner?: boolean;
	updateHint: (id: string, hint: number) => void;
	onRunTypeChange: (type: string) => void;
	onSelectionChange: (skillId: string) => void;
	onInfoClick: (skillId: string) => void;
	onDblClickRow: (skillId: string) => void;
	showUmaIcons: boolean;
	hideOwned: boolean;
	hidePurple: boolean;
	inheritedOnly: boolean;
	hideNotInGame: boolean;
	/** GlobalSim mode: active skill table — rows outside it are hidden (decision D5). */
	globalsimSkillIds?: ReadonlySet<string> | null;
	dirty?: boolean;
	stopped?: boolean;
	/** Previous run's rows while a new run runs. */
	previous?: boolean;
	selectedSkillId?: string;
	hiddenSkills: Set<string>;
	onHideSkill: (skillId: string) => void;
}

/**
 * Format bashin value for display
 */
function formatBasinn(info: any) {
	return info.getValue().toFixed(2).replace('-0.00', '0.00') + ' L';
}

/**
 * GlobalSim rows (Phase 5): Mean shows the paired-seed margin mean ± half
 * the 95% CI in lengths. Missing values render as em-dashes (the existing
 * per-engine unavailable pattern, see results-pane).
 */
function meanTitle(row: SkillChartResult): string | undefined {
	const gs = row.globalsim;
	if (!gs) return undefined;
	const pct = (rate: number) => `${(rate * 100).toFixed(1)}%`;
	return `Mean ± 95% CI over ${gs.n} races`
		+ (Number.isFinite(gs.winRate) ? `\nWith the skill: ahead in ${pct(gs.winRate)}, behind in ${pct(gs.lossRate)}, tied in ${pct(gs.tieRate)}` : '');
}

function formatMeanCell(info: any) {
	const gs = info.row.original.globalsim;
	if (!gs) return formatBasinn(info);
	const mean = info.getValue() as number;
	const half = Number.isFinite(gs.ci95[0]) && Number.isFinite(gs.ci95[1]) ? (gs.ci95[1] - gs.ci95[0]) / 2 : NaN;
	const text = showsNoEffect(mean, gs.ci95, gs.n)
		? noEffectText(gs.n)
		: Number.isFinite(mean)
			? `${mean.toFixed(2).replace('-0.00', '0.00')} ±${Number.isFinite(half) ? half.toFixed(2) : '—'}\u00A0L`
			: '—';
	return <span class="v2-gs-chart-mean" title={meanTitle(info.row.original)}>{text}</span>;
}

/** Orders a numeric column with missing values (NaN) below every number, so they end up last in a descending sort. */
function sortMissingLow(a: any, b: any, columnId: string): number {
	const x = a.getValue(columnId); const y = b.getValue(columnId);
	const xf = Number.isFinite(x); const yf = Number.isFinite(y);
	return xf && yf ? +(y < x) - +(x < y) : +xf - +yf;
}

/**
 * Skill name cell with icon
 */
function skillNameIcon(id: string, showUmaIcons: boolean): string | undefined {
	if (showUmaIcons) {
		const umaId = umaForUniqueSkill(id);
		const icon = umaId && (ringIcons[umaId] || icons[umaId]);
		if (icon) return resolveBase(icon);
	}
	return skillIconUrl(skillmeta[id]?.iconId);
}

function SkillNameCell(props: { id: string; showUmaIcons: boolean }) {
	const { id, showUmaIcons } = props;

	// Debug: log if id is missing
	if (!id) {
		console.warn('[SkillNameCell] Missing skill id');
		return <div class="v2-skill-chart-skill-name"><span>???</span></div>;
	}

	const name = skillDisplayName(id);
	const src = skillNameIcon(id, showUmaIcons);
	return (
		<div class="v2-skill-chart-skill-name">
			{src
				? <img src={src} alt="" />
				: <img alt="" style={{ visibility: 'hidden' }} />}
			<span>{name}</span>
		</div>
	);
}

/**
 * SP Cost cell with hint adjustment buttons
 */
function SkillCostCell(props: {
	id: string;
	hint: number;
	hints: Map<string, number>;
	ownedSkills: Map<string, string>;
	fastLearner?: boolean;
	updateHint: (id: string, hint: number) => void;
}) {
	const { id, hint, hints, ownedSkills, fastLearner, updateHint } = props;
	const cost = calculateSkillCost(id, hints, ownedSkills, fastLearner);

	return (
		<Fragment>
			<button
				class={`v2-hint-btn v2-chart-hint-btn v2-hint-down${hint === 0 ? ' disabled' : ''}`}
				disabled={hint === 0}
				onClick={() => updateHint(id, hint - 1)}
				type="button"
			>−</button>
			<span class="v2-hinted-cost">{cost}</span>
			<button
				class={`v2-hint-btn v2-chart-hint-btn v2-hint-up${hint === 5 ? ' disabled' : ''}`}
				disabled={hint === 5}
				onClick={() => updateHint(id, hint + 1)}
				type="button"
			>+</button>
			{hint > 0 && <span class="v2-hint-level">{hint}</span>}
		</Fragment>
	);
}

interface TrackView {
	group: string;
	selected: string;
	pick: (type: string) => void;
}
const TrackViewContext = createContext<TrackView>({ group: '', selected: 'mean', pick: () => {} });

/**
 * Header with the radio that picks the track view. Built once per column: a new
 * function per render would remount the radio and drop keyboard focus.
 */
function trackHeader(type: string, text: string) {
	return function TrackHeader() {
		const view = useContext(TrackViewContext);
		return (
			<div class="v2-skill-chart-header">
				<input
					type="radio"
					name={view.group}
					checked={view.selected === type}
					title={`Show ${text.toLowerCase()} on chart`}
					onClick={() => view.pick(type)}
				/>
				<span>{text}</span>
			</div>
		);
	};
}
const MinHeader = trackHeader('min', 'Minimum');
const MaxHeader = trackHeader('max', 'Maximum');
const MeanHeader = trackHeader('mean', 'Mean');

/**
 * Main Skill Chart Table Component
 */
interface ChartRowProps {
	row: Row<SkillChartResult>;
	id: string;
	selected: boolean;
	expanded: boolean;
	visibleColumnIds: string;
	visibleColumns: Set<string>;
	hint: number;
	cost: number;
	showUmaIcons: boolean;
	fastLearner?: boolean;
	colSpan: number;
	expandedContent: any;
}

/** The DOM a row keeps matches every input it displays, so a skipped render cannot go stale. */
function sameChartRow(prev: ChartRowProps, next: ChartRowProps): boolean {
	if (prev.id !== next.id) return false;
	if (prev.selected !== next.selected || prev.expanded !== next.expanded) return false;
	if (prev.showUmaIcons !== next.showUmaIcons) return false;
	if (prev.visibleColumnIds !== next.visibleColumnIds) return false;
	if (prev.fastLearner !== next.fastLearner) return false;
	if (prev.colSpan !== next.colSpan) return false;
	if (prev.hint !== next.hint || prev.cost !== next.cost) return false;
	if (prev.row.original !== next.row.original && !sameChartResult(prev.row.original, next.row.original)) return false;
	return true;
}

const ChartRow = memo(function ChartRow(props: ChartRowProps) {
	const rowClass = [props.selected ? 'selected' : '', props.expanded ? 'expanded' : ''].filter(Boolean).join(' ');
	const mainRow = (
		<tr data-skillid={props.id} class={rowClass}>
			{props.row.getAllCells().filter(cell => props.visibleColumns.has(cell.column.id)).map(cell => (
				<td key={cell.id} class={`v2-chart-col-${cell.column.id}`}>
					{flexRender(cell.column.columnDef.cell, cell.getContext())}
				</td>
			))}
		</tr>
	);
	if (!props.expanded) return mainRow;
	return (
		<Fragment>
			{mainRow}
			<tr class="v2-chart-details-row">
				<td colSpan={props.colSpan}>
					{props.expandedContent}
				</td>
			</tr>
		</Fragment>
	);
}, sameChartRow);

export function SkillChartPane(props: SkillChartPaneProps) {
	const radioGroup = useId();
	const [selectedType, setSelectedType] = useState('mean');
	const [expandedId, setExpandedId] = useState<string | null>(null);
	const [narrow, setNarrow] = useState(() =>
		typeof window !== 'undefined' && window.matchMedia('(max-width: 768px)').matches
	);
	useEffect(() => {
		const mq = window.matchMedia('(max-width: 768px)');
		const onChange = () => setNarrow(mq.matches);
		mq.addEventListener('change', onChange);
		return () => mq.removeEventListener('change', onChange);
	}, []);
	// Callbacks stay stable so memoised rows skip when only the stream moves.
	const latest = useRef(props);
	latest.current = props;
	const expandTimer = useRef<number | null>(null);
	const clearExpandTimer = useCallback(() => {
		if (expandTimer.current !== null) {
			window.clearTimeout(expandTimer.current);
			expandTimer.current = null;
		}
	}, []);
	useEffect(() => clearExpandTimer, [clearExpandTimer]);
	const headerClick = useCallback((type: string) => {
		setSelectedType(type);
		latest.current.onRunTypeChange(type + 'run');
	}, []);
	const trackView = useMemo(
		() => ({ group: radioGroup, selected: selectedType, pick: headerClick }),
		[radioGroup, selectedType, headerClick],
	);
	const onHideSkill = useCallback((id: string) => latest.current.onHideSkill(id), []);
	const updateHint = useCallback((id: string, hint: number) => latest.current.updateHint(id, hint), []);

	// Phones keep Name, Mean, Fires and SP. The rest sits in the row details.
	const narrowedColumns = new Set(['hide', 'min', 'max', 'gsn', 'gsfired', 'gswins', 'bsp']);
	const columnShown = (id: string) => !narrow || !narrowedColumns.has(id);

	// Filter data based on hideOwned and hidePurple
	const filteredData = useMemo(() => {
		let data = props.data;

		if (props.hideOwned) {
			data = data.filter(row => !hidesOwnedSkill(row.id, props.hasSkills));
		}

		if (props.hidePurple) {
			data = data.filter(row => !isPurpleSkill(row.id));
		}

		if (props.inheritedOnly) {
			data = data.filter(row => isInheritedSkill(row.id));
		}

		if (props.hideNotInGame && notInGame.skills.length > 0) {
			const notInGameSet = new Set(notInGame.skills);
			data = data.filter(row => !notInGameSet.has(row.id));
		}

		// GlobalSim mode: uncovered skills never reach the engine, so no rows for them.
		if (props.globalsimSkillIds) {
			const active = props.globalsimSkillIds;
			data = data.filter(row => active.has(row.id));
		}

		if (props.hiddenSkills.size > 0) {
			data = data.filter(row => !props.hiddenSkills.has(row.id));
		}

		return data;
	}, [props.data, props.hideOwned, props.hidePurple, props.inheritedOnly, props.hideNotInGame, props.globalsimSkillIds, props.hasSkills, props.hiddenSkills]);

	// GlobalSim rows present? (Phase 5) Gates the extra columns on/off; the
	// classic table (v1/v2 engine data) never carries a globalsim block.
	const gsActive = useMemo(() => props.data.some(r => !!r.globalsim), [props.data]);

	// One cost pass per render, shared by sorting, cells and expanded details.
	const costById = useMemo(() => {
		const costs = new Map<string, number>();
		for (const row of filteredData) {
			costs.set(row.id, calculateSkillCost(row.id, props.hints, props.hasSkills, props.fastLearner));
		}
		return costs;
	}, [filteredData, props.hints, props.hasSkills, props.fastLearner]);

	const columns: ColumnDef<SkillChartResult, any>[] = useMemo(() => [{
		id: 'hide',
		header: () => null,
		accessorKey: 'id',
		cell: (info) => (
			<button
				class="v2-skill-hide-btn"
				title="Hide skill"
				aria-label="Hide skill"
				type="button"
				onClick={(e) => { e.stopPropagation(); onHideSkill(info.getValue()); }}
			>
				<EyeOff size={12} />
			</button>
		),
		enableSorting: false,
		size: 28,
	}, {
		header: (c) => <span>Skill name</span>,
		accessorKey: 'id',
		cell: (info) => <SkillNameCell id={info.getValue()} showUmaIcons={props.showUmaIcons} />,
		// Sort by the name the cell shows. It sorted by the first entry and
		// showed the last, and never returned 0 for equal names.
		sortingFn: (a, b, _) => skillDisplayName(a.getValue('id')).localeCompare(skillDisplayName(b.getValue('id')))
	}, {
		header: MinHeader,
		accessorKey: 'min',
		cell: formatBasinn
	}, {
		header: MaxHeader,
		accessorKey: 'max',
		cell: formatBasinn,
		sortDescFirst: true
	}, {
		header: MeanHeader,
		accessorKey: 'mean',
		cell: formatMeanCell,
		sortDescFirst: true
	},
	// GlobalSim-only extra columns (Phase 5). Absent unless a row carries a
	// globalsim block, so the classic table — columns and rows — renders as
	// before. Mean margin stays the primary margin sort (classic behavior).
	...(gsActive ? [{
		header: (c: any) => <span title="Races run for this skill">Races</span>,
		id: 'gsn',
		accessorFn: (row: SkillChartResult) => row.globalsim?.n ?? NaN,
		cell: (info: any) => Number.isFinite(info.getValue()) ? info.getValue().toLocaleString('en-US') : <span>—</span>,
		sortingFn: sortMissingLow,
		sortDescFirst: true,
	}, {
		header: (c: any) => <span>Activation</span>,
		id: 'gsact',
		accessorFn: (row: SkillChartResult) => row.globalsim?.activationRate ?? NaN,
		cell: (info: any) => {
			const gs = info.row.original.globalsim;
			const rate = gs?.activationRate;
			if (!gs || rate == null || !Number.isFinite(rate)) return <span title="Activations not counted">—</span>;
			const mean = gs.activationMean;
			return <span title={`${Number.isFinite(mean as number) ? (mean as number).toFixed(2) : '—'} activations per race`}>{`${(rate * 100).toFixed(0)}%`}</span>;
		},
		sortingFn: sortMissingLow,
		sortDescFirst: true,
	}, {
		header: (c: any) => <span title="Average gain in races where it activated">When activated</span>,
		id: 'gsfired',
		accessorFn: (row: SkillChartResult) => row.globalsim?.firedMean ?? NaN,
		cell: (info: any) => Number.isFinite(info.getValue()) ? formatBasinn(info) : <span>—</span>,
		sortingFn: sortMissingLow,
		sortDescFirst: true,
	}, {
		header: (c: any) => <span title="Wins gained minus wins lost, as % of races. Hover a cell for both.">Win rate change</span>,
		id: 'gswins',
		accessorFn: (row: SkillChartResult) => winRateChangeOf(row.globalsim ?? {}),
		cell: (info: any) => {
			const net = info.getValue() as number;
			if (!Number.isFinite(net)) return <span>—</span>;
			const gs = info.row.original.globalsim;
			const cell = winRateChangeCell(gs);
			return <span title={cell.title}>{cell.text}</span>;
		},
		sortingFn: sortMissingLow,
		sortDescFirst: true,
	}] satisfies ColumnDef<SkillChartResult, any>[] : []),
	{
		header: (c) => <span>SP cost</span>,
		id: 'spcost',
		accessorFn: (row) => ({ id: row.id, hint: props.hints.get(row.id) || 0 }),
		cell: (info) => (
			<SkillCostCell
				{...info.getValue()}
				hints={props.hints}
				ownedSkills={props.hasSkills}
				fastLearner={props.fastLearner}
				updateHint={updateHint}
			/>
		),
		sortingFn: (a, b) => {
			const ac = costById.get(a.getValue('id')) ?? 0;
			const bc = costById.get(b.getValue('id')) ?? 0;
			return +(bc < ac) - +(ac < bc);
		},
		sortDescFirst: false
	}, {
		header: (c) => <span>L / SP</span>,
		id: 'bsp',
		accessorFn: (row) => row.mean / (costById.get(row.id) ?? 0),
		cell: (info) => {
			const x = info.getValue();
			return Number.isFinite(x) ? x.toFixed(3) : '--';
		},
		sortingFn: sortMissingLow,
		sortDescFirst: true
	}], [props.showUmaIcons, props.hints, props.hasSkills, props.fastLearner, onHideSkill, updateHint, gsActive, costById]);

	const visibleColumnIds = useMemo(
		() => columns
			.filter(c => columnShown(c.id ?? (c as any).accessorKey))
			.map(c => c.id ?? (c as any).accessorKey)
			.join(','),
		[columns, narrow],
	);
	const visibleColumns = useMemo(() => new Set(visibleColumnIds ? visibleColumnIds.split(',') : []), [visibleColumnIds]);
	const visibleColumnCount = visibleColumns.size;

	const [sorting, setSorting] = useState<SortingState>([{ id: 'mean', desc: true }]);

	const table = useReactTable({
		columns,
		data: filteredData,
		getCoreRowModel: getCoreRowModel(),
		getSortedRowModel: getSortedRowModel(),
		onSortingChange: setSorting,
		enableSortingRemoval: false,
		state: { sorting }
	});

	const handleClick = useCallback((e: MouseEvent) => {
		const tr = (e.target as HTMLElement).closest('tr');
		if (tr == null) return;
		e.stopPropagation();

		const id = tr.dataset.skillid;
		if (!id) return;

		if ((e.target as HTMLElement).tagName === 'IMG') {
			latest.current.onInfoClick(id);
			return;
		}
		if ((e.target as HTMLElement).closest('button, input, a')) return;

		// Single click: update track visualization
		latest.current.onSelectionChange(id);
		// Phones keep the extra values in the expanded details instead of columns.
		// Wait out a double click first, so the row does not move under it.
		if (e.detail <= 1 && window.matchMedia('(max-width: 768px)').matches) {
			clearExpandTimer();
			const clickedId = id;
			expandTimer.current = window.setTimeout(() => {
				expandTimer.current = null;
				setExpandedId(prev => (prev === clickedId ? null : clickedId));
			}, 180);
		}
	}, [clearExpandTimer]);

	const handleDblClick = useCallback((e: MouseEvent) => {
		const tr = (e.target as HTMLElement).closest('tr');
		if (tr == null) return;
		e.stopPropagation();
		e.preventDefault();

		const id = tr.dataset.skillid;
		if (!id) return;

		clearExpandTimer();
		if ((e.target as HTMLElement).tagName === 'IMG') {
			return;
		}
		// Row buttons keep their own click.
		if ((e.target as HTMLElement).closest('button')) {
			return;
		}

		// Double click: add skill to uma
		latest.current.onDblClickRow(id);
	}, [clearExpandTimer]);

	// Every row renders its cells. A few hundred rows need no virtualization,
	// and a row cannot stick as a name-only placeholder.
	const costOf = (row: SkillChartResult) => costById.get(row.id) ?? 0;
	const fmtLength = (x: number) =>
		Number.isFinite(x) ? `${x.toFixed(2).replace('-0.00', '0.00')} L` : '—';
	const expandedDetails = (row: SkillChartResult) => {
		const gs = row.globalsim;
		const ratio = row.mean / costOf(row);
		const items: Array<[string, any]> = [
			['Minimum', fmtLength(row.min)],
			['Maximum', fmtLength(row.max)],
		];
		if (gs) {
			items.push(['Races', Number.isFinite(gs.n) ? gs.n.toLocaleString('en-US') : '—']);
			items.push(['When activated', fmtLength(gs.firedMean)]);
			items.push(['Win rate change', winRateChangeCell(gs).text]);
		}
		items.push(['L / SP', Number.isFinite(ratio) ? ratio.toFixed(3) : '--']);
		return (
			<div class="v2-chart-expanded-details">
				{items.map(([label, value]) => (
					<div key={label} class="v2-chart-expanded-item">
						<span class="v2-chart-expanded-label">{label}</span>
						<span class="v2-chart-expanded-value">{value}</span>
					</div>
				))}
				<div class="v2-chart-expanded-item">
					<button
						type="button"
						class="v2-chart-expanded-hide"
						onClick={(e) => { e.stopPropagation(); props.onHideSkill(row.id); }}
					>
						<EyeOff size={12} /> Hide skill
					</button>
				</div>
			</div>
		);
	};

	return (
		<TrackViewContext.Provider value={trackView}>
			{props.previous ? (
				<div class="v2-opt-notice" role="status">
					Results from the previous run.
				</div>
			) : null}
			{props.stopped ? (
				<div class="v2-opt-notice" role="status">
					Stopped early. The Races column shows how many races each skill got.
				</div>
			) : null}
			<div class={`v2-skill-chart-wrapper${props.dirty ? ' dirty' : ''}`}>
				<table class="v2-skill-chart-table">
				{gsActive && props.dirty && (
					<caption
						class="v2-skill-chart-note"
						style={{ captionSide: 'top', textAlign: 'left', fontSize: 12, opacity: 0.75, padding: '4px 8px' }}
					>
						<div>
							<strong>Setup changed since this run. Press RUN to update.</strong>
						</div>
					</caption>
				)}
				<thead>
					{table.getHeaderGroups().map(headerGroup => (
						<tr key={headerGroup.id}>
							{headerGroup.headers.filter(header => columnShown(header.column.id)).map(header => (
								<th key={header.id} colSpan={header.colSpan} class={`v2-chart-col-${header.column.id}`}
									aria-sort={header.column.getIsSorted() === 'asc' ? 'ascending' : header.column.getIsSorted() === 'desc' ? 'descending' : undefined}>
									{!header.isPlaceholder && (
										<div
											// The header sorts on click, Enter and Space. Its radio only picks the track view.
											{...(header.column.getCanSort() ? {
												role: 'button',
												tabIndex: 0,
												onClick: (e: MouseEvent) => {
													if ((e.target as Element).closest('input')) return;
													header.column.getToggleSortingHandler()?.(e);
												},
												onKeyDown: (e: KeyboardEvent) => {
													if ((e.target as Element).closest('input')) return;
													if (e.key !== 'Enter' && e.key !== ' ') return;
													e.preventDefault();
													header.column.getToggleSortingHandler()?.(e);
												},
											} : {})}
											class={`v2-column-header ${({
												'asc': 'sorted-asc',
												'desc': 'sorted-desc',
												'false': ''
											})[header.column.getIsSorted() as string]}`}
											title={header.column.getCanSort() ? ({
												'asc': 'Sort ascending',
												'desc': 'Sort descending',
												'false': 'Clear sort'
											})[header.column.getNextSortingOrder() as string] : ''}
										>
											{flexRender(header.column.columnDef.header, header.getContext())}
										</div>
									)}
								</th>
							))}
						</tr>
					))}
				</thead>
				<tbody onClick={handleClick} onDblClick={handleDblClick}>
					{table.getRowModel().rows.map(row => {
						const id = row.getValue('id') as string;
						const expanded = expandedId === id;
						const hint = props.hints.get(id) ?? 0;
						const cost = costById.get(id) ?? 0;
						return (
							<ChartRow
								key={row.id}
								row={row}
								id={id}
								selected={props.selectedSkillId === id}
								expanded={expanded}
								visibleColumnIds={visibleColumnIds}
								visibleColumns={visibleColumns}
								hint={hint}
								cost={cost}
								showUmaIcons={props.showUmaIcons}
								fastLearner={props.fastLearner}
								colSpan={visibleColumnCount}
								expandedContent={expanded ? expandedDetails(row.original) : null}
							/>
						);
					})}
				</tbody>
			</table>
			</div>
		</TrackViewContext.Provider>
	);
}

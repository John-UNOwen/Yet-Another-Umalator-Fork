/**
 * v2 Uma Panel Components
 * Compact horse configuration for the drawer
 *
 * Copyright (c) 2026 TheCing (https://github.com/TheCing/uma-tools)
 * Licensed under GPL-3.0-or-later
 */

import { h, Fragment } from 'preact';
import { useState, useMemo, useCallback, useRef, useEffect } from 'preact/hooks';
import { createPortal } from 'preact/compat';

import { CustomSelect, IconSelect, Dropdown, Tooltip, useBackdropClose } from './components';
import { useConfirmPrompt } from './components/ConfirmDialog';
import { themePortalRoot } from './components/portal-root';
import { SaveBuildDialog } from './components/SaveBuildDialog';
import { showUndoNotice, UNDO_NOTICE_MS } from './components/UndoNotice';
import { deleteBuild, restoreBuildRecord, saveBuild } from './saved-builds';
import { SkillsSection } from './skills';
import {
	getSavedSlotNames,
	loadHorseSlot,
	downloadHorseJson,
	importHorseJsonMulti,
	copyHorseToClipboard,
	pasteHorseFromClipboard,
	validateAndParseUmaJson,
} from './storage';
import type { ImportCandidate } from './storage';
import { ImportPickerModal } from './import-picker';
import { ChevronRight, Save, Upload, Download, Copy, Clipboard, Trash2, RotateCcw, Camera, LayoutGrid, Columns2, X } from 'lucide-react';
import { OCRModal } from './ocr-modal';
import { attachImportMeta, takeImportMeta } from './import-meta';
import { courseAptitudeFix } from './career-import';
import type { CourseAptitudeFix } from './career-import';

// Import data - use global versions for English names
import umas from '../umas.json';
import icons from '../../icons.json';
import skilldata from '../skill_data.json';
import skillmeta from '../../skill_meta.json';
import { skillGroups } from './skill-chart-utils';
import notInGame from '../not-in-game.json';
import { BASE_PATH, resolveBase } from '../../components/base-path';
import { randomMobIconUrl } from './icon-urls';
import { track } from './analytics';
import type { CourseAptitudeState, CourseShape } from '../../components/course-aptitudes';
import { leftOutSentence } from './left-out';

// ============================================
// UNIQUE SKILL CALCULATION
// ============================================

/**
 * Get the unique skill ID for an uma based on their outfit ID
 * Formula: 100000 + 10000 * (version - 1) + characterIndex * 10 + 1
 * e.g., outfit "102201" -> character 22, version 01 -> skill "100221"
 */
function uniqueSkillForUma(oid: string, starCount: number = 3): string {
	if (oid.length == 0) return '';
	const i = +oid.slice(1, -2);  // Character index (e.g., "22" from "102201")
	const v = +oid.slice(-2);      // Version number (e.g., "01" from "102201")
	const sid = (10000 * (1 + 9 * +(starCount > 2)) + 10000 * (v - 1) + i * 10 + 1).toString();
	// Verify it's a valid skill
	if ((skilldata as Record<string, any>)[sid]) {
		return sid;
	}
	return '';
}

// Universally accessible pink skills (welfare + all '4' prefix skills)
const universallyAccessiblePinks = ['92111091'].concat(
	Object.keys(skilldata).filter(id => id[0] === '4')
);

/**
 * Check if a skill is a "general" skill that should be kept when switching umas
 * General skills: rarity < 3 (white/green/blue) OR universally accessible pinks
 */
function isGeneralSkill(id: string): boolean {
	const baseId = id.split('-')[0];
	const skill = (skilldata as Record<string, any>)[baseId];
	if (!skill) return false;
	return skill.rarity < 3 || universallyAccessiblePinks.includes(baseId);
}

// The uma model lives in uma-state.ts, so data code can use it without this UI module.
import type { Aptitude, Strategy, Mood, UmaState } from './uma-state';
export type { UmaState } from './uma-state';
export { defaultUmaState } from './uma-state';

// ============================================
// STAT RANK CALCULATION
// ============================================

function rankForStat(x: number): number {
	if (x > 1200) {
		return Math.min(18 + Math.floor((x - 1200) / 100) * 10 + Math.floor(x / 10) % 10, 97);
	} else if (x >= 1150) {
		return 17; // SS+
	} else if (x >= 1100) {
		return 16; // SS
	} else if (x >= 400) {
		return 8 + Math.floor((x - 400) / 100);
	} else {
		return Math.floor(x / 50);
	}
}

// ============================================
// UMA PORTRAIT / SELECTOR
// ============================================

interface UmaPortraitProps {
	outfitId: string;
	onSelect: (outfitId: string) => void;
	hideNotInGame?: boolean;
	rosterRating?: number;
	/** GlobalSim mode: active skill table. Outfits whose unique skill id isn't in it are
	 *  hidden from the search/quick-select list (outfits with no unique stay visible). */
	globalsimSkillIds?: ReadonlySet<string> | null;
}

// Outfit values may be a string (epithet) or an object with an epithet property
function outfitName(o: any): string { return typeof o === 'string' ? o : o.epithet; }

// Build search index
const umaAltIds = Object.keys(umas).flatMap(id => Object.keys((umas as any)[id].outfits));
const umaNamesForSearch: Record<string, string> = {};
umaAltIds.forEach(id => {
	const u = (umas as any)[id.slice(0, 4)];
	umaNamesForSearch[id] = (outfitName(u.outfits[id]) + ' ' + u.name[1]).toUpperCase().replace(/\./g, '');
});

function searchNames(query: string): string[] {
	const q = query.trim().toUpperCase().replace(/\./g, '');
	return umaAltIds.filter(oid => umaNamesForSearch[oid].indexOf(q) > -1);
}

export function UmaPortrait({ outfitId, onSelect, hideNotInGame = false, rosterRating, globalsimSkillIds }: UmaPortraitProps) {
	const [isSearchOpen, setIsSearchOpen] = useState(false);
	const closeSearch = useCallback(() => setIsSearchOpen(false), []);
	const backdrop = useBackdropClose(closeSearch);
	const [searchQuery, setSearchQuery] = useState('');
	const [activeIdx, setActiveIdx] = useState(-1);
	const [showUnreleased, setShowUnreleased] = useState(false);
	const inputRef = useRef<HTMLInputElement>(null);
	const listRef = useRef<HTMLUListElement>(null);

	// Reset override toggle when search modal closes
	useEffect(() => {
		if (!isSearchOpen) setShowUnreleased(false);
	}, [isSearchOpen]);

	const uma = outfitId ? (umas as any)[outfitId.slice(0, 4)] : null;
	const suggestions = useMemo(() => {
		let results = searchNames(searchQuery);
		if (hideNotInGame && !showUnreleased && notInGame.outfits.length > 0) {
			const notInGameSet = new Set(notInGame.outfits);
			results = results.filter(oid => !notInGameSet.has(oid));
		}
		// GlobalSim mode: hide outfits whose unique skill isn't in the active table
		// (outfits with no unique skill — empty id — stay visible).
		if (globalsimSkillIds) {
			results = results.filter(oid => {
				const uid = uniqueSkillForUma(oid, 3);
				return !uid || globalsimSkillIds.has(uid);
			});
		}
		return results;
	}, [searchQuery, hideNotInGame, showUnreleased, globalsimSkillIds]);

	// Random mob portrait for empty state
	const randomMob = useMemo(randomMobIconUrl, []);

	const openSearch = useCallback(() => {
		setIsSearchOpen(true);
		setTimeout(() => inputRef.current?.focus(), 0);
	}, []);

	const handleSelect = useCallback((oid: string) => {
		onSelect(oid);
		setIsSearchOpen(false);
		setSearchQuery('');
		setActiveIdx(-1);
	}, [onSelect]);

	const handleKeyDown = useCallback((e: KeyboardEvent) => {
		if (e.isComposing || (e as any).keyCode === 229) return;
		const len = suggestions.length;
		const current = activeIdx >= 0 && activeIdx < len ? activeIdx : -1;
		if (e.key === 'ArrowDown' && len > 0) {
			e.preventDefault();
			setActiveIdx(current < 0 ? 0 : (current + 1) % len);
		} else if (e.key === 'ArrowUp' && len > 0) {
			e.preventDefault();
			setActiveIdx(current < 0 ? len - 1 : (current - 1 + len) % len);
		} else if (e.key === 'Enter' && len > 0) {
			e.preventDefault();
			handleSelect(suggestions[current < 0 ? 0 : current]);
		} else if (e.key === 'Escape') {
			setIsSearchOpen(false);
		}
	}, [suggestions, activeIdx, handleSelect]);

	// Scroll active item into view
	useEffect(() => {
		if (activeIdx >= 0 && listRef.current) {
			const item = listRef.current.children[activeIdx] as HTMLElement;
			item?.scrollIntoView({ block: 'nearest' });
		}
	}, [activeIdx]);

	return (
		<div class="v2-uma-portrait">
			<div
				class="v2-uma-portrait-image"
				role="button"
				tabIndex={0}
				aria-label={uma ? `Change character (${uma.name[1]})` : 'Select character'}
				onClick={openSearch}
				onKeyDown={(e) => {
					if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openSearch(); }
				}}
			>
				<img
					src={outfitId ? resolveBase((icons as any)[outfitId]) : randomMob}
					alt={uma?.name[1] || 'Select character'}
					class={outfitId ? undefined : 'v2-uma-portrait-placeholder'}
				/>
				<div class="v2-uma-portrait-badge">
					<img src={`${BASE_PATH}/icons/utx_ico_umamusume_00.png`} alt="" />
				</div>
			</div>

			<div class="v2-uma-info">
				{uma ? (
					<>
						<span class="v2-uma-epithet">{outfitName(uma.outfits[outfitId])}</span>
						<span class="v2-uma-name">{uma.name[1]}</span>
						{rosterRating != null && (
							<span class="v2-uma-rating" title="Rating of the trained uma this was loaded from (Umas tab)">
								Rating {rosterRating}
							</span>
						)}
					</>
				) : (
					<span class="v2-uma-placeholder">Click portrait to select</span>
				)}
			</div>

			{/* A body child, like the skill picker: inside the drawer (z-index 100)
			    its own z-index could not lift it above the sticky header. */}
			{isSearchOpen && createPortal(
				<div class="v2-uma-search-overlay" {...backdrop}>
					<div class="v2-uma-search-modal" onClick={e => e.stopPropagation()}>
						<input
							ref={inputRef}
							type="text"
							class="v2-uma-search-input"
							placeholder="Search character..."
							value={searchQuery}
							onInput={e => {
								setSearchQuery((e.target as HTMLInputElement).value);
								setActiveIdx(-1);
							}}
							onKeyDown={handleKeyDown}
						/>
						{hideNotInGame && notInGame.outfits.length > 0 && (
							<label class="v2-switch v2-uma-search-toggle">
								<input type="checkbox" checked={showUnreleased}
									onChange={(e) => setShowUnreleased((e.target as HTMLInputElement).checked)}
								/>
								<span class="v2-switch-slider" />
								<span class="v2-switch-label">Show Unreleased ({notInGame.outfits.length})</span>
							</label>
						)}
						<ul ref={listRef} class="v2-uma-search-results">
							{/* Every match is listed: the old 50-row cap hid half the
							    roster and let the arrow keys walk onto rows never drawn. */}
							{suggestions.map((oid, i) => {
								const uid = oid.slice(0, 4);
								const u = (umas as any)[uid];
								return (
									<li
										key={oid}
										class={`v2-uma-search-item ${i === activeIdx ? 'active' : ''}`}
										onClick={() => handleSelect(oid)}
									>
										<img src={resolveBase((icons as any)[oid])} alt="" loading="lazy" />
										<span class="v2-uma-search-epithet">{outfitName(u.outfits[oid])}</span>
										<span class="v2-uma-search-name">{u.name[1]}</span>
									</li>
								);
							})}
						</ul>
					</div>
				</div>,
				themePortalRoot(),
			)}
		</div>
	);
}

// ============================================
// STAT INPUT WITH RANK ICON
// ============================================

interface StatInputProps {
	label: string;
	icon: string;
	value: number;
	onChange: (value: number) => void;
}

export function StatInput({ label, icon, value, onChange }: StatInputProps) {
	const [draft, setDraft] = useState<string | null>(null);
	const rank = rankForStat(value);
	const rankIcon = `${BASE_PATH}/icons/statusrank/ui_statusrank_${(100 + rank).toString().slice(1)}.png`;

	return (
		<div class="v2-stat-input">
			<div class="v2-stat-header">
				<img src={icon} alt={label} class="v2-stat-type-icon" />
				<span class="v2-stat-label">{label}</span>
			</div>
			<div class="v2-stat-value">
				<img src={rankIcon} alt="" class="v2-stat-rank-icon" />
				<input
					type="number"
					min="1"
					max="2000"
					aria-label={label}
					value={draft !== null ? draft : value}
					onFocus={() => setDraft(String(value))}
					onInput={e => {
						const raw = (e.target as HTMLInputElement).value;
						setDraft(raw);
						const n = parseInt(raw);
						if (!isNaN(n)) onChange(Math.min(2000, Math.max(1, n)));
					}}
					onBlur={() => setDraft(null)}
				/>
			</div>
		</div>
	);
}

// ============================================
// STATS GRID
// ============================================

interface StatsGridProps {
	state: UmaState;
	onChange: (updates: Partial<UmaState>) => void;
}

export function StatsGrid({ state, onChange }: StatsGridProps) {
	const stats = [
		{ key: 'speed', label: 'Spd', icon: `${BASE_PATH}/icons/status_00.png` },
		{ key: 'stamina', label: 'Sta', icon: `${BASE_PATH}/icons/status_01.png` },
		{ key: 'power', label: 'Pow', icon: `${BASE_PATH}/icons/status_02.png` },
		{ key: 'guts', label: 'Gut', icon: `${BASE_PATH}/icons/status_03.png` },
		{ key: 'wisdom', label: 'Wit', icon: `${BASE_PATH}/icons/status_04.png` },
	] as const;

	return (
		<div class="v2-stats-grid">
			{stats.map(s => (
				<StatInput
					key={s.key}
					label={s.label}
					icon={s.icon}
					value={state[s.key]}
					onChange={val => onChange({ [s.key]: val })}
				/>
			))}
		</div>
	);
}

// ============================================
// APTITUDE SELECT
// ============================================

const APTITUDES: Aptitude[] = ['S', 'A', 'B', 'C', 'D', 'E', 'F', 'G'];

// Build aptitude icon options
const APTITUDE_OPTIONS = APTITUDES.map(a => {
	const idx = 7 - APTITUDES.indexOf(a);
	return {
		value: a,
		iconSrc: `${BASE_PATH}/icons/utx_ico_statusrank_${(100 + idx).toString().slice(1)}.png`,
		label: `Rank ${a}`
	};
});

interface AptitudeSelectProps {
	value: Aptitude;
	onChange: (value: Aptitude) => void;
	label: string;
}

export function AptitudeSelect({ value, onChange, label }: AptitudeSelectProps) {
	return (
		<div class="v2-aptitude-row">
			<span class="v2-aptitude-label">{label}</span>
			<IconSelect
				value={value}
				onChange={v => onChange(v as Aptitude)}
				options={APTITUDE_OPTIONS}
				iconSize={22}
				horizontal={true}
			/>
		</div>
	);
}

// ============================================
// MOOD SELECT
// ============================================

const MOOD_OPTIONS = [
	{ value: 2, iconSrc: `${BASE_PATH}/icons/global/utx_ico_motivation_m_04.png`, label: 'Great' },
	{ value: 1, iconSrc: `${BASE_PATH}/icons/global/utx_ico_motivation_m_03.png`, label: 'Good' },
	{ value: 0, iconSrc: `${BASE_PATH}/icons/global/utx_ico_motivation_m_02.png`, label: 'Normal' },
	{ value: -1, iconSrc: `${BASE_PATH}/icons/global/utx_ico_motivation_m_01.png`, label: 'Bad' },
	{ value: -2, iconSrc: `${BASE_PATH}/icons/global/utx_ico_motivation_m_00.png`, label: 'Awful' },
];

interface MoodSelectProps {
	value: Mood;
	onChange: (value: Mood) => void;
}

export function MoodSelect({ value, onChange }: MoodSelectProps) {
	return (
		<div class="v2-aptitude-row">
			<span class="v2-aptitude-label">Mood</span>
			<IconSelect
				value={value}
				onChange={v => onChange(v as Mood)}
				options={MOOD_OPTIONS}
				iconSize={20}
				horizontal={true}
				autoWidth={true}
			/>
		</div>
	);
}

// ============================================
// STRATEGY SELECT
// ============================================

const STRATEGIES: { value: Strategy; label: string }[] = [
	{ value: 'Oonige', label: 'Runaway' },
	{ value: 'Nige', label: 'Front Runner' },
	{ value: 'Senkou', label: 'Pace Chaser' },
	{ value: 'Sasi', label: 'Late Surger' },
	{ value: 'Oikomi', label: 'End Closer' },
];

/** Display labels keyed by UmaState.strategy, derived so there's one source of truth. */
export const STRATEGY_LABELS: Record<string, string> =
	Object.fromEntries(STRATEGIES.map(s => [s.value, s.label]));

interface StrategySelectProps {
	value: Strategy;
	onChange: (value: Strategy) => void;
}

export function StrategySelect({ value, onChange }: StrategySelectProps) {
	const options = STRATEGIES.map(s => ({ value: s.value, label: s.label }));

	return (
		<div class="v2-strategy-row">
			<span class="v2-strategy-label">Running style</span>
			<CustomSelect
				value={value}
				onChange={v => onChange(v as Strategy)}
				options={options}
				className="v2-strategy-select"
			/>
		</div>
	);
}

// ============================================
// APTITUDES SECTION
// ============================================

interface AptitudesSectionProps {
	state: UmaState;
	onChange: (updates: Partial<UmaState>) => void;
}

export function AptitudesSection({ state, onChange }: AptitudesSectionProps) {
	return (
		<div class="v2-aptitudes-section">
			<div class="v2-aptitudes-grid">
				<AptitudeSelect
					label="Surface"
					value={state.surfaceAptitude}
					onChange={v => onChange({ surfaceAptitude: v })}
				/>
				<AptitudeSelect
					label="Distance"
					value={state.distanceAptitude}
					onChange={v => onChange({ distanceAptitude: v })}
				/>
				<AptitudeSelect
					label="Style"
					value={state.strategyAptitude}
					onChange={v => onChange({ strategyAptitude: v })}
				/>
				<MoodSelect
					value={state.mood}
					onChange={v => onChange({ mood: v })}
				/>
			</div>
			<StrategySelect
				value={state.strategy}
				onChange={v => onChange({ strategy: v })}
			/>
		</div>
	);
}

// ============================================
// COLLAPSIBLE SECTION
// ============================================

interface CollapsibleSectionProps {
	title: string;
	defaultOpen?: boolean;
	children: preact.ComponentChildren;
	badge?: string | number;
	headerAction?: preact.ComponentChildren;
}

export function CollapsibleSection({ title, defaultOpen = false, children, badge, headerAction }: CollapsibleSectionProps) {
	const [isOpen, setIsOpen] = useState(defaultOpen);

	return (
		<div class={`v2-collapsible-section ${isOpen ? 'open' : ''}`}>
			<button class="v2-collapsible-header" onClick={() => setIsOpen(!isOpen)}>
				<ChevronRight size={16} className={`v2-collapsible-icon ${isOpen ? 'open' : ''}`} />
				<span class="v2-collapsible-title">{title}</span>
				{headerAction}
				{badge !== undefined && <span class="v2-collapsible-badge">{badge}</span>}
			</button>
			{isOpen && <div class="v2-collapsible-body">{children}</div>}
		</div>
	);
}

// ============================================
// FULL UMA PANEL
// ============================================

interface V2UmaPanelProps {
	state: UmaState;
	onChange: (updates: Partial<UmaState>) => void;
	onLoad?: (state: UmaState) => void;
	onReset?: () => void;
	onResetAll?: () => void;
	title?: string;
	courseDistance?: number;
	/** The selected course, whose grades a game export uses. */
	course: CourseShape;
	hideNotInGame?: boolean;
	wideSkills?: boolean;
	setWideSkills?: (v: boolean) => void;
	/** GlobalSim mode: active skill table (keys of globalsim/skills.json). Null/undefined
	 *  = classic behavior. Gates the outfit list and the skill picker (decision D5). */
	globalsimSkillIds?: ReadonlySet<string> | null;
	headerActions?: preact.ComponentChildren;
}

interface UmaImportNotice {
	leftOut: string[];
	aptitudes?: CourseAptitudeState;
}

export function V2UmaPanel({ state, onChange, onLoad, onReset, onResetAll, title = 'Umamusume', courseDistance, course, hideNotInGame = false, wideSkills = false, setWideSkills, globalsimSkillIds, headerActions }: V2UmaPanelProps) {
	const [savedSlots, setSavedSlots] = useState<string[]>([]);
	const [importNotice, setImportNotice] = useState<UmaImportNotice | null>(null);
	const [panelNotice, setPanelNotice] = useState<string | null>(null);
	const [isOCRModalOpen, setIsOCRModalOpen] = useState(false);
	const [isSaveModalOpen, setIsSaveModalOpen] = useState(false);
	const [saveModalName, setSaveModalName] = useState('');
	const [saveError, setSaveError] = useState('');
	const { ask: askConfirm, dialog: confirmDialog } = useConfirmPrompt();
	const [pickerCandidates, setPickerCandidates] = useState<ImportCandidate[] | null>(null);
	const [ocrPortalHost, setOcrPortalHost] = useState<Element | null>(null);
	const panelRef = useRef<HTMLDivElement>(null);
	const selfChangeRef = useRef(false);

	// A notice belongs to the imported uma. Other loads and swaps clear it, and the
	// metadata they never carry cannot replay it.
	useEffect(() => {
		const meta = takeImportMeta(state);
		if (meta) {
			selfChangeRef.current = false;
			setImportNotice(meta.leftOut.length || meta.aptitudes ? { leftOut: meta.leftOut, aptitudes: meta.aptitudes } : null);
			return;
		}
		if (selfChangeRef.current) {
			selfChangeRef.current = false;
			return;
		}
		setImportNotice(null);
	}, [state]);

	const handlePanelChange = useCallback((updates: Partial<UmaState>) => {
		if (updates.surfaceAptitude !== undefined || updates.distanceAptitude !== undefined) {
			setImportNotice(prev => prev && prev.aptitudes
				? (prev.leftOut.length ? { leftOut: prev.leftOut } : null)
				: prev);
		}
		selfChangeRef.current = true;
		onChange(updates);
	}, [onChange]);

	const handleUseAptitudes = useCallback((fix: CourseAptitudeFix) => {
		if (!importNotice?.aptitudes) return;
		const applied = { label: fix.toLabel, surface: fix.surface, distance: fix.distance };
		setImportNotice(prev => prev && prev.aptitudes
			? { ...prev, aptitudes: { ...prev.aptitudes, applied } }
			: prev);
		selfChangeRef.current = true;
		onChange({
			surfaceAptitude: fix.surface as UmaState['surfaceAptitude'],
			distanceAptitude: fix.distance as UmaState['distanceAptitude'],
		});
	}, [importNotice, onChange]);

	// Refresh saved slots list
	const refreshSlots = useCallback(() => {
		setSavedSlots(getSavedSlotNames());
	}, []);

	// Load slots on mount
	useEffect(() => {
		refreshSlots();
	}, [refreshSlots]);

	const handleOutfitSelect = useCallback((outfitId: string) => {
		// When switching umas, keep only general skills (rarity < 3 or universally accessible)
		// This removes character-specific skills (uniques, golds, pinks) that don't transfer
		let newSkills = state.skills.filter(isGeneralSkill);

		// Also clean up forced positions for removed skills
		const removedSkillIds = new Set(state.skills.filter(id => !isGeneralSkill(id)));
		const newForcedPositions = { ...state.forcedSkillPositions };
		removedSkillIds.forEach(id => {
			delete newForcedPositions[id];
		});

		// Compute star count from outfit rarity
		let starCount = state.starCount || 3;
		if (outfitId) {
			const u = (umas as any)[outfitId.slice(0, 4)]?.outfits?.[outfitId];
			if (u?.rarity) starCount = Math.max(starCount, u.rarity);
		}
		const uniqueLv = starCount % 3 + Math.floor(starCount / 3);

		// Add the NEW uma's unique skill
		if (outfitId) {
			const newUniqueSkill = uniqueSkillForUma(outfitId, starCount);
			if (newUniqueSkill) {
				newSkills.unshift(newUniqueSkill);
			}
		}

		// onChange merges, so an old roster rating would stick to a different character.
		onChange({ outfitId, starCount, uniqueLv, skills: newSkills, forcedSkillPositions: newForcedPositions, rosterRating: undefined });
	}, [onChange, state.skills, state.forcedSkillPositions, state.starCount]);

	// Save handlers
	const handleSaveNew = useCallback(() => {
		const uma = state.outfitId ? (umas as any)[state.outfitId.slice(0, 4)] : null;
		const defaultName = uma?.name?.[1] || 'Horse';
		setSaveModalName(defaultName);
		setSaveError('');
		setIsSaveModalOpen(true);
	}, [state.outfitId]);

	const handleSaveOverwrite = useCallback((slotName: string) => {
		setSaveError('');
		const result = saveBuild(slotName, state);
		if (!result.ok) {
			setSaveError('Could not save: the browser refused to store it (storage full or blocked).');
			return;
		}
		refreshSlots();
		if (result.replaced) {
			const replaced = result.replaced;
			showUndoNotice({
				text: `"${slotName}" replaced.`,
				actionLabel: 'Undo',
				timeout: UNDO_NOTICE_MS,
				onAction: () => {
					restoreBuildRecord(slotName, replaced);
					refreshSlots();
				},
			});
		}
	}, [state, refreshSlots]);

	const handleDeleteSlot = useCallback((slotName: string) => {
		askConfirm({
			promptId: 'delete-saved-build',
			title: 'Delete build?',
			message: `Delete "${slotName}"? Its notes are removed too.`,
			confirmLabel: 'Delete',
			danger: true,
			onConfirm: () => {
				const result = deleteBuild(slotName);
				if (!result.ok || !result.removed) return;
				const removed = result.removed;
				refreshSlots();
				showUndoNotice({
					text: `"${slotName}" deleted.`,
					actionLabel: 'Undo',
					timeout: UNDO_NOTICE_MS,
					onAction: () => {
						restoreBuildRecord(slotName, removed);
						refreshSlots();
					},
				});
			},
		});
	}, [askConfirm, refreshSlots]);

	const handleDownloadJson = useCallback(() => {
		downloadHorseJson(state);
	}, [state]);

	const handleCopyToClipboard = useCallback(async () => {
		const success = await copyHorseToClipboard(state);
		// The clipboard can refuse (no permission, an insecure page): say so
		// instead of failing silently.
		if (!success) setPanelNotice('Could not copy the build: the browser blocked clipboard access.');
		else setPanelNotice(null);
	}, [state]);

	// Load handlers
	const handleLoadSlot = useCallback((slotName: string) => {
		const loaded = loadHorseSlot(slotName);
		if (loaded && onLoad) {
			onLoad(loaded);
		}
	}, [onLoad]);

	const handleImportJson = useCallback(async () => {
		setPanelNotice(null);
		const { candidates, skipped } = await importHorseJsonMulti(course);
		if (skipped.length > 0) {
			setPanelNotice(`Skipped ${skipped.length} file(s) that weren't valid uma JSON: ${skipped.join(', ')}`);
		}
		if (candidates.length === 0) return;
		if (candidates.length === 1) {
			const candidate = candidates[0];
			attachImportMeta(candidate.data, { leftOut: candidate.leftOut, aptitudes: candidate.aptitudes });
			onLoad?.(candidate.data);
			return;
		}
		setPickerCandidates(candidates);
	}, [course, onLoad]);

	const handlePasteFromClipboard = useCallback(async () => {
		const pasted = await pasteHorseFromClipboard(course);
		if (pasted && onLoad) {
			attachImportMeta(pasted.data, { leftOut: pasted.leftOut, aptitudes: pasted.aptitudes });
			onLoad(pasted.data);
		}
	}, [course, onLoad]);

	// The OCR review goes through the same check as a JSON import, so a value
	// the engine would reject never reaches the uma.
	const handleOCRConfirm = useCallback((umaState: UmaState, leftOut: string[] = []) => {
		const parsed = validateAndParseUmaJson(umaState);
		if (!parsed) {
			setPanelNotice('The screenshot read has a value the simulator cannot use (check the stats, mood and aptitudes), so it was not loaded.');
			return;
		}
		setPanelNotice(null);
		track('ocr-import');
		attachImportMeta(parsed, { leftOut });
		onLoad?.(parsed);
	}, [onLoad]);

	// Build save menu items
	const saveMenuItems = useMemo(() => {
		const items: any[] = [
			{
				id: 'save-new',
				label: 'Save as new...',
				icon: <Save size={14} />,
				onClick: handleSaveNew,
			},
			{
				id: 'download',
				label: 'Download JSON',
				icon: <Download size={14} />,
				onClick: handleDownloadJson,
			},
			{
				id: 'copy',
				label: 'Copy to clipboard',
				icon: <Copy size={14} />,
				onClick: handleCopyToClipboard,
			},
		];

		if (savedSlots.length > 0) {
			items.push({ id: 'divider-1', label: '', divider: true });
			items.push({
				id: 'overwrite-header',
				label: 'Overwrite existing:',
				disabled: true,
			});
			savedSlots.slice(0, 5).forEach(name => {
				items.push({
					id: `save-${name}`,
					label: name,
					onClick: () => handleSaveOverwrite(name),
				});
			});
		}

		return items;
	}, [savedSlots, handleSaveNew, handleDownloadJson, handleCopyToClipboard, handleSaveOverwrite]);

	const openOCR = useCallback(() => {
		// A dialog portaled to body already sits above the page, so a nested one stays inside it.
		const inDialog = panelRef.current?.closest('.v2-modal-overlay');
		setOcrPortalHost(inDialog ? null : themePortalRoot());
		setIsOCRModalOpen(true);
	}, []);

	// Build load menu items
	const loadMenuItems = useMemo(() => {
		const items: any[] = [
			{
				id: 'import',
				label: 'Import JSON file...',
				icon: <Upload size={14} />,
				onClick: handleImportJson,
			},
			{
				id: 'paste',
				label: 'Paste from clipboard',
				icon: <Clipboard size={14} />,
				onClick: handlePasteFromClipboard,
			},
			{
				id: 'ocr',
				label: 'Import from screenshot (OCR)',
				icon: <Camera size={14} />,
				onClick: openOCR,
			},
		];

		if (savedSlots.length > 0) {
			items.push({ id: 'divider-1', label: '', divider: true });
			items.push({
				id: 'load-header',
				label: 'Saved builds:',
				disabled: true,
			});
			savedSlots.forEach(name => {
				items.push({
					id: `load-${name}`,
					label: name,
					onClick: () => handleLoadSlot(name),
					suffix: (
						<Tooltip content="Delete" position="left">
							<button
								class="v2-load-menu-delete"
								aria-label={`Delete saved build ${name}`}
								onClick={(e) => {
									e.stopPropagation();
									handleDeleteSlot(name);
								}}
							>
								<Trash2 size={12} />
							</button>
						</Tooltip>
					),
				});
			});
		}

		return items;
	}, [savedSlots, handleImportJson, handlePasteFromClipboard, handleLoadSlot, handleDeleteSlot, openOCR]);

	// The theme root keeps light and glass variables. Inside the fixed drawer the overlay is
	// trapped under the sticky header and mobile nav, so move it out of that stacking context.
	const ocrModal = (
		<OCRModal
			isOpen={isOCRModalOpen}
			onClose={() => setIsOCRModalOpen(false)}
			onConfirm={handleOCRConfirm}
		/>
	);

	const importFix = importNotice?.aptitudes
		? courseAptitudeFix(importNotice.aptitudes, { surface: state.surfaceAptitude, distance: state.distanceAptitude }, course)
		: null;
	const importLeftOut = importNotice?.leftOut.length ? leftOutSentence(importNotice.leftOut) : '';
	const importAppliedLabel = importNotice?.aptitudes?.applied?.label;

	return (
		<div class="v2-uma-panel" ref={panelRef}>
			{/* Header with actions */}
			<div class="v2-uma-panel-header">
				<h3>{title}</h3>
				<div class="v2-uma-panel-actions">
					{headerActions}
					<Tooltip content="Save" position="bottom">
						<Dropdown
							trigger={
								<button class="v2-uma-action-btn" aria-label="Save build">
									<Save size={14} />
								</button>
							}
							items={saveMenuItems}
							align="right"
						/>
					</Tooltip>
					<Tooltip content="Load" position="bottom">
						<Dropdown
							trigger={
								<button class="v2-uma-action-btn" aria-label="Load build">
									<Upload size={14} />
								</button>
							}
							items={loadMenuItems}
							align="right"
						/>
					</Tooltip>
					{onReset && (
						<Tooltip content="Reset" position="bottom">
							<button class="v2-uma-action-btn" aria-label="Reset this uma" onClick={onReset}>
								<RotateCcw size={14} />
							</button>
						</Tooltip>
					)}
					{onResetAll && (
						<Tooltip content="Reset both umas" position="bottom">
							<button class="v2-uma-action-btn" aria-label="Reset both umas" onClick={onResetAll}>
								<Trash2 size={14} />
							</button>
						</Tooltip>
					)}
				</div>
			</div>

			{importNotice && (
				<div class="v2-uma-import-notice" role="status">
					<div class="v2-uma-import-notice-body">
						{importFix ? (
							<span>
								{importFix.lead}{' '}
								<button type="button" class="v2-link-btn v2-course-aptitude-btn"
									onClick={() => handleUseAptitudes(importFix)}>
									{importFix.action}
								</button>
							</span>
						) : importAppliedLabel ? (
							<span>Aptitudes for {importAppliedLabel}.</span>
						) : null}
						{importLeftOut && <span>{importLeftOut}</span>}
					</div>
					<button type="button" class="v2-notice-close" aria-label="Dismiss import notice"
						onClick={() => setImportNotice(null)}>
						<X size={14} />
					</button>
				</div>
			)}
			{panelNotice && (
				<div class="v2-uma-import-notice" role="status">
					<div class="v2-uma-import-notice-body"><span>{panelNotice}</span></div>
					<button type="button" class="v2-notice-close" aria-label="Dismiss message"
						onClick={() => setPanelNotice(null)}>
						<X size={14} />
					</button>
				</div>
			)}
			{saveError && <div class="v2-save-error" role="alert">{saveError}</div>}

			{/* Character portrait and selector */}
			<UmaPortrait outfitId={state.outfitId} onSelect={handleOutfitSelect} hideNotInGame={hideNotInGame} rosterRating={state.rosterRating} globalsimSkillIds={globalsimSkillIds} />

			{/* Stats */}
			<CollapsibleSection title="Stats" defaultOpen={true}>
				<StatsGrid state={state} onChange={handlePanelChange} />
			</CollapsibleSection>

			{/* Aptitudes */}
			<CollapsibleSection title="Aptitudes" defaultOpen={true}>
				<AptitudesSection state={state} onChange={handlePanelChange} />
			</CollapsibleSection>

			{/* Skills */}
			<CollapsibleSection title="Skills" badge={(() => {
				// Total SP = sum across each group of (chain cost up to the highest-selected skill).
				// Mirrors in-game pricing: buying a gold ◎ also charges for the prerequisite ○/×.
				const meta = skillmeta as Record<string, { baseCost?: number; groupId?: string }>;
				const selectedByGroup = new Map<string, Set<string>>();
				let total = 0;
				for (const id of state.skills) {
					const m = meta[id];
					if (!m) continue;
					const gid = m.groupId;
					if (!gid) {
						total += m.baseCost ?? 0;
						continue;
					}
					if (!selectedByGroup.has(gid)) selectedByGroup.set(gid, new Set());
					selectedByGroup.get(gid)!.add(id);
				}
				for (const [gid, selectedInGroup] of selectedByGroup) {
					const sorted = skillGroups.get(gid);
					if (!sorted) {
						for (const id of selectedInGroup) total += meta[id]?.baseCost ?? 0;
						continue;
					}
					let maxPos = -1;
					for (let i = 0; i < sorted.length; i++) {
						if (selectedInGroup.has(sorted[i])) maxPos = i;
					}
					if (maxPos < 0) continue;
					for (let i = 0; i <= maxPos; i++) {
						total += meta[sorted[i]]?.baseCost ?? 0;
					}
				}
				return `${state.skills.length} · ${total.toLocaleString()} SP`;
			})()} defaultOpen={true} headerAction={
				<span
					class="v2-collapsible-layout-toggle"
					title={wideSkills ? 'Wide layout (2 columns)' : 'Compact layout (3 columns)'}
					onClick={(e: MouseEvent) => { e.stopPropagation(); setWideSkills?.(!wideSkills); }}
				>
					{wideSkills ? <LayoutGrid size={14} /> : <Columns2 size={14} />}
				</span>
			}>
				<SkillsSection
					skills={state.skills}
					onChange={skills => handlePanelChange({ skills })}
					courseDistance={courseDistance}
					strategy={state.strategy}
					outfitId={state.outfitId || undefined}
					hideNotInGame={hideNotInGame}
					globalsimSkillIds={globalsimSkillIds}
					wideLayout={wideSkills}
					forcedSkillPositions={state.forcedSkillPositions}
					onForcedPositionChange={(skillId, position) => {
						const newPositions = { ...state.forcedSkillPositions };
						if (position.trim()) {
							newPositions[skillId] = position;
						} else {
							delete newPositions[skillId];
						}
						handlePanelChange({ forcedSkillPositions: newPositions });
					}}
					uniqueSkillId={state.outfitId ? uniqueSkillForUma(state.outfitId, state.starCount) : undefined}
					uniqueLv={state.uniqueLv}
					onUniqueLvChange={lv => handlePanelChange({ uniqueLv: lv })}
					starCount={state.starCount}
				/>
			</CollapsibleSection>

			{/* OCR Modal */}
			{ocrPortalHost ? createPortal(ocrModal, ocrPortalHost) : ocrModal}

			{/* Import picker (multi-file) */}
			{pickerCandidates && (
				<ImportPickerModal
					candidates={pickerCandidates}
					onPick={(candidate) => {
						attachImportMeta(candidate.data, { leftOut: candidate.leftOut, aptitudes: candidate.aptitudes });
						onLoad?.(candidate.data);
						setPickerCandidates(null);
					}}
					onClose={() => setPickerCandidates(null)}
				/>
			)}

			{/* Save Modal */}
			<SaveBuildDialog
				isOpen={isSaveModalOpen}
				uma={state}
				defaultName={saveModalName}
				onClose={() => setIsSaveModalOpen(false)}
				onSaved={refreshSlots}
			/>

			{confirmDialog}
		</div>
	);
}

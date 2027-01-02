/**
 * Trainees Tab
 * Grid display of saved uma builds with folder organization
 *
 * Copyright (c) 2026 TheCing (https://github.com/TheCing/uma-tools)
 * Licensed under GPL-3.0-or-later
 */

import { h } from 'preact';
import { useState, useCallback, useEffect, useRef, useMemo } from 'preact/hooks';
import { Button, Tooltip, Modal, Dropdown } from './components';
import type { DropdownItem } from './components';
import { SaveBuildDialog } from './components/SaveBuildDialog';
import { RenameBuildDialog } from './components/RenameBuildDialog';
import { useConfirmPrompt } from './components/ConfirmDialog';
import { showUndoNotice, UNDO_NOTICE_MS } from './components/UndoNotice';
import { deleteBuild, restoreBuildRecord } from './saved-builds';
import { Save, Trash2, Upload, Users, FolderPlus, Folder, FolderOpen, ChevronRight, ChevronDown, ArrowLeft, Layers, List, Flag, Pencil, Search, X } from 'lucide-react';
import {
	SavedSlot,
	TraineeFolder,
	getAllSavedSlots,
	updateSlotMemo,
	getFolders,
	createFolder,
	deleteFolder,
	getFolderDeleteSnapshot,
	restoreFolder,
	renameFolder,
	moveSlotToFolder,
	toggleFolderCollapsed,
} from './storage';
import { TraineeCardPreview, umaDisplayName } from './trainee-card-preview';
import { STRATEGY_LABELS, type UmaState } from './uma-panel';

import umas from '../umas.json';

/** Mounted saved-build lists, so an Undo after leaving and returning refreshes them. */
const savedListListeners = new Set<() => void>();
function notifySavedLists() {
	for (const fn of [...savedListListeners]) fn();
}

// ============================================
// CREATE FOLDER MODAL
// ============================================

interface CreateFolderModalProps {
	isOpen: boolean;
	onClose: () => void;
	onCreate: (name: string) => void;
}

function CreateFolderModal({ isOpen, onClose, onCreate }: CreateFolderModalProps) {
	const [name, setName] = useState('');
	const inputRef = useRef<HTMLInputElement>(null);

	useEffect(() => {
		if (isOpen) {
			setName('');
			setTimeout(() => inputRef.current?.focus(), 50);
		}
	}, [isOpen]);

	const handleSubmit = useCallback((e: Event) => {
		e.preventDefault();
		if (name.trim()) {
			onCreate(name.trim());
			onClose();
		}
	}, [name, onCreate, onClose]);

	const handleKeyDown = useCallback((e: KeyboardEvent) => {
		if (e.key === 'Enter') handleSubmit(e);
	}, [handleSubmit]);

	return (
		<Modal
			isOpen={isOpen}
			onClose={onClose}
			title="New folder"
			size="sm"
			footer={
				<>
					<Button variant="ghost" onClick={onClose}>Cancel</Button>
					<Button variant="primary" onClick={handleSubmit} disabled={!name.trim()}>
						Create
					</Button>
				</>
			}
		>
			<div class="v2-save-trainee-form">
				<label class="v2-save-trainee-label">
					Folder name
					<input
						ref={inputRef}
						type="text"
						class="v2-save-trainee-input"
						value={name}
						onInput={(e) => setName((e.target as HTMLInputElement).value)}
						onKeyDown={handleKeyDown}
						placeholder="e.g. CM builds"
					/>
				</label>
			</div>
		</Modal>
	);
}

interface RenameFolderModalProps {
	isOpen: boolean;
	oldName: string;
	existingNames: string[];
	onClose: () => void;
	onRename: (newName: string) => boolean;
}

function RenameFolderModal({ isOpen, oldName, existingNames, onClose, onRename }: RenameFolderModalProps) {
	const [name, setName] = useState(oldName);
	const [error, setError] = useState('');
	const inputRef = useRef<HTMLInputElement>(null);

	useEffect(() => {
		if (!isOpen) return;
		const timer = window.setTimeout(() => {
			if (inputRef.current?.isConnected) {
				inputRef.current.focus();
				inputRef.current.select();
			}
		}, 0);
		return () => window.clearTimeout(timer);
	}, [isOpen, oldName]);

	const submit = useCallback(() => {
		const trimmed = name.trim();
		if (!trimmed || trimmed === oldName) return;
		if (existingNames.includes(trimmed)) {
			setError(`"${trimmed}" already exists.`);
			return;
		}
		if (!onRename(trimmed)) {
			setError('Rename failed: storage is full or blocked.');
			return;
		}
		onClose();
	}, [name, oldName, existingNames, onRename, onClose]);

	return (
		<Modal
			isOpen={isOpen}
			onClose={onClose}
			title="Rename folder"
			size="sm"
			footer={
				<div class="v2-modal-actions">
					<Button variant="ghost" onClick={onClose}>Cancel</Button>
					<Button variant="primary" onClick={submit} disabled={!name.trim() || name.trim() === oldName}>
						Rename
					</Button>
				</div>
			}
		>
			<div class="v2-save-trainee-form">
				<label class="v2-save-trainee-label">
					Folder name
					<input
						ref={inputRef}
						type="text"
						class="v2-save-trainee-input"
						value={name}
						onInput={(e) => { setName((e.target as HTMLInputElement).value); setError(''); }}
						onKeyDown={(e) => { if (e.key === 'Enter') submit(); }}
					/>
				</label>
				{error && <div class="v2-save-error" role="alert">{error}</div>}
			</div>
		</Modal>
	);
}

// ============================================
// TRAINEE CARD
// ============================================

interface TraineeCardProps {
	slot: SavedSlot;
	onLoadToUma1: () => void;
	onLoadToUma2: () => void;
	onDelete: () => void;
	onRename?: () => void;
	onMoveToFolder: (folder: string | null) => void;
	showUma2Button: boolean;
	folders: TraineeFolder[];
	/** Pick mode: the load button reads this and the card has no other actions. */
	pickLabel?: string;
}

function TraineeCard({ slot, onLoadToUma1, onLoadToUma2, onDelete, onRename, onMoveToFolder, showUma2Button, folders, pickLabel }: TraineeCardProps) {
	const [memo, setMemo] = useState(slot.memo || '');
	const memoTimeoutRef = useRef<number | null>(null);
	const memoValueRef = useRef(slot.memo || '');
	const memoDirtyRef = useRef(false);

	useEffect(() => {
		if (memoDirtyRef.current) return;
		const next = slot.memo || '';
		if (memoValueRef.current === next) return;
		setMemo(next);
		memoValueRef.current = next;
	}, [slot.memo]);

	const flushMemo = useCallback(() => {
		if (memoTimeoutRef.current) {
			clearTimeout(memoTimeoutRef.current);
			memoTimeoutRef.current = null;
		}
		if (!memoDirtyRef.current) return;
		memoDirtyRef.current = false;
		updateSlotMemo(slot.name, memoValueRef.current);
	}, [slot.name]);

	// Debounced memo save
	const handleMemoChange = useCallback((value: string) => {
		setMemo(value);
		memoValueRef.current = value;
		memoDirtyRef.current = true;
		if (memoTimeoutRef.current) {
			clearTimeout(memoTimeoutRef.current);
		}
		memoTimeoutRef.current = window.setTimeout(flushMemo, 500);
	}, [flushMemo]);

	useEffect(() => {
		const onVisibility = () => {
			if (document.visibilityState === 'hidden') flushMemo();
		};
		document.addEventListener('visibilitychange', onVisibility);
		window.addEventListener('pagehide', flushMemo);
		return () => {
			document.removeEventListener('visibilitychange', onVisibility);
			window.removeEventListener('pagehide', flushMemo);
			flushMemo();
		};
	}, [flushMemo]);

	const handleDelete = useCallback((e: MouseEvent) => {
		e.stopPropagation();
		onDelete();
	}, [onDelete]);

	return (
		<div class="v2-trainee-card">
			<TraineeCardPreview data={slot.data} name={slot.name}>
				<div class="v2-trainee-meta">
					{STRATEGY_LABELS[slot.data.strategy] ?? slot.data.strategy} · {slot.data.skills.length} skill{slot.data.skills.length === 1 ? '' : 's'}
				</div>
				{pickLabel ? (
					memo && <div class="v2-trainee-memo v2-trainee-memo-readonly">{memo}</div>
				) : (
					<textarea
						class="v2-trainee-memo"
						placeholder="Add notes..."
						value={memo}
						onInput={(e) => handleMemoChange((e.target as HTMLTextAreaElement).value)}
						onBlur={flushMemo}
						rows={1}
					/>
				)}
			</TraineeCardPreview>

			{/* Actions */}
			<div class="v2-trainee-actions">
				<button class="v2-trainee-load-btn uma1" onClick={onLoadToUma1}>
					{pickLabel ?? `Load${showUma2Button ? ' Uma 1' : ''}`}
				</button>
				{pickLabel ? null : showUma2Button && (
					<button class="v2-trainee-load-btn uma2" onClick={onLoadToUma2}>
						Load Uma 2
					</button>
				)}
				{folders.length > 0 && (
					<Tooltip content="Move to folder" position="top">
						<Dropdown
							trigger={
								<button class="v2-trainee-move-btn" aria-label={`Move build ${slot.name} to folder`}>
									<Folder size={14} />
								</button>
							}
							align="right"
							items={[
								{ id: '_none', label: 'No folder', icon: '—', onClick: () => onMoveToFolder(null) },
								...folders.map(f => ({
									id: f.name,
									label: f.name,
									icon: <Folder size={14} />,
									onClick: () => onMoveToFolder(f.name),
								} as DropdownItem))
							]}
						/>
					</Tooltip>
				)}
				{!pickLabel && onRename && (
					<Tooltip content="Rename" position="top">
						<button
							class="v2-trainee-rename-btn"
							aria-label={`Rename build ${slot.name}`}
							onClick={(e) => { e.stopPropagation(); onRename(); }}
						>
							<Pencil size={14} />
						</button>
					</Tooltip>
				)}
				{!pickLabel && <Tooltip content="Delete" position="top">
					<button class="v2-trainee-delete-btn" aria-label={`Delete build ${slot.name}`} onClick={handleDelete}>
						<Trash2 size={14} />
					</button>
				</Tooltip>}
			</div>
		</div>
	);
}

// ============================================
// FOLDER SECTION (collapsible view)
// ============================================

interface FolderSectionProps {
	folder: TraineeFolder;
	slots: SavedSlot[];
	onToggle: () => void;
	onDelete: () => void;
	onRename: () => void;
	/** Pick mode: no rename or delete. */
	readOnly?: boolean;
	/** Search opens folded folders. */
	forceOpen?: boolean;
	children: any;
}

function FolderSection({ folder, slots, onToggle, onDelete, onRename, readOnly, forceOpen, children }: FolderSectionProps) {
	const open = !folder.collapsed || !!forceOpen;
	return (
		<div class="v2-folder-section">
			<div class="v2-folder-section-header" onClick={onToggle}>
				<div class="v2-folder-section-left">
					{open ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
					{open ? <FolderOpen size={16} /> : <Folder size={16} />}
					<span class="v2-folder-name">{folder.name}</span>
					<span class="v2-folder-count">{slots.length}</span>
				</div>
				{!readOnly && (
					<div class="v2-folder-section-actions">
						<Tooltip content="Rename folder" position="top">
							<button
								class="v2-folder-rename-btn"
								aria-label={`Rename folder ${folder.name}`}
								onClick={(e) => { e.stopPropagation(); onRename(); }}
							>
								<Pencil size={14} />
							</button>
						</Tooltip>
						<Tooltip content="Delete folder" position="top">
							<button class="v2-folder-delete-btn" aria-label={`Delete folder ${folder.name}`} onClick={(e) => { e.stopPropagation(); onDelete(); }}>
								<Trash2 size={14} />
							</button>
						</Tooltip>
					</div>
				)}
			</div>
			{open && (
				<div class="v2-folder-section-content">
					{children}
				</div>
			)}
		</div>
	);
}

// ============================================
// FOLDER CARD (drill-down view)
// ============================================

interface FolderCardProps {
	folder: TraineeFolder;
	count: number;
	onClick: () => void;
	onDelete: () => void;
	onRename?: () => void;
}

function FolderCard({ folder, count, onClick, onDelete, onRename }: FolderCardProps) {
	return (
		<div class="v2-folder-card" onClick={onClick}>
			<div class="v2-folder-card-icon">
				<Folder size={32} />
			</div>
			<div class="v2-folder-card-info">
				<span class="v2-folder-card-name">{folder.name}</span>
				<span class="v2-folder-card-count">{count} build{count !== 1 ? 's' : ''}</span>
			</div>
			{onRename && (
				<Tooltip content="Rename folder" position="top">
					<button
						class="v2-folder-card-rename"
						aria-label={`Rename folder ${folder.name}`}
						onClick={(e) => { e.stopPropagation(); onRename(); }}
					>
						<Pencil size={14} />
					</button>
				</Tooltip>
			)}
			<Tooltip content="Delete folder" position="top">
				<button class="v2-folder-card-delete" aria-label={`Delete folder ${folder.name}`} onClick={(e) => { e.stopPropagation(); onDelete(); }}>
					<Trash2 size={14} />
				</button>
			</Tooltip>
		</div>
	);
}

// ============================================
// TRAINEES TAB
// ============================================

type ViewMode = 'sections' | 'drilldown';

interface TraineesTabProps {
	onLoadToUma1: (state: UmaState) => void;
	onLoadToUma2: (state: UmaState) => void;
	currentMode: 'compare' | 'skill' | 'optimizer' | 'team';
	currentUma1: UmaState;
	currentUma2: UmaState;
	/** Pick mode (the Team editor): each card offers one button with this label,
	 *  which calls onLoadToUma1; saving and folder changes are hidden. */
	pickLabel?: string;
	/** Opens the race import (horseACT file or Hakuraku link). */
	onImportRace?: () => void;
}

export function TraineesTab({
	onLoadToUma1,
	onLoadToUma2,
	currentMode,
	currentUma1,
	currentUma2,
	pickLabel,
	onImportRace,
}: TraineesTabProps) {
	const [slots, setSlots] = useState<SavedSlot[]>([]);
	const [folders, setFolders] = useState<TraineeFolder[]>([]);
	const [saveModalOpen, setSaveModalOpen] = useState(false);
	const [folderModalOpen, setFolderModalOpen] = useState(false);
	const [saveTarget, setSaveTarget] = useState<1 | 2>(1);
	const [viewMode, setViewMode] = useState<ViewMode>('sections');
	const [drilldownFolder, setDrilldownFolder] = useState<string | null>(null);
	const [search, setSearch] = useState('');
	const [renameBuildTarget, setRenameBuildTarget] = useState<string | null>(null);
	const [renameFolderTarget, setRenameFolderTarget] = useState<string | null>(null);
	const [status, setStatus] = useState('');
	const statusTimer = useRef<number | null>(null);
	const { ask: askConfirm, dialog: confirmDialog } = useConfirmPrompt();

	// Load slots and folders on mount
	const refresh = useCallback(() => {
		setSlots(getAllSavedSlots());
		setFolders(getFolders());
	}, []);

	useEffect(() => {
		refresh();
		savedListListeners.add(refresh);
		return () => { savedListListeners.delete(refresh); };
	}, [refresh]);

	useEffect(() => () => {
		if (statusTimer.current !== null) window.clearTimeout(statusTimer.current);
	}, []);

	const showStatus = useCallback((text: string) => {
		setStatus(text);
		if (statusTimer.current !== null) window.clearTimeout(statusTimer.current);
		statusTimer.current = window.setTimeout(() => { setStatus(''); statusTimer.current = null; }, 4000);
	}, []);

	const query = search.trim().toLowerCase();
	const matchingSlots = useMemo(() => {
		if (!query) return slots;
		return slots.filter((slot) => [
			slot.name,
			umaDisplayName(slot.data.outfitId, ''),
			slot.folder || '',
		].some((text) => text.toLowerCase().includes(query)));
	}, [slots, query]);

	// Group slots by folder
	const { ungrouped, grouped } = useMemo(() => {
		const ungrouped: SavedSlot[] = [];
		const grouped: Map<string, SavedSlot[]> = new Map();

		for (const folder of folders) {
			grouped.set(folder.name, []);
		}

		for (const slot of matchingSlots) {
			if (slot.folder && grouped.has(slot.folder)) {
				grouped.get(slot.folder)!.push(slot);
			} else {
				ungrouped.push(slot);
			}
		}

		return { ungrouped, grouped };
	}, [matchingSlots, folders]);

	// Get default name for save modal
	const getDefaultName = useCallback((umaNumber: 1 | 2) => {
		const uma = umaNumber === 1 ? currentUma1 : currentUma2;
		if (uma.outfitId) {
			const umaData = (umas as any)[uma.outfitId.slice(0, 4)];
			if (umaData?.name?.[1]) {
				return umaData.name[1];
			}
		}
		return `Build ${slots.length + 1}`;
	}, [currentUma1, currentUma2, slots.length]);

	const handleOpenSaveModal = useCallback((umaNumber: 1 | 2) => {
		setSaveTarget(umaNumber);
		setSaveModalOpen(true);
	}, []);

	const handleDelete = useCallback((name: string) => {
		const result = deleteBuild(name);
		if (!result.ok || !result.removed) return;
		const removed = result.removed;
		refresh();
		notifySavedLists();
		showUndoNotice({
			text: `"${name}" deleted.`,
			actionLabel: 'Undo',
			timeout: UNDO_NOTICE_MS,
			onAction: () => {
				restoreBuildRecord(name, removed);
				notifySavedLists();
			},
		});
	}, [refresh]);

	const requestDeleteBuild = useCallback((name: string) => {
		askConfirm({
			promptId: 'delete-saved-build',
			title: 'Delete build?',
			message: `"${name}" and its notes are deleted.`,
			confirmLabel: 'Delete',
			danger: true,
			onConfirm: () => handleDelete(name),
		});
	}, [askConfirm, handleDelete]);

	const handleCreateFolder = useCallback((name: string) => {
		createFolder(name);
		refresh();
		notifySavedLists();
	}, [refresh]);

	const handleDeleteFolder = useCallback((name: string) => {
		const snapshot = getFolderDeleteSnapshot(name);
		if (!deleteFolder(name)) return;
		if (drilldownFolder === name) setDrilldownFolder(null);
		refresh();
		notifySavedLists();
		if (!snapshot) return;
		showUndoNotice({
			text: `Folder "${name}" deleted.`,
			actionLabel: 'Undo',
			timeout: UNDO_NOTICE_MS,
			onAction: () => {
				restoreFolder(name, snapshot);
				notifySavedLists();
			},
		});
	}, [refresh, drilldownFolder]);

	const requestDeleteFolder = useCallback((name: string) => {
		askConfirm({
			promptId: 'delete-folder',
			title: 'Delete folder?',
			message: `"${name}" is deleted. Its builds are kept.`,
			confirmLabel: 'Delete',
			danger: true,
			onConfirm: () => handleDeleteFolder(name),
		});
	}, [askConfirm, handleDeleteFolder]);

	const handleRenameFolder = useCallback((oldName: string, newName: string) => {
		if (!renameFolder(oldName, newName)) return false;
		if (drilldownFolder === oldName) setDrilldownFolder(newName);
		refresh();
		notifySavedLists();
		return true;
	}, [refresh, drilldownFolder]);

	const handleMoveToFolder = useCallback((slotName: string, folder: string | null) => {
		moveSlotToFolder(slotName, folder);
		refresh();
		notifySavedLists();
	}, [refresh]);

	const handleToggleFolder = useCallback((name: string) => {
		toggleFolderCollapsed(name);
		setFolders(getFolders());
	}, []);

	const handleLoadToUma1 = useCallback((data: UmaState, name: string) => {
		onLoadToUma1(data);
		showStatus(pickLabel ? `Loaded "${name}".` : `Loaded "${name}" into Uma 1.`);
	}, [onLoadToUma1, pickLabel, showStatus]);

	const handleLoadToUma2 = useCallback((data: UmaState, name: string) => {
		onLoadToUma2(data);
		showStatus(`Loaded "${name}" into Uma 2.`);
	}, [onLoadToUma2, showStatus]);

	const showUma2Button = currentMode === 'compare' && !pickLabel;

	const searchBar = slots.length > 0 && (
		<div class="v2-trainees-search">
			<Search size={14} />
			<input
				type="search"
				aria-label="Search saved builds"
				placeholder="Search builds, umas, folders"
				value={search}
				onInput={(e) => setSearch((e.target as HTMLInputElement).value)}
			/>
			{search && (
				<button type="button" class="v2-trainees-search-clear" aria-label="Clear search" onClick={() => setSearch('')}>
					<X size={14} />
				</button>
			)}
		</div>
	);

	const noMatches = query && matchingSlots.length === 0 && (
		<div class="v2-trainees-empty">
			<Search size={48} strokeWidth={1} />
			<p>No builds match "{search.trim()}"</p>
		</div>
	);

	const foldersToShow = query
		? folders.filter((folder) => (grouped.get(folder.name)?.length ?? 0) > 0 || folder.name.toLowerCase().includes(query))
		: folders;

	// Render a grid of trainee cards
	const renderCards = (cardSlots: SavedSlot[]) => (
		<div class="v2-trainees-grid">
			{cardSlots.map(slot => (
				<TraineeCard
					key={slot.name + ':' + slot.savedAt}
					slot={slot}
					onLoadToUma1={() => handleLoadToUma1(slot.data, slot.name)}
					onLoadToUma2={() => handleLoadToUma2(slot.data, slot.name)}
					onDelete={() => requestDeleteBuild(slot.name)}
					onRename={pickLabel ? undefined : () => setRenameBuildTarget(slot.name)}
					onMoveToFolder={(f) => handleMoveToFolder(slot.name, f)}
					showUma2Button={showUma2Button}
					folders={pickLabel ? [] : folders}
					pickLabel={pickLabel}
				/>
			))}
		</div>
	);

	// Drill-down: inside a folder
	if (viewMode === 'drilldown' && drilldownFolder) {
		const folderSlots = grouped.get(drilldownFolder) || [];
		return (
			<div class="v2-trainees-tab">
				<div class="v2-trainees-header">
					<div class="v2-trainees-title">
						<button class="v2-folder-back-btn" aria-label="Back to all builds" onClick={() => setDrilldownFolder(null)}>
							<ArrowLeft size={16} />
						</button>
						<FolderOpen size={16} />
						<span>{drilldownFolder} ({folderSlots.length})</span>
					</div>
					<div class="v2-trainees-save-buttons">
						{!pickLabel && <Button
							variant="primary"
							size="sm"
							onClick={() => handleOpenSaveModal(1)}
							icon={<Save size={12} />}
						>
							Save Uma 1
						</Button>}
						{showUma2Button && (
							<Button
								variant="secondary"
								size="sm"
								onClick={() => handleOpenSaveModal(2)}
								icon={<Save size={12} />}
							>
								Save Uma 2
							</Button>
						)}
					</div>
				</div>
				{status && <div class="v2-trainees-status" role="status">{status}</div>}
				{searchBar}

				{folderSlots.length === 0 ? (
					<div class="v2-trainees-empty">
						<FolderOpen size={48} strokeWidth={1} />
						<p>{query ? `No builds match "${search.trim()}"` : 'This folder is empty'}</p>
						{!query && <p class="v2-trainees-empty-hint">Move builds here or save a new one</p>}
					</div>
				) : renderCards(folderSlots)}

				<SaveBuildDialog
					isOpen={saveModalOpen}
					uma={saveTarget === 1 ? currentUma1 : currentUma2}
					defaultName={getDefaultName(saveTarget)}
					folder={drilldownFolder ?? undefined}
					onClose={() => setSaveModalOpen(false)}
					onSaved={refresh}
				/>
				{renameBuildTarget !== null && (
					<RenameBuildDialog
						key={renameBuildTarget}
						isOpen
						oldName={renameBuildTarget}
						onClose={() => setRenameBuildTarget(null)}
						onRenamed={refresh}
					/>
				)}
				{confirmDialog}
			</div>
		);
	}

	// Main view (sections or drill-down root)
	return (
		<div class="v2-trainees-tab">
			{/* Header */}
			<div class="v2-trainees-header">
				<div class="v2-trainees-title">
					<Users size={16} />
					<span>Saved builds ({slots.length})</span>
				</div>
				<div class="v2-trainees-save-buttons">
					{!pickLabel && <Button
						variant="primary"
						size="sm"
						onClick={() => handleOpenSaveModal(1)}
						icon={<Save size={12} />}
					>
						Save Uma 1
					</Button>}
					{showUma2Button && (
						<Button
							variant="secondary"
							size="sm"
							onClick={() => handleOpenSaveModal(2)}
							icon={<Save size={12} />}
						>
							Save Uma 2
						</Button>
					)}
					{!pickLabel && <Button
						variant="secondary"
						size="sm"
						onClick={() => setFolderModalOpen(true)}
						icon={<FolderPlus size={12} />}
					>
						New folder
					</Button>}
					{onImportRace && !pickLabel && (
						<Tooltip content="Save umas from a horseACT race file or Hakuraku link" position="top">
							<Button variant="secondary" size="sm" onClick={onImportRace} icon={<Flag size={12} />}>
								Import race
							</Button>
						</Tooltip>
					)}
					<Tooltip content={viewMode === 'sections' ? 'Switch to folder view' : 'Switch to section view'} position="top">
						<button
							class="v2-view-toggle-btn"
							aria-label={viewMode === 'sections' ? 'Switch to folder view' : 'Switch to section view'}
							onClick={() => setViewMode(v => v === 'sections' ? 'drilldown' : 'sections')}
						>
							{viewMode === 'sections' ? <Layers size={16} /> : <List size={16} />}
						</button>
					</Tooltip>
				</div>
			</div>
			{status && <div class="v2-trainees-status" role="status">{status}</div>}
			{searchBar}

			{/* Content */}
			{slots.length === 0 ? (
				<div class="v2-trainees-empty">
					<Upload size={48} strokeWidth={1} />
					<p>No saved builds yet</p>
					<p class="v2-trainees-empty-hint">
						Press "Save Uma 1" to save your first build
					</p>
				</div>
			) : noMatches ? noMatches : viewMode === 'sections' ? (
				/* Section view */
				<div class="v2-trainees-sections">
					{/* Ungrouped builds first */}
					{ungrouped.length > 0 && renderCards(ungrouped)}

					{/* Folder sections */}
					{foldersToShow.map(folder => {
						const folderSlots = grouped.get(folder.name) || [];
						return (
							<FolderSection
								key={folder.name}
								folder={folder}
								slots={folderSlots}
								onToggle={() => handleToggleFolder(folder.name)}
								onDelete={() => requestDeleteFolder(folder.name)}
								onRename={() => setRenameFolderTarget(folder.name)}
								readOnly={!!pickLabel}
								forceOpen={!!query}
							>
								{folderSlots.length === 0 ? (
									<div class="v2-folder-empty">No builds in this folder</div>
								) : renderCards(folderSlots)}
							</FolderSection>
						);
					})}
				</div>
			) : (
				/* Drill-down view - root level */
				<div class="v2-trainees-drilldown">
					{/* Folder cards */}
					{foldersToShow.length > 0 && (
						<div class="v2-folder-cards-grid">
							{foldersToShow.map(folder => (
								<FolderCard
									key={folder.name}
									folder={folder}
									count={(grouped.get(folder.name) || []).length}
									onClick={() => setDrilldownFolder(folder.name)}
									onDelete={() => requestDeleteFolder(folder.name)}
									onRename={pickLabel ? undefined : () => setRenameFolderTarget(folder.name)}
								/>
							))}
						</div>
					)}

					{/* Ungrouped builds */}
					{ungrouped.length > 0 && renderCards(ungrouped)}
				</div>
			)}

			{/* Modals */}
			<SaveBuildDialog
				isOpen={saveModalOpen}
				uma={saveTarget === 1 ? currentUma1 : currentUma2}
				defaultName={getDefaultName(saveTarget)}
				onClose={() => setSaveModalOpen(false)}
				onSaved={refresh}
			/>
			{renameBuildTarget !== null && (
				<RenameBuildDialog
					key={renameBuildTarget}
					isOpen
					oldName={renameBuildTarget}
					onClose={() => setRenameBuildTarget(null)}
					onRenamed={refresh}
				/>
			)}
			{renameFolderTarget !== null && (
				<RenameFolderModal
					key={renameFolderTarget}
					isOpen
					oldName={renameFolderTarget}
					existingNames={folders.map((f) => f.name)}
					onClose={() => setRenameFolderTarget(null)}
					onRename={(newName) => handleRenameFolder(renameFolderTarget, newName)}
				/>
			)}
			<CreateFolderModal
				isOpen={folderModalOpen}
				onClose={() => setFolderModalOpen(false)}
				onCreate={handleCreateFolder}
			/>
			{confirmDialog}
		</div>
	);
}

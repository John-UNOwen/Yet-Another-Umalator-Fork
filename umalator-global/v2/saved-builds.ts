/**
 * Saving a build under a name, with a free-name suggestion and the old record
 * for Undo when the name is already in use.
 *
 * Licensed under GPL-3.0-or-later
 */

import type { UmaState } from './uma-state';
import {
	deleteHorseSlot,
	getHorseSlots,
	renameHorseSlot,
	restoreHorseSlot,
	saveHorseSlot,
	type StoredHorseSlot,
} from './storage';

/** "Name" when free, else "Name 2", "Name 3", ... */
export function freeBuildName(base: string, used: Iterable<string>): string {
	const names = new Set(used);
	const root = base.trim() || 'Build';
	if (!names.has(root)) return root;
	for (let i = 2; ; i++) {
		const candidate = `${root} ${i}`;
		if (!names.has(candidate)) return candidate;
	}
}

export function savedBuildNames(): string[] {
	return Object.keys(getHorseSlots());
}

export interface SaveBuildResult {
	ok: boolean;
	/** The record the save replaced, or null for a new build. */
	replaced: StoredHorseSlot | null;
	/** Saved time, so Undo can drop only this save. */
	savedAt?: number;
}

export function saveBuild(name: string, uma: UmaState, folder?: string): SaveBuildResult {
	const key = name.trim();
	if (!key) return { ok: false, replaced: null };
	const existing = getHorseSlots()[key];
	const replaced = existing
		? { ...existing, data: existing.data, savedAt: existing.savedAt, memo: existing.memo, folder: existing.folder }
		: null;
	if (!saveHorseSlot(key, uma, undefined, folder)) return { ok: false, replaced: null };
	return { ok: true, replaced, savedAt: getHorseSlots()[key]?.savedAt };
}

export function undoBuildReplace(name: string, replaced: StoredHorseSlot): boolean {
	return restoreHorseSlot(name.trim(), replaced);
}

/** Remove a new build if it is still the same save. */
export function undoNewBuild(name: string, savedAt: number | undefined, uma: UmaState): boolean {
	const key = name.trim();
	const slot = getHorseSlots()[key];
	if (!slot || slot.savedAt !== savedAt) return false;
	if (JSON.stringify(slot.data) !== JSON.stringify(uma)) return false;
	return deleteHorseSlot(key);
}

export interface RenameBuildResult {
	ok: boolean;
	/** False when the name did not change. */
	changed: boolean;
	/** Record before the rename. */
	moved: StoredHorseSlot | null;
	/** Record the new name held. */
	replaced: StoredHorseSlot | null;
}

export function renameBuild(oldName: string, newName: string): RenameBuildResult {
	const from = oldName.trim();
	const to = newName.trim();
	if (!from || !to) return { ok: false, changed: false, moved: null, replaced: null };
	if (from === to) return { ok: true, changed: false, moved: null, replaced: null };
	const existing = getHorseSlots()[from];
	if (!existing) return { ok: false, changed: false, moved: null, replaced: null };
	const moved: StoredHorseSlot = {
		data: existing.data,
		savedAt: existing.savedAt,
		...(existing.memo !== undefined ? { memo: existing.memo } : {}),
		...(existing.folder !== undefined ? { folder: existing.folder } : {}),
	};
	const result = renameHorseSlot(from, to);
	if (!result.ok) return { ok: false, changed: false, moved: null, replaced: null };
	return { ok: true, changed: true, moved, replaced: result.replaced };
}

/**
 * Move the current record at newName back to oldName, then restore the record
 * newName held before. Leave both names alone if oldName is used or newName is empty.
 */
export function undoBuildRename(
	oldName: string,
	newName: string,
	_moved: StoredHorseSlot,
	replaced: StoredHorseSlot | null,
): boolean {
	const from = oldName.trim();
	const to = newName.trim();
	if (!from || !to || from === to) return false;
	const slots = getHorseSlots();
	if (slots[from] || !slots[to]) return false;
	if (!renameHorseSlot(to, from).ok) return false;
	return !replaced || restoreHorseSlot(to, replaced);
}

export interface DeleteBuildResult {
	ok: boolean;
	removed: StoredHorseSlot | null;
}

export function deleteBuild(name: string): DeleteBuildResult {
	const key = name.trim();
	const existing = getHorseSlots()[key];
	const removed: StoredHorseSlot | null = existing
		? {
			data: existing.data,
			savedAt: existing.savedAt,
			...(existing.memo !== undefined ? { memo: existing.memo } : {}),
			...(existing.folder !== undefined ? { folder: existing.folder } : {}),
		}
		: null;
	if (!deleteHorseSlot(key)) return { ok: false, removed: null };
	return { ok: true, removed };
}

export function restoreBuildRecord(name: string, slot: StoredHorseSlot): boolean {
	return restoreHorseSlot(name.trim(), slot);
}

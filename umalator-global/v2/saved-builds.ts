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

export function isSavedBuildName(name: string): boolean {
	const key = name.trim();
	return key !== '' && Object.prototype.hasOwnProperty.call(getHorseSlots(), key);
}

export interface SaveBuildResult {
	ok: boolean;
	/** The record the save replaced, or null for a new build. */
	replaced: StoredHorseSlot | null;
}

export function saveBuild(name: string, uma: UmaState, folder?: string): SaveBuildResult {
	const key = name.trim();
	if (!key) return { ok: false, replaced: null };
	const existing = getHorseSlots()[key];
	const replaced = existing
		? { ...existing, data: existing.data, savedAt: existing.savedAt, memo: existing.memo, folder: existing.folder }
		: null;
	if (!saveHorseSlot(key, uma, undefined, folder)) return { ok: false, replaced: null };
	return { ok: true, replaced };
}

export function undoBuildReplace(name: string, replaced: StoredHorseSlot): boolean {
	return restoreHorseSlot(name.trim(), replaced);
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

/**
 * Confirm prompts the user chose never to see again.
 *
 * One key holds a JSON object { promptId: true }. Stable ids only, no build or
 * version number, and unknown ids are kept when a later version writes the key.
 * Storage that is blocked, full or holds junk falls back to this page's memory.
 *
 * Licensed under GPL-3.0-or-later
 */

export const DISMISSED_PROMPTS_KEY = 'umalator_v2_dismissed';

type DismissedMap = Record<string, true>;
type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

const UNINITIALIZED = Symbol('uninitialized');
let source: StorageLike | null | typeof UNINITIALIZED = UNINITIALIZED;
let dismissed: DismissedMap = {};
let memoryOnly = false;
let overwriteOnWrite = false;
const listeners = new Set<() => void>();

function storageOrNull(): StorageLike | null {
	try {
		return typeof localStorage === 'undefined' ? null : localStorage;
	} catch {
		return null;
	}
}

function parseMap(raw: string | null): DismissedMap {
	if (!raw) return {};
	try {
		const json = JSON.parse(raw);
		if (!json || typeof json !== 'object' || Array.isArray(json)) return {};
		const out: DismissedMap = {};
		for (const [id, value] of Object.entries(json as Record<string, unknown>)) {
			if (value === true) out[id] = true;
		}
		return out;
	} catch {
		return {};
	}
}

function ensureLoaded() {
	const s = storageOrNull();
	if (source !== UNINITIALIZED && (source === s || s === null)) return;
	source = s;
	if (!s) {
		memoryOnly = true;
		dismissed = {};
		return;
	}
	memoryOnly = false;
	try {
		dismissed = parseMap(s.getItem(DISMISSED_PROMPTS_KEY));
	} catch {
		memoryOnly = true;
		dismissed = {};
	}
}

function persist(mergeStored: boolean, removedId?: string) {
	if (memoryOnly) return;
	const s = storageOrNull();
	if (!s) {
		memoryOnly = true;
		return;
	}
	try {
		if (mergeStored && !overwriteOnWrite) {
			const stored = parseMap(s.getItem(DISMISSED_PROMPTS_KEY));
			if (removedId) delete stored[removedId];
			dismissed = { ...stored, ...dismissed };
		}
		s.setItem(DISMISSED_PROMPTS_KEY, JSON.stringify(dismissed));
		overwriteOnWrite = false;
	} catch {
		// Full or blocked: the choice still holds for this page.
	}
}

function notify() {
	for (const listener of [...listeners]) {
		try {
			listener();
		} catch {
			// One bad listener must not break the others.
		}
	}
}

export function isDismissed(id: string): boolean {
	ensureLoaded();
	return dismissed[id] === true;
}

export function dismissPrompt(id: string): void {
	ensureLoaded();
	if (dismissed[id] === true) return;
	dismissed = { ...dismissed, [id]: true };
	persist(true);
	notify();
}

export function undismissPrompt(id: string): void {
	ensureLoaded();
	if (dismissed[id] !== true) return;
	const next = { ...dismissed };
	delete next[id];
	dismissed = next;
	persist(true, id);
	notify();
}

export function resetDismissed(): void {
	ensureLoaded();
	const had = Object.keys(dismissed).length > 0;
	dismissed = {};
	overwriteOnWrite = true;
	persist(false);
	if (had) notify();
}

export function dismissedCount(): number {
	ensureLoaded();
	return Object.keys(dismissed).length;
}

export function subscribeDismissed(listener: () => void): () => void {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

/**
 * Pure helpers for the session two tabs share.
 *
 * A tab writes only the units it changed since its own last saved or loaded
 * state, merged into the stored session. Units stay whole so no value mixes
 * two builds or two race setups.
 *
 * Licensed under GPL-3.0-or-later
 */

import type { SessionState } from './storage';

export function sameValue(a: unknown, b: unknown): boolean {
	if (a === b) return true;
	if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
	const aArr = Array.isArray(a);
	if (aArr !== Array.isArray(b)) return false;
	if (aArr) {
		const aa = a as unknown[];
		const ba = b as unknown[];
		if (aa.length !== ba.length) return false;
		for (let i = 0; i < aa.length; i++) if (!sameValue(aa[i], ba[i])) return false;
		return true;
	}
	const ao = a as Record<string, unknown>;
	const bo = b as Record<string, unknown>;
	const aKeys = Object.keys(ao).filter((k) => ao[k] !== undefined);
	const bKeys = Object.keys(bo).filter((k) => bo[k] !== undefined);
	if (aKeys.length !== bKeys.length) return false;
	for (const k of aKeys) {
		if (!Object.prototype.hasOwnProperty.call(bo, k) || bo[k] === undefined) return false;
		if (!sameValue(ao[k], bo[k])) return false;
	}
	return true;
}

export function sameSession(a: SessionState | null, b: SessionState | null): boolean {
	return sameValue(a, b);
}

/** Lists by id, with this tab's entries first and stored entries it lacks after. */
export function mergeListsById<T extends { id: string }>(ours: readonly T[], theirs: readonly T[]): T[] {
	const seen = new Set(ours.map((x) => x.id));
	return [...ours, ...theirs.filter((x) => !seen.has(x.id))];
}

const UNIT_KEYS = ['samples', 'mode', 'uma1', 'uma2', 'field', 'team'] as const;
const CONTEXT_KEYS = ['courseId', 'selectedPresetId', 'ground', 'weather', 'season', 'time'] as const;

/**
 * Merge our session with the stored one. A unit this tab changed wins whole.
 * A unit it did not change keeps the stored value. When both changed the same
 * unit, ours wins.
 */
export function mergeSession(base: SessionState | null, ours: SessionState, theirs: SessionState | null): SessionState {
	if (!theirs) return ours;
	if (!base) return ours;
	const out: Record<string, unknown> = { ...theirs };
	if (CONTEXT_KEYS.some((key) => !sameValue(base[key], ours[key]))) {
		for (const key of CONTEXT_KEYS) out[key] = ours[key];
	}
	for (const key of UNIT_KEYS) {
		if (!sameValue(base[key], ours[key])) out[key] = ours[key];
	}
	return out as unknown as SessionState;
}

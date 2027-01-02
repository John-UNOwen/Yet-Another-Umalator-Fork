/**
 * The setup a share link or ?preset= replaced, kept so the user can restore it.
 *
 * Stored under its own key before the session autosave can overwrite it, so a
 * reload still offers the restore. Cleared when restored or closed.
 *
 * Licensed under GPL-3.0-or-later
 */

import { defaultUmaState } from './uma-state';
import { DEFAULT_PRESET } from './presets';
import {
	parseSessionValue,
	type SessionState,
} from './storage';
import type { StoredHints } from './optimizer-store';
import { sameValue } from './session-sync';
import {
	DEFAULT_TEAM_FORMAT,
	RACES_PER_LINEUP_DEFAULT,
} from './engines/globalsim/league';

export const PREVIOUS_SETUP_KEY = 'umalator_v2_previous_setup';

export interface SetupSnapshot {
	session: SessionState;
	hints: Record<string, number>;
	hintSets?: StoredHints;
	/** The setup the pending link left, so a second link can tell later edits apart. */
	left?: SetupSnapshot;
	/** The original setup saved under a newer edit, one level only. */
	older?: SetupSnapshot;
	/** True when this stored backup is the promoted older setup. */
	earlier?: boolean;
}

function plainSnapshot(snapshot: SetupSnapshot): SetupSnapshot {
	return {
		session: snapshot.session,
		hints: snapshot.hints,
		...(snapshot.hintSets ? { hintSets: snapshot.hintSets } : {}),
	};
}

function cleanHints(raw: unknown): Record<string, number> {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
	const out: Record<string, number> = {};
	for (const [id, value] of Object.entries(raw as Record<string, unknown>)) {
		if (typeof value === 'number' && Number.isFinite(value) && value > 0) out[id] = value;
	}
	return out;
}

function cleanHintSets(raw: unknown): StoredHints | undefined {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
	const json = raw as Record<string, unknown>;
	if (json.version !== 2 || !Array.isArray(json.hints)) return undefined;
	const careerRaw = json.career;
	let career: StoredHints['career'] = null;
	if (careerRaw && typeof careerRaw === 'object' && !Array.isArray(careerRaw)) {
		const c = careerRaw as Record<string, unknown>;
		if (typeof c.outfitId === 'string' && Array.isArray(c.hints)) {
			career = { outfitId: c.outfitId, hints: c.hints as [string, number][] };
		}
	}
	return { version: 2, hints: json.hints as [string, number][], career };
}

function parseSnapshot(value: unknown): SetupSnapshot | null {
	if (!value || typeof value !== 'object') return null;
	const json = value as Record<string, unknown>;
	const session = parseSessionValue(json.session);
	if (!session) return null;
	const hintSets = cleanHintSets(json.hintSets);
	const left = json.left ? parseSnapshot(json.left) : null;
	const older = json.older ? parseSnapshot(json.older) : null;
	return {
		session,
		hints: cleanHints(json.hints),
		...(hintSets ? { hintSets } : {}),
		...(json.earlier === true ? { earlier: true } : {}),
		...(left ? { left: plainSnapshot(left) } : {}),
		...(older ? { older: plainSnapshot(older) } : {}),
	};
}

export function savePreviousSetup(snapshot: SetupSnapshot): void {
	try {
		localStorage.setItem(PREVIOUS_SETUP_KEY, JSON.stringify(snapshot));
	} catch {
		// Blocked or full: no restore point this time.
	}
}

export function loadPreviousSetup(): SetupSnapshot | null {
	try {
		const raw = localStorage.getItem(PREVIOUS_SETUP_KEY);
		if (!raw) return null;
		return parseSnapshot(JSON.parse(raw));
	} catch {
		return null;
	}
}

export function clearPreviousSetup(): void {
	try {
		localStorage.removeItem(PREVIOUS_SETUP_KEY);
	} catch {
		// Nothing to clear when storage is blocked.
	}
}

function stripSeed(snapshot: SetupSnapshot): SetupSnapshot {
	const field = { ...(snapshot.session.field ?? {}) };
	delete field.seed;
	return { ...snapshot, session: { ...snapshot.session, field } };
}

/** Equal setups, ignoring the seed a tab draws on its own. */
export function setupEqual(a: SetupSnapshot, b: SetupSnapshot): boolean {
	const plain = (snapshot: SetupSnapshot) => {
		const { hintSets: _sets, left: _left, older: _older, earlier: _earlier, ...rest } = stripSeed(snapshot);
		return rest;
	};
	return sameValue(plain(a), plain(b));
}

/**
 * The backup to store when a link opens over `current`. Null keeps the old one.
 * An edit since the last link replaces the backup and keeps the first one as older.
 */
export function backupForLink(current: SetupSnapshot, existing: SetupSnapshot | null): SetupSnapshot | null {
	if (existing) {
		const anchor = existing.left ?? existing;
		if (setupEqual(current, anchor)) return null;
	}
	if (isUntouchedDefault(current)) return null;
	const plain = plainSnapshot(current);
	if (!existing) return plain;
	const older = existing.older ? plainSnapshot(existing.older) : plainSnapshot(existing);
	return { ...plain, older };
}

/** Remember what the link left behind without replacing the backup itself. */
export function rememberLinkLeft(left: SetupSnapshot): void {
	const existing = loadPreviousSetup();
	if (!existing) return;
	savePreviousSetup({ ...existing, left: plainSnapshot(left) });
}

function defaultUma(uma: SessionState['uma1']): boolean {
	return sameValue({ ...uma, forcedSkillPositions: {} }, { ...defaultUmaState, forcedSkillPositions: {} });
}

/** True when the snapshot is the untouched starting setup a new visitor has. */
export function isUntouchedDefault(snapshot: SetupSnapshot): boolean {
	const s = snapshot.session;
	if (s.courseId !== DEFAULT_PRESET.courseId) return false;
	if (s.selectedPresetId !== DEFAULT_PRESET.id) return false;
	if (s.ground !== DEFAULT_PRESET.ground || s.weather !== DEFAULT_PRESET.weather) return false;
	if (s.season !== DEFAULT_PRESET.season || s.time !== DEFAULT_PRESET.time) return false;
	if (s.samples !== 500) return false;
	if (s.mode !== 'compare') return false;
	if (!defaultUma(s.uma1) || !defaultUma(s.uma2)) return false;
	if (Object.keys(snapshot.hints).length > 0) return false;
	if ((snapshot.hintSets?.hints.length ?? 0) > 0 || (snapshot.hintSets?.career?.hints.length ?? 0) > 0) return false;
	const f = s.field ?? {};
	if (f.layout !== undefined && f.layout !== 'mob') return false;
	if (f.gate !== undefined && f.gate !== 'auto') return false;
	if (f.preset !== undefined && f.preset !== 'default') return false;
	if (f.team) return false;
	const t = s.team;
	if (t) {
		if (t.runnersPerTeam !== DEFAULT_TEAM_FORMAT.runnersPerTeam) return false;
		if (t.teamsPerRace !== DEFAULT_TEAM_FORMAT.teamsPerRace) return false;
		if (t.racesPerLineup !== RACES_PER_LINEUP_DEFAULT) return false;
		if (t.ticked.length > 0) return false;
	}
	return true;
}

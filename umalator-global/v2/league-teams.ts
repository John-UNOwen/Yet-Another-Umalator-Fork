/**
 * Team league teams: a saved list of teams of exactly 3 umas.
 *
 * Saved in localStorage, one entry per team, separate from the saved fields
 * (team-presets.ts). The league editor builds its teams here so the round
 * robin does not disturb the field Compare races against.
 *
 * Licensed under GPL-3.0-or-later
 */

import type { UmaState } from './uma-state';
import { validateAndParseUmaJson } from './storage';
import {
	MAX_NAME, TEAM_LABELS, activeTeamTags, cleanName, newTeamId, uniqueName,
} from './team-presets';
import type { TeamTag } from './team-presets';
import { LEAGUE_TEAM_SIZE } from './engines/globalsim/league';

export const LEAGUE_STORAGE_KEY = 'umalator_v2_league_teams';
export const LEAGUE_TEAM_NAME_FALLBACK = 'Team';

export interface LeagueTeam {
	id: string;
	name: string;
	runners: UmaState[];
}

/** A team as untrusted JSON or a share payload carries it: no id. */
export interface LeagueTeamData {
	name: string;
	runners: UmaState[];
}

/** A team name with the storage limits applied, never empty. */
export function cleanLeagueTeamName(name: unknown): string {
	return cleanName(name, LEAGUE_TEAM_NAME_FALLBACK);
}

/** A team from untrusted JSON: exactly 3 valid runners, else null. */
export function parseLeagueTeamData(json: unknown): LeagueTeamData | null {
	if (!json || typeof json !== 'object') return null;
	const j = json as Record<string, unknown>;
	if (!Array.isArray(j.runners) || j.runners.length !== LEAGUE_TEAM_SIZE) return null;
	const runners: UmaState[] = [];
	for (const r of j.runners) {
		const uma = validateAndParseUmaJson(r);
		if (!uma) return null;
		runners.push(uma);
	}
	return { name: cleanLeagueTeamName(j.name), runners };
}

/** Valid teams from a parsed JSON list: bad entries, bad ids and duplicate ids are dropped. */
export function parseLeagueTeams(json: unknown): LeagueTeam[] {
	if (!Array.isArray(json)) return [];
	const out: LeagueTeam[] = [];
	const ids = new Set<string>();
	for (const entry of json) {
		const data = parseLeagueTeamData(entry);
		const id = (entry as { id?: unknown } | null)?.id;
		if (!data || typeof id !== 'string' || !/^[a-z0-9]{1,32}$/.test(id) || ids.has(id)) continue;
		ids.add(id);
		out.push({ id, ...data });
	}
	return out;
}

export function loadLeagueTeams(): LeagueTeam[] {
	let raw: unknown;
	try {
		raw = JSON.parse(localStorage.getItem(LEAGUE_STORAGE_KEY) ?? '[]');
	} catch {
		return [];
	}
	return parseLeagueTeams(raw);
}

export function saveLeagueTeams(teams: LeagueTeam[]): boolean {
	try {
		localStorage.setItem(LEAGUE_STORAGE_KEY, JSON.stringify(teams));
		return true;
	} catch {
		return false;
	}
}

/**
 * A new team with a unique id and name. Runners are copied with forced skill
 * positions cleared, as the field editor copies runners into a field.
 */
export function makeLeagueTeam(teams: LeagueTeam[], name: string, runners: UmaState[]): LeagueTeam {
	if (runners.length !== LEAGUE_TEAM_SIZE) throw new Error(`A league team needs exactly ${LEAGUE_TEAM_SIZE} runners.`);
	return {
		id: newTeamId(teams.map((t) => t.id)),
		name: uniqueName(cleanLeagueTeamName(name), teams.map((t) => t.name)),
		runners: runners.map((u) => ({ ...u, forcedSkillPositions: {} })),
	};
}

export interface LeagueRivals {
	rivalA: UmaState[];
	rivalB: UmaState[];
}

/**
 * The Rival A and Rival B rows of a field as two teams, using the tags the
 * field would race with in team mode (activeTeamTags): its own tags with a
 * fixed gate, its row order otherwise. Null when either rival does not have
 * exactly 3 runners.
 */
export function leagueRivalsFromField(
	field: { runners: UmaState[]; teams?: TeamTag[] },
	fixedGate: boolean,
): LeagueRivals | null {
	const tags = activeTeamTags(field, fixedGate);
	if (tags.length !== field.runners.length) return null;
	const pick = (tag: TeamTag) => field.runners
		.filter((_, i) => tags[i] === tag)
		.map((u) => ({ ...u, forcedSkillPositions: {} }));
	const rivalA = pick(1);
	const rivalB = pick(2);
	if (rivalA.length !== LEAGUE_TEAM_SIZE || rivalB.length !== LEAGUE_TEAM_SIZE) return null;
	return { rivalA, rivalB };
}

/** "Field name · Rival A" and "Field name · Rival B", unique among the existing team names. */
export function leagueRivalNames(fieldName: string, existingNames: Iterable<string>): [string, string] {
	const names = [...existingNames];
	const suffixA = ` · ${TEAM_LABELS[1]}`;
	const suffixB = ` · ${TEAM_LABELS[2]}`;
	const base = cleanName(fieldName, 'Field').slice(0, MAX_NAME - Math.max(suffixA.length, suffixB.length)).trimEnd();
	const a = uniqueName(base + suffixA, names);
	const b = uniqueName(base + suffixB, [...names, a]);
	return [a, b];
}

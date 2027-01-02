/**
 * Team mode teams: a saved list of teams of 1 to 9 umas.
 *
 * Saved in localStorage, one entry per team, separate from the saved fields
 * (team-presets.ts). Team mode builds its teams here so its races do not disturb
 * the fields Compare races against. Old teams of exactly 3 umas load unchanged.
 *
 * Licensed under GPL-3.0-or-later
 */

import type { UmaState } from './uma-state';
import { validateAndParseUmaJson } from './storage';
import {
	MAX_NAME, TEAM_LABELS, activeTeamTags, cleanName, newTeamId, uniqueName, sameRunners,
} from './team-presets';
import type { TeamTag } from './team-presets';
import {
	MAX_RUNNERS_PER_TEAM, MIN_RUNNERS_PER_TEAM, RACES_PER_LINEUP_DEFAULT,
} from './engines/globalsim/league';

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

/** A team from untrusted JSON: 1 to 9 valid runners, else null. */
export function parseLeagueTeamData(json: unknown): LeagueTeamData | null {
	if (!json || typeof json !== 'object') return null;
	const j = json as Record<string, unknown>;
	if (!Array.isArray(j.runners) || j.runners.length < MIN_RUNNERS_PER_TEAM || j.runners.length > MAX_RUNNERS_PER_TEAM) return null;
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
	if (runners.length < MIN_RUNNERS_PER_TEAM || runners.length > MAX_RUNNERS_PER_TEAM) {
		throw new Error(`A team needs ${MIN_RUNNERS_PER_TEAM} to ${MAX_RUNNERS_PER_TEAM} umas.`);
	}
	return {
		id: newTeamId(teams.map((t) => t.id)),
		name: uniqueName(cleanLeagueTeamName(name), teams.map((t) => t.name)),
		runners: runners.map((u) => ({ ...u, forcedSkillPositions: {} })),
	};
}

/** Append default umas to a team until it holds `size` runners. Returns it unchanged when it already does. */
export function padTeamTo(team: LeagueTeam, size: number, fill: UmaState[]): LeagueTeam {
	const want = Math.max(MIN_RUNNERS_PER_TEAM, Math.min(MAX_RUNNERS_PER_TEAM, Math.floor(size)));
	if (team.runners.length >= want || fill.length === 0) return team;
	const runners = team.runners.slice();
	const start = runners.length;
	for (let i = start; i < want; i++) {
		const u = fill[(i - start) % fill.length];
		runners.push({ ...u, forcedSkillPositions: {} });
	}
	return { ...team, runners };
}

export interface LeagueRivals {
	rivalA: UmaState[];
	rivalB: UmaState[];
}

/** How a field splits into new teams and left-out runners. */
export interface FieldTeamPlan {
	teams: { runners: { runnerIndex: number; uma: UmaState }[] }[];
	leftOut: { runnerIndex: number; uma: UmaState }[];
	/** Reason a team cannot be made, or null. */
	problem: string | null;
}

/** Split field runners in order into teams of `teamSize`. Leftover runners sit out. */
export function planTeamsFromField(runners: UmaState[], teamSize: number): FieldTeamPlan {
	const size = Math.max(1, Math.floor(teamSize));
	const need = `${size} runner${size === 1 ? '' : 's'}`;
	const indexed = runners.map((uma, runnerIndex) => ({ runnerIndex, uma }));
	if (runners.length < size) {
		return { teams: [], leftOut: indexed, problem: `Needs ${need}, has ${runners.length}.` };
	}
	const teams: FieldTeamPlan['teams'] = [];
	for (let start = 0; start + size <= runners.length; start += size) {
		teams.push({ runners: indexed.slice(start, start + size) });
	}
	return { teams, leftOut: indexed.slice(teams.length * size), problem: null };
}

/** Unique team names from a field, as "Field · Team 1", "Field · Team 2", and so on. */
export function leagueFieldTeamNames(fieldName: string, count: number, existingNames: Iterable<string>): string[] {
	const names = [...existingNames];
	const base = cleanName(fieldName, 'Field');
	const out: string[] = [];
	for (let i = 0; i < count; i++) {
		const suffix = ` · Team ${i + 1}`;
		const stem = base.slice(0, MAX_NAME - suffix.length).trimEnd();
		const name = uniqueName(stem + suffix, names);
		names.push(name);
		out.push(name);
	}
	return out;
}

/**
 * The Rival A and Rival B rows of a saved field as two teams, by its team tags
 * or gate rows (activeTeamTags). Null when either rival does not have exactly
 * 3 runners.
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
	if (rivalA.length !== 3 || rivalB.length !== 3) return null;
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

/** Rival team names for a race import: "<race> · Your team", "<race> · Rival A", "<race> · Rival B". */
export function leagueTeamNamesFor(label: string, existingNames: Iterable<string>): [string, string, string] {
	const names = [...existingNames];
	const base = cleanName(label, 'Race');
	const out: string[] = [];
	for (const teamLabel of TEAM_LABELS) {
		const suffix = ` · ${teamLabel}`;
		const stem = base.slice(0, MAX_NAME - suffix.length).trimEnd();
		const name = uniqueName(stem + suffix, names);
		names.push(name);
		out.push(name);
	}
	return out as [string, string, string];
}

export interface LeagueTeamMerge {
	teams: LeagueTeam[];
	/** The reused or added team ids, in the order of the shared teams. */
	ids: string[];
	added: number;
}

/** Reuse a saved team with the same umas, else add the shared team. */
export function mergeSharedTeams(existing: LeagueTeam[], shared: LeagueTeamData[]): LeagueTeamMerge {
	const teams = existing.slice();
	const ids: string[] = [];
	let added = 0;
	for (const sharedTeam of shared) {
		const found = teams.find((t) => sameRunners(t.runners, sharedTeam.runners));
		if (found) {
			ids.push(found.id);
			continue;
		}
		const team: LeagueTeam = {
			id: newTeamId(teams.map((t) => t.id)),
			name: uniqueName(cleanLeagueTeamName(sharedTeam.name), teams.map((t) => t.name)),
			runners: sharedTeam.runners.map((u) => ({ ...u })),
		};
		teams.push(team);
		ids.push(team.id);
		added++;
	}
	return { teams, ids, added };
}

/**
 * Three teams from 8 field runners and their team tags: the leader plus the two
 * tag-0 runners, then tag 1 and tag 2 by field order. Null unless that is 3, 3
 * and 3 runners. Saved teams with the same umas are reused, never copied.
 */
export function leagueTeamsFromTaggedField(
	runners: UmaState[],
	tags: TeamTag[] | null,
	leader: UmaState,
	existing: LeagueTeam[],
	names?: [string, string, string],
): LeagueTeamMerge | null {
	if (!tags || tags.length !== runners.length || runners.length !== 8) return null;
	const counts = [0, 0, 0];
	for (const tag of tags) if (tag === 0 || tag === 1 || tag === 2) counts[tag]++;
	if (counts[0] !== 2 || counts[1] !== 3 || counts[2] !== 3) return null;
	const group = (tag: TeamTag) => runners.filter((_, i) => tags[i] === tag).map((u) => ({ ...u, forcedSkillPositions: {} }));
	const lists = [[{ ...leader, forcedSkillPositions: {} }, ...group(0)], group(1), group(2)];
	const teams = existing.slice();
	const ids: string[] = [];
	let added = 0;
	for (let i = 0; i < lists.length; i++) {
		const list = lists[i];
		const found = teams.find((t) => sameRunners(t.runners, list));
		if (found) {
			ids.push(found.id);
			continue;
		}
		const team = makeLeagueTeam(teams, names ? names[i] : TEAM_LABELS[i], list);
		teams.push(team);
		ids.push(team.id);
		added++;
	}
	return { teams, ids, added };
}

/** Three teams from a saved or built-in field under activeTeamTags, else null. */
export function leagueTeamsFromField(
	field: { runners: UmaState[]; teams?: TeamTag[] },
	fixedGate: boolean,
	leader: UmaState,
	existing: LeagueTeam[],
): LeagueTeamMerge | null {
	if (field.runners.length !== 8) return null;
	return leagueTeamsFromTaggedField(field.runners, activeTeamTags(field, fixedGate), leader, existing);
}

/** Shared team payloads for a share link, in ticked order. */
export function leagueTeamData(teams: LeagueTeam[]): LeagueTeamData[] {
	return teams.map((t) => ({ name: t.name, runners: t.runners.map((u) => ({ ...u })) }));
}

export interface TeamMigration {
	teams: LeagueTeam[];
	ticked: string[];
	format: { runnersPerTeam: number; teamsPerRace: number; racesPerLineup: number };
	added: number;
}

/**
 * An old Compare Team-layout field as three Team-mode teams, 3 umas each and
 * 500 races per lineup. The saved list keeps old teams, and reuses any with the
 * same umas, so running this again adds nothing.
 */
export function migrateCompareTeamLayout(
	field: { runners: UmaState[]; teams?: TeamTag[] },
	fixedGate: boolean,
	leader: UmaState,
	existing: LeagueTeam[],
): TeamMigration | null {
	const merged = leagueTeamsFromField(field, fixedGate, leader, existing);
	if (!merged) return null;
	return {
		teams: merged.teams,
		ticked: merged.ids,
		format: { runnersPerTeam: 3, teamsPerRace: 3, racesPerLineup: RACES_PER_LINEUP_DEFAULT },
		added: merged.added,
	};
}

/** A team can race when it has at least `runnersPerTeam` umas (the card says what is missing). */
export function teamEligible(team: LeagueTeam, runnersPerTeam: number): boolean {
	return team.runners.length >= runnersPerTeam;
}

/** Keep ticked ids that still exist, in saved-list order. */
export function tickedInOrder(teams: LeagueTeam[], ticked: Iterable<string>): string[] {
	const set = new Set(ticked);
	return teams.filter((t) => set.has(t.id)).map((t) => t.id);
}

/**
 * Undo a race import's ticks. Teams the import added are removed, teams it
 * changed go back to their previous tick unless the user ticked them since.
 */
export function restoreImportTicks(
	current: Iterable<string>,
	previous: Iterable<string>,
	importTicked: Iterable<string>,
	added: Iterable<string>,
	remaining: Iterable<string>,
): Set<string> {
	const next = new Set(current);
	const before = new Set(previous);
	const imported = new Set(importTicked);
	const kept = new Set(remaining);
	for (const id of added) next.delete(id);
	for (const id of [...next]) if (!kept.has(id)) next.delete(id);
	for (const id of kept) {
		if (!before.has(id) && !imported.has(id)) continue;
		if (next.has(id) !== imported.has(id)) continue;
		if (before.has(id)) next.add(id);
		else next.delete(id);
	}
	return next;
}

/**
 * Team presets: user-made mob fields.
 *
 * A field is the tested uma and its mobs: 8 in the built-in fields, 1 to 17 in a
 * user's own. The built-in fields live in
 * engines/globalsim/mob-presets.json as engine-ready runners; a team preset
 * keeps its runners as UmaStates (the same model as Uma 1 and the saved
 * builds), so a runner can come from a saved build, the roster or a race file
 * and be edited with the uma panel. When a race runs, teamToMobPreset turns the
 * runners into engine runners with the same mapping as the tested uma
 * (toGlobalSimRunner): the unique skill at its level, every other skill at the
 * measured level.
 *
 * Saved in localStorage, one entry per preset. The selected field is named by
 * id: a built-in key ('default') or TEAM_PREFIX + the team's id.
 *
 * Licensed under GPL-3.0-or-later
 */

import { fromJS, Map as ImmMap } from 'immutable';
import type { UmaState } from './uma-state';
import { validateAndParseUmaJson } from './storage';
import { convertUmaStateForWorker } from './simulation-utils';
import { HorseState } from '../../components/HorseDefTypes';
import { toGlobalSimRunner } from './engines/globalsim/adapter';
import { FIELD_SIZE, MAX_FIELD_SIZE, MIN_FIELD_SIZE, MobPreset, MobRunnerSpec } from './engines/globalsim/mobs';

/** Runners besides you in a built-in field and in a 3v3v3 team race. */
export const TEAM_SIZE = FIELD_SIZE - 1;
export const TEAM_PREFIX = 'team:';
export const TEAM_STORAGE_KEY = 'umalator_v2_team_presets';
const STORAGE_KEY = TEAM_STORAGE_KEY;
export const MAX_NAME = 60;

/** A built-in field id: an own key of the presets, never an inherited one like `__proto__`. */
export function isBuiltinField(builtins: object, id: unknown): id is string {
	return typeof id === 'string' && Object.prototype.hasOwnProperty.call(builtins, id);
}

/** A fixed gate a field of `size` racers can hold, else null. */
export function fieldGate(gate: unknown, size = FIELD_SIZE): number | null {
	return typeof gate === 'number' && Number.isInteger(gate) && gate >= 0 && gate < size ? gate : null;
}

export interface TeamPreset {
	id: string;
	name: string;
	runners: UmaState[];
	/** Old Team layout with a fixed gate: each runner's team (see TeamTag). Absent = rowTeams(). */
	teams?: TeamTag[];
}

/** A team as a share link or a file carries it: no id. */
export interface TeamData {
	name: string;
	runners: UmaState[];
	teams?: TeamTag[];
}

/**
 * Old Team layout (3v3v3): every runner of the field is on one of three teams.
 * 0 is the tested uma's team (you and 2 teammates), 1 and 2 are the rival teams.
 */
export type TeamTag = 0 | 1 | 2;
export const TEAM_COUNT = 3;
export const TEAM_LABELS = ['Your team', 'Rival A', 'Rival B'] as const;
/** Runners per team, the tested uma included in team 0. */
export const TEAM_MEMBERS = FIELD_SIZE / TEAM_COUNT;

/**
 * The grid rows as teams: you sit first and the runners follow in order, so
 * runners 1-2 are your teammates, 3-5 Rival A and 6-8 Rival B. A random gate
 * always uses this; a fixed gate starts from it.
 */
export function rowTeams(): TeamTag[] {
	return Array.from({ length: TEAM_SIZE }, (_, i) => Math.floor((i + 1) / TEAM_MEMBERS) as TeamTag);
}

/** Team tags from untrusted JSON: 8 tags of 0-2, else null. */
export function parseTeamTags(json: unknown): TeamTag[] | null {
	if (!Array.isArray(json) || json.length !== TEAM_SIZE) return null;
	return json.every((t) => t === 0 || t === 1 || t === 2) ? (json as TeamTag[]) : null;
}

/** Why these tags can't race 3v3v3, or null: every team needs 3 runners, you included. */
export function teamTagsProblem(tags: TeamTag[]): string | null {
	if (tags.length !== TEAM_SIZE) return `It races 3 teams of 3, so the field needs ${FIELD_SIZE} racers.`;
	const counts = [1, 0, 0];
	for (const t of tags) counts[t]++;
	if (counts.every((c) => c === TEAM_MEMBERS)) return null;
	return `Each team needs ${TEAM_MEMBERS} runners, but ${TEAM_LABELS.map((l, i) => `${l} has ${counts[i]}`).join(', ')}.`;
}

/**
 * The teams an old Team-layout field maps to: the grid rows with a random gate,
 * the field's own tags with a fixed one. Empty when the field's size can't be
 * 3 teams of 3.
 */
export function activeTeamTags(team: { runners?: UmaState[]; teams?: TeamTag[] } | null, fixedGate: boolean): TeamTag[] {
	if (team?.runners && team.runners.length !== TEAM_SIZE) return [];
	return fixedGate && team?.teams ? team.teams : rowTeams();
}

export const isTeamId = (fieldId: string) => fieldId.startsWith(TEAM_PREFIX);
export const teamFieldId = (team: TeamPreset) => TEAM_PREFIX + team.id;

export function cleanName(name: unknown, fallback = 'Custom field'): string {
	const s = typeof name === 'string' ? name.trim().slice(0, MAX_NAME) : '';
	return s || fallback;
}

/** A team from untrusted JSON (storage, a link): 1 to 17 valid runners, else null. */
export function parseTeamData(json: unknown): TeamData | null {
	if (!json || typeof json !== 'object') return null;
	const j = json as Record<string, unknown>;
	if (!Array.isArray(j.runners) || j.runners.length < MIN_FIELD_SIZE - 1 || j.runners.length > MAX_FIELD_SIZE - 1) return null;
	const runners: UmaState[] = [];
	for (const r of j.runners) {
		const uma = validateAndParseUmaJson(r);
		if (!uma) return null;
		runners.push(uma);
	}
	const teams = runners.length === TEAM_SIZE ? parseTeamTags(j.teams) : null;
	return teams ? { name: cleanName(j.name), runners, teams } : { name: cleanName(j.name), runners };
}

export function loadTeamPresets(): TeamPreset[] {
	let raw: unknown;
	try {
		raw = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]');
	} catch {
		return [];
	}
	if (!Array.isArray(raw)) return [];
	const out: TeamPreset[] = [];
	const ids = new Set<string>();
	for (const entry of raw) {
		const data = parseTeamData(entry);
		const id = (entry as any)?.id;
		if (!data || typeof id !== 'string' || !/^[a-z0-9]{1,32}$/.test(id) || ids.has(id)) continue;
		ids.add(id);
		out.push({ id, ...data });
	}
	return out;
}

export function saveTeamPresets(teams: TeamPreset[]): boolean {
	try {
		localStorage.setItem(STORAGE_KEY, JSON.stringify(teams));
		return true;
	} catch {
		return false;
	}
}

export function newTeamId(taken: Iterable<string> = []): string {
	const used = new Set(taken);
	for (;;) {
		const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
		if (!used.has(id)) return id;
	}
}

/** A name not already in `names`: "Name", then "Name (2)", "Name (3)", … */
export function uniqueName(name: string, names: Iterable<string>): string {
	const used = new Set(names);
	// Keep the suffix inside MAX_NAME, or the next load cuts it off again.
	const fit = (suffix: string) => name.slice(0, MAX_NAME - suffix.length).trimEnd() + suffix;
	if (!used.has(fit(''))) return fit('');
	for (let i = 2; ; i++) if (!used.has(fit(` (${i})`))) return fit(` (${i})`);
}

/** A built-in mob runner as an editable UmaState (no outfit). */
export function mobRunnerToUma(r: MobRunnerSpec): UmaState {
	const skills = (r.skills as unknown[]).map((s) => (typeof s === 'string' ? s : String((s as any)?.skillId ?? ''))).filter(Boolean);
	return {
		outfitId: '',
		starCount: 3,
		uniqueLv: 1,
		speed: r.speed,
		stamina: r.stamina,
		power: r.power,
		guts: r.guts,
		wisdom: r.wisdom,
		strategy: r.strategy as UmaState['strategy'],
		distanceAptitude: r.distanceAptitude as UmaState['distanceAptitude'],
		surfaceAptitude: r.surfaceAptitude as UmaState['surfaceAptitude'],
		strategyAptitude: r.strategyAptitude as UmaState['strategyAptitude'],
		mood: r.mood as UmaState['mood'],
		skills: Array.from(new Set(skills)),
		forcedSkillPositions: {},
	};
}

export function toHorseState(u: UmaState): HorseState {
	const w: any = convertUmaStateForWorker(u);
	return new HorseState({ ...w, starCount: u.starCount, uniqueLv: u.uniqueLv })
		.set('skills', fromJS(w.skills))
		.set('forcedSkillPositions', ImmMap(w.forcedSkillPositions || {}));
}

export interface TeamConversion {
	preset: MobPreset;
	/** Skills left out because the engine's skill table lacks them. */
	dropped: number;
	/** Runners the engine would refuse, by 1-based runner number. */
	errors: string[];
}

/**
 * A team as an engine mob preset. Skills the engine lacks are left out (and
 * counted) rather than failing every run; an invalid runner is reported.
 */
export function teamToMobPreset(team: TeamData, knownSkillIds?: ReadonlySet<string> | null): TeamConversion {
	let dropped = 0;
	const errors: string[] = [];
	const runners: MobRunnerSpec[] = team.runners.map((uma, i) => {
		let u = uma;
		if (knownSkillIds) {
			const kept = uma.skills.filter((id) => knownSkillIds.has(id));
			dropped += uma.skills.length - kept.length;
			if (kept.length !== uma.skills.length) u = { ...uma, skills: kept };
		}
		const res = toGlobalSimRunner(toHorseState({ ...u, forcedSkillPositions: {} }), 0, undefined, `runner${i + 1}`);
		if (res.ok === false) {
			errors.push(`Runner ${i + 1}: ${res.errors.map((e) => e.message).join('; ')}`);
			return null as unknown as MobRunnerSpec;
		}
		const { gateIndex: _g, ...spec } = res.value;
		return spec as MobRunnerSpec;
	});
	return { preset: { name: team.name, runners: errors.length ? [] : runners }, dropped, errors };
}

/**
 * The cell layout of the gate grid, gate by gate: 'you' for the tested uma,
 * 'uma2' for the second build in a head-to-head race, or a runner index. Mobs
 * fill the free gates in preset order, as buildMobField and buildH2hMobField
 * place them; in head-to-head the last runner sits out.
 */
export type GridCell = 'you' | 'uma2' | number;

export function gridCells(gate: number, h2h: boolean, size = FIELD_SIZE): GridCell[] {
	const cells: (GridCell | null)[] = Array(size).fill(null);
	cells[gate] = 'you';
	if (h2h) cells[(gate + 1) % size] = 'uma2';
	let next = 0;
	for (let g = 0; g < size; g++) if (cells[g] === null) cells[g] = next++;
	return cells as GridCell[];
}

/**
 * Swap two cells of the mob-field grid. Returns the new player gate and the
 * runner order that places every runner where the user put it.
 */
export function swapCells<T>(runners: T[], gate: number, a: number, b: number): { gate: number; runners: T[] } {
	const cells = gridCells(gate, false, runners.length + 1);
	[cells[a], cells[b]] = [cells[b], cells[a]];
	const newGate = cells.indexOf('you');
	const order = cells.filter((c): c is number => typeof c === 'number');
	return { gate: newGate, runners: order.map((i) => runners[i]) };
}

/**
 * Move the tested uma to `newGate`, keeping every runner that isn't in the
 * way at its gate. The runners on the gates you (and, head-to-head, Uma 2)
 * move onto take the gates you left, in the same order. In head-to-head the
 * runner that sits out stays out. Returns the runner order for the new gate.
 */
export function moveYou<T>(runners: T[], gate: number, newGate: number, h2h: boolean): T[] {
	const size = runners.length + 1;
	const before = gridCells(gate, h2h, size);
	const after = gridCells(newGate, h2h, size);
	const pair = (g: number) => (h2h ? [g, (g + 1) % size] : [g]);
	// The gate each slot of the new order lands on, and who stays put there.
	const slots = after.map((c, g) => (typeof c === 'number' ? g : -1)).filter((g) => g >= 0);
	const placed = slots.map((g) => (typeof before[g] === 'number' ? (before[g] as number) : -1));
	// Runners pushed off the gates you now take, in the order of those gates,
	// go to the gates you left, in the same order.
	const displaced = pair(newGate).map((g) => before[g]).filter((c): c is number => typeof c === 'number' && !placed.includes(c));
	const freed = pair(gate).filter((g) => typeof after[g] === 'number');
	freed.forEach((g, i) => { placed[slots.indexOf(g)] = displaced[i]; });
	const racing = slots.length;
	return [...placed.map((r) => runners[r]), ...runners.slice(racing)];
}

/**
 * A field's runners for a race of `size`, you included. The last runners go
 * first when it shrinks, and new slots repeat `fill` in order. Team picks only
 * fit 3 teams of 3, so any other size drops them.
 */
export function resizeField(field: { runners: UmaState[]; teams?: TeamTag[] }, size: number, fill: UmaState[]): { runners: UmaState[]; teams?: TeamTag[] } {
	const runners = Array.from({ length: size - 1 }, (_, i) => field.runners[i] ?? { ...fill[i % fill.length] });
	return field.teams && field.teams.length === runners.length ? { runners, teams: field.teams } : { runners };
}

/** Same runners in the same order (for matching a shared team to a saved one). */
export function sameRunners(a: UmaState[], b: UmaState[]): boolean {
	return a.length === b.length && a.every((u, i) => JSON.stringify(u) === JSON.stringify(b[i]));
}

/** Same runners and the same team picks (a field without picks only matches another without). */
export function sameField(a: { runners: UmaState[]; teams?: TeamTag[] }, b: { runners: UmaState[]; teams?: TeamTag[] }): boolean {
	return sameRunners(a.runners, b.runners) && JSON.stringify(a.teams ?? null) === JSON.stringify(b.teams ?? null);
}

/** Each runner with its team tag, so a swap or a gate move carries the runner's team with it. */
export function pairTags(runners: UmaState[], tags: TeamTag[] | undefined): [UmaState, TeamTag][] {
	const own = tags ?? rowTeams();
	return runners.map((u, i) => [u, own[i]]);
}

/** Back from pairTags. A field that had no tags of its own keeps none. */
export function unpairTags(pairs: [UmaState, TeamTag][], hadTags: boolean): { runners: UmaState[]; teams?: TeamTag[] } {
	const runners = pairs.map((p) => p[0]);
	return hadTags ? { runners, teams: pairs.map((p) => p[1]) } : { runners };
}

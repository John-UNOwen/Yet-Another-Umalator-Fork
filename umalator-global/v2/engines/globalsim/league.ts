/**
 * Team mode: lineups, gate arrangements, tallies and standings, kept pure so the
 * UI, the runner and the tests share one definition.
 *
 * A run races every combination of `teamsPerRace` ticked teams (a lineup). Each
 * lineup races its seeds and assigns the whole field to gates with seed-derived
 * shuffles, using many independent shuffles per lineup instead of rotating one
 * order for every seed. Each shuffle supplies a few rotations of the gates, and
 * seeds are split evenly across arrangements, so a worker prepares each
 * arrangement once. Team order rotates by lineup and the player slot by
 * arrangement. Every place and activation comes from the race's field record,
 * so every runner is treated alike.
 *
 * Licensed under GPL-3.0-or-later
 */

import { MAX_FIELD_SIZE } from './mobs';
import { addRunnerRace, cloneRunnerTally, newRunnerTally, RunnerTally } from './field-stats';

export const MIN_RUNNERS_PER_TEAM = 1;
export const MAX_RUNNERS_PER_TEAM = 9;
export const MIN_TEAMS_PER_RACE = 2;
export const MAX_TEAMS_PER_RACE = MAX_FIELD_SIZE;
export const DEFAULT_RUNNERS_PER_TEAM = 3;
export const DEFAULT_TEAMS_PER_RACE = 3;
export const MAX_TICKED_TEAMS = 18;
export const MAX_LINEUPS = 1000;
export const MAX_TOTAL_RACES = 2_200_000;
export const RACES_PER_LINEUP_DEFAULT = 500;
export const RACES_PER_LINEUP_MIN = 1;
export const RACES_PER_LINEUP_MAX = 10000;
/** Arrangements per lineup. 50 stays within 10% of the old cost at 19 threads, while 100 was over 20% slower at 9 racers. */
export const MAX_ARRANGEMENTS_PER_LINEUP = 50;
/** Rotations taken from one shuffle before a fresh seed-derived shuffle starts. */
const ROTATIONS_PER_SHUFFLE = 3;

export interface TeamFormat {
	runnersPerTeam: number;
	teamsPerRace: number;
}

export const DEFAULT_TEAM_FORMAT: TeamFormat = {
	runnersPerTeam: DEFAULT_RUNNERS_PER_TEAM,
	teamsPerRace: DEFAULT_TEAMS_PER_RACE,
};

const integer = (v: number, fallback: number): number => (Number.isFinite(v) ? Math.round(v) : fallback);
const clampInt = (v: number, lo: number, hi: number, fallback: number): number => Math.max(lo, Math.min(hi, integer(v, fallback)));

/** Clamp both format values into range and keep the field at most 18 racers. */
export function clampTeamFormat(format: Partial<TeamFormat>): TeamFormat {
	let runnersPerTeam = clampInt(format.runnersPerTeam ?? DEFAULT_RUNNERS_PER_TEAM, MIN_RUNNERS_PER_TEAM, MAX_RUNNERS_PER_TEAM, DEFAULT_RUNNERS_PER_TEAM);
	let teamsPerRace = clampInt(format.teamsPerRace ?? DEFAULT_TEAMS_PER_RACE, MIN_TEAMS_PER_RACE, MAX_TEAMS_PER_RACE, DEFAULT_TEAMS_PER_RACE);
	if (runnersPerTeam * teamsPerRace > MAX_FIELD_SIZE) {
		teamsPerRace = Math.max(MIN_TEAMS_PER_RACE, Math.floor(MAX_FIELD_SIZE / runnersPerTeam));
		if (runnersPerTeam * teamsPerRace > MAX_FIELD_SIZE) {
			runnersPerTeam = Math.max(MIN_RUNNERS_PER_TEAM, Math.floor(MAX_FIELD_SIZE / teamsPerRace));
		}
	}
	return { runnersPerTeam, teamsPerRace };
}

/** Change umas per team. Teams per race is lowered if the field would pass 18 racers. */
export function setRunnersPerTeam(prev: TeamFormat, value: number): { format: TeamFormat; notice: string | null } {
	const before = clampTeamFormat(prev);
	const runnersPerTeam = clampInt(value, MIN_RUNNERS_PER_TEAM, MAX_RUNNERS_PER_TEAM, before.runnersPerTeam);
	const maxTeams = Math.floor(MAX_FIELD_SIZE / runnersPerTeam);
	const teamsPerRace = Math.min(before.teamsPerRace, Math.max(MIN_TEAMS_PER_RACE, maxTeams));
	const format = { runnersPerTeam, teamsPerRace };
	const notice = teamsPerRace !== before.teamsPerRace
		? `Teams per race lowered to ${teamsPerRace} so ${runnersPerTeam} umas per team fit in ${MAX_FIELD_SIZE} racers.`
		: null;
	return { format, notice };
}

/** Change teams per race. Umas per team is lowered if the field would pass 18 racers. */
export function setTeamsPerRace(prev: TeamFormat, value: number): { format: TeamFormat; notice: string | null } {
	const before = clampTeamFormat(prev);
	const teamsPerRace = clampInt(value, MIN_TEAMS_PER_RACE, MAX_TEAMS_PER_RACE, before.teamsPerRace);
	const maxRunners = Math.floor(MAX_FIELD_SIZE / teamsPerRace);
	const runnersPerTeam = Math.min(before.runnersPerTeam, Math.max(MIN_RUNNERS_PER_TEAM, maxRunners));
	const format = { runnersPerTeam, teamsPerRace };
	const notice = runnersPerTeam !== before.runnersPerTeam
		? `Umas per team lowered to ${runnersPerTeam} so ${teamsPerRace} teams fit in ${MAX_FIELD_SIZE} racers.`
		: null;
	return { format, notice };
}

/** Clamp typed races per lineup into the accepted range, as a whole number. */
export function clampRacesPerLineup(value: number): number {
	if (!Number.isFinite(value)) return RACES_PER_LINEUP_DEFAULT;
	return Math.max(RACES_PER_LINEUP_MIN, Math.min(RACES_PER_LINEUP_MAX, Math.round(value)));
}

/** A team wins one race in K when all K teams are equal. */
export function chanceWinRate(teamsPerRace: number): number {
	return teamsPerRace > 0 ? 1 / teamsPerRace : 0;
}

function binomial(n: number, k: number): number {
	if (!Number.isInteger(n) || !Number.isInteger(k) || k < 0 || k > n) return 0;
	let out = 1;
	for (let i = 1; i <= k; i++) out = (out * (n - k + i)) / i;
	return Math.round(out);
}

/** Number of lineups: C(n, K), zero when fewer than K teams are ticked. */
export function lineupCount(teamCount: number, teamsPerRace: number = DEFAULT_TEAMS_PER_RACE): number {
	if (!Number.isInteger(teamCount) || !Number.isInteger(teamsPerRace) || teamCount < teamsPerRace || teamsPerRace < 1) return 0;
	return binomial(teamCount, teamsPerRace);
}

/** Every K-team combination of 0..teamCount-1, indices ascending, lexicographic order. */
export function lineups(teamCount: number, teamsPerRace: number = DEFAULT_TEAMS_PER_RACE): number[][] {
	const out: number[][] = [];
	if (!Number.isInteger(teamCount) || !Number.isInteger(teamsPerRace) || teamsPerRace < 1 || teamCount < teamsPerRace) return out;
	const current: number[] = [];
	const walk = (start: number) => {
		if (current.length === teamsPerRace) {
			out.push(current.slice());
			return;
		}
		for (let i = start; i <= teamCount - (teamsPerRace - current.length); i++) {
			current.push(i);
			walk(i + 1);
			current.pop();
		}
	};
	walk(0);
	return out;
}

/** Races a run of `teamCount` ticked teams will race. Zero when there is no lineup. */
export function plannedRaceCount(teamCount: number, format: TeamFormat, racesPerLineup: number): number {
	const races = Math.floor(racesPerLineup);
	if (!Number.isFinite(races) || races < 1) return 0;
	return lineupCount(teamCount, format.teamsPerRace) * races;
}

/** Why this ticked team count is over a limit, or null. */
export function tickLimitProblem(teamCount: number, format: TeamFormat, racesPerLineup: number): string | null {
	if (teamCount > MAX_TICKED_TEAMS) {
		return `At most ${MAX_TICKED_TEAMS.toLocaleString('en-US')} teams can be ticked (${teamCount} selected).`;
	}
	const count = lineupCount(teamCount, format.teamsPerRace);
	if (count > MAX_LINEUPS) {
		return `${teamCount} teams make ${count.toLocaleString('en-US')} lineups, over the ${MAX_LINEUPS.toLocaleString('en-US')} lineup limit.`;
	}
	const races = plannedRaceCount(teamCount, format, racesPerLineup);
	if (races > MAX_TOTAL_RACES) {
		return `${count.toLocaleString('en-US')} lineups at ${Math.floor(racesPerLineup).toLocaleString('en-US')} races each is ${races.toLocaleString('en-US')} races, over the ${MAX_TOTAL_RACES.toLocaleString('en-US')} race limit.`;
	}
	return null;
}

/** Why the current ticked teams cannot run, or null. */
export function runProblem(teamCount: number, format: TeamFormat, racesPerLineup: number): string | null {
	if (teamCount < format.teamsPerRace) {
		return `Tick at least ${format.teamsPerRace} teams (${teamCount} selected).`;
	}
	return tickLimitProblem(teamCount, format, racesPerLineup);
}

/** A team can race when it holds at least `runnersPerTeam` umas. Extra umas sit out. */
export function teamSizeProblem(runnerCount: number, runnersPerTeam: number): string | null {
	return runnerCount < runnersPerTeam
		? `Needs ${runnersPerTeam} umas, has ${runnerCount}.`
		: null;
}

/**
 * Seed-derived shuffle of 0..size-1. `out[slot]` is the gate of that slot.
 * The same seed and size always give the same permutation.
 */
export function gateShuffle(seed: number, size: number): number[] {
	const out = Array.from({ length: size }, (_, i) => i);
	let a = (seed >>> 0) + 0x6D2B79F5;
	const next = () => {
		a |= 0;
		a = (a + 0x6D2B79F5) | 0;
		let t = Math.imul(a ^ (a >>> 15), 1 | a);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
	for (let i = size - 1; i > 0; i--) {
		const j = Math.floor(next() * (i + 1));
		[out[i], out[j]] = [out[j], out[i]];
	}
	return out;
}

/** The gate of each slot when a shuffled field is rotated by `shift` gates. */
export function arrangementGates(base: readonly number[], shift: number, size: number): number[] {
	if (size <= 0) return [];
	const s = ((Math.trunc(shift) % size) + size) % size;
	return Array.from({ length: size }, (_, slot) => (base[slot] + s) % size);
}

/** Rotate a team list by `shift` places so teams take turns first. */
export function rotateTeams<T>(teams: readonly T[], shift: number): T[] {
	const n = teams.length;
	if (n === 0) return [];
	const s = ((Math.trunc(shift) % n) + n) % n;
	return Array.from({ length: n }, (_, i) => teams[(i + s) % n]);
}

function lineupShuffleSeed(seedBase: number, lineupIndex: number, shuffleIndex: number): number {
	let h = (seedBase ^ Math.imul(lineupIndex + 1, 0x9E3779B1) ^ Math.imul(shuffleIndex + 1, 0x85EBCA6B)) | 0;
	h = Math.imul(h ^ (h >>> 16), 0x45D9F3B);
	h = Math.imul(h ^ (h >>> 16), 0x45D9F3B);
	return (h ^ (h >>> 16)) | 0;
}

function rotationsFor(arrangements: number, fieldSize: number): number {
	return Math.max(1, Math.min(fieldSize, ROTATIONS_PER_SHUFFLE, Math.floor(arrangements / 3)));
}

export interface TeamArrangementPlan {
	/** Gate of each slot (slot = team order position * runnersPerTeam + runner). */
	gateOfSlot: number[];
	/** Sample indices within this lineup's races, round-robin split across arrangements. */
	samples: number[];
	/** Slot whose runner is sent as the player. */
	playerSlot: number;
	/** Gate rotation of this arrangement. */
	shift: number;
	/** Seed-derived shuffle this arrangement rotates. */
	shuffle: number;
}

export interface TeamLineupPlan {
	/** Ticked team indices in this lineup, ascending. */
	teams: number[];
	/** Team order for this lineup, rotated so teams take turns first. */
	order: number[];
	arrangements: TeamArrangementPlan[];
}

/**
 * Plan every lineup, its gate arrangements and its sample split. A lineup uses
 * up to `MAX_ARRANGEMENTS_PER_LINEUP` arrangements (or one per race when there
 * are fewer races). Each shuffle supplies a few rotations and a fresh
 * seed-derived shuffle starts for the next group, so a runner visits several
 * gates of one order and then a different order. Seeds go round-robin.
 */
export function planLeague(
	teamCount: number,
	racesPerLineup: number,
	format: TeamFormat,
	seedBase: number,
	arrangementLimit: number = MAX_ARRANGEMENTS_PER_LINEUP,
): TeamLineupPlan[] {
	const samples = Math.floor(racesPerLineup);
	if (!Number.isFinite(samples) || samples < 1) return [];
	const { runnersPerTeam: S, teamsPerRace: K } = clampTeamFormat(format);
	const fieldSize = K * S;
	const cap = Number.isFinite(arrangementLimit) && arrangementLimit >= 1
		? Math.floor(arrangementLimit)
		: MAX_ARRANGEMENTS_PER_LINEUP;
	return lineups(teamCount, K).map((teams, li) => {
		const order = rotateTeams(teams, li);
		const count = Math.min(cap, samples);
		const rotations = rotationsFor(count, fieldSize);
		const bases = new Map<number, number[]>();
		const baseFor = (shuffle: number): number[] => {
			let base = bases.get(shuffle);
			if (!base) {
				base = gateShuffle(lineupShuffleSeed(seedBase, li, shuffle), fieldSize);
				bases.set(shuffle, base);
			}
			return base;
		};
		const sampleLists: number[][] = Array.from({ length: count }, () => []);
		for (let s = 0; s < samples; s++) sampleLists[s % count].push(s);
		const arrangements: TeamArrangementPlan[] = sampleLists.map((list, a) => {
			const shuffle = Math.floor(a / rotations);
			const shift = a % rotations;
			return {
				shift,
				shuffle,
				gateOfSlot: arrangementGates(baseFor(shuffle), shift, fieldSize),
				samples: list,
				playerSlot: a % fieldSize,
			};
		});
		return { teams, order, arrangements };
	});
}

export interface LeagueSlot {
	/** Global team index. */
	team: number;
	/** Runner index within that team (0 to runnersPerTeam - 1). */
	runner: number;
}

/** The field slots of one lineup in team order, runners 0..S-1 per team. */
export function lineupSlots(teamOrder: readonly number[], runnersPerTeam: number): LeagueSlot[] {
	const slots: LeagueSlot[] = [];
	for (const team of teamOrder) {
		for (let runner = 0; runner < runnersPerTeam; runner++) slots.push({ team, runner });
	}
	return slots;
}

export interface LeagueTally {
	/** Ticked teams, n. */
	teamCount: number;
	runnersPerTeam: number;
	teamsPerRace: number;
	fieldSize: number;
	/** Counted races. */
	races: number;
	/** Races each team ran. */
	teamRaces: number[];
	/** Races whose winner was on each team. */
	teamWins: number[];
	/** Sum of each team's best-placed runner's 1-based place. */
	bestPlaceSum: number[];
	/** Sum of all runners' 1-based places. */
	placeSum: number[];
	/** ahead[x][y]: races where x's best runner placed ahead of y's. */
	ahead: number[][];
	/** met[x][y]: races where x and y both ran. */
	met: number[][];
	/** runners[team][runner]: that runner's places and activations across every lineup. */
	runners: RunnerTally[][];
}

export function newLeagueTally(
	teamCount: number,
	runnersPerTeam: number = DEFAULT_RUNNERS_PER_TEAM,
	teamsPerRace: number = DEFAULT_TEAMS_PER_RACE,
): LeagueTally {
	const n = Math.max(0, Math.floor(teamCount));
	const S = clampInt(runnersPerTeam, MIN_RUNNERS_PER_TEAM, MAX_RUNNERS_PER_TEAM, DEFAULT_RUNNERS_PER_TEAM);
	const K = clampInt(teamsPerRace, MIN_TEAMS_PER_RACE, MAX_TEAMS_PER_RACE, DEFAULT_TEAMS_PER_RACE);
	const fieldSize = S * K;
	const zeros = () => Array.from({ length: n }, () => 0);
	const grid = () => Array.from({ length: n }, () => zeros());
	return {
		teamCount: n,
		runnersPerTeam: S,
		teamsPerRace: K,
		fieldSize,
		races: 0,
		teamRaces: zeros(),
		teamWins: zeros(),
		bestPlaceSum: zeros(),
		placeSum: zeros(),
		ahead: grid(),
		met: grid(),
		runners: Array.from({ length: n }, () => Array.from({ length: S }, () => newRunnerTally(fieldSize))),
	};
}

/**
 * Count one race from its field record. `teamOfHorse[h]` and `runnerOfHorse[h]`
 * name the field runner at field index h. The race counts only when the field
 * holds K teams of S runners with distinct places, so every tally sees the same
 * races and every race has exactly one winner.
 */
export function addLeagueRace(
	tally: LeagueTally,
	field: readonly { finishOrder: number | null; skillActivations?: Record<string, number> }[] | null | undefined,
	teamOfHorse: readonly number[] | null | undefined,
	runnerOfHorse: readonly number[] | null | undefined,
): boolean {
	const { fieldSize, runnersPerTeam: S, teamsPerRace: K } = tally;
	if (!Array.isArray(field) || !Array.isArray(teamOfHorse) || !Array.isArray(runnerOfHorse)) return false;
	if (field.length !== fieldSize || teamOfHorse.length !== fieldSize || runnerOfHorse.length !== fieldSize) return false;
	const places: number[] = [];
	const seenPlaces = new Set<number>();
	for (let h = 0; h < fieldSize; h++) {
		const place = field[h]?.finishOrder;
		if (typeof place !== 'number' || !Number.isInteger(place) || place < 0 || place >= fieldSize || seenPlaces.has(place)) return false;
		seenPlaces.add(place);
		places.push(place + 1);
	}
	const byTeam = new Map<number, { h: number; runner: number }[]>();
	for (let h = 0; h < fieldSize; h++) {
		const team = teamOfHorse[h];
		const runner = runnerOfHorse[h];
		if (typeof team !== 'number' || !Number.isInteger(team) || team < 0 || team >= tally.teamCount) return false;
		if (typeof runner !== 'number' || !Number.isInteger(runner) || runner < 0 || runner >= S) return false;
		const list = byTeam.get(team);
		if (list) list.push({ h, runner }); else byTeam.set(team, [{ h, runner }]);
	}
	if (byTeam.size !== K) return false;
	for (const list of byTeam.values()) {
		if (list.length !== S) return false;
		const seen = new Set<number>();
		for (const { runner } of list) {
			if (seen.has(runner)) return false;
			seen.add(runner);
		}
	}

	const best = new Map<number, number>();
	const total = new Map<number, number>();
	for (const [team, list] of byTeam) {
		let low = Infinity;
		let sum = 0;
		for (const { h } of list) {
			const p = places[h];
			if (p < low) low = p;
			sum += p;
		}
		best.set(team, low);
		total.set(team, sum);
	}

	tally.races++;
	const teams = [...byTeam.keys()];
	for (const team of teams) {
		tally.teamRaces[team]++;
		tally.bestPlaceSum[team] += best.get(team)!;
		tally.placeSum[team] += total.get(team)!;
		if (best.get(team) === 1) tally.teamWins[team]++;
		for (const { h, runner } of byTeam.get(team)!) {
			addRunnerRace(tally.runners[team][runner], field[h].finishOrder, field[h].skillActivations);
		}
	}
	for (let i = 0; i < teams.length; i++) {
		for (let j = i + 1; j < teams.length; j++) {
			const x = teams[i];
			const y = teams[j];
			const bx = best.get(x)!;
			const by = best.get(y)!;
			tally.met[x][y]++;
			tally.met[y][x]++;
			if (bx < by) tally.ahead[x][y]++;
			else tally.ahead[y][x]++;
		}
	}
	return true;
}

/** Wilson score interval for a win rate. NaN when there are no races. */
export function wilson95(wins: number, races: number, z = 1.96): [number, number] {
	if (!(races > 0) || !Number.isFinite(wins) || !Number.isFinite(races)) return [NaN, NaN];
	const p = Math.max(0, Math.min(1, wins / races));
	const z2 = z * z;
	const denom = 1 + z2 / races;
	const center = (p + z2 / (2 * races)) / denom;
	const half = (z * Math.sqrt((p * (1 - p)) / races + z2 / (4 * races * races))) / denom;
	return [Math.max(0, center - half), Math.min(1, center + half)];
}

/** Green or red only when the 95% interval clears 50%; otherwise neutral. */
export function h2hOutcome(ahead: number, met: number): 'win' | 'loss' | null {
	const [lo, hi] = wilson95(ahead, met);
	if (!Number.isFinite(lo)) return null;
	if (lo > 0.5) return 'win';
	if (hi < 0.5) return 'loss';
	return null;
}

export interface TeamStanding {
	/** Index into the selected team list. */
	team: number;
	/** Position in the standings, 1 for the top team. */
	rank: number;
	races: number;
	wins: number;
	/** Race win rate (0 when the team has no counted race yet). */
	winRate: number;
	/** 95% Wilson interval for the win rate. NaN while the team has no races. */
	ci95: [number, number];
	/** Average 1-based place of the team's best runner (NaN with no races). */
	avgBestPlace: number;
	/** Average 1-based place of all runners (NaN with no races). */
	avgPlace: number;
}

export interface LeagueHeadToHead {
	met: number[][];
	ahead: number[][];
	/** share[x][y] = ahead[x][y] / met[x][y], NaN when they have not met or on the diagonal. */
	share: number[][];
}

export interface LeagueSummary {
	/** Counted races. */
	races: number;
	/** One row per team, sorted by win rate, then best-runner place, then team place. */
	standings: TeamStanding[];
	headToHead: LeagueHeadToHead;
	/** One cloned tally per team runner: runners[team][runner]. */
	runners: RunnerTally[][];
}

/** Turn a tally into ranked standings, head-to-head shares and runner tallies. Never mutates `tally`. */
export function summarizeLeague(tally: LeagueTally): LeagueSummary {
	const n = tally.teamCount;
	const S = tally.runnersPerTeam;
	const rows: TeamStanding[] = Array.from({ length: n }, (_, team) => {
		const races = tally.teamRaces[team] ?? 0;
		const wins = tally.teamWins[team] ?? 0;
		return {
			team,
			rank: 0,
			races,
			wins,
			winRate: races > 0 ? wins / races : 0,
			ci95: wilson95(wins, races),
			avgBestPlace: races > 0 ? tally.bestPlaceSum[team] / races : NaN,
			avgPlace: races > 0 ? tally.placeSum[team] / (S * races) : NaN,
		};
	});
	rows.sort((a, b) => {
		// A team with no counted race yet sits at the bottom while a run streams in.
		if ((a.races === 0) !== (b.races === 0)) return a.races === 0 ? 1 : -1;
		if (b.winRate !== a.winRate) return b.winRate - a.winRate;
		if (Number.isFinite(a.avgBestPlace) && Number.isFinite(b.avgBestPlace) && a.avgBestPlace !== b.avgBestPlace) return a.avgBestPlace - b.avgBestPlace;
		if (Number.isFinite(a.avgPlace) && Number.isFinite(b.avgPlace) && a.avgPlace !== b.avgPlace) return a.avgPlace - b.avgPlace;
		return a.team - b.team;
	});
	rows.forEach((row, i) => { row.rank = i + 1; });

	const grid = (fill: number) => Array.from({ length: n }, () => Array.from({ length: n }, () => fill));
	const met = grid(0);
	const ahead = grid(0);
	const share = grid(NaN);
	for (let x = 0; x < n; x++) {
		for (let y = 0; y < n; y++) {
			if (x === y) continue;
			met[x][y] = tally.met[x][y] ?? 0;
			ahead[x][y] = tally.ahead[x][y] ?? 0;
			share[x][y] = met[x][y] > 0 ? ahead[x][y] / met[x][y] : NaN;
		}
	}
	const runners = tally.runners.map((team) => team.map(cloneRunnerTally));
	return { races: tally.races, standings: rows, headToHead: { met, ahead, share }, runners };
}

/** What a finished Team run raced and its win rates, for the next run's change column. */
export interface TeamRunSetup {
	courseId: number | string;
	ground: number;
	weather: number;
	season: number;
	time: number;
	seed: number;
	runnersPerTeam: number;
	teamsPerRace: number;
	racesPerLineup: number;
	/** Ticked teams as they raced, in lineup order. */
	teams: { id: string; runners: unknown[] }[];
}

export interface TeamRunRecord extends TeamRunSetup {
	/** Win rate by team id. */
	winRate: Record<string, number>;
}

/** Inputs that affect Team results, without the seed or team names. */
export function teamResultsKey(setup: Omit<TeamRunSetup, 'seed'>): string {
	// Umas past the first runnersPerTeam sit out, so editing them leaves results current.
	return JSON.stringify([
		setup.courseId, setup.ground, setup.weather, setup.season, setup.time,
		setup.runnersPerTeam, setup.teamsPerRace, setup.racesPerLineup,
		setup.teams.map((t) => ({
			id: t.id,
			runners: t.runners.slice(0, setup.runnersPerTeam).map((u) => {
				const { forcedSkillPositions: _, ...rest } = u as typeof u & { forcedSkillPositions?: unknown };
				return rest;
			}),
		})),
	]);
}

function sameTeamRunSetup(a: TeamRunSetup, b: TeamRunSetup): boolean {
	return a.courseId === b.courseId
		&& a.ground === b.ground && a.weather === b.weather && a.season === b.season && a.time === b.time
		&& a.seed === b.seed
		&& a.runnersPerTeam === b.runnersPerTeam && a.teamsPerRace === b.teamsPerRace
		&& a.racesPerLineup === b.racesPerLineup
		&& a.teams.length === b.teams.length;
}

/**
 * Win rate change for each current team against the previous finished run, or
 * null when the runs are not comparable. Comparable means the same course,
 * conditions, seed, format and races per lineup, and the same ticked teams
 * except for at most one team that was edited or replaced.
 */
export function teamRunChanges(prev: TeamRunRecord | null | undefined, cur: TeamRunRecord): Record<string, number> | null {
	if (!prev || !sameTeamRunSetup(prev, cur)) return null;
	const prevTeams = prev.teams;
	const curTeams = cur.teams;
	const prevById = new Map(prevTeams.map((t) => [t.id, t]));
	const curIds = new Set(curTeams.map((t) => t.id));
	const removed = prevTeams.filter((t) => !curIds.has(t.id));
	let added = 0;
	let removedWinRate: number | null = null;
	let edited = 0;
	for (const c of curTeams) {
		const p = prevById.get(c.id);
		if (!p) {
			added++;
			continue;
		}
		if (JSON.stringify(p.runners) !== JSON.stringify(c.runners)) edited++;
	}
	if (removed.length !== added) return null;
	// One edited team, or one team replaced by another. Two changes are not comparable.
	if (edited + added > 1) return null;
	if (added === 1) {
		const rate = prev.winRate[removed[0].id];
		if (!Number.isFinite(rate)) return null;
		removedWinRate = rate;
	}
	const out: Record<string, number> = {};
	for (const c of curTeams) {
		const prevRate = prevById.has(c.id) ? prev.winRate[c.id] : removedWinRate;
		const curRate = cur.winRate[c.id];
		if (!Number.isFinite(prevRate) || !Number.isFinite(curRate)) return null;
		out[c.id] = curRate - (prevRate as number);
	}
	return out;
}

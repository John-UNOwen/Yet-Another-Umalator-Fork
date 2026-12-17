/**
 * Team league: the round-robin maths, kept pure so the UI, the runner and the
 * tests share one definition of the matchups and the numbers.
 *
 * A league of n selected teams (3 to 12) races every combination of 3 teams,
 * C(n, 3) lineups. A lineup races `samplesPerLineup` 3v3v3 races. Each sample
 * puts one of the three teams in the tested-uma slot (team-layout slot 0) and
 * the other two teams in the rest of the field. The samples split as evenly as
 * possible between the three teams, and the two rivals rotate with the tested
 * slot, so every team holds each of the three local places about equally often.
 *
 * Every runner's place comes from the race's field record, the tested runner
 * included, so the tested-uma slot cannot flatter the team that holds it. Each
 * team races C(n - 1, 2) lineups with the same number of samples, which makes
 * the overall win rate a fair ranking.
 *
 * Licensed under GPL-3.0-or-later
 */

/** Runners on a league team. */
export const LEAGUE_TEAM_SIZE = 3;
/** Teams in one race (3v3v3). */
export const LEAGUE_TEAMS_PER_RACE = 3;
export const LEAGUE_MIN_TEAMS = LEAGUE_TEAMS_PER_RACE;
/** Every 3-team combination is a lineup: 12 teams make C(12, 3) = 220 lineups. */
export const LEAGUE_MAX_TEAMS = 12;
export const LEAGUE_SAMPLES_MIN = 1;
export const LEAGUE_SAMPLES_DEFAULT = 100;
export const LEAGUE_SAMPLES_MAX = 10000;
/** A team wins one race in three when all three are equal. */
export const LEAGUE_CHANCE_WIN_RATE = 1 / LEAGUE_TEAMS_PER_RACE;

/** Number of 3-team lineups from n teams (0 when n is below 3). */
export function lineupCount(teamCount: number): number {
	if (!Number.isInteger(teamCount) || teamCount < LEAGUE_TEAMS_PER_RACE) return 0;
	return (teamCount * (teamCount - 1) * (teamCount - 2)) / 6;
}

/** All 3-team combinations of 0..teamCount-1, indices ascending, lexicographic order. */
export function lineups(teamCount: number): [number, number, number][] {
	const out: [number, number, number][] = [];
	if (!Number.isInteger(teamCount) || teamCount < LEAGUE_TEAMS_PER_RACE) return out;
	for (let a = 0; a < teamCount; a++) {
		for (let b = a + 1; b < teamCount; b++) {
			for (let c = b + 1; c < teamCount; c++) out.push([a, b, c]);
		}
	}
	return out;
}

/** Clamp typed samples-per-lineup into the accepted range, as a whole number. */
export function clampSamplesPerLineup(value: number): number {
	if (!Number.isFinite(value)) return LEAGUE_SAMPLES_DEFAULT;
	return Math.max(LEAGUE_SAMPLES_MIN, Math.min(LEAGUE_SAMPLES_MAX, Math.round(value)));
}

/** Races a league of n teams at the given samples per lineup will run. */
export function leagueRaceCount(teamCount: number, samplesPerLineup: number): number {
	const samples = Math.floor(samplesPerLineup);
	if (!Number.isFinite(samples) || samples < 1) return 0;
	return lineupCount(teamCount) * samples;
}

export interface LeagueLineupPlan {
	/** Team indices into the selected team list, ascending. */
	teams: [number, number, number];
	/** Samples each team in `teams` holds the tested-uma slot, in the same order. */
	counts: [number, number, number];
	/** testedPositions[s] is the position in `teams` holding the tested-uma slot for sample s. */
	testedPositions: number[];
	/** orders[p] is the local team order [tested, Rival A, Rival B] for tested position p. */
	orders: [[number, number, number], [number, number, number], [number, number, number]];
}

/**
 * The local team order of one race: the tested team first, then its two
 * rivals in cyclic lineup order. Field order sets the gates the field runners
 * draw, so rotating it with the tested slot keeps the teams symmetric.
 */
export function lineupTeamOrder(lineup: readonly [number, number, number], testedPosition: number): [number, number, number] {
	const p = ((Math.trunc(testedPosition) % LEAGUE_TEAMS_PER_RACE) + LEAGUE_TEAMS_PER_RACE) % LEAGUE_TEAMS_PER_RACE;
	return [lineup[p], lineup[(p + 1) % LEAGUE_TEAMS_PER_RACE], lineup[(p + 2) % LEAGUE_TEAMS_PER_RACE]];
}

/**
 * Plan every lineup and its sample split. The leftover samples (samples % 3)
 * rotate with the lineup's index sum: with cyclic local orders, a team at
 * lineup position i has local counts (c_i, c_{i-1}, c_{i+1}) for the tested,
 * Rival A and Rival B places, so this one rotation balances all three local
 * places over the combinations (within one sample for every team count).
 */
export function planLeague(teamCount: number, samplesPerLineup: number): LeagueLineupPlan[] {
	const combinations = lineups(teamCount);
	const samples = Math.floor(samplesPerLineup);
	if (!Number.isFinite(samples) || samples < 1 || combinations.length === 0) return [];
	const base = Math.floor(samples / LEAGUE_TEAMS_PER_RACE);
	const extra = samples % LEAGUE_TEAMS_PER_RACE;
	return combinations.map((teams) => {
		const special = (LEAGUE_TEAMS_PER_RACE - ((teams[0] + teams[1] + teams[2]) % LEAGUE_TEAMS_PER_RACE)) % LEAGUE_TEAMS_PER_RACE;
		const counts: [number, number, number] = [base, base, base];
		if (extra === 1) counts[special]++;
		else if (extra === 2) {
			for (let p = 0; p < LEAGUE_TEAMS_PER_RACE; p++) if (p !== special) counts[p]++;
		}
		const testedPositions: number[] = [];
		for (let p = 0; p < LEAGUE_TEAMS_PER_RACE; p++) {
			for (let k = 0; k < counts[p]; k++) testedPositions.push(p);
		}
		const orders = [0, 1, 2].map((p) => lineupTeamOrder(teams, p)) as LeagueLineupPlan['orders'];
		return { teams, counts, testedPositions, orders };
	});
}

export interface LeagueSlot {
	/** Global team index. */
	team: number;
	/** Runner index within that team (0-2). */
	runner: number;
}

/**
 * The 9 slots of one lineup race in team-layout order: slot 0 is the tested
 * runner (runner 0 of the tested team), slots 1-2 its teammates, slots 3-5
 * Rival A and slots 6-8 Rival B. `teamOrder` comes from lineupTeamOrder.
 */
export function lineupSlots(teamOrder: readonly [number, number, number]): LeagueSlot[] {
	const slots: LeagueSlot[] = [];
	for (const team of teamOrder) {
		for (let runner = 0; runner < LEAGUE_TEAM_SIZE; runner++) slots.push({ team, runner });
	}
	return slots;
}

/**
 * The global team of each horse in a team-layout field record. `slotOf[h]` is
 * the slot of horse h (0 = the tested uma, i + 1 = field runner i) and
 * `teamOfSlot[s]` is the team of slot s. Null when the mapping is not a full
 * 9-runner field.
 */
export function teamOfHorseFromSlots(slotOf: readonly number[], teamOfSlot: readonly number[]): number[] | null {
	const size = LEAGUE_TEAM_SIZE * LEAGUE_TEAMS_PER_RACE;
	if (!Array.isArray(slotOf) || !Array.isArray(teamOfSlot) || slotOf.length !== size || teamOfSlot.length !== size) return null;
	const out: number[] = [];
	for (const slot of slotOf) {
		if (typeof slot !== 'number' || !Number.isInteger(slot) || slot < 0 || slot >= teamOfSlot.length) return null;
		const team = teamOfSlot[slot];
		if (typeof team !== 'number' || !Number.isInteger(team) || team < 0) return null;
		out.push(team);
	}
	return out;
}

export interface LeagueTally {
	/** Selected teams, n. */
	teamCount: number;
	/** Counted races (a valid 9-runner field record for each). */
	races: number;
	/** Races each team ran. */
	teamRaces: number[];
	/** Races whose winner was on each team. */
	teamWins: number[];
	/** Sum of each team's best-placed runner's 1-based place. */
	bestPlaceSum: number[];
	/** Sum of all 3 runners' 1-based places. */
	placeSum: number[];
	/** ahead[x][y]: races where x's best runner placed ahead of y's. */
	ahead: number[][];
	/** met[x][y]: races where x and y both ran. */
	met: number[][];
}

export function newLeagueTally(teamCount: number): LeagueTally {
	const n = Math.max(0, Math.floor(teamCount));
	const zeros = () => Array.from({ length: n }, () => 0);
	const grid = () => Array.from({ length: n }, () => zeros());
	return {
		teamCount: n,
		races: 0,
		teamRaces: zeros(),
		teamWins: zeros(),
		bestPlaceSum: zeros(),
		placeSum: zeros(),
		ahead: grid(),
		met: grid(),
	};
}

/**
 * Count one race from its field record. `teamOfHorse[h]` is the team index of
 * the runner at field index h and must list 3 teams of 3. The race counts only
 * when all nine finishes are present, distinct and split as expected, so every
 * tally sees the same races and every race has exactly one winner.
 */
export function addLeagueRace(
	tally: LeagueTally,
	field: readonly { finishOrder: number | null }[] | null | undefined,
	teamOfHorse: readonly number[] | null | undefined,
): boolean {
	const size = LEAGUE_TEAM_SIZE * LEAGUE_TEAMS_PER_RACE;
	if (!Array.isArray(field) || !Array.isArray(teamOfHorse) || field.length !== size || teamOfHorse.length !== size) return false;
	// 1-based places in field (horse) order: a permutation of 1..9.
	const places: number[] = [];
	const seenPlaces = new Set<number>();
	for (let h = 0; h < size; h++) {
		const place = field[h]?.finishOrder;
		if (typeof place !== 'number' || !Number.isInteger(place) || place < 0 || place >= size || seenPlaces.has(place)) return false;
		seenPlaces.add(place);
		places.push(place + 1);
	}
	const byTeam = new Map<number, number[]>();
	for (let h = 0; h < size; h++) {
		const team = teamOfHorse[h];
		if (typeof team !== 'number' || !Number.isInteger(team) || team < 0 || team >= tally.teamCount) return false;
		const list = byTeam.get(team);
		if (list) list.push(h);
		else byTeam.set(team, [h]);
	}
	if (byTeam.size !== LEAGUE_TEAMS_PER_RACE) return false;
	for (const list of byTeam.values()) if (list.length !== LEAGUE_TEAM_SIZE) return false;

	const best = new Map<number, number>();
	const total = new Map<number, number>();
	for (const [team, list] of byTeam) {
		let low = Infinity;
		let sum = 0;
		for (const h of list) {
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
	}
	for (let i = 0; i < teams.length; i++) {
		for (let j = i + 1; j < teams.length; j++) {
			const x = teams[i];
			const y = teams[j];
			const bx = best.get(x)!;
			const by = best.get(y)!;
			tally.met[x][y]++;
			tally.met[y][x]++;
			// Distinct places make every pair's best runners strictly ordered.
			if (bx < by) tally.ahead[x][y]++;
			else tally.ahead[y][x]++;
		}
	}
	return true;
}

/** Wilson score 95% interval for a win rate (z = 1.96). NaN when no races. */
export function wilson95(wins: number, races: number, z = 1.96): [number, number] {
	if (!(races > 0) || !Number.isFinite(wins) || !Number.isFinite(races)) return [NaN, NaN];
	const p = Math.max(0, Math.min(1, wins / races));
	const z2 = z * z;
	const denom = 1 + z2 / races;
	const center = (p + z2 / (2 * races)) / denom;
	const half = (z * Math.sqrt((p * (1 - p)) / races + z2 / (4 * races * races))) / denom;
	return [Math.max(0, center - half), Math.min(1, center + half)];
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
	/** Average 1-based place of all 3 runners (NaN with no races). */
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
}

/** Turn a tally into ranked standings and head-to-head shares. Never mutates `tally`. */
export function summarizeLeague(tally: LeagueTally): LeagueSummary {
	const n = tally.teamCount;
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
			avgPlace: races > 0 ? tally.placeSum[team] / (LEAGUE_TEAM_SIZE * races) : NaN,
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
	return { races: tally.races, standings: rows, headToHead: { met, ahead, share } };
}

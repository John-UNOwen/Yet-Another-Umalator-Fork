/**
 * Team mode: format limits, lineups and plans for any team size and teams per
 * race, seed-derived gate shuffles, tallies, saved teams and migration, the
 * last-run comparison and the job builder. Real races run in
 * league.acceptance.test.ts.
 *
 * Run via: npm run test:league
 */
// HorseDefTypes' Record defaults read this esbuild-time constant (see adapter.test.ts).
(globalThis as any).CC_GLOBAL = true;

import test from 'tape';
import mobPresets from './engines/globalsim/mob-presets.json';
import { mobRunnerToUma } from './team-presets';
import { defaultUmaState } from './uma-state';
import type { UmaState } from './uma-state';
import {
	MIN_RUNNERS_PER_TEAM, MAX_RUNNERS_PER_TEAM, MIN_TEAMS_PER_RACE, MAX_TEAMS_PER_RACE,
	MAX_TICKED_TEAMS, MAX_LINEUPS, MAX_TOTAL_RACES, RACES_PER_LINEUP_DEFAULT, RACES_PER_LINEUP_MAX,
	DEFAULT_TEAM_FORMAT, clampTeamFormat, setRunnersPerTeam, setTeamsPerRace, clampRacesPerLineup,
	chanceWinRate, lineupCount, lineups, plannedRaceCount, tickLimitProblem, runProblem, teamSizeProblem,
	gateShuffle, arrangementGates, rotateTeams, planLeague, lineupSlots, newLeagueTally, addLeagueRace,
	wilson95, summarizeLeague, teamRunChanges, teamResultsKey, LeagueTally, MAX_ARRANGEMENTS_PER_LINEUP,
} from './engines/globalsim/league';
import {
	LEAGUE_STORAGE_KEY, parseLeagueTeamData, parseLeagueTeams, loadLeagueTeams, saveLeagueTeams,
	makeLeagueTeam, padTeamTo, leagueRivalsFromField, leagueRivalNames, leagueTeamNamesFor,
	mergeSharedTeams, leagueTeamsFromTaggedField, leagueTeamsFromField, migrateCompareTeamLayout,
	leagueTeamData, tickedInOrder, restoreImportTicks, teamEligible, planTeamsFromField, leagueFieldTeamNames,
} from './league-teams';
import { buildLeagueRunPlan } from './engines/globalsim/league-run';
import type { LeagueTeam } from './league-teams';
import { newFieldTally, newRunnerTally, addFieldRecord, runnerAvgPlace } from './engines/globalsim/field-stats';

// ── format and limits ────────────────────────────────────────────────────────

test('format: defaults, clamping and the notice when the other value moves', (t) => {
	t.deepEqual(DEFAULT_TEAM_FORMAT, { runnersPerTeam: 3, teamsPerRace: 3 });
	t.deepEqual(clampTeamFormat({}), { runnersPerTeam: 3, teamsPerRace: 3 });
	t.deepEqual(clampTeamFormat({ runnersPerTeam: 9, teamsPerRace: 9 }), { runnersPerTeam: 9, teamsPerRace: 2 }, '18 racers cap');
	t.deepEqual(clampTeamFormat({ runnersPerTeam: 0, teamsPerRace: 1 }), { runnersPerTeam: 1, teamsPerRace: 2 }, 'range floors');
	t.deepEqual(clampTeamFormat({ runnersPerTeam: 20, teamsPerRace: 30 }), { runnersPerTeam: 9, teamsPerRace: 2 }, 'range caps');
	t.equal(MIN_RUNNERS_PER_TEAM, 1);
	t.equal(MAX_RUNNERS_PER_TEAM, 9);
	t.equal(MIN_TEAMS_PER_RACE, 2);
	t.equal(MAX_TEAMS_PER_RACE, 18);

	const grow = setRunnersPerTeam({ runnersPerTeam: 3, teamsPerRace: 6 }, 4);
	t.deepEqual(grow.format, { runnersPerTeam: 4, teamsPerRace: 4 }, '6 teams of 4 would be 24 racers');
	t.match(grow.notice, /Teams per race lowered to 4/, 'the lowered team count is said');
	const fine = setRunnersPerTeam({ runnersPerTeam: 3, teamsPerRace: 4 }, 3);
	t.equal(fine.notice, null, 'no notice when nothing else moved');
	const shrink = setTeamsPerRace({ runnersPerTeam: 3, teamsPerRace: 3 }, 7);
	t.deepEqual(shrink.format, { runnersPerTeam: 2, teamsPerRace: 7 }, '3 umas per team would be 21 racers');
	t.match(shrink.notice, /Umas per team lowered to 2/, 'the lowered runner count is said');
	const maxS = setRunnersPerTeam({ runnersPerTeam: 3, teamsPerRace: 3 }, 9);
	t.deepEqual(maxS.format, { runnersPerTeam: 9, teamsPerRace: 2 });
	const maxK = setTeamsPerRace({ runnersPerTeam: 3, teamsPerRace: 3 }, 18);
	t.deepEqual(maxK.format, { runnersPerTeam: 1, teamsPerRace: 18 });

	t.equal(clampRacesPerLineup(Number.NaN), RACES_PER_LINEUP_DEFAULT);
	t.equal(clampRacesPerLineup(0), 1);
	t.equal(clampRacesPerLineup(100.6), 101);
	t.equal(clampRacesPerLineup(RACES_PER_LINEUP_MAX + 1), RACES_PER_LINEUP_MAX);
	t.end();
});

test('lineupCount and lineups for any S and K', (t) => {
	t.equal(lineupCount(2, 2), 1);
	t.equal(lineupCount(2, 3), 0, 'fewer teams than a race has no lineup');
	t.equal(lineupCount(4, 2), 6);
	t.equal(lineupCount(4, 3), 4);
	t.equal(lineupCount(6, 4), 15);
	t.equal(lineupCount(18, 2), 153);
	t.equal(lineupCount(18, 9), 48620);
	t.equal(lineupCount(3, 2.5), 0, 'a fractional K has no lineups');
	t.deepEqual(lineups(4, 2), [[0, 1], [0, 2], [0, 3], [1, 2], [1, 3], [2, 3]]);
	t.deepEqual(lineups(4, 3), [[0, 1, 2], [0, 1, 3], [0, 2, 3], [1, 2, 3]]);
	t.deepEqual(lineups(2, 3), []);
	t.deepEqual(lineups(3, 3), [[0, 1, 2]]);
	const all = lineups(5, 2);
	t.equal(all.length, 10);
	t.ok(all.every((l) => l[0] < l[1] && l[1] < 5));
	t.equal(new Set(all.map((l) => l.join(','))).size, 10);
	t.equal(chanceWinRate(3), 1 / 3);
	t.equal(chanceWinRate(6), 1 / 6);
	t.equal(plannedRaceCount(4, { runnersPerTeam: 3, teamsPerRace: 3 }, 500), 2000);
	t.equal(plannedRaceCount(4, { runnersPerTeam: 3, teamsPerRace: 3 }, 0), 0);
	t.end();
});

test('limits: ticked teams, lineups and total races', (t) => {
	t.equal(MAX_TICKED_TEAMS, 18);
	t.equal(MAX_LINEUPS, 1000);
	t.equal(MAX_TOTAL_RACES, 2_200_000);
	t.match(tickLimitProblem(19, { runnersPerTeam: 1, teamsPerRace: 2 }, 1), /At most 18 teams/, '19 ticked');
	t.equal(tickLimitProblem(18, { runnersPerTeam: 3, teamsPerRace: 3 }, 500), null, '18 teams of 3 is 816 lineups');
	t.match(tickLimitProblem(18, { runnersPerTeam: 3, teamsPerRace: 4 }, 500), /over the 1,000 lineup limit/, '3060 lineups');
	t.equal(tickLimitProblem(12, { runnersPerTeam: 3, teamsPerRace: 3 }, 10000), null, '220 lineups at 10,000 is the maximum');
	t.match(tickLimitProblem(13, { runnersPerTeam: 3, teamsPerRace: 3 }, 10000), /over the 2,200,000 race limit/, '286 lineups at 10,000');
	t.match(runProblem(2, { runnersPerTeam: 3, teamsPerRace: 3 }, 500), /Tick at least 3 teams/, 'too few ticked');
	t.equal(runProblem(3, { runnersPerTeam: 3, teamsPerRace: 3 }, 500), null);
	t.match(teamSizeProblem(2, 3), /Needs 3 umas, has 2/);
	t.equal(teamSizeProblem(3, 3), null);
	t.equal(teamSizeProblem(4, 3), null, 'extra umas sit out');
	t.equal(teamSizeProblem(1, 1), null);
	t.end();
});

// ── gate shuffle and plan ────────────────────────────────────────────────────

test('gateShuffle: seed-derived, deterministic, a full permutation', (t) => {
	for (const size of [2, 3, 4, 9, 12, 18]) {
		const a = gateShuffle(12345, size);
		const b = gateShuffle(12345, size);
		t.deepEqual(a, b, `size ${size} repeats for one seed`);
		t.deepEqual([...a].sort((x, y) => x - y), Array.from({ length: size }, (_, i) => i), `size ${size} is a permutation`);
	}
	t.notDeepEqual(gateShuffle(1, 9), gateShuffle(2, 9), 'different seeds shuffle differently');
	t.deepEqual(arrangementGates([0, 1, 2, 3], 1, 4), [1, 2, 3, 0]);
	t.deepEqual(arrangementGates([2, 0, 3, 1], 3, 4), [1, 3, 2, 0]);
	t.deepEqual(arrangementGates([2, 0, 3, 1], 5, 4), [3, 1, 0, 2], 'shift wraps');
	const base = gateShuffle(88, 9);
	const gates = Array.from({ length: 9 }, (_, shift) => arrangementGates(base, shift, 9));
	for (let slot = 0; slot < 9; slot++) {
		t.deepEqual(gates.map((g) => g[slot]).sort((x, y) => x - y), [0, 1, 2, 3, 4, 5, 6, 7, 8], `slot ${slot} visits every gate once`);
	}
	t.end();
});

test('rotateTeams and lineupSlots keep the order a rotation', (t) => {
	t.deepEqual(rotateTeams([0, 1, 2, 3], 0), [0, 1, 2, 3]);
	t.deepEqual(rotateTeams([0, 1, 2, 3], 1), [1, 2, 3, 0]);
	t.deepEqual(rotateTeams([0, 1, 2, 3], 5), [1, 2, 3, 0], 'shift wraps');
	t.deepEqual(rotateTeams([], 2), []);
	const slots = lineupSlots([4, 2, 0], 2);
	t.deepEqual(slots, [
		{ team: 4, runner: 0 }, { team: 4, runner: 1 },
		{ team: 2, runner: 0 }, { team: 2, runner: 1 },
		{ team: 0, runner: 0 }, { team: 0, runner: 1 },
	]);
	t.end();
});

test('planLeague: lineups, independent shuffles, rotations and seed splits for any S and K', (t) => {
	const cases: { format: { runnersPerTeam: number; teamsPerRace: number }; teamCount: number; races: number }[] = [
		{ format: { runnersPerTeam: 3, teamsPerRace: 3 }, teamCount: 4, races: 9 },
		{ format: { runnersPerTeam: 2, teamsPerRace: 9 }, teamCount: 9, races: 9 },
		{ format: { runnersPerTeam: 9, teamsPerRace: 2 }, teamCount: 3, races: 20 },
		{ format: { runnersPerTeam: 1, teamsPerRace: 18 }, teamCount: 18, races: 18 },
		{ format: { runnersPerTeam: 5, teamsPerRace: 3 }, teamCount: 5, races: 7 },
		{ format: { runnersPerTeam: 3, teamsPerRace: 3 }, teamCount: 3, races: 500 },
	];
	for (const { format, teamCount, races } of cases) {
		const plans = planLeague(teamCount, races, format, 20261217);
		const K = format.teamsPerRace;
		const S = format.runnersPerTeam;
		const fieldSize = S * K;
		t.equal(plans.length, lineupCount(teamCount, K), `${S}x${K} lineups`);
		const seenSamples = new Set<number>();
		let seedTotal = 0;
		for (let li = 0; li < plans.length; li++) {
			const plan = plans[li];
			t.equal(plan.teams.length, K, 'K teams in the lineup');
			t.deepEqual([...plan.teams].sort((a, b) => a - b), plan.teams, 'team indices ascend');
			t.deepEqual(plan.order, rotateTeams(plan.teams, li), 'team order rotates by lineup');
			const expected = Math.min(MAX_ARRANGEMENTS_PER_LINEUP, races);
			t.equal(plan.arrangements.length, expected, `${S}x${K} arrangement count`);
			const all = [];
			const groupBases = new Map<number, number[]>();
			const groups = new Map<number, number[]>();
			for (let a = 0; a < plan.arrangements.length; a++) {
				const arr = plan.arrangements[a];
				t.ok(arr.shift >= 0 && arr.shift < fieldSize, 'shift is a rotation within the shuffle');
				t.equal(arr.gateOfSlot.length, fieldSize, 'one gate per slot');
				t.deepEqual([...arr.gateOfSlot].sort((x, y) => x - y), Array.from({ length: fieldSize }, (_, i) => i), 'a permutation');
				t.equal(arr.playerSlot, a % fieldSize, 'player slot rotates');
				all.push(...arr.samples);
				seedTotal += arr.samples.length;
				t.ok(arr.samples.every((s) => s >= 0 && s < races), 'sample indices in range');
				const group = groups.get(arr.shuffle) ?? [];
				group.push(a);
				groups.set(arr.shuffle, group);
				const base = arrangementGates(arr.gateOfSlot, -arr.shift, fieldSize);
				const expectedBase = groupBases.get(arr.shuffle);
				if (expectedBase) t.deepEqual(base, expectedBase, 'rotations share one shuffle');
				else groupBases.set(arr.shuffle, base);
			}
			t.deepEqual(all.sort((x, y) => x - y), Array.from({ length: races }, (_, i) => i), 'every sample covered once');
			for (let s = 0; s < races; s++) seenSamples.add(s);
			if (races % expected === 0) {
				const counts = plan.arrangements.map((x) => x.samples.length);
				t.equal(Math.max(...counts) - Math.min(...counts), 0, 'seeds split evenly');
			}
			// A shuffle never gives the same slot the same gate twice inside one rotation group.
			for (const [shuffle, indices] of groups) {
				for (let slot = 0; slot < fieldSize; slot++) {
					const gates = indices.map((a) => plan.arrangements[a].gateOfSlot[slot]);
					t.equal(new Set(gates).size, gates.length, `shuffle ${shuffle} slot ${slot} rotates to fresh gates`);
				}
			}
			// The 500-race default uses many shuffles instead of one. Small cases use several too.
			if (races >= 9 && fieldSize >= 2) {
				t.ok(groups.size >= 2, 'more than one seed-derived shuffle');
			}
			if (expected === MAX_ARRANGEMENTS_PER_LINEUP && races > expected) {
				t.ok(groups.size >= Math.ceil(expected / 3), 'every rotation group starts a fresh shuffle');
			}
		}
		t.equal(seedTotal, plans.length * races, 'every lineup gets its races');
		t.equal(seenSamples.size, races, 'sample indices are per lineup');
	}
	const five = planLeague(4, 500, { runnersPerTeam: 2, teamsPerRace: 2 }, 99, 5);
	t.equal(five[0].arrangements.length, 5, 'arrangement cap is honored');
	t.deepEqual(five[0].arrangements.map((a) => a.shuffle), [0, 1, 2, 3, 4], 'a small cap gets one independent shuffle per arrangement');
	const nine = planLeague(4, 500, { runnersPerTeam: 2, teamsPerRace: 2 }, 99, 9);
	t.equal(new Set(nine[0].arrangements.map((a) => a.shuffle)).size, 3, 'nine arrangements use three shuffles with three rotations each');
	t.deepEqual(planLeague(2, 10, { runnersPerTeam: 3, teamsPerRace: 3 }, 5), [], 'no lineups with too few teams');
	t.deepEqual(planLeague(3, 0, { runnersPerTeam: 3, teamsPerRace: 3 }, 5), [], 'no races or less');
	const same = planLeague(4, 5, { runnersPerTeam: 2, teamsPerRace: 2 }, 99);
	t.deepEqual(planLeague(4, 5, { runnersPerTeam: 2, teamsPerRace: 2 }, 99), same, 'same seed gives the same plan');
	t.notDeepEqual(planLeague(4, 5, { runnersPerTeam: 2, teamsPerRace: 2 }, 100), same, 'another seed shuffles differently');
	t.end();
});

// ── tallies, standings and confidence intervals ──────────────────────────────

const uma = (over: Partial<UmaState> = {}): UmaState => ({ ...defaultUmaState, ...over });
const fieldOf = (orders: number[], activations?: Record<string, number>[]) =>
	orders.map((finishOrder, i) => ({ finishOrder, ...(activations ? { skillActivations: activations[i] } : {}) }));

test('runner tallies take the real field size', (t) => {
	for (const size of [2, 4, 9, 12, 18]) {
		const runner = newRunnerTally(size);
		t.equal(runner.placing.length, size, `runner places ${size}`);
		const field = newFieldTally(3, size);
		t.equal(field.runners.length, size, `field has ${size} runners`);
		t.ok(field.runners.every((r) => r.placing.length === size), 'every field runner has the field places');
	}
	const field = newFieldTally(2, 18);
	const rec: any = { field: Array.from({ length: 18 }, (_, i) => ({ finishOrder: 17 - i, skillActivations: i === 0 ? { a: 2 } : {} })) };
	t.ok(addFieldRecord(field, rec, Array.from({ length: 18 }, (_, i) => i), Array.from({ length: 18 }, (_, i) => i % 2)), '18-runner field counted');
	t.equal(field.races, 1);
	t.equal(field.teamWins[1], 1, 'team 1 won');
	t.equal(field.runners[0].placing[17], 1, 'runner 0 finished last');
	t.equal(field.runners[0].activated.a, 1, 'activation counted');
	const nine: any = { field: Array.from({ length: 9 }, (_, i) => ({ finishOrder: i })) };
	t.notOk(addFieldRecord(field, nine, Array.from({ length: 9 }, (_, i) => i), Array.from({ length: 9 }, (_, i) => i % 2)), 'a 9-runner record does not fit an 18-runner tally');
	const runner = newRunnerTally(4);
	runner.races = 2; runner.placing = [1, 1, 0, 0];
	t.equal(runnerAvgPlace(runner), 1.5);
	t.equal(Number.isNaN(runnerAvgPlace(newRunnerTally(4))), true, 'no races has no average');
	t.end();
});

test('addLeagueRace counts wins, best/all places, runner tallies and head-to-head for any S and K', (t) => {
	const tally = newLeagueTally(3, 2, 2);
	t.equal(tally.fieldSize, 4);
	t.equal(tally.runners.length, 3);
	t.equal(tally.runners[0].length, 2);
	t.ok(tally.runners[0][0].placing.length === 4, 'runner places span the whole field');
	// K=2, S=2: team 0 runners 0 and 1, team 1 runners 0 and 1.
	t.ok(addLeagueRace(tally, fieldOf([0, 1, 2, 3], [{ a: 1 }, {}, {}, { b: 2 }]), [0, 0, 1, 1], [0, 1, 0, 1]), 'race 1');
	t.ok(addLeagueRace(tally, fieldOf([3, 2, 1, 0]), [2, 2, 1, 1], [0, 1, 0, 1]), 'race 2: teams 2 and 1');
	t.equal(tally.races, 2);
	t.deepEqual(tally.teamRaces, [1, 2, 1]);
	t.deepEqual(tally.teamWins, [1, 1, 0], 'team 0 won race 1, team 1 won race 2');
	t.deepEqual(tally.bestPlaceSum, [1, 4, 3], 'team 1 placed 3rd in race 1 and 1st in race 2');
	t.deepEqual(tally.placeSum, [3, 10, 7], 'all-runner places');
	t.deepEqual(tally.met[0], [0, 1, 0]);
	t.deepEqual(tally.met[1], [1, 0, 1]);
	t.deepEqual(tally.ahead[0], [0, 1, 0]);
	t.deepEqual(tally.ahead[1], [0, 0, 1]);
	t.equal(tally.runners[0][0].races, 1);
	t.equal(tally.runners[0][0].placing[0], 1);
	t.equal(tally.runners[1][1].races, 2);
	t.equal(tally.runners[1][1].placing[0], 1, 'team 1 runner 1 won race 2');
	t.equal(tally.runners[2][1].races, 1);
	t.equal(tally.runners[2][1].placing[0], 0, 'team 2 runner 1 did not win');
	t.equal(tally.runners[0][0].activated.a, 1);
	t.equal(tally.runners[1][1].activated.b, 1, 'the fourth horse is team 1 runner 1');

	const summary = summarizeLeague(tally);
	t.deepEqual(summary.standings.map((r) => r.team), [0, 1, 2], 'winners first, then the loss');
	t.deepEqual(summary.standings.map((r) => r.races), [1, 2, 1]);
	t.deepEqual(summary.standings.map((r) => r.avgPlace), [1.5, 2.5, 3.5], 'average of all S runners');
	t.deepEqual(summary.standings[1].avgBestPlace, 2);
	t.deepEqual(summary.standings[0].ci95, wilson95(1, 1));
	t.equal(JSON.stringify(summary.runners[0][0]), JSON.stringify(tally.runners[0][0]), 'runner tallies come out');
	// Changing the returned runner tally must not change the source tally.
	summary.runners[0][0].placing[0] = 99;
	t.equal(tally.runners[0][0].placing[0], 1, 'summary clones runner tallies');
	t.end();
});

test('addLeagueRace reads places from horse order and rejects an incomplete field record', (t) => {
	const tally = newLeagueTally(3, 2, 2);
	// Horse order is team 1 runner 0, team 0 runner 1, team 1 runner 1, team 0 runner 0.
	t.ok(addLeagueRace(tally, fieldOf([0, 1, 2, 3]), [1, 0, 1, 0], [0, 1, 1, 0]), 'horse order maps each runner');
	t.deepEqual(tally.teamWins, [0, 1, 0], 'the first horse is team 1 runner 0');
	t.deepEqual(tally.teamRaces, [1, 1, 0]);

	const bad: [string, unknown, unknown, unknown][] = [
		['missing field', null, [0, 0, 1, 1], [0, 1, 0, 1]],
		['short field', fieldOf([0, 1, 2]), [0, 0, 1, 1], [0, 1, 0, 1]],
		['missing finish', [0, 1, 2, { finishOrder: null }], [0, 0, 1, 1], [0, 1, 0, 1]],
		['duplicate place', fieldOf([0, 1, 2, 2]), [0, 0, 1, 1], [0, 1, 0, 1]],
		['out-of-range place', fieldOf([0, 1, 2, 4]), [0, 0, 1, 1], [0, 1, 0, 1]],
		['fractional place', [0, 1, 2, { finishOrder: 1.5 }], [0, 0, 1, 1], [0, 1, 0, 1]],
		['missing team', fieldOf([0, 1, 2, 3]), null, [0, 1, 0, 1]],
		['one team only', fieldOf([0, 1, 2, 3]), [0, 0, 0, 0], [0, 1, 0, 1]],
		['three teams for K=2', fieldOf([0, 1, 2, 3]), [0, 0, 1, 2], [0, 1, 0, 0]],
		['repeated runner', fieldOf([0, 1, 2, 3]), [0, 0, 1, 1], [0, 0, 0, 1]],
		['runner out of range', fieldOf([0, 1, 2, 3]), [0, 0, 1, 1], [0, 2, 0, 1]],
		['unknown team', fieldOf([0, 1, 2, 3]), [0, 0, 1, 3], [0, 1, 0, 1]],
		['fractional team', fieldOf([0, 1, 2, 3]), [0, 0, 1, 1.5], [0, 1, 0, 1]],
	];
	for (const [name, field, teamOfHorse, runnerOfHorse] of bad) {
		const fresh = newLeagueTally(3, 2, 2);
		t.notOk(addLeagueRace(fresh, field as any, teamOfHorse as any, runnerOfHorse as any), name);
		t.equal(fresh.races, 0, `${name}: nothing counted`);
		t.deepEqual(fresh.teamWins, [0, 0, 0], `${name}: no wins`);
		t.deepEqual(fresh.ahead, [[0, 0, 0], [0, 0, 0], [0, 0, 0]], `${name}: no head-to-head`);
	}
	t.end();
});

test('summarizeLeague breaks win-rate ties by places and keeps unraced teams last', (t) => {
	const tally = newLeagueTally(5, 1, 2);
	// Race 1 (teams 0 and 2): team 0 places 1, team 2 places 2.
	t.ok(addLeagueRace(tally, fieldOf([0, 1]), [0, 2], [0, 0]));
	// Race 2 (teams 1 and 2): team 1 places 1, team 2 places 2.
	t.ok(addLeagueRace(tally, fieldOf([0, 1]), [1, 2], [0, 0]));
	// Race 3 (teams 0 and 3): team 0 places 2, team 3 places 1.
	t.ok(addLeagueRace(tally, fieldOf([1, 0]), [0, 3], [0, 0]));
	const snapshot = JSON.stringify(tally);
	const summary = summarizeLeague(tally);
	t.equal(JSON.stringify(tally), snapshot, 'summarizeLeague does not mutate the tally');
	t.deepEqual(summary.standings.map((r) => r.team), [1, 3, 0, 2, 4], 'win rate, then best-runner place, then team place, then unraced');
	t.deepEqual(summary.standings.map((r) => r.rank), [1, 2, 3, 4, 5]);
	t.equal(summary.standings[0].winRate, 1);
	t.equal(summary.standings[1].winRate, 1);
	t.equal(summary.standings[0].avgBestPlace, 1, 'team 3 finished first in its one race');
	t.equal(summary.standings[1].avgBestPlace, 1);
	t.equal(Number.isNaN(summary.standings[4].avgBestPlace), true, 'no races has no average');
	t.equal(Number.isNaN(summary.standings[4].ci95[0]), true, 'and no interval');
	t.equal(summary.standings[4].races, 0);
	t.equal(summary.standings[3].avgBestPlace, 2);
	t.equal(summary.headToHead.share[0][4], NaN, 'teams that never met have no share');
	t.equal(summary.headToHead.met[0][3], 1);
	t.equal(summary.headToHead.share[3][0], 1, 'team 3 beat team 0');
	t.equal(summary.headToHead.share[0][3], 0);
	t.end();
});

test('wilson95: bounds, extremes and no races', (t) => {
	const close = (a: number, b: number, msg: string) => t.ok(Math.abs(a - b) <= 0.001, `${msg}: ${a.toFixed(4)} vs ${b.toFixed(4)}`);
	close(wilson95(2, 3)[0], 0.207655, '2 of 3 low');
	close(wilson95(2, 3)[1], 0.938510, '2 of 3 high');
	close(wilson95(34, 100)[0], 0.254614, 'around one in three low');
	close(wilson95(34, 100)[1], 0.437225, 'around one in three high');
	for (const [wins, races] of [[0, 0], [1, 0], [0, -1], [NaN, 5], [3, NaN]] as const) {
		const [lo, hi] = wilson95(wins, races);
		t.equal(Number.isNaN(lo) && Number.isNaN(hi), true, `${wins}/${races} has no interval`);
	}
	const [lo, hi] = wilson95(1, 5);
	t.ok(lo >= 0 && hi <= 1 && lo < hi, 'inside 0..1 and ordered');
	t.end();
});

// ── saved teams and migration ────────────────────────────────────────────────

test('parseLeagueTeamData takes 1 to 9 valid runners and cleans the name', (t) => {
	const runners = [uma({ speed: 1100 }), uma({ speed: 1200 }), uma({ speed: 1300 })];
	const ok = parseLeagueTeamData({ name: '  My team  ', runners });
	t.ok(ok);
	t.equal(ok!.name, 'My team');
	t.deepEqual(ok!.runners.map((u) => u.speed), [1100, 1200, 1300], 'runners round-trip');
	t.ok(parseLeagueTeamData({ name: 'one', runners: runners.slice(0, 1) }), '1 runner');
	t.ok(parseLeagueTeamData({ name: 'nine', runners: Array.from({ length: 9 }, () => uma()) }), '9 runners');
	t.equal(parseLeagueTeamData({ name: 'x', runners: [] }), null, '0 runners');
	t.equal(parseLeagueTeamData({ name: 'x', runners: Array.from({ length: 10 }, () => uma()) }), null, '10 runners');
	t.equal(parseLeagueTeamData({ name: 'x', runners: [runners[0], runners[1], { speed: 'fast' }] }), null, 'a bad runner');
	t.equal(parseLeagueTeamData({ name: 'x' }), null, 'no runners');
	t.equal(parseLeagueTeamData(null), null);
	t.equal(parseLeagueTeamData('team'), null);
	t.equal(parseLeagueTeamData({ name: '', runners })!.name, 'Team', 'empty name falls back');
	t.equal(parseLeagueTeamData({ name: 'N'.repeat(200), runners })!.name.length, 60, 'name capped at 60');
	t.end();
});

test('the team store keeps old 3-uma teams unchanged and accepts other sizes', (t) => {
	const mem = new Map<string, string>();
	(globalThis as any).localStorage = {
		getItem: (k: string) => mem.get(k) ?? null,
		setItem: (k: string, v: string) => { mem.set(k, v); },
	};
	const runners = [uma({ speed: 1100 }), uma({ speed: 1200 }), uma({ speed: 1300 })];
	const old = JSON.stringify([{ id: 'old', name: 'Old team', runners }]);
	mem.set(LEAGUE_STORAGE_KEY, old);
	const loadedOld = loadLeagueTeams();
	t.equal(JSON.stringify(loadedOld), JSON.stringify([{ id: 'old', name: 'Old team', runners: loadedOld[0].runners }]), 'old teams load unchanged');
	t.deepEqual(loadedOld[0].runners.map((u) => u.speed), [1100, 1200, 1300]);

	t.deepEqual(loadLeagueTeams().length, 1);
	t.ok(saveLeagueTeams([{ id: 'abc', name: 'A', runners }]));
	const raw = JSON.parse(mem.get(LEAGUE_STORAGE_KEY)!);
	raw.push(
		{ id: 'bad', name: 'B', runners: [] },
		{ id: 'abc', name: 'dup', runners },
		{ id: 'X!', name: 'C', runners },
		{ id: 'constructor', name: 'D', runners },
		{ id: '__proto__', name: 'E', runners },
		{ id: 'one', name: 'One', runners: runners.slice(0, 1) },
		{ id: 'nine', name: 'Nine', runners: Array.from({ length: 9 }, () => uma()) },
		{ id: 'ok2', name: 'F', runners },
	);
	mem.set(LEAGUE_STORAGE_KEY, JSON.stringify(raw));
	const loaded = loadLeagueTeams();
	t.deepEqual(loaded.map((x) => x.id), ['abc', 'constructor', 'one', 'nine', 'ok2'], 'short, duplicate, odd and proto ids dropped');
	t.deepEqual(loaded[0].runners.map((u) => u.speed), [1100, 1200, 1300], 'runners round-trip');
	t.equal(loaded[1].name, 'D', 'a userId-like id is data, not a lookup key');
	mem.set(LEAGUE_STORAGE_KEY, '{not json');
	t.deepEqual(loadLeagueTeams(), [], 'corrupt storage');
	mem.set(LEAGUE_STORAGE_KEY, '{"id":"x"}');
	t.deepEqual(loadLeagueTeams(), [], 'not an array');
	t.deepEqual(parseLeagueTeams([{ id: 'z', name: 'Z', runners }]).map((x) => x.id), ['z']);
	t.end();
});

test('makeLeagueTeam: unique id and name, copied runners, cleared forced positions, 1 to 9 umas', (t) => {
	const existing: LeagueTeam[] = [{ id: 'abc', name: 'Team', runners: [uma(), uma(), uma()] }];
	const runners = [uma({ speed: 1111, forcedSkillPositions: { '200011': '1' } }), uma({ speed: 1222 }), uma({ speed: 1333 })];
	const team = makeLeagueTeam(existing, 'Team', runners);
	t.notEqual(team.id, 'abc');
	t.ok(/^[a-z0-9]{1,32}$/.test(team.id), 'id fits the store format');
	t.equal(team.name, 'Team (2)', 'name avoids the existing team');
	t.deepEqual(team.runners.map((u) => u.speed), [1111, 1222, 1333]);
	t.deepEqual(team.runners[0].forcedSkillPositions, {}, 'forced positions cleared');
	t.deepEqual(runners[0].forcedSkillPositions, { '200011': '1' }, 'the source runner is untouched');
	t.equal(makeLeagueTeam(existing, '', runners).name, 'Team (2)', 'blank name uses the fallback');
	t.equal(makeLeagueTeam(existing, 'one', runners.slice(0, 1)).runners.length, 1);
	t.equal(makeLeagueTeam(existing, 'nine', Array.from({ length: 9 }, () => uma())).runners.length, 9);
	t.throws(() => makeLeagueTeam(existing, 'bad', []), /1 to 9 umas/, 'zero umas');
	t.throws(() => makeLeagueTeam(existing, 'bad', Array.from({ length: 10 }, () => uma())), /1 to 9 umas/, 'ten umas');
	t.end();
});

test('padTeamTo adds the missing umas and leaves a big enough team alone', (t) => {
	const fill = [uma({ speed: 1500, forcedSkillPositions: { '200011': '1' } }), uma({ speed: 1600 })];
	const team: LeagueTeam = { id: 't', name: 'T', runners: [uma({ speed: 1100 })] };
	const padded = padTeamTo(team, 3, fill);
	t.equal(padded.runners.length, 3);
	t.deepEqual(padded.runners.map((u) => u.speed), [1100, 1500, 1600]);
	t.deepEqual(padded.runners[1].forcedSkillPositions, {}, 'fill copies clear forced positions');
	t.equal(team.runners.length, 1, 'the team passed in is untouched');
	t.equal(padTeamTo({ ...team, runners: [uma(), uma(), uma(), uma()] }, 3, fill).runners.length, 4, 'extra umas are kept');
	t.equal(padTeamTo(team, 1, fill), team, 'already big enough');
	t.end();
});

test('leagueRivalsFromField: Rival A and B rows by activeTeamTags', (t) => {
	const fieldRunners = ((mobPresets as any).default.runners as any[]).map((r, i) => ({ ...mobRunnerToUma(r), speed: 1000 + i }));
	const rows = leagueRivalsFromField({ runners: fieldRunners }, false)!;
	t.deepEqual(rows.rivalA.map((u) => u.speed), [1002, 1003, 1004], 'Rival A is field runners 3, 4, 5');
	t.deepEqual(rows.rivalB.map((u) => u.speed), [1005, 1006, 1007], 'Rival B is field runners 6, 7, 8');
	t.deepEqual(leagueRivalsFromField({ runners: fieldRunners }, true), rows, 'a field without tags uses its rows with a fixed gate too');
	const tagged = { runners: fieldRunners, teams: [1, 1, 1, 0, 0, 2, 2, 2] as any };
	const fixed = leagueRivalsFromField(tagged, true)!;
	t.deepEqual(fixed.rivalA.map((u) => u.speed), [1000, 1001, 1002], 'custom tags: Rival A is runners 1-3');
	t.deepEqual(fixed.rivalB.map((u) => u.speed), [1005, 1006, 1007], 'custom tags: Rival B is runners 6-8');
	t.deepEqual(leagueRivalsFromField(tagged, false), rows, 'a random gate races the rows, not the saved tags');
	const forced = [{ ...fieldRunners[0], forcedSkillPositions: { '200011': '1' } }, ...fieldRunners.slice(1)];
	t.deepEqual(leagueRivalsFromField({ runners: forced }, false)!.rivalA[0].forcedSkillPositions, {}, 'forced positions cleared');
	t.equal(leagueRivalsFromField({ runners: fieldRunners, teams: [1, 1, 1, 1, 0, 2, 2, 2] as any }, true), null, 'four Rival A runners is refused');
	t.equal(leagueRivalsFromField({ runners: fieldRunners.slice(0, 7) }, false), null, 'a 7-runner field is refused');
	t.end();
});

test('planTeamsFromField groups field runners in order for any team size', (t) => {
	const runners = Array.from({ length: 8 }, (_, i) => uma({ speed: 1000 + i }));
	const three = planTeamsFromField(runners, 3);
	t.equal(three.problem, null, '8 runners can make teams of 3');
	t.deepEqual(three.teams.map((team) => team.runners.map((r) => r.runnerIndex)), [[0, 1, 2], [3, 4, 5]], 'two teams of 3 in field order');
	t.deepEqual(three.leftOut.map((r) => r.runnerIndex), [6, 7], 'the last 2 runners are left out');
	const four = planTeamsFromField(runners, 4);
	t.deepEqual(four.teams.map((team) => team.runners.map((r) => r.runnerIndex)), [[0, 1, 2, 3], [4, 5, 6, 7]], 'teams of 4 from 8 runners');
	t.equal(four.leftOut.length, 0, 'no runner is left out');
	const one = planTeamsFromField(runners, 1);
	t.equal(one.teams.length, 8, 'teams of 1 from 8 runners');
	t.ok(one.teams.every((team) => team.runners.length === 1), 'one runner per team');
	const big = planTeamsFromField(Array.from({ length: 17 }, (_, i) => uma({ speed: 1000 + i })), 3);
	t.equal(big.teams.length, 5, '17 runners make 5 teams of 3');
	t.deepEqual(big.leftOut.map((r) => r.runnerIndex), [15, 16], '2 runners are left out');
	t.equal(big.teams[4].runners[2].runnerIndex, 14, 'the fifth team ends at runner 15');
	const short = planTeamsFromField(runners.slice(0, 2), 3);
	t.equal(short.teams.length, 0, 'a 2-runner field cannot make a team of 3');
	t.ok(short.problem && /3/.test(short.problem) && /2/.test(short.problem), short.problem ?? 'no reason');
	t.equal(short.leftOut.length, 2, 'both runners are left out');
	const zero = planTeamsFromField([], 1);
	t.ok(zero.problem !== null, 'an empty field has a reason');
	t.equal(zero.teams.length, 0, 'no teams from an empty field');
	t.end();
});

test('leagueFieldTeamNames numbers teams and stays unique within 60 characters', (t) => {
	t.deepEqual(leagueFieldTeamNames('My field', 2, []), ['My field · Team 1', 'My field · Team 2']);
	t.deepEqual(leagueFieldTeamNames('My field', 2, ['My field · Team 1']), ['My field · Team 1 (2)', 'My field · Team 2']);
	t.deepEqual(leagueFieldTeamNames('', 1, []), ['Field · Team 1']);
	const long = leagueFieldTeamNames('N'.repeat(80), 2, []);
	t.ok(long.every((n) => n.length <= 60), 'names capped at 60');
	t.ok(long[0].endsWith(' · Team 1') && long[1].endsWith(' · Team 2'), 'team label survives the cap');
	t.end();
});

test('leagueRivalNames and leagueTeamNamesFor stay unique and within 60 characters', (t) => {
	t.deepEqual(leagueRivalNames('My field', []), ['My field · Rival A', 'My field · Rival B']);
	t.deepEqual(leagueRivalNames('My field', ['My field · Rival A']), ['My field · Rival A (2)', 'My field · Rival B']);
	t.deepEqual(leagueRivalNames('', []), ['Field · Rival A', 'Field · Rival B']);
	const [a, b] = leagueRivalNames('N'.repeat(80), []);
	t.ok(a.length <= 60 && b.length <= 60, 'capped at 60');
	t.ok(a.endsWith(' · Rival A') && b.endsWith(' · Rival B'), 'the rival label survives the cap');
	const names = leagueTeamNamesFor('Champions Meeting', []);
	t.deepEqual(names, ['Champions Meeting · Your team', 'Champions Meeting · Rival A', 'Champions Meeting · Rival B']);
	t.equal(leagueTeamNamesFor('', []).length, 3);
	const long = leagueTeamNamesFor('N'.repeat(80), []);
	t.ok(long.every((n) => n.length <= 60), 'race team names capped');
	t.end();
});

test('race import teams keep their race names', (t) => {
	const fieldRunners = ((mobPresets as any).default.runners as any[]).map((r, i) => ({ ...mobRunnerToUma(r), speed: 1000 + i }));
	const leader = uma({ speed: 900 });
	const names = leagueTeamNamesFor('Champions Meeting', []);
	const merged = leagueTeamsFromTaggedField(fieldRunners, [0, 0, 1, 1, 1, 2, 2, 2], leader, [], names)!;
	t.ok(merged, 'three teams');
	t.deepEqual(merged.teams.map((x) => x.name), names);
	t.end();
});

test('shared teams reuse saved teams with the same umas and are idempotent', (t) => {
	const runnersA = [uma({ speed: 1100 }), uma({ speed: 1200 }), uma({ speed: 1300 })];
	const runnersB = [uma({ speed: 1400 }), uma({ speed: 1500 }), uma({ speed: 1600 })];
	const existing: LeagueTeam[] = [{ id: 'a', name: 'Shared', runners: runnersA }];
	const merged = mergeSharedTeams(existing, [{ name: 'Shared', runners: runnersA }, { name: 'Shared', runners: runnersB }]);
	t.equal(merged.ids[0], 'a', 'the saved team with the same umas is reused');
	t.notEqual(merged.ids[1], 'a');
	t.equal(merged.teams.length, 2);
	t.equal(merged.added, 1);
	t.equal(merged.teams[1].name, 'Shared (2)', 'the new team avoids the name');
	const again = mergeSharedTeams(merged.teams, [{ name: 'Shared', runners: runnersA }, { name: 'Shared', runners: runnersB }]);
	t.equal(again.added, 0, 'a second load adds nothing');
	t.deepEqual(again.ids, merged.ids);
	t.deepEqual(leagueTeamData(merged.teams).map((x) => x.name), ['Shared', 'Shared (2)']);
	t.end();
});

test('old Compare Team layout makes three teams from activeTeamTags and reuses them', (t) => {
	const fieldRunners = ((mobPresets as any).default.runners as any[]).map((r, i) => ({ ...mobRunnerToUma(r), speed: 1000 + i }));
	const leader = uma({ speed: 900 });
	const first = leagueTeamsFromField({ runners: fieldRunners }, false, leader, []);
	t.ok(first, 'rows split 3, 3 and 3');
	const ids = first!.ids;
	t.equal(ids.length, 3);
	t.equal(first!.added, 3);
	t.deepEqual(first!.teams.map((x) => x.runners.length), [3, 3, 3]);
	t.equal(first!.teams[0].runners[0].speed, 900, 'the leader is on the first team');
	t.deepEqual(first!.teams[0].runners.slice(1).map((u) => u.speed), [1000, 1001], 'your two teammates are the tag-0 rows');
	t.deepEqual(first!.teams[1].runners.map((u) => u.speed), [1002, 1003, 1004], 'Rival A');
	t.deepEqual(first!.teams[2].runners.map((u) => u.speed), [1005, 1006, 1007], 'Rival B');

	const migrated = migrateCompareTeamLayout({ runners: fieldRunners }, false, leader, first!.teams)!;
	t.deepEqual(migrated.format, { runnersPerTeam: 3, teamsPerRace: 3, racesPerLineup: 500 });
	t.deepEqual(migrated.ticked, ids, 'the same teams are ticked');
	t.equal(migrated.added, 0, 'reloading adds no teams');
	t.deepEqual(migrated.teams, first!.teams);

	const tagged = { runners: fieldRunners, teams: [1, 1, 1, 0, 0, 2, 2, 2] as any };
	const custom = migrateCompareTeamLayout(tagged, true, leader, [])!;
	t.deepEqual(custom.teams[0].runners.slice(1).map((u) => u.speed), [1003, 1004], 'fixed gate uses the saved tags');
	t.equal(migrateCompareTeamLayout(tagged, false, leader, [])!.teams[0].runners[1].speed, 1000, 'random gate uses rows');
	t.equal(leagueTeamsFromField({ runners: fieldRunners.slice(0, 7) }, false, leader, []), null, 'short field refused');
	t.equal(leagueTeamsFromTaggedField(fieldRunners, [0, 0, 0, 1, 1, 1, 2, 2] as any, leader, []), null, '4/3/2 tags refused');
	t.equal(leagueTeamsFromTaggedField(fieldRunners, null, leader, []), null, 'no tags refused');
	t.end();
});

test('tickedInOrder and teamEligible follow the saved list', (t) => {
	const teams: LeagueTeam[] = [
		{ id: 'a', name: 'A', runners: [uma()] },
		{ id: 'b', name: 'B', runners: [uma(), uma()] },
		{ id: 'c', name: 'C', runners: [uma(), uma(), uma()] },
	];
	t.deepEqual(tickedInOrder(teams, ['c', 'x', 'a']), ['a', 'c']);
	t.deepEqual(tickedInOrder(teams, []), []);
	t.equal(teamEligible(teams[0], 1), true);
	t.equal(teamEligible(teams[0], 2), false);
	t.equal(teamEligible(teams[1], 2), true);
	t.end();
});

// ── last-run comparison ──────────────────────────────────────────────────────

const runTeam = (id: string, speed = 1000) => ({ id, runners: [{ speed }] });
function runRecord(over: Record<string, unknown> = {}): any {
	return {
		courseId: 10504, ground: 1, weather: 1, season: 1, time: 2, seed: 7,
		runnersPerTeam: 3, teamsPerRace: 3, racesPerLineup: 500,
		teams: [runTeam('a', 1100), runTeam('b', 1200), runTeam('c', 1300)],
		winRate: { a: 0.5, b: 0.3, c: 0.2 },
		...over,
	};
}

test('teamResultsKey: marks stale on results inputs, not seed or team names', (t) => {
	const base = runRecord();
	const key = teamResultsKey(base);
	const named = runRecord({ teams: base.teams.map((team: any, i: number) => ({ ...team, name: `Renamed ${i}` })) });
	t.equal(teamResultsKey(named), key, 'team names do not change the key');
	t.equal(teamResultsKey(runRecord({ seed: 99 })), key, 'the seed does not change the key');
	for (const [label, change] of [
		['course', { courseId: 10505 }],
		['ground', { ground: 2 }],
		['weather', { weather: 2 }],
		['season', { season: 2 }],
		['time', { time: 1 }],
		['S', { runnersPerTeam: 2 }],
		['K', { teamsPerRace: 2 }],
		['races', { racesPerLineup: 400 }],
		['ticked teams', { teams: [runTeam('a', 1100), runTeam('b', 1200), runTeam('d', 1300)] }],
		['runner edit', { teams: [runTeam('a', 1100), runTeam('b', 999), runTeam('c', 1300)] }],
	] as const) {
		t.notEqual(teamResultsKey(runRecord(change)), key, `${label} changes the key`);
	}
	// Only the first runnersPerTeam umas race, so editing a sitter keeps results current.
	const teamWithSitter = (secondSpeed: number, sitterSpeed: number) => ({
		id: 'a', name: 'Alpha', runners: [{ speed: 1100 }, { speed: secondSpeed }, { speed: 1200 }, { speed: sitterSpeed }],
	});
	const sitting = runRecord({ teams: [teamWithSitter(1150, 1300), runTeam('b', 1200), runTeam('c', 1300)] });
	const editedSitter = runRecord({ teams: [teamWithSitter(1150, 999), runTeam('b', 1200), runTeam('c', 1300)] });
	const editedRacer = runRecord({ teams: [teamWithSitter(999, 1300), runTeam('b', 1200), runTeam('c', 1300)] });
	t.equal(teamResultsKey(editedSitter), teamResultsKey(sitting), 'editing a runner past runnersPerTeam keeps the key');
	t.notEqual(teamResultsKey(editedRacer), teamResultsKey(sitting), 'editing a racing runner changes the key');
	t.end();
});

test('teamRunChanges: only a comparable previous run, with at most one team edited or replaced', (t) => {
	const prev = runRecord();
	const same = teamRunChanges(prev, runRecord());
	t.deepEqual(same, { a: 0, b: 0, c: 0 }, 'the same setup compares with zero change');

	const close = (a: number, b: number, msg: string) => t.ok(Math.abs(a - b) < 1e-9, `${msg}: ${a} vs ${b}`);
	const edited = runRecord({ teams: [runTeam('a', 1100), runTeam('b', 999), runTeam('c', 1300)], winRate: { a: 0.4, b: 0.4, c: 0.2 } });
	const editedChanges = teamRunChanges(prev, edited)!;
	t.deepEqual(Object.keys(editedChanges).sort(), ['a', 'b', 'c']);
	close(editedChanges.a, -0.1, 'edited run, team a moved with the win total');
	close(editedChanges.b, 0.1, 'the edited team shows its change');
	close(editedChanges.c, 0, 'the unchanged team shows zero');

	const replaced = runRecord({ teams: [runTeam('a', 1100), runTeam('d', 1500), runTeam('c', 1300)], winRate: { a: 0.5, d: 0.3, c: 0.2 } });
	t.deepEqual(teamRunChanges(prev, replaced), { a: 0, d: 0, c: 0 }, 'a replacement compares with the team it replaced');

	const two = runRecord({
		teams: [runTeam('a', 1100), runTeam('d', 1500), runTeam('e', 1600)],
		winRate: { a: 0.5, d: 0.3, e: 0.2 },
	});
	t.equal(teamRunChanges(prev, two), null, 'two changed teams are not comparable');
	const editedAndReplaced = runRecord({
		teams: [runTeam('a', 1100), runTeam('b', 999), runTeam('d', 1500)],
		winRate: { a: 0.5, b: 0.3, d: 0.2 },
	});
	t.equal(teamRunChanges(prev, editedAndReplaced), null, 'an edit plus a replacement is not comparable');
	t.equal(teamRunChanges(prev, runRecord({ teams: [runTeam('a'), runTeam('b')], winRate: { a: 0.5, b: 0.5 } })), null, 'different team count');
	t.equal(teamRunChanges(prev, runRecord({ seed: 8 })), null, 'different seed');
	t.equal(teamRunChanges(prev, runRecord({ courseId: 10505 })), null, 'different course');
	t.equal(teamRunChanges(prev, runRecord({ ground: 2 })), null, 'different ground');
	t.equal(teamRunChanges(prev, runRecord({ weather: 2 })), null, 'different weather');
	t.equal(teamRunChanges(prev, runRecord({ season: 2 })), null, 'different season');
	t.equal(teamRunChanges(prev, runRecord({ time: 1 })), null, 'different time');
	t.equal(teamRunChanges(prev, runRecord({ runnersPerTeam: 2 })), null, 'different S');
	t.equal(teamRunChanges(prev, runRecord({ teamsPerRace: 2 })), null, 'different K');
	t.equal(teamRunChanges(prev, runRecord({ racesPerLineup: 400 })), null, 'different races per lineup');
	t.equal(teamRunChanges(null, runRecord()), null, 'no previous run');
	t.equal(teamRunChanges(undefined, runRecord()), null, 'no previous run at all');

	const reordered = runRecord({
		teams: [runTeam('c', 1300), runTeam('a', 1100), runTeam('b', 1200)],
		winRate: { a: 0.4, b: 0.3, c: 0.2 },
	});
	const reorderedChanges = teamRunChanges(prev, reordered)!;
	t.deepEqual(Object.keys(reorderedChanges).sort(), ['a', 'b', 'c'], 'team order does not matter, same ids compare');
	close(reorderedChanges.a, -0.1, 'same id compares its own rate');
	close(reorderedChanges.b, 0, 'team b unchanged');
	close(reorderedChanges.c, 0, 'team c unchanged');
	const missingRate = runRecord({ teams: [runTeam('a', 1100), runTeam('d', 1500), runTeam('c', 1300)], winRate: { a: 0.5, d: 0.3 } });
	t.equal(teamRunChanges(prev, missingRate), null, 'a missing previous win rate makes the comparison stop');
	t.end();
});

// ── team job builder ─────────────────────────────────────────────────────────

const speedOf = (team: number, runner: number) => 800 + team * 80 + runner * 10;

function leagueTeam(i: number, count = 3, skills: string[] = []): LeagueTeam {
	return {
		id: `t${i}`,
		name: `Team ${i + 1}`,
		runners: Array.from({ length: count }, (_, r) => uma({ speed: speedOf(i, r), skills })),
	};
}

const PLAN_BASE = {
	courseId: '10504',
	distance: 2000,
	ground: 1,
	weather: 1,
	season: 1,
	time: 2,
	courseIds: new Set(['10504']),
	knownSkillIds: new Set<string>(),
};

test('buildLeagueRunPlan: fair gates, rotating team order and player, full field records', (t) => {
	const format = { runnersPerTeam: 3, teamsPerRace: 3 };
	const teams = [leagueTeam(0), leagueTeam(1), leagueTeam(2), leagueTeam(3)];
	const plan = buildLeagueRunPlan({ ...PLAN_BASE, teams, ...format, racesPerLineup: 9, seedBase: 20261217, paired: false });
	t.deepEqual(plan.format, format);
	t.equal(plan.lineups.length, 4, '4 teams make 4 lineups');
	t.equal(plan.racesPerLineup, 9);
	t.equal(plan.plannedRaces, 36);
	t.equal(plan.seeds.length, 36);
	t.equal(plan.droppedSkills, 0);
	const jobSeeds = plan.jobs.flatMap((j) => j.seeds).sort((a, b) => a - b);
	t.equal(jobSeeds.length, 36, 'every planned race is in exactly one job');
	t.deepEqual(jobSeeds, [...plan.seeds].sort((a, b) => a - b), 'the seeds are the planned seed list');
	t.equal(new Set(plan.jobs.map((j) => j.id)).size, plan.jobs.length, 'job ids are unique');
	t.equal(plan.meta.size, plan.jobs.length, 'every job has metadata');
	t.equal(new Set(plan.jobs.map((j) => j.setupKey)).size, plan.jobs.length, 'each arrangement has its own preparation');

	const playerTurns = [0, 0, 0, 0];
	for (let li = 0; li < plan.lineups.length; li++) {
		const lineup = plan.lineups[li];
		const slots = lineupSlots(lineup.order, 3);
		const lineupPlayerTurns = [0, 0, 0, 0];
		for (const job of plan.jobs.filter((j) => plan.meta.get(j.id)!.lineup === li)) {
			const meta = plan.meta.get(job.id)!;
			const req = job.request as any;
			t.equal(req.fieldRecord, true, 'the request asks for field records');
			t.equal(req.horses.length, 9, '9 runners');
			for (let teamId = 1; teamId <= 3; teamId++) {
				t.equal(req.horses.filter((h: any) => h.teamId === teamId).length, 3, `team tag ${teamId} has 3 runners`);
			}
			t.equal(req.horses[req.playerHorseIndex].teamId >= 1 && req.horses[req.playerHorseIndex].teamId <= 3, true, 'the player is one of the teams');
			t.equal(job.mode, 'compact');
			const gates = req.horses.map((h: any) => h.gateIndex).sort((a: number, b: number) => a - b);
			t.deepEqual(gates, [0, 1, 2, 3, 4, 5, 6, 7, 8], 'every gate is filled once');
			t.equal(meta.teamOfHorse.length, 9);
			t.equal(meta.runnerOfHorse.length, 9);
			for (let hi = 0; hi < 9; hi++) {
				const horse = req.horses[hi];
				const slot = slots.find((s) => s.team === meta.teamOfHorse[hi] && s.runner === meta.runnerOfHorse[hi]);
				t.ok(slot, 'the horse maps back to a slot');
				t.equal(horse.speed, speedOf(meta.teamOfHorse[hi], meta.runnerOfHorse[hi]), `horse ${hi} is the slot's runner`);
				t.equal(horse.teamId, lineup.order.indexOf(meta.teamOfHorse[hi]) + 1, `horse ${hi} carries its local team tag`);
			}
			// The player flag rotates across the teams within the lineup.
			const playerTeam = meta.teamOfHorse[req.playerHorseIndex];
			lineupPlayerTurns[playerTeam]++;
			playerTurns[playerTeam]++;
			// Each arrangement's gates come from the plan's gate shuffle.
			const arrangement = lineup.arrangements[meta.arrangement];
			for (let slotIndex = 0; slotIndex < 9; slotIndex++) {
				const slot = slots[slotIndex];
				const horse = req.horses.find((h: any, hi: number) => meta.teamOfHorse[hi] === slot.team && meta.runnerOfHorse[hi] === slot.runner);
				t.equal(horse.gateIndex, arrangement.gateOfSlot[slotIndex], 'slot gate matches the arrangement');
			}
		}
		// 9 arrangements of 9 slots: every team holds the player flag 3 times.
		t.deepEqual(lineupPlayerTurns.filter((n) => n > 0).length, 3, 'three teams get the player flag');
		t.ok(lineupPlayerTurns.every((n) => n <= 3), 'no team gets more than its share');
	}
	t.equal(playerTurns.reduce((a, b) => a + b, 0), 36);
	t.end();
});

test('buildLeagueRunPlan: other S and K sizes, full 18-racer fields and seed chunking', (t) => {
	// 2 teams of 9 (field 18): one lineup, 18 arrangements for 18 races.
	const two = [leagueTeam(0, 9), leagueTeam(1, 9)];
	const plan = buildLeagueRunPlan({ ...PLAN_BASE, teams: two, runnersPerTeam: 9, teamsPerRace: 2, racesPerLineup: 18, seedBase: 11 });
	t.equal(plan.lineups.length, 1);
	t.equal(plan.plannedRaces, 18);
	t.equal(plan.jobs.length, 18, 'one seed per arrangement');
	for (const job of plan.jobs) {
		const req = job.request as any;
		t.equal(req.horses.length, 18);
		t.equal(req.horses.filter((h: any) => h.teamId === 1).length, 9);
		t.equal(req.horses.filter((h: any) => h.teamId === 2).length, 9);
	}

	// 9 teams of 2 with K=9 (field 18).
	const nine = Array.from({ length: 9 }, (_, i) => leagueTeam(i, 2));
	const big = buildLeagueRunPlan({ ...PLAN_BASE, teams: nine, runnersPerTeam: 2, teamsPerRace: 9, racesPerLineup: 10, seedBase: 12 });
	t.equal(big.lineups.length, 1);
	t.equal(big.plannedRaces, 10);
	t.equal(big.jobs.length, 10);
	for (const job of big.jobs) {
		const req = job.request as any;
		t.equal(req.horses.length, 18);
		t.equal(new Set(req.horses.map((h: any) => h.teamId)).size, 9, '9 teams in the race');
	}

	// S=3, K=3 with 4 teams, 500 races per lineup: a 9-arrangement cap for chunking, setup keys grouped.
	const four = [leagueTeam(0), leagueTeam(1), leagueTeam(2), leagueTeam(3)];
	const chunked = buildLeagueRunPlan({ ...PLAN_BASE, teams: four, runnersPerTeam: 3, teamsPerRace: 3, racesPerLineup: 500, seedBase: 13, arrangementCap: 9 });
	t.equal(chunked.plannedRaces, 2000);
	t.equal(chunked.jobs.reduce((n, j) => n + j.seeds.length, 0), 2000);
	t.ok(chunked.jobs.every((j) => j.seeds.length <= 25), 'chunks stay at 25 seeds');
	t.equal(chunked.jobs.length, 4 * 9 * 3, '4 lineups, 9 arrangements, each split into 3 chunks');
	const keys = chunked.jobs.map((j) => j.setupKey);
	const seen = new Set<string>();
	let grouped = true;
	for (let i = 0; i < keys.length; i++) {
		if (keys[i] !== keys[i - 1] && seen.has(keys[i])) grouped = false;
		seen.add(keys[i]);
	}
	t.ok(grouped, 'jobs are grouped by setupKey');
	t.end();
});

test('buildLeagueRunPlan: round-robin job order reaches every team early', (t) => {
	const teams = Array.from({ length: 6 }, (_, i) => leagueTeam(i));
	const plan = buildLeagueRunPlan({ ...PLAN_BASE, teams, runnersPerTeam: 3, teamsPerRace: 3, racesPerLineup: 20, seedBase: 17 });
	t.equal(plan.lineups.length, 20, '6 teams make 20 lineups');
	const firstPass = plan.jobs.slice(0, plan.lineups.length);
	t.deepEqual(firstPass.map((job) => plan.meta.get(job.id)!.lineup), plan.lineups.map((_, i) => i), 'first pass visits lineups in order');
	t.deepEqual(firstPass.map((job) => plan.meta.get(job.id)!.arrangement), Array(plan.lineups.length).fill(0), 'first pass is arrangement 0 of every lineup');
	const touched = new Set<number>();
	for (const job of firstPass) for (const team of plan.meta.get(job.id)!.teamOfHorse) touched.add(team);
	t.deepEqual([...touched].sort((a, b) => a - b), [0, 1, 2, 3, 4, 5], 'early prefix touches every ticked team');
	const chunked = buildLeagueRunPlan({ ...PLAN_BASE, teams, runnersPerTeam: 3, teamsPerRace: 3, racesPerLineup: 500, seedBase: 17, arrangementCap: 9 });
	const firstThree = chunked.jobs.slice(0, 3);
	t.equal(new Set(firstThree.map((job) => job.setupKey)).size, 1, 'all chunks of one arrangement stay together');
	t.deepEqual(firstThree.map((job) => chunked.meta.get(job.id)!.lineup), [0, 0, 0], 'the chunks belong to the first lineup');
	t.equal(firstThree.map((job) => job.id).join(','), 'L0A0|0,L0A0|1,L0A0|2', 'the chunks keep their order');
	t.equal(chunked.meta.get(chunked.jobs[3].id)!.lineup, 1, 'the next job moves to the next lineup');
	t.end();
});

test('buildLeagueRunPlan: paired tag, clamping and bad input', (t) => {
	const teams = [leagueTeam(0), leagueTeam(1), leagueTeam(2)];
	const retail = buildLeagueRunPlan({ ...PLAN_BASE, teams, runnersPerTeam: 3, teamsPerRace: 3, racesPerLineup: 3, seedBase: 7, paired: false });
	const paired = buildLeagueRunPlan({ ...PLAN_BASE, teams, runnersPerTeam: 3, teamsPerRace: 3, racesPerLineup: 3, seedBase: 7, paired: true });
	t.ok(retail.jobs.every((j) => j.setupKey.includes('|retail|') && !j.setupKey.includes('|pair|')), 'retail setup keys');
	t.ok(paired.jobs.every((j) => j.setupKey.includes('|pair|') && !j.setupKey.includes('|retail|')), 'paired setup keys');
	const clamped = buildLeagueRunPlan({ ...PLAN_BASE, teams, runnersPerTeam: 3, teamsPerRace: 3, racesPerLineup: RACES_PER_LINEUP_MAX + 1, seedBase: 7 });
	t.equal(clamped.racesPerLineup, RACES_PER_LINEUP_MAX, 'races clamp at the max');
	t.equal(clamped.plannedRaces, RACES_PER_LINEUP_MAX);
	const tiny = buildLeagueRunPlan({ ...PLAN_BASE, teams, runnersPerTeam: 3, teamsPerRace: 3, racesPerLineup: 0, seedBase: 7 });
	t.equal(tiny.racesPerLineup, 1, 'zero clamps up to one');
	t.equal(tiny.plannedRaces, 1);
	const fmt = buildLeagueRunPlan({ ...PLAN_BASE, teams: [leagueTeam(0, 9), leagueTeam(1, 9)], runnersPerTeam: 9, teamsPerRace: 9, racesPerLineup: 2, seedBase: 7 });
	t.deepEqual(fmt.format, { runnersPerTeam: 9, teamsPerRace: 2 }, 'format clamps before planning');

	const unknown = new Set(['100011']);
	const skills = ['100011', '999999'];
	const skilled = [leagueTeam(0, 3, skills), leagueTeam(1, 3, skills), leagueTeam(2, 3, skills)];
	const dropped = buildLeagueRunPlan({ ...PLAN_BASE, knownSkillIds: unknown, teams: skilled, runnersPerTeam: 3, teamsPerRace: 3, racesPerLineup: 3, seedBase: 5 });
	t.equal(dropped.droppedSkills, 9, 'one unknown skill on each of the nine runners');
	for (const job of dropped.jobs) {
		const req = job.request as any;
		t.ok(req.horses.every((h: any) => h.skills.every((s: any) => s.skillId === '100011')), 'only known skills reach the engine');
	}

	t.throws(() => buildLeagueRunPlan({ ...PLAN_BASE, teams: teams.slice(0, 2), runnersPerTeam: 3, teamsPerRace: 3, racesPerLineup: 3, seedBase: 5 }), /Tick at least 3 teams/, 'too few teams');
	t.throws(() => buildLeagueRunPlan({ ...PLAN_BASE, teams: Array.from({ length: 19 }, (_, i) => leagueTeam(i)), runnersPerTeam: 1, teamsPerRace: 2, racesPerLineup: 1, seedBase: 5 }), /At most 18 teams/, 'too many ticked teams');
	t.throws(() => buildLeagueRunPlan({ ...PLAN_BASE, teams: Array.from({ length: 18 }, (_, i) => leagueTeam(i)), runnersPerTeam: 3, teamsPerRace: 4, racesPerLineup: 1, seedBase: 5 }), /over the 1,000 lineup limit/, 'too many lineups');
	t.throws(() => buildLeagueRunPlan({ ...PLAN_BASE, teams: Array.from({ length: 13 }, (_, i) => leagueTeam(i)), runnersPerTeam: 3, teamsPerRace: 3, racesPerLineup: 10000, seedBase: 5 }), /over the 2,200,000 race limit/, 'too many races');
	const short = leagueTeam(0);
	short.runners = short.runners.slice(0, 2);
	t.throws(() => buildLeagueRunPlan({ ...PLAN_BASE, teams: [short, leagueTeam(1), leagueTeam(2)], runnersPerTeam: 3, teamsPerRace: 3, racesPerLineup: 3, seedBase: 5 }), /Needs 3 umas, has 2/, 'a 2-uma team');
	const longer = leagueTeam(1);
	longer.runners = [...longer.runners, ...longer.runners.slice(0, 2).map((u) => ({ ...u, speed: u.speed + 5 }))];
	const extra = buildLeagueRunPlan({ ...PLAN_BASE, teams: [leagueTeam(0), longer, leagueTeam(2)], runnersPerTeam: 3, teamsPerRace: 3, racesPerLineup: 3, seedBase: 5 });
	t.ok(extra.jobs.every((j) => (j.request as any).horses.every((h: any) => h.speed < 1500)), 'only the first S runners race');
	const broken = leagueTeam(0);
	broken.runners[1] = { ...broken.runners[1], speed: 0 };
	t.throws(() => buildLeagueRunPlan({ ...PLAN_BASE, teams: [broken, leagueTeam(1), leagueTeam(2)], runnersPerTeam: 3, teamsPerRace: 3, racesPerLineup: 3, seedBase: 5 }), /can't run/, 'an invalid runner');
	t.end();
});

test('race import Undo restores previous ticks and keeps later user ticks', (t) => {
	const restored = restoreImportTicks(
		['a', 'b', 'c', 'q'], ['p'], ['a', 'b', 'c'], ['n'], ['a', 'b', 'c', 'p', 'q'],
	);
	t.deepEqual([...restored].sort(), ['p', 'q'], 'the import ticks go back, a previously ticked team returns, later ticks stay');
	const laterOff = restoreImportTicks(
		['a', 'b', 'q'], ['p'], ['a', 'b', 'c'], [], ['a', 'b', 'c', 'p', 'q'],
	);
	t.deepEqual([...laterOff].sort(), ['p', 'q'], 'a team ticked after the import stays ticked, an import-ticked team the user unticked stays off');
	t.deepEqual([...restoreImportTicks(['a'], [], ['a'], ['a'], [])], [], 'an added team is removed');
	t.end();
});

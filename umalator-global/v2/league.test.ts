/**
 * Team league: the pure round-robin maths, the saved team list and the
 * team-layout job builder. Real races run in league.acceptance.test.ts.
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
	LEAGUE_MAX_TEAMS, LEAGUE_TEAMS_PER_RACE, LEAGUE_TEAM_SIZE, LEAGUE_SAMPLES_DEFAULT, LEAGUE_SAMPLES_MAX,
	LEAGUE_CHANCE_WIN_RATE, lineupCount, lineups, clampSamplesPerLineup, leagueRaceCount, planLeague,
	lineupTeamOrder, lineupSlots, teamOfHorseFromSlots, newLeagueTally, addLeagueRace, wilson95,
	summarizeLeague,
} from './engines/globalsim/league';
import {
	LEAGUE_STORAGE_KEY, parseLeagueTeamData, parseLeagueTeams, loadLeagueTeams, saveLeagueTeams,
	makeLeagueTeam, leagueRivalsFromField, leagueRivalNames,
} from './league-teams';
import { buildLeagueRunPlan } from './engines/globalsim/league-run';
import type { LeagueTeam } from './league-teams';

// ── pure round-robin maths ───────────────────────────────────────────────────

test('lineupCount and lineups: every 3-team combination once', (t) => {
	t.equal(lineupCount(2), 0, 'below three teams there are no lineups');
	t.equal(lineupCount(3), 1);
	t.equal(lineupCount(4), 4);
	t.equal(lineupCount(LEAGUE_MAX_TEAMS), 220, '12 teams is 220 lineups');
	t.equal(lineupCount(13), 286, 'the engine cap is enforced by the runner, not the counter');
	t.deepEqual(lineups(4), [[0, 1, 2], [0, 1, 3], [0, 2, 3], [1, 2, 3]]);
	t.deepEqual(lineups(2), []);
	const all = lineups(12);
	t.equal(all.length, 220);
	t.equal(new Set(all.map((l) => l.join(','))).size, 220, 'no duplicate lineup');
	t.ok(all.every((l) => l[0] < l[1] && l[1] < l[2] && l[2] < 12), 'indices ascending and in range');
	t.ok(LEAGUE_CHANCE_WIN_RATE > 0.333 && LEAGUE_CHANCE_WIN_RATE < 0.334, 'chance win rate is one in three');
	t.end();
});

test('clampSamplesPerLineup and leagueRaceCount', (t) => {
	t.equal(clampSamplesPerLineup(Number.NaN), LEAGUE_SAMPLES_DEFAULT, 'a cleared field falls back to the default');
	t.equal(clampSamplesPerLineup(0), 1);
	t.equal(clampSamplesPerLineup(-5), 1);
	t.equal(clampSamplesPerLineup(100.4), 100);
	t.equal(clampSamplesPerLineup(100.6), 101);
	t.equal(clampSamplesPerLineup(LEAGUE_SAMPLES_MAX + 1), LEAGUE_SAMPLES_MAX);
	t.equal(leagueRaceCount(4, 100), 400);
	t.equal(leagueRaceCount(12, 100), 22000);
	t.equal(leagueRaceCount(2, 100), 0);
	t.equal(leagueRaceCount(4, 0), 0);
	t.end();
});

test('planLeague splits each lineup and rotates tested, Rival A and Rival B places evenly', (t) => {
	const plans = planLeague(4, 10);
	t.equal(plans.length, 4);
	for (const plan of plans) {
		t.equal(plan.counts.reduce((a, b) => a + b, 0), 10, 'counts sum to the samples');
		t.equal(Math.max(...plan.counts) - Math.min(...plan.counts), 1, 'split within one');
		t.equal(plan.testedPositions.length, 10);
		t.deepEqual([0, 1, 2].map((pos) => plan.testedPositions.filter((x) => x === pos).length), [...plan.counts], 'tested positions match the counts');
		for (let pos = 0; pos < LEAGUE_TEAMS_PER_RACE; pos++) {
			t.deepEqual(plan.orders[pos], lineupTeamOrder(plan.teams, pos), 'orders are the cyclic local orders');
			t.equal(plan.orders[pos][0], plan.teams[pos], 'the tested team heads its order');
			t.deepEqual([...plan.orders[pos]].sort((a, b) => a - b), [...plan.teams], 'the order holds the same three teams');
		}
	}
	t.deepEqual(planLeague(2, 100), [], 'fewer than three teams has no plan');

	// Every team holds each local place (tested, Rival A, Rival B) within one
	// sample of its fair share, for every team count and sample count.
	let checked = 0;
	for (let n = 3; n <= LEAGUE_MAX_TEAMS; n++) {
		for (const samples of [1, 2, 3, 4, 5, 7, 8, 10, 11, 20, 100, 101, 999, LEAGUE_SAMPLES_MAX]) {
			const all = planLeague(n, samples);
			t.equal(all.length, lineupCount(n), `n=${n} has every lineup`);
			const local = Array.from({ length: n }, () => [0, 0, 0]);
			const tested = new Array(n).fill(0);
			for (const plan of all) {
				for (let pos = 0; pos < LEAGUE_TEAMS_PER_RACE; pos++) {
					const order = plan.orders[pos];
					for (let role = 0; role < LEAGUE_TEAM_SIZE; role++) local[order[role]][role] += plan.counts[pos];
					tested[order[0]] += plan.counts[pos];
				}
			}
			const teamRaces = samples * ((n - 1) * (n - 2) / 2);
			const lo = Math.floor(teamRaces / 3);
			const hi = Math.ceil(teamRaces / 3);
			for (let team = 0; team < n; team++) {
				t.equal(tested[team], local[team][0], `n=${n} samples=${samples} team ${team} tested counts are local0`);
				t.equal(local[team].reduce((a, b) => a + b, 0), teamRaces, `n=${n} samples=${samples} team ${team} races add up`);
				for (const role of [0, 1, 2]) {
					if (local[team][role] < lo || local[team][role] > hi) {
						t.fail(`n=${n} samples=${samples} team ${team} role ${role}: ${local[team][role]} outside [${lo}, ${hi}] (${local[team].join('/')})`);
					}
				}
			}
			checked++;
		}
	}
	t.pass(`checked ${checked} team/sample setups`);
	t.end();
});

test('lineupTeamOrder and lineupSlots: tested team first, then two rivals, runner 0 tested', (t) => {
	t.deepEqual(lineupTeamOrder([0, 1, 2], 0), [0, 1, 2]);
	t.deepEqual(lineupTeamOrder([0, 1, 2], 1), [1, 2, 0]);
	t.deepEqual(lineupTeamOrder([0, 1, 2], 2), [2, 0, 1]);
	t.deepEqual(lineupTeamOrder([0, 1, 2], 4), [1, 2, 0], 'the position wraps');
	for (const saved of lineups(6)) {
		for (let pos = 0; pos < LEAGUE_TEAMS_PER_RACE; pos++) {
			const order = lineupTeamOrder(saved, pos);
			t.deepEqual([...order].sort((a, b) => a - b), [...saved], 'same three teams');
			t.equal(order[0], saved[pos], 'the tested team heads the order');
		}
	}
	const slots = lineupSlots([4, 2, 0]);
	t.equal(slots.length, 9);
	t.deepEqual(slots, [
		{ team: 4, runner: 0 }, { team: 4, runner: 1 }, { team: 4, runner: 2 },
		{ team: 2, runner: 0 }, { team: 2, runner: 1 }, { team: 2, runner: 2 },
		{ team: 0, runner: 0 }, { team: 0, runner: 1 }, { team: 0, runner: 2 },
	]);
	t.deepEqual(slots.map((s) => s.team), [4, 4, 4, 2, 2, 2, 0, 0, 0], 'slots are grouped by team');
	t.end();
});

test('teamOfHorseFromSlots maps horse order through slots to teams', (t) => {
	const teamOfSlot = [0, 0, 0, 1, 1, 1, 2, 2, 2];
	t.deepEqual(teamOfHorseFromSlots([0, 3, 6, 1, 4, 7, 2, 5, 8], teamOfSlot), [0, 1, 2, 0, 1, 2, 0, 1, 2]);
	t.deepEqual(teamOfHorseFromSlots([8, 7, 6, 5, 4, 3, 2, 1, 0], teamOfSlot), [2, 2, 2, 1, 1, 1, 0, 0, 0]);
	t.deepEqual(teamOfHorseFromSlots([0, 1, 2, 3, 4, 5, 6, 7, 8], [5, 5, 5, 3, 3, 3, 1, 1, 1]), [5, 5, 5, 3, 3, 3, 1, 1, 1]);
	t.equal(teamOfHorseFromSlots([0, 1, 2], teamOfSlot), null, 'short slot map');
	t.equal(teamOfHorseFromSlots([0, 1, 2, 3, 4, 5, 6, 7, 8], [0, 0, 0]), null, 'short team map');
	t.equal(teamOfHorseFromSlots([0, 1, 2, 3, 4, 5, 6, 7, 9], teamOfSlot), null, 'slot out of range');
	t.equal(teamOfHorseFromSlots([0, 1, 2, 3, 4, 5, 6, 7, -1], teamOfSlot), null, 'negative slot');
	t.equal(teamOfHorseFromSlots([0, 1, 2, 3, 4, 5, 6, 7, 1.5], teamOfSlot), null, 'fractional slot');
	t.equal(teamOfHorseFromSlots([0, 1, 2, 3, 4, 5, 6, 7, 8], [0, -1, 0, 1, 1, 1, 2, 2, 2]), null, 'negative team');
	t.end();
});

// ── tally, standings and confidence intervals ───────────────────────────────

const standardHorses = [0, 0, 0, 1, 1, 1, 2, 2, 2];
const fieldOf = (orders: number[]): { finishOrder: number | null }[] => orders.map((finishOrder) => ({ finishOrder }));

test('addLeagueRace counts wins, best/all places and head-to-head from the field record', (t) => {
	const tally = newLeagueTally(3);
	t.ok(addLeagueRace(tally, fieldOf([0, 1, 2, 3, 4, 5, 6, 7, 8]), standardHorses), 'race 1');
	t.ok(addLeagueRace(tally, fieldOf([3, 4, 5, 0, 1, 2, 6, 7, 8]), standardHorses), 'race 2');
	t.ok(addLeagueRace(tally, fieldOf([0, 1, 2, 6, 7, 8, 3, 4, 5]), standardHorses), 'race 3');
	t.equal(tally.races, 3);
	t.deepEqual(tally.teamRaces, [3, 3, 3]);
	t.deepEqual(tally.teamWins, [2, 1, 0], 'team 0 won twice, team 1 once');
	t.deepEqual(tally.bestPlaceSum, [6, 12, 18], '1-based best places sum');
	t.deepEqual(tally.placeSum, [27, 45, 63], '1-based all-runner places sum');

	const summary = summarizeLeague(tally);
	t.equal(summary.races, 3);
	t.deepEqual(summary.standings.map((r) => r.team), [0, 1, 2], 'sorted by win rate');
	t.deepEqual(summary.standings.map((r) => r.rank), [1, 2, 3]);
	t.deepEqual(summary.standings.map((r) => r.wins), [2, 1, 0]);
	t.deepEqual(summary.standings.map((r) => r.races), [3, 3, 3]);
	t.deepEqual(summary.standings[0].ci95, wilson95(2, 3), 'win rate CI is Wilson');
	t.ok(Math.abs(summary.standings[0].winRate - 2 / 3) < 1e-12);
	t.deepEqual(summary.standings.map((r) => r.avgBestPlace), [2, 4, 6], 'average best-runner place');
	t.deepEqual(summary.standings.map((r) => r.avgPlace), [3, 5, 7], 'average place of all three');

	const h2h = summary.headToHead;
	t.deepEqual(h2h.met, [[0, 3, 3], [3, 0, 3], [3, 3, 0]], 'every pair met three times');
	t.deepEqual(h2h.ahead, [[0, 2, 3], [1, 0, 2], [0, 1, 0]], 'best runner ahead counts');
	t.deepEqual(h2h.share[0], [NaN, 2 / 3, 1], 'share is ahead / met');
	t.deepEqual(h2h.share[1], [1 / 3, NaN, 2 / 3]);
	t.deepEqual(h2h.share[2], [0, 1 / 3, NaN]);
	t.equal(h2h.share.reduce((n, row) => n + row.filter((v) => !Number.isNaN(v)).length, 0), 6, 'six ordered pairs');
	t.end();
});

test('addLeagueRace reads places from horse order, not team order', (t) => {
	const tally = newLeagueTally(3);
	const teamOfHorse = [1, 0, 2, 0, 1, 2, 0, 1, 2];
	t.ok(addLeagueRace(tally, fieldOf([0, 1, 2, 3, 4, 5, 6, 7, 8]), teamOfHorse));
	t.deepEqual(tally.teamRaces, [1, 1, 1]);
	t.deepEqual(tally.teamWins, [0, 1, 0], 'the horse that finished first is on team 1, not team 0');
	t.deepEqual(tally.bestPlaceSum, [2, 1, 3], 'team 0 best 2nd, team 1 best 1st, team 2 best 3rd');
	t.deepEqual(tally.placeSum, [13, 14, 18]);
	t.deepEqual(tally.ahead, [[0, 0, 1], [1, 0, 1], [0, 0, 0]]);
	t.deepEqual(tally.met, [[0, 1, 1], [1, 0, 1], [1, 1, 0]]);
	t.end();
});

test('addLeagueRace rejects a race unless its field record is complete and distinct', (t) => {
	const before = newLeagueTally(3);
	const bad: [string, unknown, unknown][] = [
		['missing field', null, standardHorses],
		['short field', fieldOf([0, 1, 2, 3, 4, 5, 6, 7]), standardHorses],
		['missing finish', [0, 1, 2, 3, 4, 5, 6, 7, { finishOrder: null }], standardHorses],
		['duplicate place', fieldOf([0, 1, 2, 3, 4, 5, 6, 7, 7]), standardHorses],
		['out-of-range place', fieldOf([0, 1, 2, 3, 4, 5, 6, 7, 9]), standardHorses],
		['fractional place', [0, 1, 2, 3, 4, 5, 6, 7, { finishOrder: 1.5 }], standardHorses],
		['missing team', null, [0, 0, 0, 1, 1, 1, 2, 2]],
		['two teams', fieldOf([0, 1, 2, 3, 4, 5, 6, 7, 8]), [0, 0, 0, 0, 1, 1, 1, 1, 1]],
		['uneven teams', fieldOf([0, 1, 2, 3, 4, 5, 6, 7, 8]), [0, 0, 0, 0, 1, 1, 2, 2, 2]],
		['unknown team', fieldOf([0, 1, 2, 3, 4, 5, 6, 7, 8]), [0, 0, 0, 1, 1, 1, 2, 2, 3]],
		['fractional team', fieldOf([0, 1, 2, 3, 4, 5, 6, 7, 8]), [0, 0, 0, 1, 1, 1, 2, 2, 2.5]],
	];
	for (const [name, field, teamOfHorse] of bad) {
		const tally = newLeagueTally(3);
		t.notOk(addLeagueRace(tally, field as any, teamOfHorse as any), name);
		t.equal(tally.races, 0, `${name}: nothing counted`);
		t.deepEqual(tally.teamWins, [0, 0, 0], `${name}: no wins`);
		t.deepEqual(tally.ahead, [[0, 0, 0], [0, 0, 0], [0, 0, 0]], `${name}: no head-to-head`);
	}
	t.deepEqual(before.teamRaces, [0, 0, 0]);
	t.end();
});

test('summarizeLeague breaks win-rate ties by places and keeps unraced teams last', (t) => {
	const tally = newLeagueTally(5);
	// Race 1 (teams 0, 2, 3): team 0 places 1, 2, 9; team 3 places 3, 4, 5; team 2 places 6, 7, 8.
	t.ok(addLeagueRace(tally, fieldOf([0, 1, 8, 5, 6, 7, 2, 3, 4]), [0, 0, 0, 2, 2, 2, 3, 3, 3]));
	// Race 2 (teams 1, 2, 3): team 1 places 1, 8, 9; team 3 places 2, 3, 4; team 2 places 5, 6, 7.
	t.ok(addLeagueRace(tally, fieldOf([0, 7, 8, 4, 5, 6, 1, 2, 3]), [1, 1, 1, 2, 2, 2, 3, 3, 3]));
	const snapshot = JSON.stringify(tally);
	const summary = summarizeLeague(tally);
	t.equal(JSON.stringify(tally), snapshot, 'summarizeLeague does not mutate the tally');
	t.deepEqual(summary.standings.map((r) => r.team), [0, 1, 3, 2, 4], 'win rate, then best-runner place, then team place, then unraced');
	t.deepEqual(summary.standings.map((r) => r.rank), [1, 2, 3, 4, 5]);
	t.equal(summary.standings[0].winRate, 1);
	t.equal(summary.standings[1].winRate, 1);
	t.equal(Number.isNaN(summary.standings[4].avgBestPlace), true, 'no races has no average');
	t.equal(Number.isNaN(summary.standings[4].ci95[0]), true, 'and no interval');
	t.equal(summary.standings[4].races, 0);
	t.equal(summary.standings[3].avgBestPlace, 5.5);
	t.ok(Math.abs(summary.standings[3].avgPlace - 6.5) < 1e-12);
	t.equal(summary.standings[2].avgBestPlace, 2.5);
	t.ok(Math.abs(summary.standings[2].avgPlace - 3.5) < 1e-12);
	t.equal(summary.headToHead.share[0][4], NaN, 'teams that never met have no share');
	t.equal(summary.headToHead.met[0][4], 0);
	t.equal(summary.headToHead.share[3][2], 1, 'team 3 beat team 2 in both meetings');
	t.equal(summary.headToHead.share[2][3], 0);
	t.end();
});

test('wilson95: bounds, extremes and no races', (t) => {
	const close = (a: number, b: number, msg: string) => t.ok(Math.abs(a - b) <= 0.001, `${msg}: ${a.toFixed(4)} vs ${b.toFixed(4)}`);
	close(wilson95(2, 3)[0], 0.207655, '2 of 3 low');
	close(wilson95(2, 3)[1], 0.938510, '2 of 3 high');
	close(wilson95(1, 3)[0], 0.061490, '1 of 3 low');
	close(wilson95(1, 3)[1], 0.792345, '1 of 3 high');
	close(wilson95(0, 10)[0], 0, 'no wins low');
	close(wilson95(0, 10)[1], 0.277540, 'no wins high');
	close(wilson95(10, 10)[0], 0.722460, 'all wins low');
	close(wilson95(10, 10)[1], 1, 'all wins high');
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

// ── saved teams ──────────────────────────────────────────────────────────────

const uma = (over: Partial<UmaState> = {}): UmaState => ({ ...defaultUmaState, ...over });

test('parseLeagueTeamData takes exactly 3 valid runners and cleans the name', (t) => {
	const runners = [uma({ speed: 1100 }), uma({ speed: 1200 }), uma({ speed: 1300 })];
	const ok = parseLeagueTeamData({ name: '  My team  ', runners });
	t.ok(ok);
	t.equal(ok!.name, 'My team');
	t.deepEqual(ok!.runners.map((u) => u.speed), [1100, 1200, 1300], 'runners round-trip');
	t.equal(parseLeagueTeamData({ name: 'x', runners: runners.slice(0, 2) }), null, '2 runners');
	t.equal(parseLeagueTeamData({ name: 'x', runners: [...runners, uma()] }), null, '4 runners');
	t.equal(parseLeagueTeamData({ name: 'x', runners: [runners[0], runners[1], { speed: 'fast' }] }), null, 'a bad runner');
	t.equal(parseLeagueTeamData({ name: 'x' }), null, 'no runners');
	t.equal(parseLeagueTeamData(null), null);
	t.equal(parseLeagueTeamData('team'), null);
	t.equal(parseLeagueTeamData({ name: '', runners })!.name, 'Team', 'empty name falls back');
	t.equal(parseLeagueTeamData({ runners })!.name, 'Team', 'missing name falls back');
	t.equal(parseLeagueTeamData({ name: 'N'.repeat(200), runners })!.name.length, 60, 'name capped at 60');
	t.end();
});

test('the league store keeps valid entries and drops the rest', (t) => {
	const mem = new Map<string, string>();
	(globalThis as any).localStorage = {
		getItem: (k: string) => mem.get(k) ?? null,
		setItem: (k: string, v: string) => { mem.set(k, v); },
	};
	const runners = [uma({ speed: 1100 }), uma({ speed: 1200 }), uma({ speed: 1300 })];
	t.deepEqual(loadLeagueTeams(), [], 'empty storage');
	t.ok(saveLeagueTeams([{ id: 'abc', name: 'A', runners }]));
	const raw = JSON.parse(mem.get(LEAGUE_STORAGE_KEY)!);
	raw.push(
		{ id: 'bad', name: 'B', runners: [] },
		{ id: 'abc', name: 'dup', runners },
		{ id: 'X!', name: 'C', runners },
		{ id: 'constructor', name: 'D', runners },
		{ id: '__proto__', name: 'E', runners },
		{ id: 'ok2', name: 'F', runners },
	);
	mem.set(LEAGUE_STORAGE_KEY, JSON.stringify(raw));
	const loaded = loadLeagueTeams();
	t.deepEqual(loaded.map((x) => x.id), ['abc', 'constructor', 'ok2'], 'short, duplicate, odd and proto ids dropped');
	t.deepEqual(loaded[0].runners.map((u) => u.speed), [1100, 1200, 1300], 'runners round-trip');
	t.equal(loaded[1].name, 'D', 'a userId-like id is data, not a lookup key');
	mem.set(LEAGUE_STORAGE_KEY, '{not json');
	t.deepEqual(loadLeagueTeams(), [], 'corrupt storage');
	mem.set(LEAGUE_STORAGE_KEY, '{"id":"x"}');
	t.deepEqual(loadLeagueTeams(), [], 'not an array');
	t.deepEqual(parseLeagueTeams([{ id: 'z', name: 'Z', runners }]).map((x) => x.id), ['z']);
	t.end();
});

test('makeLeagueTeam: unique id and name, copied runners, cleared forced positions', (t) => {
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
	t.throws(() => makeLeagueTeam(existing, 'bad', runners.slice(0, 2)), /exactly 3 runners/, 'wrong runner count');
	t.end();
});

test('leagueRivalsFromField: Rival A and B rows by activeTeamTags', (t) => {
	const fieldRunners = ((mobPresets as any).default.runners as any[]).map((r, i) => ({ ...mobRunnerToUma(r), speed: 1000 + i }));
	// Random gate / no tags: rows 3-5 are Rival A and 6-8 Rival B (runners 2-4 and 5-7).
	const rows = leagueRivalsFromField({ runners: fieldRunners }, false)!;
	t.deepEqual(rows.rivalA.map((u) => u.speed), [1002, 1003, 1004], 'Rival A is field runners 3, 4, 5');
	t.deepEqual(rows.rivalB.map((u) => u.speed), [1005, 1006, 1007], 'Rival B is field runners 6, 7, 8');
	t.deepEqual(leagueRivalsFromField({ runners: fieldRunners }, true), rows, 'a field without tags uses its rows with a fixed gate too');
	// A saved field's own tags apply only with a fixed gate.
	const tagged = { runners: fieldRunners, teams: [1, 1, 1, 0, 0, 2, 2, 2] as [0 | 1 | 2, 0 | 1 | 2, 0 | 1 | 2, 0 | 1 | 2, 0 | 1 | 2, 0 | 1 | 2, 0 | 1 | 2, 0 | 1 | 2] };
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

test('leagueRivalNames: Rival A and Rival B names, unique and within 60 characters', (t) => {
	t.deepEqual(leagueRivalNames('My field', []), ['My field · Rival A', 'My field · Rival B']);
	t.deepEqual(leagueRivalNames('My field', ['My field · Rival A']), ['My field · Rival A (2)', 'My field · Rival B']);
	t.deepEqual(leagueRivalNames('', []), ['Field · Rival A', 'Field · Rival B']);
	const [a, b] = leagueRivalNames('N'.repeat(80), []);
	t.ok(a.length <= 60 && b.length <= 60, 'capped at 60');
	t.ok(a.endsWith(' · Rival A') && b.endsWith(' · Rival B'), 'the rival label survives the cap');
	t.end();
});

// ── team-layout jobs ─────────────────────────────────────────────────────────

// Distinct per runner and inside the engine's [1, 2000] for all 12 teams.
const speedOf = (team: number, runner: number) => 800 + team * 80 + runner * 10;

function leagueTeam(i: number, skills: string[] = []): LeagueTeam {
	return {
		id: `t${i}`,
		name: `Team ${i + 1}`,
		runners: [0, 1, 2].map((r) => uma({ speed: speedOf(i, r), skills })),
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

test('buildLeagueRunPlan: one team-layout race per sample, field records on, variant 0 only', (t) => {
	const teams = [leagueTeam(0), leagueTeam(1), leagueTeam(2), leagueTeam(3)];
	const plan = buildLeagueRunPlan({ ...PLAN_BASE, teams, samplesPerLineup: 6, seedBase: 20261217, paired: false });
	t.equal(plan.lineups.length, 4, '4 teams make 4 lineups');
	t.equal(plan.samplesPerLineup, 6);
	t.equal(plan.plannedRaces, 24);
	t.equal(plan.seeds.length, 24);
	t.equal(plan.droppedSkills, 0);
	const jobSeeds = plan.jobs.flatMap((j) => j.seeds).sort((a, b) => a - b);
	t.equal(jobSeeds.length, 24, 'every planned race is in exactly one job');
	t.deepEqual(jobSeeds, [...plan.seeds].sort((a, b) => a - b), 'the seeds are the planned seed list');
	t.equal(new Set(plan.jobs.map((j) => j.id)).size, plan.jobs.length, 'job ids are unique');
	t.equal(plan.meta.size, plan.jobs.length, 'every job has metadata');

	const testedCounts = new Array(4).fill(0);
	const roleCounts = Array.from({ length: 4 }, () => [0, 0, 0]);
	for (const job of plan.jobs) {
		const req = job.request as any;
		const meta = plan.meta.get(job.id)!;
		const lineup = plan.lineups[meta.lineup];
		const order = lineup.orders[meta.testedPosition];
		const slots = lineupSlots(order);
		t.equal(req.fieldRecord, true, 'the request asks for field records');
		t.equal(req.horses.length, 9, '9 runners');
		t.equal(req.horses.filter((h: any) => h.teamId === 1).length, 3, 'the tested team has 3 runners');
		t.equal(req.horses.filter((h: any) => h.teamId === 2).length, 3, 'Rival A has 3 runners');
		t.equal(req.horses.filter((h: any) => h.teamId === 3).length, 3, 'Rival B has 3 runners');
		t.equal(req.horses[req.playerHorseIndex].teamId, 1, 'the tested runner is on team 1');
		t.ok(job.id.startsWith(`L${meta.lineup}T${meta.testedPosition}|0|`), 'only the first variant is kept');
		t.equal(job.mode, 'compact');
		t.equal(meta.teamOfHorse.length, 9);
		const slotOf = (job as any).slotOf as number[];
		t.equal(slotOf.length, 9, 'the job carries its slot map');
		req.horses.forEach((h: any, hi: number) => {
			const slot = slots[slotOf[hi]];
			t.equal(h.speed, speedOf(slot.team, slot.runner), `horse ${hi} is the slot's runner`);
			t.equal(h.teamId, [...new Set([order[0], order[1], order[2]])].indexOf(slot.team) + 1, `horse ${hi} carries its local team tag`);
			t.equal(meta.teamOfHorse[hi], slot.team, `horse ${hi} maps to its global team`);
		});
		t.equal(req.horses[req.playerHorseIndex].speed, speedOf(order[0], 0), 'runner 0 of the tested team holds slot 0');
		t.equal(meta.teamOfHorse[req.playerHorseIndex], order[0], 'and is on the tested team');
		// Count each job's samples by tested team and by local role for the rotation check.
		testedCounts[order[0]] += job.seeds.length;
		for (let role = 0; role < 3; role++) roleCounts[order[role]][role] += job.seeds.length;
	}
	// 4 teams, 6 samples: each team races 18 times and holds each local place 6 times.
	for (let teamIdx = 0; teamIdx < 4; teamIdx++) {
		t.equal(testedCounts[teamIdx], 6, `team ${teamIdx + 1} tested 6 times`);
		t.deepEqual(roleCounts[teamIdx], [6, 6, 6], `team ${teamIdx + 1} tested, Rival A and Rival B 6 times each`);
	}
	t.end();
});

test('buildLeagueRunPlan: paired mode changes the setup tag and samples clamp to the cap', (t) => {
	const teams = [leagueTeam(0), leagueTeam(1), leagueTeam(2)];
	const retail = buildLeagueRunPlan({ ...PLAN_BASE, teams, samplesPerLineup: 3, seedBase: 7, paired: false });
	const paired = buildLeagueRunPlan({ ...PLAN_BASE, teams, samplesPerLineup: 3, seedBase: 7, paired: true });
	t.ok(retail.jobs.every((j) => j.setupKey.includes('|retail|') && !j.setupKey.includes('|pair|')), 'retail setup keys');
	t.ok(paired.jobs.every((j) => j.setupKey.includes('|pair|') && !j.setupKey.includes('|retail|')), 'paired setup keys');
	const clamped = buildLeagueRunPlan({ ...PLAN_BASE, teams, samplesPerLineup: LEAGUE_SAMPLES_MAX + 1, seedBase: 7 });
	t.equal(clamped.samplesPerLineup, LEAGUE_SAMPLES_MAX, 'samples clamp at the max');
	t.equal(clamped.plannedRaces, lineupCount(3) * LEAGUE_SAMPLES_MAX);
	const tiny = buildLeagueRunPlan({ ...PLAN_BASE, teams, samplesPerLineup: 0, seedBase: 7 });
	t.equal(tiny.samplesPerLineup, 1, 'zero clamps up to one');
	t.equal(tiny.plannedRaces, 1);
	t.end();
});

test('buildLeagueRunPlan: 12 teams build all 220 lineups and every race has three teams of three', (t) => {
	const teams = Array.from({ length: 12 }, (_, i) => leagueTeam(i));
	const plan = buildLeagueRunPlan({ ...PLAN_BASE, teams, samplesPerLineup: 1, seedBase: 99 });
	t.equal(plan.lineups.length, 220);
	t.equal(plan.plannedRaces, 220);
	const seeds = plan.jobs.flatMap((j) => j.seeds);
	t.equal(seeds.length, 220);
	t.equal(new Set(seeds).size, 220, 'no race runs twice');
	const tested = new Array(12).fill(0);
	for (const job of plan.jobs) {
		const meta = plan.meta.get(job.id)!;
		const order = plan.lineups[meta.lineup].orders[meta.testedPosition];
		tested[order[0]] += job.seeds.length;
		const teamsInField = new Set(meta.teamOfHorse);
		t.equal(teamsInField.size, 3, 'three teams in the race');
		t.equal(meta.teamOfHorse.length, 9);
	}
	// 220 samples across 12 teams: 18 or 19 tested slots each, 55 races each.
	const total = tested.reduce((a, b) => a + b, 0);
	t.equal(total, 220);
	t.ok(Math.max(...tested) - Math.min(...tested) <= 1, `tested slots within one: ${tested.join(',')}`);
	t.end();
});

test('buildLeagueRunPlan: unknown skills are left out and counted, bad input is refused', (t) => {
	const known = new Set(['100011']);
	const skills = ['100011', '999999'];
	const teams = [leagueTeam(0, skills), leagueTeam(1, skills), leagueTeam(2, skills)];
	const plan = buildLeagueRunPlan({ ...PLAN_BASE, knownSkillIds: known, teams, samplesPerLineup: 3, seedBase: 5 });
	t.equal(plan.droppedSkills, 9, 'one unknown skill on each of the nine runners');
	for (const job of plan.jobs) {
		const req = job.request as any;
		t.ok(req.horses.every((h: any) => h.skills.every((s: any) => s.skillId === '100011')), 'only known skills reach the engine');
	}
	t.throws(() => buildLeagueRunPlan({ ...PLAN_BASE, teams: teams.slice(0, 2), samplesPerLineup: 3, seedBase: 5 }), /at least 3 teams/, 'too few teams');
	t.throws(() => buildLeagueRunPlan({ ...PLAN_BASE, teams: Array.from({ length: 13 }, (_, i) => leagueTeam(i)), samplesPerLineup: 1, seedBase: 5 }), /at most 12 teams/, 'too many teams');
	const short = leagueTeam(0);
	short.runners = short.runners.slice(0, 2);
	t.throws(() => buildLeagueRunPlan({ ...PLAN_BASE, teams: [short, leagueTeam(1), leagueTeam(2)], samplesPerLineup: 3, seedBase: 5 }), /exactly 3 runners/, 'a 2-runner team');
	const broken = leagueTeam(0);
	broken.runners[1] = { ...broken.runners[1], speed: 0 };
	t.throws(() => buildLeagueRunPlan({ ...PLAN_BASE, teams: [broken, leagueTeam(1), leagueTeam(2)], samplesPerLineup: 3, seedBase: 5 }), /can't run/, 'an invalid runner');
	t.end();
});

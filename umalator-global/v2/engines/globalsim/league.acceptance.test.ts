/**
 * Team mode acceptance: the lineups on the real engine (globalsim-wasm pkg, real
 * course geometry), driven through the same worker bridge as
 * compare.acceptance.test.ts.
 *
 * Run: npm run test:league-acceptance
 */
// HorseDefTypes' Record defaults read this esbuild-time constant (see adapter.test.ts).
(globalThis as any).CC_GLOBAL = true;

import test from 'tape';
import fs from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';

import { GroundCondition, Weather, Season, Time } from '../../../../uma-skill-tools/RaceParameters';
import type { WorkerFactory, WorkerLike } from './pool';
import { createGlobalsimWorkerCore, WasmApi } from './workerCore';
import { runGlobalsimLeague, buildLeagueRunPlan, LeagueResults } from './league-run';
import { lineupCount, wilson95 } from './league';
import { defaultUmaState } from '../../uma-state';
import type { UmaState } from '../../uma-state';
import type { LeagueTeam } from '../../league-teams';

const repoRoot = path.resolve(__dirname, '../../../../');
const pkgDir = path.join(repoRoot, 'globalsim-wasm', 'pkg');
const geomDir = path.join(repoRoot, 'vendor', 'GlobalSim', 'data', 'course_geometry');
const courseIds: string[] = Object.keys(require(path.join(repoRoot, 'vendor/GlobalSim/data/course_data.json')));
const mergedTable = require(path.join(repoRoot, 'globalsim/skills.json'));
const knownSkillIds = new Set<string>(Object.keys(mergedTable));

let instances = 0;
async function loadPkgFresh(): Promise<WasmApi> {
	// import() through Function so ts-node keeps it native and each bridge gets its own wasm instance.
	const dynImport = new Function('u', 'return import(u)') as (u: string) => Promise<any>;
	const mod = await dynImport(pathToFileURL(path.join(pkgDir, 'globalsim_wasm.js')).href + `?w=${instances++}`);
	const init = mod.default ?? mod.init;
	await init({ module_or_path: fs.readFileSync(path.join(pkgDir, 'globalsim_wasm_bg.wasm')) });
	return {
		register_geometry: (courseId: number, jsonText: string) => mod.register_geometry(courseId, jsonText),
		PreparedRace: mod.PreparedRace,
		setSkillTable: (text: string) => mod.set_skill_table(text),
	};
}

function bridgeFactory(): WorkerFactory {
	return (): WorkerLike => {
		const msgCbs: ((e: { data: any }) => void)[] = [];
		let dead = false;
		const core = createGlobalsimWorkerCore({
			postMessage: (m) => queueMicrotask(() => { if (!dead) for (const cb of msgCbs) cb({ data: m }); }),
			loadWasm: loadPkgFresh,
			fetchText: (url) => fs.promises.readFile(path.join(geomDir, path.basename(url)), 'utf8'),
		});
		return {
			postMessage: (m: any) => queueMicrotask(() => { if (!dead) core.onMessage(m); }),
			addEventListener: (type: string, cb: any) => { if (type === 'message') msgCbs.push(cb); },
			terminate: () => { dead = true; },
		};
	};
}

function runRequest(request: any, seeds: number[]): Promise<any[]> {
	return new Promise((resolve, reject) => {
		const core = createGlobalsimWorkerCore({
			postMessage: (m: any) => queueMicrotask(() => {
				if (m.type === 'prepared') {
					if (!m.ok) reject(new Error(`prepare failed: ${m.error}`));
					else core.onMessage({ type: 'run', jobId: 'j1', seeds, mode: 'compact' });
				} else if (m.type === 'chunk') {
					if (m.ok) resolve(m.records);
					else reject(new Error(`chunk failed: ${m.error}`));
				}
			}),
			loadWasm: loadPkgFresh,
			fetchText: (url) => fs.promises.readFile(path.join(geomDir, path.basename(url)), 'utf8'),
		});
		core.onMessage({ type: 'skillData', skillData: mergedTable });
		core.onMessage({ type: 'prepare', id: 'p1', setupKey: 'k1', request, trackSkillId: undefined, secondPlayerIndex: -1, distance: 2000 });
	});
}

const uma = (over: Partial<UmaState>): UmaState => ({ ...defaultUmaState, ...over });

/** Team 0 is far stronger than the rest, so the ranking has a known top. */
function teams(): LeagueTeam[] {
	const stats = [
		{ speed: 1800, stamina: 1200, power: 1500, guts: 900, wisdom: 1300 },
		{ speed: 1100, stamina: 900, power: 900, guts: 500, wisdom: 800 },
		{ speed: 1050, stamina: 900, power: 900, guts: 500, wisdom: 800 },
		{ speed: 1000, stamina: 900, power: 900, guts: 500, wisdom: 800 },
	];
	const styles: UmaState['strategy'][] = ['Nige', 'Senkou', 'Sasi'];
	return stats.map((s, i) => ({
		id: `t${i}`,
		name: `Team ${i + 1}`,
		runners: styles.map((strategy) => uma({ ...s, strategy, skills: [] })),
	}));
}

const SAMPLES = 9;

function runInput(seedBase: number) {
	return {
		teams: teams(),
		runnersPerTeam: 3,
		teamsPerRace: 3,
		racesPerLineup: SAMPLES,
		seedBase,
		courseId: '10504',
		distance: 2000,
		ground: GroundCondition.Good,
		weather: Weather.Sunny,
		season: Season.Spring,
		time: Time.Midday,
		knownSkillIds,
		skillData: mergedTable,
		courseIds,
		paired: false,
		threads: 2,
		workerFactory: bridgeFactory(),
	};
}

test('Team mode on the real engine: every race counted, counts add up, the strong team leads', async (t) => {
	let progress = 0;
	const res: LeagueResults = await runGlobalsimLeague({ ...runInput(20261217), onProgress: () => { progress++; } });
	const planned = lineupCount(4, 3) * SAMPLES;
	t.equal(res.lineups, 4, '4 teams make 4 lineups');
	t.equal(res.plannedRaces, planned);
	t.equal(res.countedRaces, planned, 'every race produced a full field record');
	t.equal(res.skippedRaces, 0);
	t.deepEqual(res.jobErrors, []);
	t.ok(progress >= 1, 'progress was reported');
	t.equal(res.runnersPerTeam, 3);
	t.equal(res.teamsPerRace, 3);
	t.equal(res.runners.length, 4);
	const wins = res.standings.reduce((n, r) => n + r.wins, 0);
	t.equal(wins, planned, 'every race has exactly one winning team');
	// 4 teams: each sits in 3 of the 4 lineups.
	t.ok(res.standings.every((r) => r.races === 3 * SAMPLES), 'each team raced 3 lineups');
	for (let team = 0; team < 4; team++) {
		t.equal(res.runners[team].length, 3, 'three runner tallies per team');
		for (let runner = 0; runner < 3; runner++) {
			const tally = res.runners[team][runner];
			t.equal(tally.races, 3 * SAMPLES, 'every runner raced every team race');
			t.equal(tally.placing.reduce((a, b) => a + b, 0), 3 * SAMPLES, 'every runner has one place per race');
		}
	}
	for (let x = 0; x < 4; x++) {
		for (let y = 0; y < 4; y++) {
			if (x === y) continue;
			const met = res.headToHead.met[x][y];
			t.equal(met, 2 * SAMPLES, `teams ${x + 1} and ${y + 1} met in 2 lineups`);
			t.equal(res.headToHead.ahead[x][y] + res.headToHead.ahead[y][x], met, `teams ${x + 1}/${y + 1}: one of them is ahead every race`);
		}
	}
	t.equal(res.standings[0].team, 0, 'the strong team ranks first');
	t.ok(res.standings[0].winRate > 0.6, `the strong team wins most races (${res.standings[0].winRate.toFixed(2)})`);
	t.end();
});

test('Team mode on the real engine: the same seeds give the same standings and runner numbers', async (t) => {
	const a = await runGlobalsimLeague(runInput(777));
	const b = await runGlobalsimLeague(runInput(777));
	t.deepEqual(a.standings, b.standings, 'standings repeat');
	t.deepEqual(a.headToHead, b.headToHead, 'head-to-head repeats');
	t.deepEqual(a.runners, b.runners, 'runner tallies repeat');
	t.end();
});

test('which horse is the player changes no place and no activation', async (t) => {
	const teamsFour = [0, 1, 2, 3].map((i) => ({
		id: `t${i}`,
		name: `Team ${i + 1}`,
		runners: [0, 1, 2].map((r) => uma({ speed: 800 + i * 80 + r * 10, skills: ['200331', '100011'], strategy: ['Nige', 'Senkou', 'Sasi'][r] as UmaState['strategy'] })),
	}));
	const plan = buildLeagueRunPlan({
		...runInput(913), teams: teamsFour, racesPerLineup: 2, seedBase: 913, skillData: mergedTable,
	});
	const job = plan.jobs[0];
	const base = job.request as any;
	const results: any[][] = [];
	for (let player = 0; player < base.horses.length; player++) {
		const records = await runRequest({ ...base, playerHorseIndex: player }, job.seeds);
		results.push(records.map((r) => r.field));
	}
	for (let player = 1; player < results.length; player++) {
		t.deepEqual(results[player], results[0], `player index ${player} gives the same places and activations as 0`);
	}
	t.end();
});

/** K identical teams of S identical runners, so every team has the same chance 1/K. */
function identicalTeams(S: number, K: number): LeagueTeam[] {
	const styleFor = (r: number): UmaState['strategy'] => (['Nige', 'Senkou', 'Sasi', 'Oikomi'] as const)[r % 4];
	return Array.from({ length: K }, (_, t) => ({
		id: `t${t}`,
		name: `Team ${t + 1}`,
		runners: Array.from({ length: S }, (_, r) => uma({
			speed: 1000 + (r % 3) * 40,
			stamina: 900,
			power: 900 + (r % 2) * 20,
			guts: 600,
			wisdom: 900,
			strategy: styleFor(r),
			skills: [],
		})),
	}));
}

async function identicalRun(S: number, K: number, teamCount: number, racesPerLineup: number, seedBase: number): Promise<LeagueResults> {
	const input = {
		...runInput(seedBase),
		teams: identicalTeams(S, teamCount),
		runnersPerTeam: S,
		teamsPerRace: K,
		racesPerLineup,
		seedBase,
	};
	return runGlobalsimLeague(input);
}

test('identical teams win about 1/K (99% interval) for 3x3, 4x3, 6x3, 2x9, 9x2 and multi-lineup cases', async (t) => {
	const cases: { name: string; S: number; K: number; teamCount: number; races: number; seed: number }[] = [
		{ name: '3x3', S: 3, K: 3, teamCount: 3, races: 600, seed: 20261201 },
		{ name: '4 teams in 3x3', S: 3, K: 3, teamCount: 4, races: 200, seed: 20261202 },
		{ name: '4x3', S: 3, K: 4, teamCount: 4, races: 600, seed: 20261206 },
		{ name: '6 teams in 4x3', S: 3, K: 4, teamCount: 6, races: 60, seed: 20261207 },
		{ name: '2x9', S: 9, K: 2, teamCount: 2, races: 600, seed: 20261203 },
		{ name: '6x3', S: 3, K: 6, teamCount: 6, races: 600, seed: 20261204 },
		{ name: '9x2', S: 2, K: 9, teamCount: 9, races: 600, seed: 20261213 },
	];
	for (const c of cases) {
		const res = await identicalRun(c.S, c.K, c.teamCount, c.races, c.seed);
		t.equal(res.countedRaces, res.plannedRaces, `${c.name}: every race counted`);
		const chance = 1 / c.K;
		for (const row of res.standings) {
			const [lo, hi] = wilson95(row.wins, row.races, 2.576);
			t.ok(lo <= chance && chance <= hi, `${c.name}: team ${row.team + 1} wins ${row.winRate.toFixed(3)} (99% CI ${lo.toFixed(3)}..${hi.toFixed(3)}) around ${chance.toFixed(3)}`);
		}
	}
	t.end();
});

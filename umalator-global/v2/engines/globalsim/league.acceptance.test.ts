/**
 * Team league acceptance: the round robin on the real engine (globalsim-wasm
 * pkg, real course geometry), driven through the same worker bridge as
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
import { runGlobalsimLeague, LeagueResults } from './league-run';
import { lineupCount } from './league';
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
		samplesPerLineup: SAMPLES,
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

test('league on the real engine: every race counted, counts add up, the strong team leads', async (t) => {
	let progress = 0;
	const res: LeagueResults = await runGlobalsimLeague({ ...runInput(20261217), onProgress: () => { progress++; } });
	const planned = lineupCount(4) * SAMPLES;
	t.equal(res.lineups, 4, '4 teams make 4 lineups');
	t.equal(res.plannedRaces, planned);
	t.equal(res.countedRaces, planned, 'every race produced a full field record');
	t.equal(res.skippedRaces, 0);
	t.deepEqual(res.jobErrors, []);
	t.ok(progress >= 1, 'progress was reported');
	const wins = res.standings.reduce((n, r) => n + r.wins, 0);
	t.equal(wins, planned, 'every race has exactly one winning team');
	// 4 teams: each sits in 3 of the 4 lineups.
	t.ok(res.standings.every((r) => r.races === 3 * SAMPLES), 'each team raced 3 lineups');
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

test('league on the real engine: the same seeds give the same standings', async (t) => {
	const a = await runGlobalsimLeague(runInput(777));
	const b = await runGlobalsimLeague(runInput(777));
	t.deepEqual(a.standings, b.standings, 'standings repeat');
	t.deepEqual(a.headToHead, b.headToHead, 'head-to-head repeats');
	t.end();
});

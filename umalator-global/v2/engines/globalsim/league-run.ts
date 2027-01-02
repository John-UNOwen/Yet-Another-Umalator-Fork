/**
 * Team mode runner: every lineup of K teams of S umas as GlobalSim races.
 *
 * Each race's gates come from seed-derived shuffles of the whole field. A
 * lineup plans many independent shuffles, uses a few rotations of each, and
 * splits its seeds round-robin across arrangements, so a worker prepares each
 * arrangement once and no team keeps one random order for a whole lineup. Team
 * order rotates by lineup and the player flag rotates across slots, so no
 * runner is treated differently. Jobs carry the full converted runners (the
 * same mapping as the player path), so fans and career wins reach the engine
 * for every runner.
 *
 * Licensed under GPL-3.0-or-later
 */

import type { GroundCondition, Weather, Season, Time, Grade } from '../../../../uma-skill-tools/RaceParameters';
import { globalsimSeedList, hashString64, streamModeTag, underSignal } from './compare';
import { buildGlobalSimRequest, GlobalSimRunner } from './adapter';
import { createGlobalsimPool, PoolJob, WorkerFactory, resolveThreadCount } from './pool';
import type { SeedCompactRecord } from './metrics';
import { teamToMobPreset, toHorseState } from '../../team-presets';
import type { UmaState } from '../../uma-state';
import type { LeagueTeam } from '../../league-teams';
import {
	clampRacesPerLineup, clampTeamFormat, plannedRaceCount, runProblem, planLeague,
	lineupSlots, newLeagueTally, addLeagueRace, summarizeLeague, teamSizeProblem,
	TeamLineupPlan, TeamStanding, LeagueHeadToHead, TeamFormat,
} from './league';
import type { RunnerTally } from './field-stats';

/** The race setup the job builder reads. */
export interface LeaguePlanInput {
	teams: LeagueTeam[];
	runnersPerTeam: number;
	teamsPerRace: number;
	racesPerLineup: number;
	seedBase: number;
	courseId: string | number;
	distance: number;
	ground: GroundCondition;
	weather: Weather;
	season: Season;
	time: Time;
	grade?: Grade;
	knownSkillIds?: ReadonlySet<string>;
	skillData?: Record<string, unknown>;
	courseIds: ReadonlySet<string> | readonly string[];
	paired?: boolean;
	chunkSize?: number;
	/** Plan override for tests and cost measurements. */
	arrangementCap?: number;
}

export interface LeagueRunInput extends LeaguePlanInput {
	threads?: number;
	workerFactory: WorkerFactory;
	cpuFactory?: WorkerFactory;
	gpuFactory?: WorkerFactory;
	signal?: AbortSignal;
	onProgress?: (partial: LeagueResults) => void;
	onStats?: (stats: { races: number; ms: number; threads: number }) => void;
}

export interface LeagueJobMeta {
	/** Index into the planned lineups. */
	lineup: number;
	/** Arrangement index within the lineup. */
	arrangement: number;
	/** Global team of each horse in the field record, horse (gate) order. */
	teamOfHorse: number[];
	/** Runner index within its team of each horse, horse (gate) order. */
	runnerOfHorse: number[];
}

export interface LeagueRunPlan {
	format: TeamFormat;
	lineups: TeamLineupPlan[];
	racesPerLineup: number;
	plannedRaces: number;
	/** One seed per planned race, lineup by lineup. */
	seeds: number[];
	jobs: PoolJob[];
	meta: Map<string, LeagueJobMeta>;
	droppedSkills: number;
}

/** Progress or final state of a Team run. Standings are ranked by win rate. */
export interface LeagueResults {
	teamCount: number;
	teamNames: string[];
	runnersPerTeam: number;
	teamsPerRace: number;
	racesPerLineup: number;
	lineups: number;
	plannedRaces: number;
	/** Races that produced a valid field record and were counted. */
	countedRaces: number;
	/** Races skipped: engine errors, malformed field records or failed chunks. */
	skippedRaces: number;
	elapsedMs: number;
	threads: number;
	seedBase: number;
	paired: boolean;
	/** Team skills left out because the engine's skill table lacks them. */
	droppedSkills: number;
	standings: TeamStanding[];
	headToHead: LeagueHeadToHead;
	/** One tally per team runner across every lineup the team raced. */
	runners: RunnerTally[][];
	jobErrors: Array<{ jobId: string; error: string }>;
}

interface TeamSpecs {
	/** Racing runners with unknown skills filtered out. */
	filtered: UmaState[];
	/** Engine runner specs, keeping fans and career wins. */
	specs: Omit<GlobalSimRunner, 'gateIndex'>[];
}

/** Convert the first S runners of every team once: filter unknown skills, validate, build specs. */
function convertTeams(teams: LeagueTeam[], runnersPerTeam: number, knownSkillIds?: ReadonlySet<string>): { teamSpecs: TeamSpecs[]; dropped: number } {
	const problems: string[] = [];
	let droppedTotal = 0;
	const teamSpecs = teams.map((team) => {
		const sizeProblem = teamSizeProblem(team.runners.length, runnersPerTeam);
		if (sizeProblem) {
			problems.push(`${team.name}: ${sizeProblem}`);
			return { filtered: [], specs: [] };
		}
		let dropped = 0;
		const racing = team.runners.slice(0, runnersPerTeam);
		const filtered = racing.map((u) => {
			const kept = knownSkillIds ? u.skills.filter((id) => knownSkillIds.has(id)) : u.skills;
			dropped += u.skills.length - kept.length;
			return { ...u, skills: kept, forcedSkillPositions: {} };
		});
		// teamToMobPreset is the same conversion as the player path, but it is
		// called here on the already filtered runner and keeps every spec field.
		const conv = teamToMobPreset({ name: team.name, runners: filtered });
		if (conv.errors.length) problems.push(`${team.name}: ${conv.errors.join(' | ')}`);
		droppedTotal += dropped;
		return { filtered, specs: conv.preset.runners as unknown as Omit<GlobalSimRunner, 'gateIndex'>[] };
	});
	if (problems.length) throw new Error(`These teams can't run: ${problems.join(' | ')}`);
	return { teamSpecs, dropped: droppedTotal };
}

/**
 * Build every lineup's jobs: each arrangement gets its gate shuffle and player
 * slot, seeds split round-robin across arrangements, one job per 25-seed chunk.
 */
export function buildLeagueRunPlan(input: LeaguePlanInput): LeagueRunPlan {
	const teamCount = input.teams.length;
	const format = clampTeamFormat({ runnersPerTeam: input.runnersPerTeam, teamsPerRace: input.teamsPerRace });
	const races = clampRacesPerLineup(input.racesPerLineup);
	const problem = runProblem(teamCount, format, races);
	if (problem) throw new Error(problem);
	const lineupsPlanned = planLeague(teamCount, races, format, input.seedBase, input.arrangementCap);
	const plannedRaces = plannedRaceCount(teamCount, format, races);
	if (plannedRaces === 0 || lineupsPlanned.length === 0) throw new Error('The team run has no races to run.');
	const allSeeds = globalsimSeedList(input.seedBase, plannedRaces);
	const { teamSpecs, dropped } = convertTeams(input.teams, format.runnersPerTeam, input.knownSkillIds);
	const fieldSize = format.runnersPerTeam * format.teamsPerRace;
	const chunkSize = Math.max(1, Math.floor(input.chunkSize ?? 25));

	// One validated request base for the course, conditions and profile.
	const firstRunner = teamSpecs[0].filtered[0];
	if (!firstRunner) throw new Error(`Team ${input.teams[0].name} has no runner.`);
	const base = buildGlobalSimRequest({
		courseId: input.courseId,
		groundCondition: input.ground,
		weather: input.weather,
		season: input.season,
		time: input.time,
		...(input.grade !== undefined ? { grade: input.grade } : {}),
		seed: allSeeds[0] ?? 0,
		runners: [{ horse: toHorseState(firstRunner), gateIndex: 0, isPlayer: true }],
	}, {
		courseIds: input.courseIds,
		...(input.knownSkillIds ? { knownSkillIds: input.knownSkillIds } : {}),
		...(input.skillData ? { skillData: input.skillData } : {}),
		paired: input.paired === true,
	});
	if (base.ok === false) {
		throw new Error(`Team run setup: ${base.errors.map((e) => `${e.field}: ${e.message}`).join(' | ')}`);
	}
	const modeTag = streamModeTag(input.paired === true);
	const jobs: PoolJob[] = [];
	const meta = new Map<string, LeagueJobMeta>();
	let builtSeeds = 0;

	const prepared = lineupsPlanned.map((plan, li) => {
		const lineupSeeds = allSeeds.slice(li * races, (li + 1) * races);
		const lineupNames = plan.teams.map((t) => input.teams[t].name).join(' / ');
		const slots = lineupSlots(plan.order, format.runnersPerTeam);
		if (slots.length !== fieldSize) throw new Error(`Lineup ${li + 1} (${lineupNames}): bad field size.`);
		return { plan, li, lineupSeeds, lineupNames, slots };
	});
	// Arrangement first, then lineup, so an early prefix reaches every ticked team.
	const arrangementCount = Math.max(0, ...prepared.map((p) => p.plan.arrangements.length));
	for (let a = 0; a < arrangementCount; a++) {
		for (const { plan, li, lineupSeeds, lineupNames, slots } of prepared) {
			const arrangement = plan.arrangements[a];
			if (!arrangement) continue;
			const arrangementSeeds = arrangement.samples.map((s) => lineupSeeds[s]);
			if (arrangementSeeds.length === 0) continue;
			const gates = arrangement.gateOfSlot;
			const horses = slots.map((slot, slotIndex) => {
				const spec = teamSpecs[slot.team].specs[slot.runner];
				if (!spec) throw new Error(`Lineup ${li + 1} (${lineupNames}): team ${input.teams[slot.team].name} has no runner ${slot.runner + 1}.`);
				return {
					slotIndex,
					horse: {
						...spec,
						gateIndex: gates[slotIndex],
						teamId: Math.floor(slotIndex / format.runnersPerTeam) + 1,
					},
				};
			}).sort((x, y) => x.horse.gateIndex - y.horse.gateIndex || x.slotIndex - y.slotIndex);
			const playerHorseIndex = horses.findIndex((h) => h.slotIndex === arrangement.playerSlot);
			if (playerHorseIndex < 0) throw new Error(`Lineup ${li + 1} (${lineupNames}): no player slot.`);
			const request = {
				...base.value,
				seed: arrangementSeeds[0],
				playerHorseIndex,
				horses: horses.map((h) => h.horse),
				fieldRecord: true,
			};
			const setupKey = `gs|team|t1|c${input.courseId}|${modeTag}|${hashString64(JSON.stringify({
				g: input.ground, w: input.weather, s: input.season, t: input.time, gr: input.grade ?? null,
				h: request.horses, p: request.playerHorseIndex,
			}))}`;
			const teamOfHorse = horses.map((h) => slots[h.slotIndex].team);
			const runnerOfHorse = horses.map((h) => slots[h.slotIndex].runner);
			for (let at = 0; at < arrangementSeeds.length; at += chunkSize) {
				const seeds = arrangementSeeds.slice(at, at + chunkSize);
				const id = `L${li}A${a}|${at / chunkSize}`;
				jobs.push({ id, setupKey, request, seeds, mode: 'compact', distance: input.distance });
				meta.set(id, { lineup: li, arrangement: a, teamOfHorse, runnerOfHorse });
				builtSeeds += seeds.length;
			}
		}
	}
	if (builtSeeds !== plannedRaces) throw new Error(`The team run built ${builtSeeds} of ${plannedRaces} planned races.`);
	return {
		format, lineups: lineupsPlanned, racesPerLineup: races, plannedRaces,
		seeds: allSeeds, jobs, meta, droppedSkills: dropped,
	};
}

/**
 * Run the whole team schedule in one pool batch. Records stream in through
 * onProgress (throttled, like Compare) and Stop aborts the pool and keeps the
 * tallies of the races that already landed.
 */
export async function runGlobalsimLeague(input: LeagueRunInput): Promise<LeagueResults> {
	const startedAt = Date.now();
	const threads = input.threads ?? resolveThreadCount();
	const built = buildLeagueRunPlan(input);
	const tally = newLeagueTally(input.teams.length, built.format.runnersPerTeam, built.format.teamsPerRace);
	const jobSeeds = new Map<string, number>();
	for (const job of built.jobs) jobSeeds.set(job.id, job.seeds.length);
	let counted = 0;
	let skipped = 0;
	let lastPaintAt = 0;
	let paintGap = 100;
	let jobErrors: Array<{ jobId: string; error: string }> = [];

	const elapsed = () => Date.now() - startedAt;
	const snapshot = (): LeagueResults => {
		const summary = summarizeLeague(tally);
		return {
			teamCount: input.teams.length,
			teamNames: input.teams.map((t) => t.name),
			runnersPerTeam: built.format.runnersPerTeam,
			teamsPerRace: built.format.teamsPerRace,
			racesPerLineup: built.racesPerLineup,
			lineups: built.lineups.length,
			plannedRaces: built.plannedRaces,
			countedRaces: counted,
			skippedRaces: skipped,
			elapsedMs: elapsed(),
			threads,
			seedBase: input.seedBase,
			paired: input.paired === true,
			droppedSkills: built.droppedSkills,
			standings: summary.standings,
			headToHead: summary.headToHead,
			runners: summary.runners,
			jobErrors: jobErrors.slice(),
		};
	};
	const paint = (force = false) => {
		const now = Date.now();
		if (!force && now - lastPaintAt < paintGap) return;
		input.onProgress?.(snapshot());
		lastPaintAt = Date.now();
		paintGap = Math.max(100, 4 * (lastPaintAt - now));
	};
	const onChunk = (job: PoolJob, records: any[]) => {
		const meta = built.meta.get(job.id);
		if (!meta) return;
		for (const rec of records as SeedCompactRecord[]) {
			if (rec?.error) {
				skipped++;
				continue;
			}
			// Every runner's place and activations come from the field record,
			// so the player flag cannot flatter the runner that holds it.
			if (addLeagueRace(tally, rec?.field, meta.teamOfHorse, meta.runnerOfHorse)) counted++;
			else skipped++;
		}
		const missing = job.seeds.length - records.length;
		if (missing > 0) skipped += missing;
		paint();
	};

	const pool = createGlobalsimPool({
		factory: input.workerFactory,
		cpuFactory: input.cpuFactory,
		gpuFactory: input.gpuFactory,
		threads,
		skillData: input.skillData,
		onChunk,
	});
	try {
		await underSignal(input.signal, pool, async () => {
			const res = await pool.runJobs(built.jobs);
			jobErrors = res.errors;
		});
	} catch (e) {
		if ((e as { name?: string } | null)?.name === 'AbortError' || input.signal?.aborted) {
			// Stop keeps what streamed in, so flush the latest tally first.
			paint(true);
			throw e;
		}
		throw e;
	}
	// A failed chunk's races never produced records. Count them as skipped so
	// the final progress matches the plan.
	for (const err of jobErrors) skipped += jobSeeds.get(err.jobId) ?? 0;
	if (counted === 0) {
		const detail = jobErrors.slice(0, 3).map((e) => `${e.jobId}: ${e.error}`).join(' | ');
		throw new Error(`Team mode produced no results (${skipped} races failed${detail ? ` (${detail})` : ''})`);
	}
	paint(true);
	const ms = elapsed();
	input.onStats?.({ races: built.plannedRaces, ms, threads });
	return snapshot();
}

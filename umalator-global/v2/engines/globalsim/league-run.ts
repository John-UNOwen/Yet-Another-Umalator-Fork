/**
 * Team league runner: the round robin as GlobalSim team-layout races.
 *
 * Each lineup and tested team builds its jobs with compare.ts's own
 * team-layout job builder (buildCompareJobs), so the requests, the team tags,
 * the field record and the worker pool path are the ones Compare already uses.
 * The league only changes the orchestration: one race per sample (variant 0 of
 * the builder, so no second tested uma is raced), all lineups' jobs queued in
 * one pool batch, and its own tally from the field records.
 *
 * Licensed under GPL-3.0-or-later
 */

import type { GroundCondition, Weather, Season, Time, Grade } from '../../../../uma-skill-tools/RaceParameters';
import {
	buildCompareJobs, globalsimSeedList, underSignal, CompareJobInput,
} from './compare';
import { createGlobalsimPool, PoolJob, WorkerFactory, resolveThreadCount } from './pool';
import type { MobPreset, MobRunnerSpec } from './mobs';
import type { SeedCompactRecord } from './metrics';
import { rowTeams, teamToMobPreset, toHorseState } from '../../team-presets';
import type { UmaState } from '../../uma-state';
import type { LeagueTeam } from '../../league-teams';
import {
	LEAGUE_MAX_TEAMS, LEAGUE_MIN_TEAMS, LEAGUE_TEAM_SIZE, LEAGUE_TEAMS_PER_RACE,
	planLeague, lineupCount, clampSamplesPerLineup, lineupSlots,
	teamOfHorseFromSlots, newLeagueTally, addLeagueRace, summarizeLeague,
	LeagueLineupPlan, TeamStanding, LeagueHeadToHead,
} from './league';

/** The race setup the job builder reads. */
export interface LeaguePlanInput {
	teams: LeagueTeam[];
	samplesPerLineup: number;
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

/** What the league dialog hands the app to start a run. The app fills the course, seed, table and workers. */
export interface LeagueRunRequest {
	teams: LeagueTeam[];
	samplesPerLineup: number;
	signal: AbortSignal;
	onProgress?: (partial: LeagueResults) => void;
}

export interface LeagueJobMeta {
	/** Index into the planned lineups. */
	lineup: number;
	/** Position in the lineup whose team holds the tested-uma slot. */
	testedPosition: number;
	/** Global team of each horse in the field record, horse (field) order. */
	teamOfHorse: number[];
}

export interface LeagueRunPlan {
	lineups: LeagueLineupPlan[];
	samplesPerLineup: number;
	plannedRaces: number;
	/** One seed per planned race, lineup by lineup. */
	seeds: number[];
	jobs: PoolJob[];
	meta: Map<string, LeagueJobMeta>;
	droppedSkills: number;
}

/** Progress or final state of a league run. Standings are ranked by win rate. */
export interface LeagueResults {
	teamCount: number;
	samplesPerLineup: number;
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
	jobErrors: Array<{ jobId: string; error: string }>;
}

interface TeamSpecs {
	/** Runners with unknown skills filtered out, for the tested-uma conversion. */
	filtered: UmaState[];
	/** Engine runner specs for the field preset. */
	specs: MobRunnerSpec[];
}

/** Convert every selected team once: filter unknown skills, validate, build specs. */
function convertTeams(teams: LeagueTeam[], knownSkillIds?: ReadonlySet<string>): { teamSpecs: TeamSpecs[]; dropped: number } {
	const problems: string[] = [];
	let droppedTotal = 0;
	const teamSpecs = teams.map((team) => {
		if (team.runners.length !== LEAGUE_TEAM_SIZE) {
			problems.push(`${team.name}: needs exactly ${LEAGUE_TEAM_SIZE} runners (has ${team.runners.length})`);
			return { filtered: [], specs: [] };
		}
		let dropped = 0;
		const filtered = team.runners.map((u) => {
			const kept = knownSkillIds ? u.skills.filter((id) => knownSkillIds.has(id)) : u.skills;
			dropped += u.skills.length - kept.length;
			return { ...u, skills: kept, forcedSkillPositions: {} };
		});
		// teamToMobPreset is compare's mapping for field runners: the unique at
		// its level, every other skill at the measured level, unknown ones left out.
		const conv = teamToMobPreset({ name: team.name, runners: filtered }, knownSkillIds);
		if (conv.errors.length) problems.push(`${team.name}: ${conv.errors.join('; ')}`);
		droppedTotal += dropped;
		return { filtered, specs: conv.preset.runners };
	});
	if (problems.length) throw new Error(`These teams can't run: ${problems.join(' | ')}`);
	return { teamSpecs, dropped: droppedTotal };
}

/**
 * Build every lineup's team-layout jobs. Each test-plan part (a lineup and the
 * team holding the tested-uma slot for that part's samples) becomes one
 * buildCompareJobs call, from which only the first variant's jobs are kept.
 * All jobs carry their field-record team map in `meta`, keyed by job id.
 */
export function buildLeagueRunPlan(input: LeaguePlanInput): LeagueRunPlan {
	const teamCount = input.teams.length;
	if (teamCount < LEAGUE_MIN_TEAMS) {
		throw new Error(`A team league needs at least ${LEAGUE_MIN_TEAMS} teams (${teamCount} selected).`);
	}
	if (teamCount > LEAGUE_MAX_TEAMS) {
		throw new Error(`A team league takes at most ${LEAGUE_MAX_TEAMS} teams: ${LEAGUE_MAX_TEAMS} teams make ${lineupCount(LEAGUE_MAX_TEAMS)} lineups (${teamCount} selected).`);
	}
	const samples = clampSamplesPerLineup(input.samplesPerLineup);
	const planning = planLeague(teamCount, samples);
	const plannedRaces = planning.length * samples;
	if (plannedRaces === 0) throw new Error('The team league has no races to run.');
	const allSeeds = globalsimSeedList(input.seedBase, plannedRaces);
	const { teamSpecs, dropped } = convertTeams(input.teams, input.knownSkillIds);
	const tags = rowTeams();
	const jobs: PoolJob[] = [];
	const meta = new Map<string, LeagueJobMeta>();

	for (let li = 0; li < planning.length; li++) {
		const plan = planning[li];
		const lineupSeeds = allSeeds.slice(li * samples, (li + 1) * samples);
		const lineupNames = plan.teams.map((t) => input.teams[t].name).join(' / ');
		for (let p = 0; p < LEAGUE_TEAMS_PER_RACE; p++) {
			if (plan.counts[p] === 0) continue;
			const partSeeds = lineupSeeds.filter((_, s) => plan.testedPositions[s] === p);
			const teamOrder = plan.orders[p];
			const slots = lineupSlots(teamOrder);
			const testedUma = teamSpecs[teamOrder[0]].filtered[0];
			if (!testedUma) throw new Error(`Lineup ${li + 1} (${lineupNames}): the tested team has no runner.`);
			const fieldSlots = slots.slice(1);
			const mobPreset: MobPreset = {
				name: `League lineup ${li + 1}`,
				runners: fieldSlots.map((s) => teamSpecs[s.team].specs[s.runner]),
			};
			const testedHorse = toHorseState(testedUma);
			const compareInput: CompareJobInput = {
				uma1: testedHorse,
				// The builder always emits two variants. Only variant 0 is kept
				// below, so the second uma never reaches a job or a race.
				uma2: testedHorse,
				courseId: input.courseId,
				distance: input.distance,
				ground: input.ground,
				weather: input.weather,
				season: input.season,
				time: input.time,
				...(input.grade !== undefined ? { grade: input.grade } : {}),
				knownSkillIds: input.knownSkillIds,
				skillData: input.skillData,
				paired: input.paired === true,
				courseIds: input.courseIds,
				mobPreset,
				fieldLayout: 'team',
				teams: tags,
			};
			const built = buildCompareJobs(compareInput, partSeeds, 'compact');
			// Both variants are built from the same tested runner, so variant 2
			// only repeats variant 1's errors. The league races the first variant.
			const errors = Array.from(new Set(built.errors.filter((e) => !e.includes('variant 2'))));
			if (errors.length) throw new Error(`Lineup ${li + 1} (${lineupNames}): ${errors.join('; ')}`);
			let covered = 0;
			for (const job of built.jobs) {
				if (!job.id.startsWith('0|')) continue;
				covered += job.seeds.length;
				const slotOf = (job as PoolJob & { slotOf?: number[] }).slotOf;
				const teamOfHorse = teamOfHorseFromSlots(slotOf ?? [], slots.map((s) => s.team));
				if (!teamOfHorse) throw new Error(`Lineup ${li + 1} (${lineupNames}): team-layout job has no 9-runner slot map.`);
				if ((job.request as { fieldRecord?: unknown }).fieldRecord !== true) {
					throw new Error(`Lineup ${li + 1} (${lineupNames}): team-layout job does not ask for field records.`);
				}
				const id = `L${li}T${p}|${job.id}`;
				jobs.push({ ...job, id });
				meta.set(id, { lineup: li, testedPosition: p, teamOfHorse });
			}
			if (covered !== partSeeds.length) {
				throw new Error(`Lineup ${li + 1} (${lineupNames}): built ${covered} of ${partSeeds.length} races.`);
			}
		}
	}
	const builtSeeds = jobs.reduce((n, job) => n + job.seeds.length, 0);
	if (builtSeeds !== plannedRaces) throw new Error(`The team league built ${builtSeeds} of ${plannedRaces} planned races.`);
	return { lineups: planning, samplesPerLineup: samples, plannedRaces, seeds: allSeeds, jobs, meta, droppedSkills: dropped };
}

/**
 * Run the whole league in one pool batch. Records stream in through onProgress
 * (throttled, like Compare) and Stop aborts the pool and keeps the tallies of
 * the races that already landed.
 */
export async function runGlobalsimLeague(input: LeagueRunInput): Promise<LeagueResults> {
	const startedAt = Date.now();
	const threads = input.threads ?? resolveThreadCount();
	const built = buildLeagueRunPlan(input);
	const tally = newLeagueTally(input.teams.length);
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
			samplesPerLineup: built.samplesPerLineup,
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
			// Every runner's place, the tested runner's included, is read from
			// the race's field record. The player's own record is never used.
			if (addLeagueRace(tally, rec?.field, meta.teamOfHorse)) counted++;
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
		throw new Error(`Team league produced no results (${skipped} races failed${detail ? `; ${detail}` : ''})`);
	}
	paint(true);
	const ms = elapsed();
	input.onStats?.({ races: built.plannedRaces, ms, threads });
	return snapshot();
}

/**
 * Per-runner and per-field tallies for Compare's field placements, team mode
 * and the team standings.
 *
 * A RunnerTally counts one runner over a set of races: how often it finished in
 * each place and in how many races each skill activated (at least once). Compare
 * keeps one for Uma 1 and one for Uma 2 in every layout, from their own compact
 * records. Team mode counts every runner of every team from the races' field
 * records, in tallies sized to the real field.
 *
 * Licensed under GPL-3.0-or-later
 */
import { FIELD_SIZE } from './mobs';
import type { SeedCompactRecord } from './metrics';

export interface RunnerTally {
	/** Races counted. */
	races: number;
	/** placing[k] = races finished in place k (0 = won), one entry per racer. */
	placing: number[];
	/** Skill id → races in which it activated at least once. */
	activated: Record<string, number>;
}

export interface FieldTally {
	races: number;
	/** teamWins[t] = races won by a runner of team t (0 = your team). */
	teamWins: number[];
	/** One tally per slot: slot 0 is the tested uma, slot i + 1 is field runner i. */
	runners: RunnerTally[];
}

export const newRunnerTally = (size = FIELD_SIZE): RunnerTally => ({ races: 0, placing: Array(size).fill(0), activated: {} });

/** A field tally for `fieldSize` racers, so 18-racer fields get 18 places. */
export const newFieldTally = (teamCount = 3, fieldSize = FIELD_SIZE): FieldTally => ({
	races: 0,
	teamWins: Array(teamCount).fill(0),
	runners: Array.from({ length: fieldSize }, () => newRunnerTally(fieldSize)),
});

export const cloneRunnerTally = (t: RunnerTally): RunnerTally => ({ races: t.races, placing: t.placing.slice(), activated: { ...t.activated } });

/** Count one race of one runner: its place (0-based) and the skills it activated. */
export function addRunnerRace(t: RunnerTally, finishOrder: number | null | undefined, activations: Record<string, number> | undefined): void {
	t.races++;
	if (typeof finishOrder === 'number' && finishOrder >= 0 && finishOrder < t.placing.length) t.placing[finishOrder]++;
	for (const [id, n] of Object.entries(activations ?? {})) {
		// The engine reports its rushing event as kakari in skillEvents. It is not a skill.
		if (id === 'kakari' || !(n > 0)) continue;
		t.activated[id] = (t.activated[id] ?? 0) + 1;
	}
}

/** Count a runner's own compact record (an errored record is skipped). */
export function addOwnRecord(t: RunnerTally, rec: SeedCompactRecord): void {
	if (rec.error) return;
	addRunnerRace(t, rec.finishOrder, rec.skillActivations);
}

/** Average 1-based place of a runner, or NaN when it has no counted race. */
export function runnerAvgPlace(t: RunnerTally): number {
	if (!(t.races > 0)) return NaN;
	let sum = 0;
	for (let k = 0; k < t.placing.length; k++) sum += (k + 1) * t.placing[k];
	return sum / t.races;
}

/**
 * Count one team race from its field block. `slotOf[h]` is the slot of the
 * runner at horse index h (0 = the tested uma, i + 1 = field runner i) and
 * `teamOfSlot[s]` that slot's team. A record without a usable field block is
 * skipped whole, so every tally counts the same races.
 */
export function addFieldRecord(t: FieldTally, rec: SeedCompactRecord, slotOf: number[], teamOfSlot: number[]): boolean {
	const field = rec.field;
	if (rec.error || !Array.isArray(field) || field.length !== slotOf.length) return false;
	if (slotOf.length !== t.runners.length) return false;
	if (teamOfSlot.length < field.length) return false;
	for (const slot of slotOf) if (!Number.isInteger(slot) || slot < 0 || slot >= t.runners.length) return false;
	t.races++;
	field.forEach((f, h) => {
		const slot = slotOf[h];
		addRunnerRace(t.runners[slot], f.finishOrder, f.skillActivations);
		if (f.finishOrder === 0) t.teamWins[teamOfSlot[slot]]++;
	});
	return true;
}

/** One record's field entries for the field runners, or null when it does not fit. */
function fieldRunnerRows(
	rec: SeedCompactRecord,
	runnerOfHorse: number[],
	runnerCount: number,
): Array<[number, { finishOrder?: number | null; skillActivations?: Record<string, number> }]> | null {
	if (rec.error || !Array.isArray(rec.field) || !Array.isArray(runnerOfHorse)) return null;
	if (rec.field.length !== runnerOfHorse.length) return null;
	const rows: Array<[number, { finishOrder?: number | null; skillActivations?: Record<string, number> }]> = [];
	const seen = new Set<number>();
	for (let h = 0; h < runnerOfHorse.length; h++) {
		const slot = runnerOfHorse[h];
		if (slot === -1) continue;
		if (!Number.isInteger(slot) || slot < 0 || slot >= runnerCount || seen.has(slot)) return null;
		seen.add(slot);
		const entry = rec.field[h];
		if (!entry) return null;
		rows.push([slot, entry]);
	}
	return rows;
}

/**
 * Count the field runners of a Compare seed's two races. `runnerOfHorse[h]`
 * is the field runner index at horse index h, or -1 for a tested uma. Both
 * records must fit, else nothing is counted so every runner keeps the same
 * race count. Returns true when the seed was counted.
 */
export function addCompareFieldSeed(
	tallies: RunnerTally[],
	recA: SeedCompactRecord,
	recB: SeedCompactRecord,
	runnerOfHorseA: number[],
	runnerOfHorseB: number[],
): boolean {
	const rowsA = fieldRunnerRows(recA, runnerOfHorseA, tallies.length);
	const rowsB = fieldRunnerRows(recB, runnerOfHorseB, tallies.length);
	if (!rowsA || !rowsB) return false;
	for (const [slot, entry] of rowsA) addRunnerRace(tallies[slot], entry.finishOrder, entry.skillActivations);
	for (const [slot, entry] of rowsB) addRunnerRace(tallies[slot], entry.finishOrder, entry.skillActivations);
	return true;
}

/** A field runner's style and tally for the by-style summary. */
export interface StyleTally {
	strategy: string;
	tally: RunnerTally;
}

/** One running style's field numbers, per uma of that style. */
export interface StyleSummary {
	strategy: string;
	/** Field runners of this style that raced. */
	umas: number;
	races: number;
	wins: number;
	podium: number;
	winRate: number;
	podiumRate: number;
	avgPlace: number;
}

/**
 * One row per running style among the field runners that raced, best win rate
 * first then average place. Every number is per uma of the style (wins of its
 * runners over their races), so styles with different runner counts compare.
 */
export function summarizeFieldByStyle(entries: StyleTally[]): StyleSummary[] {
	const by = new Map<string, { umas: number; races: number; wins: number; podium: number; placeSum: number }>();
	for (const { strategy, tally } of entries) {
		if (!tally || !(tally.races > 0)) continue;
		let row = by.get(strategy);
		if (!row) {
			row = { umas: 0, races: 0, wins: 0, podium: 0, placeSum: 0 };
			by.set(strategy, row);
		}
		row.umas++;
		row.races += tally.races;
		for (let k = 0; k < tally.placing.length; k++) {
			const n = tally.placing[k];
			if (k === 0) row.wins += n;
			if (k < 3) row.podium += n;
			row.placeSum += (k + 1) * n;
		}
	}
	return [...by.entries()]
		.map(([strategy, r]) => ({
			strategy,
			umas: r.umas,
			races: r.races,
			wins: r.wins,
			podium: r.podium,
			winRate: r.races > 0 ? r.wins / r.races : NaN,
			podiumRate: r.races > 0 ? r.podium / r.races : NaN,
			avgPlace: r.races > 0 ? r.placeSum / r.races : NaN,
		}))
		.sort((a, b) => b.winRate - a.winRate || a.avgPlace - b.avgPlace || a.strategy.localeCompare(b.strategy));
}

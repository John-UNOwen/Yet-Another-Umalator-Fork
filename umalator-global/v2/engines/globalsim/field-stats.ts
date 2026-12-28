/**
 * Per-runner and per-team tallies for Compare's runner details and team mode.
 *
 * A RunnerTally counts one runner over a set of races: how often it finished in
 * each place and in how many races each skill activated (at least once). Compare
 * keeps one for Uma 1 and one for Uma 2 in every layout, from their own compact
 * records. In team mode (3v3v3) every race also carries a `field` block with
 * every runner's place and activations, and a FieldTally counts the whole field
 * of one build's races: each runner's tally and how often each team won.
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

export const newFieldTally = (teamCount = 3): FieldTally => ({
	races: 0,
	teamWins: Array(teamCount).fill(0),
	runners: Array.from({ length: FIELD_SIZE }, () => newRunnerTally()),
});

/** Count one race of one runner: its place (0-based) and the skills it activated. */
export function addRunnerRace(t: RunnerTally, finishOrder: number | null | undefined, activations: Record<string, number> | undefined): void {
	t.races++;
	if (typeof finishOrder === 'number' && finishOrder >= 0 && finishOrder < t.placing.length) t.placing[finishOrder]++;
	for (const [id, n] of Object.entries(activations ?? {})) if (n > 0) t.activated[id] = (t.activated[id] ?? 0) + 1;
}

/** Count a runner's own compact record (an errored record is skipped). */
export function addOwnRecord(t: RunnerTally, rec: SeedCompactRecord): void {
	if (rec.error) return;
	addRunnerRace(t, rec.finishOrder, rec.skillActivations);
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
	t.races++;
	field.forEach((f, h) => {
		const slot = slotOf[h];
		addRunnerRace(t.runners[slot], f.finishOrder, f.skillActivations);
		if (f.finishOrder === 0) t.teamWins[teamOfSlot[slot]]++;
	});
	return true;
}

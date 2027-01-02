import type { RunnerTally } from './engines/globalsim/field-stats';

interface CompareOwnSource {
	own?: [RunnerTally, RunnerTally];
	placing1: number[];
	placing2: number[];
}

export interface CompareDisplayTallies {
	own: [RunnerTally, RunnerTally];
	activationRaces: [number, number];
}

// Both pair races are the fair 1st-place basis in head-to-head. Opponent races
// have no skill activations, so those keep the primary-race count.
export function compareDisplayTallies(gs: CompareOwnSource): CompareDisplayTallies | null {
	if (!gs.own) return null;
	const both = (placing: number[], own: RunnerTally): RunnerTally => ({
		races: placing.reduce((a, b) => a + b, 0),
		placing: placing.slice(),
		activated: own.activated,
	});
	return {
		own: [both(gs.placing1, gs.own[0]), both(gs.placing2, gs.own[1])],
		activationRaces: [gs.own[0].races, gs.own[1].races],
	};
}

/** Note under Skill activations and its help text when the race bases differ. */
export function skillActivationNote(activationRaces: number, races: number): { text: string; title: string } {
	return {
		text: `share of ${activationRaces} races`,
		title: activationRaces === races ? '' : 'Head-to-head counts skills in one race of each mirrored pair.',
	};
}

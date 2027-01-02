// Setup keys decide when results are stale. Forced skill positions never reach GlobalSim.

export function stripForcedSkillPositions<T extends { forcedSkillPositions?: unknown }>(uma: T): Omit<T, 'forcedSkillPositions'> {
	const copy = { ...uma };
	delete copy.forcedSkillPositions;
	return copy;
}

export interface CompareRunKeyInput {
	base: unknown[];
	samples: number;
	seed: number;
	paired: boolean;
}

export function compareRunKey(input: CompareRunKeyInput): string {
	return JSON.stringify([...input.base, input.samples, input.seed, input.paired]);
}

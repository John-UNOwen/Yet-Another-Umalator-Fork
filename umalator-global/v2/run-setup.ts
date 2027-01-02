// Setup keys decide when results are stale. Forced skill positions never reach GlobalSim.

export function stripForcedSkillPositions<T extends { forcedSkillPositions?: unknown }>(uma: T): Omit<T, 'forcedSkillPositions'> {
	const copy = { ...uma };
	delete copy.forcedSkillPositions;
	return copy;
}

export interface CompareRunKeyInput {
	base: unknown[];
	samples: number;
}

export function compareRunKey(input: CompareRunKeyInput): string {
	return JSON.stringify([...input.base, input.samples]);
}

/** Whether the shown Compare run no longer matches the setup or the shown seed. */
export function compareResultsStale(
	runKey: string | null,
	setupKey: string,
	runSeed: number | null,
	autoSeed: boolean,
	shownSeed: number,
): boolean {
	if (runKey === null) return false;
	if (runKey !== setupKey) return true;
	return !autoSeed && runSeed !== null && shownSeed !== runSeed;
}

/** A field for a run key, without the name a rename can change. */
export function mobPresetKey<T extends { name?: string }>(preset: T | null | undefined): Omit<T, 'name'> {
	if (!preset) return {} as Omit<T, 'name'>;
	const { name: _name, ...rest } = preset;
	return rest;
}

/** The same uma with the course's aptitude grades applied. */
export function withCourseGrades<T extends object>(
	uma: T,
	surface: string,
	distance: string,
): T {
	return { ...uma, surfaceAptitude: surface, distanceAptitude: distance } as T;
}

/** Apply course grades to the opened build and its base so both still match. */
export function applyCourseGradesToOpened<T extends { base: any; built: any }>(
	opened: T | null,
	surface: string,
	distance: string,
): T | null {
	if (!opened) return opened;
	return { ...opened, base: withCourseGrades(opened.base, surface, distance), built: withCourseGrades(opened.built, surface, distance) };
}

/** Fast Learner is absent when off, matching storage and share links. */
export function withFastLearner<T extends object>(uma: T, on: boolean): T {
	const next = { ...uma } as T & { fastLearner?: boolean };
	if (on) next.fastLearner = true;
	else delete next.fastLearner;
	return next;
}

/** Keep the opened build and its base in step with Uma 1's Fast Learner. */
export function applyFastLearnerToOpened<T extends { base: any; built: any }>(
	opened: T | null,
	on: boolean,
): T | null {
	if (!opened) return opened;
	return { ...opened, base: withFastLearner(opened.base, on), built: withFastLearner(opened.built, on) };
}

/** Compare and the skill chart race the same builds whatever Fast Learner says. */
export function stripFastLearner<T extends object>(uma: T): Omit<T, 'fastLearner'> {
	const { fastLearner: _fastLearner, ...rest } = uma as T & { fastLearner?: boolean };
	return rest as Omit<T, 'fastLearner'>;
}

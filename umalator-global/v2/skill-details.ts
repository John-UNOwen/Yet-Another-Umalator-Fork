/**
 * The wording of a skill's details card. The game sets activate_lot (skill_data.json's
 * wisdomCheck) on every skill that rolls a Wit check, not only on the ones whose
 * condition string mentions a random draw.
 */

/** True when the skill rolls a Wit check before racing. */
export function isWisdomCheck(skill: { wisdomCheck?: number } | undefined, conditionText = ''): boolean {
	if (typeof skill?.wisdomCheck === 'number') return skill.wisdomCheck > 0;
	// Alternate data sources without the field keep the old condition guess.
	const lower = conditionText.toLowerCase();
	return lower.includes('_random') || lower.includes('random_');
}

/** The activation line: "Wit Check" or "Guaranteed". */
export function activationLabel(skill: { wisdomCheck?: number } | undefined, conditionText = ''): string {
	return isWisdomCheck(skill, conditionText) ? 'Wit Check' : 'Guaranteed';
}

/**
 * The parenthetical after the base duration, or null when the course is unknown.
 * durationScaling 1 is the game's direct value, so it is not a special scaling.
 */
export function durationNote(
	alt: { baseDuration: number; durationScaling?: number },
	courseDistance: number | undefined,
): string | null {
	if (!courseDistance) return null;
	const baseSec = alt.baseDuration / 10000;
	const effSec = baseSec * (courseDistance / 1000);
	const ds = alt.durationScaling && alt.durationScaling !== 1 ? alt.durationScaling : undefined;
	if (!ds) return `(effective ${effSec.toFixed(1)} s @ ${courseDistance}m)`;
	if (ds === 3) return `(${effSec.toFixed(1)}–${(effSec * 4).toFixed(1)} s @ ${courseDistance}m, scales with HP)`;
	if (ds === 7) return `(${effSec.toFixed(1)}–${(effSec * 3).toFixed(1)} s @ ${courseDistance}m, scales with HP)`;
	if (ds === 2) return `(${(effSec * 0.8).toFixed(1)}–${(effSec * 1.6).toFixed(1)} s @ ${courseDistance}m, scales with lead gap)`;
	return `(${effSec.toFixed(1)} s+ @ ${courseDistance}m, variable duration)`;
}

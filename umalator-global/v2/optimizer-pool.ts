/**
 * Optimizer pool filter: drop owned, outgrown and harmful (×) skills.
 *
 * Licensed under GPL-3.0-or-later
 */
import { isPurpleSkill } from './skill-chart-utils';
import { hidesOwnedSkill } from './chart-fixes';

export function filterOptimizerPool(
	ids: readonly string[],
	ownedByGroup: Map<string, string>,
): string[] {
	return ids.filter((id) => !isPurpleSkill(id) && !hidesOwnedSkill(id, ownedByGroup));
}

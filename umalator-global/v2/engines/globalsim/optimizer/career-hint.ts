/**
 * Text for the wide-pool advice beside the Effort picker, kept pure so the
 * threshold and the preset rule can be tested without the pane.
 */

import type { EffortPreset } from './types';

/** Offered skills at which the hint fires: 78 is measured on career C (78 offered,
 *  Standard minus Quick +0.158 L, t 3.13, 8 seeds), and career B (108 offered)
 *  gives +0.176 L, t 4.41. */
export const WIDE_CAREER_OPTIONS = 78;

/** The pane's hint for a career that offers a wide pool, or null unless Quick is
 *  the chosen preset and the career offers at least WIDE_CAREER_OPTIONS skills. */
export function wideCareerHint(preset: EffortPreset, offeredCount: number, fromCareer = true): string | null {
	if (preset !== 'quick' || offeredCount < WIDE_CAREER_OPTIONS) return null;
	const n = offeredCount.toLocaleString('en-US');
	// Without a career the count is the search's own options, which leave out
	// purple skills and the ones the uma already has, so it can sit below "allowed".
	const lead = fromCareer
		? `This career offers ${n} skills.`
		: `The search can buy ${n} of this pool's skills (purple ones and ones the uma already has are left out).`;
	return `${lead} On pools this wide, Standard usually finds a build about 0.2 lengths better than Quick.`;
}

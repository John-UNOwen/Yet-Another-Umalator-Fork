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
export function wideCareerHint(preset: EffortPreset, offeredCount: number): string | null {
	if (preset !== 'quick' || offeredCount < WIDE_CAREER_OPTIONS) return null;
	return `This career offers ${offeredCount.toLocaleString('en-US')} skills. On pools this wide, Standard usually finds a build about 0.2 lengths better than Quick.`;
}

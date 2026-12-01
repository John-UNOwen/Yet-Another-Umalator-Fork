/**
 * Text for the wide-pool advice beside the Effort picker, kept pure so the
 * threshold and the preset rule can be tested without the pane.
 */

import type { EffortPreset } from './types';

/** Offered skills at which the hint fires: 1.5x the 52-offered career where Standard
 *  measured +0.073 L. A 108-offered career gave +0.1756 L with the default focus on,
 *  and the threshold between the two is unmeasured. */
export const WIDE_CAREER_OPTIONS = 78;

/** The pane's hint for a career that offers a wide pool, or null unless Quick is
 *  the chosen preset and the career offers at least WIDE_CAREER_OPTIONS skills. */
export function wideCareerHint(preset: EffortPreset, offeredCount: number): string | null {
	if (preset !== 'quick' || offeredCount < WIDE_CAREER_OPTIONS) return null;
	return `This career offers ${offeredCount.toLocaleString('en-US')} skills. On pools this wide, Standard usually finds a build about 0.2 lengths better than Quick.`;
}

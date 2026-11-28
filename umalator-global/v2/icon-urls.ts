/**
 * Icon URLs that need a fallback.
 *
 * Licensed under GPL-3.0-or-later
 */

import { BASE_PATH } from '../../components/base-path';

// icons/mob holds trained_mob_chr_icon_8000 to _8623, except 8610.
const MOB_IDS = Array.from({ length: 624 }, (_, i) => 8000 + i).filter((id) => id !== 8610);

/** A mob portrait, picked by any integer (wraps around the set). */
export function mobIconUrl(n: number): string {
	const id = MOB_IDS[((Math.floor(n) % MOB_IDS.length) + MOB_IDS.length) % MOB_IDS.length];
	return `${BASE_PATH}/icons/mob/trained_mob_chr_icon_${id}_000001_01.png`;
}

export const randomMobIconUrl = () => mobIconUrl(Math.random() * MOB_IDS.length);

/** A skill's icon, or undefined when its metadata names none. */
export function skillIconUrl(iconId: string | undefined): string | undefined {
	return iconId ? `${BASE_PATH}/icons/${iconId}.png` : undefined;
}

/**
 * Outfit titles. Imports, links and old sessions can name an outfit, or a
 * whole character, that umas.json doesn't have yet.
 *
 * Licensed under GPL-3.0-or-later
 */
import umas from '../umas.json';

export const UNKNOWN_OUTFIT = 'Unknown outfit';

export function outfitTitle(outfitId: string): string {
	const outfit = (umas as any)[outfitId.slice(0, 4)]?.outfits?.[outfitId];
	return (typeof outfit === 'string' ? outfit : outfit?.epithet) || UNKNOWN_OUTFIT;
}

/**
 * Where a key press moves focus in an open menu. Pure, so the rules are
 * unit-tested.
 *
 * Licensed under GPL-3.0-or-later
 */

export interface MenuKeyInput {
	key: string;
	shift: boolean;
	/** The focused control's place in the menu, -1 when focus is not on one. */
	index: number;
	count: number;
	/** Tab walks the controls first, for menus that hold more than plain items. */
	walk: boolean;
	/** The focused control uses the arrows itself. */
	ownsArrows: boolean;
}

/** The control to focus, 'leave' to close and let Tab move on, or null to ignore the key. */
export function menuKeyMove({ key, shift, index, count, walk, ownsArrows }: MenuKeyInput): number | 'leave' | null {
	if (key === 'Tab') {
		const next = shift ? index - 1 : index + 1;
		return walk && next >= 0 && next < count ? next : 'leave';
	}
	if (ownsArrows || count === 0) return null;
	if (key === 'ArrowDown') return Math.min(count - 1, index + 1);
	if (key === 'ArrowUp') return index < 0 ? count - 1 : Math.max(0, index - 1);
	if (key === 'Home') return 0;
	if (key === 'End') return count - 1;
	return null;
}

const ARROWLESS_INPUTS = ['button', 'submit', 'reset', 'checkbox', 'file', 'image'];

/** True for number boxes, sliders, text fields and native selects. */
export function usesArrows(tagName: string, type = ''): boolean {
	const tag = tagName.toLowerCase();
	if (tag === 'input') return !ARROWLESS_INPUTS.includes(type.toLowerCase());
	return tag === 'select' || tag === 'textarea';
}

/**
 * Viewport fitting for portalled menus. Pure maths, so the flip and cap
 * rules are unit-tested.
 *
 * Licensed under GPL-3.0-or-later
 */

export const MENU_GAP = 4;
export const MENU_MARGIN = 8;

export interface MenuRect {
	top: number;
	bottom: number;
	left: number;
	right: number;
}

export interface MenuPlacementInput {
	trigger: MenuRect;
	viewport: { width: number; height: number };
	/** Natural size of the menu, in on-screen pixels. */
	menu: { width: number; height: number };
	align?: 'left' | 'right' | 'stretch';
	gap?: number;
	margin?: number;
}

export interface MenuPlacement {
	/** On-screen coordinates, before any CSS zoom is applied. */
	top: number;
	left: number;
	width: number;
	maxHeight: number;
	flipped: boolean;
}

/** Fits a menu below the trigger, flipping above when that side has more room. */
export function placeMenu({
	trigger,
	viewport,
	menu,
	align = 'left',
	gap = MENU_GAP,
	margin = MENU_MARGIN,
}: MenuPlacementInput): MenuPlacement {
	const vw = viewport.width;
	const vh = viewport.height;
	const spaceBelow = Math.max(0, vh - margin - (trigger.bottom + gap));
	const spaceAbove = Math.max(0, trigger.top - gap - margin);
	const flipped = menu.height > spaceBelow && spaceAbove > spaceBelow;
	const room = flipped ? spaceAbove : spaceBelow;
	const maxHeight = Math.max(0, Math.min(room, Math.max(0, vh - margin * 2)));
	const height = Math.min(menu.height, maxHeight);
	let top = flipped ? trigger.top - gap - height : trigger.bottom + gap;
	top = Math.min(Math.max(top, margin), Math.max(margin, vh - margin - height));

	const availableWidth = Math.max(0, vw - margin * 2);
	let width: number;
	let left: number;
	if (align === 'stretch') {
		width = Math.min(Math.max(0, trigger.right - trigger.left), availableWidth);
		left = trigger.left;
	} else {
		width = Math.min(Math.max(0, menu.width), availableWidth);
		left = align === 'right' ? trigger.right - width : trigger.left;
	}
	left = Math.min(Math.max(left, margin), Math.max(margin, vw - margin - width));
	return { top, left, width, maxHeight, flipped };
}

/**
 * The zoom an element is actually drawn at: its own CSS zoom times every
 * ancestor's. A portalled menu needs this to match the trigger it came from.
 */
export function effectiveZoom(element: Element | null): number {
	let zoom = 1;
	for (let node: Element | null = element; node; node = node.parentElement) {
		const value = parseFloat(getComputedStyle(node).zoom || '1');
		if (Number.isFinite(value) && value > 0) zoom *= value;
	}
	return zoom;
}

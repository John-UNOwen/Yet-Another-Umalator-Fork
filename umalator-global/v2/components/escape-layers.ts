/**
 * What was open when Escape went down. A menu's own handler can close it
 * before a dialog's handler runs, so the page is read before either of them.
 *
 * Licensed under GPL-3.0-or-later
 */

/** Menus, pickers and help cards that close on Escape before the dialog under them. */
export const MENU_LAYERS = [
	'.v2-select-dropdown',
	'.v2-icon-select-dropdown',
	'.v2-dropdown-menu',
	'.v2-help-tip',
	'.v2-uma-search-overlay',
	'.v2-skill-picker-overlay',
].join(', ');

/** Everything that closes before the uma drawer and the phone More sheet. */
export const DRAWER_LAYERS = [MENU_LAYERS, '.v2-modal-overlay', '.v2-skill-popover', '.v2-tooltip'].join(', ');

const openAtPress = new WeakMap<Event, Element[]>();

export function noteEscape(e: KeyboardEvent) {
	if (e.key === 'Escape') openAtPress.set(e, Array.from(document.querySelectorAll(DRAWER_LAYERS)));
}

// Capture on window runs before every other key handler.
if (typeof window !== 'undefined') window.addEventListener('keydown', noteEscape, true);

/** True when something matching `selector` was open when this key went down. */
export function layerWasOpen(e: KeyboardEvent, selector: string): boolean {
	return (openAtPress.get(e) ?? []).some((el) => el.matches(selector));
}

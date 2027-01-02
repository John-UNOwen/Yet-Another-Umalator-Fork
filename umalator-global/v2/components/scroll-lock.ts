/**
 * Keeps the page behind a dialog from scrolling. Dialogs nest, so the page
 * scrolls again only when the last one lets go.
 *
 * Licensed under GPL-3.0-or-later
 */

let locks = 0;

/** Locks page scroll and returns the release. Releasing twice counts once. */
export function lockPageScroll(): () => void {
	let held = true;
	locks++;
	document.body.style.overflow = 'hidden';
	return () => {
		if (!held) return;
		held = false;
		if (--locks === 0) document.body.style.overflow = '';
	};
}

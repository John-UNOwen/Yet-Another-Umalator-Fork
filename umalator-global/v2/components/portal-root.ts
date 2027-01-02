/**
 * Where dialogs, notices and popovers portal so they inherit the theme root's
 * classes and tokens (light, dark, glass, colour palette).
 *
 * Licensed under GPL-3.0-or-later
 */

export function themePortalRoot(): Element {
	return document.getElementById('app-v2') ?? document.body;
}

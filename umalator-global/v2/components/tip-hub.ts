/**
 * One hover tip at a time. Claiming the slot closes the previous tip.
 *
 * Licensed under GPL-3.0-or-later
 */

interface ActiveTip {
	id: symbol;
	close: () => void;
}

let active: ActiveTip | null = null;

export function claimTip(id: symbol, close: () => void) {
	if (active && active.id !== id) active.close();
	active = { id, close };
}

export function releaseTip(id: symbol) {
	if (active?.id === id) active = null;
}

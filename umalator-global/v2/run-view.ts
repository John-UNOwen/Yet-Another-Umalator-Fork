/**
 * DOM helpers for showing a new run: whether a target is already in the
 * visible band, and a one-shot reveal that stops when the user scrolls.
 *
 * Licensed under GPL-3.0-or-later
 */

export interface ViewBand {
	top: number;
	bottom: number;
}

export function prefersReducedMotion(): boolean {
	try {
		return typeof window !== 'undefined' && !!window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
	} catch {
		return false;
	}
}

/** Visible band between header and phone bar. */
export function viewBand(): ViewBand {
	const height = window.innerHeight;
	let top = 0;
	const header = document.querySelector('.v2-header') as HTMLElement | null;
	if (header) {
		const r = header.getBoundingClientRect();
		if (r.height > 0) top = Math.min(height, Math.max(0, r.bottom));
	}
	let bottom = height;
	const nav = document.querySelector('.v2-mobile-nav') as HTMLElement | null;
	if (nav) {
		const cs = getComputedStyle(nav);
		if (cs.display !== 'none' && cs.visibility !== 'hidden') {
			const r = nav.getBoundingClientRect();
			if (r.height > 0) bottom = Math.max(top, Math.min(height, r.top));
		}
	}
	return { top, bottom };
}

export function rectOverlapsBand(rect: { top: number; bottom: number }, band: ViewBand): boolean {
	return rect.bottom > band.top + 2 && rect.top < band.bottom - 2;
}

function scrollParent(el: Element): Element | null {
	let node = el.parentElement;
	while (node && node !== document.body && node !== document.documentElement) {
		const cs = getComputedStyle(node);
		if (/(auto|scroll|overlay)/.test(cs.overflowY) && node.scrollHeight > node.clientHeight + 1) return node;
		node = node.parentElement;
	}
	return null;
}

/** Scroll only if outside the band. Returns whether it scrolled. */
export function revealIfHidden(el: Element): boolean {
	const band = viewBand();
	const rect = el.getBoundingClientRect();
	if (rectOverlapsBand(rect, band)) return false;
	const behavior: ScrollBehavior = prefersReducedMotion() ? 'auto' : 'smooth';
	const scroller = scrollParent(el);
	if (scroller) {
		const sr = scroller.getBoundingClientRect();
		const targetTop = scroller.scrollTop + (rect.top - sr.top) - 8;
		scroller.scrollTo({ top: Math.max(0, targetTop), behavior });
		return true;
	}
	const targetTop = window.scrollY + rect.top - band.top - 8;
	window.scrollTo({ top: Math.max(0, targetTop), behavior });
	return true;
}

/** Reveal a found target once. User scroll cancels. Returns cancel. */
export function revealOnce(select: () => Element | null, maxFrames = 120): () => void {
	let cancelled = false;
	let raf = 0;
	let frames = 0;
	const cleanup = () => {
		window.removeEventListener('wheel', cancel);
		window.removeEventListener('touchmove', cancel);
		window.removeEventListener('keydown', onKey);
	};
	const cancel = () => {
		if (cancelled) return;
		cancelled = true;
		if (raf) cancelAnimationFrame(raf);
		cleanup();
	};
	const onKey = (e: KeyboardEvent) => {
		if (['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(e.key)) cancel();
	};
	if (typeof window === 'undefined') return () => {};
	window.addEventListener('wheel', cancel, { passive: true });
	window.addEventListener('touchmove', cancel, { passive: true });
	window.addEventListener('keydown', onKey);
	const tick = () => {
		if (cancelled) return;
		const el = select();
		if (el) {
			const r = el.getBoundingClientRect();
			if (r.width > 0 && r.height > 0) {
				revealIfHidden(el);
				cancel();
				return;
			}
		}
		if (++frames > maxFrames) {
			cancel();
			return;
		}
		raf = requestAnimationFrame(tick);
	};
	raf = requestAnimationFrame(tick);
	return cancel;
}

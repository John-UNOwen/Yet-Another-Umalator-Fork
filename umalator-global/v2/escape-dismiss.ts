/**
 * Escape for the uma editor and the phone More sheet. An open dialog, menu
 * or tip closes first. Focus returns to the opener.
 *
 * Licensed under GPL-3.0-or-later
 */

import { useEffect, useRef } from 'preact/hooks';
import { DRAWER_LAYERS, layerWasOpen } from './components/escape-layers';

export function useEscapeDismiss(open: boolean, onDismiss: () => void) {
	const openerRef = useRef<HTMLElement | null>(null);
	const dismissRef = useRef(onDismiss);
	dismissRef.current = onDismiss;

	useEffect(() => {
		if (!open) return;
		const active = document.activeElement;
		openerRef.current = active instanceof HTMLElement && active !== document.body ? active : null;
		const onKeyDown = (e: KeyboardEvent) => {
			if (e.key !== 'Escape' || e.defaultPrevented) return;
			if (layerWasOpen(e, DRAWER_LAYERS)) return;
			e.preventDefault();
			const opener = openerRef.current;
			dismissRef.current();
			if (opener && document.contains(opener)) opener.focus();
		};
		document.addEventListener('keydown', onKeyDown);
		return () => document.removeEventListener('keydown', onKeyDown);
	}, [open]);
}

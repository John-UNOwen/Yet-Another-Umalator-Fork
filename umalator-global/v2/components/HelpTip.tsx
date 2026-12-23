/**
 * HelpTip Component
 * Icon button with a hover, click or keyboard popover card for help content.
 *
 * Copyright (c) 2026 TheCing (https://github.com/TheCing/uma-tools)
 * Licensed under GPL-3.0-or-later
 */

import { h, Fragment } from 'preact';
import type { ComponentChildren } from 'preact';
import { createPortal } from 'preact/compat';
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { CircleHelp } from 'lucide-react';

const HOVER_OPEN_MS = 150;
const HOVER_CLOSE_MS = 200;
const VIEWPORT_EDGE = 8;
const CARD_GAP = 8;

/** The portal renders under body, outside #app-v2 where the theme tokens live. */
const THEME_VARS = [
	'--color-surface-elevated',
	'--color-border',
	'--color-border-strong',
	'--color-bg-subtle',
	'--color-text',
	'--color-text-secondary',
	'--color-text-muted',
	'--color-primary',
	'--color-primary-hover',
	'--shadow-lg',
	'--glass-blur',
] as const;

type Placement = 'bottom' | 'top';

interface TipPosition {
	left: number;
	top: number;
	arrowLeft: number;
	placement: Placement;
}

interface ThemeState {
	vars: Record<string, string>;
	classes: string;
}

interface HelpTipProps {
	/** Accessible name shared by the trigger button and the popover dialog. */
	ariaLabel: string;
	children: ComponentChildren;
}

export function HelpTip({ ariaLabel, children }: HelpTipProps) {
	const [open, setOpen] = useState(false);
	const [pos, setPos] = useState<TipPosition | null>(null);
	const [theme, setTheme] = useState<ThemeState | null>(null);
	const [focusTick, setFocusTick] = useState(0);
	const cardId = `v2-help-tip-${useId()}`;

	const buttonRef = useRef<HTMLButtonElement>(null);
	const cardRef = useRef<HTMLDivElement>(null);
	const openRef = useRef(false);
	const pinnedRef = useRef(false);
	const hoverTimerRef = useRef<number | null>(null);
	const closeTimerRef = useRef<number | null>(null);
	const overButtonRef = useRef(false);
	const overCardRef = useRef(false);
	const focusFirstRef = useRef(false);

	const clearHoverTimer = useCallback(() => {
		if (hoverTimerRef.current != null) {
			window.clearTimeout(hoverTimerRef.current);
			hoverTimerRef.current = null;
		}
	}, []);

	const clearCloseTimer = useCallback(() => {
		if (closeTimerRef.current != null) {
			window.clearTimeout(closeTimerRef.current);
			closeTimerRef.current = null;
		}
	}, []);

	const syncTheme = useCallback(() => {
		const root = document.getElementById('app-v2');
		if (!root) {
			setTheme(null);
			return;
		}
		const computed = getComputedStyle(root);
		const vars: Record<string, string> = {};
		for (const name of THEME_VARS) {
			const value = computed.getPropertyValue(name).trim();
			if (value) vars[name] = value;
		}
		const classes = ['glass', 'light'].filter((c) => root.classList.contains(c)).join(' ');
		setTheme((prev) => {
			if (prev && prev.classes === classes
				&& THEME_VARS.every((name) => (prev.vars[name] ?? '') === (vars[name] ?? ''))) {
				return prev;
			}
			return { vars, classes };
		});
	}, []);

	const close = useCallback(() => {
		clearHoverTimer();
		clearCloseTimer();
		openRef.current = false;
		pinnedRef.current = false;
		overButtonRef.current = false;
		overCardRef.current = false;
		focusFirstRef.current = false;
		setOpen(false);
		setPos(null);
	}, [clearHoverTimer, clearCloseTimer]);

	const openPinned = useCallback((focusCard: boolean) => {
		clearHoverTimer();
		clearCloseTimer();
		syncTheme();
		focusFirstRef.current = focusCard;
		openRef.current = true;
		pinnedRef.current = true;
		setOpen(true);
	}, [clearHoverTimer, clearCloseTimer, syncTheme]);

	const scheduleClose = useCallback(() => {
		if (pinnedRef.current || !openRef.current || overButtonRef.current || overCardRef.current) return;
		clearCloseTimer();
		closeTimerRef.current = window.setTimeout(() => {
			closeTimerRef.current = null;
			if (!pinnedRef.current && !overButtonRef.current && !overCardRef.current) close();
		}, HOVER_CLOSE_MS);
	}, [clearCloseTimer, close]);

	const onPointerEnterButton = (e: PointerEvent) => {
		if (e.pointerType === 'touch') return;
		overButtonRef.current = true;
		clearCloseTimer();
		clearHoverTimer();
		if (openRef.current) return;
		hoverTimerRef.current = window.setTimeout(() => {
			hoverTimerRef.current = null;
			if (!overButtonRef.current || openRef.current) return;
			clearCloseTimer();
			syncTheme();
			openRef.current = true;
			setOpen(true);
		}, HOVER_OPEN_MS);
	};

	const onPointerLeaveButton = (e: PointerEvent) => {
		if (e.pointerType === 'touch') return;
		overButtonRef.current = false;
		clearHoverTimer();
		scheduleClose();
	};

	const onPointerEnterCard = (e: PointerEvent) => {
		if (e.pointerType === 'touch') return;
		overCardRef.current = true;
		clearCloseTimer();
		clearHoverTimer();
	};

	const onPointerLeaveCard = (e: PointerEvent) => {
		if (e.pointerType === 'touch') return;
		overCardRef.current = false;
		scheduleClose();
	};

	const onButtonClick = (e: MouseEvent) => {
		clearHoverTimer();
		clearCloseTimer();
		if (e.detail === 0) {
			// Enter and Space click with no pointer detail.
			if (pinnedRef.current) { close(); return; }
			openPinned(true);
			setFocusTick((n) => n + 1);
			return;
		}
		if (pinnedRef.current) { close(); return; }
		// A click that follows a hover-open pins the card instead of closing it.
		openPinned(false);
	};

	useEffect(() => () => {
		clearHoverTimer();
		clearCloseTimer();
	}, [clearHoverTimer, clearCloseTimer]);

	// Escape closes the card, and focus goes back to the button only when the card held it.
	useEffect(() => {
		if (!open) return;
		const onKeyDown = (e: KeyboardEvent) => {
			if (e.key !== 'Escape') return;
			const active = document.activeElement;
			const focusInCard = !!(cardRef.current && active && cardRef.current.contains(active));
			close();
			if (focusInCard) buttonRef.current?.focus();
		};
		document.addEventListener('keydown', onKeyDown);
		return () => document.removeEventListener('keydown', onKeyDown);
	}, [open, close]);

	// The card is portalled, so a press outside it cannot be caught by the trigger's subtree.
	useEffect(() => {
		if (!open) return;
		const onPointerDown = (e: PointerEvent) => {
			const target = e.target as Node | null;
			if (target && (buttonRef.current?.contains(target) || cardRef.current?.contains(target))) return;
			close();
		};
		document.addEventListener('pointerdown', onPointerDown, true);
		return () => document.removeEventListener('pointerdown', onPointerDown, true);
	}, [open, close]);

	// The card is fixed while the button moves with the page, so follow it on scroll and resize.
	useLayoutEffect(() => {
		if (!open) return;
		syncTheme();
		const update = () => {
			const button = buttonRef.current;
			const card = cardRef.current;
			if (!button || !card) return;
			const rect = button.getBoundingClientRect();
			const vw = document.documentElement.clientWidth || window.innerWidth;
			const vh = document.documentElement.clientHeight || window.innerHeight;
			if ((!rect.width && !rect.height) || rect.bottom < 0 || rect.top > vh) {
				close();
				return;
			}
			const cardRect = card.getBoundingClientRect();
			const cardW = cardRect.width;
			const cardH = cardRect.height;
			const belowTop = rect.bottom + CARD_GAP;
			const aboveTop = rect.top - CARD_GAP - cardH;
			const spaceBelow = vh - VIEWPORT_EDGE - belowTop;
			const spaceAbove = rect.top - CARD_GAP - VIEWPORT_EDGE;
			const placement: Placement = cardH > spaceBelow && spaceAbove > spaceBelow ? 'top' : 'bottom';
			let top = placement === 'top' ? aboveTop : belowTop;
			top = Math.max(VIEWPORT_EDGE, Math.min(top, vh - cardH - VIEWPORT_EDGE));
			let left = rect.left + rect.width / 2 - cardW / 2;
			left = Math.max(VIEWPORT_EDGE, Math.min(left, Math.max(VIEWPORT_EDGE, vw - cardW - VIEWPORT_EDGE)));
			const arrowLeft = Math.max(14, Math.min(rect.left + rect.width / 2 - left, Math.max(14, cardW - 14)));
			const next: TipPosition = {
				left: Math.round(left), top: Math.round(top), arrowLeft: Math.round(arrowLeft), placement,
			};
			setPos((prev) => (prev && prev.left === next.left && prev.top === next.top
				&& prev.arrowLeft === next.arrowLeft && prev.placement === next.placement ? prev : next));
		};
		update();
		window.addEventListener('resize', update);
		const onScroll = (e: Event) => {
			const card = cardRef.current;
			if (card && e.target instanceof Node && card.contains(e.target)) return;
			update();
		};
		window.addEventListener('scroll', onScroll, true);
		const root = document.getElementById('app-v2');
		let observer: MutationObserver | null = null;
		if (root && typeof MutationObserver !== 'undefined') {
			observer = new MutationObserver(() => {
				syncTheme();
				update();
			});
			observer.observe(root, { attributes: true, attributeFilter: ['class'] });
		}
		return () => {
			window.removeEventListener('resize', update);
			window.removeEventListener('scroll', onScroll, true);
			observer?.disconnect();
		};
	}, [open, syncTheme, close]);

	// Keyboard-opened cards move focus to the first focusable item, since the card is portalled.
	useLayoutEffect(() => {
		if (!open || !focusFirstRef.current) return;
		focusFirstRef.current = false;
		const card = cardRef.current;
		if (!card) return;
		const target = card.querySelector<HTMLElement>(
			'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
		);
		(target ?? card).focus({ preventScroll: true });
	}, [open, focusTick, pos]);

	return (
		<Fragment>
			<button
				ref={buttonRef}
				type="button"
				class={`v2-help-tip-btn${open ? ' open' : ''}`}
				aria-label={ariaLabel}
				aria-expanded={open}
				aria-controls={cardId}
				aria-haspopup="dialog"
				onClick={onButtonClick}
				onPointerEnter={onPointerEnterButton}
				onPointerLeave={onPointerLeaveButton}
			>
				<CircleHelp size={16} aria-hidden="true" />
			</button>
			{open && createPortal(
				<div
					ref={cardRef}
					id={cardId}
					class={`v2-help-tip${theme?.classes ? ` ${theme.classes}` : ''}${pos ? ' ready' : ''}`}
					role="dialog"
					aria-label={ariaLabel}
					tabIndex={-1}
					data-placement={pos?.placement ?? 'bottom'}
					style={{
						...(theme?.vars ?? {}),
						left: `${pos?.left ?? 0}px`,
						top: `${pos?.top ?? 0}px`,
						opacity: pos ? 1 : 0,
						'--arrow-left': `${pos?.arrowLeft ?? 0}px`,
					} as any}
					onPointerEnter={onPointerEnterCard}
					onPointerLeave={onPointerLeaveCard}
				>
					<div class="v2-help-tip-body">{children}</div>
					<div class="v2-help-tip-arrow" aria-hidden="true" />
				</div>,
				document.body
			)}
		</Fragment>
	);
}

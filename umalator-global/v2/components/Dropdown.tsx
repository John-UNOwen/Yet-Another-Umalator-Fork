/**
 * Dropdown Menu Component
 * For action menus and settings
 *
 * Copyright (c) 2026 TheCing (https://github.com/TheCing/uma-tools)
 * Licensed under GPL-3.0-or-later
 */

import { h } from 'preact';
import type { ComponentChildren } from 'preact';
import { useState, useRef, useEffect, useLayoutEffect } from 'preact/hooks';
import { createPortal } from 'preact/compat';
import { themePortalRoot } from './portal-root';
import { placeMenu, effectiveZoom } from './menu-fit';
import { menuKeyMove, usesArrows } from './menu-keys';

const MENU_CONTROLS = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export interface DropdownItem {
	id: string;
	label: string;
	icon?: ComponentChildren;  // String emoji or Lucide icon component
	suffix?: ComponentChildren; // Content to show after the label (e.g., delete button)
	onClick?: () => void;
	disabled?: boolean;
	danger?: boolean;
	divider?: boolean;
	custom?: ComponentChildren; // Custom content that replaces the entire item
	keepOpen?: boolean; // Don't close dropdown when this item is clicked
}

interface DropdownProps {
	trigger: ComponentChildren;
	items: DropdownItem[];
	align?: 'left' | 'right';
	className?: string;
}

interface DropdownPlacement {
	top: number;
	left: number;
	width: number;
	maxHeight: number;
	zoom: number;
}

export function Dropdown({
	trigger,
	items,
	align = 'left',
	className = '',
}: DropdownProps) {
	const [isOpen, setIsOpen] = useState(false);
	const [placement, setPlacement] = useState<DropdownPlacement | null>(null);
	const [zoom, setZoom] = useState(1);
	const containerRef = useRef<HTMLDivElement>(null);
	const menuRef = useRef<HTMLDivElement>(null);
	const naturalRef = useRef<{ width: number; height: number } | null>(null);
	const focusFirstRef = useRef(false);

	const open = (byKeyboard: boolean) => {
		focusFirstRef.current = byKeyboard;
		naturalRef.current = null;
		setZoom(effectiveZoom(containerRef.current));
		setPlacement(null);
		setIsOpen(true);
	};
	const close = () => {
		setPlacement(null);
		setIsOpen(false);
	};
	const focusTrigger = () => {
		containerRef.current?.querySelector<HTMLElement>('.v2-dropdown-trigger button, .v2-dropdown-trigger [tabindex]')?.focus({ preventScroll: true });
	};
	const controls = () => Array.from(menuRef.current?.querySelectorAll<HTMLElement>(MENU_CONTROLS) ?? []);
	const reposition = () => {
		const trigger = containerRef.current;
		const size = naturalRef.current;
		if (!trigger || !size) return;
		const rect = trigger.getBoundingClientRect();
		const next = placeMenu({
			trigger: { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right },
			viewport: { width: window.innerWidth, height: window.innerHeight },
			menu: size,
			align,
		});
		setPlacement({ ...next, zoom });
	};

	// Measure the hidden menu first, then place it where it fits the viewport.
	useLayoutEffect(() => {
		if (!isOpen || placement || !menuRef.current || !containerRef.current) return;
		const triggerRect = containerRef.current.getBoundingClientRect();
		const menuRect = menuRef.current.getBoundingClientRect();
		const size = { width: menuRect.width, height: menuRect.height };
		naturalRef.current = size;
		const next = placeMenu({
			trigger: { top: triggerRect.top, bottom: triggerRect.bottom, left: triggerRect.left, right: triggerRect.right },
			viewport: { width: window.innerWidth, height: window.innerHeight },
			menu: size,
			align,
		});
		setPlacement({ ...next, zoom });
	}, [isOpen, placement, align, zoom]);

	// The menu sits at the end of the page, so opening it by keyboard moves focus
	// in. A mouse or touch leaves focus on the trigger.
	useLayoutEffect(() => {
		if (!isOpen || !placement || !focusFirstRef.current) return;
		focusFirstRef.current = false;
		controls()[0]?.focus({ preventScroll: true });
	}, [isOpen, placement]);

	// Close on outside click
	useEffect(() => {
		function handleClickOutside(e: Event) {
			const target = e.target as Node;
			const clickedContainer = containerRef.current?.contains(target);
			const clickedMenu = menuRef.current?.contains(target);
			if (!clickedContainer && !clickedMenu) {
				close();
			}
		}
		if (isOpen) {
			document.addEventListener('pointerdown', handleClickOutside);
			return () => document.removeEventListener('pointerdown', handleClickOutside);
		}
	}, [isOpen]);

	// Captured, so a dialog's Tab trap sees focus back on the trigger.
	useEffect(() => {
		if (!isOpen) return;
		function handleKey(e: KeyboardEvent) {
			if (e.key === 'Escape') {
				close();
				focusTrigger();
				return;
			}
			const active = document.activeElement as HTMLElement | null;
			const inMenu = !!active && !!menuRef.current?.contains(active);
			if (active && active !== document.body && !inMenu && !containerRef.current?.contains(active)) return;
			const items = controls();
			const move = menuKeyMove({
				key: e.key,
				shift: e.shiftKey,
				index: active ? items.indexOf(active) : -1,
				count: items.length,
				walk: !!menuRef.current?.querySelector('.v2-dropdown-custom'),
				ownsArrows: inMenu && usesArrows(active!.tagName, (active as HTMLInputElement).type),
			});
			if (move === null) return;
			if (move === 'leave') {
				// The browser's own Tab then carries on from the trigger.
				close();
				focusTrigger();
				return;
			}
			e.preventDefault();
			items[move].focus({ preventScroll: true });
			items[move].scrollIntoView({ block: 'nearest' });
		}
		document.addEventListener('keydown', handleKey, true);
		return () => document.removeEventListener('keydown', handleKey, true);
	}, [isOpen]);

	// A portalled menu follows its trigger on scroll and resize.
	useEffect(() => {
		if (!isOpen) return;
		function handleScroll(e: Event) {
			if (menuRef.current?.contains(e.target as Node)) return;
			reposition();
		}
		function handleResize() {
			reposition();
		}
		window.addEventListener('scroll', handleScroll, true);
		window.addEventListener('resize', handleResize);
		return () => {
			window.removeEventListener('scroll', handleScroll, true);
			window.removeEventListener('resize', handleResize);
		};
	}, [isOpen, align, zoom]);

	const menuStyle = placement
		? {
			position: 'fixed',
			top: `${placement.top / placement.zoom}px`,
			left: `${placement.left / placement.zoom}px`,
			right: 'auto',
			width: `${placement.width / placement.zoom}px`,
			maxHeight: `${placement.maxHeight / placement.zoom}px`,
			zoom: placement.zoom,
		}
		: {
			position: 'fixed',
			top: '0px',
			left: '0px',
			right: 'auto',
			maxHeight: 'none',
			zoom,
			// Not visibility: the items' transition would keep them unfocusable once placed.
			opacity: 0,
		};

	const menuContent = (
		<div
			ref={menuRef}
			class={`v2-dropdown-menu ${align === 'right' ? 'align-right' : ''}`}
			style={menuStyle as any}
		>
			{items.map(item => (
				item.divider ? (
					<div key={item.id} class="v2-dropdown-divider" />
				) : item.custom ? (
					<div key={item.id} class="v2-dropdown-custom">
						{item.custom}
					</div>
				) : (
					<button
						key={item.id}
						type="button"
						class={`v2-dropdown-item ${item.disabled ? 'disabled' : ''} ${item.danger ? 'danger' : ''}`}
						onClick={() => {
							if (item.disabled || !item.onClick) return;
							// Before the action, so a dialog it opens takes focus and
							// gives it back to the trigger.
							if (!item.keepOpen) focusTrigger();
							item.onClick();
							if (!item.keepOpen) close();
						}}
						disabled={item.disabled}
					>
						{item.icon && <span class="v2-dropdown-icon">{item.icon}</span>}
						<span>{item.label}</span>
						{item.suffix}
					</button>
				)
			))}
		</div>
	);

	return (
		<div ref={containerRef} class={`v2-dropdown ${className}`}>
			<div class="v2-dropdown-trigger" onClick={(e: MouseEvent) => (isOpen ? close() : open(e.detail === 0))}>
				{trigger}
			</div>

			{isOpen && createPortal(menuContent, themePortalRoot())}
		</div>
	);
}

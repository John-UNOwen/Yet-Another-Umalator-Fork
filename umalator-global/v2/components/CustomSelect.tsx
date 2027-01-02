/**
 * Custom Select Component
 * Portal-based dropdown for proper z-index handling
 *
 * Copyright (c) 2026 TheCing (https://github.com/TheCing/uma-tools)
 * Licensed under GPL-3.0-or-later
 */

import { h, Fragment } from 'preact';
import { createPortal } from 'preact/compat';
import { useState, useRef, useEffect, useLayoutEffect } from 'preact/hooks';
import { ChevronDown, Check } from 'lucide-react';
import { themePortalRoot } from './portal-root';
import { placeMenu, effectiveZoom, type MenuRect } from './menu-fit';

export interface SelectOption {
	value: string | number | null;
	label: string;
	disabled?: boolean;
}

interface OpenState {
	zoom: number;
	trigger: MenuRect;
	width: number;
}

interface SelectPlacement {
	top: number;
	left: number;
	width: number;
	maxHeight: number;
	zoom: number;
}

interface CustomSelectProps {
	value: string | number | null;
	onChange: (value: string | number | null) => void;
	options: SelectOption[];
	placeholder?: string;
	disabled?: boolean;
	className?: string;
	ariaLabel?: string;
}

export function CustomSelect({
	value,
	onChange,
	options,
	placeholder = 'Select...',
	disabled = false,
	className = '',
	ariaLabel,
}: CustomSelectProps) {
	const [open, setOpen] = useState<OpenState | null>(null);
	const [placement, setPlacement] = useState<SelectPlacement | null>(null);
	const containerRef = useRef<HTMLDivElement>(null);
	const triggerRef = useRef<HTMLButtonElement>(null);
	const dropdownRef = useRef<HTMLDivElement>(null);
	const naturalHeightRef = useRef<number | null>(null);

	const selectedOption = options.find(opt => opt.value === value);
	const valueLabel = selectedOption ? selectedOption.label : placeholder;
	// The trigger's name carries both what the select is and what it shows,
	// without repeating a label the shown text already starts with.
	const namesItself = !!ariaLabel && (valueLabel === ariaLabel || valueLabel.startsWith(`${ariaLabel}:`));
	const accessibleName = ariaLabel && !namesItself ? `${ariaLabel}: ${valueLabel}` : valueLabel;
	const isOpen = open !== null;

	const openMenu = () => {
		const trigger = triggerRef.current;
		if (!trigger) return;
		const rect = trigger.getBoundingClientRect();
		naturalHeightRef.current = null;
		setPlacement(null);
		setOpen({
			zoom: effectiveZoom(trigger),
			trigger: { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right },
			width: rect.width,
		});
	};
	const close = (refocus: boolean) => {
		setOpen(null);
		setPlacement(null);
		if (refocus) triggerRef.current?.focus();
	};
	const reposition = () => {
		const trigger = triggerRef.current;
		const naturalHeight = naturalHeightRef.current;
		if (!trigger || !open || naturalHeight == null || placement == null) return;
		const rect = trigger.getBoundingClientRect();
		if (rect.bottom < 0 || rect.top > window.innerHeight) {
			setOpen(null);
			setPlacement(null);
			return;
		}
		const next = placeMenu({
			trigger: { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right },
			viewport: { width: window.innerWidth, height: window.innerHeight },
			menu: { width: rect.width, height: naturalHeight },
			align: 'stretch',
		});
		setPlacement({ ...next, zoom: placement.zoom });
	};

	// Measure the hidden menu at the trigger's width, then fit it to the viewport.
	useLayoutEffect(() => {
		if (!open || placement || !dropdownRef.current) return;
		const menuRect = dropdownRef.current.getBoundingClientRect();
		naturalHeightRef.current = menuRect.height;
		const next = placeMenu({
			trigger: open.trigger,
			viewport: { width: window.innerWidth, height: window.innerHeight },
			menu: { width: open.width, height: menuRect.height },
			align: 'stretch',
		});
		setPlacement({ ...next, zoom: open.zoom });
	}, [open, placement]);

	// Close on outside click (check both container and portal dropdown)
	useEffect(() => {
		function handleClickOutside(e: Event) {
			const target = e.target as Node;
			const clickedContainer = containerRef.current?.contains(target);
			const clickedDropdown = dropdownRef.current?.contains(target);
			if (!clickedContainer && !clickedDropdown) {
				close(false);
			}
		}
		if (isOpen) {
			document.addEventListener('pointerdown', handleClickOutside);
			return () => document.removeEventListener('pointerdown', handleClickOutside);
		}
	}, [isOpen]);

	const optionButtons = () =>
		Array.from(dropdownRef.current?.querySelectorAll<HTMLButtonElement>('button:not([disabled])') ?? []);

	// The list sits outside the trigger, so keyboard focus moves into it:
	// the chosen option, then arrow keys.
	useEffect(() => {
		if (!open || !placement) return;
		const items = optionButtons();
		const chosen = dropdownRef.current?.querySelector<HTMLButtonElement>('button.selected:not([disabled])');
		(chosen ?? items[0])?.focus({ preventScroll: true });
		chosen?.scrollIntoView({ block: 'nearest' });
	}, [open, placement]);

	useEffect(() => {
		function handleKey(e: KeyboardEvent) {
			if (e.key === 'Escape') { close(true); return; }
			// Back on the trigger first, so Tab carries on from where the select sits.
			if (e.key === 'Tab') { close(true); return; }
			const items = optionButtons();
			if (!items.length) return;
			const at = items.indexOf(document.activeElement as HTMLButtonElement);
			let next = -1;
			if (e.key === 'ArrowDown') next = at < 0 ? 0 : Math.min(items.length - 1, at + 1);
			else if (e.key === 'ArrowUp') next = at < 0 ? items.length - 1 : Math.max(0, at - 1);
			else if (e.key === 'Home') next = 0;
			else if (e.key === 'End') next = items.length - 1;
			if (next < 0) return;
			e.preventDefault();
			items[next].focus({ preventScroll: true });
			items[next].scrollIntoView({ block: 'nearest' });
		}
		if (isOpen) {
			document.addEventListener('keydown', handleKey);
			return () => document.removeEventListener('keydown', handleKey);
		}
	}, [isOpen]);

	// A portalled list follows its trigger on scroll and resize.
	useEffect(() => {
		function handleScroll(e: Event) {
			// Don't reposition while scrolling inside the dropdown.
			if (dropdownRef.current?.contains(e.target as Node)) {
				return;
			}
			reposition();
		}
		function handleResize() {
			reposition();
		}
		if (isOpen) {
			window.addEventListener('scroll', handleScroll, true);
			window.addEventListener('resize', handleResize);
			return () => {
				window.removeEventListener('scroll', handleScroll, true);
				window.removeEventListener('resize', handleResize);
			};
		}
	}, [isOpen, placement]);

	const style = open
		? placement
			? {
				position: 'fixed',
				top: `${placement.top / placement.zoom}px`,
				left: `${placement.left / placement.zoom}px`,
				width: `${placement.width / placement.zoom}px`,
				maxHeight: `${placement.maxHeight / placement.zoom}px`,
				zoom: placement.zoom,
			}
			: {
				position: 'fixed',
				top: '0px',
				left: '0px',
				width: `${open.width / open.zoom}px`,
				maxHeight: 'none',
				zoom: open.zoom,
				visibility: 'hidden',
			}
		: undefined;

	const dropdownContent = open && createPortal(
		<div
			ref={dropdownRef}
			class="v2-select-dropdown v2-select-dropdown-portal"
			role="listbox"
			style={style as any}
		>
			{options.map(option => (
				<button
					key={String(option.value)}
					type="button"
					class={`v2-select-option ${option.value === value ? 'selected' : ''} ${option.disabled ? 'disabled' : ''}`}
					role="option"
					aria-selected={option.value === value}
					onClick={() => {
						if (!option.disabled) {
							onChange(option.value);
							close(true);
						}
					}}
					disabled={option.disabled}
				>
					{option.label}
					{option.value === value && <Check className="v2-select-check" size={14} />}
				</button>
			))}
		</div>,
		themePortalRoot()
	);

	return (
		<>
			<div
				ref={containerRef}
				class={`v2-select ${isOpen ? 'open' : ''} ${disabled ? 'disabled' : ''} ${className}`}
			>
				<button
					ref={triggerRef}
					type="button"
					class="v2-select-trigger"
					aria-haspopup="listbox"
					aria-expanded={isOpen}
					aria-label={accessibleName}
					onClick={() => !disabled && (isOpen ? close(false) : openMenu())}
					onKeyDown={(e) => {
						if (!isOpen && !disabled && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
							e.preventDefault();
							openMenu();
						}
					}}
					disabled={disabled}
				>
					<span class="v2-select-value">
						{valueLabel}
					</span>
					<ChevronDown className="v2-select-chevron" size={14} />
				</button>
			</div>
			{dropdownContent}
		</>
	);
}

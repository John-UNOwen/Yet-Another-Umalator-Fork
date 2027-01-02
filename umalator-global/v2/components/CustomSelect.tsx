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

export interface SelectOption {
	value: string | number | null;
	label: string;
	disabled?: boolean;
}

interface DropdownPosition {
	top: number;
	left: number;
	width: number;
}

interface CustomSelectProps {
	value: string | number | null;
	onChange: (value: string | number | null) => void;
	options: SelectOption[];
	placeholder?: string;
	disabled?: boolean;
	className?: string;
}

export function CustomSelect({
	value,
	onChange,
	options,
	placeholder = 'Select...',
	disabled = false,
	className = ''
}: CustomSelectProps) {
	const [isOpen, setIsOpen] = useState(false);
	const [position, setPosition] = useState<DropdownPosition | null>(null);
	const containerRef = useRef<HTMLDivElement>(null);
	const triggerRef = useRef<HTMLButtonElement>(null);
	const dropdownRef = useRef<HTMLDivElement>(null);

	const selectedOption = options.find(opt => opt.value === value);

	// Calculate dropdown position when opening
	useLayoutEffect(() => {
		if (isOpen && triggerRef.current) {
			const rect = triggerRef.current.getBoundingClientRect();
			setPosition({
				top: rect.bottom + 4,
				left: rect.left,
				width: rect.width
			});
		}
	}, [isOpen]);

	// Close on outside click (check both container and portal dropdown)
	useEffect(() => {
		function handleClickOutside(e: Event) {
			const target = e.target as Node;
			const clickedContainer = containerRef.current?.contains(target);
			const clickedDropdown = dropdownRef.current?.contains(target);
			if (!clickedContainer && !clickedDropdown) {
				setIsOpen(false);
			}
		}
		if (isOpen) {
			document.addEventListener('pointerdown', handleClickOutside);
			return () => document.removeEventListener('pointerdown', handleClickOutside);
		}
	}, [isOpen]);

	const optionButtons = () =>
		Array.from(dropdownRef.current?.querySelectorAll<HTMLButtonElement>('button:not([disabled])') ?? []);
	const close = (refocus: boolean) => {
		setIsOpen(false);
		if (refocus) triggerRef.current?.focus();
	};

	// The list is portaled to <body>, out of the Tab order, so keyboard use needs
	// focus moved into it: the chosen option first, then the arrow keys walk it.
	useEffect(() => {
		if (!isOpen || !position) return;
		const items = optionButtons();
		const chosen = dropdownRef.current?.querySelector<HTMLButtonElement>('button.selected:not([disabled])');
		(chosen ?? items[0])?.focus({ preventScroll: true });
		chosen?.scrollIntoView({ block: 'nearest' });
	}, [isOpen, position]);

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

	// Close on scroll outside dropdown (but allow scrolling inside)
	useEffect(() => {
		function handleScroll(e: Event) {
			// Don't close if scrolling inside the dropdown
			if (dropdownRef.current?.contains(e.target as Node)) {
				return;
			}
			setIsOpen(false);
		}
		if (isOpen) {
			window.addEventListener('scroll', handleScroll, true);
			return () => window.removeEventListener('scroll', handleScroll, true);
		}
	}, [isOpen]);

	const dropdownContent = isOpen && position && createPortal(
		<div
			ref={dropdownRef}
			class="v2-select-dropdown v2-select-dropdown-portal"
			role="listbox"
			style={{
				position: 'fixed',
				top: `${position.top}px`,
				left: `${position.left}px`,
				width: `${position.width}px`
			}}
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
					onClick={() => !disabled && setIsOpen(!isOpen)}
					onKeyDown={(e) => {
						if (!isOpen && !disabled && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
							e.preventDefault();
							setIsOpen(true);
						}
					}}
					disabled={disabled}
				>
					<span class="v2-select-value">
						{selectedOption ? selectedOption.label : placeholder}
					</span>
					<ChevronDown className="v2-select-chevron" size={14} />
				</button>
			</div>
			{dropdownContent}
		</>
	);
}

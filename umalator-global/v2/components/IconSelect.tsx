/**
 * Icon Select Component
 * For selecting from icon-based options (aptitudes, moods, etc.)
 *
 * Copyright (c) 2026 TheCing (https://github.com/TheCing/uma-tools)
 * Licensed under GPL-3.0-or-later
 */

import { h, Fragment } from 'preact';
import { createPortal } from 'preact/compat';
import { useState, useRef, useEffect, useLayoutEffect } from 'preact/hooks';
import { ChevronDown } from 'lucide-react';
import { themePortalRoot } from './portal-root';
import { Tooltip } from './Tooltip';
import { placeMenu, effectiveZoom, type MenuRect } from './menu-fit';

interface DropdownPosition {
	top: number;
	left: number;
	width: number;
	maxHeight: number;
	zoom: number;
}

interface OpenState {
	zoom: number;
	trigger: MenuRect;
	minWidth: number;
	horizontal: boolean;
}

export interface IconOption {
	value: string | number;
	iconSrc: string;
	label?: string;  // Optional label shown on hover/tooltip
}

interface IconSelectProps {
	value: string | number;
	onChange: (value: string | number) => void;
	options: IconOption[];
	className?: string;
	iconSize?: number;  // Size of icons in pixels (height when autoWidth)
	horizontal?: boolean;  // Layout options horizontally
	autoWidth?: boolean;  // If true, icons have auto width with fixed height
	ariaLabel?: string;
}

export function IconSelect({
	value,
	onChange,
	options,
	className = '',
	iconSize = 24,
	horizontal = true,
	autoWidth = false,
	ariaLabel,
}: IconSelectProps) {
	const [open, setOpen] = useState<OpenState | null>(null);
	const [position, setPosition] = useState<DropdownPosition | null>(null);
	const containerRef = useRef<HTMLDivElement>(null);
	const triggerRef = useRef<HTMLButtonElement>(null);
	const dropdownRef = useRef<HTMLDivElement>(null);
	const naturalRef = useRef<{ width: number; height: number } | null>(null);

	const selectedOption = options.find(opt => opt.value === value);
	const valueLabel = selectedOption?.label || String(value);
	// The trigger's name carries both what the select is and what it shows.
	const accessibleName = ariaLabel ? `${ariaLabel}: ${valueLabel}` : valueLabel;
	const isOpen = open !== null;

	const openMenu = () => {
		const trigger = triggerRef.current;
		if (!trigger) return;
		const rect = trigger.getBoundingClientRect();
		const zoom = effectiveZoom(trigger);
		const isMobile = window.innerWidth <= 768;
		const localWidth = isMobile ? 0 : (horizontal ? Math.max(rect.width / zoom, options.length * (iconSize + 8) + 16) : rect.width / zoom);
		naturalRef.current = null;
		setPosition(null);
		setOpen({ zoom, trigger: { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right }, minWidth: localWidth, horizontal: horizontal && localWidth > 0 });
	};
	const close = () => {
		setOpen(null);
		setPosition(null);
	};
	const reposition = () => {
		const trigger = triggerRef.current;
		const size = naturalRef.current;
		if (!trigger || !open || !size || !position) return;
		const rect = trigger.getBoundingClientRect();
		if (rect.bottom < 0 || rect.top > window.innerHeight) {
			setOpen(null);
			setPosition(null);
			return;
		}
		const next = placeMenu({
			trigger: { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right },
			viewport: { width: window.innerWidth, height: window.innerHeight },
			menu: size,
			align: 'left',
		});
		setPosition({ ...next, zoom: position.zoom });
	};

	// Measure the hidden list, then place it where it fits the viewport.
	useLayoutEffect(() => {
		if (!open || position || !dropdownRef.current) return;
		const rect = dropdownRef.current.getBoundingClientRect();
		naturalRef.current = { width: rect.width, height: rect.height };
		const next = placeMenu({
			trigger: open.trigger,
			viewport: { width: window.innerWidth, height: window.innerHeight },
			menu: { width: rect.width, height: rect.height },
			align: 'left',
		});
		setPosition({ ...next, zoom: open.zoom });
	}, [open, position]);

	// Close on outside click
	useEffect(() => {
		function handleClickOutside(e: Event) {
			const target = e.target as Node;
			const clickedContainer = containerRef.current?.contains(target);
			const clickedDropdown = dropdownRef.current?.contains(target);
			if (!clickedContainer && !clickedDropdown) {
				close();
			}
		}
		if (isOpen) {
			document.addEventListener('pointerdown', handleClickOutside);
			return () => document.removeEventListener('pointerdown', handleClickOutside);
		}
	}, [isOpen]);

	// Close on escape
	useEffect(() => {
		function handleEscape(e: KeyboardEvent) {
			if (e.key === 'Escape') {
				close();
				triggerRef.current?.focus();
			}
		}
		if (isOpen) {
			document.addEventListener('keydown', handleEscape);
			return () => document.removeEventListener('keydown', handleEscape);
		}
	}, [isOpen]);

	useEffect(() => {
		if (!isOpen) return;
		function handleScroll(e: Event) {
			if (dropdownRef.current?.contains(e.target as Node)) return;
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
	}, [isOpen, position]);

	// Keyboard shortcut: type a letter/number to select matching option
	const handleKeyDown = (e: KeyboardEvent) => {
		const key = e.key.toUpperCase();
		const match = options.find(opt => String(opt.value).toUpperCase() === key);
		if (match) {
			e.preventDefault();
			onChange(match.value);
		}
	};

	const style = open
		? position
			? {
				position: 'fixed',
				top: `${position.top / position.zoom}px`,
				left: `${position.left / position.zoom}px`,
				width: `${position.width / position.zoom}px`,
				maxHeight: `${position.maxHeight / position.zoom}px`,
				zoom: position.zoom,
				overflowX: open.horizontal ? 'auto' : undefined,
			}
			: {
				position: 'fixed',
				top: '0px',
				left: '0px',
				minWidth: open.minWidth > 0 ? `${open.minWidth}px` : undefined,
				maxHeight: 'none',
				zoom: open.zoom,
				visibility: 'hidden',
			}
		: undefined;

	const dropdownContent = open && createPortal(
		<div
			ref={dropdownRef}
			class={`v2-icon-select-dropdown ${open.horizontal ? 'horizontal' : 'vertical'}`}
			style={style as any}
		>
			{options.map(option => (
				<Tooltip key={option.value} content={option.label || ''} position="bottom" delay={200}>
					<button
						type="button"
						class={`v2-icon-select-option ${option.value === value ? 'selected' : ''}`}
						onClick={() => {
							onChange(option.value);
							close();
						}}
					>
						<img
							src={option.iconSrc}
							alt={option.label || String(option.value)}
							style={{ width: autoWidth ? 'auto' : `${iconSize}px`, height: `${iconSize}px` }}
						/>
					</button>
				</Tooltip>
			))}
		</div>,
		themePortalRoot()
	);

	return (
		<>
			<div
				ref={containerRef}
				class={`v2-icon-select ${isOpen ? 'open' : ''} ${className}`}
			>
				<Tooltip content={selectedOption?.label || ''} position="bottom">
					<button
						ref={triggerRef}
						type="button"
						class="v2-icon-select-trigger"
						aria-haspopup="listbox"
						aria-expanded={isOpen}
						aria-label={accessibleName}
						onClick={() => (isOpen ? close() : openMenu())}
						onKeyDown={handleKeyDown}
					>
						{selectedOption && (
							<img
								src={selectedOption.iconSrc}
								alt={selectedOption.label || String(selectedOption.value)}
								style={{ width: autoWidth ? 'auto' : `${iconSize}px`, height: `${iconSize}px` }}
							/>
						)}
						<ChevronDown className="v2-icon-select-chevron" size={12} color="#a8aebb" />
					</button>
				</Tooltip>
			</div>
			{dropdownContent}
		</>
	);
}

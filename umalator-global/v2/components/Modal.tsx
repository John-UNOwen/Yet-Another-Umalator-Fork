/**
 * Modal Component
 * Base modal with header, body, and footer sections
 *
 * Copyright (c) 2026 TheCing (https://github.com/TheCing/uma-tools)
 * Licensed under GPL-3.0-or-later
 */

import { h } from 'preact';
import type { ComponentChildren } from 'preact';
import { useEffect, useRef } from 'preact/hooks';
import { X } from 'lucide-react';
import { useBackdropClose } from './backdrop';
import { MENU_LAYERS, layerWasOpen } from './escape-layers';
import { lockPageScroll } from './scroll-lock';

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
let modalSeq = 0;
// Open dialogs, innermost last. A dialog can open another (the Team editor
// holds the uma panel, whose save box is a Modal too); only the innermost one
// answers Escape and keeps Tab inside it.
const openStack: string[] = [];
const isTop = (id: string) => openStack[openStack.length - 1] === id;

interface ModalProps {
	isOpen: boolean;
	onClose: () => void;
	title?: string;
	children: ComponentChildren;
	footer?: ComponentChildren;
	size?: 'sm' | 'md' | 'lg' | 'xl';
	closeOnBackdrop?: boolean;
	closeOnEscape?: boolean;
	className?: string;
	/** Selector for the element that takes focus when the dialog opens. */
	initialFocus?: string;
}

export function Modal({
	isOpen,
	onClose,
	title,
	children,
	footer,
	size = 'md',
	closeOnBackdrop = true,
	closeOnEscape = true,
	className = '',
	initialFocus
}: ModalProps) {
	const panelRef = useRef<HTMLDivElement>(null);
	const backdrop = useBackdropClose(closeOnBackdrop ? onClose : undefined);
	const titleId = useRef(`v2-modal-title-${++modalSeq}`).current;

	// A dialog takes focus when it opens, keeps Tab inside it, and gives focus
	// back to what opened it when it closes.
	useEffect(() => {
		if (!isOpen) return;
		const opener = document.activeElement as HTMLElement | null;
		const panel = panelRef.current;
		const chosen = initialFocus ? panel?.querySelector<HTMLElement>(initialFocus) : null;
		const field = panel?.querySelector<HTMLElement>('input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled])');
		const first = panel?.querySelector<HTMLElement>(FOCUSABLE);
		const target = chosen ?? field ?? first ?? panel;
		target?.focus();
		// A hidden field takes no focus, and Escape only works from inside the dialog.
		if (panel && !panel.contains(document.activeElement)) panel.focus();
		if (target && target === field && (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement)) {
			target.select();
		}
		openStack.push(titleId);
		function trapTab(e: KeyboardEvent) {
			if (e.key !== 'Tab' || !panel || !isTop(titleId)) return;
			// Focus in a picker portaled to <body> (the skill picker) belongs to that picker.
			const focused = document.activeElement;
			if (focused && focused !== document.body && !panel.contains(focused)) return;
			const items = Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(el => el.offsetParent !== null);
			if (!items.length) { e.preventDefault(); panel.focus(); return; }
			const head = items[0], tail = items[items.length - 1];
			const at = document.activeElement;
			if (e.shiftKey && (at === head || !panel.contains(at))) { e.preventDefault(); tail.focus(); }
			else if (!e.shiftKey && (at === tail || !panel.contains(at))) { e.preventDefault(); head.focus(); }
		}
		document.addEventListener('keydown', trapTab);
		return () => {
			document.removeEventListener('keydown', trapTab);
			const at = openStack.indexOf(titleId);
			if (at >= 0) openStack.splice(at, 1);
			if (opener && document.contains(opener)) {
				// A dialog that reopened before this cleanup runs owns focus now.
				const openerInOpenDialog = openStack.some((id) => {
					const titleEl = document.getElementById(id);
					return !!titleEl?.closest('.v2-modal')?.contains(opener);
				});
				if (openStack.length === 0 || openerInOpenDialog) opener.focus();
			}
		};
	}, [isOpen]);

	// Close on escape
	useEffect(() => {
		function handleEscape(e: KeyboardEvent) {
			if (e.key !== 'Escape' || e.defaultPrevented || !closeOnEscape || !isTop(titleId)) return;
			// An open menu, picker or help card closes on its own. A tooltip doesn't count.
			if (layerWasOpen(e, MENU_LAYERS)) return;
			// Escape in a picker portaled outside this dialog closes that picker only.
			const t = e.target as Node | null;
			const panel = panelRef.current;
			if (panel && t instanceof Node && t !== document.body && !panel.contains(t)) return;
			// One press closes one dialog, whatever order the handlers run in.
			e.preventDefault();
			onClose();
		}
		if (isOpen) {
			document.addEventListener('keydown', handleEscape);
			return () => document.removeEventListener('keydown', handleEscape);
		}
	}, [isOpen, closeOnEscape, onClose]);

	useEffect(() => (isOpen ? lockPageScroll() : undefined), [isOpen]);

	if (!isOpen) return null;

	return (
		<div class="v2-modal-overlay" {...backdrop}>
			<div
				ref={panelRef}
				class={`v2-modal v2-modal-${size} ${className}`}
				role="dialog"
				aria-modal="true"
				aria-labelledby={title ? titleId : undefined}
				tabIndex={-1}
				onClick={e => e.stopPropagation()}
			>
				{title && (
					<div class="v2-modal-header">
						<h2 class="v2-modal-title" id={titleId}>{title}</h2>
						<button
							type="button"
							class="v2-modal-close"
							onClick={onClose}
							aria-label="Close"
						>
							<X size={16} />
						</button>
					</div>
				)}

				<div class="v2-modal-body">
					{children}
				</div>

				{footer && (
					<div class="v2-modal-footer">
						{footer}
					</div>
				)}
			</div>
		</div>
	);
}

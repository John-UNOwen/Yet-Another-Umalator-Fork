/**
 * Undo notice: one at a time, with an action button and a close X.
 *
 * A notice stays until it is used, closed or replaced. Small edits time out
 * after 12 seconds, paused while the pointer or keyboard focus is on it. A
 * persistent notice (timeout null), such as a loaded share link, never times
 * out and comes back after a transient notice that hid it ends. The host
 * mounts once and draws the notice above the phone's bottom bar.
 *
 * Licensed under GPL-3.0-or-later
 */

import { h } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { createPortal } from 'preact/compat';
import { X } from 'lucide-react';
import { themePortalRoot } from './portal-root';

export interface UndoNoticeOptions {
	text: string;
	actionLabel?: string;
	onAction: () => void;
	/** Runs when the notice ends by its action, close X or timeout, not when another notice replaces it. */
	onClose?: () => void;
	/** Milliseconds until the notice goes by itself, or null to keep it until used or closed. */
	timeout?: number | null;
	/** Re-showing a notice with the same id updates it without ending it. */
	noticeId?: string;
}

interface ActiveNotice extends UndoNoticeOptions {
	key: number;
}

export const UNDO_NOTICE_MS = 12000;

let seq = 0;
let active: ActiveNotice | null = null;
// Persistent notices hidden by a newer notice, restored when it ends.
let suspended: ActiveNotice[] = [];
const listeners = new Set<(notice: ActiveNotice | null) => void>();

function setActive(next: ActiveNotice | null) {
	active = next;
	for (const listener of [...listeners]) listener(active);
}

function endNotice(notice: ActiveNotice) {
	if (active !== notice) return;
	active = null;
	for (const listener of [...listeners]) listener(null);
}

function runClose(notice: ActiveNotice) {
	try {
		notice.onClose?.();
	} catch {
		// Cleanup must not block the next notice.
	}
}

function restoreSuspended() {
	if (active || suspended.length === 0) return;
	const next = suspended.pop()!;
	setActive({ ...next, key: ++seq });
}

/** Show a notice, replacing any current one without ending it. */
export function showUndoNotice(options: UndoNoticeOptions): void {
	if (active) {
		if (options.noticeId && active.noticeId === options.noticeId) {
			setActive({ ...options, key: ++seq });
			return;
		}
		if (active.timeout === null) {
			suspended = suspended.filter((n) => !(active?.noticeId && n.noticeId === active.noticeId));
			suspended.push(active);
		}
	}
	if (options.timeout === null && options.noticeId) {
		suspended = suspended.filter((n) => n.noticeId !== options.noticeId);
	}
	setActive({ ...options, key: ++seq });
}

export function closeUndoNotice(): void {
	const current = active;
	if (!current) return;
	endNotice(current);
	runClose(current);
	restoreSuspended();
}

interface UndoNoticeProps {
	notice: ActiveNotice;
	onDone: (action: boolean) => void;
}

function UndoNotice({ notice, onDone }: UndoNoticeProps) {
	const [paused, setPaused] = useState(false);
	const remaining = useRef<number>(notice.timeout ?? 0);

	useEffect(() => {
		if (notice.timeout == null || paused) return;
		const startedAt = Date.now();
		const timer = window.setTimeout(() => onDone(false), Math.max(0, remaining.current));
		return () => {
			window.clearTimeout(timer);
			remaining.current -= Date.now() - startedAt;
		};
	}, [paused, notice.timeout, onDone]);

	return (
		<div
			class="v2-undo-notice"
			role="status"
			onPointerEnter={() => setPaused(true)}
			onPointerLeave={() => setPaused(false)}
			onFocusIn={() => setPaused(true)}
			onFocusOut={(e) => {
				const next = (e as FocusEvent).relatedTarget as Node | null;
				if (!next || !(e.currentTarget as HTMLElement).contains(next)) setPaused(false);
			}}
		>
			<span class="v2-undo-notice-text">{notice.text}</span>
			<button
				type="button"
				class="v2-undo-notice-action"
				onClick={() => onDone(true)}
			>
				{notice.actionLabel ?? 'Undo'}
			</button>
			<button
				type="button"
				class="v2-undo-notice-close"
				aria-label="Close"
				onClick={() => onDone(false)}
			>
				<X size={14} />
			</button>
		</div>
	);
}

/** Mount once in the app and draw the current notice. */
export function UndoNoticeHost({ shareNotice = null }: { shareNotice?: string | null } = {}) {
	const [notice, setNotice] = useState<ActiveNotice | null>(active);

	useEffect(() => {
		listeners.add(setNotice);
		setNotice(active);
		return () => {
			listeners.delete(setNotice);
		};
	}, []);

	if (!notice && !shareNotice) return null;

	const finish = (target: ActiveNotice, action: boolean) => {
		if (active !== target) return;
		endNotice(target);
		if (action) {
			try {
				target.onAction();
			} catch {
				// The action reports its own failures.
			}
		}
		runClose(target);
		restoreSuspended();
	};

	return createPortal(
		<div class="v2-notice-stack">
			{shareNotice && <div class="v2-share-notice" role="status">{shareNotice}</div>}
			{notice && (
				<UndoNotice key={notice.key} notice={notice} onDone={(action) => finish(notice, action)} />
			)}
		</div>,
		themePortalRoot(),
	);
}

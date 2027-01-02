/**
 * Save a build under a name.
 *
 * A used name is offered as "Name 2" first. Typing a used name says so inline
 * and turns Save into Replace, which offers Undo for the old build.
 *
 * Licensed under GPL-3.0-or-later
 */

import { h } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { Modal } from './Modal';
import { Button } from './Button';
import type { UmaState } from '../uma-state';
import {
	freeBuildName,
	saveBuild,
	savedBuildNames,
	undoBuildReplace,
	undoNewBuild,
} from '../saved-builds';
import { showUndoNotice, UNDO_NOTICE_MS } from './UndoNotice';

interface SaveBuildDialogProps {
	isOpen: boolean;
	uma: UmaState;
	/** Suggested name when it is free, e.g. the character's name. */
	defaultName: string;
	/** Folder for a new build, as when saving inside a folder. */
	folder?: string;
	onClose: () => void;
	onSaved?: () => void;
}

export function SaveBuildDialog({
	isOpen,
	uma,
	defaultName,
	folder,
	onClose,
	onSaved,
}: SaveBuildDialogProps) {
	const [name, setName] = useState('');
	const [savedNames, setSavedNames] = useState<string[]>([]);
	const [error, setError] = useState('');
	const inputRef = useRef<HTMLInputElement>(null);

	useLayoutEffect(() => {
		if (!isOpen) return;
		const names = savedBuildNames();
		setSavedNames(names);
		setError('');
		setName(freeBuildName(defaultName, names));
	}, [isOpen, defaultName]);

	useEffect(() => {
		if (!isOpen) return;
		// The name changes after the dialog opens, so select it once it is set.
		const timer = window.setTimeout(() => {
			const el = inputRef.current;
			if (!el || !el.isConnected) return;
			el.focus();
			el.select();
		}, 0);
		return () => window.clearTimeout(timer);
	}, [isOpen, defaultName]);

	const trimmed = name.trim();
	const used = trimmed !== '' && savedNames.includes(trimmed);

	const submit = () => {
		if (!trimmed) return;
		const result = saveBuild(trimmed, uma, folder);
		if (!result.ok) {
			setError('Could not save: browser storage is full or blocked.');
			return;
		}
		if (result.replaced) {
			const old = result.replaced;
			showUndoNotice({
				text: `"${trimmed}" replaced.`,
				actionLabel: 'Undo',
				timeout: UNDO_NOTICE_MS,
				onAction: () => {
					undoBuildReplace(trimmed, old);
					onSaved?.();
				},
			});
		} else if (result.savedAt !== undefined) {
			const savedAt = result.savedAt;
			showUndoNotice({
				text: `Saved "${trimmed}".`,
				actionLabel: 'Undo',
				timeout: UNDO_NOTICE_MS,
				onAction: () => {
					if (undoNewBuild(trimmed, savedAt, uma)) onSaved?.();
				},
			});
		}
		setSavedNames(savedBuildNames());
		onSaved?.();
		onClose();
	};

	return (
		<Modal
			isOpen={isOpen}
			onClose={onClose}
			title="Save build"
			size="sm"
			footer={
				<div class="v2-modal-actions">
					<Button variant="ghost" onClick={onClose} className="v2-save-cancel">Cancel</Button>
					<Button
						variant={used ? 'danger' : 'primary'}
						onClick={submit}
						disabled={!trimmed}
						className="v2-save-submit"
					>
						{used ? 'Replace' : 'Save'}
					</Button>
				</div>
			}
		>
			<div class="v2-save-modal-content">
				<label class="v2-input-label" for="v2-save-build-name">Build name</label>
				<input
					ref={inputRef}
					id="v2-save-build-name"
					type="text"
					class="v2-input"
					value={name}
					onInput={(e) => setName((e.target as HTMLInputElement).value)}
					onKeyDown={(e) => {
						if (e.key === 'Enter' && trimmed) submit();
					}}
					placeholder="Enter a name for this build"
				/>
				{used && (
					<div class="v2-save-used" role="status">
						"{trimmed}" will be replaced.
					</div>
				)}
				{error && <div class="v2-save-error" role="alert">{error}</div>}
			</div>
		</Modal>
	);
}

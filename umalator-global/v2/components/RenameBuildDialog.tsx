/**
 * Rename a saved build, with Undo for both names.
 *
 * Licensed under GPL-3.0-or-later
 */

import { h } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { Modal } from './Modal';
import { Button } from './Button';
import { renameBuild, savedBuildNames, undoBuildRename } from '../saved-builds';
import { showUndoNotice, UNDO_NOTICE_MS } from './UndoNotice';

interface RenameBuildDialogProps {
	isOpen: boolean;
	oldName: string;
	onClose: () => void;
	onRenamed?: () => void;
}

export function RenameBuildDialog({ isOpen, oldName, onClose, onRenamed }: RenameBuildDialogProps) {
	const [name, setName] = useState(oldName);
	const [savedNames, setSavedNames] = useState<string[]>([]);
	const [error, setError] = useState('');
	const inputRef = useRef<HTMLInputElement>(null);

	useEffect(() => {
		if (!isOpen) return;
		setSavedNames(savedBuildNames());
		const timer = window.setTimeout(() => {
			const el = inputRef.current;
			if (!el || !el.isConnected) return;
			el.focus();
			el.select();
		}, 0);
		return () => window.clearTimeout(timer);
	}, [isOpen, oldName]);

	const trimmed = name.trim();
	const used = trimmed !== '' && trimmed !== oldName && savedNames.includes(trimmed);
	const unchanged = trimmed === '' || trimmed === oldName;

	const submit = () => {
		if (unchanged) return;
		const result = renameBuild(oldName, trimmed);
		if (!result.ok) {
			setError('Rename failed: storage is full or blocked.');
			return;
		}
		if (!result.changed || !result.moved) {
			onClose();
			return;
		}
		const moved = result.moved;
		const replaced = result.replaced;
		showUndoNotice({
			text: replaced ? `"${trimmed}" replaced.` : `Renamed to "${trimmed}".`,
			actionLabel: 'Undo',
			timeout: UNDO_NOTICE_MS,
			onAction: () => {
				undoBuildRename(oldName, trimmed, moved, replaced);
				onRenamed?.();
			},
		});
		onRenamed?.();
		onClose();
	};

	return (
		<Modal
			isOpen={isOpen}
			onClose={onClose}
			title="Rename build"
			size="sm"
			footer={
				<div class="v2-modal-actions">
					<Button variant="ghost" onClick={onClose} className="v2-save-cancel">Cancel</Button>
					<Button
						variant={used ? 'danger' : 'primary'}
						onClick={submit}
						disabled={unchanged}
						className="v2-save-submit"
					>
						{used ? 'Replace' : 'Rename'}
					</Button>
				</div>
			}
		>
			<div class="v2-save-modal-content">
				<label class="v2-input-label" for="v2-rename-build-name">Build name</label>
				<input
					ref={inputRef}
					id="v2-rename-build-name"
					type="text"
					class="v2-input"
					value={name}
					onInput={(e) => {
						setName((e.target as HTMLInputElement).value);
						setError('');
					}}
					onKeyDown={(e) => {
						if (e.key === 'Enter' && !unchanged) submit();
					}}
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

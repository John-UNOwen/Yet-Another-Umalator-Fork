/**
 * A confirm dialog with a "Don't ask again" choice.
 *
 * The choice is stored only when the user confirms. Callers use
 * useConfirmPrompt so a dismissed prompt runs their action at once.
 *
 * Licensed under GPL-3.0-or-later
 */

import { h, type ComponentChildren } from 'preact';
import { useCallback, useState } from 'preact/hooks';
import { createPortal } from 'preact/compat';
import { Modal } from './Modal';
import { Button } from './Button';
import { Checkbox } from './Checkbox';
import { dismissPrompt, isDismissed } from '../dismissed-prompts';
import { themePortalRoot } from './portal-root';

export interface ConfirmDialogProps {
	promptId: string;
	title: string;
	message: ComponentChildren;
	confirmLabel?: string;
	cancelLabel?: string;
	danger?: boolean;
	onConfirm: () => void;
	onCancel: () => void;
}

export function ConfirmDialog({
	promptId,
	title,
	message,
	confirmLabel = 'OK',
	cancelLabel = 'Cancel',
	danger = false,
	onConfirm,
	onCancel,
}: ConfirmDialogProps) {
	const [dontAsk, setDontAsk] = useState(false);

	const confirm = () => {
		if (dontAsk) dismissPrompt(promptId);
		onConfirm();
	};

	return (
		<Modal
			isOpen
			onClose={onCancel}
			title={title}
			size="sm"
			initialFocus={danger ? '.v2-confirm-cancel' : '.v2-confirm-ok'}
			footer={
				<div class="v2-modal-actions">
					<Button variant="ghost" onClick={onCancel} className="v2-confirm-cancel">
						{cancelLabel}
					</Button>
					<Button variant={danger ? 'danger' : 'primary'} onClick={confirm} className="v2-confirm-ok">
						{confirmLabel}
					</Button>
				</div>
			}
		>
			<div class="v2-confirm-content">
				<div class="v2-confirm-message">{message}</div>
				<Checkbox
					checked={dontAsk}
					onChange={setDontAsk}
					label="Don't ask again"
				/>
			</div>
		</Modal>
	);
}

export interface ConfirmPromptRequest {
	promptId: string;
	title: string;
	message: ComponentChildren;
	confirmLabel?: string;
	cancelLabel?: string;
	danger?: boolean;
	onConfirm: () => void;
}

/**
 * Returns `ask` and the dialog to render. A prompt the user dismissed runs its
 * action at once, without a dialog, so every caller keeps that rule.
 */
export function useConfirmPrompt() {
	const [pending, setPending] = useState<ConfirmPromptRequest | null>(null);

	const ask = useCallback((request: ConfirmPromptRequest) => {
		if (isDismissed(request.promptId)) {
			request.onConfirm();
			return;
		}
		setPending(request);
	}, []);

	const dialog = pending ? createPortal(
		<ConfirmDialog
			promptId={pending.promptId}
			title={pending.title}
			message={pending.message}
			confirmLabel={pending.confirmLabel}
			cancelLabel={pending.cancelLabel}
			danger={pending.danger}
			onConfirm={() => {
				const action = pending.onConfirm;
				setPending(null);
				action();
			}}
			onCancel={() => setPending(null)}
		/>,
		themePortalRoot(),
	) : null;

	return { ask, dialog };
}

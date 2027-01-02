/**
 * Settings action that makes dismissed confirm prompts show again.
 *
 * Licensed under GPL-3.0-or-later
 */

import { h } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { Button } from './Button';
import { dismissedCount, resetDismissed, subscribeDismissed } from '../dismissed-prompts';

interface ResetDismissedButtonProps {
	className?: string;
}

export function ResetDismissedButton({ className = '' }: ResetDismissedButtonProps) {
	const [count, setCount] = useState(dismissedCount);

	useEffect(() => {
		const update = () => setCount(dismissedCount());
		update();
		return subscribeDismissed(update);
	}, []);

	return (
		<Button
			variant="secondary"
			onClick={() => {
				resetDismissed();
				setCount(dismissedCount());
			}}
			disabled={count === 0}
			className={`v2-reset-dismissed ${className}`}
		>
			Show dismissed messages again
		</Button>
	);
}

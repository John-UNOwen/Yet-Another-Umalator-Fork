import { h } from 'preact';
import { useState } from 'preact/hooks';
import { leftOutLabel } from '../left-out';

interface LeftOutSkillsProps {
	names: readonly string[];
	className?: string;
}

/** A count of skills the import dropped, with the names on hover or after a tap. */
export function LeftOutSkills({ names, className = '' }: LeftOutSkillsProps) {
	const [open, setOpen] = useState(false);
	if (!names.length) return null;
	const detail = names.join(', ');
	return (
		<span class={`v2-left-out ${className}`}>
			<button
				type="button"
				class="v2-left-out-btn"
				title={detail}
				aria-expanded={open}
				onClick={(e) => {
					e.stopPropagation();
					setOpen((v) => !v);
				}}
			>
				{leftOutLabel(names)}
			</button>
			{open && <span class="v2-left-out-names">{detail}</span>}
		</span>
	);
}

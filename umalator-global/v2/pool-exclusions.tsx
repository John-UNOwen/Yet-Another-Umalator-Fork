/**
 * The list of skills that left a candidate pool, shared by the Skill tab and the
 * Skill Optimizer: one line per skill with the reason, an "include anyway" box per
 * skill, and a master switch for the filter.
 */
import { h, Fragment } from 'preact';
import { useState } from 'preact/hooks';
import type { PoolExclusion } from './skill-chart-utils';
import { skillDisplayName } from './skill-name';

const skillName = (id: string): string => skillDisplayName(id);

export interface PoolExclusionListProps {
	excluded: readonly PoolExclusion[];
	/** Ids the user put back into the pool. */
	included: ReadonlySet<string>;
	onToggle: (id: string) => void;
	/** The master switch: off puts every skill back except the ones the engine cannot run. */
	focusOn: boolean;
	onFocusChange: (on: boolean) => void;
	disabled?: boolean;
	/** The closed list's one line, for the number of skills left out. */
	summary: (leftOut: number) => string;
	/** Extra line under the switch, e.g. when changes apply. */
	note?: string;
}

export function PoolExclusionList(props: PoolExclusionListProps) {
	const { excluded, included, onToggle, focusOn, onFocusChange, disabled, summary, note } = props;
	// The body is only rendered while the dropdown is open. A closed <details> still
	// holds its text, and the browser's find-in-page (Ctrl+F) matches it and pops the
	// dropdown open, so a search for a skill in the chart landed here instead.
	const [open, setOpen] = useState(false);
	if (!excluded.length) return null;
	const back = excluded.filter(e => e.kind !== 'engine' && (!focusOn || included.has(e.id))).length;
	const leftOut = excluded.length - back;
	return (
		<details class="v2-pool-exclusions" style={{ fontSize: 12 }} open={open}
			onToggle={(ev) => setOpen((ev.currentTarget as HTMLDetailsElement).open)}>
			<summary style={{ cursor: 'pointer', opacity: 0.8 }}>
				{leftOut ? summary(leftOut) : 'No skills left out'}
				{back > 0 ? ` · ${back} put back` : ''}
			</summary>
			{open && <>
			<label style={{ display: 'flex', gap: 6, alignItems: 'center', margin: '4px 0', cursor: 'pointer' }}
				title="Off tests them too">
				<input type="checkbox" checked={focusOn} disabled={disabled} onChange={() => onFocusChange(!focusOn)} />
				<span>Leave out skills that can't activate here</span>
			</label>
			{note && <div style={{ opacity: 0.7, marginBottom: 4 }}>{note}</div>}
			<div style={{ maxHeight: 200, overflowY: 'auto', border: '1px solid rgba(128,128,128,0.3)', borderRadius: 6, padding: 4 }}>
				{excluded.map(e => {
					const engine = e.kind === 'engine';
					return (
						<label key={e.id} class="v2-pool-exclusion" style={{ display: 'flex', gap: 6, alignItems: 'center', padding: '2px 4px', cursor: engine ? 'default' : 'pointer', opacity: engine ? 0.6 : 1 }}
							title={engine ? 'This skill can\'t be simulated yet' : 'Include anyway'}>
							<input type="checkbox" checked={!engine && (!focusOn || included.has(e.id))}
								disabled={disabled || engine || !focusOn} onChange={() => onToggle(e.id)} />
							<span style={{ flex: '0 1 auto' }}>{skillName(e.id)}</span>
							<span style={{ flex: 1, opacity: 0.7 }}>{e.reason}</span>
						</label>
					);
				})}
			</div>
			</>}
		</details>
	);
}

/**
 * The Umas tab: your saved builds and your game roster in one place, switched
 * by a segmented control. Used in the Configure Uma drawer and in the Team
 * editor's runner picker.
 *
 * Licensed under GPL-3.0-or-later
 */

import { h } from 'preact';
import type { ComponentChildren } from 'preact';
import { Users, LayoutGrid } from 'lucide-react';
import { SegmentedControl } from './components';

export type UmasView = 'saved' | 'roster';

interface UmasHubProps {
	view: UmasView;
	onViewChange: (v: UmasView) => void;
	/** Rendered only while its view is shown. */
	saved: () => ComponentChildren;
	roster: () => ComponentChildren;
}

export function UmasHub({ view, onViewChange, saved, roster }: UmasHubProps) {
	return (
		<div class="v2-umas-hub">
			<SegmentedControl<UmasView>
				value={view}
				onChange={onViewChange}
				size="sm"
				fullWidth
				className="v2-umas-hub-switch"
				ariaLabel="Which umas to show"
				options={[
					{ value: 'saved', label: 'Saved builds', icon: <Users size={14} /> },
					{ value: 'roster', label: 'Game roster', icon: <LayoutGrid size={14} /> },
				]}
			/>
			<div class="v2-umas-hub-body">{view === 'saved' ? saved() : roster()}</div>
		</div>
	);
}

/**
 * Phone bottom nav: Uma, RUN and More. Track and Mode live in the header.
 *
 * Copyright (c) 2026 TheCing (https://github.com/TheCing/uma-tools)
 * Licensed under GPL-3.0-or-later
 */

import { h } from 'preact';
import { Users, Settings, Play, Square, X } from 'lucide-react';

export type MobileView = 'track' | 'uma' | 'settings';

interface MobileNavProps {
	activeView: MobileView;
	onViewChange: (view: MobileView) => void;
	onRun: () => void;
	/** RUN, STOP, or a waiting label. */
	runLabel: string;
	isStopping?: boolean;
	isWaiting?: boolean;
}

export function MobileNav({ activeView, onViewChange, onRun, runLabel, isStopping, isWaiting }: MobileNavProps) {
	return (
		<nav class="v2-mobile-nav">
			<button
				type="button"
				class={`v2-mobile-nav-item ${activeView === 'uma' ? 'active' : ''}`}
				onClick={() => onViewChange('uma')}
			>
				<Users size={20} />
				<span>Uma</span>
			</button>
			<button
				type="button"
				class={`v2-mobile-nav-run${isStopping ? ' stop' : ''}${isWaiting ? ' waiting' : ''}`}
				onClick={onRun}
			>
				{isStopping ? <Square size={24} /> : isWaiting ? <X size={24} /> : <Play size={24} />}
				<span>{runLabel}</span>
			</button>
			<button
				type="button"
				class={`v2-mobile-nav-item ${activeView === 'settings' ? 'active' : ''}`}
				onClick={() => onViewChange('settings')}
			>
				<Settings size={20} />
				<span>More</span>
			</button>
		</nav>
	);
}

/**
 * Mobile Bottom Navigation
 * Shows on screens < 768px, replaces side tabs
 *
 * Copyright (c) 2026 TheCing (https://github.com/TheCing/uma-tools)
 * Licensed under GPL-3.0-or-later
 */

import { h } from 'preact';
import { MapPin, Users, Settings, Play } from 'lucide-react';

export type MobileView = 'track' | 'uma' | 'settings';

interface MobileNavProps {
	activeView: MobileView;
	onViewChange: (view: MobileView) => void;
	onRun: () => void;
	isRunning?: boolean;
	/** Overrides the RUN label, e.g. STOP while the optimizer is searching. */
	runLabel?: string;
}

export function MobileNav({ activeView, onViewChange, onRun, isRunning, runLabel }: MobileNavProps) {
	return (
		<nav class="v2-mobile-nav">
			<button
				type="button"
				class={`v2-mobile-nav-item ${activeView === 'track' ? 'active' : ''}`}
				onClick={() => onViewChange('track')}
			>
				<MapPin size={20} />
				<span>Track</span>
			</button>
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
				class="v2-mobile-nav-run"
				onClick={onRun}
				disabled={isRunning}
			>
				<Play size={24} />
				<span>{isRunning ? 'Running' : runLabel ?? 'RUN'}</span>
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

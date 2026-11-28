/**
 * Compact Conditions Component
 * Weather, season, time, and ground condition selectors
 *
 * Copyright (c) 2026 TheCing (https://github.com/TheCing/uma-tools)
 * Licensed under GPL-3.0-or-later
 */

import { h, Fragment } from 'preact';
import { CustomSelect, Tooltip, Button } from './components';
import { Users } from 'lucide-react';
import { BASE_PATH } from '../../components/base-path';
import { GroundCondition } from '../../uma-skill-tools/RaceParameters';

// Ground condition options for CustomSelect
const GROUND_OPTIONS = [
	{ value: GroundCondition.Good, label: 'Firm' },
	{ value: GroundCondition.Yielding, label: 'Good' },
	{ value: GroundCondition.Soft, label: 'Soft' },
	{ value: GroundCondition.Heavy, label: 'Heavy' },
];

// Labels for tooltips
const WEATHER_LABELS = ['Sunny', 'Cloudy', 'Rainy', 'Snowy'];
const SEASON_LABELS = ['Spring', 'Summer', 'Autumn', 'Winter'];
const TIME_LABELS = ['Midday', 'Evening', 'Night'];

interface CompactConditionsProps {
	ground: number;
	setGround: (v: number) => void;
	weather: number;
	setWeather: (v: number) => void;
	season: number;
	setSeason: (v: number) => void;
	time: number;
	setTime: (v: number) => void;
	/** GlobalSim mob-field selector (mob preset, gate, compare layout) — always shown. */
	globalsimField: {
		preset: string;
		setPreset: (v: string) => void;
		gate: number | 'auto';
		setGate: (v: number | 'auto') => void;
		presets: { value: string; label: string }[];
		/** Opens the team editor (make, edit and delete fields). */
		onConfigureTeam?: () => void;
		/** Compare field layout (head-to-head opt-in); shown only in Compare mode. */
		layout?: 'mob' | 'h2h';
		setLayout?: (v: 'mob' | 'h2h') => void;
		showLayout?: boolean;
		/** Paired random streams (engine pairedRandomStreams); shown only in
		 *  Compare mode. Off = retail (official parity), on = lower-noise deltas. */
		paired?: boolean;
		setPaired?: (v: boolean) => void;
		showPaired?: boolean;
	};
}

export const GATE_OPTIONS = [
	{ value: 'auto', label: 'Gate: Auto (per seed)' },
	...Array.from({ length: 9 }, (_, g) => ({ value: g, label: `Gate ${g + 1}` })),
];

/** Ground + weather/season/time icon selectors only (no GlobalSim field controls). */
interface ConditionGroupsProps {
	ground: number;
	setGround: (v: number) => void;
	weather: number;
	setWeather: (v: number) => void;
	season: number;
	setSeason: (v: number) => void;
	time: number;
	setTime: (v: number) => void;
}

export function ConditionGroups({
	ground,
	setGround,
	weather,
	setWeather,
	season,
	setSeason,
	time,
	setTime,
}: ConditionGroupsProps) {
	return (
		<>
			<CustomSelect
				value={ground}
				onChange={(val) => setGround(val as number)}
				options={GROUND_OPTIONS}
				className="v2-ground-select"
			/>
			<div class="v2-icon-group">
				{[1, 2, 3, 4].map((w) => (
					<Tooltip key={w} content={WEATHER_LABELS[w - 1]} position="bottom">
						<button
							type="button"
							class={weather === w ? 'selected' : ''}
							onClick={() => setWeather(w)}
						>
							<img
								src={`${BASE_PATH}/icons/utx_ico_weather_0${w - 1}.png`}
								alt={WEATHER_LABELS[w - 1]}
								class="v2-condition-icon"
							/>
						</button>
					</Tooltip>
				))}
			</div>
			<div class="v2-icon-group">
				{[1, 2, 3, 4].map((s) => (
					<Tooltip key={s} content={s === 1 && season === 5 ? 'Spring (cherry blossom)' : SEASON_LABELS[s - 1]} position="bottom">
						<button
							type="button"
							// Season 5 is the cherry-blossom spring an imported race can carry.
							class={season === s || (season === 5 && s === 1) ? 'selected' : ''}
							onClick={() => setSeason(s)}
						>
							<img
								src={`${BASE_PATH}/icons/global/utx_txt_season_0${s - 1}.png`}
								alt={SEASON_LABELS[s - 1]}
								class="v2-condition-icon v2-condition-icon-season"
							/>
						</button>
					</Tooltip>
				))}
			</div>
			<div class="v2-icon-group">
				{[2, 3, 4].map((t) => (
					<Tooltip key={t} content={TIME_LABELS[t - 2]} position="bottom">
						<button
							type="button"
							class={time === t ? 'selected' : ''}
							onClick={() => setTime(t)}
						>
							<img
								src={`${BASE_PATH}/icons/utx_ico_timezone_0${t - 2}.png`}
								alt={TIME_LABELS[t - 2]}
								class="v2-condition-icon"
							/>
						</button>
					</Tooltip>
				))}
			</div>
		</>
	);
}

/** GlobalSim mob-field controls (mob preset, gate, compare layout + paired-seeds toggles). */
export function GlobalsimFieldControls({
	globalsimField,
}: {
	globalsimField: CompactConditionsProps['globalsimField'];
}) {
	return (
		<div class="v2-globalsim-field">
			{globalsimField.onConfigureTeam && (
				<Tooltip content="Make and edit the fields your uma races against" position="bottom">
					<Button
						variant="secondary"
						size="sm"
						className="v2-field-team-btn"
						onClick={globalsimField.onConfigureTeam}
						icon={<Users size={15} />}
					>
						Edit teams
					</Button>
				</Tooltip>
			)}
			<CustomSelect
				value={globalsimField.preset}
				onChange={(val) => globalsimField.setPreset(val as string)}
				options={globalsimField.presets}
				className="v2-field-preset-select"
			/>
			<CustomSelect
				value={globalsimField.gate}
				onChange={(val) => globalsimField.setGate(val as number | 'auto')}
				options={GATE_OPTIONS}
				className="v2-field-gate-select"
			/>
			{globalsimField.showLayout && globalsimField.layout && globalsimField.setLayout && (
				<div
					class="v2-mode-toggle v2-field-layout-toggle"
					title="Mob field: each build races alone against 8 mobs, so margins isolate the builds. Head-to-head: both umas share one race against 7 mobs (mirrored gate pairs, both races averaged), so debuffs, blocking and duels between your builds count — at 2 races per seed."
				>
					<button
						type="button"
						class={globalsimField.layout === 'mob' ? 'active' : ''}
						onClick={() => globalsimField.setLayout('mob')}
					>
						Mob field
					</button>
					<button
						type="button"
						class={globalsimField.layout === 'h2h' ? 'active' : ''}
						onClick={() => globalsimField.setLayout('h2h')}
					>
						Head-to-head
					</button>
				</div>
			)}
			{globalsimField.showPaired && globalsimField.setPaired && (
				<Tooltip
					content="Both builds draw from the same random streams (keyed by race seed, gate and skill), so a one-skill change keeps its activations: the paired margin noise drops ~10× while the distributions stay the same. Off keeps the retail official-parity draws. The Skill Chart always runs paired."
					position="bottom"
				>
					<label class="v2-switch v2-field-paired-toggle">
						<input
							type="checkbox"
							checked={globalsimField.paired === true}
							onChange={() => globalsimField.setPaired(!(globalsimField.paired === true))}
						/>
						<span class="v2-switch-slider" />
						<span class="v2-switch-label">Paired seeds (lower noise)</span>
					</label>
				</Tooltip>
			)}
		</div>
	);
}

export function CompactConditions({
	ground,
	setGround,
	weather,
	setWeather,
	season,
	setSeason,
	time,
	setTime,
	globalsimField,
}: CompactConditionsProps) {
	return (
		<div class="v2-conditions">
			<ConditionGroups
				ground={ground}
				setGround={setGround}
				weather={weather}
				setWeather={setWeather}
				season={season}
				setSeason={setSeason}
				time={time}
				setTime={setTime}
			/>
			<GlobalsimFieldControls globalsimField={globalsimField} />
		</div>
	);
}

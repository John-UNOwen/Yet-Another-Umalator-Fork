/**
 * Compact Conditions Component
 * Weather, season, time, and ground condition selectors
 *
 * Copyright (c) 2026 TheCing (https://github.com/TheCing/uma-tools)
 * Licensed under GPL-3.0-or-later
 */

import { h, Fragment } from 'preact';
import { CustomSelect, Tooltip, Button } from './components';
import { Users, Trophy } from 'lucide-react';
import { BASE_PATH } from '../../components/base-path';
import { GroundCondition } from '../../uma-skill-tools/RaceParameters';
import { FIELD_SIZE } from './engines/globalsim/mobs';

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
		/** Racers in the selected field, the tested uma included. */
		fieldSize: number;
		/** Opens the team editor (make, edit and delete fields). */
		onConfigureTeam?: () => void;
		/** Opens the team league (every 3-team combination raced 3v3v3). */
		onTeamLeague?: () => void;
		/** Compare field layout (team 3v3v3, mob field or head-to-head); shown only in Compare mode. */
		layout?: FieldLayout;
		setLayout?: (v: FieldLayout) => void;
		showLayout?: boolean;
		/** Paired random streams (engine pairedRandomStreams); shown only in
		 *  Compare mode. Off = retail (official parity), on = lower-noise deltas. */
		paired?: boolean;
		setPaired?: (v: boolean) => void;
		showPaired?: boolean;
	};
}

/** Compare's field layouts: 3 teams of 3, each build alone against the field, or both builds in one race. */
export type FieldLayout = 'team' | 'mob' | 'h2h';

export const LAYOUT_OPTIONS: { value: FieldLayout; label: string; title: string }[] = [
	{ value: 'team', label: 'Team', title: '3 teams of 3: you and 2 teammates against 2 rival teams' },
	{ value: 'mob', label: 'Mob field', title: 'Each build races alone against the field' },
	{ value: 'h2h', label: 'Head-to-head', title: 'Both umas in one race with the field, so they can block and debuff each other' },
];

/** Why a layout can't race a field of this many racers, or null. */
export function layoutProblem(layout: FieldLayout, fieldSize: number): string | null {
	return layout === 'team' && fieldSize !== FIELD_SIZE ? `Team races 3 teams of 3, so it needs a field of ${FIELD_SIZE} racers` : null;
}

const gateOptions = (fieldSize: number) => [
	{ value: 'auto', label: 'Gate: Auto (per seed)' },
	...Array.from({ length: fieldSize }, (_, g) => ({ value: g, label: `Gate ${g + 1}` })),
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
						Edit field
					</Button>
				</Tooltip>
			)}
			{globalsimField.onTeamLeague && (
				<Tooltip content="Race many teams of 3 against each other and rank them" position="bottom">
					<Button
						variant="secondary"
						size="sm"
						className="v2-field-team-btn"
						onClick={globalsimField.onTeamLeague}
						icon={<Trophy size={15} />}
					>
						Team league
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
				options={gateOptions(globalsimField.fieldSize)}
				className="v2-field-gate-select"
			/>
			{globalsimField.showLayout && globalsimField.layout && globalsimField.setLayout && (
				<div class="v2-mode-toggle v2-field-layout-toggle" role="group" aria-label="Layout">
					{LAYOUT_OPTIONS.map((o) => (
						<button
							type="button"
							key={o.value}
							title={layoutProblem(o.value, globalsimField.fieldSize) ?? o.title}
							disabled={layoutProblem(o.value, globalsimField.fieldSize) !== null}
							class={globalsimField.layout === o.value ? 'active' : ''}
							onClick={() => globalsimField.setLayout!(o.value)}
						>
							{o.label}
						</button>
					))}
				</div>
			)}
			{globalsimField.showPaired && globalsimField.setPaired && (
				<Tooltip
					content="Both builds share random draws, so noise drops ~10×. Off matches the game's draws."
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

/**
 * The selected skill's activation zone and median drawn over the track, and
 * the key under it that says what the colours mean.
 *
 * Licensed under GPL-3.0-or-later
 */

import { h, Fragment } from 'preact';
import type { SkillZone } from './skill-zone';
import { firesText, medianText, zoneText } from './skill-zone';
import { skillDisplayName } from './skill-name';
import { skillIconUrl } from './icon-urls';
import skillmeta from '../../skill_meta.json';

/** Narrowest box still easy to see, in the track's own units (960 wide). */
const MIN_ZONE_WIDTH = 6;
const MIN_MEDIAN_WIDTH = 8;
/** The densest bin's share of the track height. */
const BAR_HEIGHT = 0.6;

interface SkillZoneOverlayProps {
	zone: SkillZone;
	courseDistance: number;
	width: number;
	height: number;
	xOffset: number;
	yOffset: number;
}

export function SkillZoneOverlay({ zone, courseDistance, width, height, xOffset, yOffset }: SkillZoneOverlayProps) {
	/** The box of a stretch of track, widened around its middle to a minimum and kept on the track. */
	const box = (start: number, end: number, min: number) => {
		const x = start / courseDistance * width;
		const w = (end - start) / courseDistance * width;
		if (w >= min) return { x, width: w };
		return { x: Math.min(width - min, Math.max(0, x + w / 2 - min / 2)), width: min };
	};
	const outlined = (cls: string, b: { x: number; width: number }) => (
		<Fragment>
			<rect class="v2-zone-halo" x={b.x} y={1} width={b.width} height={height - 2} />
			<rect class={cls} x={b.x} y={1} width={b.width} height={height - 2} />
		</Fragment>
	);
	return (
		<svg class="v2-zone-overlay" x={xOffset} y={yOffset} width={width} height={height} pointer-events="none">
			{zone.zones.map((z) => {
				const b = box(z.start, z.end, MIN_ZONE_WIDTH);
				const scale = z.end > z.start ? b.width / (z.end - z.start) : 0;
				return (
					<Fragment>
						{outlined('v2-zone-area', b)}
						{z.bars.map((bar) => {
							const barHeight = bar.count / zone.maxCount * height * BAR_HEIGHT;
							return (
								<rect
									class="v2-zone-bar"
									x={b.x + (bar.start - z.start) * scale}
									y={height - barHeight}
									width={scale ? (bar.end - bar.start) * scale : b.width}
									height={barHeight}
								/>
							);
						})}
					</Fragment>
				);
			})}
			{outlined('v2-zone-median', box(zone.median[0], zone.median[1], MIN_MEDIAN_WIDTH))}
		</svg>
	);
}

const LINE_RUNS: Record<string, string> = {
	minrun: 'with the smallest gain',
	maxrun: 'with the biggest gain',
	meanrun: 'closest to the average gain',
};

const Swatch = ({ kind, children }: { kind: string; children: any }) => (
	<span class="v2-track-key-item"><i class={`v2-track-key-swatch ${kind}`} aria-hidden="true" />{children}</span>
);

export function CompareTrackKey() {
	return (
		<div class="v2-track-key">
			<div class="v2-track-key-row">
				<Swatch kind="uma1">Uma 1</Swatch>
				<Swatch kind="uma2">Uma 2</Swatch>
			</div>
		</div>
	);
}

interface SkillTrackKeyProps {
	/** Empty until a row is selected. */
	skillId: string;
	/** The track has moved on to a course the chart did not measure. */
	otherCourse: boolean;
	zone: SkillZone | null;
	/** A green skill, on from the start to the finish. */
	passive: boolean;
	/** Share of the races the skill fired in, undefined when the engine did not count. */
	rate?: number;
	races: number;
	/** Which race the lines come from, null until it has been raced. */
	lineRun: string | null;
	lineRaces: number;
}

export function SkillTrackKey({ skillId, otherCourse, zone, passive, rate, races, lineRun, lineRaces }: SkillTrackKeyProps) {
	// The block keeps its height without a selection: a table that moved under
	// the first click of a double-click would add another row's skill.
	if (!skillId) {
		return (
			<div class="v2-track-key v2-track-key-skill">
				<div class="v2-track-key-note">
					{otherCourse ? 'These results are from another course. Press RUN to measure this one.' : 'Click a skill in the table to see where it fires.'}
				</div>
			</div>
		);
	}
	const icon = skillIconUrl((skillmeta as Record<string, { iconId?: string }>)[skillId]?.iconId);
	return (
		<div class="v2-track-key v2-track-key-skill" aria-live="polite">
			<div class="v2-track-key-row">
				<span class="v2-track-key-skill-name">
					{icon && <img src={icon} alt="" />}
					<strong>{skillDisplayName(skillId)}</strong>
				</span>
				{rate !== undefined && <span>{firesText(rate, races)}</span>}
			</div>
			{zone ? (
				<div class="v2-track-key-row">
					<Swatch kind="zone">Can fire: {zoneText(zone)}</Swatch>
					<Swatch kind="median">Median: {medianText(zone, passive)}</Swatch>
					<span class="v2-track-key-note">Where it fired in these races, not every place its condition allows</span>
				</div>
			) : rate !== undefined && rate > 0 ? (
				<div class="v2-track-key-note">This simulation server doesn't report where skills fire.</div>
			) : null}
			{lineRun && (
				<div class="v2-track-key-row">
					<Swatch kind="uma1">Without the skill</Swatch>
					<Swatch kind="uma2">With the skill</Swatch>
					<span class="v2-track-key-note">Lines: one race of {lineRaces}, the one {LINE_RUNS[lineRun] ?? LINE_RUNS.meanrun}</span>
				</div>
			)}
		</div>
	);
}

/**
 * Where a skill fired over a run's races: a histogram of the activation
 * starts, the zones they cover, and the median activation. Pure maths and the
 * wording of the track's key, so skill-zone.test.ts can pin both.
 *
 * Licensed under GPL-3.0-or-later
 */

/** Start and end of one activation, in metres. Equal for an instant skill. */
export type Span = [number, number];

/** A fixed count keeps the bars equally wide on every course length. */
export const ZONE_BINS = 80;

/** Most rows have 25 or 50 races, which leave holes in one corner. Holes up to this many bins (55 m of 2,200) stay one zone. */
const MAX_HOLE_BINS = 2;

export interface ZoneBar { start: number; end: number; count: number }
export interface Zone { start: number; end: number; count: number; bars: ZoneBar[] }

export interface SkillZone {
	/** Stretches of filled bins, small holes included, cut to the first and last start inside. */
	zones: Zone[];
	/** Highest bar, the scale of the histogram. */
	maxCount: number;
	/** A real activation: the lower middle one by start, then end. */
	median: Span;
	count: number;
}

/** Null when there is no activation to show. The result does not depend on the order of the spans. */
export function summarizeSpans(spans: readonly Span[] | undefined, distance: number): SkillZone | null {
	if (!spans || !(distance > 0)) return null;
	// The chart's races run without a course length, so an effect that outlasts the race ends past the finish.
	const cap = (m: number) => Math.min(distance, Math.max(0, m));
	const sorted = spans
		.filter(([a, b]) => Number.isFinite(a) && Number.isFinite(b))
		.map(([a, b]): Span => [cap(a), cap(b)])
		.sort((x, y) => x[0] - y[0] || x[1] - y[1]);
	if (!sorted.length) return null;

	const width = distance / ZONE_BINS;
	const zones: Zone[] = [];
	let maxCount = 0;
	let lastBin = -Infinity;
	for (const [start] of sorted) {
		const bin = Math.min(ZONE_BINS - 1, Math.floor(start / width));
		if (bin > lastBin + 1 + MAX_HOLE_BINS) zones.push({ start, end: start, count: 0, bars: [] });
		const zone = zones[zones.length - 1];
		if (bin !== lastBin) zone.bars.push({ start: bin * width, end: (bin + 1) * width, count: 0 });
		const bar = zone.bars[zone.bars.length - 1];
		bar.count += 1;
		zone.count += 1;
		zone.end = start;
		maxCount = Math.max(maxCount, bar.count);
		lastBin = bin;
	}
	for (const zone of zones) {
		zone.bars[0].start = zone.start;
		zone.bars[zone.bars.length - 1].end = zone.end;
	}
	return { zones, maxCount, median: sorted[(sorted.length - 1) >> 1], count: sorted.length };
}

const metres = (m: number) => Math.round(m).toLocaleString('en-US');

function rangeText(start: number, end: number): string {
	if (Math.round(start) === Math.round(end)) return Math.round(start) === 0 ? 'the start' : `${metres(start)} m`;
	return `${metres(start)} to ${metres(end)} m`;
}

/** More zones than this are counted instead of listed. */
const LISTED_ZONES = 3;

export function zoneText({ zones }: SkillZone): string {
	if (zones.length > LISTED_ZONES) return `${zones.length} places, ${rangeText(zones[0].start, zones[zones.length - 1].end)}`;
	const parts = zones.map((z) => rangeText(z.start, z.end));
	return parts.length < 2 ? parts[0] : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

/** The engine gives a passive no end, so its span is only the start line and the text adds how long it lasts. */
export function medianText({ median }: SkillZone, passive = false): string {
	return rangeText(median[0], median[1]) + (passive ? ', lasts the whole race' : '');
}

/** "Fires in 91% of 200 races". Rounding never turns a rare skill into 0% or a miss into 100%. */
export function firesText(rate: number, races: number): string {
	const of = `${races.toLocaleString('en-US')} ${races === 1 ? 'race' : 'races'}`;
	if (!(rate > 0)) return `Never fired in ${of}`;
	const pct = Math.round(rate * 100);
	const shown = pct === 0 ? 'under 1%' : pct === 100 && rate < 1 ? 'over 99%' : `${pct}%`;
	return `Fires in ${shown} of ${of}`;
}

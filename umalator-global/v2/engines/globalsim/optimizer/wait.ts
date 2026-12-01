/**
 * Fixed-work wait: races still ahead over a measured race rate, so a run gated
 * by race count can show a clock. The window is long because the pipeline
 * alternates a fast ladder with short stalls.
 */

/** A 20 s window read one stalled climb screen (60 races/s) as the run's own
 *  speed (near 300), so at 90 percent of a Thorough run its wait read 865 s
 *  for 198 s of work. A 90 s window stays within 20 percent on every preset. */
export const RATE_WINDOW_MS = 90_000;

/** One progress event's race count and the time it arrived. */
export interface RateSample {
	races: number;
	at: number;
}

/** Add a sample and drop the ones older than the window. Keeps two so a rate
 *  stays measurable after a long gap. */
export function pushRateSample(samples: RateSample[], sample: RateSample): void {
	samples.push(sample);
	while (samples.length > 2 && sample.at - samples[0].at > RATE_WINDOW_MS) samples.shift();
}

/** Races per second over the window, null until two samples a second apart. */
export function raceRateOf(samples: readonly RateSample[]): number | null {
	if (samples.length < 2) return null;
	const first = samples[0];
	const last = samples[samples.length - 1];
	const dt = (last.at - first.at) / 1000;
	if (dt < 1) return null;
	const rate = (last.races - first.races) / dt;
	return rate > 0 ? rate : null;
}

/** Milliseconds of work left: the races ahead at the rate, less the time since
 *  the event that reported them. */
export function waitLeftMs(racesLeft: number, rate: number, sinceMs: number): number {
	return Math.max(0, (racesLeft / rate) * 1000 - sinceMs);
}

/**
 * Course labels and nearest-course pick for the track select.
 *
 * Licensed under GPL-3.0-or-later
 */

export interface TrackCourse {
	raceTrackId: number;
	distance: number;
	surface: number;
	course: number;
}

export interface TrackChoiceCourse extends TrackCourse {
	id: number;
}

const INOUT_LABELS: Record<number, string> = {
	2: ' inner',
	3: ' outer',
	4: ' outer to inner',
};

const surfaceLabel = (surface: number): string => surface === 1 ? 'Turf' : 'Dirt';

/** Course option text: surface only when mixed, inner/outer only when needed. */
export function courseBoxLabel(course: TrackCourse, trackCourses: readonly TrackCourse[]): string {
	const mixedSurfaces = trackCourses.some((c) => c.surface !== course.surface);
	const sameSpot = trackCourses.filter((c) => c.distance === course.distance && c.surface === course.surface);
	const needsInout = sameSpot.some((c) => c.course !== course.course);
	const inout = needsInout ? INOUT_LABELS[course.course] ?? '' : '';
	return `${mixedSurfaces ? `${surfaceLabel(course.surface)} ` : ''}${course.distance}m${inout}`;
}

/** Course on a new track nearest the current distance, same surface, tie keeping inner/outer. */
export function nearestCourseForTrack<T extends TrackChoiceCourse>(
	all: readonly T[],
	trackId: number,
	current: TrackCourse | null,
): T | null {
	const onTrack = all.filter((c) => c.raceTrackId === trackId);
	if (!onTrack.length) return null;
	if (!current) return onTrack[0];
	const sameSurface = onTrack.filter((c) => c.surface === current.surface);
	const pool = sameSurface.length ? sameSurface : onTrack;
	let best = pool[0];
	let bestGap = Math.abs(best.distance - current.distance);
	let bestInout = best.course === current.course;
	for (const c of pool.slice(1)) {
		const gap = Math.abs(c.distance - current.distance);
		const inout = c.course === current.course;
		if (gap < bestGap || (gap === bestGap && inout && !bestInout)) {
			best = c;
			bestGap = gap;
			bestInout = inout;
		}
	}
	return best;
}

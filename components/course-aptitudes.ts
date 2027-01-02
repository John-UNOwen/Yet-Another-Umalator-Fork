import tracknames from '../umalator-global/tracknames.json';

/** What a course picks grades for: surface (1 turf, 2 dirt) and distance class (1 short to 4 long). */
export interface CourseShape {
	surface: number;
	distanceType: number;
	distance?: number;
	raceTrackId?: number;
}

/** A source's raw grades on the game's 1-8 scale. Missing grades stay undefined. */
export interface CourseGrades {
	turf?: number;
	dirt?: number;
	short?: number;
	mile?: number;
	middle?: number;
	long?: number;
}

/** A source's raw grades for both surfaces and all four distance classes. */
export interface CourseAptitudeGrades {
	distanceShort: number | null;
	distanceMile: number | null;
	distanceMiddle: number | null;
	distanceLong: number | null;
	groundTurf: number | null;
	groundDirt: number | null;
}

/** The course and letters an import copied into the uma. */
export interface AppliedCourseAptitudes {
	label: string;
	surface: string;
	distance: string;
}

/** Raw grades plus the course applied from them. Plain JSON so it can be stored. */
export interface CourseAptitudeState {
	grades: CourseAptitudeGrades;
	applied?: AppliedCourseAptitudes;
}

/** The same grades in the short-key form `courseGrades` takes. */
export function gradesFromAptitudes(apt: CourseAptitudeGrades): CourseGrades {
	return {
		turf: apt.groundTurf ?? undefined,
		dirt: apt.groundDirt ?? undefined,
		short: apt.distanceShort ?? undefined,
		mile: apt.distanceMile ?? undefined,
		middle: apt.distanceMiddle ?? undefined,
		long: apt.distanceLong ?? undefined,
	};
}

const DISTANCE_KEYS = ['short', 'mile', 'middle', 'long'] as const;
const DISTANCE_NAMES = ['', 'Sprint', 'Mile', 'Medium', 'Long'];

/** The grades the selected course uses. A missing grade stays undefined so the caller can say so. */
export function courseGrades(course: CourseShape, grades: CourseGrades): { surface?: number; distance?: number } {
	const surface = course.surface === 2 ? grades.dirt : grades.turf;
	const key = DISTANCE_KEYS[Math.max(0, Math.min(3, course.distanceType - 1))];
	return { surface, distance: grades[key] };
}

/** A short player-facing name for the selected course, such as Tokyo 1600m Dirt. */
export function courseLabel(course: CourseShape): string {
	const surface = course.surface === 2 ? 'Dirt' : 'Turf';
	const track = course.raceTrackId != null
		? (tracknames as Record<string, string[]>)[String(course.raceTrackId)]?.[1]
		: undefined;
	if (track && course.distance != null) return `${track} ${course.distance}m ${surface}`;
	const kind = DISTANCE_NAMES[Math.max(1, Math.min(4, course.distanceType))];
	return kind ? `${surface} ${kind}` : surface;
}

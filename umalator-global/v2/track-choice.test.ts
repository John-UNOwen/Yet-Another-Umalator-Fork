import test from 'tape';
import { courseBoxLabel, nearestCourseForTrack, type TrackChoiceCourse } from './track-choice';

const course = (id: number, raceTrackId: number, distance: number, surface: number, courseNum: number): TrackChoiceCourse =>
	({ id, raceTrackId, distance, surface, course: courseNum });

test('course labels name inner and outer where one distance has both', (t) => {
	const kyoto = [
		course(10802, 10008, 1400, 1, 2),
		course(10803, 10008, 1400, 1, 3),
		course(10804, 10008, 1600, 1, 2),
		course(10805, 10008, 1600, 1, 3),
		course(10813, 10008, 1400, 2, 1),
	];
	t.equal(courseBoxLabel(kyoto[2], kyoto), 'Turf 1600m inner', 'inner label');
	t.equal(courseBoxLabel(kyoto[1], kyoto), 'Turf 1400m outer', 'outer label');
	t.equal(courseBoxLabel(kyoto[4], kyoto), 'Dirt 1400m', 'dirt has no inner/outer at that distance');

	const nakayama = [course(10506, 10005, 2500, 1, 2), course(10511, 10005, 2500, 2, 1)];
	t.equal(courseBoxLabel(nakayama[0], nakayama), 'Turf 2500m', 'inner is omitted when the distance has only one turf course');
	t.end();
});

test('course labels drop the surface on a one-surface track', (t) => {
	const singles = [course(1, 90001, 1200, 1, 1), course(2, 90001, 1600, 1, 1)];
	t.equal(courseBoxLabel(singles[0], singles), '1200m', 'no surface when the track has only turf');
	t.end();
});

test('changing track picks the nearest distance on the same surface', (t) => {
	const all = [
		course(10301, 10003, 1000, 1, 1),
		course(10302, 10003, 1200, 1, 2),
		course(10303, 10003, 1400, 1, 2),
		course(10304, 10003, 1600, 1, 3),
		course(10310, 10003, 1200, 2, 1),
		course(10804, 10008, 1600, 1, 2),
	];
	const kyoto = all.find((c) => c.id === 10804)!;
	t.equal(nearestCourseForTrack(all, 10003, kyoto)?.id, 10304, '1600m on turf, not the first course');
	t.end();
});

test('changing track falls back to the nearest distance when the surface is missing', (t) => {
	const all = [
		course(11101, 10101, 1200, 2, 1),
		course(11203, 10201, 2400, 1, 1),
		course(10202, 10002, 1200, 1, 1),
	];
	const turf = all[1];
	t.equal(nearestCourseForTrack(all, 10101, turf)?.id, 11101, 'nearest distance despite no turf at Ooi');
	t.end();
});

test('a distance tie keeps the same inner or outer', (t) => {
	const all = [
		course(1, 90002, 1800, 1, 2),
		course(2, 90002, 2000, 1, 2),
		course(3, 90002, 1800, 1, 3),
		course(4, 90002, 2000, 1, 3),
		course(5, 90001, 1900, 1, 2),
	];
	const current = all[4];
	t.equal(nearestCourseForTrack(all, 90002, current)?.id, 1, 'same inner wins the 1800/2000 tie');
	const outer = { ...current, course: 3 };
	t.equal(nearestCourseForTrack(all, 90002, outer)?.id, 3, 'same outer wins the tie');
	t.end();
});

test('a track with no courses leaves the current course alone', (t) => {
	const all = [course(1, 90001, 1200, 1, 1)];
	t.equal(nearestCourseForTrack(all, 99999, all[0]), null, 'no course on the track');
	t.end();
});

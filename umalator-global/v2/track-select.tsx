/**
 * V2 Track Select Component
 * Combined track and course selection
 *
 * Copyright (c) 2026 TheCing (https://github.com/TheCing/uma-tools)
 * Licensed under GPL-3.0-or-later
 */

import { h } from 'preact';
import { useState, useEffect, useCallback, useMemo } from 'preact/hooks';
import { CustomSelect } from './components';
import { courseBoxLabel, nearestCourseForTrack, type TrackChoiceCourse } from './track-choice';

// Import course and track data
import courses from '../../uma-skill-tools/data/course_data.json';
import tracknames from '../../uma-skill-tools/data/tracknames.json';

interface V2TrackSelectProps {
	courseid: number;
	setCourseid: (id: number) => void;
}

const allCourses: TrackChoiceCourse[] = Object.keys(courses).map((cid) => ({
	id: +cid,
	...(courses as any)[cid],
}));

const coursesByTrack: Record<number, TrackChoiceCourse[]> = (() => {
	const o: Record<number, TrackChoiceCourse[]> = {};
	for (const c of allCourses) {
		(o[c.raceTrackId] ??= []).push(c);
	}
	return o;
})();

export function V2TrackSelect({ courseid, setCourseid }: V2TrackSelectProps) {
	const course = (courses as any)[courseid];
	const [trackid, setTrackid] = useState<number>(course?.raceTrackId || 10001);

	// Sync trackid when courseid changes externally (e.g., from preset selection)
	useEffect(() => {
		const newCourse = (courses as any)[courseid];
		if (newCourse && newCourse.raceTrackId !== trackid) {
			setTrackid(newCourse.raceTrackId);
		}
	}, [courseid]);

	// Build track options
	const trackOptions = useMemo(() => {
		return Object.keys(tracknames).map(tid => ({
			value: +tid,
			label: (tracknames as any)[tid][1] // English name at index 1
		}));
	}, []);

	// Build course options for selected track
	const courseOptions = useMemo(() => {
		const trackCourses = coursesByTrack[trackid] || [];
		return trackCourses.map(c => ({
			value: c.id,
			label: courseBoxLabel(c, trackCourses),
		}));
	}, [trackid]);

	const changeTrack = useCallback((newTrackId: string | number | null) => {
		const tid = +(newTrackId ?? 10001);
		setTrackid(tid);
		const current = allCourses.find((c) => c.id === courseid) ?? null;
		const next = nearestCourseForTrack(allCourses, tid, current);
		if (next) setCourseid(next.id);
	}, [setCourseid, courseid]);

	const changeCourse = useCallback((newCourseId: string | number | null) => {
		setCourseid(+(newCourseId ?? courseid));
	}, [setCourseid, courseid]);

	return (
		<div class="v2-track-select">
			<CustomSelect
				value={trackid}
				onChange={changeTrack}
				options={trackOptions}
				className="v2-track-select-track"
				ariaLabel="Track"
			/>
			<CustomSelect
				value={courseid}
				onChange={changeCourse}
				options={courseOptions}
				className="v2-track-select-course"
				ariaLabel="Course"
			/>
		</div>
	);
}

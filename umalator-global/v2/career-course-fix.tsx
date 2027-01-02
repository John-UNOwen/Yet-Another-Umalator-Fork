import { h } from 'preact';
import type { CourseShape } from '../../components/course-aptitudes';
import { courseAptitudeFix } from './career-import';
import type { CareerAptitudeSource, CourseAptitudeFix } from './career-import';

export interface CareerCourseFixProps {
	career?: CareerAptitudeSource | null;
	/** Uma 1's current outfit, so another uma never gets this career's grades. */
	outfitId: string;
	course: CourseShape;
	surface: string;
	distance: string;
	onApply: (fix: CourseAptitudeFix) => void;
}

/** The one-click offer to use the career's grades for the selected course. */
export function CareerCourseFix(props: CareerCourseFixProps) {
	if (!props.career) return null;
	const careerOutfit = props.career.outfitId
		?? String(props.career.uma?.outfitId ?? '');
	if (careerOutfit !== props.outfitId) return null;
	const fix = courseAptitudeFix(
		props.career?.aptitudes,
		{ surface: props.surface, distance: props.distance },
		props.course,
	);
	if (!fix) return null;
	return (
		<div class="v2-opt-career-fix" role="status">
			<span>{fix.lead}</span>{' '}
			<button type="button" class="v2-link-btn v2-course-aptitude-btn"
				onClick={() => props.onApply(fix)}>
				{fix.action}
			</button>
		</div>
	);
}

/**
 * Shared import and skill-details logic: course aptitude selection, game export
 * grades, left-out skill naming, and the skill details labels.
 *
 * Run via: npm run test:imports
 */
(globalThis as any).CC_GLOBAL = true;

import test from 'tape';
import { courseGrades, courseLabel } from '../../components/course-aptitudes';
import { convertGameExport, tryParseImportText } from '../../components/gameExportParser';
import { activationLabel, durationNote } from './skill-details';
import { leftOutLabel, leftOutSentence, leftOutSkillNames } from './left-out';
import { attachImportMeta, takeImportMeta } from './import-meta';
import skilldata from '../skill_data.json';

const TURF_SPRINT = { surface: 1, distanceType: 1, distance: 1200, raceTrackId: 10006 };
const DIRT_MILE = { surface: 2, distanceType: 2, distance: 1600, raceTrackId: 10006 };
const DIRT_LONG = { surface: 2, distanceType: 4 };

const GRADES = { turf: 7, dirt: 2, short: 3, mile: 8, middle: 4, long: 5 };

test('courseGrades picks the selected course, not the best of each group', (t) => {
	t.deepEqual(courseGrades(TURF_SPRINT, GRADES), { surface: 7, distance: 3 }, 'turf sprint uses turf and short');
	t.deepEqual(courseGrades(DIRT_MILE, GRADES), { surface: 2, distance: 8 }, 'dirt mile uses dirt and mile');
	t.deepEqual(courseGrades(DIRT_LONG, GRADES), { surface: 2, distance: 5 }, 'dirt long uses dirt and long');
	const missing = courseGrades(DIRT_LONG, { turf: 7, short: 3 });
	t.deepEqual(missing, { surface: undefined, distance: undefined }, 'missing grades stay undefined for the caller');
	t.end();
});

test('courseLabel names the course for the import result', (t) => {
	t.equal(courseLabel(TURF_SPRINT), 'Tokyo 1200m Turf');
	t.equal(courseLabel(DIRT_MILE), 'Tokyo 1600m Dirt');
	t.equal(courseLabel(DIRT_LONG), 'Dirt Long', 'a course with no track or distance falls back to the class');
	t.end();
});

test('game export uses the selected course grades', (t) => {
	const exportObj = {
		chara_info: {
			speed: 1500, stamina: 1000, power: 1200, guts: 600, wiz: 1000,
			card_id: 100101, rarity: 5, race_running_style: 2, motivation: 3,
			proper_ground_turf: GRADES.turf, proper_ground_dirt: GRADES.dirt,
			proper_distance_short: GRADES.short, proper_distance_mile: GRADES.mile,
			proper_distance_middle: GRADES.middle, proper_distance_long: GRADES.long,
			proper_running_style_nige: 5, proper_running_style_senko: 7,
			proper_running_style_sashi: 4, proper_running_style_oikomi: 3,
			skill_array: [],
		},
	};
	const turf = convertGameExport(exportObj, TURF_SPRINT)!;
	t.equal(turf.surfaceAptitude, 'A', 'turf 7 = A');
	t.equal(turf.distanceAptitude, 'E', 'sprint 3 = E, not best mile 8 = S');
	t.equal(turf.aptitudesForCourse, 'Tokyo 1200m Turf');
	const dirt = convertGameExport(exportObj, DIRT_MILE)!;
	t.equal(dirt.surfaceAptitude, 'F', 'dirt 2 = F, not turf 7 = A');
	t.equal(dirt.distanceAptitude, 'S', 'mile 8 = S');
	t.equal(dirt.aptitudesForCourse, 'Tokyo 1600m Dirt');
	const parsed = tryParseImportText(JSON.stringify(exportObj), TURF_SPRINT)!;
	t.equal(parsed.gameExport, true, 'recognised as a game export');
	t.deepEqual(parsed.aptitudes, {
		distanceShort: 3, distanceMile: 8, distanceMiddle: 4, distanceLong: 5, groundTurf: 7, groundDirt: 2,
	}, 'the raw grades survive alongside the selected course');
	t.end();
});

test('skill activation uses wisdomCheck, not the condition text', (t) => {
	t.equal(activationLabel((skilldata as any)['200381'], 'phase==1&corner==0'), 'Wit Check',
		'a wisdomCheck skill with no random-looking condition');
	t.equal(activationLabel((skilldata as any)['10451'], 'phase_random==1&order>=2&order_rate<=40'), 'Guaranteed',
		'a skill with a random condition but wisdomCheck 0');
	const all = Object.values(skilldata as Record<string, any>);
	t.equal(
		all.filter((s) => s.wisdomCheck > 0 && activationLabel(s) !== 'Wit Check').length,
		0,
		'every wisdomCheck skill reads Wit Check',
	);
	t.equal(
		all.filter((s) => s.wisdomCheck === 0 && activationLabel(s) !== 'Guaranteed').length,
		0,
		'no wisdomCheck 0 skill reads Wit Check',
	);
	t.equal(activationLabel(undefined, 'phase_random==1'), 'Wit Check', 'a source without the field keeps the old guess');
	t.end();
});

test('duration scaling 1 is not a variable duration', (t) => {
	const plain = { baseDuration: 60000, durationScaling: 1 };
	t.equal(durationNote(plain, 1200), '(effective 7.2 s @ 1200m)', 'the plain distance-scaled duration');
	t.equal(durationNote({ baseDuration: 60000 }, 1200), '(effective 7.2 s @ 1200m)', 'absent scaling is the same');
	t.notOk(/variable/.test(durationNote(plain, 1200) ?? ''), 'no variable duration wording');
	t.equal(durationNote(plain, undefined), null, 'no course means no note');
	const variable = { baseDuration: 60000, durationScaling: 4 };
	t.ok(/variable duration/.test(durationNote(variable, 1200) ?? ''), 'scaling 4 still says variable duration');
	t.ok(/scales with HP/.test(durationNote({ baseDuration: 60000, durationScaling: 3 }, 1200) ?? ''),
		'scaling 3 keeps its HP range');
	t.end();
});

test('left-out skill names and wording', (t) => {
	t.deepEqual(leftOutSkillNames([200011, 999999, 200011, '999999-1']), ['999999'],
		'unknown ids only, deduplicated and suffix stripped');
	t.deepEqual(leftOutSkillNames([200011]), [], 'a known skill is not left out');
	t.equal(leftOutLabel(['A']), '1 skill left out');
	t.equal(leftOutLabel(['A', 'B']), '2 skills left out');
	t.equal(leftOutSentence(['A', 'B']), '2 skills left out: A, B');
	t.equal(leftOutSentence([]), '');
	t.end();
});

test('import meta rides a spread and a copy, never JSON, then is consumed once', (t) => {
	const state: any = { outfitId: '100101', skills: [] };
	attachImportMeta(state, { leftOut: ['999999'] });
	t.equal(JSON.stringify(state), '{"outfitId":"100101","skills":[]}', 'JSON leaves the symbol out');
	const copy = { ...state };
	t.same(takeImportMeta(copy)?.leftOut, ['999999'], 'a spread keeps the meta');
	t.equal(takeImportMeta(copy), undefined, 'the consumed copy does not replay it');
	t.end();
});

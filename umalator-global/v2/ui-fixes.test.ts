import test from 'tape';
import { buildHistogramBins, histogramBarSegments } from './histogram';
import { staminaAdvice, staminaAdviceText, STAMINA_EARLY_METRES, STAMINA_RECOMMENDATION } from './stamina-guidance';
import { hidesOwnedSkill, noEffectText, showsNoEffect, winRateChangeCell, winRateChangeOf } from './chart-fixes';
import { compareDisplayTallies, skillActivationNote } from './compare-display';
import { applyCourseGradesToOpened, applyFastLearnerToOpened, compareResultsStale, compareRunKey, mobPresetKey, stripFastLearner, stripForcedSkillPositions, withCourseGrades, withFastLearner } from './run-setup';
import { leftOutSentence, raceTeamLeftOutNames } from './left-out';
import { h2hOutcome, teamResultsKey, newLeagueTally, addLeagueRace } from './engines/globalsim/league';
import { addCompareFieldSeed, addFieldRecord, addOwnRecord, addRunnerRace, newFieldTally, newRunnerTally } from './engines/globalsim/field-stats';
import { filterOptimizerPool } from './optimizer-pool';
import { presets, presetLabel } from './presets';
import { rectOverlapsBand } from './run-view';
import { outfitTitle, UNKNOWN_OUTFIT } from './outfit-title';

test('histogram splits sign counts and marks ties neutral', (t) => {
	const ties = buildHistogramBins([0, 0, 0]);
	t.equal(ties.bins.reduce((n, b) => n + b.zero, 0), 3, 'all three margins are zero');
	t.equal(ties.bins.reduce((n, b) => n + b.negative + b.positive, 0), 0, 'no side counts');
	const tieSegments = ties.bins.flatMap((b) => histogramBarSegments(b, ties.maxCount, 80));
	t.deepEqual(tieSegments.map((s) => s.kind), ['tie'], 'the bar has only a neutral segment');

	const mixed = buildHistogramBins([-0.2, 0, 0.2], 1);
	t.equal(mixed.bins[0].negative, 1, 'negative side in the zero bin');
	t.equal(mixed.bins[0].zero, 1, 'tie in the zero bin');
	t.equal(mixed.bins[0].positive, 1, 'positive side in the zero bin');
	const segs = histogramBarSegments(mixed.bins[0], mixed.maxCount, 60);
	t.deepEqual(segs.map((s) => s.kind), ['uma1', 'tie', 'uma2'], 'segments stack both sides and ties');
	t.equal(segs.reduce((n, s) => n + s.height, 0), 60, 'heights fill the bar');
	t.equal(segs[1].offset, segs[0].height, 'tie sits above the negative side');
	t.end();
});

test('stamina advice fires only when HP runs out early in many races', (t) => {
	const early = new Array(400).fill(0);
	early[160] = 100;
	const warned = staminaAdvice({
		hpEmptyLeft1: early, hpEmptyLeft2: early, hpSurvivalN1: 100, hpSurvivalN2: 100,
		fullSpurtRate1: 0, fullSpurtRate2: 0,
	});
	t.equal(warned.length, 2, 'both umas warned');
	t.equal(warned[0].text,
		'Uma 1 ran out of stamina before the finish in 100% of races, often with 160 m to go.',
		'plain line names the race share and typical distance');
	t.equal(warned[1].uma, 2, 'second line for Uma 2');
	t.equal(STAMINA_RECOMMENDATION, 'Try more stamina or recovery skills.', 'recommendation makes no unmeasured claim');
	t.equal(staminaAdviceText(warned),
		'Both umas ran out of stamina before the finish in 100% of races, often with 160 m to go. Try more stamina or recovery skills.',
		'equal uma numbers share one sentence');

	const at84 = new Array(400).fill(0);
	at84[300] = 84;
	at84[300 + 1] = 0;
	const [line84] = staminaAdvice({
		hpEmptyLeft1: at84, hpSurvivalN1: 100, fullSpurtRate1: 0.4,
	});
	t.ok(/in 84% of races, often with 300 m to go/.test(line84.text), 'uses the actual empty share and median distance');
	t.equal(staminaAdviceText([line84]),
		'Uma 1 ran out of stamina before the finish in 84% of races, often with 300 m to go. Try more stamina or recovery skills.',
		'a single uma keeps its own sentence');
	const mixed = staminaAdvice({
		hpEmptyLeft1: early, hpEmptyLeft2: at84, hpSurvivalN1: 100, hpSurvivalN2: 100,
		fullSpurtRate1: 0, fullSpurtRate2: 0,
	});
	t.equal(staminaAdviceText(mixed),
		'Uma 1 ran out of stamina before the finish in 100% of races, often with 160 m to go. Uma 2 ran out of stamina before the finish in 84% of races, often with 300 m to go. Try more stamina or recovery skills.',
		'different uma numbers keep separate sentences');

	const late = new Array(400).fill(0);
	late[STAMINA_EARLY_METRES - 20] = 100;
	t.deepEqual(staminaAdvice({ hpEmptyLeft1: late, hpSurvivalN1: 100, fullSpurtRate1: 0 }), [], 'last-metre empties stay quiet');
	t.deepEqual(staminaAdvice({ hpEmptyLeft1: early, hpSurvivalN1: 100, fullSpurtRate1: 1 }), [], 'full spurt keeps it quiet');
	t.deepEqual(staminaAdvice({ hpSurvivalN1: 100, fullSpurtRate1: 0 }), [], 'no HP position data stays quiet');
	t.end();
});

test('chart fixes: Hide Owned tiers, mean effect text and net win rate', (t) => {
	const owned = new Map([['20034', '200342'], ['20033', '200331']]);
	t.equal(hidesOwnedSkill('200342', owned), true, 'owned skill hidden');
	t.equal(hidesOwnedSkill('200332', owned), true, 'lower tier hidden');
	t.equal(hidesOwnedSkill('200341', owned), false, 'upgrade stays visible');
	t.equal(hidesOwnedSkill('200011', owned), false, 'other skill stays');

	t.equal(showsNoEffect(0, [-0.004, 0.004], 25), true, 'zero mean and CI both display as 0.00');
	t.equal(showsNoEffect(0.01, [-0.004, 0.004], 25), false, 'a visible mean is an effect');
	t.equal(showsNoEffect(0, [-0.01, 0.01], 25), false, 'a visible CI is not zero effect');
	t.equal(showsNoEffect(0, [0, 0], 0), false, 'no races is not an effect claim');
	t.equal(noEffectText(25), 'No effect in 25 races');
	t.equal(noEffectText(1), 'No effect in 1 race');

	const gs = { winsGained: 0.04, winsLost: 0.01, firstRateBase: 0.1, firstRateSkill: 0.13 };
	t.ok(Math.abs(winRateChangeOf(gs) - 0.03) < 1e-12, 'net is gained minus lost');
	t.equal(winRateChangeCell(gs).text, '+3.0%');
	t.ok(/Gained: 4\.0%/.test(winRateChangeCell(gs).title) && /Lost: 1\.0%/.test(winRateChangeCell(gs).title), 'tooltip keeps both sides');
	const negative = winRateChangeCell({ winsGained: 0, winsLost: 0.02, firstRateBase: 0.1, firstRateSkill: 0.08 });
	t.equal(negative.text, '-2.0%', 'a skill that loses wins reads negative');
	const tinyPlus = winRateChangeCell({ winsGained: 1e-12, winsLost: 0, firstRateBase: 0.1, firstRateSkill: 0.1 });
	t.equal(tinyPlus.text, '0.0%', 'tiny gain does not show signed zero');
	const tinyMinus = winRateChangeCell({ winsGained: 0, winsLost: 1e-12, firstRateBase: 0.1, firstRateSkill: 0.1 });
	t.equal(tinyMinus.text, '0.0%', 'tiny loss does not show signed zero');
	t.ok(Number.isNaN(winRateChangeOf({})), 'missing shares stay missing');
	t.end();
});

test('compare display tallies use both h2h races and keep activation races', (t) => {
	const base = { races: 120, placing: [43, 0, 0, 1, 76], activated: { '200331': 120 }, ignored: 0 };
	const own = (wins: number) => ({ races: 120, placing: Array(9).fill(0).map((_, i) => i === 0 ? wins : 0), activated: { '200331': 120 } });
	const src = {
		own: [own(60), own(55)] as any,
		placing1: Array(9).fill(0).map((_, i) => i === 0 ? 123 : i === 4 ? 117 : 0),
		placing2: Array(9).fill(0).map((_, i) => i === 0 ? 117 : i === 4 ? 123 : 0),
	};
	const both = compareDisplayTallies(src)!;
	t.equal(both.own[0].races, 240, 'Uma 1 races cover both pair races');
	t.equal(both.own[0].placing[0], 123, '1st places come from the same paired-races tally as the place bars');
	t.equal(both.own[1].races, 240, 'Uma 2 races cover both pair races');
	t.equal(both.activationRaces[0], 120, 'skill activations stay on the primary races');
	t.deepEqual(both.own[0].activated, { '200331': 120 }, 'activations survive the merge');
	const mob = compareDisplayTallies({
		own: [
			{ races: 30, placing: [30, 0, 0, 0, 0], activated: {} },
			{ races: 31, placing: [31, 0, 0, 0, 0], activated: {} },
		] as any,
		placing1: [30, 0, 0, 0, 0],
		placing2: [31, 0, 0, 0, 0],
	})!;
	t.equal(mob.own[0].races, 30, 'mob counts stay one race per seed');
	t.equal(mob.activationRaces[0], 30, 'activation count is reported from the own tally');
	t.equal(compareDisplayTallies({ placing1: [1], placing2: [1] }), null, 'no own tally gives null');
	t.deepEqual(skillActivationNote(200, 200), { text: 'share of 200 races', title: '' }, 'same race base needs no help');
	t.deepEqual(skillActivationNote(200, 400), {
		text: 'share of 200 races',
		title: 'Head-to-head counts skills in half the races.',
	}, 'head-to-head explains the primary-race count');
	t.end();
});

test('rushing event stays out of runner skill tallies', (t) => {
	const own = newRunnerTally(3);
	addRunnerRace(own, 0, { kakari: 2, '200331': 1 });
	t.deepEqual(own.activated, { '200331': 1 }, 'own race drops kakari');

	const record = newRunnerTally(3);
	addOwnRecord(record, { seed: 1, finishOrder: 0, skillActivations: { kakari: 1, '200331': 1 } } as any);
	t.deepEqual(record.activated, { '200331': 1 }, 'compact record drops kakari');

	const fieldRunner = newRunnerTally(2);
	addCompareFieldSeed([fieldRunner],
		{ seed: 1, field: [{ finishOrder: 1, skillActivations: { kakari: 1 } }, { finishOrder: 0, skillActivations: { kakari: 1, '200331': 1 } }] } as any,
		{ seed: 1, field: [{ finishOrder: 1, skillActivations: { kakari: 1 } }, { finishOrder: 0, skillActivations: { kakari: 1 } }] } as any,
		[-1, 0], [-1, 0]);
	t.deepEqual(fieldRunner.activated, { '200331': 1 }, 'field runner drops kakari');

	const field = newFieldTally(2, 2);
	addFieldRecord(field,
		{ seed: 1, field: [{ finishOrder: 0, skillActivations: { kakari: 1, '200331': 1 } }, { finishOrder: 1, skillActivations: { kakari: 1 } }] } as any,
		[0, 1], [0, 1]);
	t.deepEqual(field.runners[0].activated, { '200331': 1 }, 'field record runner drops kakari');

	const league = newLeagueTally(2, 1, 2);
	t.ok(addLeagueRace(league,
		[{ finishOrder: 0, skillActivations: { kakari: 1, '200331': 1 } }, { finishOrder: 1, skillActivations: { kakari: 1 } }],
		[0, 1], [0, 0]), 'team race counted');
	t.deepEqual(league.runners[0][0].activated, { '200331': 1 }, 'team runner drops kakari');
	t.deepEqual(league.runners[1][0].activated, {}, 'a runner with only kakari shows no skills');
	t.end();
});

test('run setup keys ignore forced positions, names and seeds', (t) => {
	const a = { speed: 1500, forcedSkillPositions: { '200331': '500' } };
	const b = { speed: 1500, forcedSkillPositions: {} };
	t.deepEqual(stripForcedSkillPositions(a), { speed: 1500 }, 'strips forced positions');
	t.deepEqual(a.forcedSkillPositions, { '200331': '500' }, 'does not mutate the source');
	const base = (u: any, samples = 10) => ({
		base: [stripForcedSkillPositions(u)], samples,
	});
	t.equal(compareRunKey(base(a)), compareRunKey(base(b)), 'forced positions do not change the key');
	t.notEqual(compareRunKey(base(b, 10)), compareRunKey(base(b, 11)), 'samples matter');
	const runKey = compareRunKey(base(b, 10));
	t.notOk(compareResultsStale(runKey, runKey, 7, true, 99), 'an auto seed ignores the seed shown');
	t.notOk(compareResultsStale(runKey, runKey, 7, false, 7), 'the same manual seed stays current');
	t.ok(compareResultsStale(runKey, runKey, 7, false, 8), 'a different manual seed marks results stale');
	t.ok(compareResultsStale(runKey, compareRunKey(base(b, 11)), 7, true, 7), 'a changed setup marks results stale with auto seed on');
	t.notOk(compareResultsStale(null, runKey, 7, false, 8), 'no run is not stale');

	const fieldA = { name: 'Field A', runners: [{ speed: 1500 }] };
	const fieldB = { name: 'Renamed field', runners: [{ speed: 1500 }] };
	const fieldC = { name: 'Field A', runners: [{ speed: 1600 }] };
	t.deepEqual(mobPresetKey(fieldA), mobPresetKey(fieldB), 'a field name leaves the run key');
	t.notDeepEqual(mobPresetKey(fieldA), mobPresetKey(fieldC), 'runner changes stay in the run key');
	const key = (p: any) => compareRunKey({ base: [mobPresetKey(p)], samples: 10 });
	t.equal(key(fieldA), key(fieldB), 'renaming a custom field does not make results stale');
	t.notEqual(key(fieldA), key(fieldC), 'changing a custom field does');

	const team = (forced: Record<string, string>) => ({
		courseId: 10506, ground: 1, weather: 1, season: 4, time: 2,
		runnersPerTeam: 1, teamsPerRace: 2, racesPerLineup: 10,
		teams: [{ id: 't1', runners: [{ speed: 1500, forcedSkillPositions: forced }] }, { id: 't2', runners: [] }],
	} as any);
	t.equal(teamResultsKey(team({ '200331': '500' })), teamResultsKey(team({})), 'team outdated key ignores forced positions');
	t.end();
});

test('team h2h colour only clears 50% at 95%', (t) => {
	t.equal(h2hOutcome(240, 300), 'win', 'a clear win is green');
	t.equal(h2hOutcome(20, 300), 'loss', 'a clear loss is red');
	t.equal(h2hOutcome(151, 300), null, '50.3% after 300 races stays neutral');
	t.equal(h2hOutcome(149, 300), null, '49.7% after 300 races stays neutral');
	t.equal(h2hOutcome(150, 300), null, 'a tie stays neutral');
	t.equal(h2hOutcome(0, 0), null, 'no races has no colour');
	t.end();
});

test('optimizer pool hides learned and harmful skills', (t) => {
	const owned = new Map([['20033', '200331']]);
	t.deepEqual(filterOptimizerPool(['200331', '200332', '200333', '200341'], owned), ['200341'],
		'the learned skill and its lower tier are gone, and so is the harmful x skill');
	const lower = new Map([['20033', '200332']]);
	t.deepEqual(filterOptimizerPool(['200331', '200332', '200333'], lower), ['200331'],
		'an upgrade above the learned tier is still for sale');
	t.deepEqual(filterOptimizerPool(['200013', '200341'], new Map()), ['200341'],
		'a harmful x skill is never listed');
	t.end();
});

test('predicted presets show their expected date', (t) => {
	const predicted = presets.find((p) => p.confirmed === false)!;
	const confirmed = presets.find((p) => p.confirmed === true)!;
	t.equal(presetLabel(predicted), `CM ${predicted.id}: ${predicted.name} (expected ${predicted.date})`);
	t.equal(presetLabel(confirmed), `CM ${confirmed.id}: ${confirmed.name}`);
	t.end();
});

test('the visible band tells an off-screen target from an in-view one', (t) => {
	const band = { top: 140, bottom: 780 };
	t.notOk(rectOverlapsBand({ top: 40, bottom: 120 }, band), 'above the band');
	t.ok(rectOverlapsBand({ top: 130, bottom: 200 }, band), 'partly under the header');
	t.ok(rectOverlapsBand({ top: 400, bottom: 500 }, band), 'inside');
	t.notOk(rectOverlapsBand({ top: 790, bottom: 900 }, band), 'below the bottom bar');
	t.end();
});

test('an outfit the app does not know gets a title, not a crash', (t) => {
	t.notEqual(outfitTitle('100201'), UNKNOWN_OUTFIT, 'a known outfit keeps its title');
	for (const id of ['100299', '999901', '', '1', '__proto__', 'constructor']) t.equal(outfitTitle(id), UNKNOWN_OUTFIT, JSON.stringify(id));
	t.end();
});

test('3 teams list our uma left-out skills even when it is not loaded into Uma 1', (t) => {
	const me = { unknownSkillNames: ['Unknown A'] };
	const others = [{ unknownSkillNames: ['Unknown B'] }, { unknownSkillNames: [] }];
	t.deepEqual(raceTeamLeftOutNames(me, others, false, true), ['Unknown B', 'Unknown A'], 'our uma is in team 1 without loadMe');
	t.deepEqual(raceTeamLeftOutNames(me, others, true, true), ['Unknown B', 'Unknown A'], 'and is listed once with loadMe');
	t.deepEqual(raceTeamLeftOutNames(me, others, false, false), ['Unknown B'], 'a field import without loading leaves our uma out');
	t.deepEqual(raceTeamLeftOutNames(me, [me, ...others], true, true), ['Unknown A', 'Unknown B'], 'a duplicate horse is listed once');
	t.equal(leftOutSentence(raceTeamLeftOutNames(me, others, false, true)), '2 skills left out: Unknown B, Unknown A');
	t.end();
});

test('course grades reach the opened build and its base together', (t) => {
	const opened = {
		base: { speed: 1300, surfaceAptitude: 'A', distanceAptitude: 'A', skills: ['200331'] },
		built: { speed: 1300, surfaceAptitude: 'A', distanceAptitude: 'A', skills: ['200331', '200332'] },
	};
	const next = applyCourseGradesToOpened(opened, 'S', 'B')!;
	t.equal(next.base.surfaceAptitude, 'S', 'base surface updated');
	t.equal(next.base.distanceAptitude, 'B', 'base distance updated');
	t.deepEqual(next.built, withCourseGrades(opened.built, 'S', 'B'), 'built matches Uma 1 after the fix');
	t.equal(opened.base.surfaceAptitude, 'A', 'the previous object is not mutated');
	t.equal(applyCourseGradesToOpened(null, 'S', 'B'), null, 'no opened build stays null');
	t.end();
});

test('Fast Learner prices only and follows the opened build', (t) => {
	const off: { speed: number; surfaceAptitude: string; distanceAptitude: string; skills: string[]; fastLearner?: boolean; forcedSkillPositions?: Record<string, string> } = { speed: 1500, surfaceAptitude: 'A', distanceAptitude: 'A', skills: ['200331'] };
	const on = withFastLearner(off, true);
	t.equal(on.fastLearner, true, 'turn on stores true');
	t.notOk('fastLearner' in off, 'the source stays unchanged');
	t.notOk('fastLearner' in withFastLearner(on, false), 'turn off removes the field');
	const compareKey = (u: any) => compareRunKey({ base: [stripFastLearner(stripForcedSkillPositions(u))], samples: 10 });
	t.equal(compareKey(off), compareKey(on), 'Fast Learner leaves Compare and the skill chart key');
	t.notEqual(JSON.stringify(stripForcedSkillPositions(off)), JSON.stringify(stripForcedSkillPositions(on)), 'the optimizer setup key sees Fast Learner');

	const opened = { base: { ...off }, built: { ...off, skills: ['200331', '200332'] } };
	const next = applyFastLearnerToOpened(opened, true)!;
	t.equal(next.base.fastLearner, true, 'the opened base gets Fast Learner');
	t.equal(next.built.fastLearner, true, 'the opened build gets Fast Learner');
	t.deepEqual(next.built, withFastLearner(opened.built, true), 'the built uma still matches Uma 1');
	t.notOk('fastLearner' in opened.base, 'the previous object is not mutated');
	const cleared = applyFastLearnerToOpened(next, false)!;
	t.notOk('fastLearner' in cleared.base, 'turning off removes it from the base');
	t.notOk('fastLearner' in cleared.built, 'turning off removes it from the built uma');
	t.equal(applyFastLearnerToOpened(null, true), null, 'no opened build stays null');
	t.end();
});

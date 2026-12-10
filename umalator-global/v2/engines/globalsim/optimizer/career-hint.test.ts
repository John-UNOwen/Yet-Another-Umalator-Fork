/**
 * The wide-career hint beside the Effort picker: it shows only on Quick at or
 * above the threshold, and its text names the skills the career offers.
 */

import test from 'tape';
import { WIDE_CAREER_OPTIONS, wideCareerHint } from './career-hint';

test('the wide-career hint needs Quick and at least 78 offered skills', t => {
	t.equal(WIDE_CAREER_OPTIONS, 78, 'the threshold is 78 offered skills');
	t.equal(wideCareerHint('quick', 77), null, '77 offered: no hint');
	t.equal(wideCareerHint('quick', 0), null, 'a career that offers nothing: no hint');
	const at78 = wideCareerHint('quick', 78);
	t.ok(at78 && at78.startsWith('This career offers 78 skills.'), '78 offered: the hint shows the count');
	t.ok(at78 && at78.includes('about 0.2 lengths better than Quick'), 'it says about 0.2 lengths, not a promise');
	t.match(wideCareerHint('quick', 108) ?? '', /^This career offers 108 skills\./, '108 offered: the count follows the career');
	t.end();
});

test('the two measured careers land on either side of the threshold', t => {
	// Career A offers 52 skills and career B 108. The default focus leaves B's run 66 options.
	t.equal(wideCareerHint('quick', 52), null, 'career A at 52 offered: no hint');
	t.equal(wideCareerHint('quick', 66), null, 'the 66 options a focused run sees is under the threshold');
	t.match(wideCareerHint('quick', 108) ?? '', /^This career offers 108 skills\./, 'career B at 108 offered: the hint fires');
	t.end();
});

test('without a career the hint names what the search can buy, not the allowed count', t => {
	const text = wideCareerHint('quick', 306, false) ?? '';
	t.match(text, /^The search can buy 306 of this pool's skills/, 'it counts the options, which can sit below the allowed skills');
	t.notOk(/This career/.test(text), 'it does not speak of a career');
	t.end();
});

test('the wide-career hint stays hidden once the preset moves off Quick', t => {
	for (const preset of ['standard', 'thorough', 'custom', 'untilStopped'] as const) {
		t.equal(wideCareerHint(preset, 108), null, `${preset}: no hint`);
	}
	t.end();
});

/**
 * Hint levels shared by a skill's ○ and ◎ versions (hintLinkedIds,
 * withHintLevel): the pair moves together, the gold version, the × debuff and
 * every other skill keep their own level.
 */

// HorseDefTypes reads the build-time define at module scope (via
// skill-chart-utils), and ts-node has no bundler, so set it before any import.
(globalThis as any).CC_GLOBAL = true;

import test from 'tape';
import { calculateSkillCost, hintLinkedIds, withHintLevel } from './skill-chart-utils';

test('○ and ◎ of one skill share a hint level', t => {
	// End Closer Straightaways ◎ 201451, ○ 201452, gold Moonlit Flash 201453.
	t.deepEqual(hintLinkedIds('201452').sort(), ['201451', '201452'], 'the ○ reaches the ◎');
	t.deepEqual(hintLinkedIds('201451').sort(), ['201451', '201452'], 'and the ◎ the ○');
	t.deepEqual(hintLinkedIds('201453'), ['201453'], 'the gold version keeps its own');
	// Funabashi Racecourse ◎ 202211, ○ 202212, × 202213.
	t.deepEqual(hintLinkedIds('202212').sort(), ['202211', '202212'], 'a group with a × debuff links only the circles');
	t.deepEqual(hintLinkedIds('202213'), ['202213'], 'the × keeps its own');
	// End Closer Corners ○ 201462 is a different skill in a different group.
	t.notOk(hintLinkedIds('201452').includes('201462'), 'a similar name in another group stays apart');
	t.end();
});

test('withHintLevel sets the pair and leaves the rest alone', t => {
	const before = new Map([['201461', 2], ['201453', 1]]);
	const after = withHintLevel(before, '201452', 4);
	t.equal(after.get('201452'), 4, 'the skill set');
	t.equal(after.get('201451'), 4, 'its ◎ set too');
	t.equal(after.get('201453'), 1, 'the gold version unchanged');
	t.equal(after.get('201461'), 2, 'another skill unchanged');
	t.notOk(before.has('201452'), 'the input map is not changed');
	const plain = withHintLevel(new Map(), '201453', 3);
	t.deepEqual([...plain.entries()], [['201453', 3]], 'a skill without a partner sets only itself');
	t.end();
});

test('a learned skill costs nothing, and an upgrade costs only the tiers above it', t => {
	// End Closer Straightaways: ○ 201452, ◎ 201451, gold Moonlit Flash 201453.
	const none = new Map<string, number>();
	const gold = calculateSkillCost('201453', none, new Map());
	t.equal(calculateSkillCost('201453', none, new Map([['20145', '201453']])), 0, 'the learned gold costs 0');
	const upgrade = calculateSkillCost('201453', none, new Map([['20145', '201451']]));
	t.ok(upgrade > 0 && upgrade < gold, `over a learned ◎, the gold costs only its own tier (${upgrade} of ${gold})`);
	t.end();
});

test('Fast Learner adds 10 points to the hint discount before flooring', t => {
	const none = new Map<string, number>();
	// Base costs are single_mode_skill_need_point.need_skill_point. Hint-only
	// prices are the Hachimi career dump's own CalcNeedPoint (career_1002_1796975697.json).
	// These groups hold one skill, so the tier walk is one row.
	const h = (id: string, level: number) => new Map([[id, level]]);
	t.equal(calculateSkillCost('200362', h('200362', 1), none), 153, 'base 170, hint 1: 170 * 90% = 153');
	t.equal(calculateSkillCost('200362', h('200362', 1), none, true), 136, 'with Fast Learner: 170 * 80% = 136');
	t.equal(calculateSkillCost('200452', h('200452', 2), none), 96, 'base 120, hint 2: 120 * 80% = 96');
	t.equal(calculateSkillCost('200452', h('200452', 2), none, true), 84, 'with Fast Learner: 120 * 70% = 84');
	t.equal(calculateSkillCost('200532', h('200532', 3), none), 84, 'base 120, hint 3: 120 * 70% = 84');
	t.equal(calculateSkillCost('200532', h('200532', 3), none, true), 72, 'with Fast Learner: 120 * 60% = 72');
	t.equal(calculateSkillCost('200572', h('200572', 5), none), 108, 'base 180, hint 5: 180 * 60% = 108');
	t.equal(calculateSkillCost('200572', h('200572', 5), none, true), 90, 'with Fast Learner: 180 * 50% = 90');
	t.equal(calculateSkillCost('200362', none, none, true), 153, 'Fast Learner alone: 170 * 90% = 153');

	// Floor, not round: 110.5 becomes 110 and 93.5 becomes 93.
	t.equal(calculateSkillCost('200362', h('200362', 4), none), 110, 'hint 4: floor(170 * 65%) = 110');
	t.equal(calculateSkillCost('200362', h('200362', 4), none, true), 93, 'hint 4 + Fast Learner: floor(170 * 55%) = 93');
	t.end();
});

test('Fast Learner prices every tier of a gold upgrade', t => {
	const none = new Map<string, number>();
	// Speed Star 200581 (gold, 180) over Prepared to Pass 200582 (silver, 180).
	// The dump's NeedPoint 306 is 200582's 180 + 200581's hint-3 126.
	const speedStar = new Map([['200581', 3], ['200582', 0]]);
	t.equal(calculateSkillCost('200581', speedStar, none), 306, 'gold chain with hints only matches the dump');
	t.equal(calculateSkillCost('200581', speedStar, none, true), 270, 'with Fast Learner: 162 + 108 = 270');

	// Concentration 200431 (gold, 140) over Focus 200432 (silver, 140, hint 5).
	// The dump's NeedPoint 224 is 200432's 84 + 200431's 140.
	const concentration = new Map([['200432', 5]]);
	t.equal(calculateSkillCost('200431', concentration, none), 224, 'hint 5 on the silver matches the dump');
	t.equal(calculateSkillCost('200431', concentration, none, true), 196, 'with Fast Learner: 70 + 126 = 196');
	t.end();
});

/**
 * Space model unit tests (SKILL-OPTIMIZER-PLAN §5) — real skill_meta /
 * skillGroups data, no engine: group exclusivity, tier-walk costs, hint
 * discounts (cost only, never identity), owned/lower-tier filtering, purple
 * exclusion, locks, and the budget invariant.
 */

import test from 'tape';
import path from 'path';
import { calculateSkillCost, getBaseSkillsToTest, isPurpleSkill, skillGroups } from '../../../skill-chart-utils';
import { evolutionsFor, evolvedSkillOutfit, isEvolvedSkill, skillFitsOutfit } from '../../../evolved-skills';
import {
	affordable, affordableAdds, assertFeasible, buildSpace, costOf, racedId, simIdentity, simIds,
} from './space';

const repoRoot = path.resolve(__dirname, '../../../../');
const skillmeta = require(path.join(repoRoot, 'skill_meta.json')) as Record<string, { groupId?: string; baseCost?: number }>;

/** A multi-tier group without purples (for chain assertions). */
function pickChain(): { gid: string; low: string; high: string } {
	for (const [gid, ids] of skillGroups) {
		const usable = ids.filter(id => !isPurpleSkill(id) && (skillmeta[id]?.baseCost ?? 0) > 0);
		if (usable.length >= 2) return { gid, low: usable[0], high: usable[usable.length - 1] };
	}
	throw new Error('no multi-tier group found');
}

/** Two options from two DIFFERENT groups (for exclusivity tests). */
function pickTwoGroups(): { a: string; b: string } {
	const seen = new Set<string>();
	const out: string[] = [];
	for (const [, ids] of skillGroups) {
		const usable = ids.filter(id => !isPurpleSkill(id) && (skillmeta[id]?.baseCost ?? 0) > 0);
		if (!usable.length) continue;
		const gid = skillmeta[usable[0]]?.groupId;
		if (!gid || seen.has(gid)) continue;
		seen.add(gid);
		out.push(usable[0]);
		if (out.length === 2) break;
	}
	return { a: out[0], b: out[1] };
}

test('buildSpace: tier chain, owned filtering, upgrade-only options', t => {
	const { gid, low, high } = pickChain();
	// Nothing owned: both tiers purchasable, chain cost low < high.
	const space = buildSpace({
		purchasable: [low, high], ownedByGroup: new Map(), fixedIds: [], hints: new Map(), budget: 10000,
	});
	t.equal(space.error, undefined, 'space built');
	t.deepEqual(space.options.map(o => o.id).sort(), [low, high].sort(), 'both tiers offered when nothing is owned');
	const cLow = space.byId.get(low)!.cost;
	const cHigh = space.byId.get(high)!.cost;
	t.ok(cLow > 0 && cHigh > cLow, `tier walk: cost(low)=${cLow} < cost(high)=${cHigh}`);

	// Low learned: only the upgrade remains an option.
	const owned = new Map([[gid, low]]);
	const space2 = buildSpace({
		purchasable: [low, high], ownedByGroup: owned, fixedIds: [low], hints: new Map(), budget: 10000,
	});
	t.deepEqual(space2.options.map(o => o.id), [high], 'owned tier itself and anything below it are not options');
	t.ok(space2.fixedIds.includes(low), 'learned skill is fixed (always simulated)');
	return t.end();
});

test('buildSpace: hints change cost only, never the simulation identity', t => {
	const { gid, high } = pickChain();
	const base = { purchasable: [high], ownedByGroup: new Map<string, string>(), fixedIds: [], budget: 10000 };
	const noHints = buildSpace({ ...base, hints: new Map() });
	const hinted = buildSpace({ ...base, hints: new Map([[high, 5]]) });
	const costNo = noHints.byId.get(high)!.cost;
	const costYes = hinted.byId.get(high)!.cost;
	t.ok(costYes < costNo, `hint 5 reduces cost (${costNo} → ${costYes})`);
	t.equal(simIds(noHints, [high]).join(','), simIds(hinted, [high]).join(','), 'identity ignores hints');
	void gid;
	return t.end();
});

test('buildSpace: Fast Learner changes cost only, never the simulation identity', t => {
	const { high } = pickChain();
	const base = { purchasable: [high], ownedByGroup: new Map<string, string>(), fixedIds: [], budget: 10000 };
	const no = buildSpace({ ...base, hints: new Map() });
	const yes = buildSpace({ ...base, hints: new Map(), fastLearner: true });
	const c0 = no.byId.get(high)!.cost;
	const c1 = yes.byId.get(high)!.cost;
	t.ok(c1 < c0, `Fast Learner lowers the option cost (${c0} to ${c1})`);
	t.equal(c1, calculateSkillCost(high, new Map(), new Map(), true), 'space uses the Fast Learner price');
	t.equal(simIds(no, [high]).join(','), simIds(yes, [high]).join(','), 'identity ignores Fast Learner');
	t.end();
});

test('buildSpace: purple skills never offered; unknown/coverage-filtered ids dropped', t => {
	let purple: string | undefined;
	for (const id of Object.keys(skillmeta)) if (isPurpleSkill(id) && skillmeta[id]?.groupId) { purple = id; break; }
	t.ok(purple, 'a purple skill exists in the data');
	const space = buildSpace({
		purchasable: [purple!, 'not_a_skill_id'], ownedByGroup: new Map(), fixedIds: [], hints: new Map(), budget: 10000,
	});
	t.equal(space.options.length, 0, 'purple and unknown ids yield no options');
	const cov = buildSpace({
		purchasable: [pickTwoGroups().a], ownedByGroup: new Map(), fixedIds: [], hints: new Map(), budget: 10000,
		knownSkillIds: new Set(), // coverage gate closed
	});
	t.equal(cov.options.length, 0, 'coverage gate drops skills outside the table');
	return t.end();
});

test('locks: include reserves budget and forces presence; exclude removes; infeasible errors', t => {
	const { a, b } = pickTwoGroups();
	const withLock = buildSpace({
		purchasable: [a, b], ownedByGroup: new Map(), fixedIds: [], hints: new Map(), budget: 10000, include: [a],
	});
	t.ok(withLock.byId.get(a)!.forced, 'locked option marked forced');
	t.equal(withLock.forcedCost, withLock.byId.get(a)!.cost, 'forced cost reserved');
	// A shake-up draws its refills from affordableAdds. A locked skill offered
	// there was charged twice (forcedCost and again as an add).
	t.deepEqual(affordableAdds(withLock, []).map(o => o.id), [b], 'affordableAdds never offers a locked skill');
	const excl = buildSpace({
		purchasable: [a, b], ownedByGroup: new Map(), fixedIds: [], hints: new Map(), budget: 10000, exclude: [b],
	});
	t.notOk(excl.byId.get(b), 'excluded option removed');
	const bust = buildSpace({
		purchasable: [a, b], ownedByGroup: new Map(), fixedIds: [], hints: new Map(), budget: 0, include: [a],
	});
	t.ok(bust.error, `locked skills busting the budget error out (${bust.error})`);
	return t.end();
});

test('locks: locked skills are SIMULATED (fixedIds), lock their whole group', t => {
	const { gid, low, high } = pickChain();

	// Locking the lower tier: it must be in EVERY simulated build, and the
	// sibling tier (which would replace it in the group) is not offered.
	const lockLow = buildSpace({
		purchasable: [low, high], ownedByGroup: new Map(), fixedIds: [], hints: new Map(), budget: 10000, include: [low],
	});
	t.equal(lockLow.error, undefined, 'space built');
	t.ok(lockLow.fixedIds.includes(low), 'locked skill is in fixedIds (always simulated)');
	t.ok(simIds(lockLow, []).includes(low), 'locked skill is in the simulated list of the EMPTY selection');
	t.notOk(lockLow.byId.get(high), 'sibling tier of a locked group is dropped from the search');
	t.equal(lockLow.forcedCost, lockLow.byId.get(low)!.cost, 'lock cost still reserved exactly once');

	// Locking the upgrade over a learned skill: the lock REPLACES the learned
	// id in the simulated list (withSkillSwappedIn parity), never both.
	const owned = new Map([[gid, low]]);
	const lockUpgrade = buildSpace({
		purchasable: [low, high], ownedByGroup: owned, fixedIds: [low], hints: new Map(), budget: 10000, include: [high],
	});
	t.equal(lockUpgrade.error, undefined, 'upgrade lock accepted');
	t.ok(lockUpgrade.fixedIds.includes(high), 'locked upgrade is fixed (always simulated)');
	t.notOk(lockUpgrade.fixedIds.includes(low), 'learned id replaced by the lock leaves fixedIds');
	const simList = simIds(lockUpgrade, []);
	t.ok(simList.includes(high) && !simList.includes(low), 'simulated list carries the lock, not the replaced tier');

	// Two locks in one group contradict each other.
	const clash = buildSpace({
		purchasable: [low, high], ownedByGroup: new Map(), fixedIds: [], hints: new Map(), budget: 10000, include: [low, high],
	});
	t.ok(clash.error, `conflicting locks error out (${clash.error})`);

	// Locking an ALREADY-LEARNED skill (not an option — the purchasable loop skips
	// learned ids): its lock is HARD too. The purchasable sibling upgrade, which
	// would REPLACE the locked id in the simulated list (simIds upgrade-replace),
	// must be dropped so the locked skill is present in EVERY build.
	const lockLearned = buildSpace({
		purchasable: [low, high], ownedByGroup: owned, fixedIds: [low], hints: new Map(), budget: 10000, include: [low],
	});
	t.equal(lockLearned.error, undefined, 'learned-skill lock accepted');
	t.notOk(lockLearned.byId.get(high), 'purchasable upgrade of a locked learned group is dropped');
	t.ok(lockLearned.fixedIds.includes(low), 'locked learned skill stays fixed (always simulated)');
	t.equal(lockLearned.forcedCost, 0, 'a learned lock costs nothing (skill already owned)');
	t.ok(simIds(lockLearned, []).includes(low), 'locked learned skill in the empty-selection build');
	t.ok(simIds(lockLearned, [high]).includes(low), 'locked learned skill survives even when the upgrade id is passed');

	// A learned lock and locking that group's upgrade contradict each other.
	const learnedVsUpgrade = buildSpace({
		purchasable: [low, high], ownedByGroup: owned, fixedIds: [low], hints: new Map(), budget: 10000, include: [low, high],
	});
	t.ok(learnedVsUpgrade.error, `learned lock vs its upgrade lock conflicts (${learnedVsUpgrade.error})`);
	return t.end();
});

test('buildSpace: option order is canonical, not the caller list order', t => {
	const { a, b } = pickTwoGroups();
	const { low, high } = pickChain();
	const ids = [...new Set([a, b, low, high])];
	t.ok(ids.length >= 3, `picked ${ids.length} distinct options`);
	const mk = (purchasable: string[]) => buildSpace({ purchasable, ownedByGroup: new Map(), fixedIds: [], hints: new Map(), budget: 100000 });
	const forward = mk(ids);
	// A pane-shaped history: the last picked skill is re-allowed after a drop.
	const rotated = mk([...ids.slice(1), ids[0]]);
	t.equal(forward.error, undefined, 'space built');
	t.deepEqual(forward.options.map(o => o.id), rotated.options.map(o => o.id), 'option order does not follow the caller list');
	t.deepEqual(forward.options.map(o => o.id), [...ids].sort(), 'options ascend by id');
	t.deepEqual([...rotated.groups.keys()], [...forward.groups.keys()], 'group order follows the options');
	t.deepEqual(rotated.options.map(o => o.cost), forward.options.map(o => o.cost), 'costs unchanged by the order');
	return t.end();
});

test('identity / cost / feasibility invariants', t => {
	const { a, b } = pickTwoGroups();
	const space = buildSpace({ purchasable: [a, b], ownedByGroup: new Map(), fixedIds: [], hints: new Map(), budget: 10000 });
	const idAB = simIds(space, [a, b]).join(',');
	t.equal(idAB, simIds(space, [b, a]).join(','), 'identity is order-independent');
	t.equal(simIdentity(space, [a]), simIds(space, [a]).join(','), 'simIdentity == simIds.join');
	t.ok(idAB.includes(a) && idAB.includes(b), 'selection appears in simulated ids');
	t.equal(costOf(space, [a, b], true), space.byId.get(a)!.cost + space.byId.get(b)!.cost, 'cost is the sum of options');
	t.ok(affordable(space, [a, b]), 'sum within the (large) budget');
	const over = costOf(space, [a, b], true);
	const tight = { ...space, budget: over - 1 }; // exactly one SP short
	t.throws(() => assertFeasible(tight, [a, b]), /over budget/, 'assertFeasible throws when over budget');
	t.ok(affordable(tight, [a]), 'tight budget still admits the single affordable option');
	const adds = affordableAdds(tight, []);
	t.ok(adds.every(o => o.cost <= tight.budget), 'affordableAdds lists only what fits');
	return t.end();
});

test('evolved skills: one outfit each, measured by the chart, never bought', t => {
	const evolved = require(path.join(repoRoot, 'evolved-skills.json')) as Record<string, { outfit: string; base: string | null; rank: number }>;
	const skilldata = require(path.join(repoRoot, 'skill_data.json')) as Record<string, { rarity: number }>;
	const notInGame = new Set((require(path.join(repoRoot, 'not-in-game.json')) as { skills: string[] }).skills);
	const live = Object.keys(skilldata).filter(id => skilldata[id].rarity === 6 && !notInGame.has(id));
	t.ok(live.length > 0, 'Global has evolved skills');
	t.same(live.filter(id => !(id in evolved)), [], 'every Global evolved skill names its outfit');
	t.same(Object.keys(evolved).filter(id => !evolved[id].base || skillmeta[id]?.groupId !== skillmeta[evolved[id].base!]?.groupId), [],
		'each evolves from the awakening skill skill_meta puts in its group');

	const [id, own] = Object.entries(evolved)[0];
	const other = Object.keys(evolved).find(e => evolved[e].outfit !== own.outfit)!;
	t.ok(isEvolvedSkill(id) && evolvedSkillOutfit(id) === own.outfit, 'evolved skill and its outfit');
	t.ok(skillFitsOutfit(id, own.outfit), 'offered to its own outfit');
	t.notOk(skillFitsOutfit(other, own.outfit), 'not offered to another outfit');
	t.notOk(skillFitsOutfit(id, undefined), 'not offered without an outfit');
	t.ok(skillFitsOutfit(own.base!, undefined), 'other skills fit every uma');
	t.ok(skillFitsOutfit('407011', undefined) && !isEvolvedSkill('407011'), 'a rarity-6 scenario skill is open to every uma');

	const pool = getBaseSkillsToTest({ outfitId: own.outfit } as any);
	const ownEvolved = Object.keys(evolved).filter(e => evolved[e].outfit === own.outfit);
	t.same(pool.filter(isEvolvedSkill).sort(), ownEvolved.sort(), "the chart measures the uma's own evolved skills and no others");
	t.same(getBaseSkillsToTest({ outfitId: '' } as any).filter(isEvolvedSkill), [], 'none without an outfit');

	const space = buildSpace({ purchasable: ownEvolved, ownedByGroup: new Map(), fixedIds: [], hints: new Map(), budget: 10000 });
	t.equal(space.options.length, 0, 'the optimizer never offers an evolution');
	return t.end();
});

test('evolved skills: buying the base races the outfit\'s evolution at the base\'s price', t => {
	// Silence Suzuka's 100201: Concentration evolves into Fully Focused, Unrestrained into Otherworldly Front-Runner.
	const evolve = evolutionsFor('100201');
	t.equal(evolve.get('200431'), '100201111', 'Concentration → Fully Focused');
	t.equal(evolve.get('200551'), '100201211', 'Unrestrained → Otherworldly Front-Runner');
	t.equal(evolutionsFor('100101').get('200431'), undefined, 'another outfit has no such evolution');
	t.equal(evolutionsFor(undefined).size, 0, 'no outfit, no evolutions');

	const plain = buildSpace({ purchasable: ['200431', '200551'], ownedByGroup: new Map(), fixedIds: [], hints: new Map(), budget: 10000 });
	const space = buildSpace({ purchasable: ['200431', '200551'], ownedByGroup: new Map(), fixedIds: [], hints: new Map(), budget: 10000, evolve });
	t.same(space.options.map(o => o.id).sort(), ['200431', '200551'], 'the base skills are the options');
	t.equal(space.byId.get('200431')!.cost, plain.byId.get('200431')!.cost, 'priced as the base');
	t.same(simIds(space, ['200431']), ['100201111'], 'the build races the evolution');
	t.notEqual(simIdentity(space, ['200431']), simIdentity(plain, ['200431']), 'evolved and plain builds never share a cache entry');
	t.equal(racedId(space, '200011'), '200011', 'a skill with no evolution races as itself');

	// A learned base evolves too, and a learned white under a bought base is replaced by the evolution.
	const learned = buildSpace({ purchasable: ['200551'], ownedByGroup: new Map([['20043', '200431']]), fixedIds: [], hints: new Map(), budget: 10000, evolve });
	t.same(simIds(learned, []), ['100201111'], 'a learned Concentration races as Fully Focused');
	const white = buildSpace({ purchasable: ['200431'], ownedByGroup: new Map([['20043', '200432']]), fixedIds: [], hints: new Map(), budget: 10000, evolve });
	t.same(simIds(white, ['200431']), ['100201111'], 'buying Concentration over a learned Focus races Fully Focused alone');

	const noTable = buildSpace({ purchasable: ['200431'], ownedByGroup: new Map(), fixedIds: [], hints: new Map(), budget: 10000, evolve, knownSkillIds: new Set(['200431']) });
	t.same(simIds(noTable, ['200431']), ['200431'], 'an evolution outside the engine table races the base');
	return t.end();
});

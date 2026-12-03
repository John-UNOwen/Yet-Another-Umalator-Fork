/**
 * The Settings lane-plan line: what the server verdict turns into.
 * Run: npx ts-node ... umalator-global/v2/engines/globalsim/lanePlan.test.ts
 */

import test from 'tape';
import { branchCanPair, lanePlanOf, lastJobLine, plannedBranchThreads, plannedNativeThreads } from './lanePlan';
import { effortConfig } from './optimizer/config';

test('lane plan: a ready device names itself and its measured cost', t => {
	const plan = lanePlanOf({
		gpu: { ok: true, device: 'Intel(R) Arc(TM) B580 Graphics', floorMs: 625, slopeMsPerRace: 2.96, parityOk: true },
		threads: 6, cores: 20,
	});
	t.equal(plan.state, 'on');
	t.ok(plan.headline.includes('B580'), 'the headline names the device');
	t.ok(plan.detail.includes('Native threads: 6'), 'six threads fit under the budget unchanged');
	t.ok(plan.detail.includes('625 ms'), 'the floor is shown');
	t.ok(plan.detail.includes('3.0 ms per race'), 'the slope is shown rounded');
	t.end();
});

test('lane plan: native threads make room for the lane at the top of the budget', t => {
	t.equal(plannedNativeThreads(6, 20, true), 6, 'a free core means the lane rides on top');
	t.equal(plannedNativeThreads(19, 20, true), 18, 'at cores - 1 the lane takes one slot');
	t.equal(plannedNativeThreads(19, 20, false), 19, 'no lane keeps every thread');
	t.equal(plannedNativeThreads(1, 20, true), 1, 'one thread stays one thread');
	const plan = lanePlanOf({ gpu: { ok: true, device: 'B580' }, threads: 19, cores: 20 });
	t.ok(plan.detail.includes('Native threads: 18'), 'the plan shows the budgeted count');
	t.end();
});

test('lane plan: a refusal says why the lane is off', t => {
	const plan = lanePlanOf({
		gpu: { ok: false, reasons: ['no GPU passes the exactness gate: A770: no cl_khr_fp64'] },
		threads: 19, cores: 20,
	});
	t.equal(plan.state, 'off');
	t.ok(plan.detail.includes('CPU lanes only'), 'the fallback is named');
	t.ok(plan.detail.includes('cl_khr_fp64'), 'the reason is kept');
	t.end();
});

test('lane plan: a pending check says so', t => {
	const plan = lanePlanOf({ gpu: { ok: false, pending: true }, threads: 6, cores: 20 });
	t.equal(plan.state, 'pending');
	t.ok(plan.headline.includes('checking'), 'the headline says it is checking');
	t.end();
});

test('lane plan: a server without a gpu field reports no lane', t => {
	const plan = lanePlanOf({ gpu: null, threads: 4 });
	t.equal(plan.state, 'off');
	t.ok(plan.detail.includes('4'), 'the thread count is still reported');
	t.end();
});

test('branch plan: one thread stays free for the device session host', t => {
	t.equal(plannedBranchThreads(20, 20), 18, 'the top of the budget keeps one thread for the branch host');
	t.equal(plannedBranchThreads(12, 20), 11, 'a smaller request still reserves one');
	t.equal(plannedBranchThreads(3, 20), 2, 'a 3-thread setting gives two to the lanes');
	t.equal(plannedBranchThreads(20, 4), 2, 'a small machine keeps two of its three budget threads');
	t.ok(plannedBranchThreads(6, 20) <= 6, 'a 6-thread setting stays at most 6');
	t.ok(plannedBranchThreads(2, 20) >= 1, 'a 2-thread setting still runs the branch');
	const plan = lanePlanOf({
		gpu: { ok: true, device: 'Intel(R) Arc(TM) B580 Graphics', floorMs: 625, slopeMsPerRace: 2.96, parityOk: true },
		threads: 6, cores: 20,
	});
	// The Optimizer gets no GPU lane (its device branch is parked), so the line
	// must not promise one.
	t.ok(plan.detail.includes('Optimizer runs stay on the native threads'), 'the line says the Optimizer stays on the CPU');
	t.notOk(/device branch/.test(plan.detail), 'no device-branch promise');
	t.end();
});

test('last job line: races, time, rate and the thread count', t => {
	t.equal(lastJobLine(null), null, 'no run means no line');
	t.equal(lastJobLine({ label: 'Skill chart', races: 0, ms: 500, threads: 1 }), null, 'a zero-race run adds nothing');
	const one = lastJobLine({ label: 'Skill chart', races: 4550, ms: 27900, threads: 1 });
	t.equal(one, 'Last job: Skill chart, 4,550 races in 27.9 s (163 races/s) on 1 thread.');
	const many = lastJobLine({ label: 'Compare', races: 1000, ms: 1600, threads: 19 });
	t.equal(many, 'Last job: Compare, 1,000 races in 1.6 s (625 races/s) on 19 threads.');
	const quick = lastJobLine({ label: 'Compare', races: 12, ms: 240, threads: 2 });
	t.equal(quick, 'Last job: Compare, 12 races in 240 ms (50 races/s) on 2 threads.');
	t.end();
});

test('branch pairing: only a timed run with a second start takes the device branch', t => {
	t.notOk(branchCanPair(effortConfig('quick')), 'Quick has one restart, so it keeps the foreground lane');
	t.ok(branchCanPair(effortConfig('quick'), 1), 'an opening-book start gives Quick a second restart');
	t.ok(branchCanPair(effortConfig('standard')), 'Standard pairs');
	t.ok(branchCanPair(effortConfig('thorough')), 'Thorough pairs');
	t.notOk(branchCanPair(effortConfig('untilStopped'), 3), 'Until stopped has no time budget, so it never pairs');
	t.notOk(branchCanPair(effortConfig('custom', { starts: 4, minutes: 0 })), 'an untimed custom run never pairs');
	t.ok(branchCanPair(effortConfig('custom', { starts: 2, minutes: 5 })), 'a timed custom run with two starts pairs');
	t.notOk(branchCanPair(effortConfig('custom', { starts: 1, minutes: 5 })), 'a timed custom run with one start does not');
	t.end();
});

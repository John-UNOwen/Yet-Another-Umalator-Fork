/**
 * Saved optimizer record and hint levels: round trip, corrupt and old data,
 * unknown skills, size cap, parked career and a failed run's kept result.
 *
 * Run via: npm run test:optimizer-store
 */
(globalThis as any).CC_GLOBAL = true;

import test from 'tape';
import type { OptimizerResult, ScoredBuild } from './engines/globalsim/optimizer/types';
import { referenceAffordable, REFERENCE_MAX_SHARE } from './engines/globalsim/optimizer/search';
import {
	activeCareer, budgetEdit, budgetFor, careerBudgetNote, clearCareerHints, editHintsFor, encodeHintSets,
	encodeHints, encodeRecord, hintsFor, loadHintSets, loadHints, loadOptimizerRecord, MAX_RECORD_BYTES,
	mergeHintSets, mergeOptimizerSettings, OPTIMIZER_RECORD_KEY, parseHintSets, parseHints, parseRecord,
	sameHintSets, saveHintSets, saveHintSetsMerged, saveHints, saveOptimizerRecord, setCareerHints,
	SKILL_HINTS_KEY, storedCareerFromImport, storedRunToSnapshot,
	type HintSets, type RunSnapshot, type StoredCareer, type StoredSettings,
} from './optimizer-store';
import { DEFAULT_SETTINGS } from './optimizer-store';

const UMA = {
	outfitId: '101002', starCount: 3, uniqueLv: 1, speed: 1300, stamina: 900, power: 1100, guts: 600, wisdom: 900,
	strategy: 'Senkou', distanceAptitude: 'A', surfaceAptitude: 'A', strategyAptitude: 'A', mood: 2,
	skills: ['200331'], forcedSkillPositions: {},
};

function memoryStore() {
	const map = new Map<string, string>();
	return {
		map,
		getItem: (k: string) => map.get(k) ?? null,
		setItem: (k: string, v: string) => { map.set(k, v); },
	};
}

function row(id: string, selection: string[], sp = 100): ScoredBuild {
	return {
		build: { id, selection }, sp, leftover: 4000 - sp, skillCount: selection.length,
		obj: { mean: 0.5, sem: 0.02, n: 500 },
		stats: {
			n: 500,
			lead: { mean: 0.1, sem: 0.01, n: 500 }, win: { mean: 0.5, sem: 0.02, n: 500 },
			top3: { mean: 0.8, sem: 0.02, n: 500 }, placing: { mean: 2, sem: 0.05, n: 500 },
			hpEmpty: { mean: 0.1, sem: 0.01, n: 500 }, rushed: { mean: 0.05, sem: 0.01, n: 500 },
		},
		provisional: false,
		tiedWithBest: false,
		contributions: [{ id: selection[0] ?? '200331', lead: { mean: 0.2, ci95: [0.1, 0.3], seeds: 200 }, win: null }],
		activations: { seeds: 300, counts: { '200331': 250 }, fired: { '200331': 240 } },
	};
}

function result(selection: string[] = ['200331']): OptimizerResult {
	const best = row('best', selection, 300);
	const second = row('second', [], 0);
	return {
		best, shortlist: [best, second],
		noise: { sigmaLead: 1, baseLead: -2, sigmaDeltaLead: 0.16, baseP1: 0, nSeeds: 400, resolvedDeltaL: 0.03 },
		verificationSeeds: 500, searchSeedsPerScenario: 1000,
		stoppedEarly: false, certified1MovePeak: false, certified2MovePeak: false,
		run: { mode: 'count', preset: 'custom', seed: 42, raceBudget: 10000 },
		starts: { asked: 1, distinct: 1, ran: 1 },
	};
}

function settings(over: Partial<StoredSettings> = {}): StoredSettings {
	return {
		...DEFAULT_SETTINGS,
		chosen: ['200332'], mustHave: ['200331'], parkedMust: ['200333'],
		poolIds: ['200331', '200332', '200333'],
		ownBudget: 4000, reserve: 200, objective: 'pTop3', preset: 'custom', effortMode: 'count',
		customStarts: 2, customMinutes: 15, customRaces: 20000, buildsShown: 4, worthRaces: 100,
		advanced: { ...DEFAULT_SETTINGS.advanced, verifySeeds: 500, deltaMinL: 0.05 },
		useBook: false, wideSearch: true, focusOn: false, included: ['200334'],
		career: null,
		...over,
	};
}

function snapshot(over: Partial<RunSnapshot> = {}): RunSnapshot {
	return {
		result: result(),
		objective: 'pTop3',
		mode: 'count',
		preset: 'custom',
		seed: 42,
		leftOut: 12,
		reserve: 200,
		mustHave: ['200331'],
		hints: new Map([['200331', 3], ['200332', 1]]),
		fastLearner: true,
		owned: new Map([['group-a', '200331']]),
		setupKey: 'key',
		uma: UMA,
		ranAt: 1767225600000,
		...over,
	};
}

const KNOWN = new Set(['200331', '200332', '200333', '200334', '200335']);

test('settings, result and Maps round trip through the record', (t) => {
	const store = memoryStore();
	const s = settings();
	const snap = snapshot();
	t.ok(saveOptimizerRecord(s, snap, store), 'saved');
	const loaded = loadOptimizerRecord(store, KNOWN)!;
	t.ok(loaded, 'loaded');
	t.deepEqual(loaded.settings, s, 'every setting survives');
	t.equal(loaded.snapshot!.ranAt, snap.ranAt, 'ranAt survives');
	t.equal(loaded.snapshot!.mode, 'count');
	t.equal(loaded.snapshot!.preset, 'custom');
	t.equal(loaded.snapshot!.seed, 42);
	t.deepEqual([...loaded.snapshot!.hints.entries()].sort(), [...snap.hints.entries()].sort(), 'hints Map rebuilt');
	t.deepEqual([...loaded.snapshot!.owned.entries()], [...snap.owned.entries()], 'owned Map rebuilt');
	t.deepEqual(loaded.snapshot!.result.shortlist[0].build.selection, ['200331']);
	t.deepEqual(loaded.snapshot!.result.shortlist[0].contributions![0].lead, snap.result.shortlist[0].contributions![0].lead);
	t.equal(loaded.snapshot!.result.reference, undefined, 'no reference stays absent');
	const encoded = encodeRecord(settings(), snapshot());
	t.equal(encoded.version, 1);
	t.ok(JSON.stringify(encoded).length < 300 * 1024, 'a normal snapshot is far under the localStorage cap');
	t.end();
});

test('corrupt, old and foreign records are dropped without an error', (t) => {
	const store = memoryStore();
	store.setItem(OPTIMIZER_RECORD_KEY, '{not json');
	t.equal(loadOptimizerRecord(store, KNOWN), null, 'bad JSON');
	store.setItem(OPTIMIZER_RECORD_KEY, JSON.stringify({ version: 0, settings: {} }));
	t.equal(loadOptimizerRecord(store, KNOWN), null, 'old version');
	store.setItem(OPTIMIZER_RECORD_KEY, JSON.stringify({ version: 99, settings: {} }));
	t.equal(loadOptimizerRecord(store, KNOWN), null, 'future version');
	store.setItem(OPTIMIZER_RECORD_KEY, JSON.stringify({ version: 1, settings: null, run: null }));
	t.equal(loadOptimizerRecord(store, KNOWN), null, 'missing settings');
	store.setItem(OPTIMIZER_RECORD_KEY, JSON.stringify({
		version: 1, settings: { chosen: 'nope', objective: 'bogus', ownBudget: -5, reserve: 'x', customStarts: 999 },
		run: { result: 'bad', ranAt: 'soon' },
	}));
	const s = loadOptimizerRecord(store, KNOWN)!;
	t.ok(s, 'a bad shape still loads safe defaults');
	t.deepEqual(s.settings.chosen, [], 'bad chosen becomes empty');
	t.equal(s.settings.objective, 'meanLead', 'bad goal falls back');
	t.equal(s.settings.ownBudget, 0, 'negative budget clamps');
	t.equal(s.settings.reserve, 0, 'bad reserve falls back');
	t.equal(s.settings.customStarts, 50, 'custom starts clamp to the limit');
	t.equal(s.snapshot, null, 'bad saved run is dropped');
	// A good run with one bad field keeps the photo of the uma but drops a corrupt result.
	const good = encodeRecord(settings(), snapshot());
	const badRun = { ...good, run: { ...good.run, result: { shortlist: [] } } };
	t.equal(parseRecord(badRun, KNOWN)!.snapshot, null, 'a malformed result is dropped');
	t.equal(parseRecord({ ...good, settings: { ...good.settings, chosen: ['200331', 999 as any] } }, KNOWN)!.settings.chosen.join(','), '200331');
	t.end();
});

test('unknown skill ids are filtered from settings, hints and the saved run', (t) => {
	const store = memoryStore();
	const s = settings({ chosen: ['200331', '999999'], mustHave: ['888888'], included: ['777777'], poolIds: ['200331', '999999'] });
	saveOptimizerRecord(s, snapshot(), store);
	const loaded = loadOptimizerRecord(store, KNOWN)!;
	t.deepEqual(loaded.settings.chosen, ['200331'], 'unknown off-allowed id dropped');
	t.deepEqual(loaded.settings.mustHave, [], 'unknown must-have dropped');
	t.deepEqual(loaded.settings.included, [], 'unknown put-back id dropped');
	t.deepEqual(loaded.settings.poolIds, ['200331'], 'unknown pool id dropped');
	t.deepEqual([...loaded.snapshot!.hints.keys()], ['200331', '200332'], 'unknown hint dropped');

	const snapWithUnknown = snapshot({ result: result(['200331', '999999']) });
	saveOptimizerRecord(settings(), snapWithUnknown, store);
	const dropped = loadOptimizerRecord(store, KNOWN)!;
	t.equal(dropped.snapshot, null, 'a run whose build holds an unknown skill is dropped');
	t.ok(dropped.settings.mustHave.length > 0, 'the settings still load');

	const hints = new Map([['200331', 3], ['999999', 5], ['200332', 0]]);
	t.deepEqual([...loadHints(store, KNOWN).keys()], [], 'nothing saved yet');
	saveHints(hints, store);
	t.deepEqual([...loadHints(store, KNOWN).entries()], [['200331', 3]], 'unknown and zero hints dropped');
	t.deepEqual(encodeHints(hints).hints, [['200331', 3], ['999999', 5]]);
	t.equal(parseHints(JSON.parse(JSON.stringify(encodeHints(hints))), null)!.get('200331'), 3);
	t.equal(parseHints({ version: 99, hints: [['200331', 3]] }, KNOWN).size, 0, 'a future hint version is ignored');
	t.deepEqual([...loadHints(memoryStore(), KNOWN).entries()], [], 'missing hints are empty');
	t.ok(store.map.has(SKILL_HINTS_KEY), 'hints use their own key');
	t.end();
});

test('career hints park and return while own hints stay', (t) => {
	let sets: HintSets = { own: new Map([['200331', 2]]), career: null };
	sets = setCareerHints(sets, '101002', new Map([['200332', 4]]));
	t.deepEqual([...hintsFor(sets, '101002')], [['200332', 4]], 'career hints show on its outfit');
	t.deepEqual([...hintsFor(sets, '100102')], [['200331', 2]], 'own hints show on another outfit');

	sets = editHintsFor(sets, '100102', (m) => new Map([...m, ['200333', 1]]));
	t.deepEqual([...hintsFor(sets, '100102')], [['200331', 2], ['200333', 1]], 'an edit while parked changes own hints');
	t.equal(hintsFor(sets, '101002').has('200333'), false, 'and leaves the career set alone');

	sets = editHintsFor(sets, '101002', (m) => new Map([...m, ['200332', 5], ['200334', 3]]));
	t.equal(hintsFor(sets, '101002').get('200332'), 5, 'a career edit changes the career set');
	t.equal(hintsFor(sets, '100102').has('200334'), false, 'career edits do not leak to the other outfit');

	sets = editHintsFor(sets, '101002', () => new Map());
	t.equal(hintsFor(sets, '101002').size, 0, 'a reset clears only the active career set');
	t.equal(hintsFor(sets, '100102').size, 2, 'own hints survive a career reset');

	sets = setCareerHints(sets, '101002', new Map([['200332', 4]]));
	sets = clearCareerHints(sets);
	t.equal(sets.career, null, 'clearing the career drops its hints');
	t.deepEqual([...hintsFor(sets, '101002')], [['200331', 2], ['200333', 1]], 'own hints return');
	t.end();
});

test('hint sets round trip and migrate a version 1 record', (t) => {
	const store = memoryStore();
	const sets: HintSets = {
		own: new Map([['200331', 2]]),
		career: { outfitId: '101002', hints: new Map([['200332', 4], ['999999', 2]]) },
	};
	t.ok(saveHintSets(sets, store), 'saved');
	t.equal(JSON.parse(store.map.get(SKILL_HINTS_KEY)!).version, 2, 'new hint record version');
	t.deepEqual(encodeHintSets(sets).career!.hints, [['200332', 4], ['999999', 2]], 'stored pairs');
	const loaded = loadHintSets(store, KNOWN, '101002');
	t.deepEqual([...loaded.own], [['200331', 2]], 'own hints load');
	t.equal(loaded.career!.outfitId, '101002', 'career outfit loads');
	t.deepEqual([...loaded.career!.hints], [['200332', 4]], 'unknown career hint dropped');
	t.deepEqual([...loadHintSets(store, KNOWN, null).own], [['200331', 2]], 'own hints survive with no career');
	t.equal(loadHintSets(store, KNOWN, null).career, null, 'career hints drop when no career exists');
	const mismatch = loadHintSets(store, KNOWN, '100102');
	t.equal(mismatch.career!.outfitId, '100102');
	t.equal(mismatch.career!.hints.size, 0, 'a parked set does not follow another outfit');
	t.deepEqual([...mismatch.own], [['200331', 2]], 'own hints survive the mismatch');

	const legacyStore = memoryStore();
	legacyStore.setItem(SKILL_HINTS_KEY, JSON.stringify({ version: 1, hints: [['200331', 3], ['999999', 2]] }));
	const migrated = loadHintSets(legacyStore, KNOWN, '101002');
	t.deepEqual([...migrated.own], [], 'version 1 career hints do not become own');
	t.equal(migrated.career!.outfitId, '101002', 'version 1 hints attach to the saved career');
	t.deepEqual([...migrated.career!.hints], [['200331', 3]], 'version 1 hints load and filter unknown ids');
	const noCareerMigrated = loadHintSets(legacyStore, KNOWN, null);
	t.deepEqual([...noCareerMigrated.own], [['200331', 3]], 'version 1 hints without a career stay own');
	t.equal(noCareerMigrated.career, null);

	const oldStore = memoryStore();
	const oldCareer = storedCareerFromImport({
		file: 'turn_78.json', format: 'snapshot', uma: { outfitId: '101002' }, hints: new Map(), fastLearner: null,
		budget: 900, owned: [], offered: ['200331'], blocked: [], summary: 'Old record', warnings: [],
	} as any, '101002', KNOWN);
	saveOptimizerRecord(settings({ career: oldCareer }), snapshot(), oldStore);
	oldStore.setItem(SKILL_HINTS_KEY, JSON.stringify({ version: 1, hints: [['200331', 3]] }));
	const oldRecord = loadOptimizerRecord(oldStore, KNOWN)!;
	t.equal(oldRecord.settings.career!.outfitId, '101002', 'a version 1 optimizer record still loads its career');
	const oldHints = loadHintSets(oldStore, KNOWN, oldRecord.settings.career!.outfitId);
	t.equal(oldHints.career!.hints.get('200331'), 3, 'its active hints attach to the career');
	t.equal(oldHints.own.size, 0, 'and do not leak into own hints');

	const bad = parseHintSets({ version: 2, hints: 'nope', career: 7 }, KNOWN, '101002');
	t.equal(bad.own.size, 0, 'bad hint data is empty');
	t.equal(bad.career!.outfitId, '101002', 'a saved career still gets an empty career set');
	t.equal(bad.career!.hints.size, 0);
	t.end();
});

test('a record past the cap keeps the settings and drops the result', (t) => {
	const store = memoryStore();
	const bigSelection = Array.from({ length: 1200 }, (_, i) => `skill-${i}`);
	const big: OptimizerResult = {
		...result(['200331']),
		shortlist: Array.from({ length: 80 }, (_, i) => row(`b${i}`, bigSelection.slice(0, 500), i)),
	};
	const giant = snapshot({ result: big });
	const encoded = JSON.stringify(encodeRecord(settings(), giant));
	t.ok(encoded.length > MAX_RECORD_BYTES, 'the constructed record is over the cap');
	t.ok(saveOptimizerRecord(settings(), giant, store), 'the settings still save');
	const loaded = loadOptimizerRecord(store, KNOWN)!;
	t.equal(loaded.snapshot, null, 'the oversized result was not kept');
	t.deepEqual(loaded.settings, settings(), 'the settings survived');
	t.end();
});

test('save failures never throw', (t) => {
	const broken = { getItem: () => null, setItem: () => { throw new Error('quota'); } };
	t.equal(saveOptimizerRecord(settings(), snapshot(), broken as any), false);
	t.equal(saveHints(new Map([['200331', 2]]), broken as any), false);
	const refusing = { getItem: () => { throw new Error('blocked'); } };
	t.equal(loadOptimizerRecord(refusing as any, KNOWN), null);
	t.equal(loadHints(refusing as any, KNOWN).size, 0);
	t.end();
});

test('a career parks for another outfit and returns with its own budget', (t) => {
	const imp = {
		file: 'turn_78.json', format: 'snapshot' as const, uma: { outfitId: '101002' }, hints: new Map(), fastLearner: null,
		budget: 900, owned: [], offered: ['200331', '200332'], blocked: ['200333'], summary: 'Snapshot at turn 78', warnings: [],
	};
	const career = storedCareerFromImport(imp as any, '999999', KNOWN);
	t.equal(career.outfitId, '101002', 'the outfit from the file');
	t.equal(career.budget, 900);
	t.equal(career.summary, 'Snapshot at turn 78');
	t.deepEqual(career.offered, ['200331', '200332']);
	t.deepEqual(career.blocked, ['200333']);
	t.equal(career.note, null);
	t.deepEqual(Object.keys(career).sort(), ['blocked', 'budget', 'format', 'note', 'offered', 'outfitId', 'summary', 'warnings'], 'nothing from the raw file');

	t.equal(activeCareer(career, '101002'), career, 'active for its outfit');
	t.equal(activeCareer(career, '100102'), null, 'parked for another');
	t.equal(budgetFor(4000, career, '101002'), 900, 'career outfit uses the career SP');
	t.equal(budgetFor(4000, career, '100102'), 4000, 'another outfit keeps its own SP');

	const parkedEdit = budgetEdit(4000, career, '100102', 2500);
	t.equal(parkedEdit.ownBudget, 2500, 'a parked edit changes the other outfit\'s budget');
	t.equal(parkedEdit.career, career, 'and leaves the parked career alone');

	const activeEdit = budgetEdit(4000, career, '101002', 1200);
	t.equal(activeEdit.ownBudget, 4000, 'the pane\'s own budget is untouched');
	t.equal(activeEdit.career!.budget, 1200, 'the career budget moves with the career');
	t.equal(budgetFor(activeEdit.ownBudget, activeEdit.career, '100102'), 4000, 'leaving brings back the pane budget');
	t.equal(budgetFor(activeEdit.ownBudget, activeEdit.career, '101002'), 1200, 'returning brings back the career budget');

	const capped = storedCareerFromImport({ ...imp, budget: 50000 } as any, '', KNOWN);
	t.equal(capped.budget, 20000, 'career SP caps to the optimizer maximum');
	t.equal(capped.note, careerBudgetNote(50000), 'and says why');
	t.notOk(careerBudgetNote(900));

	const store = memoryStore();
	saveOptimizerRecord(settings({ career, ownBudget: 4000 }), snapshot(), store);
	const loaded = loadOptimizerRecord(store, KNOWN)!;
	t.deepEqual(loaded.settings.career, career, 'the parked career survives a reload');
	t.equal(budgetFor(loaded.settings.ownBudget, loaded.settings.career, '101002'), 900);
	t.equal(budgetFor(loaded.settings.ownBudget, loaded.settings.career, '100102'), 4000);
	t.end();
});

test('a failed run keeps the last saved result', (t) => {
	const store = memoryStore();
	const snap = snapshot();
	saveOptimizerRecord(settings(), snap, store);
	// A run that fails its checks never writes a result. The next settings save
	// writes the unchanged snapshot back, so the old result stays on screen and in storage.
	saveOptimizerRecord(settings({ reserve: 300 }), snap, store);
	const loaded = loadOptimizerRecord(store, KNOWN)!;
	t.ok(loaded.snapshot, 'still there');
	t.deepEqual(loaded.snapshot!.result.shortlist[0].build.selection, ['200331']);
	t.equal(loaded.snapshot!.ranAt, snap.ranAt);
	t.equal(loaded.settings.reserve, 300, 'the new setting saved');
	t.end();
});

test('a settings save in another tab keeps a newer run', (t) => {
	const store = memoryStore();
	saveOptimizerRecord(settings(), snapshot({ ranAt: 2000 }), store);
	saveOptimizerRecord(settings({ reserve: 400 }), null, store);
	const kept = loadOptimizerRecord(store, KNOWN)!;
	t.ok(kept.snapshot, 'a settings-only save keeps the saved run');
	t.equal(kept.snapshot!.ranAt, 2000, 'the newer run stays');
	t.equal(kept.settings.reserve, 400, 'the settings still update');
	saveOptimizerRecord(settings(), snapshot({ ranAt: 1000 }), store);
	t.equal(loadOptimizerRecord(store, KNOWN)!.snapshot!.ranAt, 2000, 'an older run does not replace a newer one');
	saveOptimizerRecord(settings(), snapshot({ ranAt: 3000 }), store);
	t.equal(loadOptimizerRecord(store, KNOWN)!.snapshot!.ranAt, 3000, 'a newer run replaces it');
	t.end();
});

test('the buying-nothing check stays under about 1% of the run', (t) => {
	t.equal(REFERENCE_MAX_SHARE, 0.01);
	t.ok(referenceAffordable(700, 71000), '700 of 71,000 races is under 1%');
	t.notOk(referenceAffordable(2000, 120000), '2,000 of 120,000 is not');
	t.notOk(referenceAffordable(0, 1000), 'no work is not a measurement');
	t.notOk(referenceAffordable(NaN, 1000));
	t.end();
});

test('stored snapshot conversion keeps the Maps apart from the JSON', (t) => {
	const s = snapshot();
	const stored = encodeRecord(settings(), s).run!;
	t.ok(Array.isArray(stored.hints) && Array.isArray(stored.owned), 'Maps serialize as pairs');
	const back = storedRunToSnapshot(stored);
	t.ok(back.hints instanceof Map && back.owned instanceof Map, 'and rebuild as Maps');
	t.equal(back.hints.get('200331'), 3);
	t.equal(back.owned.get('group-a'), '200331');
	t.end();
});

test('settings saves keep another tab career and untouched fields', (t) => {
	const career = storedCareerFromImport({
		file: 'a.json', format: 'snapshot', uma: { outfitId: '101002' }, hints: new Map(),
		fastLearner: null, budget: 900, owned: [], offered: ['200331'], blocked: [], summary: 'Career', warnings: [],
	} as any, '101002', KNOWN);
	const base = settings({ career: null, chosen: ['200332'], reserve: 200 });
	const ours = settings({ career: null, chosen: ['200333'], reserve: 200 });
	const theirs = settings({
		career, chosen: ['200331'], mustHave: ['200334'], parkedMust: ['200333'],
		poolIds: ['200331', '200334'], reserve: 500,
	});
	const merged = mergeOptimizerSettings(base, ours, theirs);
	t.deepEqual(merged.chosen, ['200333'], 'our edit wins');
	t.equal(merged.reserve, 500, 'their unrelated setting stays');
	t.deepEqual(merged.career, career, 'their career stays');
	t.deepEqual(merged.poolIds, ours.poolIds, 'the whole pool comes with our edit');
	t.deepEqual(merged.mustHave, ours.mustHave, 'our must-haves move with the pool');
	t.deepEqual(merged.parkedMust, ours.parkedMust, 'and our parked must-haves');

	const store = memoryStore();
	saveOptimizerRecord(theirs, snapshot(), store);
	saveOptimizerRecord(ours, null, store, base);
	const loaded = loadOptimizerRecord(store, KNOWN)!;
	t.deepEqual(loaded.settings.chosen, ['200333'], 'the merged record keeps our chosen set');
	t.deepEqual(loaded.settings.career, career, 'and their career');
	t.equal(loaded.settings.reserve, 500, 'and their untouched reserve');
	t.deepEqual(loaded.settings.poolIds, ours.poolIds, 'and our pool with our choices');
	t.end();
});

test('a pool edit keeps its poolIds with another tab career', (t) => {
	const career = storedCareerFromImport({
		file: 'b.json', format: 'snapshot', uma: { outfitId: '101002' }, hints: new Map(),
		fastLearner: null, budget: 900, owned: [], offered: ['200331', '200333'], blocked: [], summary: 'Career', warnings: [],
	} as any, '101002', KNOWN);
	const base = settings({ career: null, chosen: ['200331'], mustHave: [], parkedMust: [], poolIds: ['200331'] });
	const ours = settings({
		career: null, chosen: ['200331', '200332'], mustHave: ['200332'], parkedMust: [], poolIds: ['200331', '200332'],
	});
	const theirs = settings({
		career, chosen: ['200331', '200333'], mustHave: ['200333'], parkedMust: [], poolIds: ['200331', '200333'],
	});
	const merged = mergeOptimizerSettings(base, ours, theirs);
	t.deepEqual(merged.career, career, 'their career stays');
	t.deepEqual(merged.poolIds, ours.poolIds, 'our poolIds stay with our pool edit');
	t.deepEqual(merged.chosen, ours.chosen, 'our chosen set stays');
	t.deepEqual(merged.mustHave, ours.mustHave, 'our must-haves stay');
	t.notOk(merged.poolIds.includes('200333'), 'a skill only their career added is not treated as already in the pool, so reload adds it instead of leaving it off');
	t.end();
});

test('hint saves merge own and career sets as whole units', (t) => {
	const career = { outfitId: '101002', hints: new Map([['200332', 2]]) };
	const base: HintSets = { own: new Map([['200331', 1]]), career };
	const ours: HintSets = { own: new Map([['200331', 2]]), career };
	const theirs: HintSets = { own: new Map([['200333', 1]]), career: { outfitId: '101002', hints: new Map([['200332', 4]]) } };
	const merged = mergeHintSets(base, ours, theirs);
	t.deepEqual([...merged.own], [['200331', 2]], 'own hints this tab changed win whole');
	t.deepEqual([...merged.career!.hints], [['200332', 4]], 'their career hints stay');
	t.ok(sameHintSets(merged, { own: new Map([['200331', 2]]), career: { outfitId: '101002', hints: new Map([['200332', 4]]) } }));
	t.notOk(sameHintSets(base, ours), 'the changed own set differs');

	const swap = mergeHintSets(base, { own: base.own, career: { outfitId: '100102', hints: new Map() } }, theirs);
	t.equal(swap.career!.outfitId, '100102', 'our career import wins whole');
	t.deepEqual([...swap.own], [['200333', 1]], 'their own edit stays');

	const store = memoryStore();
	saveHintSets(theirs, store);
	t.ok(saveHintSetsMerged(base, ours, store), 'merged save succeeds');
	const loaded = loadHintSets(store, KNOWN, '101002');
	t.deepEqual([...loaded.own], [['200331', 2]], 'stored own hints update');
	t.deepEqual([...loaded.career!.hints], [['200332', 4]], 'stored career hints survive');
	t.end();
});

test('an empty outfit career applies to an empty outfit', (t) => {
	const career = storedCareerFromImport({
		file: 'turn_78.json', format: 'snapshot', uma: { outfitId: '' }, hints: new Map(),
		fastLearner: null, budget: 900, owned: [], offered: ['200331'], blocked: ['200333'], summary: 'No outfit', warnings: [],
	} as any, '', KNOWN);
	t.equal(career.outfitId, '', 'the empty outfit is kept');
	t.equal(activeCareer(career, ''), career, 'active for an empty outfit');
	t.equal(activeCareer(career, '100101'), null, 'still parked for another outfit');
	t.equal(budgetFor(4000, career, ''), 900, 'its budget applies');

	const store = memoryStore();
	saveOptimizerRecord(settings({ career }), snapshot(), store);
	t.deepEqual(loadOptimizerRecord(store, KNOWN)!.settings.career, career, 'the career survives a reload');

	const sets: HintSets = { own: new Map(), career: { outfitId: '', hints: new Map([['200332', 4]]) } };
	t.ok(saveHintSets(sets, store));
	const loaded = loadHintSets(store, KNOWN, '');
	t.deepEqual([...loaded.career!.hints], [['200332', 4]], 'its hints load with an empty outfit');
	t.equal(loaded.own.size, 0, 'and stay out of own hints');
	t.equal(parseHintSets({ version: 2, hints: [], career: { outfitId: '', hints: [] } }, KNOWN).career!.outfitId, '', 'empty outfit hints parse');
	t.end();
});

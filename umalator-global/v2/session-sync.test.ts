/**
 * Session merge, the previous-setup backup and saved-build undo.
 */

// storage.ts reads data files and the build-time define at module scope.
(globalThis as any).CC_GLOBAL = true;

import test from 'tape';
import { mergeSession, sameSession, sameValue } from './session-sync';
import {
	clearPreviousSetup,
	isUntouchedDefault,
	loadPreviousSetup,
	PREVIOUS_SETUP_KEY,
	savePreviousSetup,
	setupEqual,
	type SetupSnapshot,
} from './previous-setup';
import {
	deleteBuild,
	freeBuildName,
	restoreBuildRecord,
	saveBuild,
	undoBuildReplace,
} from './saved-builds';
import {
	createFolder,
	deleteFolder,
	getAllSavedSlots,
	getFolderDeleteSnapshot,
	getFolders,
	getHorseSlots,
	restoreFolder,
	saveHorseSlot,
	updateSlotMemo,
} from './storage';
import type { SessionState } from './storage';
import { defaultUmaState } from './uma-state';
import { DEFAULT_PRESET } from './presets';
import { DEFAULT_TEAM_FORMAT, RACES_PER_LINEUP_DEFAULT } from './engines/globalsim/league';

const g = globalThis as any;

function fakeStorage(initial: Record<string, string> = {}) {
	const map = new Map(Object.entries(initial));
	return {
		getItem: (k: string) => map.get(k) ?? null,
		setItem: (k: string, v: string) => {
			map.set(k, v);
		},
		removeItem: (k: string) => {
			map.delete(k);
		},
		peek: (k: string) => map.get(k) ?? null,
	};
}

function uma(over: Record<string, unknown> = {}) {
	return { ...defaultUmaState, ...over };
}

function session(over: Partial<SessionState> = {}): SessionState {
	return {
		courseId: DEFAULT_PRESET.courseId,
		selectedPresetId: DEFAULT_PRESET.id,
		ground: DEFAULT_PRESET.ground,
		weather: DEFAULT_PRESET.weather,
		season: DEFAULT_PRESET.season,
		time: DEFAULT_PRESET.time,
		samples: 500,
		mode: 'compare',
		uma1: uma(),
		uma2: uma(),
		field: { seed: 7, paired: false, layout: 'mob', gate: 'auto', preset: 'default' },
		team: {
			runnersPerTeam: DEFAULT_TEAM_FORMAT.runnersPerTeam,
			teamsPerRace: DEFAULT_TEAM_FORMAT.teamsPerRace,
			racesPerLineup: RACES_PER_LINEUP_DEFAULT,
			ticked: [],
		},
		...over,
	};
}

test('mergeSession keeps edits made on different units', t => {
	const base = session();
	const ours = session({ uma1: uma({ speed: 1600 }), samples: 700 });
	const theirs = session({ uma2: uma({ speed: 1700 }), samples: 500 });
	const merged = mergeSession(base, ours, theirs);
	t.equal(merged.uma1.speed, 1600, 'our Uma 1 survives');
	t.equal(merged.uma2.speed, 1700, 'the other tab Uma 2 survives');
	t.equal(merged.samples, 700, 'our samples survive');
	t.equal(sameSession(merged, base), false, 'the merged session differs from the base');
	t.end();
});

test('mergeSession treats each uma as one whole value', t => {
	const base = session();
	const ours = session({ uma1: uma({ speed: 1600, outfitId: '100101' }) });
	const theirs = session({ uma1: uma({ stamina: 1300, outfitId: '100201' }) });
	const merged = mergeSession(base, ours, theirs);
	t.deepEqual(merged.uma1, ours.uma1, 'the whole uma comes from the tab that changed it');
	t.notEqual(merged.uma1.stamina, 1300, 'the other tab stat is not merged into the outfit');
	t.equal(merged.uma1.outfitId, '100101', 'outfit and stats come from the same build');
	t.end();
});

test('mergeSession treats field, team and the course block as whole units', t => {
	const base = session();
	const ours = session({
		courseId: 10506,
		field: { seed: 12, paired: true, layout: 'mob', gate: 'auto', preset: 'default' },
		team: { runnersPerTeam: 9, teamsPerRace: 2, racesPerLineup: 500, ticked: ['a'] },
	} as Partial<SessionState>);
	const theirs = session({
		weather: 2,
		field: { seed: 7, paired: false, layout: 'h2h', gate: 1, preset: 'default' },
		team: { runnersPerTeam: 3, teamsPerRace: 3, racesPerLineup: 800, ticked: ['b', 'c'] },
	} as Partial<SessionState>);
	const merged = mergeSession(base, ours, theirs);
	t.deepEqual(merged.field, ours.field, 'our changed field wins whole, with our seed and paired flag');
	t.deepEqual(merged.team, ours.team, 'our changed team format wins whole, with our ticks');
	t.equal(merged.weather, ours.weather, 'our course change takes the whole course block');
	t.equal(merged.courseId, 10506, 'our course stays with our conditions');
	t.end();
});

test('mergeSession lets our conflicting unit win and keeps unchanged units', t => {
	const base = session();
	const ours = session({ uma1: uma({ speed: 1600 }), samples: 700 });
	const theirs = session({ uma1: uma({ speed: 1800 }), samples: 700, ground: 2 });
	const merged = mergeSession(base, ours, theirs);
	t.equal(merged.uma1.speed, 1600, 'the same uma changed on both sides takes ours whole');
	t.equal(merged.uma1.stamina, ours.uma1.stamina, 'no stat from their uma leaks in');
	t.equal(merged.ground, 2, 'a unit only they changed survives');
	t.equal(mergeSession(null, ours, theirs), ours, 'no base keeps ours as is');
	t.equal(mergeSession(base, ours, null), ours, 'no stored session keeps ours as is');
	t.end();
});

test('sameValue ignores undefined keys and compares nested values', t => {
	t.ok(sameValue({ a: 1, b: undefined }, { a: 1 }), 'an undefined key matches an absent key');
	t.notOk(sameValue({ a: 1 }, { a: 2 }), 'different numbers differ');
	t.notOk(sameValue([1, 2], [1, 2, 3]), 'different arrays differ');
	t.ok(sameValue({ a: { b: [1, { c: 2 }] } }, { a: { b: [1, { c: 2 }] } }), 'nested values match');
	t.end();
});

test('the previous setup is stored, read back and cleared', t => {
	g.localStorage = fakeStorage();
	const snapshot: SetupSnapshot = { session: session({ uma1: uma({ speed: 1777 }) }), hints: { '200331': 2 } };
	savePreviousSetup(snapshot);
	const back = loadPreviousSetup();
	t.ok(back, 'a saved snapshot loads');
	t.equal(back!.session.uma1.speed, 1777, 'the uma comes back');
	t.equal(back!.hints['200331'], 2, 'the hints come back');
	clearPreviousSetup();
	t.equal(loadPreviousSetup(), null, 'clearing removes it');

	g.localStorage = fakeStorage({ [PREVIOUS_SETUP_KEY]: '{bad json' });
	t.equal(loadPreviousSetup(), null, 'junk in the key loads nothing');
	g.localStorage = fakeStorage({ [PREVIOUS_SETUP_KEY]: JSON.stringify({ session: 'x' }) });
	t.equal(loadPreviousSetup(), null, 'a bad session loads nothing');
	t.end();
});

test('setupEqual ignores the seed but not real differences', t => {
	const a: SetupSnapshot = { session: session({ field: { seed: 1, preset: 'default', gate: 'auto', layout: 'mob', paired: false } }), hints: {} };
	const b: SetupSnapshot = { session: session({ field: { seed: 2, preset: 'default', gate: 'auto', layout: 'mob', paired: false } }), hints: {} };
	t.ok(setupEqual(a, b), 'a different seed is still the same setup');
	const c: SetupSnapshot = { session: session({ uma1: uma({ speed: 1501 }) }), hints: {} };
	t.notOk(setupEqual(a, c), 'a different uma differs');
	const d: SetupSnapshot = { session: session(), hints: { '200331': 1 } };
	t.notOk(setupEqual(a, d), 'different hints differ');
	t.end();
});

test('isUntouchedDefault spots the starting setup', t => {
	t.ok(isUntouchedDefault({ session: session(), hints: {} }), 'the default session is untouched');
	t.ok(isUntouchedDefault({ session: session({ field: { seed: 99, paired: false, layout: 'mob', gate: 'auto', preset: 'default' } }), hints: {} }), 'a random seed is still untouched');
	t.notOk(isUntouchedDefault({ session: session({ courseId: DEFAULT_PRESET.courseId + 1 }), hints: {} }), 'another course is not the default');
	t.notOk(isUntouchedDefault({ session: session({ uma1: uma({ speed: 1600 }) }), hints: {} }), 'an edited uma is not the default');
	t.notOk(isUntouchedDefault({ session: session({ mode: 'skill' }), hints: {} }), 'another mode is not the default');
	t.notOk(isUntouchedDefault({ session: session(), hints: { '200331': 1 } }), 'hints are not the default');
	t.notOk(isUntouchedDefault({ session: session({ team: { runnersPerTeam: 9, teamsPerRace: 2, racesPerLineup: 500, ticked: [] } }), hints: {} }), 'a team format is not the default');
	t.notOk(isUntouchedDefault({ session: session({ field: { seed: 7, paired: true, layout: 'mob', gate: 'auto', preset: 'default' } }), hints: {} }), 'paired seeds is not the default');
	t.end();
});

test('freeBuildName skips used names', t => {
	t.equal(freeBuildName('Manhattan Cafe', []), 'Manhattan Cafe', 'a free name stays');
	t.equal(freeBuildName('Manhattan Cafe', ['Manhattan Cafe']), 'Manhattan Cafe 2', 'a used name gets 2');
	t.equal(freeBuildName('Manhattan Cafe', ['Manhattan Cafe', 'Manhattan Cafe 2']), 'Manhattan Cafe 3', 'then 3');
	t.equal(freeBuildName('  ', []), 'Build', 'an empty name falls back');
	t.end();
});

test('replacing a saved build returns the old record for Undo', t => {
	g.localStorage = fakeStorage();
	const oldUma = uma({ speed: 1555 });
	const newUma = uma({ speed: 1666 });
	t.ok(saveHorseSlot('Mine', oldUma, 'old notes', 'My Folder'), 'the old build is saved');
	const before = getHorseSlots()['Mine'];
	const result = saveBuild('Mine', newUma);
	t.ok(result.ok, 'the save succeeds');
	t.ok(result.replaced, 'the old record comes back for Undo');
	t.equal(getHorseSlots()['Mine'].data.speed, 1666, 'the new build is stored');
	t.equal(getHorseSlots()['Mine'].memo, 'old notes', 'the note is kept on replace');
	t.equal(getHorseSlots()['Mine'].folder, 'My Folder', 'the folder is kept on replace');

	t.ok(undoBuildReplace('Mine', result.replaced!), 'Undo restores the record');
	const after = getHorseSlots()['Mine'];
	t.equal(after.data.speed, 1555, 'the old build is back');
	t.equal(after.memo, 'old notes', 'its note is back');
	t.equal(after.folder, 'My Folder', 'its folder is back');
	t.equal(after.savedAt, before.savedAt, 'its saved time is back');

	const fresh = saveBuild('Fresh', newUma, 'New Folder');
	t.ok(fresh.ok, 'a new build saves');
	t.equal(fresh.replaced, null, 'a new build has no old record');
	t.equal(getHorseSlots()['Fresh'].folder, 'New Folder', 'a new build keeps the chosen folder');
	t.end();
});

test('deleting one saved build and undoing restores its exact record', t => {
	g.localStorage = fakeStorage();
	saveHorseSlot('A', uma({ speed: 1555 }), 'A note', 'Folder');
	saveHorseSlot('B', uma({ speed: 1666 }), 'B note');
	const before = getHorseSlots()['A'];
	const result = deleteBuild('A');
	t.ok(result.ok, 'the delete succeeds');
	t.ok(result.removed, 'the deleted record comes back for Undo');
	t.notOk(getHorseSlots()['A'], 'the build is gone');

	saveHorseSlot('C', uma({ speed: 1777 }), 'C note');
	updateSlotMemo('B', 'B note later');
	restoreBuildRecord('A', result.removed!);
	const slots = getHorseSlots();
	t.equal(slots.A.data.speed, 1555, 'the old data is back');
	t.equal(slots.A.savedAt, before.savedAt, 'the saved time is back');
	t.equal(slots.A.memo, 'A note', 'the memo is back');
	t.equal(slots.A.folder, 'Folder', 'the folder is back');
	t.equal(slots.C.data.speed, 1777, 'a build made in between survives');
	t.equal(slots.B.memo, 'B note later', 'a memo changed in between survives');
	t.end();
});

test('deleting a folder and undoing restores the folder and its current builds', t => {
	g.localStorage = fakeStorage();
	createFolder('F1');
	createFolder('F2');
	saveHorseSlot('A', uma({ speed: 1555 }), 'A note', 'F1');
	saveHorseSlot('B', uma({ speed: 1666 }), 'B note', 'F1');
	saveHorseSlot('C', uma({ speed: 1777 }), 'C note', 'F2');
	const snapshot = getFolderDeleteSnapshot('F1')!;
	t.deepEqual(snapshot.builds.sort(), ['A', 'B'], 'the folder members are captured');
	const folderBefore = getFolders().find((f) => f.name === 'F1')!;
	deleteFolder('F1');
	createFolder('F3');
	saveHorseSlot('A', uma({ speed: 1999 }), 'A later');
	updateSlotMemo('B', 'B later');
	saveHorseSlot('D', uma({ speed: 1888 }), 'D note');
	t.notOk(getFolders().some((f) => f.name === 'F1'), 'the folder is gone');

	restoreFolder('F1', snapshot);
	const folders = getFolders();
	const restored = folders.find((f) => f.name === 'F1');
	t.ok(restored, 'the folder is back');
	t.equal(restored!.order, folderBefore.order, 'its order is back');
	t.equal(restored!.collapsed, folderBefore.collapsed, 'its collapsed state is back');
	t.ok(folders.some((f) => f.name === 'F3'), 'a folder made in between survives');
	const slots = getHorseSlots();
	t.equal(slots.A.folder, 'F1', 'its build goes back in it');
	t.equal(slots.B.folder, 'F1', 'the second build goes back in it');
	t.equal(slots.A.data.speed, 1999, 'the build data changed in between survives');
	t.equal(slots.A.memo, 'A later', 'the memo changed in between survives');
	t.equal(slots.B.memo, 'B later', 'the other memo changed in between survives');
	t.equal(slots.C.folder, 'F2', 'another folder build is untouched');
	t.equal(slots.D.folder, undefined, 'a build made in between stays ungrouped');
	t.end();
});

test('folder undo leaves a build deleted in between deleted', t => {
	g.localStorage = fakeStorage();
	createFolder('F1');
	saveHorseSlot('A', uma({ speed: 1555 }), 'A note', 'F1');
	saveHorseSlot('B', uma({ speed: 1666 }), 'B note', 'F1');
	const snapshot = getFolderDeleteSnapshot('F1')!;
	deleteFolder('F1');
	const deleted = deleteBuild('A');
	t.ok(deleted.ok, 'A is deleted while the folder is gone');
	restoreFolder('F1', snapshot);
	const slots = getHorseSlots();
	t.notOk(slots.A, 'A stays deleted');
	t.equal(slots.B.folder, 'F1', 'B goes back in the folder');
	t.equal(getAllSavedSlots().filter((s) => s.folder === 'F1').length, 1, 'only surviving builds are grouped');
	t.end();
});

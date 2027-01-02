/**
 * Session merge, the previous-setup backup and saved-build undo.
 */

// storage.ts reads data files and the build-time define at module scope.
(globalThis as any).CC_GLOBAL = true;

import test from 'tape';
import { mergeListsById, mergeSession, sameSession, sameValue } from './session-sync';
import {
	backupForLink,
	clearPreviousSetup,
	isUntouchedDefault,
	loadPreviousSetup,
	PREVIOUS_SETUP_KEY,
	rememberLinkLeft,
	savePreviousSetup,
	setupEqual,
	type SetupSnapshot,
} from './previous-setup';
import {
	deleteBuild,
	freeBuildName,
	renameBuild,
	restoreBuildRecord,
	saveBuild,
	undoBuildReplace,
	undoBuildRename,
	undoNewBuild,
} from './saved-builds';
import {
	createFolder,
	deleteFolder,
	getAllSavedSlots,
	getFolderDeleteSnapshot,
	getFolders,
	getHorseSlots,
	moveSlotToFolder,
	restoreFolder,
	saveHorseSlot,
	updateSlotMemo,
} from './storage';
import { parseSessionValue, type SessionState } from './storage';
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
		field: { seed: 7, paired: true, layout: 'mob', gate: 'auto', preset: 'default' },
		team: {
			runnersPerTeam: DEFAULT_TEAM_FORMAT.runnersPerTeam,
			teamsPerRace: DEFAULT_TEAM_FORMAT.teamsPerRace,
			racesPerLineup: RACES_PER_LINEUP_DEFAULT,
			ticked: [],
		},
		...over,
	};
}

test('mergeListsById keeps this tab list and adds stored entries it lacks', t => {
	const merged = mergeListsById(
		[{ id: 'a', value: 'mine' }, { id: 'b', value: 'mine' }],
		[{ id: 'a', value: 'stored' }, { id: 'c', value: 'stored' }],
	);
	t.deepEqual(merged, [
		{ id: 'a', value: 'mine' },
		{ id: 'b', value: 'mine' },
		{ id: 'c', value: 'stored' },
	], 'memory wins a shared id and stored-only entries follow');
	t.end();
});

test('a second link keeps the original setup as older', t => {
	const original: SetupSnapshot = { session: session({ uma1: uma({ speed: 1550 }) }), hints: {} };
	const left: SetupSnapshot = { session: session({ uma1: uma({ speed: 1600 }) }), hints: {} };
	const edited: SetupSnapshot = { session: session({ uma1: uma({ speed: 1700 }) }), hints: {} };
	const later: SetupSnapshot = { session: session({ uma1: uma({ speed: 1800 }) }), hints: {} };
	t.equal(backupForLink(left, { ...original, left }), null, 'the setup the link left keeps the old backup');
	const second = backupForLink(edited, { ...original, left })!;
	t.deepEqual(second.session.uma1, edited.session.uma1, 'an edit becomes the newest backup');
	t.deepEqual(second.older!.session.uma1, original.session.uma1, 'and the original setup stays as older');
	t.equal(second.older!.older, undefined, 'older has no deeper nesting');
	const third = backupForLink(later, { ...second, left: edited })!;
	t.deepEqual(third.session.uma1, later.session.uma1, 'a later edit becomes newest');
	t.deepEqual(third.older!.session.uma1, original.session.uma1, 'a third edited link keeps the original as older');
	const old = backupForLink(edited, original)!;
	t.deepEqual(old.older!.session.uma1, original.session.uma1, 'an old backup without a link record is kept as older');
	t.equal(backupForLink(original, original), null, 'nothing changed keeps the backup');
	t.equal(backupForLink({ session: session(), hints: {} }, null), null, 'the untouched default is not backed up');
	t.ok(setupEqual({ ...original, left, older: edited, earlier: true }, original), 'the extra setup fields do not change equality');

	g.localStorage = fakeStorage();
	savePreviousSetup({ ...second, left: edited });
	rememberLinkLeft(left);
	const stored = loadPreviousSetup()!;
	t.deepEqual(stored.session, edited.session, 'remembering the link keeps the backup');
	t.deepEqual(stored.left!.session, left.session, 'and stores what this link left');
	t.deepEqual(stored.older!.session, original.session, 'and keeps older');

	g.localStorage.setItem(PREVIOUS_SETUP_KEY, JSON.stringify({
		...original, earlier: true, left: { ...edited, older: later }, older: { ...edited, left, older: later },
	}));
	const loaded = loadPreviousSetup()!;
	t.equal(loaded.earlier, true, 'the earlier marker loads');
	t.deepEqual(loaded.older!.session, edited.session, 'older loads');
	t.equal(loaded.older!.older, undefined, 'anything deeper than older is stripped');
	t.equal(loaded.older!.left, undefined, 'older does not keep a link record');
	t.equal(loaded.left!.older, undefined, 'left does not keep older');
	g.localStorage.setItem(PREVIOUS_SETUP_KEY, JSON.stringify({ ...original, older: { bad: true } }));
	t.equal(loadPreviousSetup()!.older, undefined, 'an invalid older record is ignored');
	t.end();
});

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
		field: { seed: 7, paired: true, layout: 'h2h', gate: 1, preset: 'default' },
		team: { runnersPerTeam: 3, teamsPerRace: 3, racesPerLineup: 800, ticked: ['b', 'c'] },
	} as Partial<SessionState>);
	const merged = mergeSession(base, ours, theirs);
	t.deepEqual(merged.field, ours.field, 'our changed field wins whole, with our seed');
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
	const a: SetupSnapshot = { session: session({ field: { seed: 1, preset: 'default', gate: 'auto', layout: 'mob', paired: true } }), hints: {} };
	const b: SetupSnapshot = { session: session({ field: { seed: 2, preset: 'default', gate: 'auto', layout: 'mob', paired: true } }), hints: {} };
	t.ok(setupEqual(a, b), 'a different seed is still the same setup');
	const c: SetupSnapshot = { session: session({ uma1: uma({ speed: 1501 }) }), hints: {} };
	t.notOk(setupEqual(a, c), 'a different uma differs');
	const d: SetupSnapshot = { session: session(), hints: { '200331': 1 } };
	t.notOk(setupEqual(a, d), 'different hints differ');
	t.end();
});

test('isUntouchedDefault spots the starting setup', t => {
	t.ok(isUntouchedDefault({ session: session(), hints: {} }), 'the default session is untouched');
	t.ok(isUntouchedDefault({ session: session({ field: { seed: 99, paired: true, layout: 'mob', gate: 'auto', preset: 'default' } }), hints: {} }), 'a random seed is still untouched');
	t.notOk(isUntouchedDefault({ session: session({ courseId: DEFAULT_PRESET.courseId + 1 }), hints: {} }), 'another course is not the default');
	t.notOk(isUntouchedDefault({ session: session({ uma1: uma({ speed: 1600 }) }), hints: {} }), 'an edited uma is not the default');
	t.notOk(isUntouchedDefault({ session: session({ mode: 'skill' }), hints: {} }), 'another mode is not the default');
	t.notOk(isUntouchedDefault({ session: session(), hints: { '200331': 1 } }), 'hints are not the default');
	t.notOk(isUntouchedDefault({ session: session({ team: { runnersPerTeam: 9, teamsPerRace: 2, racesPerLineup: 500, ticked: [] } }), hints: {} }), 'a team format is not the default');
	t.end();
});

test('a stored paired value is never a change', t => {
	const stored = (paired: boolean) => parseSessionValue(JSON.parse(JSON.stringify(session({
		field: { seed: 7, paired, layout: 'mob', gate: 'auto', preset: 'default' },
	}))))!;
	const current = session();
	for (const paired of [false, true]) {
		const old = stored(paired);
		t.equal(old.field!.paired, true, `paired ${paired} loads as paired`);
		t.ok(sameSession(old, current), `paired ${paired}: nothing to save`);
		t.ok(sameSession(mergeSession(old, current, stored(!paired)), current), `paired ${paired}: merging the other value changes nothing`);
		t.ok(setupEqual({ session: old, hints: {} }, { session: current, hints: {} }), `paired ${paired}: the same setup for a shared link`);
		t.ok(isUntouchedDefault({ session: old, hints: {} }), `paired ${paired}: still the starting setup`);
	}
	const edited = session({ samples: 700 });
	t.equal(mergeSession(stored(false), edited, stored(false)).samples, 700, 'a real edit still merges');

	g.localStorage = fakeStorage({ [PREVIOUS_SETUP_KEY]: JSON.stringify({ session: session({ field: { seed: 7, paired: false } }), hints: {} }) });
	t.equal(loadPreviousSetup()!.session.field!.paired, true, 'an old restore point loads as paired');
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

test('undoing a new save removes only that record', t => {
	g.localStorage = fakeStorage();
	const savedUma = uma({ speed: 1777 });
	const saved = saveBuild('Fresh', savedUma);
	t.ok(saved.ok, 'the save succeeds');
	t.ok(saved.savedAt !== undefined, 'the save time is returned');
	t.ok(undoNewBuild('Fresh', saved.savedAt, savedUma), 'Undo removes the new build');
	t.equal(getHorseSlots()['Fresh'], undefined, 'the build is gone');
	const laterUma = uma({ speed: 1888 });
	saveHorseSlot('Fresh', laterUma);
	t.notOk(undoNewBuild('Fresh', saved.savedAt, savedUma), 'Undo ignores a later save under the same name');
	t.equal(getHorseSlots()['Fresh'].data.speed, 1888, 'the later save stays');
	t.end();
});

test('renaming a saved build keeps its data, notes, folder and date', t => {
	g.localStorage = fakeStorage();
	const data = uma({ speed: 1555, forcedSkillPositions: { '200331': 'phase==2' } });
	saveHorseSlot('Old Name', data, 'My notes', 'My Folder');
	const before = getHorseSlots()['Old Name'];
	const result = renameBuild('Old Name', 'New Name');
	t.ok(result.ok && result.changed, 'the rename succeeds');
	t.equal(result.replaced, null, 'a free name has no replaced record');
	t.deepEqual(result.moved!.data, before.data, 'the moved record is returned for Undo');
	const slots = getHorseSlots();
	t.equal(slots['Old Name'], undefined, 'the old name is gone');
	t.equal(slots['New Name'].data.speed, 1555, 'the build data moves');
	t.deepEqual(slots['New Name'].data.forcedSkillPositions, before.data.forcedSkillPositions, 'forced skill positions move');
	t.equal(slots['New Name'].memo, 'My notes', 'the memo moves');
	t.equal(slots['New Name'].folder, 'My Folder', 'the folder moves');
	t.equal(slots['New Name'].savedAt, before.savedAt, 'the saved time moves');

	t.ok(undoBuildRename('Old Name', 'New Name', result.moved!, result.replaced), 'Undo restores the old name');
	const back = getHorseSlots();
	t.ok(back['Old Name'], 'the old name is back');
	t.equal(back['New Name'], undefined, 'the new name is gone');
	t.deepEqual(back['Old Name'], before, 'the whole record is back');
	t.end();
});

test('renaming onto a used name reports the replaced record for Undo', t => {
	g.localStorage = fakeStorage();
	saveHorseSlot('Alpha', uma({ speed: 1555 }), 'Alpha notes', 'Folder A');
	saveHorseSlot('Beta', uma({ speed: 1666 }), 'Beta notes', 'Folder B');
	const alpha = getHorseSlots()['Alpha'];
	const beta = getHorseSlots()['Beta'];
	const result = renameBuild('Alpha', 'Beta');
	t.ok(result.ok && result.changed, 'the rename succeeds');
	t.ok(result.replaced, 'the target record comes back for Undo');
	const slots = getHorseSlots();
	t.equal(slots['Alpha'], undefined, 'the old name is gone');
	t.equal(slots['Beta'].data.speed, 1555, 'the renamed build now sits at the new name');
	t.equal(slots['Beta'].memo, 'Alpha notes', 'the renamed build keeps its own memo');
	t.equal(slots['Beta'].folder, 'Folder A', 'the renamed build keeps its own folder');
	t.equal(slots['Beta'].savedAt, alpha.savedAt, 'the renamed build keeps its own date');

	t.ok(undoBuildRename('Alpha', 'Beta', result.moved!, result.replaced), 'Undo restores both records');
	const back = getHorseSlots();
	t.deepEqual(back['Alpha'], alpha, 'the moved build is back under its old name');
	t.deepEqual(back['Beta'], beta, 'the replaced build is back');
	t.end();
});

test('undoing a rename moves the current record with later edits', t => {
	g.localStorage = fakeStorage();
	saveHorseSlot('Old Name', uma({ speed: 1555 }), 'First note', 'First Folder');
	createFolder('Later Folder');
	const result = renameBuild('Old Name', 'New Name');
	updateSlotMemo('New Name', 'Later note');
	moveSlotToFolder('New Name', 'Later Folder');
	t.ok(undoBuildRename('Old Name', 'New Name', result.moved!, result.replaced), 'Undo moves the current record');
	const slots = getHorseSlots();
	t.equal(slots['Old Name'].memo, 'Later note', 'the later note moves back');
	t.equal(slots['Old Name'].folder, 'Later Folder', 'the later folder moves back');
	t.equal(slots['New Name'], undefined, 'the new name is empty');
	t.end();
});

test('undoing a rename moves a later save and restores the replaced one', t => {
	g.localStorage = fakeStorage();
	saveHorseSlot('Alpha', uma({ speed: 1555 }));
	saveHorseSlot('Beta', uma({ speed: 1666 }), 'Beta old');
	const result = renameBuild('Alpha', 'Beta');
	saveHorseSlot('Beta', uma({ speed: 1777 }), 'Newer save');
	t.ok(undoBuildRename('Alpha', 'Beta', result.moved!, result.replaced), 'Undo keeps the newer save');
	const slots = getHorseSlots();
	t.equal(slots['Alpha'].data.speed, 1777, 'the newer save moves to the old name');
	t.equal(slots['Alpha'].memo, 'Newer save', 'the newer note moves with it');
	t.equal(slots['Beta'].data.speed, 1666, 'the replaced record comes back');
	t.equal(slots['Beta'].memo, 'Beta old', 'the replaced note comes back');
	t.end();
});

test('undoing a rename leaves newer records alone when either name was reused or removed', t => {
	g.localStorage = fakeStorage();
	saveHorseSlot('Alpha', uma({ speed: 1555 }));
	const reused = renameBuild('Alpha', 'Beta');
	saveHorseSlot('Alpha', uma({ speed: 1888 }), 'Reused name');
	t.notOk(undoBuildRename('Alpha', 'Beta', reused.moved!, reused.replaced), 'Undo refuses a reused old name');
	let slots = getHorseSlots();
	t.equal(slots['Alpha'].data.speed, 1888, 'the reused old name stays');
	t.equal(slots['Beta'].data.speed, 1555, 'the renamed record stays');

	g.localStorage = fakeStorage();
	saveHorseSlot('Alpha', uma({ speed: 1555 }));
	const gone = renameBuild('Alpha', 'Beta');
	deleteBuild('Beta');
	t.notOk(undoBuildRename('Alpha', 'Beta', gone.moved!, gone.replaced), 'Undo refuses a missing new name');
	slots = getHorseSlots();
	t.equal(slots['Alpha'], undefined, 'the old name is not recreated');
	t.equal(slots['Beta'], undefined, 'the removed new name stays gone');
	t.end();
});

test('rename rejects a missing build, an empty name and the same name', t => {
	g.localStorage = fakeStorage();
	saveHorseSlot('Only', uma({ speed: 1555 }));
	t.notOk(renameBuild('Missing', 'Other').ok, 'a missing source fails');
	t.notOk(renameBuild('Only', '   ').ok, 'an empty name fails');
	const same = renameBuild('Only', 'Only');
	t.ok(same.ok, 'the same name is not an error');
	t.notOk(same.changed, 'the same name changes nothing');
	t.equal(getHorseSlots()['Only'].data.speed, 1555, 'the build stays');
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

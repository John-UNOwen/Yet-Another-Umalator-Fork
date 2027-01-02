/**
 * Team presets and race import: reading horseACT and Hakuraku races, the team
 * store, the mapping onto engine runners, and the 3×3 grid's agreement with
 * where the engine really places each runner.
 *
 * Run via: npm run test:team
 */
// HorseDefTypes' Record defaults read this esbuild-time constant (see adapter.test.ts).
(globalThis as any).CC_GLOBAL = true;

import test from 'tape';
import mobPresets from './engines/globalsim/mob-presets.json';
import { buildMobField, buildH2hMobField, FIELD_SIZE, MobPreset } from './engines/globalsim/mobs';
import { CAREER_FANS, CAREER_WINS, MEASURED_SKILL_LEVEL } from './engines/globalsim/adapter';
import { parseRaceImport, hakurakuShareId, raceTeams } from './race-import';
import {
	TEAM_SIZE, parseTeamData, loadTeamPresets, saveTeamPresets, teamToMobPreset, mobRunnerToUma,
	gridCells, swapCells, uniqueName, sameRunners, sameField, resizeField, moveYou, isBuiltinField, fieldGate,
	rowTeams, parseTeamTags, teamTagsProblem, activeTeamTags, pairTags, unpairTags, TeamTag,
} from './team-presets';
import { parseFieldSettings } from './storage';
import { serializeStateToHash, deserializeStateFromHash, validateAndParseUmaJson } from './storage';
import type { UmaState } from './uma-state';

const DIRT_MILE = 10611;  // Tokyo 1600 dirt
const TURF_COURSE = 10506; // Nakayama 2500 turf

// Nine real outfits; the record shape is the game's race_horse_data.
const CARDS = [106501, 100601, 101901, 101001, 101901, 104602, 101101, 101002, 109801];
const STYLES = [1, 2, 4, 2, 4, 1, 3, 2, 1];

function record(i: number, over: Record<string, unknown> = {}) {
	return {
		trainer_name: `Trainer${i % 3}`,
		card_id: CARDS[i],
		chara_id: Math.floor(CARDS[i] / 100),
		rarity: i === 1 ? 3 : 4,
		talent_level: 5,
		frame_order: i + 1,
		skill_array: [{ skill_id: 200331, level: 1 }, { skill_id: 999999, level: 1 }],
		speed: 1500 + i, stamina: 600, pow: 1100, guts: 500, wiz: 1000,
		running_style: STYLES[i],
		proper_distance_short: 2, proper_distance_mile: 8, proper_distance_middle: 6, proper_distance_long: 1,
		proper_running_style_nige: 7, proper_running_style_senko: 6, proper_running_style_sashi: 5, proper_running_style_oikomi: 4,
		proper_ground_turf: 3, proper_ground_dirt: 7,
		motivation: 5,
		...over,
	};
}

function horseActRace() {
	const raceHorse = CARDS.map((_, i) => ({
		horseIndex: i,
		finishOrder: (i + 3) % 9,
		trainerName: `Trainer${i % 3}`,
		runningStyleEx: i === 0 ? 'Oonige' : 'None',
		responseHorseData: record(i, i === 0 ? { skill_array: [{ skill_id: 100651, level: 5 }, { skill_id: 200331, level: 1 }] } : {}),
	})).reverse(); // out of gate order on purpose
	return {
		raceType: 'Champions',
		raceCourseSet: { id: DIRT_MILE },
		groundCondition: 'Hard', weather: 'Snow', season: 'Winter', time: 'Daytime',
		playerHorseIndex: 7,
		playerTeamMemberArray: [{ horseIndex: 2 }, { horseIndex: 6 }, { horseIndex: 7 }],
		raceHorse,
	};
}

function hakurakuShare(over: Record<string, unknown> = {}) {
	return {
		shareFormatVersion: 2,
		detectedCourseId: DIRT_MILE,
		raceType: 'Champions',
		trackDetails: { condition: 'Good', weather: 'Rain', season: 'Spring' },
		raceHorseInfo: JSON.stringify(CARDS.map((_, i) =>
			record(i, i === 0 ? { skill_array: [{ skill_id: 202051, level: 1 }] } : {}))),
		...over,
	};
}

test('hakurakuShareId reads a share link or a bare id', (t) => {
	t.equal(hakurakuShareId('https://hakuraku.moe/racedata?kv=0WBFgEo6cpSiVl-Y6rQI16w2'), '0WBFgEo6cpSiVl-Y6rQI16w2');
	t.equal(hakurakuShareId('  0WBFgEo6cpSiVl-Y6rQI16w2 '), '0WBFgEo6cpSiVl-Y6rQI16w2');
	t.equal(hakurakuShareId('https://evil.example/racedata?kv=0WBFgEo6cpSiVl-Y6rQI16w2'), null, 'other hosts are refused');
	t.equal(hakurakuShareId('https://hakuraku.moe/racedata'), null);
	t.equal(hakurakuShareId('hello'), null);
	t.end();
});

test('horseACT race: horses, player, finish, conditions and per-course aptitudes', (t) => {
	const r = parseRaceImport(horseActRace(), TURF_COURSE)!;
	t.ok(r, 'parsed');
	t.equal(r.source, 'horseACT');
	t.equal(r.courseId, DIRT_MILE, 'the race course, not the fallback');
	t.deepEqual(r.conditions, { ground: 3, weather: 4, season: 4, time: 2 }, 'Hard is the app\'s Soft (重), Daytime is Midday');
	t.deepEqual(r.horses.map((h) => h.gate), [0, 1, 2, 3, 4, 5, 6, 7, 8], 'gate order');
	t.deepEqual(r.horses.filter((h) => h.isPlayer).map((h) => h.gate), [7], 'player from playerHorseIndex');
	t.deepEqual(r.horses.filter((h) => h.isTeam).map((h) => h.gate), [2, 6, 7], 'team members');
	t.equal(r.horses[0].finish, 4, 'finishOrder is 0-based in the file');
	const helios = r.horses[0].uma;
	t.equal(helios.strategy, 'Oonige', 'runningStyleEx Oonige');
	t.equal(helios.strategyAptitude, 'A', 'Oonige takes the Nige grade');
	t.equal(helios.uniqueLv, 5, 'unique level from the skill row');
	t.equal(helios.starCount, 4, 'stars from rarity');
	t.equal(r.horses[1].uma.starCount, 3);
	t.equal(r.horses[1].uma.mood, 2, 'motivation 5 (Great) is mood +2');
	t.equal(r.horses[1].uma.surfaceAptitude, 'A', 'dirt grade 7 on a dirt course');
	t.equal(r.horses[1].uma.distanceAptitude, 'S', 'mile grade 8 on a mile course');
	t.equal(r.horses[1].unknownSkills, 1, 'an id Global lacks is counted');
	t.deepEqual(r.horses[1].unknownSkillNames, ['999999'], 'and named for the row and notice');
	t.notOk(r.horses[1].uma.skills.includes('999999'), 'and left out');
	t.deepEqual(r.warnings, []);
	t.end();
});

test('Hakuraku share: records in a JSON string, Oonige from Runaway, no player', (t) => {
	const r = parseRaceImport(hakurakuShare(), TURF_COURSE)!;
	t.equal(r.source, 'Hakuraku');
	t.equal(r.horses.length, 9);
	t.deepEqual(r.conditions, { ground: 1, weather: 3, season: 1, time: undefined });
	t.equal(r.horses[0].uma.strategy, 'Oonige', 'running_style 1 with Runaway');
	t.equal(r.horses[5].uma.strategy, 'Nige', 'running_style 1 without it');
	t.notOk(r.horses.some((h) => h.isPlayer));
	t.end();
});

test('raceTeams: a Champions Meeting is three trainers with three horses each', (t) => {
	// Your trainer is Trainer1 (gates 2, 5, 8), and the file says so too.
	const race = { ...horseActRace(), playerTeamMemberArray: [{ horseIndex: 1 }, { horseIndex: 4 }, { horseIndex: 7 }] };
	const r = parseRaceImport(race, TURF_COURSE)!;
	const me = r.horses.find((h) => h.isPlayer)!;
	t.deepEqual(raceTeams(r.horses, me), [1, 0, 2, 1, 0, 2, 1, 0, 2], 'yours is 0, the rivals 1 and 2 by first gate');
	// Hakuraku marks no team: your trainer's horses are your team.
	const hk = parseRaceImport(hakurakuShare(), TURF_COURSE)!;
	t.deepEqual(raceTeams(hk.horses, hk.horses[4]), [1, 0, 2, 1, 0, 2, 1, 0, 2], 'by trainer alone');
	// Not three teams of three: no teams.
	t.equal(raceTeams(r.horses.slice(0, 8), me), null, '8 horses');
	const odd = r.horses.map((h, i) => (i === 0 ? { ...h, trainer: 'Someone else' } : h));
	t.equal(raceTeams(odd, me), null, 'a fourth trainer');
	const nameless = r.horses.map((h, i) => (i === 0 ? { ...h, trainer: '' } : h));
	t.equal(raceTeams(nameless, me), null, 'a rival without a trainer name');
	t.end();
});

test('an unknown course falls back to the selected one, with a warning', (t) => {
	const r = parseRaceImport(hakurakuShare({ detectedCourseId: 1 }), TURF_COURSE)!;
	t.equal(r.courseId, null);
	t.equal(r.warnings.length, 1);
	t.equal(r.horses[1].uma.surfaceAptitude, 'E', 'turf grade 3 on the turf fallback');
	t.equal(parseRaceImport({ hello: 1 }, TURF_COURSE), null, 'not a race');
	t.equal(parseRaceImport(hakurakuShare({ raceHorseInfo: '{broken' }), TURF_COURSE), null);
	t.end();
});

const runners = (): UmaState[] => parseRaceImport(horseActRace(), TURF_COURSE)!.horses.slice(0, TEAM_SIZE).map((h) => h.uma);

test('parseTeamData takes only valid runners', (t) => {
	const ok = parseTeamData({ name: '  My field ', runners: runners() });
	t.ok(ok);
	t.equal(ok!.name, 'My field');
	t.equal(parseTeamData({ name: 'x', runners: [...runners().slice(0, 7), { speed: 'fast' }] }), null, 'a bad runner');
	t.equal(parseTeamData({ name: '', runners: runners() })!.name, 'Custom field', 'empty name');
	t.end();
});

test('the team store keeps valid entries and drops the rest', (t) => {
	const mem = new Map<string, string>();
	(globalThis as any).localStorage = {
		getItem: (k: string) => mem.get(k) ?? null,
		setItem: (k: string, v: string) => { mem.set(k, v); },
	};
	t.deepEqual(loadTeamPresets(), [], 'empty');
	t.ok(saveTeamPresets([{ id: 'abc', name: 'A', runners: runners() }]));
	const raw = JSON.parse(mem.get('umalator_v2_team_presets')!);
	raw.push({ id: 'bad', name: 'B', runners: [] }, { id: 'abc', name: 'dup', runners: runners() }, { id: 'X!', name: 'C', runners: runners() });
	mem.set('umalator_v2_team_presets', JSON.stringify(raw));
	const loaded = loadTeamPresets();
	t.deepEqual(loaded.map((x) => x.id), ['abc'], 'short, duplicate and odd ids dropped');
	t.ok(sameRunners(loaded[0].runners, runners()), 'runners round-trip');
	mem.set('umalator_v2_team_presets', '{not json');
	t.deepEqual(loadTeamPresets(), [], 'corrupt storage');
	t.end();
});

test('teamToMobPreset maps runners like the tested uma', (t) => {
	const team = { name: 'Race', runners: runners() };
	const conv = teamToMobPreset(team);
	t.deepEqual(conv.errors, []);
	t.equal(conv.preset.runners.length, TEAM_SIZE);
	const helios = conv.preset.runners[0];
	t.equal(helios.strategy, 'Oonige');
	t.notOk('gateIndex' in helios, 'gates are placed by the field builder');
	t.deepEqual(helios.skills.find((s) => s.isUnique), { skillId: '100651', level: 5, isUnique: true }, 'unique at its level');
	t.ok(helios.skills.filter((s) => !s.isUnique).every((s) => s.level === MEASURED_SKILL_LEVEL), 'others at the measured level');

	const known = new Set(['200331']);
	const limited = teamToMobPreset(team, known);
	t.equal(limited.dropped, 1, 'Helios\'s unique is not in the engine table here');
	t.ok(limited.preset.runners.every((r) => r.skills.every((s) => s.skillId === '200331')));
	t.end();
});

test('a converted field keeps fan and career win scaling', (t) => {
	const conv = teamToMobPreset({ name: 'Race', runners: runners() });
	const { mobs, errors } = buildMobField(conv.preset, 0, { fixedGate: 0 });
	t.same(errors, []);
	t.equal(mobs.length, TEAM_SIZE);
	t.ok(mobs.every((m) => m.fans === CAREER_FANS && m.careerWins === CAREER_WINS));
	t.end();
});

test('the built-in field converts to editable runners', (t) => {
	const def = (mobPresets as any).default as MobPreset;
	const umas = def.runners.map(mobRunnerToUma);
	t.ok(parseTeamData({ name: 'copy', runners: umas }), 'a valid team');
	const back = teamToMobPreset({ name: 'copy', runners: umas });
	t.deepEqual(back.errors, []);
	back.preset.runners.forEach((r, i) => {
		const o = def.runners[i];
		t.deepEqual(
			[r.speed, r.stamina, r.power, r.guts, r.wisdom, r.strategy, r.distanceAptitude, r.surfaceAptitude, r.strategyAptitude, r.mood],
			[o.speed, o.stamina, o.power, o.guts, o.wisdom, o.strategy, o.distanceAptitude, o.surfaceAptitude, o.strategyAptitude, o.mood],
			`runner ${i + 1} keeps its stats`,
		);
		t.equal(r.skills.length, new Set(o.skills as unknown as string[]).size, `runner ${i + 1} keeps its skills`);
	});
	t.end();
});

// A preset whose runners are told apart by speed, to see where each one lands.
const tagged: MobPreset = { name: 't', runners: (mobPresets as any).default.runners.map((r: any, i: number) => ({ ...r, speed: 1000 + i })) };

test('the grid shows the gates the engine assigns (mob field)', (t) => {
	for (let gate = 0; gate < FIELD_SIZE; gate++) {
		const cells = gridCells(gate, false);
		const { mobs } = buildMobField(tagged, 0, { fixedGate: gate });
		const byGate = Object.fromEntries(mobs.map((m) => [m.gateIndex, m.speed - 1000]));
		const shown = Object.fromEntries(cells.map((c, g) => [g, c]).filter(([, c]) => typeof c === 'number'));
		t.deepEqual(shown, byGate, `you at gate ${gate + 1}`);
		t.equal(cells[gate], 'you');
	}
	t.end();
});

test('the grid shows the gates the engine assigns (head-to-head)', (t) => {
	for (let gate = 0; gate < FIELD_SIZE; gate++) {
		const cells = gridCells(gate, true);
		const { mobs } = buildH2hMobField(tagged, gate, (gate + 1) % FIELD_SIZE);
		const byGate = Object.fromEntries(mobs.map((m) => [m.gateIndex, m.speed - 1000]));
		const shown = Object.fromEntries(cells.map((c, g) => [g, c]).filter(([, c]) => typeof c === 'number'));
		t.deepEqual(shown, byGate, `you at gate ${gate + 1}`);
		t.equal(cells[(gate + 1) % FIELD_SIZE], 'uma2');
		t.notOk(cells.includes(TEAM_SIZE - 1), 'runner 8 sits out');
	}
	t.end();
});

test('swapping cells moves exactly the two runners', (t) => {
	const names = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
	const label = (gate: number, rs: string[]) => gridCells(gate, false).map((c) => (c === 'you' ? 'YOU' : rs[c as number]));
	for (let gate = 0; gate < FIELD_SIZE; gate++) {
		for (let a = 0; a < FIELD_SIZE; a++) {
			for (let b = 0; b < FIELD_SIZE; b++) {
				const before = label(gate, names);
				const res = swapCells(names, gate, a, b);
				const after = label(res.gate, res.runners);
				const want = before.slice();
				[want[a], want[b]] = [want[b], want[a]];
				if (JSON.stringify(after) !== JSON.stringify(want)) {
					t.fail(`gate ${gate}, swap ${a}↔${b}: ${after} != ${want}`);
					return t.end();
				}
			}
		}
	}
	t.pass('every swap of every layout');
	t.end();
});

test('a field of any size: the grid matches the engine and swaps move two runners', (t) => {
	for (const size of [2, 3, 5, 12, 18]) {
		const preset: MobPreset = { name: 't', runners: Array.from({ length: size - 1 }, (_, i) => ({ ...tagged.runners[0], speed: 1000 + i })) };
		const names = preset.runners.map((r) => r.speed - 1000);
		const bad: string[] = [];
		for (let gate = 0; gate < size; gate++) {
			for (const h2h of [false, true]) {
				const cells = gridCells(gate, h2h, size);
				const { mobs, errors } = h2h ? buildH2hMobField(preset, gate, (gate + 1) % size) : buildMobField(preset, 0, { fixedGate: gate });
				if (errors.length || mobs.length !== size - (h2h ? 2 : 1)) bad.push(`gate ${gate}: ${mobs.length} mobs`);
				if (mobs.some((m) => cells[m.gateIndex] !== m.speed - 1000)) bad.push(`gate ${gate} h2h ${h2h}: grid and engine differ`);
			}
			for (let to = 0; to < size; to++) {
				const label = (g: number, rs: number[]) => gridCells(g, false, size).map((c) => (c === 'you' ? c : rs[c as number]));
				const want = label(gate, names);
				[want[gate], want[to]] = [want[to], want[gate]];
				const res = swapCells(names, gate, gate, to);
				if (JSON.stringify(label(res.gate, res.runners)) !== JSON.stringify(want)) bad.push(`swap ${gate} and ${to}`);
				if ([...moveYou(names, gate, to, true)].sort((a, b) => a - b).join() !== names.join()) bad.push(`move ${gate} to ${to} lost a runner`);
			}
		}
		t.deepEqual(bad, [], `${size} racers`);
	}
	t.end();
});

test('resizeField keeps the first runners, fills new slots and drops picks that no longer fit', (t) => {
	const mine = runners(), fill = (mobPresets as any).default.runners.map(mobRunnerToUma) as UmaState[];
	const teams = [0, 0, 1, 1, 1, 2, 2, 2] as TeamTag[];
	const big = resizeField({ runners: mine, teams }, 18, fill);
	t.equal(big.runners.length, 17);
	t.ok(sameRunners(big.runners.slice(0, 8), mine), 'yours come first');
	t.ok(sameRunners(big.runners.slice(8), [...fill, ...fill, ...fill].slice(8, 17)), 'then the default runners, in order');
	t.notOk(big.teams, 'team picks only fit 9 racers');
	t.equal(resizeField(big, 2, fill).runners.length, 1);
	t.deepEqual(resizeField({ runners: mine, teams }, 9, fill), { runners: mine, teams }, 'the same size changes nothing');
	t.end();
});

test('fields of 2 to 18 racers load, others and stray team picks do not', (t) => {
	const some = (n: number) => Array.from({ length: n }, (_, i) => runners()[i % 8]);
	for (const n of [1, 5, 8, 17]) t.equal(parseTeamData({ name: 'x', runners: some(n) })?.runners.length, n, `${n + 1} racers`);
	for (const n of [0, 18, 40]) t.equal(parseTeamData({ name: 'x', runners: some(n) }), null, `${n + 1} racers refused`);
	t.notOk(parseTeamData({ name: 'x', runners: some(5), teams: [0, 0, 1, 1, 1, 2, 2, 2] })?.teams);
	t.deepEqual(activeTeamTags({ runners: some(11) }, false), []);
	t.ok(teamTagsProblem([]), 'the Team layout then says why it cannot run');
	t.equal(teamTagsProblem(activeTeamTags({ runners: some(8) }, false)), null);
	t.end();
});

test('uniqueName', (t) => {
	t.equal(uniqueName('A', []), 'A');
	t.equal(uniqueName('A', ['A']), 'A (2)');
	t.equal(uniqueName('A', ['A', 'A (2)']), 'A (3)');
	t.end();
});

test('uniqueName keeps the suffix inside 60 characters', (t) => {
	const long = 'N'.repeat(60);
	const n = uniqueName(long, [long]);
	t.equal(n.length, 60, 'capped');
	t.ok(n.endsWith(' (2)'), 'and the suffix survives a reload');
	t.end();
});

test('isBuiltinField takes only own preset keys', (t) => {
	t.ok(isBuiltinField(mobPresets, 'default'));
	for (const k of ['__proto__', 'constructor', 'toString', 'hasOwnProperty', 'nope']) {
		t.notOk(isBuiltinField(mobPresets, k), `${k} is not a field`);
	}
	t.notOk(isBuiltinField(mobPresets, 3));
	t.end();
});

test('fieldGate takes only the 9 gates', (t) => {
	t.deepEqual([0, 8].map((g) => fieldGate(g)), [0, 8]);
	t.deepEqual([9, 12, -1, 1.5, 'auto', NaN].map((g) => fieldGate(g)), [null, null, null, null, null, null]);
	t.deepEqual([4, 5, 17].map((g) => fieldGate(g, 5)), [4, null, null], 'or the gates of another field size');
	t.equal(fieldGate(17, 18), 17);
	t.end();
});

test('head-to-head: moving you keeps every runner not in the way at its gate', (t) => {
	const names = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
	const label = (gate: number, rs: string[]) => gridCells(gate, true).map((c) => (typeof c === 'number' ? rs[c] : c));
	let bad = '';
	for (let gate = 0; gate < FIELD_SIZE && !bad; gate++) {
		for (let to = 0; to < FIELD_SIZE && !bad; to++) {
			if (to === gate) continue;
			const before = label(gate, names);
			const next = moveYou(names, gate, to, true);
			const after = label(to, next);
			const uma2At = (to + 1) % FIELD_SIZE;
			if (after[to] !== 'you' || after[uma2At] !== 'uma2') bad = `${gate}->${to}: you/uma2 misplaced`;
			// Every gate that neither layout gives to you or Uma 2 keeps its runner.
			for (let g = 0; g < FIELD_SIZE && !bad; g++) {
				const busy = [gate, (gate + 1) % FIELD_SIZE, to, uma2At];
				if (!busy.includes(g) && after[g] !== before[g]) bad = `${gate}->${to}: gate ${g} changed`;
			}
			if (next[TEAM_SIZE - 1] !== 'h') bad = `${gate}->${to}: the sit-out runner changed`;
			if ([...next].sort().join('') !== names.join('')) bad = `${gate}->${to}: runners lost`;
			// The runner on the gate you took lands on the gate you left.
			if (typeof before[to] === 'string' && before[to] !== 'you' && before[to] !== 'uma2' && after[gate] !== 'you' && after[gate] !== 'uma2' && after[gate] !== before[to]) {
				bad = `${gate}->${to}: the tapped runner went to ${after.indexOf(before[to])}, not ${gate}`;
			}
		}
	}
	t.equal(bad, '', 'every gate pair');
	t.end();
});

test('race import: CherryBlossom, camelCase skill ids, career mob names, race labels', (t) => {
	const race = horseActRace() as any;
	race.season = 'CherryBlossom';
	race.raceType = 'RoomMatch';
	race.raceHorse[0].charaName = 'Some Mob';
	race.raceHorse[0].responseHorseData.card_id = 0;
	const r = parseRaceImport(race, TURF_COURSE)!;
	t.equal(r.conditions.season, 5, 'CherryBlossom is season 5');
	t.ok(r.label.startsWith('Room Match'), 'a readable race type');
	const mob = r.horses.find((h) => h.uma.outfitId === '0' || h.name === 'Some Mob');
	t.equal(mob?.name, 'Some Mob', 'a card-0 mob keeps its name from the outer entry');

	const camel = hakurakuShare({ raceHorseInfo: JSON.stringify(CARDS.map((_, i) => record(i, { skill_array: [{ skillId: 200331, level: 1 }] }))) });
	const rc = parseRaceImport(camel, TURF_COURSE)!;
	t.deepEqual(rc.horses[1].uma.skills, ['200331'], '{ skillId } entries are read');
	t.end();
});

test('hakurakuShareId accepts a link without its scheme', (t) => {
	t.equal(hakurakuShareId('hakuraku.moe/racedata?kv=0WBFgEo6cpSiVl-Y6rQI16w2'), '0WBFgEo6cpSiVl-Y6rQI16w2');
	t.equal(hakurakuShareId('evil.example/racedata?kv=0WBFgEo6cpSiVl-Y6rQI16w2'), null);
	t.end();
});

test('validateAndParseUmaJson keeps the roster rating', (t) => {
	const u = { ...runners()[0], rosterRating: 21000 };
	t.equal(validateAndParseUmaJson(u)?.rosterRating, 21000);
	t.notOk('rosterRating' in (validateAndParseUmaJson(runners()[0]) as object), 'absent stays absent');
	t.end();
});

test('validateAndParseUmaJson keeps Fast Learner and rejects a non-boolean', (t) => {
	const on = validateAndParseUmaJson({ ...runners()[0], fastLearner: true })!;
	t.equal(on.fastLearner, true, 'a real true rides along');
	t.notOk('fastLearner' in (validateAndParseUmaJson(runners()[0]) as object), 'absent stays absent');
	t.notOk('fastLearner' in (validateAndParseUmaJson({ ...on, fastLearner: false }) as object), 'false clears it');
	t.notOk('fastLearner' in (validateAndParseUmaJson({ ...runners()[0], fastLearner: 'yes' }) as object), 'only true is kept');
	t.end();
});

test('a share link carries Fast Learner', async (t) => {
	const hash = await serializeStateToHash({
		courseId: TURF_COURSE, ground: 1, weather: 1, season: 1, time: 2, samples: 100,
		uma1: { ...runners()[0], fastLearner: true }, uma2: runners()[1],
	});
	const back = await deserializeStateFromHash(hash);
	t.equal(back?.uma1.fastLearner, true, 'Fast Learner survives the link');
	t.notOk('fastLearner' in (back?.uma2 as object), 'and is not added where it was absent');
	t.end();
});

test('a field only matches another with the same team picks', (t) => {
	const tagged: TeamTag[] = [0, 1, 0, 1, 1, 2, 2, 2];
	const mine = { runners: runners(), teams: [0, 0, 1, 1, 1, 2, 2, 2] as TeamTag[] };
	t.ok(sameField(mine, { runners: runners(), teams: mine.teams.slice() }), 'same runners, same picks');
	t.notOk(sameField(mine, { runners: runners(), teams: tagged }), 'same runners, other picks: a link adds its own field');
	t.notOk(sameField(mine, { runners: runners() }), 'picks vs no picks');
	t.ok(sameField({ runners: runners() }, { runners: runners() }), 'neither has picks');
	t.end();
});

test('a share link carries a team that matches the saved one', async (t) => {
	const team = { name: 'Linked', runners: runners().map((u, i) => (i === 0 ? { ...u, rosterRating: 20000 } : u)) };
	const stored = parseTeamData(team)!; // what the store holds after a reload
	const hash = await serializeStateToHash({
		courseId: TURF_COURSE, ground: 1, weather: 1, season: 1, time: 2, samples: 100,
		uma1: runners()[0], uma2: runners()[1],
		field: { preset: 'team:abc', gate: 3, layout: 'h2h', team: { name: team.name, runners: team.runners } },
	});
	const back = await deserializeStateFromHash(hash);
	t.ok(back?.field?.team, 'the team rides along');
	const shared = parseTeamData(back!.field!.team)!;
	t.ok(shared, 'and parses');
	t.ok(sameRunners(stored.runners, shared.runners), 'matches the saved team, so no "(shared)" copy is added');
	t.equal(back!.field!.gate, 3);
	t.equal(back!.field!.layout, 'h2h');
	const none = await deserializeStateFromHash(await serializeStateToHash({
		courseId: TURF_COURSE, ground: 1, weather: 1, season: 1, time: 2, samples: 100,
		uma1: runners()[0], uma2: runners()[1],
		field: { preset: 'team:x', team: { name: 'none', runners: [] } },
	}));
	t.equal(parseTeamData(none?.field?.team), null, 'a team without runners is refused (the app then says so)');
	t.end();
});

// ── team mode (3v3v3) ────────────────────────────────────────────────────────

test('the two built-in fields: no skills, then the skilled default', (t) => {
	t.deepEqual(Object.keys(mobPresets), ['bare', 'default'], 'the bare field is listed first');
	const bare = (mobPresets as any).bare as MobPreset, def = (mobPresets as any).default as MobPreset;
	t.ok(bare.runners.every((r) => r.skills.length === 0), 'the bare field has no skills');
	t.deepEqual(bare.runners.map(({ skills, ...r }) => r), def.runners.map(({ skills, ...r }) => r), 'same runners otherwise');
	const ids = (r: any) => r.skills as unknown as string[];
	t.ok(def.runners.every((r) => !ids(r).some((id) => /^1\d{5}$/.test(id))), 'no unique skills, only inherited ones');
	const distance = ['200971', '200961', '201041', '201031', '201111', '201101', '201181', '201171'];
	t.ok(def.runners.every((r) => distance.every((id) => ids(r).includes(id))), 'every runner has all 8 distance ◎ skills');
	t.ok(def.runners.every((r) => ids(r).includes('201521') === (r.strategy === 'Nige')), 'Front Runner Savvy ◎ on the front runners only');
	t.ok(def.runners.every((r) => new Set(ids(r)).size === ids(r).length), 'no skill twice');
	t.end();
});

test('team tags: the grid rows, parsing and the 3/3/3 check', (t) => {
	t.deepEqual(rowTeams(), [0, 0, 1, 1, 1, 2, 2, 2], 'you + runners 1-2, then 3-5, then 6-8');
	t.equal(teamTagsProblem(rowTeams()), null, 'the rows make three teams of three');
	t.ok(teamTagsProblem([0, 0, 0, 1, 1, 2, 2, 2]), 'four on your team is refused');
	t.deepEqual(parseTeamTags([0, 1, 2, 0, 1, 2, 1, 2]), [0, 1, 2, 0, 1, 2, 1, 2]);
	t.equal(parseTeamTags([0, 1, 2]), null, 'needs 8 tags');
	t.equal(parseTeamTags([0, 1, 2, 3, 1, 2, 1, 2]), null, 'tags are 0-2');
	const own: TeamTag[] = [1, 1, 1, 0, 0, 2, 2, 2];
	t.deepEqual(activeTeamTags({ teams: own }, true), own, "a fixed gate races the field's own tags");
	t.deepEqual(activeTeamTags({ teams: own }, false), rowTeams(), 'a random gate races the rows');
	t.deepEqual(activeTeamTags(null, true), rowTeams(), 'a built-in field races the rows');
	t.end();
});

test('team tags travel with their runners through a swap', (t) => {
	const umas = ((mobPresets as any).default as MobPreset).runners.map(mobRunnerToUma).map((u, i) => ({ ...u, speed: 1000 + i }));
	const tags: TeamTag[] = [1, 1, 1, 0, 0, 2, 2, 2];
	const swapped = swapCells(pairTags(umas, tags), 4, 4, 0);
	const back = unpairTags(swapped.runners, true);
	back.runners.forEach((u, i) => t.equal(back.teams![i], tags[u.speed - 1000], `runner ${u.speed - 1000 + 1} keeps its team`));
	t.equal(unpairTags(swapped.runners, false).teams, undefined, 'a field without tags stays without');
	t.end();
});

test('team mode in stored settings and links', (t) => {
	t.equal(parseFieldSettings({ layout: 'team' }).layout, 'team', 'team layout is kept');
	t.equal(parseFieldSettings({ layout: 'teams' }).layout, undefined, 'an unknown layout is dropped');
	const runners = ((mobPresets as any).default as MobPreset).runners.map(mobRunnerToUma);
	t.deepEqual(parseTeamData({ name: 'x', runners, teams: [1, 1, 1, 0, 0, 2, 2, 2] })!.teams, [1, 1, 1, 0, 0, 2, 2, 2], 'a team keeps its tags');
	t.equal(parseTeamData({ name: 'x', runners, teams: [9] })!.teams, undefined, 'bad tags are dropped, the team kept');
	t.end();
});

/**
 * Fork entry exactness: every record the fork entry answers must be
 * byte-identical to `run_compact` for a race prepared with that variant's own
 * skill set.
 *
 * Run: npm run test:globalsim-fork  (from the repo root, after the wasm pkg is
 * built). Uses only synthetic builds (a stats-only uma, the default mob
 * preset, one course), never a career file.
 */

(globalThis as any).CC_GLOBAL = true;

import test from 'tape';
import fs from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';

import { HorseState, SkillSet } from '../../../../components/HorseDefTypes';
import { GroundCondition, Weather, Season, Time, Grade } from '../../../../uma-skill-tools/RaceParameters';
import { parseMobPresets, buildMobField } from './mobs';
import { buildGlobalSimRequest } from './adapter';
import { mergeCanonicalField } from './compare';

const repoRoot = path.resolve(__dirname, '../../../../');
const pkgDir = path.join(repoRoot, 'globalsim-wasm', 'pkg');
const geomDir = path.join(repoRoot, 'vendor', 'GlobalSim', 'data', 'course_geometry');
const courseIds: string[] = Object.keys(require(path.join(repoRoot, 'vendor/GlobalSim/data/course_data.json')));
const mobPreset = parseMobPresets(require('./mob-presets.json')).presets['default'];
const mergedTable = require(path.join(repoRoot, 'globalsim/skills.json'));
const knownSkillIds = new Set<string>(Object.keys(mergedTable));

const COURSE = '10611';
const DISTANCE = 1600;
const GATE = 3;
const BASE_SEED = 20261115;

const BASE_SKILLS = ['100011', '100031', '200011'];
const ADDED = '200331';
const STATIC = '200431';

let instances = 0;
async function loadPkg(): Promise<any> {
	const dynImport = new Function('u', 'return import(u)') as (u: string) => Promise<any>;
	const mod = await dynImport(pathToFileURL(path.join(pkgDir, 'globalsim_wasm.js')).href + `?w=${instances++}`);
	await (mod.default ?? mod.init)(fs.readFileSync(path.join(pkgDir, 'globalsim_wasm_bg.wasm')));
	mod.set_skill_table(JSON.stringify(mergedTable));
	mod.register_geometry(Number(COURSE), fs.readFileSync(path.join(geomDir, `${COURSE}.json`), 'utf8'));
	return mod;
}

function horseWithSkills(ids: string[]): HorseState {
	return new HorseState({
		speed: 1000, stamina: 1100, power: 900, guts: 800, wisdom: 900,
		strategy: 'Senkou', distanceAptitude: 'A', surfaceAptitude: 'A', strategyAptitude: 'A', mood: 2,
	}).set('skills', SkillSet(ids));
}

/** The app's own request builder for one build at one fixed gate. */
function requestFor(ids: string[], gate: number, preset = mobPreset): any {
	const horse = horseWithSkills(ids);
	const { mobs, errors } = buildMobField(preset, 0, { fixedGate: gate });
	if (errors.length) throw new Error(errors.map(e => e.message).join(' | '));
	const ready = buildGlobalSimRequest({
		courseId: COURSE, groundCondition: GroundCondition.Good, weather: Weather.Sunny,
		season: Season.Autumn, time: Time.Midday, grade: Grade.G1, seed: 1,
		runners: [{ horse, gateIndex: gate, isPlayer: true }],
	}, { courseIds, knownSkillIds, skillData: null, paired: true });
	if (ready.ok !== true) throw new Error(JSON.stringify(ready.errors));
	const merged = mergeCanonicalField(ready.value.horses[0], gate, mobs);
	return { ...ready.value, horses: merged.horses, playerHorseIndex: merged.playerIndex };
}

/** Add the wave's ghosts where the candidate's wire list appends them. */
function withGhosts(request: any, ids: string[]): any {
	const player = request.playerHorseIndex;
	const order = request.horses[player].skills.length;
	return { ...request, ghostSkills: ids.map(id => ({ skillId: id, level: 1, order })) };
}

function compact(mod: any, request: any, seed: number, gate = -1): string {
	const race = new mod.PreparedRace(JSON.stringify(request));
	const json = race.run_compact(seed, '', -1, DISTANCE);
	if (gate >= 0) throw new Error('unused gate');
	const parsed = JSON.parse(json);
	if (parsed.error) throw new Error(String(parsed.error));
	race.free();
	return json;
}

test('fork entry answers the same records as plain compact runs', async t => {
	const mod = await loadPkg();
	const plans: Array<{ id: string; skills: string[] }> = [
		{ id: 'add', skills: [...BASE_SKILLS, ADDED] },
		{ id: 'static', skills: [...BASE_SKILLS, STATIC] },
		{ id: 'drop', skills: BASE_SKILLS.filter(id => id !== '100031') },
		{ id: 'multi', skills: [...BASE_SKILLS.filter(id => id !== '100031'), ADDED] },
		{ id: 'unchanged', skills: BASE_SKILLS },
	];
	const forkRequest = withGhosts(requestFor(BASE_SKILLS, GATE), [ADDED, STATIC]);
	const fork = new mod.PreparedRace(JSON.stringify(forkRequest));
	let forkedTotal = 0;
	let copiedTotal = 0;
	for (const seed of [BASE_SEED, BASE_SEED + 8]) {
		const reply = JSON.parse(fork.run_fork_compact(seed, -1, JSON.stringify(plans), '', -1, DISTANCE));
		t.equal(reply.forkFallback, undefined, `seed ${seed}: seed-level fallback is absent`);
		const incumbent = compact(mod, requestFor(BASE_SKILLS, GATE), seed);
		t.equal(reply.incumbent, incumbent, `seed ${seed}: incumbent record is a plain run's record`);
		for (const [index, plan] of plans.entries()) {
			const got = reply.variants[index];
			const expected = compact(mod, requestFor(plan.skills, GATE), seed);
			t.equal(got.record, expected, `seed ${seed}: ${plan.id} record matches a full run`);
		}
		const forked = reply.variants.filter((v: any) => !v.copied && !v.fallback);
		const copied = reply.variants.filter((v: any) => v.copied);
		const fellBack = reply.variants.filter((v: any) => v.fallback);
		forkedTotal += forked.length;
		copiedTotal += copied.length;
		t.ok(forked.every((v: any) => v.forkTick >= 1), 'fork ticks are at or after tick 1');
		t.ok(fellBack.some((v: any) => v.id === 'static'), 'a constructor-tick change falls back to a full race');
		t.ok(reply.races >= forked.length + 2, `races counts the incumbent and prefix passes (${reply.races})`);
	}
	t.ok(forkedTotal >= 2, `some variants fork (${forkedTotal} across seeds)`);
	t.ok(copiedTotal >= 2, `some variants copy (${copiedTotal} across seeds)`);
	fork.free();
	t.end();
});

test('fork entry stays exact in fields of 2, 5 and 18 racers', async t => {
	const mod = await loadPkg();
	const plan = { id: 'add', skills: [...BASE_SKILLS, ADDED] };
	for (const size of [2, 5, 18]) {
		const preset = { ...mobPreset, runners: Array.from({ length: size - 1 }, (_, i) => mobPreset.runners[i % 8]) };
		const fork = new mod.PreparedRace(JSON.stringify(withGhosts(requestFor(BASE_SKILLS, 0, preset), [ADDED])));
		for (const gate of [0, size - 1]) {
			const reply = JSON.parse(fork.run_fork_compact(BASE_SEED, gate, JSON.stringify([plan]), '', -1, DISTANCE));
			t.equal(reply.forkFallback, undefined, `${size} racers, gate ${gate}: no seed-level fallback`);
			t.equal(reply.incumbent, compact(mod, requestFor(BASE_SKILLS, gate, preset), BASE_SEED), `${size} racers, gate ${gate}: incumbent`);
			t.equal(reply.variants[0].record, compact(mod, requestFor(plan.skills, gate, preset), BASE_SEED), `${size} racers, gate ${gate}: added skill`);
		}
		fork.free();
	}
	t.end();
});

test('gated fork entry matches a request prepared for that gate', async t => {
	const mod = await loadPkg();
	const plan = { id: 'add', skills: [...BASE_SKILLS, ADDED] };
	const gateZero = withGhosts(requestFor(BASE_SKILLS, 0), [ADDED]);
	const fork = new mod.PreparedRace(JSON.stringify(gateZero));
	for (const seed of [BASE_SEED, BASE_SEED + 3]) {
		const reply = JSON.parse(fork.run_fork_compact(seed, GATE, JSON.stringify([plan]), '', -1, DISTANCE));
		t.equal(reply.forkFallback, undefined, `seed ${seed}: no seed-level fallback`);
		const expected = compact(mod, requestFor(plan.skills, GATE), seed);
		t.equal(reply.variants[0].record, expected, `seed ${seed}: gated record matches the gate-${GATE} full run`);
		const incumbent = compact(mod, requestFor(BASE_SKILLS, GATE), seed);
		t.equal(reply.incumbent, incumbent, `seed ${seed}: gated incumbent record matches the gate-${GATE} run`);
	}
	fork.free();
	t.end();
});




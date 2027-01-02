/**
 * Phase 3 mob-field tests: every race is exactly 9 runners; the tested uma's
 * gate is seed-derived and IDENTICAL within a compare pair (same seed, two
 * races); mobs fill the remaining gates in fixed order; fixed-gate mode works
 * and validates.
 *
 * Run via: npm run test:globalsim-mobs
 */
// (globalThis).CC_GLOBAL must exist before the imports below are required:
// HorseDefTypes' Record defaults read this esbuild-time constant (see
// adapter.test.ts's note — statements before imports keep source order in CJS).
(globalThis as any).CC_GLOBAL = true;

import test from 'tape';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { parseMobPresets, buildMobField, deriveGate, FIELD_SIZE } from './mobs';
import { buildCompareJobs } from './compare';
import { HorseState } from '../../../../components/HorseDefTypes';
import { GroundCondition, Weather, Season, Time } from '../../../../uma-skill-tools/RaceParameters';

const presetsFile = path.join(__dirname, 'mob-presets.json');
const raw = JSON.parse(fs.readFileSync(presetsFile, 'utf8'));

test('built-in field requests stay byte-identical to origin/master', (t) => {
	const repoRoot = path.resolve(__dirname, '../../../../');
	const mergedTable = JSON.parse(fs.readFileSync(path.join(repoRoot, 'globalsim/skills.json'), 'utf8'));
	const knownSkillIds = new Set<string>(Object.keys(mergedTable));
	const courseIds = Object.keys(JSON.parse(fs.readFileSync(path.join(repoRoot, 'umalator-global/course_data.json'), 'utf8')));
	const { presets } = parseMobPresets(raw);
	const horse = new HorseState({
		speed: 1000, stamina: 1000, power: 900, guts: 800, wisdom: 900,
		strategy: 'Senkou', distanceAptitude: 'A', surfaceAptitude: 'A', strategyAptitude: 'A', mood: 2,
	});
	const expected: Record<string, string> = {
		'bare-mob': '669ce43f089e5257e78350d2f478333fccafbf69bc33d21be7e61ac7aece7551',
		'bare-h2h': '0908142175527f07752c17ba38b2d48a3f5dbf038dfabba3a6aec1eeb01dec7b',
		'default-mob': '166e29ebc6e5d2c1ce2a0b7ada72eedb712220b484d597f54b530213eff7a1fa',
		'default-h2h': 'be477a4a96a36ddd85d8897e624d797cb99d0b85f30727fa7121fa215dc08d5b',
	};
	for (const field of ['bare', 'default']) {
		for (const layout of ['mob', 'h2h'] as const) {
			const { jobs, errors } = buildCompareJobs({
				uma1: horse, uma2: horse, courseId: '10504', distance: 2000,
				ground: GroundCondition.Good, weather: Weather.Sunny, season: Season.Spring, time: Time.Midday,
				knownSkillIds, courseIds, mobPreset: presets[field], fieldLayout: layout, fixedGate: 4,
				skillData: mergedTable, paired: false,
			}, [123456789], 'full');
			t.same(errors, [], `${field} ${layout}: no errors`);
			const bytes = JSON.stringify(jobs.map((job) => job.request));
			const hash = crypto.createHash('sha256').update(bytes).digest('hex');
			t.equal(hash, expected[`${field}-${layout}`], `${field} ${layout}: request bytes match origin/master`);
		}
	}
	t.end();
});

test('default preset parses cleanly', (t) => {
	const { presets, errors } = parseMobPresets(raw);
	t.same(errors, [], 'no parse errors');
	t.ok(presets['default'], 'default preset present');
	t.equal(presets['default'].runners.length, FIELD_SIZE - 1, '8 mob runners');
	const styles = presets['default'].runners.map((r: any) => r.strategy);
	for (const s of ['Nige', 'Senkou', 'Sasi', 'Oikomi']) {
		t.equal(styles.filter((x: string) => x === s).length, 2, `2 × ${s}`);
	}
	t.end();
});

test('preset validation rejects bad input', (t) => {
	const bad = JSON.parse(JSON.stringify(raw));
	bad.default.runners = bad.default.runners.slice(0, 7);
	t.ok(parseMobPresets(bad).errors.length > 0, 'wrong mob count rejected');
	const bad2 = JSON.parse(JSON.stringify(raw));
	bad2.default.runners[0].strategy = 'Sashi'; // engine alias, not canonical UI spelling
	t.ok(parseMobPresets(bad2).errors.length > 0, 'non-canonical strategy rejected');
	const bad3 = JSON.parse(JSON.stringify(raw));
	bad3.default.runners[2].speed = 2500;
	t.ok(parseMobPresets(bad3).errors.length > 0, 'out-of-range stat rejected');
	t.end();
});

test('field is 9 runners with unique gates', (t) => {
	const { presets } = parseMobPresets(raw);
	for (const seed of [0, 1, 12345, 2147483647, -2147483648]) {
		const { playerGate, mobs, errors } = buildMobField(presets['default'], seed);
		t.same(errors, [], `seed ${seed}: no errors`);
		t.equal(mobs.length, 8, `seed ${seed}: 8 mobs`);
		const gates = new Set([playerGate, ...mobs.map((m) => m.gateIndex)]);
		t.equal(gates.size, FIELD_SIZE, `seed ${seed}: 9 unique gates`);
		for (const g of gates) t.ok(g >= 0 && g < FIELD_SIZE, `seed ${seed}: gate ${g} in range`);
	}
	t.end();
});

test('same seed ⇒ same tested-uma gate in both races of a pair; field identical', (t) => {
	const { presets } = parseMobPresets(raw);
	for (const seed of [1000000, 1000001, 42]) {
		const raceA = buildMobField(presets['default'], seed);
		const raceB = buildMobField(presets['default'], seed);
		t.equal(raceA.playerGate, raceB.playerGate, `seed ${seed}: paired gate matches`);
		t.equal(JSON.stringify(raceA.mobs), JSON.stringify(raceB.mobs), `seed ${seed}: paired field matches`);
	}
	t.end();
});

test('gate draw spreads across seeds and is stable over repeats', (t) => {
	const seen = new Set<number>();
	for (let seed = 1000000; seed < 1000100; seed++) seen.add(deriveGate(seed));
	t.ok(seen.size === FIELD_SIZE, `100 consecutive seeds cover all ${FIELD_SIZE} gates (got ${seen.size})`);
	t.equal(deriveGate(1000000), deriveGate(1000000), 'repeat-stable');
	t.end();
});

test('a bigger or smaller field: every gate is drawn and filled once', (t) => {
	const { presets } = parseMobPresets(raw);
	for (const size of [2, 5, 18]) {
		const preset = { name: 't', runners: Array.from({ length: size - 1 }, (_, i) => presets['default'].runners[i % 8]) };
		const drawn = new Set<number>();
		let bad = 0;
		for (let seed = 1; seed <= 400; seed++) {
			const { playerGate, mobs, errors } = buildMobField(preset, seed);
			drawn.add(playerGate);
			const gates = [playerGate, ...mobs.map((m) => m.gateIndex)].sort((a, b) => a - b);
			if (errors.length || gates.join() !== Array.from({ length: size }, (_, g) => g).join()) bad++;
		}
		t.equal(bad, 0, `${size} racers: every gate held once`);
		t.equal(drawn.size, size, `${size} racers: you can start in any gate`);
		t.ok(buildMobField(preset, 0, { fixedGate: size }).errors.length, 'a gate past the field is refused');
	}
	t.end();
});

test('fixed-gate mode', (t) => {
	const { presets } = parseMobPresets(raw);
	const { playerGate, mobs, errors } = buildMobField(presets['default'], 123, { fixedGate: 4 });
	t.same(errors, [], 'fixed gate accepted');
	t.equal(playerGate, 4, 'tested uma sits on the fixed gate');
	t.ok(!mobs.some((m) => m.gateIndex === 4), 'no mob on the player gate');
	const bad = buildMobField(presets['default'], 123, { fixedGate: 9 });
	t.ok(bad.errors.length > 0, 'out-of-range fixed gate rejected');
	t.end();
});

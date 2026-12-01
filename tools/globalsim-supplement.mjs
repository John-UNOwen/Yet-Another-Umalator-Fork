// Builds globalsim/skills-supplement.json from docs/master.mdb.
//
//   node tools/globalsim-supplement.mjs [--mdb <path>] [--check]
//
// The supplement holds every skill that is live on Global, present in
// umalator-global/skill_data.json and missing from the engine's validated v70
// table. Each entry is written in the engine's own format, the one v70 uses
// (valueUsage, durationUsage, cooldown, levelModifiers, targetValue,
// additionalActivate), because the engine's loader reads only those keys: a
// skill copied in the app's format (scaling, durationScaling) would race with
// every special scaling dropped, no cooldown and no level table.
//
// The conversion is the one v70 itself follows. Run against the 730 v70 skills
// that are also in the mdb, it reproduces 728 exactly; the other two differ only
// in the hand-set raceInactive flag. Magnitudes stay raw, as v70 keeps them: the
// 1.2 scenario patch lives in skill_data.json only (tools/globalsim-coverage.mjs
// allows for it when it checks this file against skill_data.json).
//
// --check writes nothing and exits 1 when the committed file is out of date.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => JSON.parse(fs.readFileSync(path.join(root, p), 'utf8'));
const argValue = (flag) => {
	const i = process.argv.indexOf(flag);
	return i >= 0 ? process.argv[i + 1] : undefined;
};

const mdbPath = path.resolve(root, argValue('--mdb') ?? 'docs/master.mdb');
const outPath = path.join(root, 'globalsim/skills-supplement.json');

/** Level multipliers per effect type, from skill_level_value (stored ×10000). */
function levelTable(db) {
	const table = {};
	for (const r of db.prepare('SELECT ability_type, level, float_ability_value_coef FROM skill_level_value').all()) {
		(table[r.ability_type] ??= [])[r.level - 1] = Number((r.float_ability_value_coef / 10000).toFixed(6));
	}
	return table;
}

/** One skill_data row in the engine's format (the shape of vendor/GlobalSim/data/v70-skill-data.json). */
export function engineSkill(row, levels) {
	const alternatives = [];
	for (const i of [1, 2]) {
		const condition = row[`condition_${i}`];
		// An unused second alternative is written as '' or as '0'.
		if (!condition || (i > 1 && condition === '0')) continue;
		const effects = [];
		for (const j of [1, 2, 3]) {
			const type = row[`ability_type_${i}_${j}`];
			if (!type) continue;
			effects.push({
				type,
				target: row[`target_type_${i}_${j}`],
				targetValue: row[`target_value_${i}_${j}`],
				additionalActivate: row[`additional_activate_type_${i}_${j}`],
				valueUsage: row[`ability_value_usage_${i}_${j}`],
				modifier: row[`float_ability_value_${i}_${j}`],
				levelModifiers: levels[type] ?? [],
			});
		}
		alternatives.push({
			condition,
			precondition: row[`precondition_${i}`] ?? '',
			baseDuration: row[`float_ability_time_${i}`],
			durationUsage: row[`ability_time_usage_${i}`],
			cooldown: row[`float_cooldown_time_${i}`],
			effects,
		});
	}
	return {
		rarity: row.rarity,
		wisdomCheck: row.activate_lot,
		priority: 0,
		tags: row.tag_id ? String(row.tag_id).split('/').map(Number) : [],
		alternatives,
		isGeneralSkill: row.is_general_skill === 1,
	};
}

export function buildSupplement(db, skillData, v70) {
	const levels = levelTable(db);
	const rows = new Map(db.prepare('SELECT * FROM skill_data').all().map((r) => [String(r.id), r]));
	const out = {};
	for (const id of Object.keys(skillData).sort((a, b) => Number(a) - Number(b))) {
		if (id in v70 || !rows.has(id)) continue;
		out[id] = engineSkill(rows.get(id), levels);
	}
	return out;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	if (!fs.existsSync(mdbPath)) {
		console.error(`globalsim-supplement: ${mdbPath} not found`);
		process.exit(1);
	}
	const db = new DatabaseSync(mdbPath, { readOnly: true });
	const supplement = buildSupplement(db, read('umalator-global/skill_data.json'), read('vendor/GlobalSim/data/v70-skill-data.json'));
	db.close();
	const text = JSON.stringify(supplement, null, 1) + '\n';
	const current = fs.existsSync(outPath) ? fs.readFileSync(outPath, 'utf8').replace(/\r\n/g, '\n') : '';
	if (process.argv.includes('--check')) {
		if (current === text) console.log(`globalsim-supplement: up to date (${Object.keys(supplement).length} skills)`);
		else {
			console.error('globalsim-supplement: globalsim/skills-supplement.json is out of date: run `npm run globalsim:supplement`');
			process.exitCode = 1;
		}
	} else if (current === text) {
		console.log(`globalsim-supplement: no changes (${Object.keys(supplement).length} skills)`);
	} else {
		fs.writeFileSync(outPath, text);
		console.log(`globalsim-supplement: wrote ${Object.keys(supplement).length} skills`);
	}
}

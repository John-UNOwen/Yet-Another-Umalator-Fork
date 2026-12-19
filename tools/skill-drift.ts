/**
 * Which Global-live skills in umalator-global/skill_data.json no longer match
 * docs/master.mdb, and which skills an uma can have on Global (learnable
 * ones, uniques and their inherited copies, awakening and evolved skills) are
 * missing from it altogether.
 *
 * skill_data.json is a JP superset: the skills live on Global plus the ones
 * fast-forwarded from JP. Only the live ones (ids present in the mdb) are
 * compared. A drift report is the cue to merge: --fix rewrites each drifted
 * skill's rarity and alternatives from the mdb (the 1.2 patch applied), keeps its
 * other fields (tags, wisdomCheck) and leaves every JP-only entry alone. It also
 * adds each missing skill, built from its mdb row (tags from tag_id,
 * wisdomCheck from activate_lot, which agree on every live skill).
 *
 * Reads the mdb with node:sqlite (Node 22.5 or later), so the sqlite3 CLI is
 * not needed.
 *
 *   npx ts-node --transpile-only tools/skill-drift.ts [--fix] [path/to/master.mdb]
 *
 * Exit code 0 with no drift (or after --fix), 1 with drift or a missing skill, 2 when the
 * mdb cannot be read.
 */

import * as fs from 'fs';
import * as path from 'path';

const REPO = path.resolve(__dirname, '..');
export const GLOBAL_MASTER_MDB = path.join(REPO, 'docs', 'master.mdb');
const SKILL_DATA = path.join(REPO, 'umalator-global', 'skill_data.json');

/**
 * make_skill_data.pl patch_modifier(): these scenario skills are stored at 1.2×
 * the mdb value on purpose, so the comparison applies the same factor.
 */
const SCENARIO_X1_2 = new Set([
	210011, 210012, 210021, 210022, 210031, 210032, 210041, 210042, 210051, 210052,
	210061, 210062, 210071, 210072, 210081, 210082,
	210261, 210262, 210271, 210272, 210281, 210282, 210291,
]);

/** node:sqlite's DatabaseSync, loaded lazily so a missing module only disables the check. */
export function openMasterMdb(file: string = GLOBAL_MASTER_MDB): any | null {
	if (!fs.existsSync(file)) return null;
	// A plain require keeps ts-node from needing node:sqlite type definitions.
	const { DatabaseSync } = require('node:sqlite');
	return new DatabaseSync(file, { readOnly: true });
}

/** Every id in one mdb table, as numbers. */
export function mdbIds(db: any, table: 'skill_data' | 'chara_data' | 'card_data'): Set<number> {
	return new Set((db.prepare(`SELECT id FROM ${table}`).all() as { id: number }[]).map(r => Number(r.id)));
}

interface Effect { modifier: number; scaling: number; target: number; type: number }
interface Alternative { baseDuration: number; condition: string; durationScaling: number; effects: Effect[]; precondition: string }

/** Drops float noise such as 3500 * 1.2 = 4200.000000000001. */
const tidy = (x: number) => Math.round(x * 1e6) / 1e6;

/** The alternatives make_skill_data.pl would emit for one mdb row (the fields compared). */
function alternativesFromRow(row: any): Alternative[] {
	const id = Number(row.id);
	const alts: Alternative[] = [];
	for (const k of [1, 2]) {
		const condition = String(row[`condition_${k}`] ?? '');
		if (k === 2 && (condition === '' || condition === '0')) continue;
		const effects: Effect[] = [];
		for (const e of [1, 2, 3]) {
			const type = Number(row[`ability_type_${k}_${e}`]);
			if (e > 1 && type === 0) continue;
			const raw = Number(row[`float_ability_value_${k}_${e}`]);
			// Keys in the file's own (alphabetical) order, so a rewrite diffs cleanly.
			effects.push({
				modifier: tidy(SCENARIO_X1_2.has(id) ? raw * 1.2 : raw),
				scaling: Number(row[`ability_value_usage_${k}_${e}`]),
				target: Number(row[`target_type_${k}_${e}`]),
				type,
			});
		}
		alts.push({
			baseDuration: Number(row[`float_ability_time_${k}`]),
			condition,
			durationScaling: Number(row[`ability_time_usage_${k}`]),
			effects,
			precondition: String(row[`precondition_${k}`] ?? ''),
		});
	}
	return alts;
}

const close = (a: number, b: number) => Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(a), Math.abs(b));

/** The fields of one skill that differ, empty when it matches. */
function diffSkill(json: any, mdb: Alternative[], rarity: number): string[] {
	const alts: any[] = json?.alternatives ?? [];
	if (alts.length !== mdb.length) return [`alternatives (${alts.length} vs ${mdb.length} in master.mdb)`];
	const out: string[] = [];
	if (Number(json.rarity) !== rarity) out.push('rarity');
	mdb.forEach((m, i) => {
		const j = alts[i];
		const at = mdb.length > 1 ? ` #${i + 1}` : '';
		if ((j.precondition ?? '') !== m.precondition) out.push(`precondition${at}`);
		if ((j.condition ?? '') !== m.condition) out.push(`condition${at}`);
		if (!close(Number(j.baseDuration), m.baseDuration)) out.push(`baseDuration${at}`);
		if (Number(j.durationScaling ?? 1) !== m.durationScaling) out.push(`durationScaling${at}`);
		const je: any[] = j.effects ?? [];
		if (je.length !== m.effects.length
			|| m.effects.some((e, n) => Number(je[n].type) !== e.type || Number(je[n].target) !== e.target
				|| Number(je[n].scaling) !== e.scaling || !close(Number(je[n].modifier), e.modifier))) {
			out.push(`effects${at}`);
		}
	});
	return out;
}

export interface DriftReport {
	/** Live skills compared: ids in both skill_data.json and the mdb. */
	checked: number;
	drifted: { id: string; fields: string[]; rarity: number; alternatives: Alternative[] }[];
	/** Skills an uma can have on Global that the file lacks. */
	missing: { id: string; entry: Record<string, unknown> }[];
}

/** A new skill_data.json entry from its mdb row, keys in the file's order. */
function entryFromRow(row: any): Record<string, unknown> {
	const tags = String(row.tag_id ?? '').split('/').filter(Boolean).map(Number);
	return {
		alternatives: alternativesFromRow(row),
		rarity: Number(row.rarity),
		...(tags.length ? { tags } : {}),
		wisdomCheck: Number(row.activate_lot) ? 1 : 0,
	};
}

/**
 * Whether an uma can have this skill on Global. disable_singlemode = 0 alone
 * misses a new outfit's own skills: the mdb sets it to 1 on uniques (rarity 3 to
 * 5), evolved skills (6), gold awakening skills and inherited uniques (9xxxxx).
 */
function obtainable(row: any, awakening: Set<number>): boolean {
	const id = Number(row.id);
	return Number(row.disable_singlemode) === 0
		|| Number(row.rarity) >= 3
		|| (id >= 900000 && id < 1000000)
		|| awakening.has(id);
}

/** Compare the live skills of `skillData` against the mdb's skill_data table. */
export function liveSkillDrift(db: any, skillData: Record<string, any>): DriftReport {
	const rows = db.prepare('SELECT * FROM skill_data').all() as any[];
	const awakening = new Set<number>((db.prepare(
		'SELECT a.skill_id AS id FROM available_skill_set a JOIN card_data c ON c.available_skill_set_id = a.available_skill_set_id',
	).all() as { id: number }[]).map(r => Number(r.id)));
	const drifted: DriftReport['drifted'] = [];
	const missing: DriftReport['missing'] = [];
	let checked = 0;
	for (const row of rows) {
		const id = String(row.id);
		if (!skillData[id]) {
			if (obtainable(row, awakening)) missing.push({ id, entry: entryFromRow(row) });
			continue;
		}
		checked++;
		const alternatives = alternativesFromRow(row);
		const rarity = Number(row.rarity);
		const fields = diffSkill(skillData[id], alternatives, rarity);
		if (fields.length) drifted.push({ id, fields, rarity, alternatives });
	}
	drifted.sort((a, b) => Number(a.id) - Number(b.id));
	missing.sort((a, b) => Number(a.id) - Number(b.id));
	return { checked, drifted, missing };
}

/**
 * Rewrite every drifted skill of `skillData` in place from the mdb. Its other
 * fields (tags, wisdomCheck) are kept, and the top-level keys stay in order.
 */
export function applyDrift(skillData: Record<string, any>, report: DriftReport): void {
	for (const d of report.drifted) {
		const old: any[] = skillData[d.id].alternatives ?? [];
		// The file writes the default durationScaling of 1 on some skills and leaves it out on
		// others: keep whichever the skill had, so the rewrite only touches what changed.
		const alternatives = d.alternatives.map((a, i) => {
			if (a.durationScaling !== 1 || (old[i] && 'durationScaling' in old[i])) return a;
			const { durationScaling, ...rest } = a;
			return rest;
		});
		skillData[d.id] = { ...skillData[d.id], alternatives, rarity: d.rarity };
	}
	// Integer-like keys keep numeric order, so a new skill lands in its place.
	for (const m of report.missing ?? []) skillData[m.id] = m.entry;
}

/**
 * skill_data.json's own format: tab indent and a trailing newline. The repo stores LF and a
 * Windows checkout may hold CRLF, so `eol` is whatever the file being replaced used.
 */
export function serializeSkillData(skillData: Record<string, any>, eol: '\n' | '\r\n' = '\n'): string {
	return JSON.stringify(skillData, null, '\t').replace(/\n/g, eol) + eol;
}

/** The line ending a text uses. */
export const eolOf = (text: string): '\n' | '\r\n' => (text.includes('\r\n') ? '\r\n' : '\n');

/** The report text, shared by this CLI and fast-forward-global.ts. */
export function formatDrift(report: DriftReport): string[] {
	const missing = report.missing ?? [];
	const out: string[] = report.drifted.length
		? [
			`⚠️ [STALE DATA] ${report.drifted.length} Global-live skill(s) no longer match master.mdb`,
			`  (of ${report.checked} live skills checked; run with --fix to merge them from master.mdb)`,
			...report.drifted.map(d => `  ${d.id}: ${d.fields.join(', ')}`),
		]
		: [`  ${report.checked} Global-live skill(s) match master.mdb`];
	if (missing.length) {
		out.push(
			`⚠️ [MISSING] ${missing.length} skill(s) an uma can have on Global are not in skill_data.json`,
			`  (run with --fix to add them from master.mdb): ${missing.map(m => m.id).join(', ')}`,
		);
	}
	return out;
}

if (require.main === module) {
	const args = process.argv.slice(2);
	const fix = args.includes('--fix');
	const fileArg = args.find(a => a !== '--fix');
	const file = fileArg ? path.resolve(fileArg) : GLOBAL_MASTER_MDB;
	let db: any;
	try {
		db = openMasterMdb(file);
	} catch (e: any) {
		console.error(`Could not open ${file}: ${e.message}`);
		process.exit(2);
	}
	if (!db) {
		console.error(`${file} not found. Pull it with tools/pull-master-mdb.sh.`);
		process.exit(2);
	}
	const skillDataText = fs.readFileSync(SKILL_DATA, 'utf8');
	const skillData = JSON.parse(skillDataText);
	const report = liveSkillDrift(db, skillData);
	db.close();
	for (const line of formatDrift(report)) console.log(line);
	if (fix && (report.drifted.length || report.missing.length)) {
		applyDrift(skillData, report);
		fs.writeFileSync(SKILL_DATA, serializeSkillData(skillData, eolOf(skillDataText)));
		console.log(`  merged ${report.drifted.length} and added ${report.missing.length} skill(s) in skill_data.json`);
		process.exit(0);
	}
	process.exit(report.drifted.length || report.missing.length ? 1 : 0);
}

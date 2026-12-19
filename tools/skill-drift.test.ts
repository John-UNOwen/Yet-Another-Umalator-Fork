/**
 * The drift check against docs/master.mdb: the shipped data matches, and planted
 * drift on live skills is reported while JP-only entries are never compared,
 * an obtainable live skill missing from the file is reported, and --fix's merge
 * restores the shipped entries byte for byte.
 * Skips when docs/master.mdb is absent.
 *
 * Run via: npm run test:skill-drift
 */
import test from 'tape';
import * as fs from 'fs';
import * as path from 'path';
import { applyDrift, eolOf, formatDrift, liveSkillDrift, mdbIds, openMasterMdb, serializeSkillData } from './skill-drift';

const skillDataText = fs.readFileSync(path.join(__dirname, '..', 'umalator-global', 'skill_data.json'), 'utf8');
const skillData = JSON.parse(skillDataText);

test('skill_data.json live skills against master.mdb', t => {
	const db = openMasterMdb();
	if (!db) {
		t.skip('docs/master.mdb missing: pull it with tools/pull-master-mdb.sh');
		t.end();
		return;
	}
	try {
		const live = mdbIds(db, 'skill_data');
		const clean = liveSkillDrift(db, skillData);
		t.ok(clean.checked > 600, `${clean.checked} live skills compared`);
		t.equal(clean.checked, Object.keys(skillData).filter(id => live.has(Number(id))).length, 'every live id in skill_data.json is compared');
		t.deepEqual(clean.drifted, [], 'the shipped skill_data.json matches master.mdb');
		t.deepEqual(clean.missing.map(m => m.id), [], 'every skill an uma can have on Global is in skill_data.json');

		// Plant the 2026-07-30 drift: 100051 back on its JP condition, a scenario
		// skill without its 1.2 patch, and a JP-only entry nobody can check.
		const planted = JSON.parse(JSON.stringify(skillData));
		planted['100051'].alternatives[0].condition = 'is_finalcorner==1&corner==0&order_rate<=30&behind_near_lane_time_set1>=1';
		const scenario = '210011';
		planted[scenario].alternatives[0].effects[0].modifier /= 1.2;
		const jpOnly = Object.keys(planted).find(id => !live.has(Number(id)))!;
		planted[jpOnly].alternatives[0].condition = 'always==1';
		// A dropped scaling and duration scaling, and a wrong rarity, on one live skill.
		const scaled = Object.keys(skillData).find(id => live.has(Number(id)) && skillData[id].alternatives[0].durationScaling > 1)!;
		planted[scaled].alternatives[0].effects[0].scaling = 99;
		delete planted[scaled].alternatives[0].durationScaling;
		planted[scaled].rarity = 9;
		// A learnable live skill dropped from the file (Sun's Blessing was missing until 2026-12-01).
		delete planted['210262'];
		// An outfit's own skills, which the mdb marks disable_singlemode = 1: the gold awakening
		// skill, the unique, its inherited copy and an evolved skill.
		const own = ['100851', '202541', '900851', '108501111'];
		for (const id of own) delete planted[id];

		const dirty = liveSkillDrift(db, planted);
		t.deepEqual(dirty.drifted.map(d => ({ id: d.id, fields: d.fields })), [
			{ id: '100051', fields: ['condition'] },
			{ id: scenario, fields: ['effects'] },
			{ id: scaled, fields: ['rarity', 'durationScaling', 'effects'] },
		].sort((a, b) => Number(a.id) - Number(b.id)), 'planted drift on live skills is reported, the JP-only edit is not');
		const text = formatDrift(dirty);
		t.equal(text[0], '⚠️ [STALE DATA] 3 Global-live skill(s) no longer match master.mdb', 'report headline');
		t.ok(text.some(l => l.includes('100051: condition')), 'report names the id and field');
		t.deepEqual(dirty.missing.map(m => m.id), ['210262', ...own].sort((a, b) => Number(a) - Number(b)), 'the dropped skills are reported missing');
		t.ok(text.some(l => l.startsWith('⚠️ [MISSING] 5 skill(s)')), 'and named in the report');

		applyDrift(planted, dirty);
		t.deepEqual(liveSkillDrift(db, planted).drifted, [], 'the merge leaves no drift');
		t.deepEqual(liveSkillDrift(db, planted).missing, [], 'and adds the missing skills back');
		t.equal(planted[jpOnly].alternatives[0].condition, 'always==1', 'the merge leaves JP-only entries alone');
		planted[jpOnly] = skillData[jpOnly];
		// Both were imported from JP data, whose entries omit the fields a rebuilt one writes.
		for (const id of ['100851', '108501111']) planted[id] = skillData[id];
		t.ok(serializeSkillData(planted, eolOf(skillDataText)) === skillDataText, 'the merged file is byte-identical to the shipped one');
	} finally {
		db.close();
	}
	t.end();
});

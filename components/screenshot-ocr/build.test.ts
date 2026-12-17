import test from 'tape';
import { defaultStrategy, umaFromRead, skillKey } from './build';
import type { Strategy } from './build';
import type { Grade } from './aptitudes';
import { mergeReads } from './merge';
import type { Read, SkillRead } from './merge';

const skill = (id: string | null, ids: string[], name = 'Head On'): SkillRead => ({
	text: name,
	name,
	match: { id, ids, name, score: 0.95, margin: 0.2, trims: 0 },
	level: null,
});

const read = (over: Partial<Read> = {}): Read => ({
	stats: { Speed: 1321, Stamina: 473, Power: 1208, Guts: 445, Wit: 1230 },
	aptitudes: { turf: 'A', dirt: 'G', short: 'A', mile: 'B', medium: 'A', long: 'B', nige: 'A', senkou: 'S', sashi: 'B', oikomi: 'C' },
	skills: [skill('200111', ['200111']), skill(null, ['100061', '900061'], 'Triumphant Pulse')],
	name: 'Taiki Shuttle',
	epithet: '[Bubblegum]',
	uniqueLevel: 4,
	...over,
});

test('the reading stands when nothing is edited', (t) => {
	const draft = umaFromRead(mergeReads([read()]));
	t.equal(draft.speed, 1321);
	t.equal(draft.wisdom, 1230);
	t.equal(draft.uniqueLv, 4);
	t.deepEqual(draft.skills, ['200111', '100061']);
	t.end();
});

test('distance and surface each take the best of their cells', (t) => {
	const draft = umaFromRead(mergeReads([read({ aptitudes: { turf: 'B', short: 'B', mile: 'A', medium: 'G', long: 'C' } })]));
	t.equal(draft.distanceAptitude, 'A');
	t.equal(draft.surfaceAptitude, 'B');
	t.end();
});

test('a dirt horse keeps its dirt grade on the surface the panel shows', (t) => {
	const dirt = umaFromRead(mergeReads([read({ aptitudes: { turf: 'F', dirt: 'A' } })]));
	t.equal(dirt.surfaceAptitude, 'A', 'the panel keeps one grade, and the better of the two is the one the horse is built for');
	const turf = umaFromRead(mergeReads([read({ aptitudes: { turf: 'A', dirt: 'G' } })]));
	t.equal(turf.surfaceAptitude, 'A');
	t.end();
});

test('a surface the user set stands over the reading', (t) => {
	const merged = mergeReads([read({ aptitudes: { turf: 'F', dirt: 'A' } })]);
	const draft = umaFromRead(merged, { aptitudes: { turf: 'C', dirt: 'C' } });
	t.equal(draft.surfaceAptitude, 'C');
	t.end();
});

test('the default running style follows the read aptitudes', (t) => {
	const cases: [string, NonNullable<Read['aptitudes']>, Strategy, Grade][] = [
		['G G A A', { nige: 'G', senkou: 'G', sashi: 'A', oikomi: 'A' }, 'Sasi', 'A'],
		['A A', { nige: 'A', senkou: 'A', sashi: 'G', oikomi: 'G' }, 'Nige', 'A'],
		['no A, best B', { nige: 'G', senkou: 'C', sashi: 'B', oikomi: 'D' }, 'Sasi', 'B'],
		['no A, B tie', { nige: 'C', senkou: 'B', sashi: 'B', oikomi: 'G' }, 'Senkou', 'B'],
		['only Sasi read', { sashi: 'C' }, 'Sasi', 'C'],
		['nothing read', {}, 'Senkou', 'A'],
	];
	for (const [label, aptitudes, strategy, aptitude] of cases) {
		const merged = mergeReads([read({ aptitudes })]);
		t.equal(defaultStrategy(merged), strategy, `${label}: default strategy`);
		const draft = umaFromRead(merged);
		t.equal(draft.strategy, strategy, `${label}: built strategy`);
		t.equal(draft.strategyAptitude, aptitude, `${label}: style aptitude`);
	}
	t.end();
});

test('a style the user picked wins over the aptitude default', (t) => {
	const merged = mergeReads([read({ aptitudes: { nige: 'G', senkou: 'G', sashi: 'A', oikomi: 'C' } })]);
	t.equal(umaFromRead(merged).strategy, 'Sasi');
	const picked = umaFromRead(merged, { strategy: 'Oikomi' });
	t.equal(picked.strategy, 'Oikomi');
	t.equal(picked.strategyAptitude, 'C');
	t.end();
});

test('the style aptitude follows the strategy the user picked', (t) => {
	const merged = mergeReads([read()]);
	t.equal(umaFromRead(merged).strategy, 'Nige');
	t.equal(umaFromRead(merged).strategyAptitude, 'A');
	t.equal(umaFromRead(merged, { strategy: 'Oikomi' }).strategyAptitude, 'C');
	t.equal(umaFromRead(merged, { strategy: 'Oonige' as never }).strategy, 'Nige');
	t.end();
});

test('a screen that showed nothing falls back to the panel defaults', (t) => {
	const draft = umaFromRead(mergeReads([read({ stats: {}, aptitudes: {}, uniqueLevel: undefined })]));
	t.deepEqual([draft.speed, draft.stamina, draft.power, draft.guts, draft.wisdom], [1500, 1000, 1200, 600, 1200]);
	t.equal(draft.distanceAptitude, 'A');
	t.equal(draft.surfaceAptitude, 'A');
	t.equal(draft.uniqueLv, 1);
	t.equal(draft.starCount, 3);
	t.end();
});

test('an edit wins over the reading', (t) => {
	const draft = umaFromRead(mergeReads([read()]), { stats: { Speed: 1500 }, aptitudes: { nige: 'B' }, outfitId: '110101', starCount: 5 });
	t.equal(draft.speed, 1500);
	t.equal(draft.stamina, 473);
	t.equal(draft.strategy, 'Nige', 'the default style comes from the read, so a style-aptitude edit leaves it in place');
	t.equal(draft.strategyAptitude, 'B');
	t.equal(draft.outfitId, '110101');
	t.equal(draft.starCount, 5);
	t.end();
});

test('an unresolved row takes its first candidate until the user picks', (t) => {
	const merged = mergeReads([read()]);
	const unresolved = merged.skills[1];
	const key = skillKey(unresolved);
	t.deepEqual(unresolved.match.ids, ['100061', '900061']);
	t.equal(umaFromRead(merged).skills[1], '100061');
	t.equal(umaFromRead(merged, { skills: { [key]: { pick: '900061' } } }).skills[1], '900061');
	t.deepEqual(umaFromRead(merged, { skills: { [key]: { off: true } } }).skills, ['200111']);
	t.end();
});

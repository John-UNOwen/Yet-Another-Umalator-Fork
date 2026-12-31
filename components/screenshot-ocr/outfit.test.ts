/**
 * Outfit matching tests. The thresholds are measured against umas.json, and every real outfit title is
 * tried with one wrong character, one deleted character and a closing bracket read as `l`.
 *
 * Run via: npm run test:ocr
 */
import test from 'tape';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { similarity } from './matcher';
import {
	MIN_GLOBAL_TITLE_LEAD,
	MIN_GLOBAL_TITLE_SCORE,
	MIN_TITLE_LEAD,
	MIN_TITLE_SCORE,
	normalizeOutfitText,
	resolveOutfit,
} from './outfit';
import type { UmasData } from './outfit';

const umas = JSON.parse(readFileSync(join(__dirname, '..', '..', 'umalator-global', 'umas.json'), 'utf8')) as UmasData;

interface RawOutfit {
	charId: string;
	character: string;
	outfitId: string;
	title: string;
}

const rawOutfits: RawOutfit[] = [];
for (const [charId, entry] of Object.entries(umas)) {
	const character = entry.name?.[1] ?? entry.name?.[0] ?? charId;
	for (const [outfitId, raw] of Object.entries(entry.outfits ?? {})) {
		const title = typeof raw === 'string' ? raw : raw.epithet ?? '';
		rawOutfits.push({ charId, character, outfitId, title });
	}
}

const SUBSTITUTES = 'abcdefghijklmnopqrstuvwxyz0123456789';

test('normalization drops symbols but keeps any script and never becomes empty for a real title', (t) => {
	t.equal(normalizeOutfitText('[Bubblegum☆Memories]'), 'bubblegummemories');
	t.equal(normalizeOutfitText('[Bubblegum*Memories]'), 'bubblegummemories', 'a star misread as a symbol still matches');
	t.equal(normalizeOutfitText("[Crane's Ambition]"), normalizeOutfitText('[Crane’s Ambition]'), 'straight and curly apostrophes join');
	t.equal(normalizeOutfitText('[Succès Étoilé]'), 'succesetoile', 'Latin accents fold to their letters');
	t.equal(normalizeOutfitText('[Staright Beatl'), 'starightbeatl', 'the closing bracket read as l stays a letter');
	t.equal(normalizeOutfitText('[ウマ娘☆物語]'), 'ウマ娘物語', 'a Japanese-only title is not emptied');
	t.equal(normalizeOutfitText('[☆★\' -]'), '', 'symbols and punctuation alone leave nothing');
	t.end();
});

test('the reported misreads resolve to the right outfit', (t) => {
	const cases: [string, string, string][] = [
		['[Bubblegum*Memories]', 'Taiki Shuttle', '101002'],
		["[Crane's Ambitfon]", 'Kitasan Black', '106802'],
		["[Crane's Ambitionl", 'Kitasan Black', '106802'],
		['[Staright Beat]', 'Oguri Cap', '100601'],
		['[Staright Beatl', 'Oguri Cap', '100601'],
		['[Bubblegum☆Memories]', 'Tafiki Shuttle', '101002'],
		['[Starlight Beat]', 'OguriCap', '100601'],
	];
	for (const [title, name, expected] of cases) {
		const match = resolveOutfit(title, name, umas);
		t.equal(match.outfitId, expected, `${title} / ${name}`);
		t.ok(match.outfitRecognised, `${title} / ${name} recognises the outfit itself`);
	}
	t.end();
});

test('an exact normalized title wins over a mismatched name', (t) => {
	const match = resolveOutfit('[Bubblegum☆Memories]', 'Kitasan Black', umas);
	t.equal(match.outfitId, '101002');
	t.equal(match.character, 'Taiki Shuttle');
	t.equal(match.title, '[Bubblegum☆Memories]');
	t.ok(match.outfitRecognised);
	t.end();
});

test('only the character is recognised when its title is unreadable', (t) => {
	const taiki = resolveOutfit('[Nothing Here]', 'Taiki Shuttle', umas);
	t.deepEqual({ id: taiki.outfitId, recognised: taiki.outfitRecognised }, { id: '101001', recognised: false }, 'the first outfit stays the fallback, marked unread');
	t.equal(taiki.character, 'Taiki Shuttle');
	t.equal(taiki.outfits.length, 2, 'the review gets both outfits to offer');
	const kitasan = resolveOutfit('[Nothing Here]', 'Kitasan Black', umas);
	t.deepEqual({ id: kitasan.outfitId, recognised: kitasan.outfitRecognised }, { id: '106801', recognised: false });
	const suzuka = resolveOutfit('[Nothing Here]', 'Silence Suzuka', umas);
	t.deepEqual({ id: suzuka.outfitId, recognised: suzuka.outfitRecognised }, { id: '100201', recognised: true }, 'a character with one outfit needs no title');
	const none = resolveOutfit('[Nothing Here]', 'Unknown Person', umas);
	t.equal(none.outfitId, '', 'when neither name nor title matches there is no outfit');
	t.equal(none.outfitRecognised, false);
	t.deepEqual(none.outfits, []);
	t.end();
});

test('an empty normalized title never matches anything', (t) => {
	t.equal(normalizeOutfitText(''), '');
	t.equal(resolveOutfit('', '', umas).outfitId, '', 'nothing in, nothing out');
	t.equal(resolveOutfit('[***]', '', umas).outfitId, '', 'punctuation alone is not a title');
	const taiki = resolveOutfit('', 'Taiki Shuttle', umas);
	t.equal(taiki.outfitId, '101001');
	t.equal(taiki.outfitRecognised, false, 'the empty title fell back to the character, it did not match the first outfit');
	const jp: UmasData = {
		'9001': { name: ['', 'Test Uma'], outfits: { '900101': '[静かな夜]', '900102': '[ウマ娘☆物語]' } },
	};
	t.equal(resolveOutfit('[ウマ娘*物語]', 'Test Uma', jp).outfitId, '900102', 'a Japanese title matches through a symbol');
	t.equal(resolveOutfit('[静かな夜ん]', 'Test Uma', jp).outfitId, '900101', 'a Japanese typo still matches by similarity');
	t.end();
});

test('a title being typed still matches partial text', (t) => {
	t.equal(resolveOutfit('[Bubblegum', 'Taiki Shuttle', umas, { partial: true }).outfitId, '101002');
	t.equal(resolveOutfit('Bubblegum', 'Taiki Shuttle', umas, { partial: true }).outfitId, '101002');
	const strict = resolveOutfit('[Bubblegum', 'Taiki Shuttle', umas);
	t.equal(strict.outfitId, '101001', 'without the typing flag a fragment is only a character fallback');
	t.equal(strict.outfitRecognised, false);
	const nonsense = resolveOutfit('[zzzzzzzz]', 'Taiki Shuttle', umas, { partial: true });
	t.equal(nonsense.outfitId, '101001');
	t.equal(nonsense.outfitRecognised, false);
	t.end();
});

test('umas.json titles separate inside and across outfits by the chosen thresholds', (t) => {
	let maxSameCharacter = 0;
	let maxCrossCharacter = 0;
	for (let i = 0; i < rawOutfits.length; i++) {
		const a = normalizeOutfitText(rawOutfits[i].title);
		if (!a) continue;
		for (let j = i + 1; j < rawOutfits.length; j++) {
			const b = normalizeOutfitText(rawOutfits[j].title);
			if (!b) continue;
			const score = similarity(a, b);
			if (rawOutfits[i].charId === rawOutfits[j].charId) maxSameCharacter = Math.max(maxSameCharacter, score);
			else maxCrossCharacter = Math.max(maxCrossCharacter, score);
		}
	}
	t.ok(maxSameCharacter < MIN_TITLE_SCORE, `same character titles top out at ${maxSameCharacter.toFixed(3)}, below ${MIN_TITLE_SCORE}`);
	t.ok(maxCrossCharacter < MIN_GLOBAL_TITLE_SCORE, `other outfits top out at ${maxCrossCharacter.toFixed(3)}, below ${MIN_GLOBAL_TITLE_SCORE}`);
	t.ok(MIN_GLOBAL_TITLE_SCORE > MIN_TITLE_SCORE, 'the global threshold is the stricter one');
	t.ok(MIN_TITLE_LEAD > 0 && MIN_GLOBAL_TITLE_LEAD > 0, 'a clear lead is required on both paths');
	t.ok(rawOutfits.length > 100, `${rawOutfits.length} outfits are covered`);
	t.end();
});

test('every title survives one wrong character, one missing character and a lost closing bracket', (t) => {
	let variants = 0;
	let wrong = 0;
	let minSelf = 1;
	let firstFailure = '';
	const check = (variant: string, outfit: RawOutfit) => {
		variants++;
		const self = similarity(normalizeOutfitText(variant), normalizeOutfitText(outfit.title));
		if (self < minSelf) minSelf = self;
		const match = resolveOutfit(variant, outfit.character, umas);
		if (match.outfitId !== outfit.outfitId || !match.outfitRecognised) {
			wrong++;
			if (!firstFailure) firstFailure = `${outfit.title} -> ${variant} gave ${match.outfitId} ${match.outfitRecognised}`;
		}
	};
	for (const outfit of rawOutfits) {
		const title = outfit.title;
		if (!title) continue;
		for (let i = 0; i < title.length; i++) {
			check(title.slice(0, i) + title.slice(i + 1), outfit);
			for (const ch of SUBSTITUTES) {
				if (ch === title[i].toLowerCase()) continue;
				check(title.slice(0, i) + ch + title.slice(i + 1), outfit);
			}
		}
		const lostBracket = title.endsWith(']') ? title.slice(0, -1) + 'l' : title + 'l';
		check(lostBracket, outfit);
	}
	t.equal(wrong, 0, `${variants} variants all resolved to the right outfit${firstFailure ? ` (first: ${firstFailure})` : ''}`);
	t.ok(minSelf >= 0.8 - 1e-9, `the worst one-error title still scores ${minSelf.toFixed(3)}, above ${MIN_TITLE_SCORE}`);
	t.end();
});

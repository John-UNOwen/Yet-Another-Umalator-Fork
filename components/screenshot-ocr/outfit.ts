// Resolves the bracket title and trained name on a details dialog to one outfit. OCR misreads a letter
// in the title or a bracket, and the name is what separates a character's outfits when it cannot.

import { similarity } from './matcher';

export interface UmasData {
	readonly [characterId: string]: {
		readonly name?: readonly string[];
		readonly outfits?: Readonly<Record<string, string | { readonly epithet?: string }>>;
	};
}

export interface OutfitChoice {
	id: string;
	title: string;
}

export interface OutfitMatch {
	outfitId: string;
	/** True when the title picked the outfit, or the character has just one outfit. */
	outfitRecognised: boolean;
	/** English character name when it was recognised. */
	character: string | null;
	/** The chosen outfit's title when there is one. */
	title: string | null;
	/** Every outfit of the matched character, in data order, for the review select. */
	outfits: OutfitChoice[];
}

/** Thresholds justified by umas.json: see outfit.test.ts for the measured title similarities. */
export const MIN_TITLE_SCORE = 0.7;
export const MIN_TITLE_LEAD = 0.1;
/** Name unknown, so the title must beat every other outfit and not just the character's own. */
export const MIN_GLOBAL_TITLE_SCORE = 0.75;
export const MIN_GLOBAL_TITLE_LEAD = 0.05;
/** One wrong letter in the shortest name (Mr. C.B.) scores 0.75, so this accepts it. */
export const MIN_NAME_SCORE = 0.7;
/** Similar names (Mejiro Ryan and Mejiro Ardan) reach 0.82, so an unclear name falls to the title. */
export const MIN_NAME_LEAD = 0.05;

/** Lowercase letters and digits in any script, so Japanese titles survive and symbols do not join a match. */
export function normalizeOutfitText(text: string): string {
	return text
		.normalize('NFKD')
		.toLowerCase()
		.replace(/[\u0300-\u036f]/g, '')
		.normalize('NFKC')
		.replace(/[\p{P}\p{S}\s]+/gu, '');
}

interface OutfitEntry {
	charId: string;
	character: string;
	outfitId: string;
	title: string;
	normTitle: string;
}

interface CharacterEntry {
	charId: string;
	name: string;
	normName: string;
}

interface OutfitIndex {
	outfits: OutfitEntry[];
	characters: CharacterEntry[];
	byChar: Map<string, OutfitEntry[]>;
	byNormCharacter: Map<string, CharacterEntry>;
	byNormTitle: Map<string, OutfitEntry[]>;
}

// The review resolves on every keystroke, so the index is built once per umas object.
const INDEX = new WeakMap<object, OutfitIndex>();

function indexOf(umas: UmasData): OutfitIndex {
	const cached = INDEX.get(umas);
	if (cached) return cached;
	const outfits: OutfitEntry[] = [];
	const characters: CharacterEntry[] = [];
	const byChar = new Map<string, OutfitEntry[]>();
	const byNormCharacter = new Map<string, CharacterEntry>();
	const byNormTitle = new Map<string, OutfitEntry[]>();
	for (const [charId, uma] of Object.entries(umas)) {
		const character = uma?.name?.[1] ?? uma?.name?.[0] ?? charId;
		const normName = normalizeOutfitText(character);
		const charEntry: CharacterEntry = { charId, name: character, normName };
		characters.push(charEntry);
		if (normName && !byNormCharacter.has(normName)) byNormCharacter.set(normName, charEntry);
		const list: OutfitEntry[] = [];
		for (const [outfitId, raw] of Object.entries(uma?.outfits ?? {})) {
			const title = typeof raw === 'string' ? raw : raw?.epithet ?? '';
			const entry: OutfitEntry = { charId, character, outfitId, title, normTitle: normalizeOutfitText(title) };
			outfits.push(entry);
			list.push(entry);
			if (entry.normTitle) {
				const same = byNormTitle.get(entry.normTitle) ?? [];
				same.push(entry);
				byNormTitle.set(entry.normTitle, same);
			}
		}
		if (list.length) byChar.set(charId, list);
	}
	const index: OutfitIndex = { outfits, characters, byChar, byNormCharacter, byNormTitle };
	INDEX.set(umas, index);
	return index;
}

function findCharacter(nameNorm: string, index: OutfitIndex): CharacterEntry | null {
	if (!nameNorm) return null;
	const exact = index.byNormCharacter.get(nameNorm);
	if (exact) return exact;
	let best: CharacterEntry | null = null;
	let bestScore = 0;
	let secondScore = 0;
	for (const character of index.characters) {
		if (!character.normName) continue;
		const score = similarity(nameNorm, character.normName);
		if (!best || score > bestScore) {
			secondScore = Math.max(secondScore, bestScore);
			best = character;
			bestScore = score;
		} else if (score > secondScore) {
			secondScore = score;
		}
	}
	if (!best || bestScore < MIN_NAME_SCORE || bestScore - secondScore < MIN_NAME_LEAD) return null;
	return best;
}

function bestTitle(titleNorm: string, candidates: readonly OutfitEntry[], minScore: number, minLead: number): OutfitEntry | null {
	if (!titleNorm || !candidates.length) return null;
	const ranked = candidates
		.map((outfit) => ({ outfit, score: similarity(titleNorm, outfit.normTitle) }))
		.sort((a, b) => b.score - a.score);
	const top = ranked[0];
	const runnerUp = ranked[1]?.score ?? 0;
	if (top.score < minScore || top.score - runnerUp < minLead) return null;
	return top.outfit;
}

function partialOutfit(titleNorm: string, candidates: readonly OutfitEntry[]): OutfitEntry | null {
	if (!titleNorm) return null;
	return candidates.find((outfit) => outfit.normTitle.includes(titleNorm)) ?? null;
}

/** Resolves a read title and character name. `partial` is only for a title the user is typing. */
export function resolveOutfit(
	title: string | null | undefined,
	name: string | null | undefined,
	umas: UmasData,
	options: { partial?: boolean } = {},
): OutfitMatch {
	const index = indexOf(umas);
	const titleNorm = normalizeOutfitText(title ?? '');
	const nameNorm = normalizeOutfitText(name ?? '');
	const none: OutfitMatch = { outfitId: '', outfitRecognised: false, character: null, title: null, outfits: [] };
	const result = (outfit: OutfitEntry, recognised: boolean): OutfitMatch => ({
		outfitId: outfit.outfitId,
		outfitRecognised: recognised,
		character: outfit.character,
		title: outfit.title,
		outfits: (index.byChar.get(outfit.charId) ?? []).map((o) => ({ id: o.outfitId, title: o.title })),
	});

	// An exact normalized title is the strongest reading, whatever name arrived with it.
	const exact = titleNorm ? index.byNormTitle.get(titleNorm) ?? [] : [];
	if (exact.length === 1) return result(exact[0], true);
	if (exact.length > 1) {
		const exactChar = findCharacter(nameNorm, index);
		const sameChar = exactChar ? exact.filter((outfit) => outfit.charId === exactChar.charId) : [];
		return result(sameChar[0] ?? exact[0], true);
	}

	const character = findCharacter(nameNorm, index);
	if (character) {
		const outfits = index.byChar.get(character.charId) ?? [];
		if (!outfits.length) return none;
		if (outfits.length === 1) return result(outfits[0], true);
		if (titleNorm) {
			const matched = bestTitle(titleNorm, outfits, MIN_TITLE_SCORE, MIN_TITLE_LEAD);
			if (matched) return result(matched, true);
			if (options.partial) {
				const partial = partialOutfit(titleNorm, outfits);
				if (partial) return result(partial, true);
			}
			return result(outfits[0], false);
		}
		return result(outfits[0], false);
	}

	if (titleNorm) {
		const matched = bestTitle(titleNorm, index.outfits, MIN_GLOBAL_TITLE_SCORE, MIN_GLOBAL_TITLE_LEAD);
		if (matched) return result(matched, true);
		if (options.partial) {
			const partial = partialOutfit(titleNorm, index.outfits);
			if (partial) return result(partial, true);
		}
	}
	return none;
}

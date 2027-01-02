/**
 * Roster -> simulator mapping.
 *
 * DecodedUma carries all 10 aptitudes but UmaState stores only 3 (distance/surface/
 * strategy), so a collapse is required. Upstream (kachi-dev app.tsx:1530) collapses with
 * Math.max(), which OVERSTATES aptitude on off-surface/off-distance courses (an A-turf /
 * G-dirt uma loads as surface A on a dirt race) and yields wrong sim numbers. We select
 * the aptitude matching the current course instead.
 *
 * This is a snapshot: changing the course after loading does not re-derive, exactly as
 * for a manually-entered uma.
 */
import { DecodedUma } from './roster-decoder';
import { UmaState, defaultUmaState } from '../uma-state';
import skilldata from '../../skill_data.json';
import umas from '../../umas.json';
import icons from '../../../icons.json';
import { resolveBase } from '../../../components/base-path';
import { CourseShape, CourseAptitudeGrades, courseGrades } from '../../../components/course-aptitudes';
import { uniqueSkillForUma } from '../../../components/HorseDefTypes';

export type AptLetter = 'S' | 'A' | 'B' | 'C' | 'D' | 'E' | 'F' | 'G';

export type RosterCourse = CourseShape;

// Roster encodes 1=G .. 8=S (v4 reads 3 bits +1 => 1-8; v1/v2 read 4 bits => 0-9).
// Index by the raw value; the duplicated G/S ends clamp v1/v2's wider range.
const APT_LETTERS: readonly AptLetter[] =
	['G', 'G', 'F', 'E', 'D', 'C', 'B', 'A', 'S', 'S'];

export function aptToLetter(v: number): AptLetter {
	return APT_LETTERS[Math.max(0, Math.min(9, v))];
}

type StratKey = 'apt_nige' | 'apt_senko' | 'apt_sashi' | 'apt_oikomi';

const STRATEGIES: ReadonlyArray<{ key: StratKey; strat: 'Nige' | 'Senkou' | 'Sasi' | 'Oikomi' }> = [
	{ key: 'apt_nige',   strat: 'Nige' },
	{ key: 'apt_senko',  strat: 'Senkou' },
	{ key: 'apt_sashi',  strat: 'Sasi' },
	{ key: 'apt_oikomi', strat: 'Oikomi' }
];

// umas.json outfit.strategy: 1=Nige, 2=Senkou, 3=Sashi, 4=Oikomi
const CANONICAL_STRATEGY_KEY: Record<number, StratKey> = {
	1: 'apt_nige', 2: 'apt_senko', 3: 'apt_sashi', 4: 'apt_oikomi'
};

function canonicalStrategyKey(card_id: number): StratKey | null {
	const charId = String(Math.floor(card_id / 100));
	const outfit = (umas as any)[charId]?.outfits?.[String(card_id)];
	return outfit ? (CANONICAL_STRATEGY_KEY[outfit.strategy] ?? null) : null;
}

// data.json's running_style: 1=nige, 2=senko, 3=sashi, 4=oikomi. Verified against a real
// export: each style's mean aptitude for its own style is ~7, and it disagrees with the
// best-aptitude guess for 54 of 249 umas — which is exactly why we prefer it.
const RUNNING_STYLE_KEY: Record<number, StratKey> = {
	1: 'apt_nige', 2: 'apt_senko', 3: 'apt_sashi', 4: 'apt_oikomi'
};

/**
 * Which strategy to load the uma as.
 *
 * A data.json import knows the uma's ACTUAL running_style, so use it. A share code doesn't
 * carry one, so fall back to the best style aptitude (ties broken toward the outfit's
 * canonical strategy, since upstream's `>=` reduce silently resolved every tie to Oikomi).
 */
export function bestStrategyKey(uma: DecodedUma): StratKey {
	const real = uma.running_style !== undefined ? RUNNING_STYLE_KEY[uma.running_style] : undefined;
	if (real) return real;

	const best = Math.max(uma.apt_nige, uma.apt_senko, uma.apt_sashi, uma.apt_oikomi);
	const tied = STRATEGIES.filter(s => uma[s.key] === best);
	if (tied.length === 1) return tied[0].key;
	const canonical = canonicalStrategyKey(uma.card_id);
	if (canonical && tied.some(s => s.key === canonical)) return canonical;
	return tied[0].key;
}

export function getCharInfo(card_id: number): { charName: string; outfitName: string; iconSrc: string } {
	const charId = String(Math.floor(card_id / 100));
	const outfitId = String(card_id);
	const character = (umas as any)[charId];
	// umas.json name is [jp, en]; v2 is Global so take index 1 and fall back to the raw id.
	const charName = character?.name?.[1] ?? `Unknown (${charId})`;
	const outfitName = character?.outfits?.[outfitId]?.epithet ?? '';
	const iconSrc = resolveBase((icons as any)[outfitId] ?? (icons as any)[charId]
		?? '/uma-tools/icons/utx_ico_umamusume_00.png');
	return { charName, outfitName, iconSrc };
}

function clampStars(v: number): 1 | 2 | 3 | 4 | 5 {
	return Math.max(1, Math.min(5, Math.round(v))) as 1 | 2 | 3 | 4 | 5;
}

function outfitBaseStars(card_id: number): number | null {
	const charId = String(Math.floor(card_id / 100));
	const outfit = (umas as any)[charId]?.outfits?.[String(card_id)];
	return typeof outfit?.rarity === 'number' ? outfit.rarity : null;
}

/**
 * Star level from the raw rarity when the record carries it (data.json). A share code has
 * no rarity, so the outfit's base rarity and which unique skill form the record owns are
 * the safest stand-ins.
 */
export function rosterStars(uma: DecodedUma): 1 | 2 | 3 | 4 | 5 {
	if (typeof uma.rarity === 'number' && Number.isFinite(uma.rarity)) return clampStars(uma.rarity);
	const base = outfitBaseStars(uma.card_id);
	const ids = new Set(uma.skills.map(s => String(s.id)));
	const high = uniqueSkillForUma(String(uma.card_id), 3);
	if (high && ids.has(high)) return clampStars(Math.max(base ?? 3, 3));
	const low = uniqueSkillForUma(String(uma.card_id), 2);
	if (low && ids.has(low)) return clampStars(base == null ? 2 : Math.min(base, 2));
	return clampStars(base ?? 3);
}

/** The unique skill's own row is the real unique level. The star formula is only the fallback. */
export function rosterUniqueLv(uma: DecodedUma, stars: number): number {
	const uniqueId = uniqueSkillForUma(String(uma.card_id), stars as 1 | 2 | 3 | 4 | 5);
	const row = uniqueId ? uma.skills.find(s => String(s.id) === uniqueId) : undefined;
	if (row && Number.isFinite(row.level) && row.level >= 1) {
		return Math.max(1, Math.min(6, Math.round(row.level)));
	}
	return stars % 3 + Math.floor(stars / 3);
}

/** The raw grades on the game's 1-8 scale, also for v1/v2's wider 0-9 range. */
export function rosterAptitudes(uma: DecodedUma): CourseAptitudeGrades {
	const grade = (v: number): number => Math.max(1, Math.min(8, Math.round(Number.isFinite(v) ? v : 1)));
	return {
		distanceShort: grade(uma.apt_short),
		distanceMile: grade(uma.apt_mile),
		distanceMiddle: grade(uma.apt_middle),
		distanceLong: grade(uma.apt_long),
		groundTurf: grade(uma.apt_turf),
		groundDirt: grade(uma.apt_dirt),
	};
}

export function decodedUmaToUmaState(uma: DecodedUma, course: RosterCourse): UmaState {
	const picked = courseGrades(course, {
		turf: uma.apt_turf, dirt: uma.apt_dirt,
		short: uma.apt_short, mile: uma.apt_mile, middle: uma.apt_middle, long: uma.apt_long,
	});
	const surfaceApt = picked.surface ?? uma.apt_turf;
	const distanceApt = picked.distance ?? uma.apt_mile;
	const stratKey = bestStrategyKey(uma);
	const strat = STRATEGIES.find(s => s.key === stratKey)!;
	const stars = rosterStars(uma);

	return {
		...defaultUmaState,
		outfitId: String(uma.card_id),
		starCount: stars,
		uniqueLv: rosterUniqueLv(uma, stars),
		speed: uma.speed,
		stamina: uma.stamina,
		power: uma.power,
		guts: uma.guts,
		wisdom: uma.wisdom,
		strategy: strat.strat,
		distanceAptitude: aptToLetter(distanceApt),
		surfaceAptitude: aptToLetter(surfaceApt),
		strategyAptitude: aptToLetter(uma[stratKey]),
		mood: 2,
		// Drop ids Global doesn't know so the sim never sees an unknown skill.
		skills: uma.skills.map(s => String(s.id)).filter(id => id in (skilldata as any)),
		forcedSkillPositions: {},
		rosterRating: uma.rank_score,
	};
}

/** Ids in the roster that our Global data doesn't know — surfaced in the UI, not hidden. */
export function unknownSkillCount(uma: DecodedUma): number {
	return uma.skills.filter(s => !(String(s.id) in (skilldata as any))).length;
}

/**
 * Race import: the runners of one real race, from a horseACT race export or a
 * Hakuraku share (a hakuraku.moe/racedata?kv=… link, or its JSON).
 *
 * Both carry the game's own per-horse record (`race_horse_data`): outfit, stats,
 * all ten aptitudes, running style, motivation and the skills with their levels.
 * horseACT wraps it as raceHorse[i].responseHorseData and adds which horse is the
 * viewer's own (playerHorseIndex), the finishing order and the Oonige flag.
 * Hakuraku's share API returns the records as a JSON string (raceHorseInfo) with
 * the course and the track conditions beside it, but no player marker.
 *
 * Each horse becomes a UmaState, with the aptitudes picked for the race's own
 * course (as the roster import does for the selected course).
 *
 * Licensed under GPL-3.0-or-later
 */

import type { UmaState } from './uma-state';
import { DecodedUma } from './roster/roster-decoder';
import { decodedUmaToUmaState, getCharInfo, aptToLetter, RosterCourse } from './roster/roster-mapping';
import { uniqueSkillForUma } from '../../components/HorseDefTypes';
import courseData from '../course_data.json';
import skilldata from '../skill_data.json';
import tracknames from '../tracknames.json';
import { leftOutSkillNames } from './left-out';

export type RaceSource = 'horseACT' | 'Hakuraku';

export interface RaceHorse {
	/** 0-based gate, from the record's frame_order. */
	gate: number;
	name: string;
	epithet: string;
	trainer: string;
	/** 1-based finishing place, when the file has it (horseACT). */
	finish?: number;
	/** The file marks this horse as the viewer's own. */
	isPlayer: boolean;
	/** The file marks this horse as one of the viewer's team. */
	isTeam: boolean;
	iconSrc: string;
	uma: UmaState;
	/** Skills the app's Global data does not know, left out of `uma`. */
	unknownSkills: number;
	/** Display names of those skills, for the list and the notice after use. */
	unknownSkillNames: string[];
}

export interface RaceConditions {
	ground?: number;
	weather?: number;
	season?: number;
	time?: number;
}

export interface RaceImport {
	source: RaceSource;
	/** The race's course, when the app knows it. */
	courseId: number | null;
	conditions: RaceConditions;
	/** Gate order. */
	horses: RaceHorse[];
	/** Short description: race type and course. */
	label: string;
	warnings: string[];
}

/** Runner Unique: Runaway, the skill that makes a Nige runner an Oonige one. */
const RUNAWAY_SKILL = '202051';

// The game's enums by name. Its ground names are off by one from the English
// labels: Good is 良 (Firm), Soft 稍重, Hard 重 and Bad 不良, which are the app's
// GroundCondition 1 to 4. CM 22 (Tokyo 1600, 重, snow) exports as "Hard".
const GROUND: Record<string, number> = { Good: 1, Soft: 2, Hard: 3, Bad: 4 };
const WEATHER: Record<string, number> = { Sunny: 1, Cloudy: 2, Rain: 3, Rainy: 3, Snow: 4, Snowy: 4 };
// The game's fifth season is CherryBlossom (the engine's Sakura, 5); Global uses it too.
const SEASON: Record<string, number> = { Spring: 1, Summer: 2, Autumn: 3, Fall: 3, Winter: 4, Sakura: 5, CherryBlossom: 5 };
const TIME: Record<string, number> = { Morning: 1, Daytime: 2, Midday: 2, Evening: 3, Night: 4 };

function enumOf(v: unknown, names: Record<string, number>, lo: number, hi: number): number | undefined {
	if (typeof v === 'string' && v in names) return names[v];
	if (typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi) return v;
	return undefined;
}

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** True for a horseACT race export. */
export function isHorseActRace(obj: any): boolean {
	return !!obj && Array.isArray(obj.raceHorse) && obj.raceHorse.some((h: any) => h?.responseHorseData);
}

/** True for a Hakuraku share reply (or a saved copy of one). */
export function isHakurakuShare(obj: any): boolean {
	return !!obj && (typeof obj.raceHorseInfo === 'string' || Array.isArray(obj.raceHorseInfo));
}

/** The share id in a Hakuraku link (…/racedata?kv=<id>), or a bare id. */
/**
 * The race's three teams of three, one tag per horse in `horses` order: 0 for
 * yours (`me`, the horses the file marks as your team, and your trainer's),
 * then 1 and 2 for the other two trainers in gate order. A Champions Meeting
 * or Team Trials race is three trainers with three horses each. Null for any
 * other split (a room match, a missing trainer name), which races as a mob.
 */
export function raceTeams(horses: RaceHorse[], me: RaceHorse): Array<0 | 1 | 2> | null {
	if (horses.length !== 9 || !horses.includes(me)) return null;
	const mine = (h: RaceHorse) => h === me || h.isTeam || (!!me.trainer && h.trainer === me.trainer);
	const rivals: string[] = [];
	for (const h of horses) {
		if (mine(h)) continue;
		if (!h.trainer) return null;
		if (!rivals.includes(h.trainer)) rivals.push(h.trainer);
	}
	if (rivals.length !== 2) return null;
	const tags = horses.map((h) => (mine(h) ? 0 : rivals.indexOf(h.trainer) === 0 ? 1 : 2) as 0 | 1 | 2);
	return [0, 1, 2].every((t) => tags.filter((x) => x === t).length === 3) ? tags : null;
}

export function hakurakuShareId(text: string): string | null {
	const t = text.trim();
	if (!t) return null;
	try {
		// A pasted link often lacks its scheme (hakuraku.moe/racedata?kv=…).
		const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(t) || !t.includes('/') ? t : `https://${t}`);
		if (!/(^|\.)hakuraku\.moe$/i.test(url.hostname)) return null;
		const kv = url.searchParams.get('kv');
		return kv && /^[A-Za-z0-9_-]{6,64}$/.test(kv) ? kv : null;
	} catch {
		return /^[A-Za-z0-9_-]{16,64}$/.test(t) ? t : null;
	}
}

/** Fetch a Hakuraku share by id. Throws with a readable message. */
export async function fetchHakurakuShare(id: string, signal?: AbortSignal): Promise<unknown> {
	let r: Response;
	try {
		// A request that never settles would leave the dialog on Loading…: give up after 20 s.
		const timeout = AbortSignal.timeout?.(20_000);
		const both = signal && timeout && 'any' in AbortSignal ? (AbortSignal as any).any([signal, timeout]) : signal ?? timeout;
		r = await fetch(`https://hakuraku.moe/api/share/${encodeURIComponent(id)}`, { signal: both });
	} catch (e) {
		if (signal?.aborted) throw e;
		if ((e as Error)?.name === 'TimeoutError') throw new Error('hakuraku.moe did not answer in 20 seconds. Try again later, or import the race as a file.');
		throw new Error("Couldn't reach hakuraku.moe. Check your connection, or save the race as a file and import that.");
	}
	if (r.status === 404) throw new Error('Hakuraku has no race under that link. It may have expired.');
	if (!r.ok) throw new Error(`hakuraku.moe answered ${r.status}. Try again later, or import the race as a file.`);
	try {
		return await r.json();
	} catch {
		throw new Error('hakuraku.moe sent something that is not race data.');
	}
}

function courseFor(id: unknown): { id: number; course: RosterCourse & { distance: number; raceTrackId: number } } | null {
	if (!isNum(id)) return null;
	const c = (courseData as Record<string, any>)[String(id)];
	return c ? { id, course: c } : null;
}

/** One `race_horse_data` record → a RaceHorse, aptitudes picked for `course`. */
function convertHorse(
	rec: any,
	course: RosterCourse,
	extra: { finish?: number; isPlayer: boolean; isTeam: boolean; oonige?: boolean; trainer?: string; name?: string },
): RaceHorse | null {
	if (!rec || !isNum(rec.card_id)) return null;
	for (const k of ['speed', 'stamina', 'pow', 'guts', 'wiz']) if (!isNum(rec[k])) return null;
	const skills: Array<{ id: number; level: number }> = Array.isArray(rec.skill_array)
		? rec.skill_array
			// Hakuraku stores a share made from an API upload as { skillId, level }.
			.map((s: any) => ({ id: isNum(s?.skill_id) ? s.skill_id : s?.skillId, level: s?.level }))
			.filter((s: any) => isNum(s.id))
			.map((s: any) => ({ id: s.id, level: isNum(s.level) ? s.level : 1 }))
		: [];
	const apt = (k: string) => (isNum(rec[k]) ? rec[k] : 1);
	const decoded: DecodedUma = {
		card_id: rec.card_id,
		talent_level: isNum(rec.talent_level) ? rec.talent_level : undefined,
		running_style: isNum(rec.running_style) ? rec.running_style : undefined,
		speed: rec.speed,
		stamina: rec.stamina,
		power: rec.pow,
		guts: rec.guts,
		wisdom: rec.wiz,
		apt_short: apt('proper_distance_short'),
		apt_mile: apt('proper_distance_mile'),
		apt_middle: apt('proper_distance_middle'),
		apt_long: apt('proper_distance_long'),
		apt_turf: apt('proper_ground_turf'),
		apt_dirt: apt('proper_ground_dirt'),
		apt_nige: apt('proper_running_style_nige'),
		apt_senko: apt('proper_running_style_senko'),
		apt_sashi: apt('proper_running_style_sashi'),
		apt_oikomi: apt('proper_running_style_oikomi'),
		skills,
	};
	const uma = decodedUmaToUmaState(decoded, course);
	delete uma.rosterRating;
	const outfitId = String(rec.card_id);

	// The record's rarity is the outfit's star level; talent_level is its awakening.
	const stars = clamp(Math.round(isNum(rec.rarity) ? rec.rarity : uma.starCount), 1, 5) as UmaState['starCount'];
	uma.starCount = stars;
	const uniqueId = uniqueSkillForUma(outfitId, stars as 1 | 2 | 3 | 4 | 5);
	const uniqueRow = skills.find((s) => String(s.id) === uniqueId);
	uma.uniqueLv = uniqueRow ? clamp(Math.round(uniqueRow.level), 1, 6) : stars % 3 + Math.floor(stars / 3);

	// Motivation 1..5 (Awful…Great) → mood -2..2.
	if (isNum(rec.motivation) && rec.motivation >= 1 && rec.motivation <= 5) {
		uma.mood = (Math.round(rec.motivation) - 3) as UmaState['mood'];
	}

	const oonige = extra.oonige ?? (rec.running_style === 1 && skills.some((s) => String(s.id) === RUNAWAY_SKILL));
	if (oonige) {
		uma.strategy = 'Oonige';
		uma.strategyAptitude = aptToLetter(decoded.apt_nige);
	}

	// Each skill once, in the record's order.
	uma.skills = Array.from(new Set(uma.skills));

	const info = getCharInfo(rec.card_id);
	// A career mob has card_id 0, so the outer entry's name is the only one there is.
	const name = typeof rec.chara_name === 'string' && rec.chara_name ? rec.chara_name
		: rec.card_id === 0 && extra.name ? extra.name : info.charName;
	const unknownSkillIds = skills
		.map((s) => String(s.id))
		.filter((id) => !(id in (skilldata as Record<string, unknown>)));
	return {
		gate: isNum(rec.frame_order) ? rec.frame_order - 1 : -1,
		name,
		epithet: info.outfitName,
		trainer: extra.trainer ?? (typeof rec.trainer_name === 'string' ? rec.trainer_name : ''),
		finish: extra.finish,
		isPlayer: extra.isPlayer,
		isTeam: extra.isTeam,
		iconSrc: info.iconSrc,
		uma,
		unknownSkills: unknownSkillIds.length,
		unknownSkillNames: leftOutSkillNames(unknownSkillIds),
	};
}

/** Gates from frame_order, else the record's position; then gate order. */
function finishHorses(horses: RaceHorse[]): RaceHorse[] {
	const seen = new Set<number>();
	const ok = horses.every((h) => h.gate >= 0 && !seen.has(h.gate) && (seen.add(h.gate), true));
	if (!ok) horses.forEach((h, i) => { h.gate = i; });
	return horses.sort((a, b) => a.gate - b.gate);
}

// The game's race types as a player names them.
const RACE_TYPES: Record<string, string> = {
	Champions: 'Champions Meeting',
	RoomMatch: 'Room Match',
	Practice: 'Practice',
	Single: 'Career race',
	SingleModeScenarioTeamRace: 'Career team race',
	TeamStadium: 'Team Trials',
	Legend: 'Legend Race',
	Daily: 'Daily Race',
	Heroes: 'League of Heroes',
};

function trackLabel(courseId: number | null, raceType: unknown): string {
	const c = courseId !== null ? (courseData as Record<string, any>)[String(courseId)] : null;
	const parts: string[] = [];
	if (typeof raceType === 'string' && raceType) parts.push(RACE_TYPES[raceType] ?? raceType.replace(/([a-z])([A-Z])/g, '$1 $2'));
	if (c) {
		const track = (tracknames as Record<string, string[]>)[String(c.raceTrackId)]?.[1];
		parts.push(`${track ? track + ' ' : ''}${c.distance}m ${c.surface === 2 ? 'Dirt' : 'Turf'}`);
	}
	return parts.join(' · ') || 'Race';
}

/**
 * Read a horseACT export or a Hakuraku share. `fallbackCourseId` picks the
 * aptitudes when the file names no course the app knows. Null when the JSON is
 * neither format.
 */
export function parseRaceImport(json: unknown, fallbackCourseId: number): RaceImport | null {
	const obj = json as any;
	const fallback = courseFor(fallbackCourseId);
	if (isHorseActRace(obj)) {
		const warnings: string[] = [];
		const found = courseFor(obj.raceCourseSet?.id);
		const course = found ?? fallback;
		if (!course) return null;
		if (!found) warnings.push("The app doesn't know this race's course, so aptitudes were picked for the selected course.");
		const team = new Set<number>(
			Array.isArray(obj.playerTeamMemberArray) ? obj.playerTeamMemberArray.map((m: any) => m?.horseIndex).filter(isNum) : [],
		);
		const horses: RaceHorse[] = [];
		for (const h of obj.raceHorse) {
			const conv = convertHorse(h?.responseHorseData, course.course, {
				finish: isNum(h?.finishOrder) ? h.finishOrder + 1 : undefined,
				isPlayer: isNum(obj.playerHorseIndex) && h?.horseIndex === obj.playerHorseIndex,
				isTeam: team.has(h?.horseIndex),
				oonige: h?.runningStyleEx === 'Oonige' ? true : h?.runningStyleEx === 'None' ? false : undefined,
				trainer: typeof h?.trainerName === 'string' ? h.trainerName : undefined,
				name: typeof h?.charaName === 'string' && h.charaName ? h.charaName : undefined,
			});
			if (conv) horses.push(conv);
		}
		if (!horses.length) return null;
		return {
			source: 'horseACT',
			courseId: found?.id ?? null,
			conditions: {
				ground: enumOf(obj.groundCondition, GROUND, 1, 4),
				weather: enumOf(obj.weather, WEATHER, 1, 4),
				season: enumOf(obj.season, SEASON, 1, 5),
				time: enumOf(obj.time, TIME, 1, 4),
			},
			horses: finishHorses(horses),
			label: trackLabel(found?.id ?? null, obj.raceType),
			warnings,
		};
	}
	if (isHakurakuShare(obj)) {
		const warnings: string[] = [];
		let recs: unknown;
		try {
			recs = typeof obj.raceHorseInfo === 'string' ? JSON.parse(obj.raceHorseInfo) : obj.raceHorseInfo;
		} catch {
			return null;
		}
		if (!Array.isArray(recs)) return null;
		const found = courseFor(obj.detectedCourseId);
		const course = found ?? fallback;
		if (!course) return null;
		if (!found) warnings.push("The app doesn't know this race's course, so aptitudes were picked for the selected course.");
		const horses = recs
			.map((r) => convertHorse(r, course.course, { isPlayer: false, isTeam: false }))
			.filter((h): h is RaceHorse => h !== null);
		if (!horses.length) return null;
		const td = obj.trackDetails ?? {};
		return {
			source: 'Hakuraku',
			courseId: found?.id ?? null,
			conditions: {
				ground: enumOf(td.condition, GROUND, 1, 4),
				weather: enumOf(td.weather, WEATHER, 1, 4),
				season: enumOf(td.season, SEASON, 1, 5),
				time: enumOf(td.time, TIME, 1, 4),
			},
			horses: finishHorses(horses),
			label: trackLabel(found?.id ?? null, obj.raceType),
			warnings,
		};
	}
	return null;
}

/**
 * The compact share link format: a bit stream that carries the same object as
 * the JSON in the older links, without loss.
 *
 * Text: "u1", then base64url without padding of the bytes below.
 * Bytes: the bit stream, zero padding, then its CRC-16.
 *
 * Links live for years, so a published version never changes meaning. The
 * lists and constants here are append-only, and any other change needs a new
 * version digit with the old reader kept.
 *
 * Licensed under GPL-3.0-or-later
 */

/** Every version of this format starts with it. Gzip links start "H4sI" and plain ones "~". */
const FAMILY = 'u';
const PREFIX = FAMILY + '1';
const TEAM_PREFIX_VERSION = FAMILY + '2';

// Append-only: links store positions in these lists.
const STRATEGIES = ['Nige', 'Senkou', 'Sasi', 'Oikomi', 'Oonige'];
const APTITUDES = ['S', 'A', 'B', 'C', 'D', 'E', 'F', 'G'];
const LAYOUTS = ['team', 'mob', 'h2h'];
const MODES = ['compare', 'skill', 'optimizer', 'team'];
const FIELDS = ['bare', 'default'];

// Team link limits. A link past one is refused, never expanded.
const TEAM_RUNNERS_MIN = 1;
const TEAM_RUNNERS_MAX = 9;
const TEAM_TEAMS_MIN = 2;
const TEAM_TEAMS_MAX = 18;
const TEAM_FIELD_MAX = 18;
const TEAM_TICKED_MAX = 18;
const TEAM_RACES_MIN = 1;
const TEAM_RACES_MAX = 10000;

const STATS = ['speed', 'stamina', 'power', 'guts', 'wisdom'];
const APTITUDE_KEYS = ['distanceAptitude', 'surfaceAptitude', 'strategyAptitude'];
const CONDITIONS = ['ground', 'weather', 'season', 'time'];

/** What an unset "differs" bit means for a runner with no earlier runner as its base. Frozen. */
const BASE_RUNNER: Json = {
	outfitId: '', starCount: 3, uniqueLv: 4,
	speed: 1200, stamina: 1200, power: 1200, guts: 1200, wisdom: 1200,
	strategy: 'Senkou', distanceAptitude: 'S', surfaceAptitude: 'A', strategyAptitude: 'A',
	mood: 2, skills: [],
};

// Size limits, so a crafted link can't expand into a large object. A state past
// one of them is written in the older format.
const MAX_BYTES = 32768;
const MAX_SKILLS = 255;
const MAX_HINTS = 4095;
const MAX_TEXT = 255;
const TEAM_BITS = 5;
const MAX_U32 = 0xFFFFFFFF;

const GATE_BITS = 5;
const GATE_AUTO = 31;
const TEAM_PREFIX = 'team:';
const BASE36 = '0123456789abcdefghijklmnopqrstuvwxyz';
/** Bits that hold 0, 1, 2 or 3 base-36 digits. */
const BASE36_BITS = [0, 6, 11, 16];

type Json = Record<string, any>;

function fail(why: string): never {
	throw new Error(`share link: ${why}`);
}

/** Signed numbers as unsigned ones: 0, -1, 1, -2, 2 become 0, 1, 2, 3, 4. */
function zigzag(v: number): number {
	return v < 0 ? -2 * v - 1 : 2 * v;
}

/** Bits BitWriter.uint takes: v + 2^k in binary, after one zero for each bit it has past k + 1. */
function uintWidth(v: number, k: number): number {
	return 2 * Math.floor(Math.log2(v + 2 ** k)) - k + 1;
}

// Division, not shifts, because values pass 32 bits.
class BitWriter {
	bits: number[] = [];

	int(v: number, width: number) {
		if (!Number.isInteger(v) || v < 0 || v >= 2 ** width) fail('value out of range');
		for (let i = width - 1; i >= 0; i--) this.bits.push(Math.floor(v / 2 ** i) % 2);
	}

	flag(v: boolean): boolean {
		this.bits.push(v ? 1 : 0);
		return v;
	}

	/** Exp-Golomb code of order k: short for values near or under 2^k, with no upper limit. */
	uint(v: number, k: number) {
		if (!Number.isInteger(v) || v < 0 || v > 2 * MAX_U32 + 1) fail('value out of range');
		this.int(v + 2 ** k, uintWidth(v, k));
	}

	sint(v: number, k: number) {
		this.uint(zigzag(v), k);
	}

	append(other: BitWriter) {
		for (const b of other.bits) this.bits.push(b);
	}
}

class BitReader {
	pos = 0;
	constructor(private bytes: Uint8Array, private end: number) {}

	int(width: number): number {
		if (this.pos + width > this.end) fail('cut off');
		let v = 0;
		for (let i = 0; i < width; i++, this.pos++) v = v * 2 + ((this.bytes[this.pos >> 3] >> (7 - (this.pos & 7))) & 1);
		return v;
	}

	flag(): boolean {
		return this.int(1) === 1;
	}

	uint(k: number): number {
		let zeros = 0;
		while (!this.flag()) if (++zeros > 34) fail('number too long');
		const width = zeros + k;
		return 2 ** width + this.int(width) - 2 ** k;
	}

	sint(k: number): number {
		const v = this.uint(k);
		return v % 2 ? -(v + 1) / 2 : v / 2;
	}
}

/** The number in a string that is exactly that number's decimal form, else null. */
function decimal(s: unknown): number | null {
	if (typeof s !== 'string' || !/^\d{1,10}$/.test(s)) return null;
	const n = Number(s);
	return n <= MAX_U32 && String(n) === s ? n : null;
}

function indexIn(list: string[], v: unknown): number {
	const i = list.indexOf(v as string);
	return i < 0 ? fail('unknown value') : i;
}

function pick(list: string[], i: number): string {
	return i < list.length ? list[i] : fail('unknown value');
}

/** The shortest of several encodings of the same value. */
function shortest(options: BitWriter[]): BitWriter {
	return options.reduce((a, b) => (b.bits.length < a.bits.length ? b : a));
}

/**
 * The value each kind of id counts on from. A list mixes generic skills
 * (2xxxxx), inherited uniques (9xxxxx), uniques (1xxxxx) and evolved skills
 * (outfit id, then 3 digits), so each kind keeps its own last id.
 */
function idStarts(outfitId: string): number[] {
	const outfit = decimal(outfitId) ?? 0;
	// Outfit 1068 02 has the unique 110681.
	const unique = 100000 + Math.max(0, outfit % 100 - 1) * 10000 + Math.max(0, Math.floor(outfit / 100) - 1000) * 10 + 1;
	return [200000, 900000, unique, Math.min(outfit * 1000 + 111, MAX_U32)];
}

function idKind(id: number): number {
	const group = Math.floor(id / 100000);
	return group === 2 ? 0 : group === 9 ? 1 : group === 1 ? 2 : 3;
}

/** Skill ids in their own order. The reader is told the count beforehand. */
function writeIds(w: BitWriter, ids: string[], outfitId: string) {
	if (!ids.length) return;
	const last = idStarts(outfitId);
	const items = ids.map((text) => {
		if (typeof text !== 'string') fail('not a skill id');
		const dash = text.indexOf('-');
		const id = decimal(dash < 0 ? text : text.slice(0, dash)) ?? fail('not a skill id');
		const suffix = dash < 0 ? null : decimal(text.slice(dash + 1)) ?? fail('not a skill id');
		const kind = idKind(id), step = id - last[kind];
		last[kind] = id;
		return { kind, step, suffix };
	});
	const rising = items.every((i) => i.step >= 0);
	const suffixes = items.some((i) => i.suffix !== null);
	const steps = items.map((i) => (rising ? i.step : zigzag(i.step)));
	let k = 0, least = Infinity;
	for (let order = 0; order < 16; order++) {
		const size = steps.reduce((sum, v) => sum + uintWidth(v, order), 0);
		if (size < least) { least = size; k = order; }
	}
	w.int(k, 4);
	w.flag(rising);
	w.flag(suffixes);
	items.forEach(({ kind, suffix }, i) => {
		for (let n = 0; n < kind; n++) w.flag(true);
		if (kind < 3) w.flag(false);
		w.uint(steps[i], k);
		if (suffixes && w.flag(suffix !== null)) w.uint(suffix!, 1);
	});
}

function readIds(r: BitReader, count: number, outfitId: string): string[] {
	if (!count) return [];
	const k = r.int(4), rising = r.flag(), suffixes = r.flag();
	const last = idStarts(outfitId);
	const out: string[] = [];
	for (let i = 0; i < count; i++) {
		let kind = 0;
		while (kind < 3 && r.flag()) kind++;
		const id = last[kind] + (rising ? r.uint(k) : r.sint(k));
		if (id < 0 || id > MAX_U32) fail('not a skill id');
		last[kind] = id;
		out.push(suffixes && r.flag() ? `${id}-${r.uint(1)}` : String(id));
	}
	return out;
}

/** Which items of `from` stay when it becomes `to`: a longest common subsequence. */
function keptItems(from: string[], to: string[]): boolean[] {
	const n = from.length, m = to.length;
	const len = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
	for (let i = n - 1; i >= 0; i--) {
		for (let j = m - 1; j >= 0; j--) len[i][j] = from[i] === to[j] ? len[i + 1][j + 1] + 1 : Math.max(len[i + 1][j], len[i][j + 1]);
	}
	const kept: boolean[] = Array(n).fill(false);
	for (let i = 0, j = 0; i < n && j < m;) {
		if (from[i] === to[j]) { kept[i] = true; i++; j++; }
		else if (len[i + 1][j] >= len[i][j + 1]) i++;
		else j++;
	}
	return kept;
}

/** A skill list as an edit of another: which skills stay, then the added ones and where they go. */
function writeSkillEdit(w: BitWriter, from: string[], to: string[], outfitId: string) {
	const kept = keptItems(from, to);
	if (w.flag(kept.includes(false))) for (const k of kept) w.flag(k);
	const stay = from.filter((_, i) => kept[i]);
	const added: string[] = [];
	const gaps: number[] = [];
	let next = 0, gap = 0;
	for (const id of to) {
		if (next < stay.length && stay[next] === id) { next++; gap++; }
		else { added.push(id); gaps.push(gap); gap = 0; }
	}
	w.uint(added.length, 0);
	for (const g of gaps) w.uint(g, 1);
	writeIds(w, added, outfitId);
}

function readSkillEdit(r: BitReader, from: string[], outfitId: string): string[] {
	const stay = r.flag() ? from.filter(() => r.flag()) : from;
	const count = r.uint(0);
	if (stay.length + count > MAX_SKILLS) fail('too many skills');
	const gaps = Array.from({ length: count }, () => r.uint(1));
	const added = readIds(r, count, outfitId);
	const out: string[] = [];
	let next = 0;
	added.forEach((id, i) => {
		if (next + gaps[i] > stay.length) fail('bad skill position');
		for (let g = 0; g < gaps[i]; g++) out.push(stay[next++]);
		out.push(id);
	});
	return out.concat(stay.slice(next));
}

/** The UTF-8 bytes of a string, or null when it holds half a surrogate pair. */
function utf8(s: string): Uint8Array | null {
	const bytes = new TextEncoder().encode(s);
	return new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes) === s ? bytes : null;
}

function writeText(w: BitWriter, s: unknown) {
	if (typeof s !== 'string') return fail('not text');
	const bytes = utf8(s) ?? fail('not valid text');
	if (bytes.length > MAX_TEXT) fail('text too long');
	w.uint(bytes.length, 4);
	const width = w.flag(bytes.some((b) => b > 127)) ? 8 : 7;
	for (const b of bytes) w.int(b, width);
}

function readText(r: BitReader): string {
	const length = r.uint(4);
	if (length > MAX_TEXT) fail('text too long');
	const width = r.flag() ? 8 : 7;
	const bytes = Uint8Array.from({ length }, () => r.int(width));
	return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
}

/** The field id: a built-in one, a user's team id, or any other text. */
function writeFieldId(w: BitWriter, id: unknown) {
	const known = FIELDS.indexOf(id as string);
	if (w.flag(known >= 0)) return w.uint(known, 0);
	const digits = typeof id === 'string' && id.startsWith(TEAM_PREFIX) ? id.slice(TEAM_PREFIX.length) : '';
	if (!w.flag(/^[0-9a-z]{1,32}$/.test(digits))) return writeText(w, id);
	w.int(digits.length - 1, 5);
	for (let i = 0; i < digits.length; i += 3) {
		const part = digits.slice(i, i + 3);
		w.int(parseInt(part, 36), BASE36_BITS[part.length]);
	}
}

function readFieldId(r: BitReader): string {
	if (r.flag()) return pick(FIELDS, r.uint(0));
	if (!r.flag()) return readText(r);
	const length = r.int(5) + 1;
	let digits = '';
	while (digits.length < length) {
		const size = Math.min(3, length - digits.length);
		let v = r.int(BASE36_BITS[size]);
		if (v >= 36 ** size) fail('bad field id');
		let part = '';
		for (let i = 0; i < size; i++, v = Math.floor(v / 36)) part = BASE36[v % 36] + part;
		digits += part;
	}
	return TEAM_PREFIX + digits;
}

/** Writes a value only when it differs from the base runner's. */
function writeIfChanged(w: BitWriter, u: Json, base: Json, key: string, write: (v: any) => void) {
	if (w.flag(u[key] !== base[key])) write(u[key]);
}

function writeStat(w: BitWriter, v: number) {
	// Typed stats are mostly whole hundreds.
	if (w.flag(v % 100 === 0)) w.int(v / 100, 5);
	else w.int(v, 11);
}

function writeRunnerFrom(u: Json, base: Json): BitWriter {
	const w = new BitWriter();
	writeIfChanged(w, u, base, 'outfitId', (v) => {
		if (w.flag(v !== '')) w.sint((decimal(v) ?? fail('not an outfit id')) - 100000, 13);
	});
	writeIfChanged(w, u, base, 'starCount', (v) => w.int(v, 3));
	writeIfChanged(w, u, base, 'uniqueLv', (v) => w.int(v, 3));
	for (const key of STATS) writeIfChanged(w, u, base, key, (v) => writeStat(w, v));
	writeIfChanged(w, u, base, 'strategy', (v) => w.int(indexIn(STRATEGIES, v), 3));
	for (const key of APTITUDE_KEYS) writeIfChanged(w, u, base, key, (v) => w.int(indexIn(APTITUDES, v), 3));
	writeIfChanged(w, u, base, 'mood', (v) => w.int(v + 2, 3));
	writeSkillEdit(w, base.skills, u.skills, u.outfitId);

	const forced = Object.entries(u.forcedSkillPositions ?? fail('no forced positions'));
	if (w.flag(forced.length > 0 || u.rosterRating !== undefined || u.fastLearner !== undefined)) {
		if (forced.length > MAX_SKILLS) fail('too many forced positions');
		w.uint(forced.length, 0);
		writeIds(w, forced.map((f) => f[0]), u.outfitId);
		for (const [, position] of forced) {
			const n = decimal(position);
			if (w.flag(n !== null)) w.uint(n!, 11);
			else writeText(w, position);
		}
		if (w.flag(u.rosterRating !== undefined)) w.uint(u.rosterRating, 14);
		if (w.flag(u.fastLearner !== undefined)) {
			if (typeof u.fastLearner !== 'boolean') fail('unknown value');
			w.flag(u.fastLearner);
		}
	}
	return w;
}

/** A runner as its differences from the base runner or an earlier one, whichever is shortest. */
function writeRunner(w: BitWriter, u: Json, earlier: Json[]) {
	if (!Array.isArray(u.skills) || u.skills.length > MAX_SKILLS) fail('bad skill list');
	w.append(shortest([BASE_RUNNER, ...earlier].map((base, i) => {
		const option = new BitWriter();
		option.uint(i, 0);
		option.append(writeRunnerFrom(u, base));
		return option;
	})));
	earlier.push(u);
}

function readRunner(r: BitReader, earlier: Json[]): Json {
	const from = r.uint(0);
	if (from > earlier.length) fail('unknown runner');
	const base = from ? earlier[from - 1] : BASE_RUNNER;
	const u: Json = {};
	const read = (key: string, value: () => unknown) => { u[key] = r.flag() ? value() : base[key]; };
	read('outfitId', () => {
		if (!r.flag()) return '';
		const id = 100000 + r.sint(13);
		return id < 0 || id > MAX_U32 ? fail('not an outfit id') : String(id);
	});
	read('starCount', () => r.int(3));
	read('uniqueLv', () => r.int(3));
	for (const key of STATS) read(key, () => (r.flag() ? r.int(5) * 100 : r.int(11)));
	read('strategy', () => pick(STRATEGIES, r.int(3)));
	for (const key of APTITUDE_KEYS) read(key, () => pick(APTITUDES, r.int(3)));
	read('mood', () => r.int(3) - 2);
	u.skills = readSkillEdit(r, base.skills, u.outfitId);
	u.forcedSkillPositions = {};
	if (r.flag()) {
		const count = r.uint(0);
		if (count > MAX_SKILLS) fail('too many forced positions');
		for (const id of readIds(r, count, u.outfitId)) u.forcedSkillPositions[id] = '';
		for (const id of Object.keys(u.forcedSkillPositions)) u.forcedSkillPositions[id] = r.flag() ? String(r.uint(11)) : readText(r);
		if (r.flag()) u.rosterRating = r.uint(14);
		if (r.flag()) u.fastLearner = r.flag();
	}
	earlier.push(u);
	return u;
}

function writeField(w: BitWriter, f: Json, earlier: Json[]) {
	if (w.flag(f.seed !== undefined)) w.int(f.seed, 32);
	if (w.flag(f.paired !== undefined)) {
		if (typeof f.paired !== 'boolean') fail('unknown value');
		w.flag(f.paired);
	}
	if (w.flag(f.layout !== undefined)) w.int(indexIn(LAYOUTS, f.layout), 2);
	if (w.flag(f.gate !== undefined)) w.int(f.gate === 'auto' ? GATE_AUTO : f.gate < GATE_AUTO ? f.gate : fail('unknown value'), GATE_BITS);
	if (w.flag(f.preset !== undefined)) writeFieldId(w, f.preset);
	if (w.flag(f.team !== undefined)) {
		writeText(w, f.team.name);
		w.int(f.team.runners.length, TEAM_BITS);
		for (const u of f.team.runners) writeRunner(w, u, earlier);
		if (w.flag(f.team.teams !== undefined)) {
			w.int(f.team.teams.length, TEAM_BITS);
			for (const t of f.team.teams) w.int(t, 2);
		}
	}
}

function readField(r: BitReader, earlier: Json[]): Json {
	const f: Json = {};
	if (r.flag()) f.seed = r.int(32);
	if (r.flag()) f.paired = r.flag();
	if (r.flag()) f.layout = pick(LAYOUTS, r.int(2));
	if (r.flag()) {
		const gate = r.int(GATE_BITS);
		f.gate = gate === GATE_AUTO ? 'auto' : gate;
	}
	if (r.flag()) f.preset = readFieldId(r);
	if (r.flag()) {
		f.team = { name: readText(r) };
		f.team.runners = Array.from({ length: r.int(TEAM_BITS) }, () => readRunner(r, earlier));
		if (r.flag()) f.team.teams = Array.from({ length: r.int(TEAM_BITS) }, () => r.int(2));
	}
	return f;
}

function writeTeamMode(w: BitWriter, team: Json, earlier: Json[]) {
	if (!team || typeof team !== 'object') fail('no team');
	const runnersPerTeam = team.runnersPerTeam;
	const teamsPerRace = team.teamsPerRace;
	const racesPerLineup = team.racesPerLineup;
	if (!Number.isInteger(runnersPerTeam) || runnersPerTeam < TEAM_RUNNERS_MIN || runnersPerTeam > TEAM_RUNNERS_MAX) fail('bad team format');
	if (!Number.isInteger(teamsPerRace) || teamsPerRace < TEAM_TEAMS_MIN || teamsPerRace > TEAM_TEAMS_MAX) fail('bad team format');
	if (runnersPerTeam * teamsPerRace > TEAM_FIELD_MAX) fail('bad team format');
	if (!Number.isInteger(racesPerLineup) || racesPerLineup < TEAM_RACES_MIN || racesPerLineup > TEAM_RACES_MAX) fail('bad race count');
	w.int(runnersPerTeam - 1, 4);
	w.int(teamsPerRace - TEAM_TEAMS_MIN, 5);
	w.uint(racesPerLineup - 1, 0);
	if (!Array.isArray(team.teams) || team.teams.length > TEAM_TICKED_MAX) fail('bad teams');
	w.int(team.teams.length, 5);
	for (const t of team.teams) {
		if (!t || typeof t !== 'object') fail('bad team');
		writeText(w, t.name);
		if (!Array.isArray(t.runners) || t.runners.length < TEAM_RUNNERS_MIN || t.runners.length > TEAM_RUNNERS_MAX) fail('bad team');
		w.int(t.runners.length, 4);
		for (const u of t.runners) writeRunner(w, u, earlier);
	}
}

function readTeamMode(r: BitReader, earlier: Json[]): Json {
	const runnersPerTeam = r.int(4) + 1;
	const teamsPerRace = r.int(5) + TEAM_TEAMS_MIN;
	if (runnersPerTeam > TEAM_RUNNERS_MAX || teamsPerRace > TEAM_TEAMS_MAX || runnersPerTeam * teamsPerRace > TEAM_FIELD_MAX) fail('bad team format');
	const racesPerLineup = r.uint(0) + 1;
	if (racesPerLineup > TEAM_RACES_MAX) fail('bad race count');
	const count = r.int(5);
	if (count > TEAM_TICKED_MAX) fail('bad teams');
	const teams: Json[] = [];
	for (let i = 0; i < count; i++) {
		const name = readText(r);
		const runners = r.int(4);
		if (runners < TEAM_RUNNERS_MIN || runners > TEAM_RUNNERS_MAX) fail('bad team');
		teams.push({ name, runners: Array.from({ length: runners }, () => readRunner(r, earlier)) });
	}
	return { runnersPerTeam, teamsPerRace, racesPerLineup, teams };
}

function writeState(w: BitWriter, s: Json, version: 1 | 2 = 1) {
	w.uint(s.courseId, 13);
	for (const key of CONDITIONS) w.int(s[key], 3);
	w.uint(s.samples, 9);
	if (version === 2) {
		if (s.mode !== 'team') fail('team links carry team mode');
		w.flag(true);
		w.int(3, 2);
	} else if (w.flag(s.mode !== undefined)) {
		if (s.mode === 'team') fail('team links use u2');
		w.int(indexIn(MODES, s.mode), 2);
	}
	const earlier: Json[] = [];
	writeRunner(w, s.uma1, earlier);
	writeRunner(w, s.uma2, earlier);
	if (w.flag(s.skillHints !== undefined)) {
		const hints = Object.entries(s.skillHints);
		if (hints.length > MAX_HINTS) fail('too many hints');
		w.uint(hints.length, 3);
		writeIds(w, hints.map((h) => h[0]), '');
		for (const [, level] of hints) w.int(level as number, 3);
	}
	if (w.flag(s.field !== undefined)) writeField(w, s.field, earlier);
	if (version === 2) {
		w.flag(true);
		writeTeamMode(w, s.team, earlier);
	}
}

function readState(r: BitReader, version: 1 | 2 = 1): Json {
	const s: Json = { courseId: r.uint(13) };
	for (const key of CONDITIONS) s[key] = r.int(3);
	s.samples = r.uint(9);
	if (version === 2) {
		if (!r.flag()) fail('team link without mode');
		if (r.int(2) !== 3) fail('not a team link');
		s.mode = 'team';
	} else if (r.flag()) {
		const mode = r.int(2);
		if (mode >= 3) fail('unknown value');
		s.mode = pick(MODES, mode);
	}
	const earlier: Json[] = [];
	s.uma1 = readRunner(r, earlier);
	s.uma2 = readRunner(r, earlier);
	if (r.flag()) {
		const count = r.uint(3);
		if (count > MAX_HINTS) fail('too many hints');
		s.skillHints = {};
		for (const id of readIds(r, count, '')) s.skillHints[id] = r.int(3);
	}
	if (r.flag()) s.field = readField(r, earlier);
	if (version === 2) {
		if (!r.flag()) fail('team link without team');
		s.team = readTeamMode(r, earlier);
	}
	return s;
}

/** CRC-16/CCITT. It catches every change confined to 16 bits in a row, so every single wrong character. */
function crc16(bytes: Uint8Array): number {
	let crc = 0xFFFF;
	for (const b of bytes) {
		crc ^= b << 8;
		for (let i = 0; i < 8; i++) crc = (crc & 0x8000 ? (crc << 1) ^ 0x1021 : crc << 1) & 0xFFFF;
	}
	return crc;
}

/**
 * Bytes that hold a bit stream before its checksum. The total is never a
 * multiple of 3: the last base64url character then has spare zero bits, which
 * makes it a letter or digit, and chat apps drop trailing punctuation from links.
 */
function bodyLength(bits: number): number {
	const n = Math.ceil(bits / 8);
	return (n + 2) % 3 === 0 ? n + 1 : n;
}

function encodeState(state: unknown, version: 1 | 2): Uint8Array | null {
	try {
		const w = new BitWriter();
		writeState(w, state as Json, version);
		const n = bodyLength(w.bits.length);
		if (n + 2 > MAX_BYTES) return null;
		const out = new Uint8Array(n + 2);
		w.bits.forEach((b, i) => { out[i >> 3] |= b << (7 - (i & 7)); });
		const crc = crc16(out.subarray(0, n));
		out[n] = crc >> 8;
		out[n + 1] = crc & 0xFF;
		return out;
	} catch {
		return null;
	}
}

function decodeState(bytes: Uint8Array, version: 1 | 2): Json | null {
	const n = bytes.length - 2;
	if (n < 1 || bytes.length > MAX_BYTES) return null;
	if (crc16(bytes.subarray(0, n)) !== bytes[n] * 256 + bytes[n + 1]) return null;
	try {
		const r = new BitReader(bytes, n * 8);
		const state = readState(r, version);
		if (bodyLength(r.pos) !== n) return null;
		while (r.pos < n * 8) if (r.flag()) return null;
		return state;
	} catch {
		return null;
	}
}

/** The u1 state as bytes, or null when it holds something the format can't. */
export function encodeShareState(state: unknown): Uint8Array | null {
	return encodeState(state, 1);
}

/** The u1 object encodeShareState was given, not validated, or null for damaged bytes. */
export function decodeShareState(bytes: Uint8Array): Json | null {
	return decodeState(bytes, 1);
}

/** The u2 Team-mode state as bytes, or null when it holds something the format can't. */
export function encodeTeamState(state: unknown): Uint8Array | null {
	return encodeState(state, 2);
}

/** The u2 object encodeTeamState was given, not validated, or null for damaged bytes. */
export function decodeTeamState(bytes: Uint8Array): Json | null {
	return decodeState(bytes, 2);
}

const BASE64URL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

/** True for a link in this format, of any version and in any condition. */
export function isShareText(hash: string): boolean {
	return hash.startsWith(FAMILY);
}

function encodeText(state: unknown, version: 1 | 2): string | null {
	const bytes = encodeState(state, version);
	if (!bytes) return null;
	let out = version === 1 ? PREFIX : TEAM_PREFIX_VERSION;
	for (let i = 0; i < bytes.length; i += 3) {
		const v = (bytes[i] << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
		const chars = Math.min(4, bytes.length - i + 1);
		for (let c = 0; c < chars; c++) out += BASE64URL[(v >> (18 - 6 * c)) & 63];
	}
	return out;
}

/**
 * The state as link text, or null when the format can't hold it. Team mode uses
 * u2, every other mode keeps u1.
 */
export function encodeShareText(state: unknown): string | null {
	const team = (state as Json | null)?.mode === 'team';
	return encodeText(state, team ? 2 : 1);
}

/** The object in a link's text, not validated, or null when the text is damaged or of another version. */
export function decodeShareText(text: string): Json | null {
	const prefix = text.startsWith(PREFIX) ? PREFIX : text.startsWith(TEAM_PREFIX_VERSION) ? TEAM_PREFIX_VERSION : null;
	if (prefix === null) return null;
	const chars = text.slice(prefix.length);
	const size = Math.floor(chars.length * 3 / 4);
	if (size > MAX_BYTES || chars.length % 4 === 1) return null;
	const bytes = new Uint8Array(size);
	let buffer = 0, held = 0, n = 0;
	for (const c of chars) {
		const v = BASE64URL.indexOf(c);
		if (v < 0) return null;
		buffer = ((buffer << 6) | v) & 0xFFFF;
		held += 6;
		if (held >= 8) {
			held -= 8;
			bytes[n++] = buffer >> held;
			buffer &= (1 << held) - 1;
		}
	}
	if (buffer !== 0) return null;
	return decodeState(bytes, prefix === PREFIX ? 1 : 2);
}

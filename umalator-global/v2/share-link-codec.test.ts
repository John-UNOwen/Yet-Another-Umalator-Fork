/**
 * Share links: links of every format ever written still load, and the compact
 * format keeps the whole state.
 *
 * The link literals are copies of links people have. If one stops loading, fix
 * the reader, never the literal.
 *
 * Run via: npm run test:share-link
 */
// HorseDefTypes' Record defaults read this esbuild-time constant (see adapter.test.ts).
(globalThis as any).CC_GLOBAL = true;

import test from 'tape';
import { encodeShareState, decodeShareState, encodeTeamState, decodeTeamState, encodeShareText, decodeShareText, isShareText } from './share-link-codec';
import { serializeStateToHash, deserializeStateFromHash, loadSession, parseFieldSettings } from './storage';
import { sameField, parseTeamData, mobRunnerToUma } from './team-presets';
import mobPresets from './engines/globalsim/mob-presets.json';
import { migrateCompareTeamLayout } from './league-teams';

// The reader logs every link it refuses, and these tests feed it thousands.
console.error = () => {};

const json = (v: unknown) => JSON.parse(JSON.stringify(v));
const uma = (over: Record<string, unknown> = {}): any => ({
	outfitId: '', starCount: 3, uniqueLv: 1, speed: 1500, stamina: 1000, power: 1200, guts: 600, wisdom: 1200,
	strategy: 'Senkou', distanceAptitude: 'S', surfaceAptitude: 'A', strategyAptitude: 'A', mood: 2,
	skills: [], forcedSkillPositions: {}, ...over,
});
const state = (over: Record<string, unknown> = {}): any => ({
	courseId: 10506, ground: 1, weather: 1, season: 4, time: 2, samples: 500, uma1: uma(), uma2: uma({ skills: ['200331'] }), ...over,
});

const MOB = uma({ outfitId: '101001', strategy: 'Nige', speed: 1601, skills: ['200331', '200012'], mood: 0 });
/** Something in every part a link can carry. */
const FULL = state({
	courseId: 10611, ground: 2, weather: 3, season: 5, time: 0, samples: 1234,
	uma1: uma({
		outfitId: '100101', starCount: 5, uniqueLv: 4, speed: 1423, skills: ['200512', '100011', '900201', '200331', '200012-1'],
		forcedSkillPositions: { '200331': '1200', '200012-1': '850.5' }, rosterRating: 15230, fastLearner: true,
	}),
	uma2: uma({ strategy: 'Oonige', distanceAptitude: 'G', surfaceAptitude: 'E', strategyAptitude: 'C', mood: -2, skills: ['200331'] }),
	skillHints: { '200012': 5, '200331': 1, '900201': 3 },
	mode: 'optimizer',
	field: {
		seed: 4294967295, paired: false, layout: 'team', gate: 'auto', preset: 'team:abc123xyz',
		team: {
			name: 'Ünï 馬 🐎',
			runners: [MOB, MOB, uma({ speed: 1700 }), MOB, MOB, MOB, MOB, { ...MOB, guts: 777 }],
			teams: [0, 1, 1, 2, 0, 1, 2, 2],
		},
	},
});
/** A link from before the mode, the hints and the field were carried. */
const BARE = state();
/** With FULL, every entry of the codec's lists. */
const ENUMS = state({
	mode: 'skill',
	skillHints: {},
	field: {
		seed: 0, paired: true, layout: 'h2h', gate: 8, preset: 'default',
		team: {
			name: 'enums',
			runners: ['Nige', 'Senkou', 'Sasi', 'Oikomi', 'Oonige', 'Nige', 'Nige', 'Nige'].map((strategy, i) => uma({
				strategy, mood: i % 5 - 2, starCount: i % 5 + 1, uniqueLv: i % 6 + 1,
				distanceAptitude: 'SABCDEFG'[i], surfaceAptitude: 'GFEDCBAS'[i], strategyAptitude: 'ABCDEFGS'[i],
			})),
		},
	},
});
const MOB_FIELD = state({ mode: 'compare', field: { layout: 'mob', gate: 0, preset: 'bare' } });

/** A real-sized setup: two builds, a custom field of near copies, and a career's hints. */
const BUILD_A = uma({
	outfitId: '100301', uniqueLv: 4, speed: 1486, stamina: 925, power: 1203, guts: 1088, wisdom: 1184,
	skills: ['100031', '900051', '200012', '900231', '200362', '200154', '201101', '200492', '201111', '201311', '201321', '201532',
		'201611', '201601', '201702', '201902', '202092', '202032', '202432', '202371', '202531', '202551', '210101'],
});
const BUILD_B = uma({
	outfitId: '106802', uniqueLv: 4, speed: 1400, stamina: 800, guts: 1200, strategy: 'Nige',
	skills: ['900201', '110681', '200012', '200154', '200362', '200172', '200462', '200721', '201101', '201241', '201522', '201271',
		'201601', '201611', '202531', '201661', '202551'],
});
const BUILD_C = { ...BUILD_B, speed: 1381, stamina: 1000, power: 1209, guts: 788, wisdom: 1228, skills: [...BUILD_B.skills, '210101'] };
const REAL_SIZED = state({
	courseId: 10808, samples: 5000, uma1: BUILD_A, uma2: BUILD_B, mode: 'skill',
	skillHints: Object.fromEntries([...new Set([...BUILD_A.skills, ...BUILD_B.skills])].map((id, i) => [id, i % 5 + 1])),
	field: {
		seed: 1604853833, paired: true, layout: 'h2h', gate: 'auto', preset: 'team:my2ye7ktqjvj',
		team: { name: 'Default test field copy (3)', runners: [...Array(5).fill(BUILD_C), BUILD_A, uma({ guts: 1200 }), uma({ guts: 1200 })] },
	},
});

/** The loaded state of a link: what the sender had, plus empty parts for what the link left out. `paired` always loads as true. */
const loaded = (s: any) => {
	const out = { skillHints: {}, field: {}, ...json(s) };
	if ('paired' in out.field) out.field.paired = true;
	return out;
};

const OLD_LINKS: [string, unknown, string][] = [
	['gzip, everything', FULL, 'H4sIAAAAAAAACu2Wy24TMRSGX6X616fI9mQS4l1VIUCqANElysJknGA1Yw%2B%2BENJoXgHxAEjsWCHxEH0adjwC8iTpJUpRRUECKZuRx%2Bfm8%2F0%2Bo1li7JIP%2BmkFyVmfc8LUu2QrSEGYaxXfaA9ZEIJWwVnIkhBNrSEZIai6mekAyUXRI6RaccglXIoTE3NKcMY44yCEqPyxSzZ2GZI1b5M%2BeQfZI4RG61y%2BJ4rOrzZW5dMwRmjcPNfnIr9MUwyQ%2Fbycm1C5emMI0auopwtInGp75hIIlQlR2bE%2BaqKJqdLZls%2BR%2FETd2D3CVYKt7dq5FYhwZmazAPkKgrGSC1DujPHc2ZAx0bUoGCuK9YJxccgxIkycH%2BvqNMe%2FcMFE42zIjNbOErmD6zESD0v2oERL8C5E7V%2BqaOwUkpeiYISJCvFEK28zl%2BiTbjvwYgv8TeTFdeT8Cnm5onc%2F5M%2BdNVO9G%2Fnjncgf7UZ%2BfIn8cJt5ZnU7zbZduz8xNm7wMi66u7YhzS%2BlkkWbC3U1XRNNbc61B2Fi9KzK0aGj0xPD3rA%2FEMOS0Cjj895EzYImzNTCpQiJqFUNwlTFnEyl6EBovA56Y5Xq9ZiL4v3iHLRyl0tYlScIF5%2FsxbeD71%2B%2BHvz4%2FPEDCD5Zq31uemuK8hzdTdI%2B4%2FeX9Nmtgv7mDLEdem4u%2Fa%2BF3YPYBeJuCAZ%2FYrz%2F8hd1L%2F5%2BCvYg9iD%2BWRCDweC%2FADFa%2FV7kOEacOAli3VOM2rb9CVNP5UTpCwAA'],
	['gzip, minimal', BARE, 'H4sIAAAAAAAACt1Qu07EMBD8l6ld5MFd4e5EhUSBdCWisOJNsO7sDd41EYry78g5IQQFH0A3M6ud2dkVA5cs9OBh2%2BbQHA2mzCVVarCQ01fKOxZywgn2zkBDJNjOQFycrySwh6YxKNG1sCu46Bi0OgIGoi7fc0kK2xuUFN4KPb7fLGeiGrRvi7oYkqtnVDrzsgd3lUxFBfZY4RLEc%2FwaiGanNH3A4kzpwgUGPoi6NNBp1qDFU53VO0oe3Q%2F1hG%2BDX3Jk9reGl3C9Cuzzi8HIeSB%2FrsoTS9DASWDXbdurd%2F%2B2Orqm6fsWf71g%2BwR%2FpjeBSQIAAA%3D%3D'],
	['plain, everything', FULL, '~eyJjb3Vyc2VJZCI6MTA2MTEsImdyb3VuZCI6Miwid2VhdGhlciI6Mywic2Vhc29uIjo1LCJ0aW1lIjowLCJzYW1wbGVzIjoxMjM0LCJ1bWExIjp7Im91dGZpdElkIjoiMTAwMTAxIiwic3RhckNvdW50Ijo1LCJ1bmlxdWVMdiI6NCwic3BlZWQiOjE0MjMsInN0YW1pbmEiOjEwMDAsInBvd2VyIjoxMjAwLCJndXRzIjo2MDAsIndpc2RvbSI6MTIwMCwic3RyYXRlZ3kiOiJTZW5rb3UiLCJkaXN0YW5jZUFwdGl0dWRlIjoiUyIsInN1cmZhY2VBcHRpdHVkZSI6IkEiLCJzdHJhdGVneUFwdGl0dWRlIjoiQSIsIm1vb2QiOjIsInNraWxscyI6WyIyMDA1MTIiLCIxMDAwMTEiLCI5MDAyMDEiLCIyMDAzMzEiLCIyMDAwMTItMSJdLCJmb3JjZWRTa2lsbFBvc2l0aW9ucyI6eyIyMDAzMzEiOiIxMjAwIiwiMjAwMDEyLTEiOiI4NTAuNSJ9LCJyb3N0ZXJSYXRpbmciOjE1MjMwLCJmYXN0TGVhcm5lciI6dHJ1ZX0sInVtYTIiOnsib3V0Zml0SWQiOiIiLCJzdGFyQ291bnQiOjMsInVuaXF1ZUx2IjoxLCJzcGVlZCI6MTUwMCwic3RhbWluYSI6MTAwMCwicG93ZXIiOjEyMDAsImd1dHMiOjYwMCwid2lzZG9tIjoxMjAwLCJzdHJhdGVneSI6Ik9vbmlnZSIsImRpc3RhbmNlQXB0aXR1ZGUiOiJHIiwic3VyZmFjZUFwdGl0dWRlIjoiRSIsInN0cmF0ZWd5QXB0aXR1ZGUiOiJDIiwibW9vZCI6LTIsInNraWxscyI6WyIyMDAzMzEiXSwiZm9yY2VkU2tpbGxQb3NpdGlvbnMiOnt9fSwic2tpbGxIaW50cyI6eyIyMDAwMTIiOjUsIjIwMDMzMSI6MSwiOTAwMjAxIjozfSwibW9kZSI6Im9wdGltaXplciIsImZpZWxkIjp7InNlZWQiOjQyOTQ5NjcyOTUsInBhaXJlZCI6ZmFsc2UsImxheW91dCI6InRlYW0iLCJnYXRlIjoiYXV0byIsInByZXNldCI6InRlYW06YWJjMTIzeHl6IiwidGVhbSI6eyJuYW1lIjoiw5xuw68g6aasIPCfkI4iLCJydW5uZXJzIjpbeyJvdXRmaXRJZCI6IjEwMTAwMSIsInN0YXJDb3VudCI6MywidW5pcXVlTHYiOjEsInNwZWVkIjoxNjAxLCJzdGFtaW5hIjoxMDAwLCJwb3dlciI6MTIwMCwiZ3V0cyI6NjAwLCJ3aXNkb20iOjEyMDAsInN0cmF0ZWd5IjoiTmlnZSIsImRpc3RhbmNlQXB0aXR1ZGUiOiJTIiwic3VyZmFjZUFwdGl0dWRlIjoiQSIsInN0cmF0ZWd5QXB0aXR1ZGUiOiJBIiwibW9vZCI6MCwic2tpbGxzIjpbIjIwMDMzMSIsIjIwMDAxMiJdLCJmb3JjZWRTa2lsbFBvc2l0aW9ucyI6e319LHsib3V0Zml0SWQiOiIxMDEwMDEiLCJzdGFyQ291bnQiOjMsInVuaXF1ZUx2IjoxLCJzcGVlZCI6MTYwMSwic3RhbWluYSI6MTAwMCwicG93ZXIiOjEyMDAsImd1dHMiOjYwMCwid2lzZG9tIjoxMjAwLCJzdHJhdGVneSI6Ik5pZ2UiLCJkaXN0YW5jZUFwdGl0dWRlIjoiUyIsInN1cmZhY2VBcHRpdHVkZSI6IkEiLCJzdHJhdGVneUFwdGl0dWRlIjoiQSIsIm1vb2QiOjAsInNraWxscyI6WyIyMDAzMzEiLCIyMDAwMTIiXSwiZm9yY2VkU2tpbGxQb3NpdGlvbnMiOnt9fSx7Im91dGZpdElkIjoiIiwic3RhckNvdW50IjozLCJ1bmlxdWVMdiI6MSwic3BlZWQiOjE3MDAsInN0YW1pbmEiOjEwMDAsInBvd2VyIjoxMjAwLCJndXRzIjo2MDAsIndpc2RvbSI6MTIwMCwic3RyYXRlZ3kiOiJTZW5rb3UiLCJkaXN0YW5jZUFwdGl0dWRlIjoiUyIsInN1cmZhY2VBcHRpdHVkZSI6IkEiLCJzdHJhdGVneUFwdGl0dWRlIjoiQSIsIm1vb2QiOjIsInNraWxscyI6W10sImZvcmNlZFNraWxsUG9zaXRpb25zIjp7fX0seyJvdXRmaXRJZCI6IjEwMTAwMSIsInN0YXJDb3VudCI6MywidW5pcXVlTHYiOjEsInNwZWVkIjoxNjAxLCJzdGFtaW5hIjoxMDAwLCJwb3dlciI6MTIwMCwiZ3V0cyI6NjAwLCJ3aXNkb20iOjEyMDAsInN0cmF0ZWd5IjoiTmlnZSIsImRpc3RhbmNlQXB0aXR1ZGUiOiJTIiwic3VyZmFjZUFwdGl0dWRlIjoiQSIsInN0cmF0ZWd5QXB0aXR1ZGUiOiJBIiwibW9vZCI6MCwic2tpbGxzIjpbIjIwMDMzMSIsIjIwMDAxMiJdLCJmb3JjZWRTa2lsbFBvc2l0aW9ucyI6e319LHsib3V0Zml0SWQiOiIxMDEwMDEiLCJzdGFyQ291bnQiOjMsInVuaXF1ZUx2IjoxLCJzcGVlZCI6MTYwMSwic3RhbWluYSI6MTAwMCwicG93ZXIiOjEyMDAsImd1dHMiOjYwMCwid2lzZG9tIjoxMjAwLCJzdHJhdGVneSI6Ik5pZ2UiLCJkaXN0YW5jZUFwdGl0dWRlIjoiUyIsInN1cmZhY2VBcHRpdHVkZSI6IkEiLCJzdHJhdGVneUFwdGl0dWRlIjoiQSIsIm1vb2QiOjAsInNraWxscyI6WyIyMDAzMzEiLCIyMDAwMTIiXSwiZm9yY2VkU2tpbGxQb3NpdGlvbnMiOnt9fSx7Im91dGZpdElkIjoiMTAxMDAxIiwic3RhckNvdW50IjozLCJ1bmlxdWVMdiI6MSwic3BlZWQiOjE2MDEsInN0YW1pbmEiOjEwMDAsInBvd2VyIjoxMjAwLCJndXRzIjo2MDAsIndpc2RvbSI6MTIwMCwic3RyYXRlZ3kiOiJOaWdlIiwiZGlzdGFuY2VBcHRpdHVkZSI6IlMiLCJzdXJmYWNlQXB0aXR1ZGUiOiJBIiwic3RyYXRlZ3lBcHRpdHVkZSI6IkEiLCJtb29kIjowLCJza2lsbHMiOlsiMjAwMzMxIiwiMjAwMDEyIl0sImZvcmNlZFNraWxsUG9zaXRpb25zIjp7fX0seyJvdXRmaXRJZCI6IjEwMTAwMSIsInN0YXJDb3VudCI6MywidW5pcXVlTHYiOjEsInNwZWVkIjoxNjAxLCJzdGFtaW5hIjoxMDAwLCJwb3dlciI6MTIwMCwiZ3V0cyI6NjAwLCJ3aXNkb20iOjEyMDAsInN0cmF0ZWd5IjoiTmlnZSIsImRpc3RhbmNlQXB0aXR1ZGUiOiJTIiwic3VyZmFjZUFwdGl0dWRlIjoiQSIsInN0cmF0ZWd5QXB0aXR1ZGUiOiJBIiwibW9vZCI6MCwic2tpbGxzIjpbIjIwMDMzMSIsIjIwMDAxMiJdLCJmb3JjZWRTa2lsbFBvc2l0aW9ucyI6e319LHsib3V0Zml0SWQiOiIxMDEwMDEiLCJzdGFyQ291bnQiOjMsInVuaXF1ZUx2IjoxLCJzcGVlZCI6MTYwMSwic3RhbWluYSI6MTAwMCwicG93ZXIiOjEyMDAsImd1dHMiOjc3Nywid2lzZG9tIjoxMjAwLCJzdHJhdGVneSI6Ik5pZ2UiLCJkaXN0YW5jZUFwdGl0dWRlIjoiUyIsInN1cmZhY2VBcHRpdHVkZSI6IkEiLCJzdHJhdGVneUFwdGl0dWRlIjoiQSIsIm1vb2QiOjAsInNraWxscyI6WyIyMDAzMzEiLCIyMDAwMTIiXSwiZm9yY2VkU2tpbGxQb3NpdGlvbnMiOnt9fV0sInRlYW1zIjpbMCwxLDEsMiwwLDEsMiwyXX19fQ%3D%3D'],
	['plain, minimal', BARE, '~eyJjb3Vyc2VJZCI6MTA1MDYsImdyb3VuZCI6MSwid2VhdGhlciI6MSwic2Vhc29uIjo0LCJ0aW1lIjoyLCJzYW1wbGVzIjo1MDAsInVtYTEiOnsib3V0Zml0SWQiOiIiLCJzdGFyQ291bnQiOjMsInVuaXF1ZUx2IjoxLCJzcGVlZCI6MTUwMCwic3RhbWluYSI6MTAwMCwicG93ZXIiOjEyMDAsImd1dHMiOjYwMCwid2lzZG9tIjoxMjAwLCJzdHJhdGVneSI6IlNlbmtvdSIsImRpc3RhbmNlQXB0aXR1ZGUiOiJTIiwic3VyZmFjZUFwdGl0dWRlIjoiQSIsInN0cmF0ZWd5QXB0aXR1ZGUiOiJBIiwibW9vZCI6Miwic2tpbGxzIjpbXSwiZm9yY2VkU2tpbGxQb3NpdGlvbnMiOnt9fSwidW1hMiI6eyJvdXRmaXRJZCI6IiIsInN0YXJDb3VudCI6MywidW5pcXVlTHYiOjEsInNwZWVkIjoxNTAwLCJzdGFtaW5hIjoxMDAwLCJwb3dlciI6MTIwMCwiZ3V0cyI6NjAwLCJ3aXNkb20iOjEyMDAsInN0cmF0ZWd5IjoiU2Vua291IiwiZGlzdGFuY2VBcHRpdHVkZSI6IlMiLCJzdXJmYWNlQXB0aXR1ZGUiOiJBIiwic3RyYXRlZ3lBcHRpdHVkZSI6IkEiLCJtb29kIjoyLCJza2lsbHMiOlsiMjAwMzMxIl0sImZvcmNlZFNraWxsUG9zaXRpb25zIjp7fX19'],
];

const NEW_LINKS: [string, unknown, string][] = [
	['everything', FULL, 'u1SXNOhtLeDK1WP1MwA1VSmAGgBckbSI--4Tlhvv5YKnDVgua_b9qud4Z-3EVtZYFfjppf_____0_qDQ4BVur-_uHON2HXkHTTVhB4T8hHIfPpFkEIiZotJwQAAiRxCRkiAAEQAAiAAEQAAiATCQFQLDSNPw'],
	['minimal', BARE, 'u1SQomL9EnfqZgEgABTxywENs'],
	['every list entry', ENUMS, 'u1SQomL9LJ36mYBIAAU8ctjAAAAAPUa1Zd3XbzQkgQ9CSqAnqlIsFVt0kzAXeZaTdBmXpEOA2uJKAjnyjFAj4ggAD3Tg'],
	['a built-in field', MOB_FIELD, 'u1SQomL9JJ36mYBIAAU8cslg6xmA'],
	['real-sized', REAL_SIZED, 'u1SjgmIViL4lornTnaWdEClAAGKqqqqqqqc0BcyYnoGeCHw_MFQQqsIQSgiYjyTKUIQP49x0D5OAqAHb4Wqkhu0bNmyAkwIGGUlXXwSktAD1CezRDBhRAzIvU6hZEoa17AKdpMM5SP4pF4SUbxKMJeaEoQlKIVKcmkQgwnwVd9KNUAdvrnNavGsmptSGmqNUtWFNSa_UECT7-rdCquH2luZJ-rRMubD12dEHTLz6IM2nLsyIMe_h5QKGalDFWXVS5mKUzAEJ5G7qIAARAACIAARAACQABSd-oAQoAAgADc2w'],
];

/** A Team-mode state with a format, a race count and two ticked teams. */
const TEAM_STATE = state({
	mode: 'team',
	field: { seed: 123456, paired: false, layout: 'mob', gate: 'auto', preset: 'default' },
	team: {
		runnersPerTeam: 3, teamsPerRace: 3, racesPerLineup: 500,
		teams: [
			{ name: 'Your team', runners: [uma({ outfitId: '100101', skills: ['200331'] }), uma({ speed: 1401, strategy: 'Nige' }), uma({ speed: 1302, strategy: 'Sasi' })] },
			{ name: 'Rival A', runners: [uma({ speed: 1201 }), uma({ speed: 1202 }), uma({ speed: 1203 })] },
		],
	},
});

const TEAM_LINKS: [string, unknown, string][] = [
	['team state', TEAM_STATE, 'u2SQomL9PJ36mYBIAAU8cswAB4kCv-kggH0FlZ39eSDplw7TfBlAAJCryEAkKiwUCupae2HYggmhSxACQpZABIUswAgADrvA'],
];

test('older links load as before, percent-encoded or not', async (t) => {
	for (const [name, sent, link] of OLD_LINKS) {
		t.deepEqual(json(await deserializeStateFromHash(link)), loaded(sent), name);
		t.deepEqual(json(await deserializeStateFromHash(decodeURIComponent(link))), loaded(sent), `${name}, decoded`);
	}
	t.end();
});

test('compact links keep their exact text and load', async (t) => {
	for (const [name, sent, link] of NEW_LINKS) {
		t.equal(await serializeStateToHash(sent as any), link, `${name}: text`);
		t.deepEqual(json(await deserializeStateFromHash(link)), loaded(sent), `${name}: state`);
	}
	t.end();
});

test('links with paired off load as paired, and re-share as paired', async (t) => {
	const off = [...OLD_LINKS, ...NEW_LINKS, ...TEAM_LINKS].filter(([, sent]) => (sent as any).field?.paired === false);
	t.ok(off.some(([, , link]) => link.startsWith('H4sI')) && off.some(([, , link]) => link.startsWith('~'))
		&& off.some(([, , link]) => link.startsWith('u1')) && off.some(([, , link]) => link.startsWith('u2')), 'every format is covered');
	for (const [name, , link] of off) {
		const back = (await deserializeStateFromHash(link))!;
		t.equal(back.field!.paired, true, `${name}: loads as paired`);
		const again = await serializeStateToHash(back);
		t.equal((decodeShareText(again) as any).field.paired, true, `${name}: the new link says paired`);
	}
	t.end();
});

test('Team links use u2 and other modes keep u1', (t) => {
	t.equal(encodeShareText(TEAM_STATE)!.slice(0, 2), 'u2');
	t.ok(/^u2[A-Za-z0-9_-]*[A-Za-z0-9]$/.test(encodeShareText(TEAM_STATE)!));
	t.equal(encodeShareText({ ...TEAM_STATE, team: undefined }), null, 'a Team-mode state without team data cannot use u2');
	t.equal(encodeShareState(TEAM_STATE), null, 'the u1 writer refuses Team mode');
	t.equal(encodeTeamState({ ...TEAM_STATE, mode: 'compare' }), null, 'the u2 writer refuses other modes');
	t.equal(decodeShareState(encodeTeamState(TEAM_STATE)!), null, 'the u1 reader refuses a u2 body');
	t.equal(decodeTeamState(encodeShareState(FULL)!), null, 'the u2 reader refuses a u1 body');
	t.deepEqual(json(decodeShareText(encodeShareText(TEAM_STATE)!)), json(TEAM_STATE), 'u2 text round-trips');
	t.end();
});

test('pinned Team links load and write the same text', async (t) => {
	for (const [name, sent, link] of TEAM_LINKS) {
		t.equal(await serializeStateToHash(sent as any), link, `${name}: text`);
		t.deepEqual(json(await deserializeStateFromHash(link)), loaded(sent), `${name}: state`);
	}
	t.end();
});

test('Team link round-trips every format and team size', (t) => {
	const team = (name: string, count: number) => ({
		name,
		runners: Array.from({ length: count }, (_, i) => uma({ speed: 1000 + i * 10, skills: i % 2 ? ['200331', '100011'] : [] })),
	});
	const cases: [string, any][] = [
		['no ticked teams', state({ mode: 'team', team: { runnersPerTeam: 3, teamsPerRace: 3, racesPerLineup: 500, teams: [] } })],
		['one team of one uma', state({ mode: 'team', team: { runnersPerTeam: 1, teamsPerRace: 2, racesPerLineup: 1, teams: [team('Solo', 1)] } })],
		['18 ticked teams of 1', state({ mode: 'team', team: { runnersPerTeam: 1, teamsPerRace: 18, racesPerLineup: 10000, teams: Array.from({ length: 18 }, (_, i) => team(`T${i}`, 1)) } })],
		['2 teams of 9', state({ mode: 'team', team: { runnersPerTeam: 9, teamsPerRace: 2, racesPerLineup: 500, teams: [team('A', 9), team('B', 9)] } })],
		['18 teams of 9 sits out', state({ mode: 'team', team: { runnersPerTeam: 1, teamsPerRace: 2, racesPerLineup: 500, teams: Array.from({ length: 18 }, (_, i) => team(`T${i}`, 9)) } })],
		['unicode names', state({ mode: 'team', team: { runnersPerTeam: 2, teamsPerRace: 2, racesPerLineup: 500, teams: [team('Ünï 馬 🐎', 2), team('', 1)] } })],
		['forced positions and hints', state({
			mode: 'team', skillHints: { '200331': 3 },
			team: { runnersPerTeam: 2, teamsPerRace: 2, racesPerLineup: 7, teams: [{ name: 'A', runners: [uma({ forcedSkillPositions: { '200331': '1200' }, fastLearner: true, rosterRating: 1234 }), uma()] }] },
		})],
	];
	for (const [name, s] of cases) {
		const text = encodeShareText(s);
		t.ok(text && /^u2[A-Za-z0-9_-]*[A-Za-z0-9]$/.test(text), `${name}: u2 text`);
		t.deepEqual(json(decodeShareText(text!)), json(s), `${name}: same JSON`);
	}
	t.end();
});

test('Team links are validated as untrusted input', async (t) => {
	const bad = [
		['a bad runner', state({ mode: 'team', team: { runnersPerTeam: 1, teamsPerRace: 2, racesPerLineup: 500, teams: [{ name: 'x', runners: [{ speed: 'fast' }] }] } })],
		['zero runners in a team', state({ mode: 'team', team: { runnersPerTeam: 1, teamsPerRace: 2, racesPerLineup: 500, teams: [{ name: 'x', runners: [] }] } })],
		['ten runners in a team', state({ mode: 'team', team: { runnersPerTeam: 1, teamsPerRace: 2, racesPerLineup: 500, teams: [{ name: 'x', runners: Array.from({ length: 10 }, () => uma()) }] } })],
		['19 ticked teams', state({ mode: 'team', team: { runnersPerTeam: 1, teamsPerRace: 2, racesPerLineup: 500, teams: Array.from({ length: 19 }, (_, i) => ({ name: `T${i}`, runners: [uma()] })) } })],
		['format over 18 racers', state({ mode: 'team', team: { runnersPerTeam: 9, teamsPerRace: 3, racesPerLineup: 500, teams: [{ name: 'x', runners: [uma()] }] } })],
		['zero races per lineup', state({ mode: 'team', team: { runnersPerTeam: 1, teamsPerRace: 2, racesPerLineup: 0, teams: [{ name: 'x', runners: [uma()] }] } })],
		['missing team block', state({ mode: 'team' })],
	];
	for (const [name, s] of bad) {
		const link = await serializeStateToHash(s as any);
		t.equal(await deserializeStateFromHash(link), null, name);
	}
	t.end();
});

test('old Compare Team-layout links and sessions migrate to three teams', async (t) => {
	const fieldRunners = ((mobPresets as any).default.runners as any[]).map((r, i) => ({ ...mobRunnerToUma(r), speed: 1000 + i }));
	const oldLinkState = state({
		mode: 'compare',
		uma1: uma({ speed: 900 }),
		field: {
			layout: 'team', gate: 'auto', preset: 'team:abc123xyz',
			team: { name: 'Shared field', runners: fieldRunners, teams: [0, 0, 1, 1, 1, 2, 2, 2] },
		},
	});
	const link = await serializeStateToHash(oldLinkState);
	t.ok(link.startsWith('u1'), 'an old Compare link stays u1');
	const back = (await deserializeStateFromHash(link))!;
	t.equal(back.mode, 'compare');
	t.equal(back.field!.layout, 'team');
	const migrated = migrateCompareTeamLayout(back.field!.team as any, false, back.uma1, [])!;
	t.equal(migrated.ticked.length, 3);
	t.deepEqual(migrated.teams.map((x) => x.runners.length), [3, 3, 3]);
	t.equal(migrated.teams[0].runners[0].speed, 900, 'Uma 1 leads the first team');
	t.deepEqual(migrated.teams[0].runners.slice(1).map((u) => u.speed), [1000, 1001], 'its two teammates are the row team');
	t.deepEqual(migrated.format, { runnersPerTeam: 3, teamsPerRace: 3, racesPerLineup: 500 });
	const again = migrateCompareTeamLayout(back.field!.team as any, false, back.uma1, migrated.teams)!;
	t.equal(again.added, 0, 'reopening the link adds no teams');
	t.deepEqual(again.ticked, migrated.ticked);

	const mem = new Map<string, string>();
	const g = globalThis as any;
	const saved = g.localStorage;
	g.localStorage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => { mem.set(k, v); } };
	try {
		mem.set('umalator_v2_session', JSON.stringify({
			courseId: 10506, ground: 1, weather: 1, season: 4, time: 2, samples: 500, mode: 'compare',
			uma1: uma({ speed: 901 }), uma2: uma(),
			field: { seed: 5, layout: 'team', gate: 'auto', preset: 'default' },
		}));
		const session = loadSession()!;
		t.equal(session.mode, 'compare');
		t.equal(session.field!.layout, 'team');
		const builtin = { runners: ((mobPresets as any).default.runners as any[]).map((r) => mobRunnerToUma(r)) };
		const fromSession = migrateCompareTeamLayout(builtin, false, session.uma1, [])!;
		t.equal(fromSession.ticked.length, 3);
		t.deepEqual(fromSession.teams.map((x) => x.runners.length), [3, 3, 3]);
		t.equal(fromSession.teams[0].runners[0].speed, 901, 'the session Uma 1 leads its team');
		t.deepEqual(fromSession.ticked.length, 3);
		const sessionAgain = migrateCompareTeamLayout(builtin, false, session.uma1, fromSession.teams)!;
		t.equal(sessionAgain.added, 0, 'reloading the session adds no teams');
	} finally {
		g.localStorage = saved;
	}
	t.equal(parseFieldSettings(JSON.parse('{"layout":"team"}')).layout, 'team', 'old layout parses for migration');
	t.end();
});

test('a cut-off Team link or one wrong character never loads', async (t) => {
	for (const [name, , link] of TEAM_LINKS) {
		for (let n = 0; n < link.length; n++) t.equal(await deserializeStateFromHash(link.slice(0, n)), null, `${name} at ${n}`);
		const chars = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'];
		for (let i = 0; i < link.length; i++) {
			const wrong = link.slice(0, i) + (link[i] === 'A' ? 'B' : 'A') + link.slice(i + 1);
			t.equal(await deserializeStateFromHash(wrong), null, `${name} wrong at ${i}`);
			for (const c of chars.slice(0, 8)) if (c !== link[i] && decodeShareText(link.slice(0, i) + c + link.slice(i + 1))) t.fail(`${name}: ${c} at ${i}`);
		}
	}
	t.end();
});

test('hostile u2 bytes with a valid checksum are refused or bounded', (t) => {
	const rnd = randomFrom(11);
	let nonNull = 0;
	for (let i = 0; i < 2000; i++) {
		const body = Uint8Array.from({ length: Math.floor(rnd() * 120) }, () => Math.floor(rnd() * 256));
		const s = decodeTeamState(withChecksum(body));
		if (s) {
			nonNull++;
			t.ok(JSON.stringify(s).length < 200000, 'bounded size');
		}
	}
	for (const fill of [0, 255]) t.equal(decodeTeamState(withChecksum(new Uint8Array(30000).fill(fill))), null, `30000 bytes of ${fill}`);
	t.equal(decodeTeamState(new Uint8Array(10_000_000)), null, 'a huge input');
	t.ok(nonNull >= 0);
	t.end();
});

test('compact links load without DecompressionStream', async (t) => {
	const g = globalThis as any, saved = [g.CompressionStream, g.DecompressionStream];
	g.CompressionStream = g.DecompressionStream = undefined;
	try {
		const link = await serializeStateToHash(FULL);
		t.ok(isShareText(link));
		t.deepEqual(json(await deserializeStateFromHash(link)), loaded(FULL));
	} finally {
		[g.CompressionStream, g.DecompressionStream] = saved;
	}
	t.end();
});

/** Fails unless the compact format holds the state and gives back the same JSON. */
function roundTrip(s: any): string | null {
	const text = encodeShareText(s);
	if (!text) return 'not encoded';
	if (!/^u1[A-Za-z0-9_-]*[A-Za-z0-9]$/.test(text)) return `bad characters: ${text}`;
	const back = decodeShareText(text)!;
	const maps = (v: any) => JSON.stringify([v.skillHints, v.uma1.forcedSkillPositions, v.uma2.forcedSkillPositions]);
	try {
		require('assert').deepStrictEqual(back, s);
	} catch (e) {
		return `differs: ${JSON.stringify(s)}`;
	}
	return maps(back) === maps(s) ? null : 'map order differs';
}

test('every part of a state survives', (t) => {
	const cases: [string, any][] = [
		['skill order', state({ uma1: uma({ skills: ['202551', '200012', '900201', '200011', '110681', '100301211', '200012'] }) })],
		['the same skills in another order', state({ uma1: uma({ skills: ['200012', '200331', '201101'] }), uma2: uma({ skills: ['201101', '200012', '200331'] }) })],
		['skill id suffixes', state({ uma1: uma({ skills: ['200012-0', '200012-1', '200012', '4294967295-4294967295', '0-7'] }) })],
		['an evolved skill of the outfit', state({ uma1: uma({ outfitId: '106802', skills: ['106802111', '106802211'] }) })],
		['forced positions', state({ uma1: uma({ forcedSkillPositions: { '200012': '0', '200331': '01200', '201101': ' 12.5m é', '200012-1': '', '200011-2': '4294967296' } }) })],
		['Fast Learner true', state({ uma1: uma({ fastLearner: true }) })],
		['Fast Learner false', state({ uma1: uma({ fastLearner: false }) })],
		['roster rating', state({ uma1: uma({ rosterRating: 0 }), uma2: uma({ rosterRating: 4294967295 }) })],
		['outfits', state({ uma1: uma({ outfitId: '100101' }), uma2: uma({ outfitId: '1' }) })],
		['stat limits', state({ uma1: uma({ speed: 1, stamina: 2000, power: 1999, guts: 100, wisdom: 0 }) })],
		['samples limits', state({ samples: 1 })],
		['a million samples', state({ samples: 1000000 })],
		['empty hints', state({ skillHints: {} })],
		['hints', state({ skillHints: { '200011': 1, '200012': 5, '900201': 0, '200012-1': 7 } })],
		['empty field', state({ field: {} })],
		['no team tags', state({ field: { team: { name: '', runners: [] } } })],
		['a byte order mark in a name', state({ field: { team: { name: '\uFEFFx\0', runners: [] } } })],
		['60 emoji', state({ field: { team: { name: '🐎'.repeat(30), runners: [] } } })],
	];
	for (const mode of ['compare', 'skill', 'optimizer']) cases.push([`mode ${mode}`, state({ mode })]);
	for (const gate of ['auto', 0, 1, 2, 3, 4, 5, 6, 7, 8, 17]) cases.push([`gate ${gate}`, state({ field: { gate } })]);
	for (const layout of ['team', 'mob', 'h2h']) cases.push([`layout ${layout}`, state({ field: { layout } })]);
	for (const seed of [0, 1, 4294967295]) cases.push([`seed ${seed}`, state({ field: { seed } })]);
	for (const paired of [true, false]) cases.push([`paired ${paired}`, state({ field: { paired } })]);
	for (const preset of ['bare', 'default', '', 'team:', 'team:a', 'team:0z', 'team:000', 'team:my2ye7ktqjvj', 'team:A', 'team:' + 'z'.repeat(33), 'a later field'])
		cases.push([`field "${preset}"`, state({ field: { preset } })]);
	for (const [name, s] of cases) t.equal(roundTrip(s), null, name);
	t.end();
});

test('a shared field still matches the saved one', async (t) => {
	const back = await deserializeStateFromHash(await serializeStateToHash(FULL));
	t.ok(sameField(parseTeamData(back!.field!.team)!, parseTeamData(FULL.field.team)!));
	t.end();
});

/** Mulberry32: the same numbers on every run. */
function randomFrom(seed: number): () => number {
	return () => {
		seed = (seed + 0x6D2B79F5) | 0;
		let x = Math.imul(seed ^ (seed >>> 15), 1 | seed);
		x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
		return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
	};
}

test('4000 random states survive', (t) => {
	const rnd = randomFrom(20261228);
	const int = (lo: number, hi: number) => lo + Math.floor(rnd() * (hi - lo + 1));
	const chance = (p: number) => rnd() < p;
	const of = <T>(list: T[]): T => list[int(0, list.length - 1)];
	const list = <T>(n: number, make: () => T): T[] => Array.from({ length: n }, make);
	const skill = () => {
		const id = of([() => int(200001, 202600), () => int(900001, 901200), () => int(100001, 130000), () => int(100101, 113002) * 1000 + of([111, 211]), () => int(0, 4294967295)])();
		return chance(0.05) ? `${id}-${int(0, 12)}` : String(id);
	};
	const text = () => list(int(0, 20), () => of(['a', 'Z', ' ', '"', 'é', '馬', '🐎', '\n'])).join('');
	const map = (value: () => unknown) => Object.fromEntries(list(int(0, 6), () => [skill(), value()]));
	const runner = (earlier: any[]) => {
		const u: any = earlier.length && chance(0.5) ? json(of(earlier)) : uma({
			outfitId: chance(0.2) ? '' : String(int(100101, 113002)), starCount: int(1, 5), uniqueLv: int(1, 6), mood: int(-2, 2),
			strategy: of(['Nige', 'Senkou', 'Sasi', 'Oikomi', 'Oonige']),
			distanceAptitude: of([...'SABCDEFG']), surfaceAptitude: of([...'SABCDEFG']), strategyAptitude: of([...'SABCDEFG']),
			skills: list(int(0, 40), skill),
		});
		for (const key of ['speed', 'stamina', 'power', 'guts', 'wisdom']) if (chance(0.3)) u[key] = int(1, 2000);
		if (chance(0.3)) u.skills.splice(int(0, u.skills.length), int(0, 3), ...list(int(0, 3), skill));
		if (chance(0.1)) u.skills.reverse();
		if (chance(0.2)) u.forcedSkillPositions = map(() => (chance(0.7) ? String(int(0, 3600)) : text()));
		if (chance(0.2)) u.rosterRating = int(0, 40000);
		if (chance(0.2)) u.fastLearner = chance(0.8);
		earlier.push(u);
		return u;
	};
	const bad: string[] = [];
	for (let i = 0; i < 4000; i++) {
		const earlier: any[] = [];
		const s: any = {
			courseId: int(10101, 11502), ground: int(1, 4), weather: int(1, 4), season: int(1, 5), time: int(0, 4), samples: int(1, 1000000),
			uma1: runner(earlier), uma2: runner(earlier),
		};
		if (chance(0.7)) s.skillHints = map(() => int(1, 5));
		if (chance(0.7)) s.mode = of(['compare', 'skill', 'optimizer']);
		if (chance(0.8)) {
			s.field = {};
			if (chance(0.8)) s.field.seed = int(0, 4294967295);
			if (chance(0.8)) s.field.paired = chance(0.5);
			if (chance(0.8)) s.field.layout = of(['team', 'mob', 'h2h']);
			if (chance(0.8)) s.field.gate = chance(0.4) ? 'auto' : int(0, 17);
			if (chance(0.8)) s.field.preset = of(['bare', 'default', text(), `team:${int(0, 2 ** 50).toString(36)}`]);
			if (chance(0.5)) {
				s.field.team = { name: text(), runners: list(int(1, 17), () => runner(earlier)) };
				if (chance(0.5)) s.field.team.teams = list(8, () => int(0, 2));
			}
		}
		const problem = roundTrip(s);
		if (problem) bad.push(`#${i} ${problem}`);
	}
	t.deepEqual(bad.slice(0, 3), []);
	t.end();
});

test('a state the format cannot hold goes into the older format, unchanged', async (t) => {
	const cases: [string, any][] = [
		['a key the format does not know', state({ extra: 1 })],
		['a runner key it does not know', state({ uma1: uma({ extra: 1 }) })],
		['a stat above 2047', state({ uma1: uma({ speed: 5000 }) })],
		['a fractional stat', state({ uma1: uma({ speed: 1200.5 }) })],
		['a fractional rating', state({ uma1: uma({ rosterRating: 1.5 }) })],
		['an outfit id that is not a number', state({ uma1: uma({ outfitId: '0100101' }) })],
		['a skill id that is not a number', state({ uma1: uma({ skills: ['200012-x'] }) })],
		['300 skills', state({ uma1: uma({ skills: Array(300).fill('200012') }) })],
		['half a surrogate pair', state({ field: { team: { name: '\uD83D', runners: [] } } })],
		['32 field runners', state({ field: { team: { name: 'x', runners: Array(32).fill(MOB) } } })],
		['a hint level above 7', state({ skillHints: { '200012': 9 } })],
		['a missing part', { ...state(), samples: undefined }],
	];
	const { gunzipSync } = require('zlib');
	for (const [name, s] of cases) {
		const link = await serializeStateToHash(s);
		t.ok(link.startsWith('H4sI'), `${name}: gzip`);
		t.equal(gunzipSync(Buffer.from(decodeURIComponent(link), 'base64')).toString(), JSON.stringify(s), `${name}: same JSON`);
	}
	t.end();
});

test('a cut-off link never loads', async (t) => {
	const loads: string[] = [];
	for (const [name, , link] of NEW_LINKS) {
		for (let n = 0; n < link.length; n++) if (await deserializeStateFromHash(link.slice(0, n))) loads.push(`${name} at ${n}`);
	}
	t.deepEqual(loads, []);
	t.end();
});

test('a wrong or extra character never loads', async (t) => {
	const loads: string[] = [];
	const chars = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_', '%', '~', '=', ' ', 'é'];
	for (const [name, , link] of NEW_LINKS.slice(0, 3)) {
		for (let i = 0; i < link.length; i++) {
			for (const c of chars) if (c !== link[i] && decodeShareText(link.slice(0, i) + c + link.slice(i + 1))) loads.push(`${name}: ${c} at ${i}`);
			const wrong = link.slice(0, i) + (link[i] === 'A' ? 'B' : 'A') + link.slice(i + 1);
			if (await deserializeStateFromHash(wrong)) loads.push(`${name}: at ${i}`);
		}
		for (const c of chars) if (await deserializeStateFromHash(link + c)) loads.push(`${name}: ${c} appended`);
	}
	t.deepEqual(loads, []);
	t.equal(await deserializeStateFromHash('u2' + NEW_LINKS[0][2].slice(2)), null, 'a later version');
	t.end();
});

function withChecksum(body: Uint8Array): Uint8Array {
	let crc = 0xFFFF;
	for (const b of body) {
		crc ^= b << 8;
		for (let i = 0; i < 8; i++) crc = (crc & 0x8000 ? (crc << 1) ^ 0x1021 : crc << 1) & 0xFFFF;
	}
	return Uint8Array.from([...body, crc >> 8, crc & 0xFF]);
}

test('hostile bytes with a valid checksum are refused or small', (t) => {
	const rnd = randomFrom(7);
	const good = encodeShareState(FULL)!.slice(0, -2);
	t.ok(decodeShareState(withChecksum(good)), 'the checksum here is the codec\'s');
	t.notOk(decodeShareState(withChecksum(Uint8Array.from([...good, 0, 0, 0]))), 'trailing zero bytes');
	let largest = 0, slowest = 0;
	for (let i = 0; i < 20000; i++) {
		let body: Uint8Array;
		if (i % 2) {
			body = good.slice();
			for (let n = 0; n < 1 + i % 4; n++) body[Math.floor(rnd() * body.length)] ^= 1 << Math.floor(rnd() * 8);
		} else body = Uint8Array.from({ length: 1 + Math.floor(rnd() * 200) }, () => Math.floor(rnd() * 256));
		const start = Date.now();
		const s = decodeShareState(withChecksum(body));
		slowest = Math.max(slowest, Date.now() - start);
		if (s) largest = Math.max(largest, JSON.stringify(s).length);
	}
	t.ok(largest < 100000, `largest result ${largest} characters`);
	t.ok(slowest < 1000, `slowest ${slowest} ms`);
	for (const fill of [0, 255]) t.notOk(decodeShareState(withChecksum(new Uint8Array(30000).fill(fill))), `30000 bytes of ${fill}`);
	t.notOk(decodeShareState(new Uint8Array(10_000_000)), 'a huge input');
	t.end();
});

test('size', (t) => {
	const size = (s: unknown) => encodeShareText(json(s))!.length;
	t.ok(size(BARE) <= 30, `minimal: ${size(BARE)}`);
	t.ok(size(REAL_SIZED) <= 400, `real-sized: ${size(REAL_SIZED)}`);
	t.end();
});

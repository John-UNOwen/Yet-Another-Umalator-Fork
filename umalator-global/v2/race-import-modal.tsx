/**
 * Import race: pick umas out of a real race (a horseACT race file or a Hakuraku
 * share link), then save them to the Saved tab or make the race's field a team.
 *
 * Licensed under GPL-3.0-or-later
 */

import { h } from 'preact';
import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { Upload, Link2, Flag } from 'lucide-react';
import { Modal, Button, Input, Checkbox } from './components';
import { BASE_PATH } from '../../components/base-path';
import { STRATEGY_LABELS } from './uma-panel';
import { createFolder, getFolders, getHorseSlots, saveHorseSlot } from './storage';
import {
	RaceHorse, RaceImport, parseRaceImport, hakurakuShareId, fetchHakurakuShare, raceTeams,
} from './race-import';
import { MAX_FIELD_SIZE } from './engines/globalsim/mobs';
import { TEAM_LABELS, TeamData, TeamTag, uniqueName } from './team-presets';
import { leftOutSentence } from './left-out';
import { LeftOutSkills } from './components/LeftOutSkills';

/** Larger than any real race export (those are 45 KB to 0.5 MB). */
const MAX_FILE_BYTES = 20 * 1024 * 1024;

const GROUND_NAMES = ['', 'Firm', 'Good', 'Soft', 'Heavy'];
const WEATHER_NAMES = ['', 'Sunny', 'Cloudy', 'Rainy', 'Snowy'];
const SEASON_NAMES = ['', 'Spring', 'Summer', 'Autumn', 'Winter', 'Spring (cherry blossom)'];

const ordinal = (n: number) => {
	const s = ['th', 'st', 'nd', 'rd'], v = n % 100;
	return n + (s[(v - 20) % 10] || s[v] || s[0]);
};

export interface RaceTeamChoice {
	race: RaceImport;
	/** The horse that becomes the tested uma. */
	me: RaceHorse;
	team: TeamData;
	loadMe: boolean;
	useGates: boolean;
	useConditions: boolean;
	/** The team carries the race's teams: open them as three Team mode teams. */
	asTeams: boolean;
	/** Skills the used horses lost because Global lacks them. */
	leftOut: string[];
}

interface RaceImportModalProps {
	isOpen: boolean;
	onClose: () => void;
	/** The selected course: picks aptitudes when the race's course is unknown. */
	fallbackCourseId: number;
	/** Called after umas were written to the Saved tab. */
	onSaved: (count: number, folder: string) => void;
	onUseAsTeam: (choice: RaceTeamChoice) => void;
}

export function RaceImportModal({ isOpen, onClose, fallbackCourseId, onSaved, onUseAsTeam }: RaceImportModalProps) {
	const [race, setRace] = useState<RaceImport | null>(null);
	const [link, setLink] = useState('');
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState('');
	const [notice, setNotice] = useState('');
	const [picked, setPicked] = useState<Set<number>>(new Set());
	const [meGate, setMeGate] = useState<number | null>(null);
	const [loadMe, setLoadMe] = useState(true);
	const [useGates, setUseGates] = useState(true);
	const [useConditions, setUseConditions] = useState(true);
	const [asTeams, setAsTeams] = useState(true);
	const fileRef = useRef<HTMLInputElement>(null);
	const abortRef = useRef<AbortController | null>(null);

	// A fresh dialog each time it opens.
	useEffect(() => {
		if (!isOpen) {
			abortRef.current?.abort();
			return;
		}
		setRace(null); setLink(''); setBusy(false); setError(''); setNotice('');
		setPicked(new Set()); setMeGate(null);
	}, [isOpen]);

	const accept = useCallback((json: unknown) => {
		const r = parseRaceImport(json, fallbackCourseId);
		if (!r) {
			setError("That isn't a race the app can read. Use a horseACT race export or a Hakuraku share link.");
			return;
		}
		setRace(r);
		setError('');
		setNotice('');
		setPicked(new Set(r.horses.map((h) => h.gate)));
		setMeGate(r.horses.find((h) => h.isPlayer)?.gate ?? null);
	}, [fallbackCourseId]);

	const handleFile = useCallback(async (e: Event) => {
		const input = e.currentTarget as HTMLInputElement;
		const file = input.files?.[0];
		input.value = '';
		if (!file) return;
		// Real race exports are well under 1 MB; parsing a huge file would freeze the page.
		if (file.size > MAX_FILE_BYTES) {
			setError(`That file is ${(file.size / 1048576).toFixed(0)} MB, too large for a race export. Pick a horseACT race export (.json).`);
			return;
		}
		try {
			accept(JSON.parse(await file.text()));
		} catch {
			setError("Couldn't read that file. Pick a horseACT race export (.json).");
		}
	}, [accept]);

	const handleLink = useCallback(async () => {
		const text = link.trim();
		if (!text || busy) return;
		if (text.startsWith('{')) {
			try { accept(JSON.parse(text)); } catch { setError("That text isn't valid JSON."); }
			return;
		}
		const id = hakurakuShareId(text);
		if (!id) {
			setError('Paste a Hakuraku share link, like hakuraku.moe/racedata?kv=…');
			return;
		}
		setBusy(true);
		setError('');
		const ac = new AbortController();
		abortRef.current = ac;
		try {
			accept(await fetchHakurakuShare(id, ac.signal));
		} catch (err) {
			if (!ac.signal.aborted) setError((err as Error).message);
		} finally {
			if (abortRef.current === ac) setBusy(false);
		}
	}, [link, busy, accept]);

	const toggle = (gate: number) => setPicked((prev) => {
		const next = new Set(prev);
		if (next.has(gate)) next.delete(gate); else next.add(gate);
		return next;
	});

	const pickedHorses = useMemo(() => (race ? race.horses.filter((h) => picked.has(h.gate)) : []), [race, picked]);
	const me = race?.horses.find((h) => h.gate === meGate) ?? null;
	const others = race && me ? race.horses.filter((h) => h !== me) : [];
	const canTeam = !!me && others.length > 0;
	const fieldRunners = others.slice(0, MAX_FIELD_SIZE - 1);
	// A gate past the field's last one (a race file with gaps) can't be kept.
	const gatesFit = !!me && me.gate <= fieldRunners.length;
	// The race's own teams (3 trainers x 3 horses), by trainer.
	const tags = useMemo(() => (race && me ? raceTeams(race.horses, me) : null), [race, me]);
	const tagOf = (h: RaceHorse): TeamTag => tags![race!.horses.indexOf(h)];
	const teamText = tags && race && me
		? [0, 1, 2].map((t) => {
			const hs = race.horses.filter((h) => tagOf(h) === t);
			return t === 0 ? `${TEAM_LABELS[0]}: ${hs.map((h) => (h === me ? 'you' : h.name)).join(', ')}` : `${TEAM_LABELS[t]}: ${hs[0].trainer}`;
		}).join(' · ')
		: '';

	const handleSave = useCallback(() => {
		if (!race || !pickedHorses.length) return;
		const folder = race.label;
		if (!getFolders().some((f) => f.name === folder)) createFolder(folder);
		const names = Object.keys(getHorseSlots());
		let saved = 0;
		for (const h of pickedHorses) {
			const name = uniqueName(h.trainer ? `${h.name} (${h.trainer})` : h.name, names);
			names.push(name);
			const memo = [`Gate ${h.gate + 1}`, h.finish ? `finished ${ordinal(h.finish)}` : '', race.source].filter(Boolean).join(' · ');
			if (saveHorseSlot(name, h.uma, memo, folder)) saved++;
		}
		const leftOut = [...new Set(pickedHorses.flatMap((h) => h.unknownSkillNames))];
		if (saved < pickedHorses.length) {
			setError(`Saved ${saved} of ${pickedHorses.length}: the browser refused to store the rest (storage full or blocked).${leftOut.length ? ` ${leftOutSentence(leftOut)}.` : ''}`);
		} else {
			setNotice(`Saved ${saved} uma${saved === 1 ? '' : 's'} to the "${folder}" folder in Saved.${leftOut.length ? ` ${leftOutSentence(leftOut)}.` : ''}`);
			setError('');
		}
		if (saved) onSaved(saved, folder);
	}, [race, pickedHorses, onSaved]);

	const handleTeam = useCallback(() => {
		if (!race || !me || !canTeam) return;
		const keepGates = useGates && gatesFit;
		const teamsOn = asTeams && !!tags;
		// Gate order, so with the race's gates every runner keeps its own stall.
		// With a random gate the grid rows are the teams, so the runners go in
		// team order: your 2 teammates, then each rival team.
		let field = fieldRunners;
		if (teamsOn && !keepGates) field = [...field].sort((a, b) => tagOf(a) - tagOf(b));
		const used = [...field, ...(loadMe ? [me] : [])];
		const leftOut = [...new Set(used.flatMap((h) => h.unknownSkillNames))];
		onUseAsTeam({
			race,
			me,
			team: {
				name: race.label,
				runners: field.map((h) => h.uma),
				...(teamsOn ? { teams: field.map(tagOf) } : {}),
			},
			loadMe,
			useGates: keepGates,
			useConditions,
			asTeams: teamsOn,
			leftOut,
		});
	}, [race, me, canTeam, gatesFit, others, loadMe, useGates, useConditions, asTeams, tags, onUseAsTeam]);

	const c = race?.conditions;
	const conditionText = c
		? [c.ground && GROUND_NAMES[c.ground], c.weather && WEATHER_NAMES[c.weather], c.season && SEASON_NAMES[c.season]].filter(Boolean).join(', ')
		: '';

	const footer = race ? (
		<div class="v2-race-import-footer">
			<span class="v2-race-import-count">{pickedHorses.length} of {race.horses.length} selected</span>
			<Button variant="secondary" onClick={handleSave} disabled={!pickedHorses.length} icon={<Upload size={14} />}>
				Save to Saved
			</Button>
			<Button variant="primary" onClick={handleTeam} disabled={!canTeam} icon={<Flag size={14} />}>
				Use as team
			</Button>
		</div>
	) : undefined;

	return (
		<Modal isOpen={isOpen} onClose={onClose} title="Import race" size="xl" footer={footer} className="v2-race-import-modal">
			{!race ? (
				<div class="v2-race-import-source">
					<div class="v2-race-import-row">
						<Button variant="primary" onClick={() => fileRef.current?.click()} icon={<Upload size={14} />}>
							Choose race file
						</Button>
						<span class="v2-race-import-hint">A horseACT race export (.json). Read in your browser.</span>
						<input ref={fileRef} type="file" accept=".json,application/json" hidden onChange={handleFile} />
					</div>
					<div class="v2-race-import-divider"><span>or</span></div>
					<div class="v2-race-import-row">
						<Input
							className="v2-race-import-link"
							placeholder="Paste a Hakuraku link (hakuraku.moe/racedata?kv=…)"
							value={link}
							onInput={setLink}
							onKeyDown={(e) => { if ((e as KeyboardEvent).key === 'Enter') handleLink(); }}
							iconLeft={<Link2 size={14} />}
						/>
						<Button variant="secondary" onClick={handleLink} disabled={busy || !link.trim()}>
							{busy ? 'Loading…' : 'Load'}
						</Button>
					</div>
					<span class="v2-race-import-hint">The link is fetched from hakuraku.moe.</span>
					{error && <div class="v2-race-import-error" role="alert">{error}</div>}
				</div>
			) : (
				<div class="v2-race-import-race">
					<div class="v2-race-import-summary">
						<div>
							<strong>{race.label}</strong>
							<span class="v2-race-import-meta">
								{race.source}{conditionText ? ` · ${conditionText}` : ''}
							</span>
						</div>
						<Button variant="ghost" size="sm" onClick={() => { setRace(null); setError(''); setNotice(''); }}>
							Another race
						</Button>
					</div>
					{race.warnings.map((w) => <div class="v2-race-import-warning" key={w}>{w}</div>)}
					<div class="v2-race-import-tools">
						<button type="button" class="v2-race-import-link-btn" onClick={() => setPicked(new Set(race.horses.map((h) => h.gate)))}>Select all</button>
						<button type="button" class="v2-race-import-link-btn" onClick={() => setPicked(new Set())}>Select none</button>
						<span class="v2-race-import-hint">
							{me ? `You: ${me.name}${me.trainer ? ` (${me.trainer})` : ''}` : 'Mark which horse is yours to use the race as a team.'}
						</span>
					</div>
					<div class="v2-race-import-options">
						<span class="v2-race-import-options-title">Use as team</span>
						<Checkbox checked={loadMe} onChange={setLoadMe} label="Load my horse into Uma 1" />
						{tags && <Checkbox checked={asTeams} onChange={setAsTeams} label="Make the three teams (Team mode, 3v3v3)" />}
						{tags && asTeams && <span class="v2-race-import-hint">{teamText}</span>}
						{!(tags && asTeams) && (
							<Checkbox checked={useGates && (gatesFit || !me)} onChange={setUseGates} label="Keep the race's gates (fixed gate)" disabled={!!me && !gatesFit} />
						)}
						{me && !gatesFit && (
							<span class="v2-race-import-hint">Your horse started in gate {me.gate + 1}, past the field's {fieldRunners.length + 1} gates, so the runners keep their order but not their gates.</span>
						)}
						<Checkbox
							checked={useConditions}
							onChange={setUseConditions}
							label={race.courseId === null ? "Use the race's conditions (the app doesn't know its course)" : "Use the race's course and conditions"}
						/>
						{me && others.length > fieldRunners.length && (
							<span class="v2-race-import-hint">The field holds {MAX_FIELD_SIZE} racers, so the last {others.length - fieldRunners.length} by gate are left out.</span>
						)}
						{me && !others.length && (
							<span class="v2-race-import-hint">This race has no other runners, so it can't make a field.</span>
						)}
					</div>
					<div class="v2-race-horses" role="list">
						{race.horses.map((h) => (
							<RaceHorseRow
								key={h.gate}
								horse={h}
								checked={picked.has(h.gate)}
								isMe={h.gate === meGate}
								onToggle={() => toggle(h.gate)}
								onMe={() => setMeGate(h.gate === meGate ? null : h.gate)}
							/>
						))}
					</div>
					{error && <div class="v2-race-import-error" role="alert">{error}</div>}
					{notice && <div class="v2-race-import-notice" role="status">{notice}</div>}
				</div>
			)}
		</Modal>
	);
}

function RaceHorseRow({ horse: h, checked, isMe, onToggle, onMe }: {
	horse: RaceHorse; checked: boolean; isMe: boolean; onToggle: () => void; onMe: () => void;
}) {
	const u = h.uma;
	return (
		<div class={`v2-race-horse ${checked ? 'checked' : ''} ${isMe ? 'me' : ''}`} role="listitem">
			<Checkbox checked={checked} onChange={onToggle} className="v2-race-horse-check" />
			<span class="v2-race-horse-gate" title={`Gate ${h.gate + 1}`}>{h.gate + 1}</span>
			<img src={h.iconSrc} alt="" class="v2-race-horse-portrait" loading="lazy" />
			<div class="v2-race-horse-info" onClick={onToggle}>
				<div class="v2-race-horse-name">
					{h.name}
					{h.isTeam && !isMe && <span class="v2-race-horse-tag">Team</span>}
				</div>
				<div class="v2-race-horse-sub">
					{[h.trainer, STRATEGY_LABELS[u.strategy] ?? u.strategy, `${u.surfaceAptitude}/${u.distanceAptitude}/${u.strategyAptitude}`].filter(Boolean).join(' · ')}
				</div>
				<LeftOutSkills names={h.unknownSkillNames} className="v2-race-horse-leftout" />
				<div class="v2-trainee-stats-preview">
					{(['speed', 'stamina', 'power', 'guts', 'wisdom'] as const).map((k, i) => (
						<span class="v2-trainee-stat" key={k}>
							<img src={`${BASE_PATH}/icons/status_0${i}.png`} alt="" class="v2-trainee-stat-icon" />
							{u[k]}
						</span>
					))}
				</div>
			</div>
			{h.finish !== undefined && <span class="v2-race-horse-finish" title="Finishing place">{ordinal(h.finish)}</span>}
			<button
				type="button"
				class={`v2-race-horse-me ${isMe ? 'active' : ''}`}
				onClick={onMe}
				aria-pressed={isMe}
				title={isMe ? 'This is your horse' : 'Mark as your horse'}
			>
				{isMe ? 'You' : 'Me?'}
			</button>
		</div>
	);
}

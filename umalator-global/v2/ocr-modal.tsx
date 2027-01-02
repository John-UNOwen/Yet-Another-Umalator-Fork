/**
 * Import a uma from screenshots, recognised on this device: a worker runs PP-OCR over each image and the
 * parser modules turn the lines into a uma. Several screenshots of one uma are combined, so a list too long
 * for one screen still imports.
 *
 * Copyright (c) 2026 TheCing (https://github.com/TheCing/uma-tools)
 * Licensed under GPL-3.0-or-later
 */

import { h, Fragment } from 'preact';
import { useState, useRef, useEffect, useCallback, useMemo } from 'preact/hooks';
import { Modal, Button, CustomSelect } from './components';
import { Upload, Loader2, Plus, Check, AlertTriangle } from 'lucide-react';

import { BASE_PATH } from '../../components/base-path';
import { GRADES } from '../../components/screenshot-ocr/aptitudes';
import type { Grade } from '../../components/screenshot-ocr/aptitudes';
import { DISTANCE_KEYS, SURFACE_KEYS, skillKey, styleAptitudeOf, umaFromRead } from '../../components/screenshot-ocr/build';
import type { Edits, Strategy, UmaDraft } from '../../components/screenshot-ocr/build';
import { gaps, mergeReads } from '../../components/screenshot-ocr/merge';
import type { MergedRead, Read, SkillRead } from '../../components/screenshot-ocr/merge';
import { STAT_LABELS } from '../../components/screenshot-ocr/layout';
import type { AptitudeKey, StatKey } from '../../components/screenshot-ocr/layout';
import type { Box } from '../../components/screenshot-ocr/contract';
import { matchName } from '../../components/screenshot-ocr/matcher';
import type { NameEntry } from '../../components/screenshot-ocr/matcher';
import { manifestKey } from '../../components/screenshot-ocr/model-cache';
import { resolveOutfit } from '../../components/screenshot-ocr/outfit';
import type { ScanResult, StatNote } from '../../components/screenshot-ocr/scan';

import skillnames from '../skillnames.json';
import notInGame from '../not-in-game.json';
import umas from '../umas.json';
import { validateAndParseUmaJson } from './storage';
import type { UmaState } from './uma-panel';

// The on-device reader needs OffscreenCanvas in its worker and WebAssembly
// SIMD (the only onnxruntime build it ships). iOS Safari below 16.4 has
// neither, so the modal says so before it downloads anything.
const WASM_SIMD_PROBE = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11]);
function ocrUnsupportedReason(): string | null {
	const simd = typeof WebAssembly !== 'undefined' && (() => { try { return WebAssembly.validate(WASM_SIMD_PROBE); } catch { return false; } })();
	if (typeof OffscreenCanvas === 'undefined' || !simd) {
		return 'This browser cannot run the screenshot reader. It needs iOS Safari 16.4, Chrome 91 or Firefox 105 or newer. You can still enter the build by hand.';
	}
	return null;
}

interface OCRModalProps {
	isOpen: boolean;
	onClose: () => void;
	onConfirm: (state: UmaState, leftOut: string[]) => void;
}

/** The pool a skill line can be matched against: this fork's names, minus what the player cannot have.
 *  skillnames.json keeps the live name first, so index 0 is what a screen shows. */
const OFFERED: NameEntry[] = Object.entries(skillnames as Record<string, string | string[]>)
	.map(([id, v]) => ({ id, name: Array.isArray(v) ? v[0] : v }))
	.filter((e) => !(notInGame as { skills: string[] }).skills.includes(e.id) && /[a-z]/i.test(e.name));
const NAME_OF = new Map(OFFERED.map((e) => [e.id, e.name]));
/** Skill names a screen can show that Global lacks, for naming what an import leaves out. */
const LEFT_OUT_ENTRIES: NameEntry[] = Object.entries(skillnames as Record<string, string | string[]>)
	.map(([id, v]) => ({ id, name: Array.isArray(v) ? v[0] : v }))
	.filter((e) => (notInGame as { skills: string[] }).skills.includes(e.id) && /[a-z]/i.test(e.name));

const APTITUDE_OPTIONS = GRADES.map((g) => ({ value: g, label: g }));
/** What each stage of the worker's progress means to the person waiting on it. */
const STAGE_LABEL: Record<string, string> = { check: 'Checking for models', assets: 'Fetching models', models: 'Loading models', read: 'Reading screenshots' };
const STRATEGY_OPTIONS = [
	{ value: 'Nige', label: 'Front Runner' },
	{ value: 'Senkou', label: 'Pace Chaser' },
	{ value: 'Sasi', label: 'Late Surger' },
	{ value: 'Oikomi', label: 'End Closer' },
];

interface Shot {
	url: string;
	bytes: ArrayBuffer;
	size: number;
	/** Read already: its result is in `results` at the same index, so a later read skips it. */
	read?: boolean;
}

type Phase = 'pick' | 'ask' | 'work' | 'review';
interface Progress {
	stage: string;
	done: number;
	total: number;
}

/** The review screen's own fields, on top of what `umaFromRead` consumes. */
interface UiEdits extends Edits {
	epithet: string;
	outfitId: string;
}

interface OutfitView {
	typed: string;
	id: string;
	recognised: boolean;
	title: string | null;
	character: string | null;
	outfits: { id: string; title: string }[];
}

// Strategy stays absent so the read's aptitudes pick one until the user picks a style.
const EMPTY_EDITS: UiEdits = {
	stats: {},
	aptitudes: {},
	epithet: '',
	outfitId: '',
	starCount: 3,
	skills: {},
};

/**
 * Which screenshot a combined skill row came from: the one that read that text at that place. Rows keep
 * their boxes from the shot they were read from, so the crop the user checks is the real one.
 */
function shotOf(pairs: readonly { url: string; read: Read }[], skill: SkillRead): string {
	const found = pairs.find((p) => p.read.skills?.some((s) => s.text === skill.text && s.box?.x === skill.box?.x && s.box?.y === skill.box?.y));
	return (found ?? pairs[0])?.url ?? '';
}

export function OCRModal({ isOpen, onClose, onConfirm }: OCRModalProps) {
	const [shots, setShots] = useState<Shot[]>([]);
	const [results, setResults] = useState<ScanResult[]>([]);
	const [phase, setPhase] = useState<Phase>('pick');
	const [progress, setProgress] = useState<Progress | null>(null);
	const [downloadBytes, setDownloadBytes] = useState<number | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [edits, setEdits] = useState<UiEdits>(EMPTY_EDITS);

	const fileRef = useRef<HTMLInputElement>(null);
	const zoneRef = useRef<HTMLDivElement>(null);
	const workerRef = useRef<Worker | null>(null);
	const waitingRef = useRef(new Map<number, { resolve: (r: ScanResult) => void; reject: (e: Error) => void }>());

	// The previews are object URLs, which hold their image until revoked: release them when the
	// modal opens or closes, and when it unmounts.
	const shotsRef = useRef<Shot[]>([]);
	shotsRef.current = shots;
	// Closing the modal or unmounting it ends the reader: its worker holds the two ONNX
	// sessions and the onnxruntime heap, and a scan still running would otherwise land in the
	// closed modal. The models stay in Cache Storage, so the next open only reloads them.
	const stopReader = useCallback(() => {
		workerRef.current?.terminate();
		workerRef.current = null;
		for (const held of waitingRef.current.values()) held.reject(new Error('closed'));
		waitingRef.current.clear();
	}, []);
	useEffect(() => () => {
		for (const s of shotsRef.current) URL.revokeObjectURL(s.url);
		stopReader();
	}, [stopReader]);

	useEffect(() => {
		setShots((held) => {
			for (const s of held) URL.revokeObjectURL(s.url);
			return held.length ? [] : held;
		});
		if (!isOpen) { stopReader(); return; }
		setResults([]);
		setPhase('pick');
		setProgress(null);
		setDownloadBytes(null);
		setError(null);
		setEdits(EMPTY_EDITS);
	}, [isOpen, stopReader]);

	const merged = useMemo(() => mergeReads(results.map((r) => r.read)), [results]);
	const missing = useMemo(() => gaps(merged), [merged]);
	const leftOutSkills = useMemo(() => {
		const names: string[] = [];
		for (const text of merged.unmatchedSkills) {
			const match = matchName(text, LEFT_OUT_ENTRIES);
			if (match && !names.includes(match.name)) names.push(match.name);
		}
		return names;
	}, [merged]);

	const worker = useCallback((): Worker => {
		if (workerRef.current) return workerRef.current;
		const w = new Worker(new URL('../../components/screenshot-ocr/ocr.worker.ts', import.meta.url), { type: 'module' });
		w.onmessage = (e: MessageEvent) => {
			const m = e.data as { type: string; id?: number; result?: ScanResult; message?: string } & Partial<Progress>;
			if (m.type === 'progress') setProgress({ stage: m.stage!, done: m.done!, total: m.total! });
			else if (m.type === 'scanned') {
				const held = waitingRef.current.get(m.id!);
				waitingRef.current.delete(m.id!);
				if (held) held.resolve(m.result!);
			} else if (m.type === 'failed') {
				for (const held of waitingRef.current.values()) held.reject(new Error(m.message ?? 'the reader failed'));
				waitingRef.current.clear();
			}
		};
		w.onerror = (e) => {
			for (const held of waitingRef.current.values()) held.reject(new Error(e.message));
			waitingRef.current.clear();
		};
		workerRef.current = w;
		return w;
	}, []);

	const scanAll = useCallback(async (list: readonly Shot[]) => {
		setPhase('work');
		const w = worker();
		w.postMessage({ type: 'prepare', names: OFFERED });
		// Only the shots not read yet: results line up with shots by index, and the read ones are
		// already in them. New shots are only ever added at the end, so these are the tail.
		const todo = list.filter((s) => !s.read);
		const found: ScanResult[] = [];
		try {
			for (const [i, shot] of todo.entries()) {
				setProgress({ stage: 'read', done: i, total: todo.length });
				found.push(await new Promise<ScanResult>((resolve, reject) => {
					const id = waitingRef.current.size + 1000 + i;
					waitingRef.current.set(id, { resolve, reject });
					// A copy, not a transfer: a transfer empties the shot's own buffer, and a retry or a
					// later read would then send nothing.
					w.postMessage({ type: 'scan', id, source: shot.bytes.slice(0) });
				}));
			}
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
			setPhase('pick');
			return;
		}
		setResults((held) => [...held, ...found]);
		setShots((held) => held.map((s) => (todo.includes(s) ? { ...s, read: true } : s)));
		setPhase('review');
	}, [worker]);

	const start = useCallback(async (list: readonly Shot[]) => {
		const unsupported = ocrUnsupportedReason();
		if (unsupported) {
			setError(unsupported);
			return;
		}
		setError(null);
		setPhase('work');
		setProgress({ stage: 'check', done: 0, total: 0 });
		try {
			const r = await fetch(`${BASE_PATH}/ocr/MANIFEST.json`, { cache: 'no-store' });
			if (!r.ok) throw new Error(`The model list did not load (HTTP ${r.status}).`);
			const manifest = await r.json();
			const total = (manifest.assets as { bytes: number }[]).reduce((n, a) => n + a.bytes, 0);
			const stored = typeof caches !== 'undefined' && await caches.has('ocr-' + manifestKey(manifest));
			if (stored) await scanAll(list);
			else {
				setDownloadBytes(total);
				setProgress(null);
				setPhase('ask');
			}
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
			setProgress(null);
			setPhase('pick');
		}
	}, [scanAll]);

	const addFiles = useCallback((files: File[]) => {
		if (phase === 'work') return;
		const images = [...files].filter((f) => f.type.startsWith('image/'));
		if (!images.length) return;
		setError(null);
		setPhase('pick');
		for (const file of images) {
			file.arrayBuffer().then((bytes) => {
				setShots((held) => [...held, { url: URL.createObjectURL(file), bytes, size: file.size }]);
			});
		}
	}, [phase]);

	const onDrop = useCallback((e: DragEvent) => {
		e.preventDefault();
		e.stopPropagation();
		zoneRef.current?.classList.remove('dragover');
		if (e.dataTransfer?.files?.length) addFiles(Array.from(e.dataTransfer.files));
	}, [addFiles]);

	useEffect(() => {
		if (!isOpen) return;
		const onPaste = (e: ClipboardEvent) => {
			const files = e.clipboardData?.files;
			if (files?.length) addFiles(Array.from(files));
		};
		document.addEventListener('paste', onPaste);
		return () => document.removeEventListener('paste', onPaste);
	}, [isOpen, addFiles]);

	const edit = useCallback(<K extends keyof UiEdits>(field: K, value: UiEdits[K]) => setEdits((held) => ({ ...held, [field]: value })), []);
	const setStat = useCallback((label: StatKey, value: number) => setEdits((held) => ({ ...held, stats: { ...held.stats, [label]: value } })), []);
	const setAptitude = useCallback((key: AptitudeKey, value: Grade) => setEdits((held) => ({ ...held, aptitudes: { ...held.aptitudes, [key]: value } })), []);
	// The panel keeps one distance grade, so choosing one stands in for the four cells the read fills in.
	const setDistance = useCallback((value: Grade) => setEdits((held) => {
		const aptitudes = { ...held.aptitudes };
		for (const key of DISTANCE_KEYS) aptitudes[key] = value;
		return { ...held, aptitudes };
	}), []);
	// The panel keeps one surface grade, so choosing one stands in for the turf and dirt cells, the way
	// setDistance below does for the four distances.
	const setSurface = useCallback((value: Grade) => setEdits((held) => {
		const aptitudes = { ...held.aptitudes };
		for (const key of SURFACE_KEYS) aptitudes[key] = value;
		return { ...held, aptitudes };
	}), []);
	const setSkill = useCallback((key: string, value: { pick?: string; off?: boolean }) => setEdits((held) => ({
		...held,
		skills: { ...held.skills, [key]: { ...held.skills[key], ...value } },
	})), []);

	const outfit = useMemo(() => {
		const typed = edits.epithet || merged.epithet.value || '';
		// Only a title the user typed gets partial matching, so an OCR fragment stays a fallback.
		const resolved = resolveOutfit(typed, merged.name.value ?? '', umas, { partial: !!edits.epithet });
		const id = edits.outfitId || resolved.outfitId;
		const chosen = resolved.outfits.find((o) => o.id === id);
		return {
			typed,
			id,
			recognised: resolved.outfitRecognised && resolved.outfitId === id,
			title: chosen?.title ?? resolved.title,
			character: resolved.character,
			outfits: resolved.outfits,
		};
	}, [edits.epithet, edits.outfitId, merged]);

	// The draft the fields show is the draft that gets validated, so the defaults live in one module.
	const draft = useMemo(() => {
		const { epithet, ...typed } = edits;
		return umaFromRead(merged, { ...typed, outfitId: outfit.id });
	}, [merged, edits, outfit.id]);

	const load = useCallback(() => {
		const state = validateAndParseUmaJson(draft);
		if (!state) setError('That build did not pass validation. Check the stats and the aptitudes.');
		else {
			onConfirm(state, leftOutSkills);
			onClose();
		}
	}, [draft, onConfirm, onClose, leftOutSkills]);

	const percent = progress && progress.total ? Math.round((progress.done / progress.total) * 100) : 0;

	const footer = phase === 'review' ? (
		<>
			<Button variant="ghost" onClick={() => setPhase('pick')} icon={<Plus size={14} />}>Add a screenshot</Button>
			<Button variant="primary" onClick={load} icon={<Check size={14} />}>Load build</Button>
		</>
	) : phase === 'ask' ? (
		<>
			<Button variant="ghost" onClick={() => setPhase('pick')}>Cancel</Button>
			<Button variant="primary" onClick={() => scanAll(shots)}>Download and read</Button>
		</>
	) : (
		<>
			<Button variant="ghost" onClick={onClose}>Cancel</Button>
			<Button variant="primary" onClick={() => start(shots)} disabled={!shots.length || phase === 'work'} icon={phase === 'work' ? <Loader2 size={14} className="v2-ocr-spinner" /> : <Upload size={14} />}>
				{phase === 'work' ? 'Reading...' : 'Read screenshots'}
			</Button>
		</>
	);

	return (
		<Modal isOpen={isOpen} onClose={onClose} title="Import from Screenshot" footer={footer} size="xl" className="v2-ocr-modal">
			{phase === 'ask' ? (
				<div class="v2-ocr-section">
					<label class="v2-ocr-label">Recognition models</label>
					<p>
						Nothing is installed on this site for reading screenshots yet. About {(downloadBytes! / 1048576).toFixed(1)} MB of
						PP-OCR models are fetched once, checked against their published checksums, and kept for next time. Reading happens on this
						device either way.
					</p>
				</div>
			) : phase === 'work' ? (
				<div class="v2-ocr-section">
					<label class="v2-ocr-label">{STAGE_LABEL[progress?.stage ?? 'read'] ?? 'Reading screenshots'}</label>
					<div class="v2-ocr-dropzone" style={{ cursor: 'default' }}>
						<Loader2 size={28} className="v2-ocr-spinner" />
						{progress && progress.total > 0 && (
							<span>
								{progress.stage === 'assets'
									? `${(progress.done / 1048576).toFixed(1)} of ${(progress.total / 1048576).toFixed(1)} MB`
									: `${progress.done} of ${progress.total}`}
								{' '}({percent}%)
							</span>
						)}
					</div>
				</div>
			) : phase === 'review' ? (
				<Review merged={merged} missing={missing} leftOut={leftOutSkills} pairs={results.map((r, i) => ({ url: shots[i]?.url ?? '', read: r.read }))} notes={results.flatMap((r) => r.statNotes)} draft={draft} skills={edits.skills} statEdits={edits.stats} edit={edit} setStat={setStat} setAptitude={setAptitude} setSurface={setSurface} setDistance={setDistance} setSkill={setSkill} outfit={outfit} onOutfit={(v) => { edit('epithet', v); edit('outfitId', ''); }} onPickOutfit={(id, title) => { edit('epithet', title); edit('outfitId', id); }} />
			) : (
				<div class="v2-ocr-upload">
					<div class="v2-ocr-section">
						<label class="v2-ocr-label">Screenshots of the Details dialog</label>
						<div
							ref={zoneRef}
							class={`v2-ocr-dropzone ${shots.length ? 'has-image' : ''}`}
							onClick={() => fileRef.current?.click()}
							onDragOver={(e: DragEvent) => { e.preventDefault(); zoneRef.current?.classList.add('dragover'); }}
							onDragLeave={(e: DragEvent) => { e.preventDefault(); zoneRef.current?.classList.remove('dragover'); }}
							onDrop={onDrop}
						>
							{shots.length ? (
								<div class="v2-ocr-skill-list">
									{shots.map((s, i) => <img key={i} src={s.url} alt={`Screenshot ${i + 1}`} class="v2-ocr-preview" style={{ maxHeight: '160px', marginRight: '6px' }} />)}
								</div>
							) : (
								<div class="v2-ocr-dropzone-content">
									<Upload size={32} className="v2-ocr-dropzone-icon" />
									<span>Click to select, drag & drop, or paste. Two shots of one dialog, or a scrolled list, are combined.</span>
								</div>
							)}
						</div>
						<input ref={fileRef} type="file" accept="image/*" multiple style={{ display: 'none' }} onChange={(e) => addFiles(Array.from((e.target as HTMLInputElement).files ?? []))} />
					</div>
					{error && <div class="v2-ocr-error">{error}</div>}
				</div>
			)}
		</Modal>
	);
}

const STAT_FIELD: Record<StatKey, keyof UmaDraft> = { Speed: 'speed', Stamina: 'stamina', Power: 'power', Guts: 'guts', Wit: 'wisdom' };

function Review({ merged, missing, leftOut, pairs, notes, draft, skills, statEdits, edit, setStat, setAptitude, setSurface, setDistance, setSkill, outfit, onOutfit, onPickOutfit }: {
	merged: MergedRead;
	missing: string[];
	leftOut: readonly string[];
	pairs: readonly { url: string; read: Read }[];
	notes: readonly StatNote[];
	draft: UmaDraft;
	skills: UiEdits['skills'];
	statEdits: UiEdits['stats'];
	edit: <K extends keyof UiEdits>(field: K, value: UiEdits[K]) => void;
	setStat: (label: StatKey, value: number) => void;
	setAptitude: (key: AptitudeKey, value: Grade) => void;
	setSurface: (value: Grade) => void;
	setDistance: (value: Grade) => void;
	setSkill: (key: string, value: { pick?: string; off?: boolean }) => void;
	outfit: OutfitView;
	onOutfit: (value: string) => void;
	onPickOutfit: (id: string, title: string) => void;
}) {
	const byStat = new Map(notes.map((n) => [n.stat, n]));
	const skillOptions = (s: SkillRead) => s.match.ids.map((id) => ({ value: id, label: NAME_OF.get(id) ?? id }));
	const [statDrafts, setStatDrafts] = useState<Partial<Record<StatKey, string>>>({});
	const setStatDraft = (label: StatKey, raw: string) => setStatDrafts((held) => ({ ...held, [label]: raw }));
	const clearStatDraft = (label: StatKey) => setStatDrafts((held) => {
		const next = { ...held };
		delete next[label];
		return next;
	});

	return (
		<div class="v2-ocr-review">
			<div class="v2-ocr-review-layout">
				<div class="v2-ocr-review-data-section">
					<label class="v2-ocr-label">From {merged.screenshots} screenshot{merged.screenshots === 1 ? '' : 's'}</label>
					<div class="v2-ocr-review-grid">
						<div class="v2-ocr-review-item v2-ocr-review-outfit">
							<span class="v2-ocr-review-key">Outfit:</span>
							<input class="v2-ocr-input" value={outfit.typed} onInput={(e) => onOutfit((e.target as HTMLInputElement).value)} />
							{outfit.id ? (
								<span class="v2-ocr-review-value">{outfit.title ?? outfit.id}{outfit.character ? ` ${outfit.character}` : ''}</span>
							) : (
								<span class="v2-ocr-review-value">not recognised</span>
							)}
							{outfit.id && !outfit.recognised && (
								<span class="v2-ocr-review-value" style={{ color: 'var(--color-warning)' }}>Outfit not recognised, check it.</span>
							)}
							{outfit.outfits.length > 1 && (
								<CustomSelect
									value={outfit.id}
									onChange={(v) => {
										const picked = outfit.outfits.find((o) => o.id === String(v));
										if (picked) onPickOutfit(picked.id, picked.title);
									}}
									options={outfit.outfits.map((o) => ({ value: o.id, label: o.title }))}
									className="v2-ocr-select-outfit"
								/>
							)}
						</div>
						{STAT_LABELS.map((label) => {
							const note = byStat.get(label);
							return (
								<div class="v2-ocr-review-item">
									<span class="v2-ocr-review-key">{label}:</span>
									<input
										class="v2-ocr-input"
										type="number"
										value={statDrafts[label] ?? String(draft[STAT_FIELD[label]])}
										onInput={(e) => {
											const raw = (e.target as HTMLInputElement).value;
											setStatDraft(label, raw);
											const n = Number(raw);
											if (raw.trim() !== '' && Number.isFinite(n)) {
												setStat(label, Math.max(1, Math.min(2000, Math.round(n))));
											}
										}}
										onBlur={() => clearStatDraft(label)}
									/>
									{merged.stats[label].value === null && statEdits?.[label] === undefined && (
										<span class="v2-ocr-review-value" style={{ color: 'var(--color-warning)' }}>not read, default shown</span>
									)}
									{note && !note.agreed && <span title={`The digit reader saw ${note.masked.join(' ')} in the box for “${note.text}”`}><AlertTriangle size={14} /></span>}
									{merged.stats[label].other.length > 0 && <span class="v2-ocr-review-value">other shot said {merged.stats[label].other.join(', ')}</span>}
								</div>
							);
						})}
						<div class="v2-ocr-review-item">
							<span class="v2-ocr-review-key">Surface:</span>
							<CustomSelect value={draft.surfaceAptitude} onChange={(v) => setSurface(v as Grade)} options={APTITUDE_OPTIONS} className="v2-ocr-select-small" />
						</div>
						<div class="v2-ocr-review-item">
							<span class="v2-ocr-review-key">Distance:</span>
							<CustomSelect value={draft.distanceAptitude} onChange={(v) => setDistance(v as Grade)} options={APTITUDE_OPTIONS} className="v2-ocr-select-small" />
						</div>
						<div class="v2-ocr-review-item">
							<span class="v2-ocr-review-key">Strategy:</span>
							<CustomSelect value={draft.strategy} onChange={(v) => edit('strategy', String(v) as Strategy)} options={STRATEGY_OPTIONS} className="v2-ocr-select-strategy" />
						</div>
						<div class="v2-ocr-review-item">
							<span class="v2-ocr-review-key">Style apt:</span>
							<CustomSelect value={draft.strategyAptitude} onChange={(v) => setAptitude(styleAptitudeOf(draft.strategy), v as Grade)} options={APTITUDE_OPTIONS} className="v2-ocr-select-small" />
						</div>
						<div class="v2-ocr-review-item">
							<span class="v2-ocr-review-key">Stars:</span>
							<CustomSelect value={String(draft.starCount)} onChange={(v) => edit('starCount', Number(v))} options={[1, 2, 3, 4, 5].map((n) => ({ value: String(n), label: String(n) }))} className="v2-ocr-select-small" />
							<span class="v2-ocr-review-value">the dialog does not show this</span>
						</div>
						<div class="v2-ocr-review-item">
							<span class="v2-ocr-review-key">Unique lv:</span>
							<CustomSelect value={String(draft.uniqueLv)} onChange={(v) => edit('uniqueLv', Number(v))} options={[1, 2, 3, 4, 5, 6].map((n) => ({ value: String(n), label: String(n) }))} className="v2-ocr-select-small" />
						</div>
						<div class="v2-ocr-review-item v2-ocr-review-skills">
							<span class="v2-ocr-review-key">Skills ({merged.skills.length}):</span>
							<div class="v2-ocr-skill-list">
								{merged.skills.map((s) => {
									const key = skillKey(s);
									const choice = skills?.[key];
									const picked = choice?.pick ?? s.match.id ?? s.match.ids[0];
									return (
										<div class="v2-ocr-review-item" key={key} style={{ width: '100%' }}>
											<label class="v2-ocr-checkbox">
												<input type="checkbox" checked={!choice?.off} onChange={(e) => setSkill(key, { off: !(e.target as HTMLInputElement).checked })} />
											</label>
											{s.box && <Crop url={shotOf(pairs, s)} box={s.box} />}
											{skillOptions(s).length > 1 ? (
												<CustomSelect value={picked} onChange={(v) => setSkill(key, { pick: String(v) })} options={skillOptions(s)} className="v2-ocr-select-small" />
											) : (
												<span class="v2-ocr-review-value">{NAME_OF.get(picked) ?? picked}</span>
											)}
											{s.match.id === null && <span class="v2-ocr-review-value">which one? ({s.match.why ?? 'level'})</span>}
											{s.level !== null && <span class="v2-ocr-review-value">Lvl {s.level}</span>}
										</div>
									);
								})}
							</div>
						</div>
						{missing.length > 0 && <div class="v2-ocr-review-item"><span class="v2-ocr-review-value">Not read, set them in the panel after importing: {missing.join(', ')}</span></div>}
						{leftOut.length > 0 && (
							<div class="v2-ocr-review-item">
								<span class="v2-ocr-review-value" style={{ color: 'var(--color-warning)' }}>
									{leftOut.length} skill{leftOut.length === 1 ? '' : 's'} left out (not in Global): {leftOut.join(', ')}
								</span>
							</div>
						)}
					</div>
				</div>
			</div>
		</div>
	);
}

/** A crop of the screenshot, cut with CSS so nothing is copied or re-encoded. */
function Crop({ url, box, width = 170 }: { url: string; box: Box; width?: number }) {
	const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);
	useEffect(() => {
		const img = new Image();
		img.onload = () => setNatural({ w: img.naturalWidth, h: img.naturalHeight });
		img.src = url;
	}, [url]);
	if (!natural) return null;
	const k = width / box.w;
	return (
		<span style={{ display: 'inline-block', width: `${width}px`, height: `${Math.max(14, Math.round(box.h * k))}px`, overflow: 'hidden', verticalAlign: 'middle', marginRight: '6px' }}>
			<img src={url} alt="" style={{ display: 'block', position: 'relative', width: `${Math.round(natural.w * k)}px`, marginLeft: `${-Math.round(box.x * k)}px`, marginTop: `${-Math.round(box.y * k)}px` }} />
		</span>
	);
}

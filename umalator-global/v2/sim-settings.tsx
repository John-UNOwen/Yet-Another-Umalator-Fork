/**
 * Simulation Settings
 * Compact inline controls for simulation parameters.
 *
 * Split into two pieces so the app can place them differently:
 *  - SimCommonControls  → always visible in the header (Samples in Compare, In-game only)
 *  - SimAdvancedControls → the collapsible "Advanced" strip (seed, gate, threads, sim server, notices)
 * SimulationSettings keeps both stacked for the mobile settings drawer.
 *
 * Copyright (c) 2026 TheCing (https://github.com/TheCing/uma-tools)
 * Licensed under GPL-3.0-or-later
 */

import { h } from 'preact';
import { Shuffle, Dices } from 'lucide-react';
import { Tooltip } from './components';
import { MAX_SAMPLES } from './storage';
import { MAX_THREADS, serverAwareThreadCount } from './engines/globalsim/pool';
import { lanePlanOf, lastJobLine } from './engines/globalsim/lanePlan';
import type { GpuVerdict, LastJob } from './engines/globalsim/lanePlan';
import type { SimAccess } from './engines/globalsim/simLink';
import { needsGestureFor } from './engines/globalsim/simLink';

interface SimCommonProps {
	samples: number;
	setSamples: (v: number) => void;
	/** Samples applies to Compare only. The chart and optimizer size their own races. */
	showSamples?: boolean;
	hideNotInGame: boolean;
	setHideNotInGame: (v: boolean) => void;
}

interface SimAdvancedProps {
	/** Count of uma-tools skills missing from the active GlobalSim table (notice). */
	globalsimUncoveredCount?: number | null;
	/** GlobalSim worker count ('auto' = every core − 1 for the UI, up to MAX_THREADS; explicit 1..MAX_THREADS; persisted by pool.ts). */
	threads?: 'auto' | number;
	setThreads?: (v: 'auto' | number) => void;
	/** The race seed and its randomize / auto-reroll buttons. */
	seed?: number;
	setSeed?: (v: number) => void;
	autoSeed?: boolean;
	setAutoSeed?: (v: boolean) => void;
	/** Fixed gate or Auto, plus the number of racers in the field. */
	gate?: number | 'auto';
	setGate?: (v: number | 'auto') => void;
	fieldSize?: number;
	/** Local sim server (CPU offload). */
	simServer?: {
		url: string;
		setUrl: (v: string) => void;
		token: string;
		setToken: (v: string) => void;
		online: boolean;
		cores?: number;
		/** The server answered but refused the token, so every call will 401. */
		tokenRejected: boolean;
		/** The server answered but has no engine (and why), so it is not used. */
		engineError?: string;
		/** Chrome's Local Network Access state for this origin. */
		access: SimAccess;
		check: () => void;
		/** The server's gpu lane verdict (device, cost, or the refusal). */
		gpu?: GpuVerdict | null;
	};
	/** The last finished sim run, for the measured speed line. */
	lastJob?: LastJob | null;
	/** Count of changed advanced settings for the phone disclosure. */
	advancedChanged?: number;
}

type SimSettingsProps = SimCommonProps & SimAdvancedProps;

/** Always-visible sim parameters: Samples (Compare only) and In-game only. */
export function SimCommonControls({
	samples,
	setSamples,
	hideNotInGame,
	setHideNotInGame,
	showSamples = true,
}: SimCommonProps) {
	// Empty or partial input keeps the last value, not the default.
	const handleSamplesChange = (e: Event) => {
		const val = parseInt((e.target as HTMLInputElement).value);
		if (Number.isFinite(val)) setSamples(Math.max(1, Math.min(MAX_SAMPLES, val)));
	};

	return (
		<div class="v2-sim-common">
			{showSamples && (
				<label class="v2-sim-label">
					Samples
					<input
						type="number"
						class="v2-sim-input"
						value={samples}
						onInput={handleSamplesChange}
						min={1}
						max={MAX_SAMPLES}
					/>
				</label>
			)}
			<Tooltip content="Only show skills and outfits currently in the Global game" position="bottom">
				<label class="v2-switch">
					<input
						type="checkbox"
						checked={hideNotInGame}
						onChange={() => setHideNotInGame(!hideNotInGame)}
					/>
					<span class="v2-switch-slider" />
					<span class="v2-switch-label">In-game only</span>
				</label>
			</Tooltip>
		</div>
	);
}

/** Advanced strip: seed, gate, threads, server, notices. */
export function SimAdvancedControls({
	globalsimUncoveredCount,
	threads,
	setThreads,
	seed,
	setSeed,
	autoSeed,
	setAutoSeed,
	gate,
	setGate,
	fieldSize,
	simServer,
	lastJob,
}: SimAdvancedProps) {
	const handleSeedChange = (e: Event) => {
		const val = parseInt((e.target as HTMLInputElement).value);
		if (Number.isFinite(val) && setSeed) setSeed(Math.max(0, Math.min(0xFFFFFFFF, val)));
	};
	const randomizeSeed = () => {
		if (setSeed) setSeed(Math.floor(Math.random() * 0xFFFFFFFF));
	};
	// The lane plan follows the server's own verdict: native threads, device,
	// measured launch cost, or the refusal that keeps it closed.
	const lanePlan = simServer
		? lanePlanOf({
			gpu: simServer.gpu ?? null,
			threads: serverAwareThreadCount(threads ?? 'auto', simServer.online),
			cores: simServer.cores,
		})
		: null;
	const jobLine = lastJobLine(lastJob);
	// The status has to name the real blocker. "not running" covers three
	// different faults here, and the browser's own refusal used to look like a
	// stopped server.
	const serverStatus = !simServer
		? null
		: simServer.online
			? simServer.tokenRejected
				? 'Wrong token. Enter the one the server was started with, then press Check.'
				: `Sim server connected. Auto uses all ${simServer.cores ? `${simServer.cores} ` : ''}cores.`
			: simServer.engineError
				? `The sim server has no engine (${simServer.engineError}). Restart sim-server.bat to download it, then press Check.`
			: simServer.access === 'denied'
				? "Chrome blocked the sim server. Allow Local network in this site's settings, then press Check."
				: simServer.access === 'prompt' && needsGestureFor(simServer.url)
					? 'Press Check, then allow access to your sim server.'
					: 'No sim server found (optional). Start sim-server.bat from the GitHub repo, then press Check.';
	return (
		<div class="v2-sim-advanced">
			{setSeed && (
				<label class="v2-setting">
					<Tooltip content="Same seed, same results" position="bottom">
						<span class="v2-setting-label">Seed</span>
					</Tooltip>
					<div class="v2-sim-seed-row">
						<input
							type="number"
							class="v2-sim-input v2-sim-seed-input"
							value={seed}
							onInput={handleSeedChange}
						/>
						<Tooltip content="Randomize seed" position="bottom">
							<button
								type="button"
								class="v2-sim-seed-btn"
								aria-label="Randomize seed"
								onClick={randomizeSeed}
							>
								<Shuffle size={14} />
							</button>
						</Tooltip>
						{setAutoSeed && (
							<Tooltip content="New seed every run" position="bottom">
								<button
									type="button"
									class={`v2-sim-seed-btn ${autoSeed ? 'active' : ''}`}
									aria-label="New seed every run"
									aria-pressed={autoSeed}
									onClick={() => setAutoSeed(!autoSeed)}
								>
									<Dices size={14} />
								</button>
							</Tooltip>
						)}
					</div>
				</label>
			)}

			{setGate && (
				<label class="v2-setting">
					<span class="v2-setting-label">Gate</span>
					<select
						class="v2-select v2-select-sm v2-field-gate-select"
						value={String(gate ?? 'auto')}
						onChange={(e) => setGate(e.currentTarget.value === 'auto' ? 'auto' : Number(e.currentTarget.value))}
					>
						<option value="auto">Random</option>
						{Array.from({ length: fieldSize ?? 0 }, (_, g) => (
							<option key={g} value={String(g)}>Gate {g + 1}</option>
						))}
					</select>
				</label>
			)}

			{setThreads && (
				<Tooltip content="CPU cores to use. Auto leaves one free" position="bottom">
					<label class="v2-setting">
						<span class="v2-setting-label">Sim threads</span>
						<select
							class="v2-select v2-select-sm"
							value={String(threads ?? 'auto')}
							onChange={(e) => setThreads(e.currentTarget.value === 'auto' ? 'auto' : Number(e.currentTarget.value))}
						>
							<option value="auto">Auto</option>
							{Array.from({ length: MAX_THREADS }, (_, i) => i + 1).map((n) => (
								<option key={n} value={String(n)}>{n}</option>
							))}
						</select>
					</label>
				</Tooltip>
			)}

			{simServer && (
				<div class="v2-sim-server-row">
					<label class="v2-setting v2-sim-server-url">
						<span class="v2-setting-label">Sim server</span>
						<input
							type="text"
							class="v2-sim-input"
							value={simServer.url}
							placeholder="http://127.0.0.1:8765"
							onInput={(e) => simServer.setUrl(e.currentTarget.value)}
						/>
					</label>
					<label class="v2-setting v2-sim-server-token">
						<span class="v2-setting-label">Token</span>
						<input
							type="password"
							class="v2-sim-input"
							value={simServer.token}
							placeholder="—"
							onInput={(e) => simServer.setToken(e.currentTarget.value)}
						/>
					</label>
					<button class="v2-button v2-button-secondary v2-sim-server-check" onClick={simServer.check}>Check</button>
				</div>
			)}

			{serverStatus && (
				<span class="v2-globalsim-notice v2-sim-server-status">{serverStatus}</span>
			)}

			{simServer && simServer.online && lanePlan && (
				<span class={`v2-globalsim-notice v2-sim-server-lane v2-sim-lane-${lanePlan.state}`}>
					<strong>{lanePlan.headline}.</strong> {lanePlan.detail}
				</span>
			)}

			{jobLine && (
				<span class="v2-globalsim-notice v2-sim-last-job">{jobLine}</span>
			)}

			{typeof globalsimUncoveredCount === 'number' && globalsimUncoveredCount > 0 && (
				<span class="v2-globalsim-notice">
					{globalsimUncoveredCount} in-game skill{globalsimUncoveredCount === 1 ? '' : 's'} can't be simulated yet.
				</span>
			)}
		</div>
	);
}

/** Phone drawer: common controls, then closed Advanced. */
export function SimulationSettings(props: SimSettingsProps) {
	const changed = props.advancedChanged ?? 0;
	return (
		<div class="v2-sim-settings">
			<SimCommonControls {...props} />
			<details class="v2-mobile-advanced">
				<summary
					aria-label={changed ? `Advanced, ${changed} changed` : undefined}
				>
					Advanced
					{changed > 0 && <span class="v2-advanced-badge" aria-hidden="true">{changed}</span>}
				</summary>
				<SimAdvancedControls {...props} />
			</details>
		</div>
	);
}

/**
 * Q3 stage 2: the evaluator's fork grouping and charge accounting.
 *
 * A fork call is one engine entry per (incumbent, seed). It re-runs the
 * incumbent once, snapshots the shared prefix, and answers one compact record
 * per variant, so a wave becomes one call per seed instead of one race per
 * move. The entry is worth its incumbent and prefix passes only when enough
 * variants share the seed: the measured gate is four. Below that the variants
 * race the ordinary gated entry.
 *
 * This module is pure. evaluator.ts owns the engine-facing side (the incumbent
 * request, the ghost list, the pool jobs), and the planning and arithmetic that
 * can be tested without a worker live here.
 */

import type { BuildRefLite } from './evaluator';

/** The smallest group whose K+2 charge can pay for the incumbent and prefix passes. */
export const FORK_MIN_GROUP = 4;

export interface ForkPendingSeed {
	/** Seed LIST POSITION the slot belongs to (the cache is indexed by position). */
	position: number;
	seed: number;
}

export interface ForkUnitInput {
	/** Caller's identity for this (ns, scenario, build) request. */
	key: string;
	ns: string;
	scenarioIdx: number;
	buildId: string;
	/** The build this unit is paired against, when the caller knows one. */
	incumbent?: BuildRefLite | null;
	/** Uncached (position, seed) slots this request still needs. */
	pending: ReadonlyArray<ForkPendingSeed>;
}

export interface ForkGroupPlan {
	ns: string;
	scenarioIdx: number;
	incumbent: BuildRefLite;
	seed: number;
	position: number;
	/** The group's builds, sorted by identity for a deterministic call. */
	variantIds: string[];
}

export interface ForkPlan {
	groups: ForkGroupPlan[];
	/** Per-unit slots that stay on the ordinary entry (K < 4 or no incumbent). */
	plain: Array<{ key: string; pending: ForkPendingSeed[] }>;
	/** Incumbent slots a fork call answers for free (K >= 4 on that seed). */
	coveredIncumbents: Array<{ ns: string; scenarioIdx: number; incumbentId: string; seed: number; position: number }>;
}

/**
 * Group a batch's uncached (variant, seed) slots by (scenario, incumbent, seed).
 * A formed group covers the incumbent's own slot too, because the fork reply
 * carries that record, so the caller must not also race it.
 *
 * `allow` keeps a (incumbent, seed) on the ordinary path after the engine
 * refused it. A seed-level fallback is deterministic, so a retry would ask the
 * same question.
 */
export function planEnsureForks(
	units: readonly ForkUnitInput[],
	minGroup: number = FORK_MIN_GROUP,
	allow?: (ns: string, scenarioIdx: number, incumbentId: string, seed: number) => boolean,
): ForkPlan {
	interface Draft {
		ns: string;
		scenarioIdx: number;
		incumbent: BuildRefLite;
		seed: number;
		position: number;
		variants: Set<string>;
	}
	const drafts = new Map<string, Draft>();
	const plain = new Map<string, ForkPendingSeed[]>();
	for (const unit of units) {
		plain.set(unit.key, [...unit.pending]);
		if (!unit.incumbent || unit.incumbent.id === unit.buildId) continue;
		const inc = unit.incumbent;
		for (const slot of unit.pending) {
			if (allow && !allow(unit.ns, unit.scenarioIdx, inc.id, slot.seed)) continue;
			const k = `${unit.ns}\u0001${unit.scenarioIdx}\u0001${inc.id}\u0001${slot.seed}`;
			let d = drafts.get(k);
			if (!d) {
				d = { ns: unit.ns, scenarioIdx: unit.scenarioIdx, incumbent: inc, seed: slot.seed, position: slot.position, variants: new Set() };
				drafts.set(k, d);
			}
			d.variants.add(unit.buildId);
		}
	}
	const groups: ForkGroupPlan[] = [];
	const coveredIncumbents: ForkPlan['coveredIncumbents'] = [];
	const formed = [...drafts.values()]
		.filter(d => d.variants.size >= minGroup)
		.sort((a, b) => a.ns.localeCompare(b.ns) || a.scenarioIdx - b.scenarioIdx
			|| a.incumbent.id.localeCompare(b.incumbent.id) || a.seed - b.seed);
	for (const d of formed) {
		const variantIds = [...d.variants].sort();
		groups.push({ ns: d.ns, scenarioIdx: d.scenarioIdx, incumbent: d.incumbent, seed: d.seed, position: d.position, variantIds });
		for (const id of variantIds) {
			const key = `${d.ns}\u0001${d.scenarioIdx}\u0001${id}`;
			const left = plain.get(key);
			if (left) {
				const at = left.findIndex((s: ForkPendingSeed) => s.seed === d.seed);
				if (at >= 0) left.splice(at, 1);
			}
		}
		const incKey = `${d.ns}\u0001${d.scenarioIdx}\u0001${d.incumbent.id}`;
		const incLeft = plain.get(incKey);
		if (incLeft) {
			const at = incLeft.findIndex((s: ForkPendingSeed) => s.seed === d.seed);
			if (at >= 0) {
				incLeft.splice(at, 1);
				coveredIncumbents.push({ ns: d.ns, scenarioIdx: d.scenarioIdx, incumbentId: d.incumbent.id, seed: d.seed, position: d.position });
			}
		}
	}
	return {
		groups,
		plain: [...plain.entries()].filter(([, p]) => p.length > 0).map(([key, pending]) => ({ key, pending })),
		coveredIncumbents,
	};
}

/** What one fork reply charged and how its variants were answered. */
export interface ForkCharge {
	variants: number;
	forked: number;
	copied: number;
	fallback: number;
	/** Engine races the reply reports (K+2 for K forked variants). */
	races: number;
}

/** The charge of one `run_fork_compact` reply, straight from its own numbers. */
export function forkChargeOf(reply: {
	races?: unknown;
	variants?: ReadonlyArray<{ copied?: unknown; fallback?: unknown; races?: unknown }>;
}): ForkCharge {
	const variants = Array.isArray(reply.variants) ? reply.variants : [];
	let copied = 0, fallback = 0, forked = 0;
	for (const v of variants) {
		if (v && v.copied === true) copied++;
		else if (v && typeof v.fallback === 'string' && v.fallback) fallback++;
		else forked++;
	}
	const races = typeof reply.races === 'number' && Number.isFinite(reply.races)
		? reply.races
		: forked + fallback + 2;
	return { variants: variants.length, forked, copied, fallback, races };
}

/** Index of a skill in a canonical list, clamped to a wire list's end. */
export function ghostOrderOf(canonicalIds: readonly string[], skillId: string, wireLen: number): number {
	const at = canonicalIds.indexOf(skillId);
	if (at < 0) return wireLen;
	return Math.max(0, Math.min(wireLen, at));
}

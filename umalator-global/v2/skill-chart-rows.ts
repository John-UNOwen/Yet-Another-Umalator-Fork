/**
 * Value matching for streamed chart rows, so unchanged skills keep their row
 * identity and skipped rows cannot go stale.
 *
 * Licensed under GPL-3.0-or-later
 */

import type { SkillChartGlobalsim, SkillChartResult } from './skill-chart-types';

function sameNumber(a: number | undefined, b: number | undefined): boolean {
	return Object.is(a, b);
}

function sameSpans(a: [number, number][] | undefined, b: [number, number][] | undefined): boolean {
	if (a === b) return true;
	if (!a || !b || a.length !== b.length) return false;
	for (let i = 0; i < a.length; i++) {
		if (!Object.is(a[i][0], b[i][0]) || !Object.is(a[i][1], b[i][1])) return false;
	}
	return true;
}

function sameGlobalsim(a: SkillChartGlobalsim | undefined, b: SkillChartGlobalsim | undefined): boolean {
	if (a === b) return true;
	if (!a || !b) return false;
	return sameNumber(a.n, b.n)
		&& sameNumber(a.ci95[0], b.ci95[0])
		&& sameNumber(a.ci95[1], b.ci95[1])
		&& sameNumber(a.winRate, b.winRate)
		&& sameNumber(a.lossRate, b.lossRate)
		&& sameNumber(a.tieRate, b.tieRate)
		&& sameNumber(a.activationMean, b.activationMean)
		&& sameNumber(a.activationRate, b.activationRate)
		&& sameNumber(a.firedMean, b.firedMean)
		&& sameNumber(a.winsGained, b.winsGained)
		&& sameNumber(a.winsLost, b.winsLost)
		&& sameNumber(a.firstRateBase, b.firstRateBase)
		&& sameNumber(a.firstRateSkill, b.firstRateSkill)
		&& sameNumber(a.seedErrors, b.seedErrors)
		&& sameNumber(a.round, b.round)
		&& sameSpans(a.activationSpans, b.activationSpans);
}

function sameNumbers(a: number[], b: number[]): boolean {
	if (a === b) return true;
	if (a.length !== b.length) return false;
	for (let i = 0; i < a.length; i++) if (!Object.is(a[i], b[i])) return false;
	return true;
}

export function sameChartResult(a: SkillChartResult, b: SkillChartResult): boolean {
	if (a === b) return true;
	if (a.id !== b.id) return false;
	if (!sameNumber(a.min, b.min) || !sameNumber(a.max, b.max) || !sameNumber(a.mean, b.mean) || !sameNumber(a.median, b.median)) return false;
	if (!sameNumber(a.sampleCount, b.sampleCount)) return false;
	if (a.runData !== b.runData) return false;
	if (!sameGlobalsim(a.globalsim, b.globalsim)) return false;
	if (!sameNumbers(a.results ?? [], b.results ?? [])) return false;
	return true;
}

/** Reuses the previous row object for unchanged skills and returns `prev` when nothing changed. */
export function mergeChartResults(
	prev: Map<string, SkillChartResult>,
	rows: readonly SkillChartResult[],
): Map<string, SkillChartResult> {
	if (rows.length === prev.size) {
		let same = true;
		let i = 0;
		for (const key of prev.keys()) {
			if (key !== rows[i]?.id) {
				same = false;
				break;
			}
			i++;
		}
		if (same) {
			for (const row of rows) {
				const old = prev.get(row.id);
				if (!old || !sameChartResult(old, row)) {
					same = false;
					break;
				}
			}
		}
		if (same) return prev;
	}
	const next = new Map<string, SkillChartResult>();
	for (const row of rows) {
		const old = prev.get(row.id);
		next.set(row.id, old && sameChartResult(old, row) ? old : row);
	}
	return next;
}

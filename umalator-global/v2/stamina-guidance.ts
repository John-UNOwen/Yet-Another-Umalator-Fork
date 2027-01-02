// 100 m is 4% of a 2500 m race. Empties closer than that only dip in the closing metres.
export const STAMINA_EARLY_METRES = 100;
export const STAMINA_EARLY_SHARE = 0.5;
export const STAMINA_FULL_SPURT_MAX = 0.8;
export const STAMINA_RECOMMENDATION = 'Try more stamina or recovery skills.';

interface StaminaStats {
	hpEmptyLeft1?: number[];
	hpEmptyLeft2?: number[];
	hpSurvivalN1?: number;
	hpSurvivalN2?: number;
	fullSpurtRate1?: number;
	fullSpurtRate2?: number;
}

export interface StaminaAdvice {
	uma: 1 | 2;
	emptyRate: number;
	earlyShare: number;
	medianLeft: number;
	percent: number;
	roundedMedian: number;
	fullSpurtRate: number;
	text: string;
}

function histogramSummary(left: number[] | undefined, n: number | undefined): { total: number; early: number; median: number } | null {
	if (!left || !n || n <= 0) return null;
	let total = 0;
	let early = 0;
	for (let i = 0; i < left.length; i++) {
		const count = left[i] || 0;
		total += count;
		if (i >= STAMINA_EARLY_METRES) early += count;
	}
	if (!(total > 0)) return null;
	let seen = 0;
	let median = 0;
	for (let i = 0; i < left.length; i++) {
		seen += left[i] || 0;
		if (seen * 2 >= total) { median = i; break; }
	}
	return { total, early, median };
}

export function staminaAdvice(gs: StaminaStats): StaminaAdvice[] {
	const out: StaminaAdvice[] = [];
	for (const uma of [1, 2] as const) {
		const left = uma === 1 ? gs.hpEmptyLeft1 : gs.hpEmptyLeft2;
		const n = uma === 1 ? gs.hpSurvivalN1 : gs.hpSurvivalN2;
		const spurt = (uma === 1 ? gs.fullSpurtRate1 : gs.fullSpurtRate2) ?? NaN;
		const sum = histogramSummary(left, n);
		if (!sum || !Number.isFinite(spurt)) continue;
		const emptyRate = sum.total / (n as number);
		const earlyShare = sum.early / (n as number);
		if (earlyShare < STAMINA_EARLY_SHARE || spurt >= STAMINA_FULL_SPURT_MAX) continue;
		const percent = Math.round(emptyRate * 100);
		const roundedMedian = Math.max(STAMINA_EARLY_METRES, Math.round(sum.median / 10) * 10);
		const text = `Uma ${uma} ran out of stamina before the finish in ${percent}% of races, often with ${roundedMedian} m to go.`;
		out.push({ uma, emptyRate, earlyShare, medianLeft: sum.median, percent, roundedMedian, fullSpurtRate: spurt, text });
	}
	return out;
}

/** The warning line, combining equal uma numbers into one sentence. */
export function staminaAdviceText(advice: readonly StaminaAdvice[]): string {
	if (advice.length === 0) return '';
	const same = advice.length === 2
		&& advice[0].percent === advice[1].percent
		&& advice[0].roundedMedian === advice[1].roundedMedian;
	const body = same
		? `Both umas ran out of stamina before the finish in ${advice[0].percent}% of races, often with ${advice[0].roundedMedian} m to go.`
		: advice.map((a) => a.text).join(' ');
	return `${body} ${STAMINA_RECOMMENDATION}`;
}

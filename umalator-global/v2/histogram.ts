// Sign-split bins keep ties neutral even when a bin also holds both sides.
export interface HistogramBin {
	start: number;
	end: number;
	count: number;
	negative: number;
	zero: number;
	positive: number;
}

export interface HistogramBarSegment {
	kind: 'uma1' | 'tie' | 'uma2';
	offset: number;
	height: number;
}

export function buildHistogramBins(results: number[], binCount = 30): { bins: HistogramBin[]; maxCount: number } {
	if (results.length === 0) return { bins: [], maxCount: 0 };

	// A loop, not Math.min(...results): spreading over ~130k margins overflows the call stack.
	let min = Infinity, max = -Infinity;
	for (const v of results) { if (v < min) min = v; if (v > max) max = v; }
	const range = max - min || 1;
	const binWidth = range / binCount;

	const bins: HistogramBin[] = [];
	for (let i = 0; i < binCount; i++) {
		bins.push({
			start: min + i * binWidth,
			end: min + (i + 1) * binWidth,
			count: 0,
			negative: 0,
			zero: 0,
			positive: 0,
		});
	}

	for (const val of results) {
		const idx = Math.min(Math.floor((val - min) / binWidth), binCount - 1);
		const bin = bins[idx];
		bin.count++;
		if (val < 0) bin.negative++;
		else if (val > 0) bin.positive++;
		else bin.zero++;
	}

	const maxCount = Math.max(...bins.map(b => b.count));
	return { bins, maxCount };
}

export function histogramBarSegments(bin: HistogramBin, maxCount: number, plotHeight: number): HistogramBarSegment[] {
	if (!(bin.count > 0) || !(maxCount > 0)) return [];
	const unit = plotHeight / maxCount;
	const out: HistogramBarSegment[] = [];
	let offset = 0;
	const add = (kind: HistogramBarSegment['kind'], count: number) => {
		if (!(count > 0)) return;
		const height = count * unit;
		out.push({ kind, offset, height });
		offset += height;
	};
	add('uma1', bin.negative);
	add('tie', bin.zero);
	add('uma2', bin.positive);
	return out;
}

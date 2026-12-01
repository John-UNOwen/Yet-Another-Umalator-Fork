import test from 'tape';
import { pushRateSample, raceRateOf, RATE_WINDOW_MS, waitLeftMs } from './wait';

const at = (races: number, seconds: number) => ({ races, at: seconds * 1000 });

test('rate window: a short stalled stretch does not collapse the rate', t => {
	// A steady 300 races/s for 70 s, then 20 s of near-idle climb screens (the
	// search-end gap that made a 20 s window read 60 races/s).
	const samples = [];
	for (let s = 0; s <= 70; s++) pushRateSample(samples, at(s * 300, s));
	for (let s = 71; s <= 90; s++) pushRateSample(samples, at(70 * 300 + (s - 70) * 60, s));
	const rate = raceRateOf(samples);
	t.ok(rate != null && rate > 230, `the 90 s window keeps the run's rate (${rate?.toFixed(0)} races/s)`);
	t.end();
});

test('rate window: the samples older than the window are dropped', t => {
	const samples = [];
	pushRateSample(samples, at(0, 0));
	pushRateSample(samples, at(50_000, 10));
	pushRateSample(samples, at(100_000, 20));
	pushRateSample(samples, at(300_000, RATE_WINDOW_MS / 1000 + 20));
	t.equal(samples[0].races, 100_000, 'the samples outside the window are gone');
	t.equal(raceRateOf(samples), 200_000 / 90, 'the rate spans only the window');
	t.end();
});

test('rate window: nothing to measure before two samples a second apart', t => {
	t.equal(raceRateOf([]), null, 'no samples');
	t.equal(raceRateOf([at(0, 0)]), null, 'one sample');
	t.equal(raceRateOf([at(0, 0), at(100, 0.5)]), null, 'under a second');
	t.equal(raceRateOf([at(500, 0), at(500, 10)]), null, 'no races in the span');
	const rate = raceRateOf([at(0, 0), at(2_000, 2)]);
	t.equal(rate, 1_000, 'a measurable span reads races per second');
	t.end();
});

test('wait left: races ahead over the rate, less the time already gone', t => {
	t.equal(waitLeftMs(40_000, 1_000, 500), 39_500, 'a known rate and a known gap');
	t.equal(waitLeftMs(0, 1_000, 500), 0, 'nothing left');
	t.equal(waitLeftMs(100, 1_000, 500), 0, 'never negative');
	t.end();
});

/**
 * Skill zone: histogram, zones, median and the key's wording.
 *
 * Run via: npm run test:skill-zone
 */
import test from 'tape';
import { summarizeSpans, zoneText, medianText, firesText, ZONE_BINS } from './skill-zone';
import type { Span } from './skill-zone';

const D = 2400; // 30 m bins

test('one stretch: cut to the real first and last start', (t) => {
	const z = summarizeSpans([[1010, 1080], [1035, 1100], [1055, 1120], [1062, 1130]], D)!;
	t.equal(z.zones.length, 1);
	t.deepEqual([z.zones[0].start, z.zones[0].end, z.zones[0].count], [1010, 1062, 4]);
	t.deepEqual(z.zones[0].bars, [
		{ start: 1010, end: 1020, count: 1 },
		{ start: 1020, end: 1050, count: 1 },
		{ start: 1050, end: 1062, count: 2 },
	], 'the outer bars are cut to the zone');
	t.equal(z.maxCount, 2);
	t.equal(z.count, 4);
	t.end();
});

test('three corners stay three zones', (t) => {
	const spans: Span[] = [];
	for (const corner of [300, 1200, 2000]) for (let i = 0; i < 20; i++) spans.push([corner + i * 5, corner + i * 5 + 60]);
	const z = summarizeSpans(spans, D)!;
	t.deepEqual(z.zones.map((q) => [q.start, q.end, q.count]), [[300, 395, 20], [1200, 1295, 20], [2000, 2095, 20]]);
	t.equal(z.zones.reduce((n, q) => n + q.bars.reduce((m, b) => m + b.count, 0), 0), 60, 'every activation is in a bar');
	t.equal(zoneText(z), '300 to 395 m, 1,200 to 1,295 m and 2,000 to 2,095 m');
	t.end();
});

test('two empty bins stay one zone, three split it', (t) => {
	t.equal(summarizeSpans([[29, 29], [31, 31]], D)!.zones.length, 1);
	const hole = summarizeSpans([[29, 29], [91, 91]], D)!;
	t.equal(hole.zones.length, 1);
	t.deepEqual(hole.zones[0].bars.map((b) => [b.start, b.end]), [[29, 30], [90, 91]], 'the hole has no bar');
	t.equal(summarizeSpans([[29, 29], [121, 121]], D)!.zones.length, 2);
	t.end();
});

test('median: a real activation, whatever the order', (t) => {
	const spans: Span[] = [[100, 900], [200, 260], [200, 240], [1500, 1510]];
	const z = summarizeSpans(spans, D)!;
	t.deepEqual(z.median, [200, 240], 'the lower middle one, ties by end');
	for (const order of [[3, 2, 1, 0], [2, 0, 3, 1], [1, 3, 0, 2]]) {
		t.deepEqual(summarizeSpans(order.map((i) => spans[i]), D), z, `order ${order.join('')}`);
	}
	t.deepEqual(spans[0], [100, 900], 'the input is left alone');
	t.deepEqual(summarizeSpans([[5, 9]], D)!.median, [5, 9]);
	t.end();
});

test('edges: start line, finish line, past the finish, nothing', (t) => {
	const long = summarizeSpans([[0, 2467], [0, 2470]], D)!;
	t.deepEqual(long.median, [0, D], 'an effect that outlasts the race ends at the finish');
	t.equal(zoneText(long), 'the start');
	t.equal(medianText(long), '0 to 2,400 m');
	t.equal(medianText(summarizeSpans([[0, 0]], D)!, true), 'the start, lasts the whole race');
	const finish = summarizeSpans([[D, D], [D - 1, D]], D)!;
	t.equal(finish.zones.length, 1, 'the finish line falls in the last bin');
	t.equal(finish.zones[0].bars.length, 1);
	t.equal(summarizeSpans([], D), null);
	t.equal(summarizeSpans(undefined, D), null, 'an engine that reports no places');
	t.equal(summarizeSpans([[NaN, 5]], D), null);
	t.equal(summarizeSpans([[1, 2]], 0), null);
	t.end();
});

test('wording', (t) => {
	const heal = summarizeSpans([[1623.4, 1623.4]], D)!;
	t.equal(zoneText(heal), '1,623 m');
	t.equal(medianText(heal), '1,623 m');
	const many = summarizeSpans([0, 1, 2, 3, 4].map((i): Span => [100 + i * 300, 100 + i * 300]), D)!;
	t.equal(zoneText(many), '5 places, 100 to 1,300 m');
	t.equal(firesText(0.91, 200), 'Fires in 91% of 200 races');
	t.equal(firesText(1, 1000), 'Fires in 100% of 1,000 races');
	t.equal(firesText(0.999, 1000), 'Fires in over 99% of 1,000 races');
	t.equal(firesText(0.004, 1000), 'Fires in under 1% of 1,000 races');
	t.equal(firesText(0, 25), 'Never fired in 25 races');
	t.equal(ZONE_BINS, 80);
	t.end();
});

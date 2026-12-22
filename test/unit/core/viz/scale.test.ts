import assert from "node:assert/strict";
import test from "node:test";
import { bins, boxStats, correlation, makeScale, quantile, summary } from "../../../../src/core/viz/scale.ts";

test("ticks are round numbers that enclose the data", () => {
	const scale = makeScale(3, 97, 5);
	assert.deepEqual(scale.ticks.map((tick) => tick.text), ["0", "20", "40", "60", "80", "100"]);
	assert.deepEqual([scale.at(0), scale.at(50), scale.at(100)], [0, 0.5, 1]);
	assert.deepEqual(makeScale(0, 0.3, 3).ticks.map((tick) => tick.text), ["0.0", "0.1", "0.2", "0.3"]);
	assert.deepEqual(makeScale(0, 2_000_000, 2).ticks.map((tick) => tick.text), ["0", "1M", "2M"]);
	assert.equal(makeScale(5, 5, 4).at(5), 0.5, "constant data sits in the middle");
	assert.deepEqual(makeScale(1, 1000, 4, { log: true }).ticks.map((tick) => tick.text), ["1", "10", "100", "1k"]);
	assert.deepEqual([makeScale(0, 9.7, 5, { exact: true }).at(0), makeScale(0, 9.7, 5, { exact: true }).at(9.7)], [0, 1]);
	for (const [low, high] of [[-1e100, 1e100], [1e-12, 2e-12], [-3, 4e9], [0, 1e100], [1, 1.0000000000000002], [0, 1e-100], [1e16, 1e16 + 2]] as const) {
		const ticks = makeScale(low, high, 6).ticks;
		assert.ok(ticks.length >= 2 && ticks.length <= 14, `${low}..${high}: ${ticks.length}`);
		assert.ok(ticks.every((tick) => tick.text.length <= 9), ticks.map((tick) => tick.text).join());
		assert.equal(new Set(ticks.map((tick) => tick.text)).size, ticks.length, "labels are distinct");
	}
});

test("statistics match their textbook definitions", () => {
	const data = [2, 4, 4, 4, 5, 5, 7, 9];
	assert.deepEqual(summary(data), { n: 8, mean: 5, median: 4.5, sd: Math.sqrt(32 / 7) });
	assert.equal(quantile([1, 2, 3, 4], 0.25), 1.75);
	assert.deepEqual(boxStats([1, 2, 3, 4, 5, 100]), { low: 1, q1: 2.25, median: 3.5, q3: 4.75, high: 5, outliers: [100], n: 6 });
	const histogram = bins(data, 20);
	assert.equal(histogram.counts.reduce((sum, count) => sum + count, 0), data.length, "every value is in one bin");
	assert.ok(histogram.start <= 2 && histogram.start + histogram.step * histogram.counts.length >= 9);
	assert.deepEqual(bins([3, 3, 3], 20).counts, [3]);
	const moments = bins([1767225600000, 1767225600001], 30);
	assert.ok(moments.start + moments.step * moments.counts.length >= 1767225600001 && moments.counts.length > 1, "a millisecond between two moments is a difference");
	assert.deepEqual(bins([0.002, 0.002], 20), { start: 0.0015, step: 0.001, counts: [2] }, "constant fractions get an edge on each side");
	const large = Array.from({ length: 5000 }, (_, i) => Math.sin(i) * 50);
	assert.ok(bins(large, 30).counts.length <= 30);
	assert.equal(bins([0, 0, 0, 0, 0, 0, 0, 0, 1e9], 30).counts.reduce((sum, count) => sum + count, 0), 9);
});

test("neighbouring ticks stay distinct next to a large offset", () => {
	for (const [low, high] of [[1e9, 1e9 + 1], [-1e6 - 0.5, -1e6], [123456.7, 123456.8]] as const) {
		const ticks = makeScale(low, high, 5).ticks;
		assert.equal(new Set(ticks.map((tick) => tick.text)).size, ticks.length, ticks.map((tick) => tick.text).join());
		assert.ok(ticks.every((tick) => Math.abs(Number(tick.text) - tick.value) < 1e-3), ticks.map((tick) => tick.text).join());
	}
	assert.ok(makeScale(2.1, 2.9, 5, { log: true, exact: true }).ticks.length >= 2, "a short log axis still has labels");
	assert.equal(correlation([[0.1, 0.1], [0.1, 0.1], [0.1, 0.1], [0.1, 0.1], [0.1, 0.1], [0.1, 0.1]]), undefined);
});

test("every axis has ticks inside it, however narrow the range", () => {
	for (const [low, high, options] of [
		[7.301574636856827e98, 7.301574636857556e98, { log: true, exact: true }], [-4.1711197207964454e77, -4.1711197207547344e77, { exact: true }],
		[-0.00042233781862223744, -0.0004223378186218151, {}], [1.1, 4.9, { exact: true }], [100, 100.0000001, { log: true }], [100, 100, { log: true }], [2.1, 2.9, { log: true, exact: true }],
	] as const) {
		const scale = makeScale(low, high, 2, options), texts = scale.ticks.map((tick) => tick.text);
		assert.ok(texts.length >= 1 && new Set(texts).size === texts.length, `${low}..${high}: ${texts.join()}`);
		assert.ok(scale.ticks.every((tick) => scale.at(tick.value) > -1e-6 && scale.at(tick.value) < 1 + 1e-6), `${low}..${high}: ${texts.join()}`);
	}
});

test("rounding never turns a whisker into an outlier", () => {
	assert.deepEqual(boxStats([0.05, 0.2, 0.25, 0.3, 0.45]), { low: 0.05, q1: 0.2, median: 0.25, q3: 0.3, high: 0.45, outliers: [], n: 5 });
	assert.deepEqual(boxStats([5, 20, 25, 30, 45]).outliers, []);
	assert.deepEqual(boxStats([4.9, 20, 25, 30, 45.1]).outliers, [4.9, 45.1]);
	assert.deepEqual(boxStats([1, 1, 1, 1, 1.001]).outliers, [1.001]);
});

test("large numbers keep their exact place in bins and boxes", () => {
	assert.deepEqual(bins([0, 999_999_999, 1_000_000_000, 2_000_000_000], 30).counts, [2, 2]);
	assert.deepEqual(bins([0, 0.1, 0.2, 0.3, 0.6], 4).counts.reduce((sum, count) => sum + count, 0), 5);
	assert.deepEqual(boxStats([1767225600000, 1767225600000, 1767225600000, 1767225600000, 1767225600001]).outliers, [1767225600001]);
});

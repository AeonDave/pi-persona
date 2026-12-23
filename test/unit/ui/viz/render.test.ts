import assert from "node:assert/strict";
import test from "node:test";
import { visibleWidth } from "@earendil-works/pi-tui";
import { parseChart } from "../../../../src/core/viz/spec.ts";
import { renderChart, type ChartStyle } from "../../../../src/ui/viz/render.ts";

const style = (width: number, glyphs: ChartStyle["glyphs"] = "full"): ChartStyle => ({ width, glyphs, paint: (_role, text) => text });
const draw = (source: string, width = 60, glyphs: ChartStyle["glyphs"] = "full"): string[] => renderChart(parseChart(source), style(width, glyphs));

const samples: Record<string, string> = {
	line: "line Revenue\nmonth, 2025, 2026\nJan, 12, 15\nFeb, , 19\nMar, 13, 22",
	formula: "line\ny = tan(x)\nz = exp(x)\nx = -2pi..2pi",
	scatter: "scatter Points\nx, y\n1, 2\n2, 3.9\n3, 6.1\nfit",
	log: "line\nn, time\n10, 1\n1000, 50\n100000, 9000\ny = log\nx = log",
	dates: "line\nday, hits\n2026-01-01, 5\n2026-01-02, 9\n2026-03-01, 2",
	bar: "bar Teams\nteam, a, b\nVery long team name that cannot fit in the label column, 12, -3\n漢字チーム, -8, 40.123456789",
	hist: "hist Ages\n12 15 15 16 18 21 22 22 23 25 31 44",
	box: "box Latency\nMilan, 1, 2, 3, 4, 50\nOslo, 2, 3, 3, 4",
	heat: "heat\n, a, b, c\nx, 1, -0.5, 0\ny, 0.25, , 1",
	array: "array Search\n2, 5, 8, 12, 16, 23, 38, 56, 72, 91, 100, 101, 102\nlo: 4, mid: 6, hi: 12\ndim: 0..3",
	register: "bits Float\nsign, 1\nexponent, 8\nfraction, 23",
	packet: "bits\nVersion, 4\nIHL, 4\nECN, 2\nLength, 22\nSource, 32\nOptions, 40",
};

test("every kind fits every width on every terminal, or says why not", () => {
	for (const [name, source] of Object.entries(samples)) {
		for (const glyphs of ["full", "basic", "ascii"] as const) {
			for (const width of [30, 31, 37, 45, 60, 79, 84, 200]) {
				const rows = draw(source, width, glyphs);
				assert.ok(rows.length >= 3 && rows.length <= 30, `${name} ${glyphs} ${width}: ${rows.length} rows`);
				for (const row of rows) assert.ok(visibleWidth(row) <= Math.min(width, 84), `${name} ${glyphs} ${width}: ${visibleWidth(row)} “${row}”`);
				if (glyphs === "ascii") assert.doesNotMatch(rows.join(""), /[\u2500-\u28ff]/, `${name} uses only ASCII drawing characters`);
				if (glyphs === "basic") assert.doesNotMatch(rows.join(""), /[\u2580-\u259f](?<![▀▄█░▒▓■])|[\u2800-\u28ff]/, `${name} avoids characters old consoles lack`);
				if (glyphs === "basic") assert.doesNotMatch(rows.join(""), /[━┃●○]/, `${name} avoids characters old consoles lack`);
			}
		}
		assert.throws(() => draw(source, 20), /needs 30 columns/);
	}
});

test("bars are proportional and share a zero line", () => {
	const cells = (row: string): number => [...row].reduce((sum, char) => sum + (char === "▄" ? 1 : "▖▗".includes(char) ? 0.5 : 0), 0);
	const rows = draw("bar\nk, v\na, 100\nb, 50\nc, -25\nd, 0").slice(1);
	const [a, b, c, d] = rows.map(cells);
	assert.ok(Math.abs(b! / a! - 0.5) < 0.03 && Math.abs(c! / a! - 0.25) < 0.03, `${a} ${b} ${c}`);
	assert.equal(d, 0);
	assert.equal(new Set(rows.map((row) => row.indexOf("│"))).size, 1);
	assert.ok(rows[2]!.indexOf("▄") < rows[2]!.indexOf("│"));
	assert.match(draw("bar\nk, v\na, 1000000\nb, 1")[2]!, /[▄▖]/, "a small value is still visible");
});

test("ticks sit on their rows and points on their values", () => {
	const rows = draw("scatter\nx, y\n0, 0\n5, 50\n10, 100", 60);
	const plot = rows.filter((row) => /[│┤]/.test(row));
	const at = (label: string): string => plot.find((row) => row.trimStart().startsWith(`${label} ┤`))!;
	assert.match(at("0"), /┤[⠀-⣿]/, "the first point is on the 0 row in the first column");
	assert.match(at("100"), /[⠀-⣿]$/, "the last point is on the 100 row in the last column");
	assert.match(rows.at(-1)!, /n = 3 · r = 1/);
});

test("curves break at asymptotes and gaps instead of inventing data", () => {
	const tangent = draw("line\ny = tan(x)\nx = 0..pi", 60).filter((row) => /[│┤]/.test(row));
	assert.ok(tangent[0]!.search(/[\u2801-\u28ff]\D*$/) < tangent.at(-1)!.search(/[\u2801-\u28ff]/), "the left branch leaves at the top, the right one enters at the bottom");
	assert.ok(tangent.some((row) => (row.match(/[\u2801-\u28ff]/g) ?? []).length < 4), "nothing joins them");
	const gap = draw("line\nx, y\n0, 5\n1, 5\n2, \n3, 5\n4, 5", 60);
	const row = gap.find((line) => /[\u2801-\u28ff]/.test(line))!;
	assert.match(row, /[\u2801-\u28ff][^\u2801-\u28ff]{8,}[\u2801-\u28ff]/, "a missing value is a hole");
	assert.throws(() => draw("line\ny = sqrt(x)\nx = -5..-1"), /nothing to draw/);
});

test("arrays keep pointers under their cells when they wrap", () => {
	const rows = draw(samples.array!, 40);
	const pointer = rows.findIndex((row) => row.includes("↑mid"));
	const column = rows[pointer]!.indexOf("↑mid");
	const values = rows[pointer - 2]!, start = values.lastIndexOf("│", column), cell = values.slice(start + 1, values.indexOf("│", start + 1));
	assert.equal(cell.trim(), "38");
	assert.match(draw("array\n7, 8\ndim: 0", 40, "ascii").join("\n"), /\(7\)/, "ruled out without color too");
});

test("long charts say what they leave out", () => {
	const rows = draw(`bar\nk, v\n${Array.from({ length: 70 }, (_, i) => `row${i}, ${i}`).join("\n")}`);
	assert.equal(rows.at(-1), "… 30 more rows");
	assert.ok(rows.length <= 42);
});

test("a change of width never changes what a drawing says", () => {
	const source = "bits\nhigh, 16, 0xABCD\nlow, 16, 0x1234";
	for (const width of [30, 60]) {
		const text = draw(source, width).join("\n");
		assert.match(text, /0xABCD/);
		assert.match(text, /0x1234/);
		assert.match(text, /^ *31/m, `${width}: the highest bit is first`);
	}
	const packet = draw("bits\nVersion, 4, 4\nLength, 28, 60\nSource, 40, 10.0.0.1", 80).join("\n");
	assert.match(packet, /10\.0\.0\.1/, "values of long layouts are listed");
	const bars = draw("bar\nk, v\nabcdefghij, -123456789012345\nabcdefghik, 1234567890123456", 30).slice(1);
	assert.match(bars[0]!, /[▄▗]│/, "a negative bar stays visible beside long labels");
	assert.throws(() => draw(`array\n${"1 ".repeat(250)}\n${"1, 2\n".repeat(900)}`), /rows/);
});

test("data is never hidden as an asymptote and cut curves say so", () => {
	const plot = (source: string): string[] => draw(source).filter((row) => /[│┤]/.test(row));
	assert.ok(plot("line\nx, y\n0, -10\n1, 10\ny = -1..1").every((row) => /[\u2801-\u28ff]/.test(row)), "measured points are joined through the plot");
	assert.match(draw("line\ny = exp(x)\nx = 0..100").at(-1)!, /beyond|outside/);
	assert.doesNotMatch(draw("line\ny = sin(x)").at(-1)!, /beyond|outside/);
});

test("legends and statistics tell the real numbers", () => {
	const heat = draw("heat\nk, a, b, c, d, e, f, g\nx, -1, 0, 1, 2, 3, , 100.0", 30, "ascii");
	assert.match(heat.at(-1)!, /-100 .* 100$/, "the ends of a two-sided scale are symmetric");
	assert.match(heat.at(-2)!, /\?/, "a missing cell is not the lowest shade");
	const constant = draw("hist\n0.001 0.001").join("\n");
	assert.match(constant, /mean 0\.001 · median 0\.001 · sd 0/);
	assert.match(constant, /0\.0005 .*0\.0015/);
});

test("ASCII drawings use ASCII punctuation", () => {
	for (const source of ["bits\nflags, 8", "bar\nk, v, w\na, 1, \nA name too long for its column to fit here, 2, 3", samples.hist!, samples.scatter!]) {
		assert.doesNotMatch(draw(source, 40, "ascii").join("\n"), /[^\x00-\x7f]/);
	}
});

test("a range without data is an explanation, not an empty frame", () => {
	for (const source of ["line\nx, y\n0, 700\n1, 900\ny = 0..1", "scatter\nx, y\n0, 700\nx = 5..9", "line\ny = x + 50\nx = 0..1\ny = 0..1"]) assert.throws(() => draw(source), /nothing to draw in this range/, source);
	assert.ok(draw("line\nx, y\n0, -700\n1, 900\ny = 0..1").length > 5, "a line through the range is still drawn");
});

test("long cells and labels shrink before a narrow terminal refuses them", () => {
	for (const width of [30, 31, 33]) {
		for (const source of [`array\n2026-01-01: 1, ${"x".repeat(30)}, 3\nb: 4, 5, 6`, `heat\nx, a name, s1\n${"x".repeat(16)}, 104.4, 7.358152022286389e21`]) {
			assert.ok(draw(source, width).every((row) => visibleWidth(row) <= width), `${width} ${source}`);
		}
	}
});

test("many one-bit flags keep readable bit numbers and values", () => {
	const flags = (name: (i: number) => string): string => `bits\n${Array.from({ length: 16 }, (_, i) => `${name(i)}, 1, ${i % 2}`).join("\n")}`;
	assert.match(draw(flags((i) => `F${i.toString(16)}`), 78).join("\n"), /15 14 13 12 11 10/);
	const narrow = draw(flags((i) => `FLAG${i}`), 40).join("\n");
	assert.match(narrow, /^ *15 │/m);
	assert.match(narrow, /FLAG15 = 1/);
});

test("a real peak stays in view, a pole is cut", () => {
	for (const formula of ["exp(-(x-5)^2/0.02)", "1/(1+100*(x-1)^2)", "-exp(-(x-5)^2/0.02)"]) {
		const rows = draw(`line\ny = ${formula}\nx = 0..10`);
		assert.match(rows.join("\n"), formula.startsWith("-") ? /-1\.0 ┤.*[\u2801-\u28ff]/ : /1\.0 ┤.*[\u2801-\u28ff]/, formula);
		assert.doesNotMatch(rows.at(-1)!, /beyond/);
	}
	for (const formula of ["tan(x)", "1/x", "1/(x-0.31)^2", "exp(5x)"]) assert.match(draw(`line\ny = ${formula}\nx = -10..10`).at(-1)!, /beyond/, formula);
});

test("the edges of a single bin are exact", () => {
	assert.match(draw("hist\n12.5 12.5").join("\n"), /7\.5 .*17\.5/);
	assert.match(draw("hist\n10000 10000").join("\n"), /9999\.5 .*10000\.5/);
});

test("moments a few milliseconds apart are not drawn as one", () => {
	const spread = (rows: string[]): number => new Set(rows.flatMap((row) => [...row].flatMap((char, i) => /[\u2801-\u28ff]/.test(char) ? [i] : []))).size;
	assert.ok(spread(draw("line\nt, ms\n2026-01-01T00:00:00.000Z, 1\n2026-01-01T00:00:00.100Z, 2")) > 40);
	assert.ok(spread(draw("line\nt, ms\n1767225600000, 1\n1767225600100, 2")) > 40);
	assert.ok(spread(draw("line\nt, ms\n1767225600000, 1\n1767225600001, 2")) > 35);
});

test("a line that only crosses the x range is drawn, with a y axis that fits it", () => {
	const rows = draw("line Ramp\nx, y\n0, 0\n10, 10\nx = 2..8");
	assert.match(rows.join("\n"), /^ *8 ┤/m);
	assert.match(rows.join("\n"), /^ *2 ┤/m);
	assert.throws(() => draw("line\nx, y\n0, 0\n5, \n10, 10\nx = 2..8"), /nothing to draw/, "a gap is not joined");
	assert.match(draw("line\nx, y\n0, 1\n10, 1000000\nx = 2..4\ny = log").join("\n"), /^ *100 ┤/m, "on a log axis the line is straight in the logarithm");
	assert.ok(draw("line\nx, y\n0, 1\n10, 1000000\nx = 2..4\ny = log").some((row) => /[\u2801-\u28ff]/.test(row)));
	assert.ok(draw("line\nx, y\n1, 0\n1000, 30\nx = 10..100 log").join("\n").includes("20 ┤"), "and on a log x axis in the logarithm of x");
});

test("grouped bars match their legend without color", () => {
	const rows = draw("bar\nk, A, B\nx, 10, 20", 50, "ascii");
	assert.match(rows.join("\n"), /\* A {2}o B[\s\S]*\|\*{5,} 10[\s\S]*\|o{10,} 20/);
});

test("a wave too fast for the chart is refused, not drawn as a slow one", () => {
	for (const [hertz, width] of [[60, 60], [60, 61], [119, 60], [1000, 80], [4800, 60]] as const) {
		assert.throws(() => draw(`line\ny = sin(2*pi*${hertz}*x)\nx = 0..2`, width), /too fast .* narrow the x range/, `${hertz} Hz, ${width} columns`);
	}
	for (const formula of ["sin(2*pi*20*x)", "tan(x)", "floor(5x)", "1/x", "sin(1/x)", "exp(-x/5)*sin(3x)", "sign(x)", "abs(x-1)", "x^9", "0"]) assert.ok(draw(`line\ny = ${formula}\nx = -2..2`).length > 5, formula);
	assert.ok(draw("line\ny = 10^(3x)\nx = 0..3\ny = log").length > 5);
});

test("whole numbers on the x axis have whole ticks", () => {
	for (const last of [2025, 2026, 2029]) {
		const rows = draw(`line\nyear, sales\n${Array.from({ length: last - 2023 }, (_, i) => `${2024 + i}, ${i * 10}`).join("\n")}`);
		assert.doesNotMatch(rows.at(-2)!, /20\d\d\./, String(last));
		assert.match(rows.at(-2)!, /2024 .*20\d\d/);
	}
});

test("what lies outside the axis is not drawn on its edge", () => {
	for (const source of ["scatter\nx, y\n0, 15000\n1, 15000\ny = 1..10000 log", "line\nx, y\n0, 102\n1, 102\ny = 0..100", "scatter\nx, y\n10.1, 5\nx = 0..10"]) assert.throws(() => draw(source), /nothing to draw in this range/, source);
	assert.ok(draw("scatter\nx, y\n0, 0\n10, 100\nx = 0..10\ny = 0..100").some((row) => /100 ┤.*[\u2801-\u28ff]$/.test(row)), "the ends belong to the axis");
});

test("formulas show narrow pulses, steep lines and constants as they are", () => {
	const pulse = draw("line\ny = max(0, 1-100*abs(x-1))\nx = 0..10\ny = 0..1", 64);
	assert.ok(pulse.filter((row) => /[\u2801-\u28ff]/.test(row)).length > 8, pulse.join("\n"));
	assert.ok(draw("line\ny = 10000x\nx = -10..10\ny = -1..1").filter((row) => /[\u2801-\u28ff]/.test(row)).length > 8, "a steep line is no asymptote");
	assert.ok(draw("line\ny = sin(x)^2 + cos(x)^2").length > 5, "rounding noise is no fast wave");
	for (const formula of ["tan(x)", "1/x"]) assert.ok(draw(`line\ny = ${formula}\nx = -5..5\ny = -4..4`).some((row) => (row.match(/[\u2801-\u28ff]/g) ?? []).length < 5), `${formula}: no wall at the pole`);
});

test("numbers beside a drawing tell close values apart", () => {
	assert.match(draw("heat\nk, A, B, C, D, E\nX, 10000, 10001, 10002, 10003, 10004", 30).at(-1)!, /10000 .* 10004$/);
	assert.match(draw("hist\n100000 100001 100002 100003 100004 100009").at(-1)!, /mean 100003\.\d.* median 100002\.5/);
	assert.doesNotMatch(draw("scatter\nx, y\n1, 1\n2, 2\n3, 3\n4, 4.2").at(-1)!, /r = 1$/, "almost a line is not a perfect one");
	assert.match(draw("scatter\nx, y\n1, 3\n2, 2\n3, 1").at(-1)!, /r = -1$/);
	assert.match(draw("box\ngroup, a, b\nControl, 10, 12\nTreatment, ,\nBaseline, 8, 9").join("\n"), /Treatment +–/);
});

test("a series hidden behind another one is named", () => {
	const note = /A is hidden behind another series/;
	assert.match(draw("line\nx, A, B\n0, 49, 51\n1, 49, 51\ny = 0..100").at(-1)!, note);
	assert.match(draw("scatter\nx, A, B\n0, 5, 5\n1, 6, 6").at(-1)!, note);
	assert.doesNotMatch(draw("line\nx, A, B\n0, 10, 90\n1, 90, 10").at(-1)!, /hidden/);
});

test("the branches of a pole reach the edges and are not joined", () => {
	for (const formula of ["1/(x-2)", "1/x", "50 + 3/(x+7)"]) {
		const rows = draw(`line\ny = ${formula}\nx = -100..100\ny = -100..100`).filter((row) => /[│┤]/.test(row));
		assert.match(rows[0]!, /[\u2801-\u28ff]/, `${formula}: the upper branch reaches the top`);
		assert.match(rows.at(-1)!, /[\u2801-\u28ff]/, `${formula}: the lower branch reaches the bottom`);
	}
	const step = draw("line\ny = abs(x)/x\nx = -5..5\ny = -4..4").filter((row) => /[│┤]/.test(row));
	assert.doesNotMatch(step[0]! + step.at(-1)!, /[\u2801-\u28ff]/, "a step is no pole");
});

test("a constant is one straight line on every terminal", () => {
	for (const glyphs of ["full", "basic", "ascii"] as const) {
		const plain = draw("line T\ny = 1\nx = -10..10", 84, glyphs), noisy = draw("line T\ny = sin(x)^2 + cos(x)^2\nx = -10..10", 84, glyphs);
		assert.deepEqual(noisy.slice(1), plain.slice(1), glyphs);
	}
});

test("an outlier that has no room beside the median is counted in a note", () => {
	const source = "box\ngroup, samples\nCache, 1, 1, 1, 1, 2\nDatabase, 800, 900, 1000, 1100, 1200";
	assert.match(draw(source).at(-1)!, /Cache: 1 outlier at the median/);
	assert.doesNotMatch(draw("box\nA, 1, 2, 3, 4, 50").at(-1)!, /outlier/);
});

test("only points exactly on a line have r = 1", () => {
	assert.doesNotMatch(draw("scatter\nx, y\n0, 0\n1, 1000000\n2, 2000001").at(-1)!, /r = 1$/);
	const line = Array.from({ length: 60 }, (_, i) => `${i / 10}, ${(i * 0.37 + 0.1).toFixed(2)}`).join("\n");
	assert.match(draw(`scatter\nx, y\n${line}`).at(-1)!, /r = 1$/);
});

test("moments in milliseconds keep their last digits in fits, formulas and histogram edges", () => {
	const height = (rows: string[]): number => rows.filter((row) => /[│┤].*[\u2801-\u28ff]/.test(row)).length;
	assert.ok(height(draw("scatter Clock\nx, timestamp\n0, 1767225600000\n1, 1767225600001\nfit")) > 6, "the fitted line climbs from the first point to the last");
	assert.ok(height(draw("line\ny = 1767225600000 + x\nx = 0..1")) > 6);
	assert.match(draw("hist Events\n1767225600123, 1767225600123").join("\n"), /1767225600122\.5/);
});

test("a heat map whose shown rows have no values says so", () => {
	const empty = Array.from({ length: 40 }, (_, i) => `D${i + 1}, NA, NA`).join("\n");
	for (const width of [30, 80]) for (const glyphs of ["full", "ascii"] as const) {
		assert.throws(() => draw(`heat\nday, A, B\n${empty}\nD41, 1, 2`, width, glyphs), /first rows have no values/);
	}
});

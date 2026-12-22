import assert from "node:assert/strict";
import test from "node:test";
import { parseChart } from "../../../../src/core/viz/spec.ts";

const values = (source: string) => parseChart(source).rows.map((row) => [row.label, ...row.values]);

test("the documented form: kind and title, then CSV with a header", () => {
	const chart = parseChart("line Revenue, by month (k€)\nmonth, 2025, 2026\nJan, 12, 15\nFeb, , 19.5\n");
	assert.equal(chart.kind, "line");
	assert.equal(chart.title, "Revenue, by month (k€)");
	assert.equal(chart.axis, "month");
	assert.deepEqual(chart.series, ["2025", "2026"], "years are names, not data");
	assert.deepEqual(chart.rows.map((row) => row.values), [[12, 15], [undefined, 19.5]]);
});

test("forms that models write by habit are read the same way", () => {
	const expected = [["Jan", 1200, 3], ["Feb", 14, -4]];
	for (const body of [
		"m,a,b\nJan,1200,3\nFeb,14,-4", "| m | a | b |\n|---|--:|:-:|\n| Jan | 1,200 | 3 |\n| Feb | 14 | -4 |",
		"m\ta\tb\nJan\t1200\t3\nFeb\t14\t−4", "m;a;b\nJan;1200;3\nFeb;14,0;-4", '"m","a","b"\n"Jan","1,200","3"\n"Feb","14","-4"', "m, a, b\nJan, 1.2k, €3\nFeb, 14%, -4",
	]) assert.deepEqual(values(`bar T\n${body}`), expected, body);
	assert.deepEqual(values("bar\nJan, 1\nFeb, 2"), [["Jan", 1], ["Feb", 2]], "a missing header never swallows a value");
	const hours = parseChart("heat\nday, 0, 1, 2, 3\nMon, 5, 0, 7, 1\nTue, 1, 2, 3, 9");
	assert.deepEqual([hours.series, hours.rows.length], [["0", "1", "2", "3"], 2], "names that count are a header");
	assert.throws(() => parseChart("heat\nMon, 5, 0, 7\nTue, 1, 2, 3"), /name the columns/, "columns without names cannot be told apart");
	assert.deepEqual(values("bar\nJan: 1\nFeb: 2"), [["Jan", 1], ["Feb", 2]]);
	assert.deepEqual(values("line\n0, 1\n1, 4"), [["0", 1], ["1", 4]]);
	for (const [head, kind] of [["type: bar\ntitle: Hits", "bar"], ["Bar chart: Hits", "bar"], ["bar: Hits", "bar"]] as const) {
		const chart = parseChart(`${head}\nk, v\na, 1`);
		assert.deepEqual([chart.kind, chart.title], [kind, "Hits"], head);
	}
	assert.equal(parseChart("k, v\na, 1", "bar Hits").title, "Hits", "the kind may be on the fence line");
});

test("formulas and axis ranges sit beside data", () => {
	const chart = parseChart("scatter Fit\nx, y\n1, 2\n2, 4.1\nmodel = max(2x, 0)\nx = 0..2pi\ny: 1..100 log");
	assert.equal(chart.rows.length, 2);
	assert.deepEqual(chart.formulas.map((formula) => [formula.name, formula.at(3)]), [["model", 6]]);
	assert.deepEqual(chart.x, { min: 0, max: 2 * Math.PI, log: false });
	assert.deepEqual(chart.y, { min: 1, max: 100, log: true });
	assert.equal(parseChart("line\nf(t) = 2t").formulas[0]!.at(2), 4);
	assert.equal(parseChart("line\ny = 3").formulas[0]!.at(9), 3);
	const named = parseChart("line Logistic\nx, logistic, derivative\ny = 1/(1+exp(-x))\ny = x/2\nx = -6..6");
	assert.deepEqual([named.rows.length, named.series, named.formulas.length], [0, [], 2], "a header without rows beside formulas holds no data to lose");
	assert.throws(() => parseChart("line\nJan, 5\ny = x"), /numeric x/, "a row with a value is never taken for that header");
	const trend = parseChart("scatter\nx, y\n0, 1\n1, 3\n2, 5\nfit").formulas[0]!;
	assert.deepEqual([trend.name, trend.at(10)], ["fit: y = 2x + 1", 21], "the line is computed, not guessed by the model");
});

test("hist takes raw numbers and box one group per row or per column", () => {
	assert.deepEqual(parseChart("hist Ages\n12, 15 18\n21\n").rows[0]!.values, [12, 15, 18, 21]);
	const named = parseChart("hist\nage\n12\n15");
	assert.deepEqual([named.axis, named.rows[0]!.values], ["age", [12, 15]]);
	const groups = [["A", 1, 2, 3], ["B", 4, 5, 6]];
	assert.deepEqual(values("box\nA, 1, 2, 3\nB, 4, 5, 6"), groups);
	assert.deepEqual(values("box\ngroup, values\nA, 1, 2, 3\nB, 4, 5, 6"), groups);
	assert.deepEqual(values("box\nA, B\n15, 4\n12, 5\n13, 6"), [["A", 15, 12, 13], ["B", 4, 5, 6]]);
});

test("array and bits describe data structures with the same rows and settings", () => {
	const search = parseChart("array Find 23\n2, 5, 8, 12, 16, 23, 38\nL: 4, M: 5, R: 6\ndim: 0..3");
	assert.deepEqual(search.rows.map((row) => row.texts), [["2", "5", "8", "12", "16", "23", "38"]]);
	assert.deepEqual([search.marks, search.dim], [[{ name: "L", at: 4 }, { name: "M", at: 5 }, { name: "R", at: 6 }], [0, 3]]);
	const both = parseChart("array\nnums: [2, 7, 11]\ndp: 0, 1, 1\ni=2 j=0");
	assert.deepEqual(both.rows.map((row) => [row.label, ...row.texts]), [["nums", "2", "7", "11"], ["dp", "0", "1", "1"]]);
	assert.deepEqual(both.marks.map((mark) => mark.at), [2, 0]);
	const float = parseChart("bits IEEE 754\nsign, 1, 0\nexponent, 8, 10000010\nfraction: 23");
	assert.deepEqual(float.rows.map((row) => [row.label, row.values[0], row.texts[0]]), [["sign", 1, "0"], ["exponent", 8, "10000010"], ["fraction", 23, ""]]);
	for (const [source, message] of [
		["array\n1, 2\ni: 2", /index 2/], ["array\n1, 2\ndim: 1..5", /index 5/], ["bits\nsign, 0", /whole number of bits/], ["bits\na, 600", /512 bits/],
		["array\n" + "1, ".repeat(300) + "1", /256/],
	] as const) assert.throws(() => parseChart(source), message, source);
});

test("a chart that could mislead is refused with the reason", () => {
	for (const [source, message] of [
		["pizza T\na, 1", /pizza.*line, scatter, bar, hist, box, heat, array or bits/], ["bar T", /no data/], ["bar\nk, v\nNew York, NY, 5", /3 values, expected 2/],
		["bar\nk, v\na, 12ms", /“12ms” is not a number/], ["bar\nk, v\na, x", /“x” is not a number/], ["hist\n0-10, 5", /raw numbers/],
		["line\nk, v\na, 1\nf = 2x", /numeric x/], ["line\ny = foo(x)", /foo/], ["line\nx = 5..1\ny = x", /range/], ["scatter\nk, v\na, 1", /numeric x/],
		["bar\nk, v\na, 1\ny = 0..1 log", /log/], ["line\nx, y\n1, 0\n2, 5\ny = log", /positive/],
		[`line\nx${", s".repeat(9)}\n1${", 1".repeat(9)}`, /8 series/],
	] as const) assert.throws(() => parseChart(source), message, source);
});

test("terminal control sequences never survive from the source", () => {
	const chart = parseChart("bar \u001b[31mT\u0007\nk, v\n`a`\u001b]0;x\u0007\u202e, 1");
	assert.doesNotMatch(JSON.stringify([chart.title, chart.rows[0]!.label]), /\\u001b|\\u0007|\u202e|`/);
});

test("hostile or broken input is answered quickly", () => {
	const long = 60_000;
	for (const source of [
		`array\na:${"1".repeat(long)}!`, `array\n${"a:1 ".repeat(long / 4)}!`, `bar\n${"-".repeat(long)}x\na, 1`, `line\nx = ${"1 ".repeat(long / 2)}..`, `line\ny ${" ".repeat(long)} z`,
		`bar\na${" ".repeat(long)}b`, `line\ny = ${"(".repeat(long)}`, `hist\n${"1 ".repeat(long / 2)}`, `bar\nk, v\n${"a, 1\n".repeat(long / 5)}`, `box\n${"a, ".repeat(long / 3)}`, `line\n${"=".repeat(long)}`,
		`bits\n${"a, 1\n".repeat(long / 5)}`, "x".repeat(long * 2), `hist\n${"1\n".repeat(long / 2)}`, `array\n${"a:11".repeat(70)}!`, `line\nx = ${".".repeat(590)},`, `bar\n${"a:".repeat(long / 2)}a b`,
		`heat\nx${",".repeat(20_000)}\n${"1\n".repeat(20_000)}`, `box\n${"a,".repeat(15_000)}a\n${"1\n".repeat(15_000)}`,
	]) {
		const start = performance.now();
		try { parseChart(source); } catch (error) { assert.ok((error as Error).message.length < 200, "a reason, not a dump"); }
		assert.ok(performance.now() - start < 500, `${source.slice(0, 20)}… took ${Math.round(performance.now() - start)} ms`);
	}
});

test("a row is never dropped or read twice because of a guessed header", () => {
	assert.deepEqual(values('bar\nJan,"1,200"\nFeb,"300"'), [["Jan", 1200], ["Feb", 300]], "quotes do not make a header");
	assert.deepEqual(values("bar\nmese, 2025, 2026\nGen, 12, 15"), [["Gen", 12, 15]], "years are names in any language");
	for (const unclear of ["bar\nTomatoes, 2000\nApples, 1500", "heat\nMon, 1, 2, 3\nTue, 4, 5, 6"]) assert.throws(() => parseChart(unclear), /first row could be names or values/, unclear);
	assert.deepEqual(values("box\ngroup, values\n1, 10, 20, 30\n2, 40, 50, 60"), [["1", 10, 20, 30], ["2", 40, 50, 60]], "groups may be numbered");
	assert.deepEqual(values("box\nregion, ms\nMilan, 10\nOslo, 30\nMilan, 12"), [["Milan", 10, 12], ["Oslo", 30]], "one value per row");
	assert.throws(() => parseChart("box\nA, B\n1, 2\n3"), /values/, "uneven columns");
});

test("dates keep their distance and mean the same on every computer", () => {
	const at = (source: string): Array<number | undefined> => parseChart(`line\nt, v\n${source}`).rows.map((row) => row.x);
	assert.deepEqual(at("2026-01-01T00:00+01:00, 1\n2026-01-01T10:30:15.5+0100, 3"), [0, Date.UTC(2026, 0, 1, 9, 30, 15, 500) - Date.UTC(2025, 11, 31, 23)]);
	assert.deepEqual(at("2026-03-29 01:30, 1\n2026-03-29T03:30:00Z, 2"), [0, 2 * 3_600_000], "no zone is UTC, so a clock change has no effect");
	assert.throws(() => at("2026-01-01, 1\n2026-13-45, 2"), /“2026-13-45” is not a date/);
	for (const setting of ["x = log", "x = 1..2"]) assert.throws(() => parseChart(`line\nmonth, v\nJan, 1\nFeb, 2\n${setting}`), /numeric x/);
});

test("statistics of values that do not vary are not invented", () => {
	const same = "0.1, 0.1\n".repeat(10);
	assert.throws(() => parseChart(`scatter\nx, y\n${same}fit`), /two different x/);
	assert.equal(parseChart(`scatter\nx, y\n0.1, 0.1\n0.2, 0.1\n0.3, 0.1\nfit`).formulas[0]!.at(5), 0.1);
});

test("numbers beyond any real measurement are refused before they reach the arithmetic", () => {
	for (const source of ["box\nA, -1.7e308, 1.7e308, 0", "hist\n1 2 1e400", "line\nx, y\n0, 1\n1, 5e-324", "line\ny = x\nx = 0..1e200"]) assert.throws(() => parseChart(source), /too large or too small|can show/, source);
	assert.equal(parseChart("bar\nk, v\na, 1e100\nb, 0.000").rows[1]!.values[0], 0);
});

test("numeric column names are recognised or questioned, never drawn as data", () => {
	assert.deepEqual(values("bar\nregion, 2015, 2020, 2024\nEU, 5, 6, 9"), [["EU", 5, 6, 9]]);
	assert.deepEqual(values("bar\nregion, 2026, 2025\nEU, 5, 6"), [["EU", 5, 6]], "newest year first");
	for (const unclear of [
		"heat\nalpha, 0.1, 0.5\nA, 3, 4\nB, 5, 6", "bar\nJan, 15, 12\nFeb, 14, 19",
		"heat\nthreads, 1, 2, 4, 8\nread, 10, 19, 35, 60", "heat\nMon, 1, 2, 3\nTue, 5, 1, 0", "box\n2024, 2025\n120, 100\n130, 90", "box\nregion, 2025\nMilan, 10\nOslo, 30",
		"heat\nthread, 1, 2\nA, 10, 20\nB, 30, 40", "line\nsize, 64, 128\nJan, 3, 5\nFeb, 4, 6",
	]) assert.throws(() => parseChart(unclear), /first row could be names or values/, unclear);
	for (const numbered of ["gruppo, valore\n1, 10\n1, 20\n2, 30", "anno, valore\n2024, 10\n2024, 20\n2025, 30", "classe, a, b\n1, 10, 20\n2, 40, 50"]) {
		assert.throws(() => parseChart(`box\n${numbered}`), /could be group numbers or values/, numbered);
	}
	assert.deepEqual(values("box\nMilan, 1, 2, 3, 4\nOslo, 2, 4, 6, 8")[0], ["Milan", 1, 2, 3, 4], "sorted observations are not names");
	assert.deepEqual(values("bar\n| a | b |\n|:-:|:-:|\n| x | 1 |\n| y | - |"), [["x", 1], ["y", undefined]]);
});

test("units and decimal commas are not mistaken for other numbers", () => {
	for (const unit of ["500 g", "3b", "300 K", "5 m", "2G"]) assert.throws(() => parseChart(`bar\nk, v\na, 1\nb, ${unit}`), /is not a number/, unit);
	assert.deepEqual(values("bar\nk; v\na; 0,125\nb; 0,5\nc; 1.5M"), [["a", 0.125], ["b", 0.5], ["c", 1.5e6]]);
	for (const source of ["hist\nscore, count\n10, 5\n20, 3", "hist\n1,200 1,350 980", "hist\n1,200\n1,350\n980", "hist\n12,5\n13,1", "hist\n-12,5\n-13,1", "hist\n-2,5%\n+3,1%", "hist\n€12,50\n€13,10", "hist\n€1,5M\n€2,3M", "hist\n1.234,50\n2.345,10", "hist\n12,5\n13\n14,2", "hist\n$1,200,000\n$1,350,000", "hist\n−1,200\n300", "hist\n12,5; 13,1"]) assert.throws(() => parseChart(source), /hist needs/, source);
	assert.deepEqual(values("hist\nresponse time\n100,200,300"), [["", 100, 200, 300]]);
	assert.deepEqual(values("hist\n2%, 3%\n$5,$6"), [["", 2, 3, 5, 6]]);
	assert.deepEqual(values("hist\n1,2,3\n4,5"), [["", 1, 2, 3, 4, 5]], "a list that wraps");
	assert.deepEqual(values("hist\n| age |\n|---|\n| 12 |\n| 15 |"), [["", 12, 15]]);
});

test("impossible dates and positions are refused", () => {
	for (const day of ["2026-02-30", "2025-02-29", "2026-04-31T10:00"]) assert.throws(() => parseChart(`line\nd, v\n2026-01-05, 2\n${day}, 1`), /is not a date/, day);
	assert.throws(() => parseChart("array\n1, 2\nlo: 0, hi: -1"), /index -1/);
	assert.throws(() => parseChart("bits\nA, 1 bit, 0\nB, 7, 0"), /“A” needs a whole number/, "the first field is not a header");
});

test("columns that a reader could not name are refused", () => {
	for (const source of ["line\n0, 1, 2\n1, 3, 4", "heat\n1, 0.5\n0.5, 1", "bar\nk, a, \nx, 1, 2"]) assert.throws(() => parseChart(source), /name the columns/, source);
	assert.deepEqual(parseChart("line\nx, a, b,\n0, 1, 2,\n1, 3, 4,").series, ["a", "b"], "a trailing comma is not a column");
	assert.throws(() => parseChart("line\nmonth, actual,\nJan, 12, , 15\nFeb, 14, , 19"), /4 values, expected 3/, "a value beyond the header is never cut off");
	assert.deepEqual(values("line\nmonth, 2025, 2026,\nJan, 12, 15,\nFeb, 14, 19,"), [["Jan", 12, 15], ["Feb", 14, 19]]);
	assert.deepEqual(values("box\nA, B,\n15, 4,\n12, 5,"), [["A", 15, 12], ["B", 4, 5]]);
	const nine = "scatter\nx, a, b, c, d, e, f, g, h\n0, 1, 2, 3, 4, 5, 6, 7, 8\n1, 2, 3, 4, 5, 6, 7, 8, 9";
	assert.equal(parseChart(nine).series.length, 8);
	assert.throws(() => parseChart(`${nine}\nfit`), /8 series/, "the fitted line is a series too");
});

test("a header is dropped only when it holds no value", () => {
	assert.throws(() => parseChart("bits\nenabled, one, 1\nreserved, 7, 0"), /“enabled” needs a whole number/);
	assert.throws(() => parseChart("bits\nReserved, [7:4]\nMode, 3\nEnable, 1"), /“Reserved” needs a whole number/);
	assert.equal(parseChart("bits\ncampo, larghezza, valore\nsegno, 1, 0").rows.length, 1);
	assert.deepEqual(values("bits\nCampo, Bit, Valore (base 2)\nSegno, 1, 0\nModulo, 7, 0000101"), [["Segno", 1], ["Modulo", 7]]);
	assert.deepEqual(values("box\nMilan, Oslo\n-2, -10\n-1, -8\n0, -6"), [["Milan", -2, -1, 0], ["Oslo", -10, -8, -6]]);
	assert.deepEqual(values("box\nA, B\n0.5, 4\n1.5, 5"), [["A", 0.5, 1.5], ["B", 4, 5]]);
});

test("times of day keep their distance, also across midnight", () => {
	const minutes = (rows: string): number[] => {
		const chart = parseChart(`line\nora, v\n${rows}`);
		assert.equal(chart.placement, "date");
		return chart.rows.map((row) => (row.x! - chart.rows[0]!.x!) / 60_000);
	};
	assert.deepEqual(minutes("09:00, 1\n09:05, 2\n17:00, 3"), [0, 5, 480]);
	assert.deepEqual(minutes("23:50, 1\n00:10, 2\n1:00, 3"), [0, 20, 70]);
	assert.deepEqual(minutes("14:32:10.000, 1\n14:32:10.600, 2"), [0, 0.01]);
	assert.throws(() => minutes("17:00, 1\n16:00, 2\n15:00, 3"), /add the date/);
	assert.throws(() => minutes("09:00, 1\n09:75, 2"), /“09:75” is not a time/);
});

test("a comma inside a number is read as one number or refused, never as two", () => {
	assert.deepEqual(values("bar\nMilan: 48,896\nOslo: 15"), [["Milan", 48896], ["Oslo", 15]]);
	assert.deepEqual(values("bar\nMilan: €1 234\nOslo: 15"), [["Milan", 1234], ["Oslo", 15]]);
	assert.deepEqual(values("box\nMilan: 12, 15, 11\nOslo: 9, 8, 7"), [["Milan", 12, 15, 11], ["Oslo", 9, 8, 7]]);
	assert.deepEqual(values("line\nmonth, a, b\nJan: 12, 15\nFeb: 14, 19"), [["Jan", 12, 15], ["Feb", 14, 19]]);
	assert.deepEqual(values('box\nMilan, "1,200", "1,350", 980'), [["Milan", 1200, 1350, 980]]);
	for (const source of ["box\nMilan, 1,200, 1,350, 980", "bar\nk, a, b\nx, 1,200\ny, 3, 4", "bar\nMilan: 12,5\nOslo: 13,1"]) assert.throws(() => parseChart(source), /comma|name the columns/, source);
	assert.deepEqual(values("bar\ncity visitors\nMilan 48,896\nOslo 15"), [["Milan", 48896], ["Oslo", 15]]);
	assert.deepEqual(values("bar\nroom,people\nRoom 1,200\nRoom 2,15"), [["Room 1", 200], ["Room 2", 15]], "a header shows that the comma separates");
	assert.throws(() => parseChart("bar\nMilan 48,896\nOslo 15,200"), /comma/);
	for (const amounts of ["$995,000.00\n$1,005,000.00", "995,000.00\n1,005,000.00\n12.5", "$5,937,682,-$79,431", "45,134%,18,456%", "1,000,2,021"]) assert.throws(() => parseChart(`hist\n${amounts}`), /hist needs|part of a larger/, amounts);
	assert.deepEqual(values("hist\n1.2,1.3\n1.4,1.5"), [["", 1.2, 1.3, 1.4, 1.5]], "decimal points show that the comma separates");
	assert.deepEqual(values("hist\n100,200,300\n1,2,3"), [["", 100, 200, 300, 1, 2, 3]]);
	for (const colon of ["box\nMilano: €12,50\nMilano: €13,10", "box\nMilano: 12,50\nRoma: 8,20", "box\nMilano: 100,200,300", "box\nMilano,€12,50,€13,10", "line\nmonth, a, b\nJan: 100,200\nFeb: 3, 4"]) {
		assert.throws(() => parseChart(colon), /comma/, colon);
	}
	for (const spaced of ["1 234\n980\n2 345", "1 234, 980, 2 345", "47 149\t12\t80"]) assert.throws(() => parseChart(`hist\n${spaced}`), /hist needs/, spaced);
	assert.deepEqual(values("hist\n100 200 300 400 500\n150 250 350 450 550"), [["", 100, 200, 300, 400, 500, 150, 250, 350, 450, 550]]);
	assert.deepEqual(values("hist\n100 200 300"), [["", 100, 200, 300]]);
	for (const amounts of ["€120 500\n€135 750", "120 500\n135 750\n142 300", "€120 500", "22.3,61.1\n1 225 156.6", "5 6 7\n1 234"]) assert.throws(() => parseChart(`hist\n${amounts}`), /hist needs/, amounts);
	assert.throws(() => parseChart("bar\nk; v\na; 1.234\nb; 12,5"), /dot for decimals/, "an Italian table with thousands and decimals");
	assert.deepEqual(values("bar\nk; v\na; -€12,5\nb; 3,25M"), [["a", -12.5], ["b", 3.25e6]]);
});

test("lines separated by spaces keep the whole number and never move a value into the label", () => {
	assert.deepEqual(values("bar Fatturato\nCittà Ricavi\nMilano €1 234\nRoma -€2 345.50"), [["Milano", 1234], ["Roma", -2345.5]]);
	assert.deepEqual(values("bar\nNew York 980 €\nRoma 45 %"), [["New York", 980], ["Roma", 45]]);
	assert.deepEqual(values("line\nx y\n0 100\n1 200"), [["0", 100], ["1", 200]]);
	for (const unclear of ["bar\nMilano 1 234\nRoma 980", "bar\nMilano 1 234 €", "box\nMilano 20 € 55 € 79 €", "box\nMilano 12 15 11", "line\nx a b\n0 1 2\n1 3 4", "bar\ncity visitors\nMilano 12, 15"]) {
		assert.throws(() => parseChart(unclear), /separate the columns with commas/, unclear);
	}
	assert.deepEqual(values("box Conversion rates\nQ1,5%,6%,7%\nQ2,8%,9%,10%"), [["Q1", 5, 6, 7], ["Q2", 8, 9, 10]], "the digit of a label is not part of the first value");
	assert.throws(() => parseChart("box\nQ1,€12,50,€13,10"), /comma/);
	assert.deepEqual(values("box\ngroup, samples\nQ1,5%, 6%, 7%\nQ2,8%, 9%, 10%"), [["Q1", 5, 6, 7], ["Q2", 8, 9, 10]]);
	assert.deepEqual(values("line\nquarter, a, b\nQ1,5, 6\nQ2,8, 9"), [["Q1", 5, 6], ["Q2", 8, 9]]);
	assert.throws(() => parseChart("line\nmonth, a, b\nJan 12, 15\nFeb 14, 19"), /“Jan 12” has 1 value, expected 2/, "a value stuck to the label would move the others");
	assert.throws(() => parseChart("line\nmonth, a, b\nJan 12 €, 15 €"), /has 1 value, expected 2/);
	assert.deepEqual(values("bar\nprice, items\nUnder $50, 12\nVersion 1.5, 7"), [["Under $50", 12], ["Version 1.5", 7]], "the label ends at the first comma");
	for (const inside of ["box\nMilano €1,200, €980\nRoma €1,350, €870", "box\nMilano 1,200, 980", "box\nMilano €12,50,€13,10", "line\nx, a, b\nMilano €1,200, €980", "box\nQ1, 1,200, 980", "box\nQ1,1,200, 980", "line\nx, a, b\n1,200, 5\n2, 6, 7"]) assert.throws(() => parseChart(inside), /comma inside a number/, inside);
	for (const first of ["Milano 33,559 €\nRoma 51 €", "Milano -€68,761.0\nRoma €73.6"]) assert.throws(() => parseChart(`bar\n${first}`), /comma inside a number/, first);
	assert.deepEqual(values("bar\nClass 5,12.5\nClass 6,13"), [["Class 5", 12.5], ["Class 6", 13]], "5,12.5 is no number, so the comma separates");
});

test("the header decides the columns, whatever the labels look like", () => {
	const chart = parseChart("bar Form validation errors\nfield, count\nTitle: missing, 12\nType: wrong, 5");
	assert.deepEqual([chart.title, chart.rows.map((row) => [row.label, ...row.values])], ["Form validation errors", [["Title: missing", 12], ["Type: wrong", 5]]]);
	assert.deepEqual([parseChart("bar\ntitle: Hits\nk, v\na, 1").title, parseChart("title: Hits\ntype: bar\nk, v\na, 1").title], ["Hits", "Hits"]);
	assert.deepEqual(values("line Benchmark\nconfiguration, ms\nthreads=1, 120\nthreads=2, 75"), [["threads=1", 120], ["threads=2", 75]]);
	assert.equal(parseChart("line\ny = max(2x, min(x, 1))\nx = 0..2").formulas.length, 1);
	assert.deepEqual(values("bar\nstage, percent\nStep: 1, 95\nStep: 2, 87"), [["Step: 1", 95], ["Step: 2", 87]]);
	for (const twice of ["bar\ncity, visitors\nMilan: 48,896", "box\ngroup, values\nStep: 1, 5, 6"]) assert.throws(() => parseChart(twice), /two ways/, twice);
	assert.deepEqual(parseChart("line Functions\nx, x, |x|\n-2, -2, 2\n0, 0, 0").series, ["x", "|x|"]);
	assert.deepEqual(values('bar\ncity, amount\n"New York, NY", "1,200"\n"Boston, MA", "1,350"'), [["New York, NY", 1200], ["Boston, MA", 1350]]);
});

test("a missing cell stays missing", () => {
	const gap = parseChart("line Traffic\ntime\trequests\n09:00\t5\n09:30\t\n10:00\t10");
	assert.deepEqual([gap.placement, gap.rows.map((row) => [row.label, ...row.values])], ["date", [["09:00", 5], ["09:30", undefined], ["10:00", 10]]]);
	assert.deepEqual(values("line\ntime, requests\n09:00, 5\n09:30\n10:00, 10"), [["09:00", 5], ["09:30", undefined], ["10:00", 10]]);
	assert.deepEqual(values("heat\n\ta\tb\nx\t1\t2\ny\t\t4"), [["x", 1, 2], ["y", undefined, 4]]);
	assert.deepEqual(values("box\nBefore, After\n, 9\n1, 8\n2, 11"), [["Before", 1, 2], ["After", 9, 8, 11]]);
});

test("nothing that was written is left out of the drawing", () => {
	assert.throws(() => parseChart("bar\nstage, actual, target\nStep: 1, 95, 100\nStep: 2, 87"), /“Step: 2” has 1 value, expected 2/);
	assert.throws(() => parseChart("bar\nstage, actual, target\nBuild, 90, 95\nStep: 1, 95"), /“Step: 1” has 1 value, expected 2/, "one style per table");
	assert.throws(() => parseChart("bar\nstage, actual, target\nStep: 1, 95\nStep: 2, 87"), /two ways/, "equal labels show that the number belongs to the label");
	assert.deepEqual(values("line\nmonth, a, b\nJan: 12, 15\nFeb: 14, 19"), [["Jan", 12, 15], ["Feb", 14, 19]]);
	const curve = parseChart("line\nx, measured\n-2, 2.1\n0, 0.1\ny = | x |");
	assert.deepEqual([curve.rows.length, curve.placement, curve.formulas[0]!.at(-3)], [2, "number", 3]);
	for (const bits of ["Field, Width, Offset, Value\nVersion, 4, 0, 4", "Field, Width, Offset\nVersion, 4, 0\nIHL, 4, 4", "Field, Value, Width\nVersion, 4, 4"]) {
		assert.throws(() => parseChart(`bits\n${bits}`), /name, width, value/, bits);
	}
	assert.throws(() => parseChart("bar\nTitle: missing, 12\nTitle: present, 38"), /title or a row/);
	assert.equal(parseChart("bar\ntitle: Sales, 2026\nk, v\na, 1").title, "Sales, 2026");
});

test("a fitted equation gives the line that is drawn", () => {
	const fit = (rows: string): { name: string; at: (x: number) => number } => parseChart(`scatter\nx, y\n${rows}\nfit`).formulas[0]!;
	assert.equal(fit("2024, 10\n2025, 20\n2026, 30").name, "fit: y = 10x - 20230");
	assert.equal(fit("0, 1\n1, 3\n2, 5").name, "fit: y = 2x + 1");
	for (const rows of ["2024, 10.2\n2025, 19.7\n2026, 31.4", "1767225600000, 1\n1767225600100, 2", "0.001, 5\n0.002, 5.1\n0.004, 5.4"]) {
		const { name, at } = fit(rows), [, slope, sign, intercept] = /y = (\S+)x ([+-]) (\S+)$/.exec(name)!;
		const points = rows.split("\n").map((row) => row.split(", ").map(Number)), ys = points.map(([, y]) => y!);
		for (const [x] of points) {
			const written = Number(slope) * x! + Number(sign + intercept!);
			assert.ok(Math.abs(written - at(x!)) <= (Math.max(...ys) - Math.min(...ys)) / 50, `${name} at ${x}: ${written}, drawn ${at(x!)}`);
		}
	}
});

test("ports, missing names and positions are not read as other columns", () => {
	for (const bits of ["Field, Width, Value\nSource port: 80, 16\nDestination port: 22, 16", "Source port: 80, 16\nDestination port: 22, 16"]) assert.throws(() => parseChart(`bits\n${bits}`), /two ways/, bits);
	for (const heading of ["Bit offset", "Start bit", "Byte position", "Posizione"]) assert.throws(() => parseChart(`bits\nField, Width, ${heading}\nVersion, 4, 0\nIHL, 4, 4`), /name, width, value/, heading);
	assert.throws(() => parseChart("bar Sales\nmonth, NA\nJan, 120\nFeb, 135"), /first row could be names or values/);
	assert.deepEqual(values("bar Sales\nmonth, NA, EU\nJan, 120, 80"), [["Jan", 120, 80]]);
	assert.throws(() => parseChart("bar\nTitle: missing;12\nTitle: present;38"), /title or a row/);
	for (const amounts of ["€120 500 €135 750", "120 500 € 135 750 €"]) assert.throws(() => parseChart(`hist\n${amounts}`), /hist needs/, amounts);
	assert.deepEqual(values("hist\n€120 €500 €135"), [["", 120, 500, 135]]);
});

test("microseconds between timestamps are kept", () => {
	const rows = parseChart("line\nt, v\n2026-01-01T10:00:00.000100Z, 12\n2026-01-01T10:00:00.000900Z, 19\n2026-01-01T10:00:00.001100Z, 14").rows;
	assert.deepEqual(rows.map((row) => Math.round((row.x! - rows[0]!.x!) * 1000)), [0, 800, 1000]);
});

test("nanoseconds between timestamps are kept, and positions named in any style are recognised", () => {
	const rows = parseChart("line\nt, v\n2026-01-01T10:00:00.0000000Z, 1\n2026-01-01T10:00:00.0000001Z, 2\n2026-01-01T10:00:00.0000002Z, 3").rows;
	assert.deepEqual(rows.map((row) => Math.round((row.x! - rows[0]!.x!) * 1e6)), [0, 100, 200]);
	for (const heading of ["bit_offset", "bitOffset", "BIT_OFFSET", "start_bit"]) assert.throws(() => parseChart(`bits\nfield, bit_width, ${heading}\nVersion, 4, 0\nIHL, 4, 4`), /name, width, value/, heading);
	assert.equal(parseChart("bits\nfield, bit_width, reset_value\nVersion, 4, 0").rows.length, 1);
});

test("bit ranges given by their ends are not read as widths", () => {
	for (const [from, to] of [["MSB", "LSB"], ["High", "Low"], ["Start", "End"], ["First bit", "Last bit"], ["bit_hi", "bit_lo"]]) {
		assert.throws(() => parseChart(`bits\nField, ${from}, ${to}\nOpcode, 7, 4\nFlags, 3, 0`), /name, width, value/, from);
	}
});

import assert from "node:assert/strict";
import test from "node:test";
import { compileFormula, constant } from "../../../../src/core/viz/formula.ts";

const near = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} ≠ ${expected}`);

test("formulas follow the usual precedence and notation", () => {
	for (const [source, x, expected] of [
		["2x^2 - 3x + 1", 3, 10], ["-x^2", 3, -9], ["2^-x", 1, 0.5], ["2^3^2", 0, 512], ["(x+1)(x-1)", 4, 15],
		["2sin(x)", Math.PI / 2, 2], ["sin x", Math.PI / 2, 1], ["e^(-x/5)*cos(2pi*x)", 0, 1], ["x**2/4", 4, 4],
		["max(x, 0, 2)", -5, 2], ["√(x)", 9, 3], ["x² + x³", 2, 12], ["3 × x − 1", 2, 5], ["1.5e2x", 2, 300], ["ln(e)+log10(100)+log(e)", 0, 4],
		["|x| + 1", -4, 5], ["sin x cos x", Math.PI / 4, 0.5], ["2 sin x + 1", Math.PI / 2, 3],
	] as const) near(compileFormula(source)(x), expected);
	near(compileFormula("t/2", "t")(8), 4);
	near(constant("-2pi"), -2 * Math.PI);
});

test("a formula is data: nothing but arithmetic can run and errors name the problem", () => {
	for (const [source, message] of [
		["process.exit(1)", /process/], ["constructor(x)", /constructor/], ["x; 1", /;/], ["(x", /\)/], ["x +", /end/], ["foo(x)", /foo/],
		["", /empty/], ["(".repeat(200) + "x", /nested|long/], ["1+".repeat(400) + "1", /long/], ["sin()", /sin/], ["y + 1", /y/], ["sin(x, 2)", /one value/], ["1.2.3x", /unexpected/], ["x 2", /unexpected/], ["sin 2x", /parentheses/], ["sin pi x", /parentheses/],
	] as const) assert.throws(() => compileFormula(source), message, source);
	assert.ok(Number.isNaN(compileFormula("sqrt(x)")(-1)), "outside its domain a formula is a gap, not an error");
});

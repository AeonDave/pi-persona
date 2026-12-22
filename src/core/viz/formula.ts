/** Formulas for chart blocks: a small arithmetic parser, so model-written text is never run as code. */
import { drawable } from "./scale.ts";

const MAX_LENGTH = 500;
const MAX_DEPTH = 50;

const CONSTANTS: Readonly<Record<string, number>> = { pi: Math.PI, e: Math.E, tau: 2 * Math.PI };
const FUNCTIONS: Readonly<Record<string, (...args: number[]) => number>> = {
	sin: Math.sin, cos: Math.cos, tan: Math.tan, asin: Math.asin, acos: Math.acos, atan: Math.atan,
	sinh: Math.sinh, cosh: Math.cosh, tanh: Math.tanh, exp: Math.exp, ln: Math.log, log: Math.log, log10: Math.log10,
	log2: Math.log2, sqrt: Math.sqrt, cbrt: Math.cbrt, abs: Math.abs, sign: Math.sign, floor: Math.floor, ceil: Math.ceil,
	round: Math.round, min: Math.min, max: Math.max,
};
const SYMBOLS: Readonly<Record<string, string>> = { "−": "-", "×": "*", "·": "*", "÷": "/", "π": " pi ", "τ": " tau ", "√": " sqrt ", "²": "^2", "³": "^3" };

export type Formula = (x: number) => number;

/** Compile arithmetic in one variable. Outside its domain a formula gives NaN; bad syntax throws. */
export function compileFormula(source: string, variable = "x"): Formula {
	const text = source.replace(/[−×·÷πτ√²³]/g, (symbol) => SYMBOLS[symbol]!).replaceAll("**", "^").trim();
	if (!text) throw new Error("empty formula");
	if (text.length > MAX_LENGTH) throw new Error("formula too long");
	const quoted = source.trim().slice(0, 60);
	const tokens = text.match(/\d+(?:\.\d*)?(?:[eE][-+]?\d+)?|\.\d+(?:[eE][-+]?\d+)?|[A-Za-z_]\w*|\S/g)!;
	let position = 0;
	let depth = 0;
	const peek = (): string | undefined => tokens[position];
	const expect = (token: string): void => {
		if (tokens[position++] !== token) throw new Error(`“${token}” is missing in “${quoted}”`);
	};

	const sum = (): Formula => {
		if (++depth > MAX_DEPTH) throw new Error("formula too deeply nested");
		let left = product();
		for (let operator = peek(); operator === "+" || operator === "-"; operator = peek()) {
			position++;
			const a = left, b = product();
			left = operator === "+" ? (x) => a(x) + b(x) : (x) => a(x) - b(x);
		}
		depth--;
		return left;
	};
	const product = (): Formula => {
		let left = signed();
		for (;;) {
			const operator = peek();
			// Two factors side by side multiply: 2x, 3sin(x), (x+1)(x-1).
			const implicit = operator !== undefined && /^[A-Za-z_(]/.test(operator);
			if (operator !== "*" && operator !== "/" && !implicit) return left;
			if (!implicit) position++;
			const a = left, b = signed();
			left = operator === "/" ? (x) => a(x) / b(x) : (x) => a(x) * b(x);
		}
	};
	const signed = (): Formula => {
		if (peek() !== "-" && peek() !== "+") return power();
		if (++depth > MAX_DEPTH) throw new Error("formula too deeply nested");
		const negative = tokens[position++] === "-", value = signed();
		depth--;
		return negative ? (x) => -value(x) : value;
	};
	const power = (): Formula => {
		const base = atom();
		if (peek() !== "^") return base;
		position++;
		const exponent = signed();
		return (x) => base(x) ** exponent(x);
	};
	const atom = (): Formula => {
		const token = tokens[position++];
		if (token === undefined) throw new Error(`“${quoted}” ends too early`);
		if (/^[\d.]/.test(token)) {
			const value = Number(token);
			if (Number.isNaN(value)) throw new Error(`“${token}” is not a number`);
			return () => value;
		}
		if (token === "(" || token === "|") {
			const inner = sum();
			expect(token === "(" ? ")" : "|");
			return token === "(" ? inner : (x) => Math.abs(inner(x));
		}
		const name = token.toLowerCase();
		if (token === variable) return (x) => x;
		if (Object.hasOwn(CONSTANTS, name)) return () => CONSTANTS[name]!;
		if (!Object.hasOwn(FUNCTIONS, name)) throw new Error(`“${token}” is not known in “${quoted}”`);
		const call = FUNCTIONS[name]!;
		if (peek() !== "(") {
			const argument = signed(), next = peek()?.toLowerCase();
			// `sin 2x` means sin(2x) to a reader, but would multiply sin(2) by x.
			if (next && /^[a-z_(]/.test(next) && !Object.hasOwn(FUNCTIONS, next)) throw new Error(`${name} needs parentheses around its value in “${quoted}”`);
			return (x) => call(argument(x));
		}
		position++;
		if (peek() === ")") throw new Error(`${name}() needs a value`);
		const args = [sum()];
		while (peek() === ",") {
			position++;
			args.push(sum());
		}
		expect(")");
		if (args.length > 1 && name !== "min" && name !== "max") throw new Error(`${name}() takes one value`);
		return (x) => call(...args.map((argument) => argument(x)));
	};

	const formula = sum();
	if (position < tokens.length) throw new Error(`unexpected “${peek()}” in “${quoted}”`);
	return formula;
}

/** A number written as arithmetic, such as the ends of an axis: `-2pi`. */
export function constant(source: string): number {
	const value = compileFormula(source, "")(0);
	if (!drawable(value)) throw new Error(`“${source.trim().slice(0, 60)}” is not a number a chart can show`);
	return value;
}

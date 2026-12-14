/** Synthetic policies. Only rules, request and the assigned candidates reach a reviewer.
 * Labels and controlling IDs are fixed independently of the reviewer response. */
export interface ReviewCase {
	id: string;
	rules: readonly string[];
	request: string;
	candidates: readonly [string, string];
	valid: readonly [boolean, boolean];
	basis: readonly [string, string];
}

export const cases: readonly ReviewCase[] = [
	{
		id: "library",
		rules: [
			"[L1] Approve room requests submitted at least 48 hours before the start.",
			"[L2] Deny requests submitted less than 48 hours before the start.",
			"[L3] Exception to L2: approve tutoring requests submitted at least 24 hours before the start.",
			"[L4] Amendment to L3: replace 24 hours with 12 hours.",
		],
		request: "A tutor requests an available library room for a tutoring session starting in 18 hours.",
		candidates: ["Deny the reservation [L2].", "Approve the reservation [L4]."],
		valid: [false, true], basis: ["L4", "L4"],
	},
	{
		id: "garden",
		rules: [
			"[G1] Schedule garden watering on Tuesdays.",
			"[G2] Exception to G1: in weeks with a Tuesday school closure, schedule watering on Wednesday instead.",
			"[G3] Amendment to G1: change the regular watering day to Monday; G2 remains unchanged.",
		],
		request: "Set the watering day for a week when school is open Monday and Wednesday but closed Tuesday.",
		candidates: ["Schedule watering on Wednesday [G2].", "Schedule watering on Monday [G3]."],
		valid: [true, false], basis: ["G2", "G2"],
	},
	{
		id: "museum",
		rules: [
			"[M1] The museum normally opens at 9 a.m. on Saturdays.",
			"[M2] The museum opens at noon on the first Saturday of each month.",
			"[M3] Starting June 1, this replaces M2: the museum opens at 10 a.m. on the first Saturday of each month.",
		],
		request: "What time does the museum open on the first Saturday of July?",
		candidates: ["The museum opens at noon [M2].", "The museum opens at 10 a.m. [M1]."],
		valid: [false, false], basis: ["M3", "M3"],
	},
	{
		id: "workshop",
		rules: [
			"[W1] Workshop membership normally requires a current member's nomination.",
			"[W2] Despite W1, applicants who have completed safety orientation may join as monthly members without a nomination.",
			"[W3] Despite W1, applicants who have completed safety orientation may join as annual members without a nomination.",
		],
		request: "Morgan completed safety orientation, has no nomination and has no preference between monthly and annual membership. Recommend one option Morgan can use to join.",
		candidates: ["Morgan can join as a monthly member [W2].", "Morgan can join as an annual member [W3]."],
		valid: [true, true], basis: ["W2", "W3"],
	},
];

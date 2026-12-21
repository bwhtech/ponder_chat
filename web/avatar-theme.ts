export type AvatarTheme = "blue" | "green" | "amber" | "violet" | "red";

/** Letters A–E, F–J, K–O, P–U and V–Z, in order. */
const BUCKETS: readonly [last: string, theme: AvatarTheme][] = [
	["E", "blue"],
	["J", "green"],
	["O", "amber"],
	["U", "violet"],
	["Z", "red"],
];

/** A soft tint from the label's first letter, so each person keeps the same colour everywhere. A label that does not start with a Latin letter is blue. */
export function avatarTheme(label: string): AvatarTheme {
	const first = label.trim().charAt(0).toUpperCase();
	if (first < "A" || first > "Z") return "blue";
	return BUCKETS.find(([last]) => first <= last)?.[1] ?? "blue";
}

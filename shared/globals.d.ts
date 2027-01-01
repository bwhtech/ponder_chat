// Minimal WHATWG URL declaration for shared/tsconfig.json (which intentionally omits DOM and Node globals).
// Runtime URL is standard across browsers, Node, Bun, and Deno.
declare class URL {
	constructor(url: string);
	readonly protocol: string;
	readonly host: string;
	readonly pathname: string;
	readonly search: string;
}

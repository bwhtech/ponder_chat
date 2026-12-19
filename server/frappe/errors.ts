import * as Schema from "effect/Schema";

/**
 * Errors that Frappe dashboards show to the person, in plain words. Never the site's text
 * or a token: what the site or the network said stays in `cause`, for the log.
 */

const PROBLEMS = {
	"unknown-site": "That site is not set up in Ponder.",
	"not-connected": "Connect to this site first.",
	"sign-in-expired": "This sign-in expired or was used already. Connect again.",
	"no-token": "The site did not give Ponder a token. Connect again.",
	"not-found": "That dashboard is not on the site, or you can't open it.",
} as const;

export type ProblemReason = keyof typeof PROBLEMS;

/** Something the person can fix, with the sentence they read. */
export class FrappeProblem extends Schema.TaggedError<FrappeProblem>()("FrappeProblem", {
	reason: Schema.Literals(Object.keys(PROBLEMS) as [ProblemReason, ...ProblemReason[]]),
}) {
	override get message() {
		return PROBLEMS[this.reason];
	}
}

/** The person's sign-in to the site ended or was refused, or Ponder can't read it any more. They connect again. */
export class FrappeNeedsSignIn extends Schema.TaggedError<FrappeNeedsSignIn>()("FrappeNeedsSignIn", {}) {
	override get message() {
		return "Your sign-in to this site ended. Connect again.";
	}
}

/** The site or the network failed. The message is fixed; what happened is in `cause`. */
export class FrappeFailed extends Schema.TaggedError<FrappeFailed>()("FrappeFailed", {
	operation: Schema.Literals(["sign-in", "refresh", "read"]),
	cause: Schema.Defect(),
}) {
	override get message() {
		return "The site did not answer. Try again.";
	}
}

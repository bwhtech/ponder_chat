import { zValidator } from "@hono/zod-validator";
import type { Context, Next } from "hono";
import type { StandardSchema } from "hono/handler";
import { HTTPException } from "hono/http-exception";
import type { z } from "zod";

type Options = {
	/** The message to answer with, in place of the schema's own. */
	error?: string;
	/** Plain text, for the chat transport, which shows the response text as the error. */
	plain?: boolean;
};

/**
 * Hono middleware: checks the request's JSON body or query with a zod schema before the
 * route runs, which reads the result with c.req.valid(). A refusal is a 400 with
 * `{ error }`, the shape web/api.ts reads. The schema is also the type of the input in
 * the typed client (AppType in app.ts).
 *
 * The refusal is thrown, not returned: a returned one would add a 400 to the type of
 * every route's answer. Hono answers an HTTPException with its response.
 */
export function validate<Target extends "json" | "query", Schema extends z.ZodType>(target: Target, schema: Schema, options: Options = {}) {
	const check = zValidator(target, schema, (result) => {
		if (!result.success) throw refusal(options.error ?? result.error.issues[0]?.message ?? "That request is not valid.", options.plain);
	});
	if (target === "query") return check;
	const json = jsonOnly(options);
	const checkJson: typeof check = async (c, next) => json(c, () => check(c, next));
	return checkJson;
}

/**
 * A zod schema for a route made with defineHandler (hono/handler), which validates the
 * request and the answer: `defineHandler({ json: checked(schema), response })`. It refuses
 * as validate() does, with a 400 of `{ error }`, in place of hono's own
 * `{ error: "Validation failed", issues }`, which the pages do not read. The schema's
 * input is the type of the input in the typed client, as with validate().
 *
 * A JSON body needs jsonOnly() before the handler, as validate() checks it.
 */
export function checked<Schema extends z.ZodType>(schema: Schema, options: Options = {}): StandardSchema<z.input<Schema>, z.output<Schema>> {
	return {
		"~standard": {
			validate: async (value) => {
				const result = await schema.safeParseAsync(value);
				if (!result.success) throw refusal(options.error ?? result.error.issues[0]?.message ?? "That request is not valid.", options.plain);
				return { value: result.data };
			},
		},
	};
}

/**
 * Hono middleware: a 400 that says so, as `{ error }`, unless the body is JSON. Hono's own
 * refusal is plain text, and without a JSON Content-Type its validators check `{}` in place
 * of the body, so a rename, for example, would clear the title. Hono keeps the body it
 * read, so the validator after this reads it again for free.
 */
export function jsonOnly(options: Pick<Options, "plain"> = {}) {
	return async (c: Context, next: Next): Promise<void> => {
		if (!JSON_TYPE.test(c.req.header("Content-Type") ?? "")) throw refusal("Send the request body as JSON.", options.plain);
		if (
			!(await c.req.json().then(
				() => true,
				() => false,
			))
		)
			throw refusal("The request body is not valid JSON.", options.plain);
		await next();
	};
}

/** What Hono's validator reads as JSON. */
const JSON_TYPE = /^application\/([a-z.-]+\+)?json(;\s*[a-zA-Z0-9-]+=(?:[^;]+))*$/i;

/** A 400 to throw: Hono answers an HTTPException with its response. */
export function refusal(error: string, plain = false, more: Record<string, unknown> = {}) {
	const res = plain ? new Response(error, { status: 400, headers: { "Content-Type": "text/plain; charset=UTF-8" } }) : Response.json({ ...more, error }, { status: 400 });
	return new HTTPException(400, { res });
}

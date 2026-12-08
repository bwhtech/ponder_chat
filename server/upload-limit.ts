import type { MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import * as Effect from "effect/Effect";
import { fileBytes } from "../shared/file-size.ts";
import { route } from "./runtime/route.ts";
import * as Settings from "./settings/Settings.ts";

/**
 * The body limit of an upload (a chat attachment, a workspace document): the admin's limit,
 * read for each request so a change applies at once, and a little over it for the form
 * around the file. Larger is refused before it is read.
 */
export const uploadLimit: MiddlewareHandler = async (c, next) => {
	const maxFileMb = await route(c, Settings.Settings.use((settings) => Effect.map(settings.get, (current) => current.maxFileMb)));
	return bodyLimit({
		maxSize: fileBytes(maxFileMb) + 64 * 1024,
		onError: (c) => c.json({ error: `That file is larger than ${maxFileMb} MB.` }, 413),
	})(c, next);
};

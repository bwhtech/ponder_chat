import type { MiddlewareHandler, Next } from "hono";
import { bodyLimit } from "hono/body-limit";
import * as Effect from "effect/Effect";
import { fileBytes } from "../shared/file-size.ts";
import { route } from "./runtime/route.ts";
import * as Settings from "./settings/Settings.ts";

/**
 * The body limit of an upload: the admin's limit, read for each request so a change applies at
 * once, and a little over it for the form around the file. Larger is refused before it is read.
 */
async function limited(c: Parameters<MiddlewareHandler>[0], next: Next, pick: (settings: Settings.AppSettings) => number) {
	const mb = await route(c, Settings.Settings.use((settings) => Effect.map(settings.get, pick)));
	return bodyLimit({
		maxSize: fileBytes(mb) + 64 * 1024,
		onError: (c) => c.json({ error: `That file is larger than ${mb} MB.` }, 413),
	})(c, next);
}

/** A chat attachment (files.ts). */
export const uploadLimit: MiddlewareHandler = (c, next) => limited(c, next, (settings) => settings.maxFileMb);
/** A workspace document (workspaces/documents/Documents.ts). */
export const documentUploadLimit: MiddlewareHandler = (c, next) => limited(c, next, (settings) => settings.maxDocumentMb);

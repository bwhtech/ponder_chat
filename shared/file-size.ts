/**
 * The largest file people can attach in a chat, in MB. Admins set it on /admin
 * (server/settings/Settings.ts). The top of the range is what one model call can carry
 * (MAX_CALL_BYTES, server/file-context.ts); a larger file would upload and never reach the model.
 */
export const DEFAULT_FILE_MB = 10;
export const MIN_FILE_MB = 1;
export const MAX_FILE_MB = 30;

/**
 * The largest document a workspace takes as a Source, in MB, also set on /admin. RAG Max reads it in
 * parts, so no model call carries the whole file. The top is the largest request Cloudflare's
 * smallest plans pass on; deploy/Caddyfile lets the upload route take that much.
 */
export const DEFAULT_DOCUMENT_MB = 10;
export const MAX_DOCUMENT_MB = 100;

export const fileBytes = (mb: number) => mb * 1024 * 1024;

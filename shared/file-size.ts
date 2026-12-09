/**
 * The largest file people can upload, in MB: chat attachments and workspace Sources. Admins
 * set it on /admin (server/settings/Settings.ts). The top of the range is what one model call
 * can carry (MAX_CALL_BYTES, server/file-context.ts); a larger file would upload and never reach the model.
 */
export const DEFAULT_FILE_MB = 10;
export const MIN_FILE_MB = 1;
export const MAX_FILE_MB = 30;

export const fileBytes = (mb: number) => mb * 1024 * 1024;

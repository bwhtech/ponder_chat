import { ref } from "vue";
import { fileBytes } from "../shared/file-size";
import { client } from "./api";

/** What the server can do: Python only when its sandbox is set up. The upload limits are null until they load. */
export const features = ref<{ python: boolean; maxFileMb: number | null; maxDocumentMb: number | null }>({ python: false, maxFileMb: null, maxDocumentMb: null });

/**
 * A file over an upload limit, refused before it is sent. An admin may have raised the limit
 * since the page loaded, so a refusal reads it again first. The server checks every file again.
 */
async function overLimit(file: File, limit: () => number | null) {
	const over = () => {
		const mb = limit();
		return mb !== null && file.size > fileBytes(mb);
	};
	if (!over()) return false;
	const response = await client.api.features.$get().catch(() => undefined);
	if (response?.ok) features.value = await response.json();
	return over();
}

/** A chat attachment over the limit. */
export const overUploadLimit = (file: File) => overLimit(file, () => features.value.maxFileMb);
/** A workspace document over the limit. */
export const overDocumentLimit = (file: File) => overLimit(file, () => features.value.maxDocumentMb);

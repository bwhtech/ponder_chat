import { ref } from "vue";
import { fileBytes } from "../shared/file-size";
import { client } from "./api";

/** What the server can do: Python only when its sandbox is set up. The upload limit is null until it loads. */
export const features = ref<{ python: boolean; maxFileMb: number | null }>({ python: false, maxFileMb: null });

/**
 * A file over the upload limit, refused before it is sent. An admin may have raised the limit
 * since the page loaded, so a refusal reads it again first. The server checks every file again.
 */
export async function overUploadLimit(file: File) {
	const over = () => features.value.maxFileMb !== null && file.size > fileBytes(features.value.maxFileMb);
	if (!over()) return false;
	const response = await client.api.features.$get().catch(() => undefined);
	if (response?.ok) features.value = await response.json();
	return over();
}

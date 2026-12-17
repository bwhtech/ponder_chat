import { client, unwrap, type Answer } from "./api";

/**
 * The person's trash (Settings → Trash): chats moved there from the sidebar, each deleted
 * for good 30 days after (server/threads/Threads.ts). Restoring one goes through threads.ts,
 * which puts it back in the lists.
 */
export type TrashedThread = Answer<typeof client.api.trash.$get>["threads"][number];

export async function fetchTrash() {
	return (await unwrap(client.api.trash.$get(), "The trash could not load.")).threads;
}

export async function deleteForGood(id: string) {
	await unwrap(client.api.trash[":id"].$delete({ param: { id: encodeURIComponent(id) } }), "The chat could not be deleted.");
}

export async function emptyTrash() {
	await unwrap(client.api.trash.$delete(), "The trash could not be emptied.");
}

import { useFileViewer } from "frappe-ui-ai-elements";
import { viewDocumentPages } from "../side-panel/panel";
import { documentFile, documentPagesRequest, type WorkspaceDocument } from "./documents";

/** Opens a workspace's document in the side panel; a type it can't show opens in a new tab. */
export function useOpenDocument(workspaceId: () => string) {
	const viewFile = useFileViewer();
	return (document: WorkspaceDocument) => {
		const rendered = documentPagesRequest(workspaceId(), document);
		if (rendered) return viewDocumentPages(rendered);
		const file = documentFile(workspaceId(), document);
		if (!viewFile(file)) window.open(file.url, "_blank", "noopener");
	};
}

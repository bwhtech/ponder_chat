// What workspace components expose to their parents (defineExpose). As types in a .ts
// file, ESLint can read them: it sees a .vue import only as a component (vue-shim.d.ts).
import type { WorkspaceConnector } from "./connectors";

/** WorkspaceDocuments.vue: uploads files dropped anywhere on the workspace's sections (WorkspaceAbout.vue). */
export type DocumentsHandle = { upload: (files: File[]) => Promise<void> };

/** WorkspaceConnectors.vue: starts authenticating a connector added from setup (WorkspaceAbout.vue). */
export type ConnectorsHandle = { authenticate: (connector: WorkspaceConnector) => void };

/** WorkspaceComposer.vue: puts focus in the message box, once the setup is done (WorkspacePage.vue). */
export type ComposerHandle = { focus: () => void };

/** WorkspaceSetup.vue: whether focus is on the setup cards, or will come back to one from its dialog or file picker. */
export type SetupHandle = { holdsFocus: () => boolean };

/** WorkspaceOnboarding.vue: uploads files dropped on the page outside its own drop areas (WorkspacePage.vue). */
export type UploadHandle = { upload: (files: File[]) => Promise<void> };

/** WorkspaceAbout.vue: uploads page-level drops once chats exist and authenticates a connector added from setup (WorkspacePage.vue). */
export type AboutHandle = UploadHandle & { authenticateConnector: (connector: WorkspaceConnector) => void };

/** WorkspaceTitle.vue: starts a rename, from the heading's menu. */
export type TitleHandle = { start: () => Promise<void> };

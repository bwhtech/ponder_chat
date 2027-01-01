// What workspace components expose to their parents (defineExpose). As types in a .ts
// file, ESLint can read them: it sees a .vue import only as a component (vue-shim.d.ts).

/** WorkspaceDocuments.vue: uploads files dropped anywhere on the workspace's sections (WorkspaceAbout.vue). */
export type DocumentsHandle = { upload: (files: File[]) => Promise<void> };

/** WorkspaceComposer.vue: puts focus in the message box (WorkspacePage.vue). */
export type ComposerHandle = { focus: () => void };

/** WorkspaceComposer.vue: also what the person has typed, so the phone's Ask bar can show a draft is kept. */
export type WorkspaceComposerHandle = ComposerHandle & { readonly draft: string };

/** WorkspaceAbout.vue: uploads files dropped on the page outside its own drop area (WorkspacePage.vue). */
export type UploadHandle = { upload: (files: File[]) => Promise<void> };

/** WorkspaceAbout.vue: uploads page-level drops (WorkspacePage.vue). */
export type AboutHandle = UploadHandle;

/** WorkspaceTitle.vue: starts a rename, from the heading's menu. */
export type TitleHandle = { start: () => Promise<void> };

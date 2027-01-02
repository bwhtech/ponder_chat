/**
 * The files the chat page prefetches (web-build.ts, boot-page.ts), from a small manifest in
 * Vite's shape: each file once, none the first page loads already, and the admin host's only
 * for an admin.
 */
import { assert, describe, it } from "@effect/vitest";
import { prefetchFor } from "./boot-page.ts";
import { chunksOf } from "./web-build.ts";

const manifest = {
	"index.html": { file: "assets/main.js", imports: ["_vue.js"], css: ["assets/main.css"] },
	"_vue.js": { file: "assets/vue.js" },
	"_shared.js": { file: "assets/shared.js", imports: ["_vue.js"] },
	"ChatsPanel.vue": { file: "assets/ChatsPanel.js", imports: ["_vue.js", "_panel-list.js"] },
	"_panel-list.js": { file: "assets/panel-list.js" },
	"chat-sdk.ts": { file: "assets/chat-sdk.js", imports: ["_shared.js"] },
	"transcript.ts": { file: "assets/transcript.js", imports: ["_shared.js", "_panel-list.js"], css: ["assets/transcript.css"] },
	"model-selector.ts": { file: "assets/model-selector.js", imports: ["_shared.js"] },
	"dialogs-host.ts": { file: "assets/dialogs-host.js", imports: ["_vue.js"] },
	"settings/SettingsModal.vue": { file: "assets/SettingsModal.js", imports: ["_shared.js"], css: ["assets/SettingsModal.css"] },
	"settings/AdminPanelHost.vue": { file: "assets/AdminPanelHost.js", imports: ["_vue.js", "_shared.js", "_admin-host.js"], css: ["assets/AdminPanelHost.css"] },
	"_admin-host.js": { file: "assets/admin-host.js" },
	"admin/pages/Overview.vue": { file: "assets/Overview.js", imports: ["_admin-host.js", "_chart.js"], css: ["assets/Overview.css"] },
	"_chart.js": { file: "assets/chart.js" },
	"SignIn.vue": { file: "assets/SignIn.js" },
};

describe("chunksOf", () => {
	it("lists the chat's later code and what a tap waits for, without the first page's files, the panel's, or rarely-opened modals", () => {
		const { later, panel } = chunksOf(manifest);
		assert.deepStrictEqual(panel, ["/assets/ChatsPanel.js", "/assets/panel-list.js"]);
		assert.deepStrictEqual(later, [
			"/assets/chat-sdk.js",
			"/assets/shared.js",
			"/assets/transcript.js",
			"/assets/transcript.css",
			"/assets/model-selector.js",
			"/assets/dialogs-host.js",
		]);
	});

	it("lists the lazy admin host and its styles without already-loaded chunks or Overview's chart bundle", () => {
		assert.deepStrictEqual(chunksOf(manifest).admin, ["/assets/AdminPanelHost.js", "/assets/AdminPanelHost.css", "/assets/admin-host.js"]);
	});

	it("lists nothing without a manifest", () => {
		assert.deepStrictEqual(chunksOf({}), { later: [], panel: [], admin: [] });
	});
});

describe("prefetchFor", () => {
	const prefetch = { everyone: ["/assets/chat-sdk.js"], admins: ["/assets/admin.js"] };

	it("gives an org admin and a team admin the admin pages' files after everyone's", () => {
		assert.deepStrictEqual(prefetchFor("org", prefetch), ["/assets/chat-sdk.js", "/assets/admin.js"]);
		assert.deepStrictEqual(prefetchFor("team", prefetch), ["/assets/chat-sdk.js", "/assets/admin.js"]);
	});

	it("gives anyone else only everyone's", () => {
		assert.deepStrictEqual(prefetchFor(null, prefetch), ["/assets/chat-sdk.js"]);
	});
});

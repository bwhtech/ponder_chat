/**
 * Behavioral coverage for all 24 MCP tools exercised through the real `McpServer` interface
 * (`testMcpServer`), plus response compaction & 32 KB hard truncation (`payload.ts`).
 * Zero `PgClient` SQL stubs, zero `globalThis` patching, zero `Services` union casts.
 */
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as AdminActions from "../admin/AdminActions.ts";
import { expected } from "../test-json.ts";
import { ALL_MCP_TOOLS } from "./McpServer.ts";
import { compactValue, MAX_MCP_RESPONSE_BYTES, serializeToolOutput } from "./payload.ts";
import { TEST_CHAT_TOOL, TEST_PEOPLE, TEST_SETTINGS, TEST_SKILL, testMcpServer } from "./test-env.ts";

function parseText(res: { content: { type: string; text?: string }[] }): Record<string, unknown> {
	const first = res.content.at(0);
	return JSON.parse(first?.type === "text" && first.text !== undefined ? first.text : "{}") as Record<string, unknown>;
}

describe("MCP tool behaviours & response hygiene (through McpServer seam)", () => {
	it("registers 24 tools and enforces privacy boundaries, pagination, and compaction on reports", async () => {
		assert.strictEqual(ALL_MCP_TOOLS.length, 24);
		const env = testMcpServer({
			workspaces: {
				report: Effect.succeed({
					org: [],
					private: {
						workspaces: 3,
						documents: { reading: 0, ready: 5, failed: 3 },
						costUsd: 0.42,
						dashboardCount: 2,
						errors: [
							{ error: "OpenRouter timeout while reading Secret Deal.pdf", documents: 1 },
							{ error: "Unsupported format for Q4 Board Deck.docx", documents: 1 },
							{ error: "Rate limit exceeded on upstream provider", documents: 1 },
						],
					},
				}),
			},
		});

		const overview = parseText(await env.callTool("get_usage_overview", { days: 7, topPeople: 1 }));
		assert.strictEqual(overview.pendingInvites, 5);
		assert.strictEqual(overview.totalPeople, 2);
		assert.strictEqual((overview.people as unknown[]).length, 1);

		const activity = parseText(await env.callTool("list_admin_activity", { limit: 1, person: "u1" }));
		assert.strictEqual((activity.events as unknown[]).length, 1);
		assert.strictEqual(activity.next, 10);

		const ws = await env.callTool("list_org_workspaces");
		const wsText = ws.content.at(0)?.text ?? "";
		assert.notInclude(wsText, "Secret Deal.pdf");
		assert.notInclude(wsText, "Q4 Board Deck.docx");
		assert.deepStrictEqual((JSON.parse(wsText) as { private: { errorCategories: unknown[] } }).private.errorCategories, [
			{ category: "provider", documents: 1 },
			{ category: "timeout", documents: 1 },
			{ category: "unsupported_file", documents: 1 },
		]);

		assert.isNotTrue((await env.callTool("get_document_log", { workspaceId: "org-1", documentId: "d1" })).isError);
		assert.isTrue((await env.callTool("get_document_log", { workspaceId: "priv-1", documentId: "d1" })).isError);
	});

	it("handles people search/lookup, invite resendExisting, credit validation, and user moderation", async () => {
		const viewerIds: (string | undefined)[] = [];
		const env = testMcpServer({
			reports: {
				person: (id, viewerId) => {
					viewerIds.push(viewerId);
					if (id === "missing") return Effect.succeed(Option.none());
					return Effect.succeed(
						Option.some(
							expected({
								person: TEST_PEOPLE[0],
								days: [],
								models: [],
								sessions: [],
								chats: 2,
								pendingTeams: [],
								pendingWorkspaces: [],
							}),
						),
					);
				},
			},
		});

		const filtered = parseText(await env.callTool("list_people", { status: "invited", query: "pending" }));
		assert.strictEqual(filtered.total, 1);
		assert.isFalse(filtered.hasMore);
		assert.isUndefined(filtered.settings);

		const personOk = await env.callTool("get_person", { id: "u2" });
		assert.isNotTrue(personOk.isError);
		assert.deepStrictEqual(viewerIds, [undefined]);
		assert.isUndefined(parseText(personOk).settings);
		assert.isTrue((await env.callTool("get_person", { id: "missing" })).isError);

		assert.isUndefined(parseText(await env.callTool("list_credit_requests", { status: "pending" })).decided);
		assert.isUndefined(parseText(await env.callTool("list_credit_requests", { status: "decided" })).pending);

		assert.isTrue((await env.callTool("adjust_credits", { mode: "extra_today", entries: [{ id: "u2", credits: null }] })).isError);
		assert.isNotTrue((await env.callTool("adjust_credits", { mode: "extra_today", entries: [{ id: "u2", credits: 50 }] })).isError);

		assert.isTrue((await env.callTool("decide_credit_requests", { decisions: [{ requestId: 1, status: "approved" }] })).isError);
		assert.isTrue((await env.callTool("decide_credit_requests", { decisions: [{ requestId: 1, status: "declined", credits: 10 }] })).isError);
		assert.isNotTrue(
			(
				await env.callTool("decide_credit_requests", {
					decisions: [
						{ requestId: 1, status: "approved", credits: 25 },
						{ requestId: 2, status: "declined" },
					],
				})
			).isError,
		);

		assert.isTrue((await env.callTool("update_user", { userId: "u2" })).isError);
		assert.isNotTrue((await env.callTool("update_user", { userId: "u2", role: "admin", unban: true })).isError);
		assert.isNotTrue((await env.callTool("ban_user", { userId: "u2", reason: "done", days: 3 })).isError);
		assert.isNotTrue((await env.callTool("revoke_user_access", { userId: "u2", target: "sessions" })).isError);
		assert.isNotTrue((await env.callTool("revoke_user_access", { userId: "u2", target: "microsoft" })).isError);
		assert.isNotTrue((await env.callTool("remove_invite", { emails: ["pending@acme.test"] })).isError);

		// invite_people with resendExisting resends pending invites and rejects existing accounts.
		const resentEmails: string[] = [];
		const resendEnv = testMcpServer({
			actions: {
				invite: (_a, _origin, input) => {
					const taken = input.emails.filter((email) => email === "pending@acme.test");
					return Effect.succeed(taken.length > 0 ? { taken } : { invited: input.emails.length, notSent: [] });
				},
				sendInvite: (_a, _origin, email) => Effect.sync(() => void resentEmails.push(email)),
			},
		});
		assert.isTrue((await resendEnv.callTool("invite_people", { emails: ["pending@acme.test"] })).isError);
		const resent = parseText(await resendEnv.callTool("invite_people", { emails: ["pending@acme.test", "fresh@acme.test"], sendEmail: true, resendExisting: true }));
		assert.strictEqual(resent.invited, 1);
		assert.deepStrictEqual(resent.resent, ["pending@acme.test"]);
		assert.deepStrictEqual(resentEmails, ["pending@acme.test"]);

		const accountTakenEnv = testMcpServer({
			actions: { invite: () => Effect.succeed({ taken: ["may@acme.test"] }) },
		});
		assert.isTrue((await accountTakenEnv.callTool("invite_people", { emails: ["may@acme.test"], resendExisting: true })).isError);
	});

	it("handles consolidated team and platform-skill lifecycles while stripping UI/duplicate fields", async () => {
		const env = testMcpServer();

		const detail = parseText(await env.callTool("get_teams", { teamId: "t1" }));
		assert.isUndefined(detail.canOrganise);
		assert.isUndefined(detail.canChangePeople);

		assert.isTrue((await env.callTool("save_team", { name: "Missing Admin" })).isError);
		assert.isTrue((await env.callTool("save_team", { teamId: "t1", adminUserId: "u2" })).isError);
		assert.isNotTrue((await env.callTool("save_team", { name: "Ops", adminUserId: "u2" })).isError);
		assert.isNotTrue((await env.callTool("save_team", { teamId: "t1", name: "Ops 2", archived: true })).isError);
		assert.isNotTrue((await env.callTool("save_team", { teamId: "t1", name: "Ops 3", archived: false })).isError);
		assert.deepStrictEqual(env.teamOps, ["create:Ops", "update:t1:Ops 2", "archive:t1", "restore:t1", "update:t1:Ops 3"]);

		const added = parseText(
			await env.callTool("set_team_members", {
				teamId: "t1",
				members: [
					{ id: "u2", role: "member" },
					{ id: "exist@acme.test", role: "member" },
					{ id: "fresh@acme.test", role: "admin" },
					{ id: "bad@@email", role: "member" },
				],
			}),
		);
		assert.strictEqual((added.updated as unknown[]).length, 3);
		assert.strictEqual((added.failed as unknown[]).length, 1);

		const removed = parseText(await env.callTool("remove_team_members", { teamId: "t1", ids: ["u2", "fresh@acme.test", "bad@@email"] }));
		assert.strictEqual((removed.removed as unknown[]).length, 2);
		assert.strictEqual((removed.failed as unknown[]).length, 1);
		assert.isNotTrue((await env.callTool("delete_team", { teamId: "t1" })).isError);

		// Platform skills strip duplicated source field and delegate mutations through AdminActions.
		const oneSkill = parseText(await env.callTool("get_platform_skills", { id: 9 }));
		assert.strictEqual(oneSkill.body, TEST_SKILL.body);
		assert.isUndefined(oneSkill.source);
		assert.isTrue((await env.callTool("get_platform_skills", { id: 999 })).isError);

		const updated = await env.callTool("save_platform_skill", { id: 9, name: "renamed-tone" });
		assert.isNotTrue(updated.isError);
		assert.isUndefined(parseText(updated).source);
		assert.isNotTrue((await env.callTool("save_platform_skill", { id: 9, enabled: false })).isError);
		assert.isTrue((await env.callTool("save_platform_skill", { name: "x", description: "y", expectedUpdatedAt: "2026-12-01T00:00:00.000Z" })).isError);
		assert.isTrue((await env.callTool("delete_platform_skill", { id: 999 })).isError);
		assert.isNotTrue((await env.callTool("delete_platform_skill", { id: 9 })).isError);

		const failEnv = testMcpServer({
			actions: {
				createSkill: () => Effect.succeed({ ok: false as const, status: 400 as const, error: "Bad skill.", errors: ["Name is invalid."] }),
				setSkillEnabled: () => Effect.succeed("empty" as const),
			},
		});
		const saveErr = await failEnv.callTool("save_platform_skill", { name: "x", description: "y" });
		assert.isTrue(saveErr.isError);
		assert.include(saveErr.content.at(0)?.text ?? "", "Name is invalid.");
		assert.isTrue((await failEnv.callTool("save_platform_skill", { id: 9, enabled: true })).isError);
	});

	it("strips secrets and UI metadata in get_org_settings and delegates update_org_settings to AdminActions.patchOrgSettings", async () => {
		const env = testMcpServer({
			actions: {
				microsoftSignIn: Effect.succeed(
					expected({
						enabled: true,
						tenantId: "t1",
						clientId: "c1",
						signUps: "invited",
						allowedDomains: ["acme.test"],
						hasSecret: true,
						secretUnreadable: false,
						updatedAt: null,
						clientSecret: "SHOULD_BE_STRIPPED",
					}),
				),
				emailSettings: Effect.succeed(
					expected({
						source: "smtp",
						smtp: {
							provider: "custom",
							host: "smtp.acme.test",
							port: 587,
							tls: "starttls",
							fromEmail: "no-reply@acme.test",
							username: "mailer",
							senderName: "Acme",
							hasPassword: true,
							passwordUnreadable: false,
							updatedAt: null,
							updatedBy: null,
							password: "SHOULD_BE_STRIPPED",
						},
						cloudflareFrom: null,
						defaultSenderName: "Acme",
					}),
				),
				tools: Effect.succeed([{ ...TEST_CHAT_TOOL, fields: [{ key: "k", label: "K", kind: "string" }], settingsLink: { tab: "tools", label: "Tools" } }]),
				patchOrgSettings: (_actor, patch) => {
					if (patch.compactionModel === "invalid/model") return Effect.fail(new AdminActions.NoPrivateEndpoint());
					return Effect.succeed({
						settings: {
							...TEST_SETTINGS,
							admins: [],
							openRouterKey: { source: "settings" as const, hint: "sk-...1234", unreadable: false, updatedAt: null, updatedBy: null },
							models: [{ id: "openai/gpt-5-mini", name: "GPT-5 Mini" }],
						},
						appName: patch.appName ?? "Acme Chat",
						chatTools: (patch.chatTools ?? []).map((t) => ({ ...TEST_CHAT_TOOL, name: t.name, enabled: t.enabled ?? true })),
					});
				},
			},
		});

		const cfg = await env.callTool("get_org_settings");
		const cfgText = cfg.content.at(0)?.text ?? "";
		assert.notInclude(cfgText, "SHOULD_BE_STRIPPED");
		const parsed = JSON.parse(cfgText) as { models?: unknown; chatTools: Record<string, unknown>[] };
		assert.isUndefined(parsed.models);
		assert.strictEqual(parsed.chatTools.length, 1);
		assert.isUndefined(parsed.chatTools.at(0)?.fields);
		assert.isUndefined(parsed.chatTools.at(0)?.settingsLink);

		const withModels = parseText(await env.callTool("get_org_settings", { sections: ["models"] }));
		assert.strictEqual((withModels.models as unknown[]).length, 1);

		assert.isTrue((await env.callTool("update_org_settings", {})).isError);
		assert.isTrue((await env.callTool("update_org_settings", { compactionModel: "invalid/model" })).isError);
		const good = parseText(await env.callTool("update_org_settings", { timezone: "UTC", appName: "Acme AI", chatTools: [{ name: "web_search", enabled: false }] }));
		assert.strictEqual(good.appName, "Acme AI");
		assert.strictEqual((good.chatTools as unknown[]).length, 1);
	});

	it("compacts null boilerplate and caps oversized tool payloads cleanly as valid JSON", () => {
		const cleaned = compactValue({ ok: true, empty: null, nested: { keep: 1, drop: null, arr: [1, null, { a: 2, b: undefined }] } });
		assert.deepStrictEqual(cleaned, { ok: true, nested: { keep: 1, arr: [1, { a: 2 }] } });

		const huge = {
			items: Array.from({ length: 500 }, (_, i) => ({ id: i, text: "x".repeat(200), nullable: null })),
		};
		const output = serializeToolOutput(huge, MAX_MCP_RESPONSE_BYTES);
		assert.isAtMost(Buffer.byteLength(output, "utf8"), MAX_MCP_RESPONSE_BYTES);
		const parsed = JSON.parse(output) as { truncated?: boolean; maxBytes?: number; items?: unknown[] };
		assert.isTrue(parsed.truncated);
		assert.strictEqual(parsed.maxBytes, MAX_MCP_RESPONSE_BYTES);
		assert.isArray(parsed.items);
	});
});

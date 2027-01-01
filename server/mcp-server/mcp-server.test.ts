/**
 * Integration tests for the deepened `McpServer` module (`server/mcp-server/McpServer.ts`),
 * plus thin HTTP wiring tests for `/mcp`, `/.well-known/oauth-*`, `/api/oauth/*`, and
 * `guardOAuthConsent` through the real Hono app (`server/app.ts`).
 */
import { createHash } from "node:crypto";
import { afterAll, afterEach, assert, describe, it } from "@effect/vitest";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Option from "effect/Option";
import app from "../app.ts";
import * as Auth from "../auth/Auth.ts";
import { protectedResourceMetadataResponse } from "../auth/oauth-mcp.ts";
import * as Branding from "../branding/Branding.ts";
import * as PonderConfig from "../config.ts";
import * as Accounts from "../people/Accounts.ts";
import type { runtime } from "../runtime/runtime.ts";
import * as Teams from "../teams/Teams.ts";
import { expected } from "../test-json.ts";
import { buildRpcRequest, parseMcpResponse, testMcpServer } from "./test-env.ts";

type AdvertisedTool = {
	name: string;
	title?: string;
	description?: string;
	inputSchema: Record<string, unknown>;
	annotations?: {
		title?: string;
		readOnlyHint?: boolean;
		destructiveHint?: boolean;
		idempotentHint?: boolean;
		openWorldHint?: boolean;
	};
};

function assertStrictObjectSchemas(node: unknown, path: string): void {
	if (typeof node !== "object" || node === null) return;
	const schema = node as Record<string, unknown>;
	const hasProperties = typeof schema.properties === "object" && schema.properties !== null;
	if (schema.type === "object" && hasProperties) {
		assert.strictEqual(schema.additionalProperties, false, `${path} must set additionalProperties: false`);
	}
	if (hasProperties) {
		for (const [key, child] of Object.entries(schema.properties as Record<string, unknown>)) {
			assertStrictObjectSchemas(child, `${path}.properties.${key}`);
		}
	}
	if (schema.items !== undefined) assertStrictObjectSchemas(schema.items, `${path}.items`);
}

/** Valid end-to-end sample input for every tool advertised by `/mcp`. */
const TOOL_SAMPLE_ARGS: Record<string, Record<string, unknown>> = {
	get_usage_overview: { days: 7, topPeople: 10 },
	list_admin_activity: { limit: 10 },
	list_org_workspaces: {},
	get_document_log: { workspaceId: "org-1", documentId: "doc-1" },
	list_people: { status: "active", limit: 10 },
	get_person: { id: "u2" },
	list_credit_requests: { status: "pending" },
	invite_people: { emails: ["new@acme.test"] },
	remove_invite: { emails: ["new@acme.test"] },
	adjust_credits: { mode: "daily_limit", entries: [{ id: "u2", credits: 500 }] },
	decide_credit_requests: { decisions: [{ requestId: 1, status: "approved", credits: 50 }] },
	update_user: { userId: "u2", role: "admin" },
	ban_user: { userId: "u2", reason: "test", days: 7 },
	revoke_user_access: { userId: "u2", target: "sessions" },
	get_teams: {},
	save_team: { name: "Ops 2", adminUserId: "u2" },
	set_team_members: { teamId: "t1", members: [{ id: "u2", role: "member" }] },
	remove_team_members: { teamId: "t1", ids: ["u2"] },
	delete_team: { teamId: "t1" },
	get_org_settings: { sections: ["settings", "sign_in", "email", "chat_tools"] },
	update_org_settings: { timezone: "UTC", chatTools: [{ name: "web_search", enabled: false }] },
	get_platform_skills: {},
	save_platform_skill: { name: "tone", description: "Plain voice", body: "Keep it brief.", enabled: true },
	delete_platform_skill: { id: 9 },
};

function assertAdvertisedToolContract(tool: AdvertisedTool): void {
	assert.match(tool.name, /^[a-z]+_[a-z_]+$/, `tool name ${tool.name} must be plain verb_noun`);
	assert.isDefined(tool.description, `${tool.name} must have a description`);
	assert.isAtMost((tool.description ?? "").length, 250, `${tool.name} description exceeds 250 chars`);
	assert.isUndefined(tool.inputSchema.anyOf, `${tool.name} must not have root anyOf`);
	assert.isUndefined(tool.inputSchema.oneOf, `${tool.name} must not have root oneOf`);
	assertStrictObjectSchemas(tool.inputSchema, tool.name);

	assert.isDefined(tool.annotations, `${tool.name} must have annotations`);
	const ann = tool.annotations;
	assert.isBoolean(ann.readOnlyHint, `${tool.name} readOnlyHint`);
	assert.isBoolean(ann.destructiveHint, `${tool.name} destructiveHint`);
	assert.isBoolean(ann.idempotentHint, `${tool.name} idempotentHint`);
	assert.isBoolean(ann.openWorldHint, `${tool.name} openWorldHint`);
	if (ann.readOnlyHint === true) assert.isFalse(ann.destructiveHint, `${tool.name} read tool cannot be destructive`);
	assert.property(TOOL_SAMPLE_ARGS, tool.name, `advertised tool ${tool.name} is missing from TOOL_SAMPLE_ARGS`);
}

describe("McpServer dynamic contract, scoping & SEP-2640 skills", () => {
	it("dynamically covers every advertised tool, enforces schema/token/annotation budgets, and rejects unknown args before hitting any backend", async () => {
		const env = testMcpServer();

		const listRes = await env.rpc("tools/list");
		assert.strictEqual(listRes.status, 200);
		const result = listRes.body.result as { tools: AdvertisedTool[] };
		const serialized = JSON.stringify(result);
		const roughTokens = Math.ceil(serialized.length / 4);

		assert.isBelow(result.tools.length, 25, `expected < 25 tools, got ${result.tools.length}`);
		assert.isBelow(roughTokens, 6_000, `expected < 6000 rough tokens, got ${roughTokens}`);

		const advertisedNames = new Set(result.tools.map((tool) => tool.name));
		for (const tool of result.tools) assertAdvertisedToolContract(tool);
		for (const covered of Object.keys(TOOL_SAMPLE_ARGS)) {
			assert.isTrue(advertisedNames.has(covered), `stale sample entry ${covered} is not advertised`);
		}

		// Unknown arguments on EVERY advertised tool must fail BEFORE touching any backend adapter.
		for (const tool of result.tools) {
			env.backendHits.length = 0;
			const badCall = await env.rpc("tools/call", {
				name: tool.name,
				arguments: { ...TOOL_SAMPLE_ARGS[tool.name], __unexpected_extra_key__: "reject-me" },
			});
			assert.strictEqual(badCall.status, 200, `${tool.name} unknown-arg status`);
			const callResult = badCall.body.result as { isError?: boolean };
			assert.isTrue(callResult.isError, `${tool.name} must reject unknown arguments`);
			assert.deepStrictEqual(env.backendHits, [], `${tool.name} hit backend before rejecting unknown arguments`);
		}

		// Every advertised tool executes cleanly end-to-end and returns compact valid JSON.
		for (const tool of result.tools) {
			const okCall = await env.rpc("tools/call", { name: tool.name, arguments: TOOL_SAMPLE_ARGS[tool.name] });
			assert.strictEqual(okCall.status, 200, `${tool.name} call status`);
			const callResult = okCall.body.result as { isError?: boolean; content: { text: string }[] };
			assert.isNotTrue(callResult.isError, `${tool.name} failed: ${callResult.content.at(0)?.text ?? ""}`);
			const text = callResult.content.at(0)?.text ?? "";
			assert.notInclude(text, "\n  ", `${tool.name} output must be compact JSON`);
			assert.doesNotThrow(() => JSON.parse(text), `${tool.name} output must be valid JSON`);
		}
	});

	it("scopes tools and dynamic instructions across OAuth scopes, ?read_only, ?toolsets, and runtime feature flags", async () => {
		const readEnv = testMcpServer({ token: { ok: true, userId: "admin-1", scopes: ["openid", "mcp:read"] } });
		const readInit = await readEnv.rpc("initialize", { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "test", version: "1.0" } });
		const readInstructions = (readInit.body.result as { instructions: string }).instructions;
		assert.include(readInstructions, "Read-only access");
		assert.notInclude(readInstructions, "Read and write");

		const readTools = ((await readEnv.rpc("tools/list")).body.result as { tools: AdvertisedTool[] }).tools;
		assert.strictEqual(readTools.length, 10);
		assert.isTrue(readTools.every((tool) => tool.annotations?.readOnlyHint === true));

		const stepUp = await readEnv.rpc("tools/call", { name: "adjust_credits", arguments: { mode: "daily_limit", entries: [{ id: "u2", credits: 100 }] } });
		assert.strictEqual(stepUp.status, 403);
		assert.include(stepUp.headers.get("www-authenticate") ?? "", 'error="insufficient_scope"');
		assert.include(stepUp.headers.get("www-authenticate") ?? "", "mcp:write");

		// ?read_only=true narrows read+write token without triggering 403 step-up.
		const rwEnv = testMcpServer();
		const roUrl = "https://chat.acme.test/mcp?read_only=true";
		const roInit = await rwEnv.rpc("initialize", { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "test", version: "1.0" } }, {}, roUrl);
		assert.include((roInit.body.result as { instructions: string }).instructions, "?read_only=true");
		const roTools = ((await rwEnv.rpc("tools/list", {}, {}, roUrl)).body.result as { tools: AdvertisedTool[] }).tools;
		assert.strictEqual(roTools.length, 10);
		const roWrite = await rwEnv.rpc("tools/call", { name: "ban_user", arguments: { userId: "u2" } }, {}, roUrl);
		assert.strictEqual(roWrite.status, 200);
		assert.isDefined(roWrite.body.error);

		// ?toolsets=reports,skills narrows tools/list and instructions cleanly.
		const tsUrl = "https://chat.acme.test/mcp?toolsets=reports,skills";
		const tsInstructions = (
			(await rwEnv.rpc("initialize", { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "test", version: "1.0" } }, {}, tsUrl)).body.result as {
				instructions: string;
			}
		).instructions;
		assert.include(tsInstructions, "reports");
		assert.include(tsInstructions, "skills");
		assert.notInclude(tsInstructions, "people (");
		assert.notInclude(tsInstructions, "teams (");
		assert.notInclude(tsInstructions, "config (");
		const tsNames = ((await rwEnv.rpc("tools/list", {}, {}, tsUrl)).body.result as { tools: AdvertisedTool[] }).tools.map((tool) => tool.name);
		assert.deepStrictEqual(tsNames, [
			"get_usage_overview",
			"list_admin_activity",
			"list_org_workspaces",
			"get_document_log",
			"get_platform_skills",
			"save_platform_skill",
			"delete_platform_skill",
		]);

		// Filtered-out write tool on read-only token must NOT trigger 403 step-up.
		const noStepUp = await readEnv.rpc("tools/call", { name: "ban_user", arguments: { userId: "u2" } }, {}, "https://chat.acme.test/mcp?toolsets=reports");
		assert.strictEqual(noStepUp.status, 200);
		assert.isDefined(noStepUp.body.error);

		// Invalid query parameters -> 400 JSON-RPC error.
		assert.strictEqual((await rwEnv.rpc("tools/list", {}, {}, "https://chat.acme.test/mcp?read_only=maybe")).status, 400);
		assert.strictEqual((await rwEnv.rpc("tools/list", {}, {}, "https://chat.acme.test/mcp?toolsets=bogus")).status, 400);
		assert.strictEqual((await rwEnv.rpc("tools/list", {}, {}, "https://chat.acme.test/mcp?toolsets=")).status, 400);

		// Feature flags off: RAG off hides get_document_log; Microsoft SSO off narrows revoke_user_access.
		const offEnv = testMcpServer({ ragEnabled: false, microsoftEnabled: false });
		const offInstructions = (
			(await offEnv.rpc("initialize", { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "test", version: "1.0" } })).body.result as { instructions: string }
		).instructions;
		assert.notInclude(offInstructions, "document logs");
		assert.notInclude(offInstructions, "Microsoft");

		const offTools = ((await offEnv.rpc("tools/list")).body.result as { tools: AdvertisedTool[] }).tools;
		assert.strictEqual(offTools.length, 23);
		assert.isFalse(offTools.some((tool) => tool.name === "get_document_log"));
		const revokeTool = offTools.find((tool) => tool.name === "revoke_user_access");
		assert.isDefined(revokeTool);
		assert.notInclude(revokeTool.description ?? "", "Microsoft");

		offEnv.backendHits.length = 0;
		const msRejected = await offEnv.rpc("tools/call", { name: "revoke_user_access", arguments: { userId: "u2", target: "microsoft" } });
		assert.isTrue((msRejected.body.result as { isError?: boolean }).isError);
		assert.deepStrictEqual(offEnv.backendHits, []);
	});

	it("serves the SEP-2640 platform-admin MCP skill with verified digests and per-caller scoping", async () => {
		const env = testMcpServer({ appName: "Acme AI" });

		const init = await env.rpc("initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "test", version: "1.0" } });
		const initResult = init.body.result as { capabilities: { extensions?: Record<string, unknown> }; instructions: string };
		assert.isDefined(initResult.capabilities.extensions?.["io.modelcontextprotocol/skills"]);
		assert.include(initResult.instructions, "skill://platform-admin/SKILL.md");

		const listed = await env.rpc("skills/list");
		const skills = (
			listed.body.result as { skills: { uri: string; frontmatter: { name: string; description: string }; resources: { uri: string; digest: string; size: number }[] }[] }
		).skills;
		assert.strictEqual(skills.length, 1);
		const adminSkill = skills.at(0);
		assert.isDefined(adminSkill);
		assert.strictEqual(adminSkill.uri, "skill://platform-admin/SKILL.md");
		assert.strictEqual(adminSkill.frontmatter.name, "platform-admin");
		assert.include(adminSkill.frontmatter.description, "Acme AI");
		assert.notInclude(adminSkill.frontmatter.description, "Ponder");
		assert.deepStrictEqual(
			adminSkill.resources.map((entry) => entry.uri),
			["skill://platform-admin/SKILL.md", "skill://platform-admin/references/safety.md", "skill://platform-admin/references/workflows.md"],
		);

		const fetched = await env.rpc("skills/get", { uri: "skill://platform-admin/SKILL.md" });
		assert.strictEqual((fetched.body.result as { skill: { uri: string } }).skill.uri, "skill://platform-admin/SKILL.md");

		for (const resource of adminSkill.resources) {
			const readRes = await env.rpc("resources/read", { uri: resource.uri });
			const text = (readRes.body.result as { contents: { text: string }[] }).contents.at(0)?.text ?? "";
			const digest = `sha256:${createHash("sha256").update(text, "utf8").digest("hex")}`;
			assert.strictEqual(digest, resource.digest, `digest mismatch for ${resource.uri}`);
			assert.notInclude(text, "Ponder");
		}

		// Narrowed read-only + reports-only + RAG-off session never mentions hidden write tools or document logs.
		const roEnv = testMcpServer({
			token: { ok: true, userId: "admin-1", scopes: ["mcp:read"] },
			appName: "Acme AI",
			ragEnabled: false,
			microsoftEnabled: false,
		});
		const narrowedUrl = "https://chat.acme.test/mcp?toolsets=reports";
		const roSkillText =
			((await roEnv.rpc("resources/read", { uri: "skill://platform-admin/SKILL.md" }, {}, narrowedUrl)).body.result as { contents: { text: string }[] }).contents.at(0)?.text ?? "";
		assert.include(roSkillText, "get_usage_overview");
		assert.notInclude(roSkillText, "ban_user");
		assert.notInclude(roSkillText, "get_document_log");

		const roWorkflowsText =
			((await roEnv.rpc("resources/read", { uri: "skill://platform-admin/references/workflows.md" }, {}, narrowedUrl)).body.result as { contents: { text: string }[] }).contents.at(
				0,
			)?.text ?? "";
		assert.include(roWorkflowsText, "Daily Health");
		assert.notInclude(roWorkflowsText, "get_document_log");
		assert.notInclude(roWorkflowsText, "Team Maintenance");
		assert.notInclude(roWorkflowsText, "ban_user");
	});

	it("validates Host/Origin, auth challenges, audit EventSourceRef stamping, and live role/ban/rate-limit gates", async () => {
		const env = testMcpServer({ token: { ok: true, userId: "admin-1", clientId: "cursor-cli", scopes: ["openid", "mcp:read", "mcp:write"] } });
		assert.strictEqual((await env.rpc("tools/list", {}, { Host: "evil.example" }, "https://evil.example/mcp")).status, 400);
		assert.strictEqual((await env.rpc("tools/list", {}, { Origin: "https://attacker.example" })).status, 403);
		assert.strictEqual((await env.rpc("tools/list", {}, { Origin: "https://chat.acme.test" })).status, 200);

		const unauth = await testMcpServer({ token: { ok: false, status: 401 } }).rpc("tools/list", {}, { Authorization: "" });
		assert.strictEqual(unauth.status, 401);
		assert.include(unauth.headers.get("www-authenticate") ?? "", "/.well-known/oauth-protected-resource/mcp");

		// Mutations stamp { via: "mcp", clientId } on the executing fiber's EventSourceRef.
		const credits = await env.rpc("tools/call", {
			name: "adjust_credits",
			arguments: {
				mode: "daily_limit",
				entries: [
					{ id: "u1", credits: 500 },
					{ id: "ghost", credits: 250 },
				],
			},
		});
		assert.deepStrictEqual(JSON.parse((credits.body.result as { content: { text: string }[] }).content.at(0)?.text ?? "{}"), {
			mode: "daily_limit",
			updated: [{ id: "u1", credits: 500 }],
			failed: [{ id: "ghost", error: "No one here." }],
		});
		assert.deepStrictEqual(env.creditUpdates, [{ id: "u1", credits: 500 }]);
		assert.deepStrictEqual(env.seenSources[0], { via: "mcp", clientId: "cursor-cli" });

		await env.rpc("tools/call", { name: "update_org_settings", arguments: { timezone: "UTC", appName: "Acme AI" } });
		assert.deepStrictEqual(env.settingPatches, [{ timezone: "UTC", appName: "Acme AI" }]);

		// Demoted admin, banned admin, and rate-limited callers are rejected immediately.
		assert.strictEqual(
			(await testMcpServer({ account: Option.some({ id: "demoted", email: "ex@acme.test", name: "Ex", role: "user", banned: false }) }).rpc("tools/list")).status,
			403,
		);
		assert.strictEqual(
			(await testMcpServer({ account: Option.some({ id: "banned", email: "b@acme.test", name: "Ban", role: "admin", banned: true }) }).rpc("tools/list")).status,
			403,
		);
		const limited = await testMcpServer({ rateLimitWait: 42 }).rpc("tools/list");
		assert.strictEqual(limited.status, 429);
		assert.strictEqual(limited.headers.get("retry-after"), "42");
	});
});

// Thin HTTP wiring & OAuth consent route integration through real Hono app (`server/app.ts`).
const RUNTIME = Symbol.for("ponder.runtime");
let installed: ReturnType<typeof runtime> | undefined;
const stub = <I, S>(tag: Context.Key<I, S>, impl: Partial<S>) => Layer.succeed(tag, expected<S>(impl));

function installHttpRoutes(
	options: {
		sessionUser?: { id: string; email: string; name: string } | null;
		authoritativeSessionUser?: { id: string; email: string; name: string } | null;
		account?: Option.Option<Accounts.AccountStatus>;
		appName?: string;
		inspected?: Option.Option<Auth.InspectedOAuthQuery>;
		consents?: Auth.OAuthConsentSummary[];
	} = {},
) {
	const account = options.account ?? Option.some<Accounts.AccountStatus>({ id: "admin-1", email: "boss@acme.test", name: "Boss", role: "admin", banned: false });
	const authSession = (user: { id: string; email: string; name: string } | null | undefined) =>
		Effect.succeed(user ? Option.some(expected<Auth.Session>({ user, session: { id: "s1" } })) : Option.none());
	const authoritative = options.authoritativeSessionUser !== undefined ? options.authoritativeSessionUser : options.sessionUser;
	const mcp = testMcpServer({ account, appName: options.appName ?? "Acme Chat" });

	const merged = Layer.mergeAll(
		mcp.layer,
		stub(PonderConfig.PonderConfig, { hosts: ["chat.acme.test"], embedHost: Option.none() }),
		stub(Branding.Branding, { appName: Effect.succeed(options.appName ?? "Acme Chat") }),
		stub(Accounts.Accounts, { statusOf: () => Effect.succeed(account) }),
		stub(Teams.Teams, { adminScope: () => Effect.succeed(Option.none<Teams.AdminScope>()) }),
		stub(Auth.Auth, {
			session: () => authSession(options.sessionUser),
			getSession: () => authSession(authoritative),
			handler: () => Effect.succeed(Response.json({ redirect: true, url: "http://127.0.0.1:9999/cb?code=abc" })),
			oauthMetadata: (req) => Effect.succeed(protectedResourceMetadataResponse("https://chat.acme.test", req.method)),
			inspectOAuthQuery: () =>
				Effect.succeed(
					options.inspected ??
						Option.some({
							clientId: "claude-code",
							clientName: "Claude Code",
							clientUri: "https://claude.ai",
							redirectUri: "http://127.0.0.1:51234/callback",
							scopes: ["openid", "offline_access", "mcp:read", "mcp:write"],
							resources: ["https://chat.acme.test/mcp"],
						}),
				),
			listOAuthConsents: () => Effect.succeed(options.consents ?? []),
			revokeOAuthConsent: () => Effect.succeed(true),
		}),
	);
	const built = ManagedRuntime.make(merged) as unknown as ReturnType<typeof runtime>;
	installed = built;
	(globalThis as Record<PropertyKey, unknown>)[RUNTIME] = built;
}

afterEach(async () => {
	await installed?.dispose();
	installed = undefined;
	delete (globalThis as Record<PropertyKey, unknown>)[RUNTIME];
});
afterAll(() => {
	delete (globalThis as Record<PropertyKey, unknown>)[RUNTIME];
});

describe("Hono /mcp wiring, RFC 9728 discovery & OAuth consent guard", () => {
	it("routes /mcp through McpServer, serves RFC 9728 metadata, and blocks Bearer tokens on browser /api/threads", async () => {
		installHttpRoutes({ sessionUser: null });

		const mcpRes = await parseMcpResponse(await app.request(buildRpcRequest("tools/list")));
		assert.strictEqual(mcpRes.status, 200);
		assert.strictEqual((mcpRes.body.result as { tools: unknown[] }).tools.length, 24);

		const meta = await app.request("https://chat.acme.test/.well-known/oauth-protected-resource/mcp");
		assert.strictEqual(meta.status, 200);
		const body = (await meta.json()) as Record<string, unknown>;
		assert.strictEqual(body.resource, "https://chat.acme.test/mcp");
		assert.deepStrictEqual(body.authorization_servers, ["https://chat.acme.test/api/auth"]);

		const threads = await app.request("https://chat.acme.test/api/threads", { headers: { Authorization: "Bearer valid-jwt" } });
		assert.strictEqual(threads.status, 401);
	});

	it("enforces fail-closed guardOAuthConsent via McpServer.canAccess", async () => {
		installHttpRoutes({ sessionUser: { id: "admin-1", email: "boss@acme.test", name: "Boss" }, authoritativeSessionUser: null });
		assert.strictEqual(
			(
				await app.request("https://chat.acme.test/api/auth/oauth2/consent", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ accept: true, oauth_query: "q" }),
				})
			).status,
			401,
		);

		installHttpRoutes({
			sessionUser: { id: "admin-1", email: "boss@acme.test", name: "Boss" },
			inspected: Option.some({
				clientId: "claude-code",
				clientName: "Claude Code",
				clientUri: null,
				redirectUri: "http://127.0.0.1:51234/cb",
				scopes: ["mcp:read"],
				resources: [],
			}),
		});
		assert.strictEqual((await app.request("https://chat.acme.test/api/oauth/consent-info?oauth_query=q")).status, 400);
		assert.strictEqual(
			(
				await app.request("https://chat.acme.test/api/auth/oauth2/consent", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ accept: true, oauth_query: "q" }),
				})
			).status,
			400,
		);

		installHttpRoutes({ sessionUser: { id: "admin-1", email: "boss@acme.test", name: "Boss" } });
		assert.strictEqual(
			(
				await app.request("https://chat.acme.test/api/auth/oauth2/consent", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ accept: true, scope: "openid mcp:write", oauth_query: "q" }),
				})
			).status,
			400,
		);

		installHttpRoutes({
			sessionUser: { id: "u2", email: "member@acme.test", name: "May" },
			account: Option.some({ id: "u2", email: "member@acme.test", name: "May", role: "user", banned: false }),
			appName: "Acme AI",
		});
		const info = (await (await app.request("https://chat.acme.test/api/oauth/consent-info?oauth_query=q")).json()) as { canApprove: boolean };
		assert.isFalse(info.canApprove);
		assert.strictEqual(
			(
				await app.request("https://chat.acme.test/api/auth/oauth2/consent", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ accept: true, oauth_query: "q" }),
				})
			).status,
			403,
		);
		assert.strictEqual(
			(
				await app.request("https://chat.acme.test/api/auth/oauth2/consent", {
					method: "POST",
					headers: { "Content-Type": "application/x-www-form-urlencoded" },
					body: "accept=true&oauth_query=q",
				})
			).status,
			415,
		);
		assert.strictEqual(
			(
				await app.request("https://chat.acme.test/api/auth/oauth2/consent", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ accept: false, oauth_query: "q" }),
				})
			).status,
			200,
		);

		installHttpRoutes({
			sessionUser: { id: "admin-1", email: "boss@acme.test", name: "Boss" },
			consents: [
				{
					id: "con-1",
					clientId: "claude-code",
					clientName: "Claude Code",
					clientUri: "https://claude.ai",
					scopes: ["openid", "mcp:read"],
					createdAt: "2026-12-01T00:00:00.000Z",
					updatedAt: "2026-12-01T00:00:00.000Z",
				},
			],
		});
		assert.strictEqual(
			(
				await app.request("https://chat.acme.test/api/auth/oauth2/consent", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ accept: true, oauth_query: "q" }),
				})
			).status,
			200,
		);
		assert.strictEqual(((await (await app.request("https://chat.acme.test/api/oauth/consents")).json()) as { consents: unknown[] }).consents.length, 1);
		assert.strictEqual((await app.request("https://chat.acme.test/api/oauth/consents/con-1", { method: "DELETE", headers: { Origin: "https://chat.acme.test" } })).status, 200);
	});
});

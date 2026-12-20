/** PonderConfig: the defaults and the parsing that each module had, without a database. */
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as PonderConfig from "./config.ts";

const read = (env: Record<string, string>) =>
	Effect.gen(function* () {
		return yield* PonderConfig.PonderConfig;
	}).pipe(Effect.provide(PonderConfig.layerFromEnv(env)));

describe("PonderConfig", () => {
	it.effect("has the old defaults when nothing is set", () =>
		Effect.gen(function* () {
			const config = yield* read({});
			assert.isTrue(Option.isNone(config.databaseUrl));
			assert.deepStrictEqual(config.hosts, ["localhost:3500", "127.0.0.1:3500"]);
			assert.strictEqual(config.openRouterBaseUrl, "https://openrouter.ai/api");
			assert.strictEqual(config.defaultModel, "openrouter/auto");
			assert.strictEqual(config.maxSteps, 10);
			assert.strictEqual(config.dailyCredits, 1000);
			assert.strictEqual(config.creditsPerUsd, 1000);
			assert.strictEqual(config.sweepSeconds, 60);
			assert.strictEqual(config.otelServiceName, "ponder-chat");
			assert.strictEqual(config.otelBatchDelayMs, 2000);
			assert.strictEqual(config.sandboxDir, "sandbox/pyodide");
			assert.strictEqual(config.pythonMaxRuns, 3);
			assert.strictEqual(config.pythonMemoryMb, 1536);
			assert.strictEqual(config.searchBackend, "openrouter");
			assert.strictEqual(config.cloudflareApiUrl, "https://api.cloudflare.com/client/v4");
			assert.isTrue(config.memoryEnabled && config.memoryIndexEnabled && config.pythonEnabled);
			assert.isFalse(config.openSignup || config.allowPrivateNetworks || config.development);
			assert.isTrue(Option.isNone(config.objectStore) && Option.isNone(config.email) && Option.isNone(config.notifyUrl));
			assert.isTrue(Option.isNone(config.microsoftAuthority));
		}),
	);

	it.effect("parses lists, flags and URLs as the modules did", () =>
		Effect.gen(function* () {
			const config = yield* read({
				PORT: "4000",
				CHAT_ALLOWED_EMAILS: " Ana@Example.org, ,bo@example.org ",
				CHAT_OPEN_SIGNUP: "1",
				MCP_ALLOW_PRIVATE_NETWORKS: "true",
				PONDER_MEMORY: "off",
				OPENROUTER_BASE_URL: "http://127.0.0.1:3598/api/",
				PONDER_S3_BUCKET: "files",
				PONDER_S3_ENDPOINT: "https://r2.example/",
				PONDER_MICROSOFT_AUTHORITY: "http://127.0.0.1:3598/microsoft/",
			});
			assert.deepStrictEqual(config.hosts, ["localhost:4000", "127.0.0.1:4000"]);
			assert.deepStrictEqual(config.allowedEmails, ["ana@example.org", "bo@example.org"]);
			assert.isTrue(config.openSignup);
			// Only "1" turned it on.
			assert.isFalse(config.allowPrivateNetworks);
			assert.isFalse(config.memoryEnabled);
			assert.strictEqual(config.openRouterBaseUrl, "http://127.0.0.1:3598/api");
			assert.strictEqual(Option.getOrThrow(config.microsoftAuthority), "http://127.0.0.1:3598/microsoft");
			const store = Option.getOrThrow(config.objectStore);
			assert.deepStrictEqual([store.endpoint, store.region, store.accessKeyId, Redacted.value(store.secretAccessKey)], ["https://r2.example", "auto", "", ""]);
		}),
	);

	it.effect("keeps the old rules for empty and bad values", () =>
		Effect.gen(function* () {
			const config = yield* read({
				// `if (!X)`: empty is missing.
				OPENROUTER_API_KEY: "",
				BETTER_AUTH_SECRET: "",
				OTEL_EXPORTER_OTLP_ENDPOINT: "",
				OTEL_SERVICE_NAME: "",
				// `X ?? default`: empty is kept.
				CHAT_DEFAULT_MODEL: "",
				PONDER_HOSTS: "",
				// Number(): a bad value is NaN, or the default where the module used `|| default`.
				CHAT_MAX_STEPS: "many",
				PONDER_SWEEP_SECONDS: "0",
				OTEL_BSP_SCHEDULE_DELAY: "soon",
				// A whole number ≥ 0, or the default.
				CHAT_DAILY_CREDITS: "-5",
				CHAT_CREDITS_PER_USD: "12.6",
			});
			assert.isTrue(Option.isNone(config.openRouterApiKey) && Option.isNone(config.betterAuthSecret) && Option.isNone(config.otlpEndpoint));
			assert.strictEqual(config.otelServiceName, "ponder-chat");
			assert.strictEqual(config.defaultModel, "");
			assert.deepStrictEqual(config.hosts, []);
			assert.isNaN(config.maxSteps);
			assert.strictEqual(config.sweepSeconds, 60);
			assert.strictEqual(config.otelBatchDelayMs, 2000);
			assert.strictEqual(config.dailyCredits, 1000);
			assert.strictEqual(config.creditsPerUsd, 13);
		}),
	);

	it.effect("reads the ops console's internal secret and the release version, empty = missing", () =>
		Effect.gen(function* () {
			const unset = yield* read({ PONDER_OPS_INTERNAL_SECRET: "", PONDER_RELEASE_VERSION: "" });
			assert.isTrue(Option.isNone(unset.opsInternalSecret) && Option.isNone(unset.releaseVersion));
			const set = yield* read({ PONDER_OPS_INTERNAL_SECRET: "loopback-secret", PONDER_RELEASE_VERSION: "v1.4.0" });
			assert.strictEqual(Redacted.value(Option.getOrThrow(set.opsInternalSecret)), "loopback-secret");
			assert.notInclude(JSON.stringify(set), "loopback-secret");
			assert.strictEqual(Option.getOrThrow(set.releaseVersion), "v1.4.0");
		}),
	);

	it.effect("keeps secrets out of what it prints", () =>
		Effect.gen(function* () {
			const config = yield* read({ DATABASE_URL: "postgres://ponder:hunter2@db/ponder", BETTER_AUTH_SECRET: "s3cret" });
			assert.notInclude(JSON.stringify(config), "hunter2");
			assert.notInclude(String(Option.getOrThrow(config.betterAuthSecret)), "s3cret");
			assert.strictEqual(Redacted.value(Option.getOrThrow(config.databaseUrl)), "postgres://ponder:hunter2@db/ponder");
		}),
	);
});

describe("the embed host", () => {
	it.effect("is off unless PONDER_EMBED_HOST is set, and on its own in development", () =>
		Effect.gen(function* () {
			assert.isTrue(Option.isNone((yield* read({})).embedHost));
			assert.isTrue(Option.isNone((yield* read({ PONDER_EMBED_HOST: "" })).embedHost));
			assert.strictEqual(Option.getOrThrow((yield* read({ PONDER_EMBED_HOST: " https://Embed.Example.org./ " })).embedHost), "embed.example.org");
			assert.strictEqual(Option.getOrThrow((yield* read({ NODE_ENV: "development", PORT: "3600" })).embedHost), "embed.localhost:3600");
		}),
	);

	it.effect("is off when it is also one of PONDER_HOSTS, so Ponder's own pages never answer as a frame's", () =>
		Effect.gen(function* () {
			const config = yield* read({ PONDER_HOSTS: "chat.example.org,Embed.example.org", PONDER_EMBED_HOST: "embed.example.org" });
			assert.isTrue(Option.isNone(config.embedHost));
		}),
	);

	it("matches a request's host without case, a trailing dot or the default port, but with any other port", () => {
		assert.isTrue(PonderConfig.isSameHost("embed.example.org", "embed.example.org"));
		assert.isTrue(PonderConfig.isSameHost("Embed.Example.org.", "embed.example.org"));
		assert.isTrue(PonderConfig.isSameHost("embed.example.org:443", "embed.example.org"));
		assert.isTrue(PonderConfig.isSameHost("embed.example.org.:80", "embed.example.org"));
		assert.isTrue(PonderConfig.isSameHost("embed.localhost:3500", "embed.localhost:3500"));
		assert.isFalse(PonderConfig.isSameHost("embed.example.org:8443", "embed.example.org"));
		assert.isFalse(PonderConfig.isSameHost("embed.localhost:3501", "embed.localhost:3500"));
		assert.isFalse(PonderConfig.isSameHost("chat.example.org", "embed.example.org"));
	});

	it("gives http on this machine and https everywhere else", () => {
		assert.strictEqual(PonderConfig.embedOriginOf("embed.localhost:3500"), "http://embed.localhost:3500");
		assert.strictEqual(PonderConfig.embedOriginOf("127.0.0.1:4000"), "http://127.0.0.1:4000");
		assert.strictEqual(PonderConfig.embedOriginOf("embed.example.org"), "https://embed.example.org");
	});

	it("sets SameSite=Lax only for a page of the same site over https, and None for every other pair", () => {
		assert.strictEqual(PonderConfig.embedSameSite("embed.example.org", "https://chat.example.org"), "Lax");
		assert.strictEqual(PonderConfig.embedSameSite("embed.example.co.uk", "https://chat.example.co.uk"), "Lax");
		// co.uk is a public suffix: two sites under it are not the same site.
		assert.strictEqual(PonderConfig.embedSameSite("embed.one.co.uk", "https://chat.two.co.uk"), "None");
		assert.strictEqual(PonderConfig.embedSameSite("embed.example.org", "https://chat.other.org"), "None");
		assert.strictEqual(PonderConfig.embedSameSite("embed.example.org", "http://chat.example.org"), "None");
		// Chromium counts localhost as a public suffix: localhost and embed.localhost are two sites.
		assert.strictEqual(PonderConfig.embedSameSite("embed.localhost:3500", "http://localhost:3500"), "None");
		assert.strictEqual(PonderConfig.embedSameSite("10.0.0.2", "https://10.0.0.1"), "None");
		assert.strictEqual(PonderConfig.embedSameSite("embed.example.org", "not a url"), "None");
	});

	it.effect("reads the Frappe sites, each with its host as its id", () =>
		Effect.gen(function* () {
			const config = yield* read({ PONDER_FRAPPE_SITES: '[{"name":"ERP","url":"https://erp.example.org/app/selling","hideTop":56}]' });
			assert.deepStrictEqual(config.frappeSites, [{ id: "erp.example.org", name: "ERP", address: "https://erp.example.org/app/selling", hideTop: 56 }]);
		}),
	);
});

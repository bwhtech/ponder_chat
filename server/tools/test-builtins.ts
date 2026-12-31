import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PonderConfig from "../config.ts";
import * as EmailSettings from "../email/EmailSettings.ts";
import * as Mailer from "../email/Mailer.ts";
import * as Files from "../files.ts";
import * as RateLimits from "../limits/RateLimits.ts";
import * as NetGuard from "../net/NetGuard.ts";
import * as Accounts from "../people/Accounts.ts";
import * as Schedules from "../schedules/Schedules.ts";
import * as SearchBackend from "../search/backend.ts";
import * as Settings from "../settings/Settings.ts";
import * as Runs from "../telemetry/Runs.ts";
import * as Builtins from "./builtins.ts";
import * as ToolPolicy from "./ToolPolicy.ts";
import * as ToolRegistry from "./ToolRegistry.ts";

/**
 * The app's built-in Tools in a registry of a test's own, with the policies in memory. A
 * service that the test does not give dies when a Tool uses it. `sender` says whether an
 * outgoing email sender is set up, each time it is checked.
 */
export function builtinTools({
	policies = [],
	sender = () => true,
	emails = {},
	roles = {},
	files = Layer.mock(Files.Files)({}),
	mailer = Layer.mock(Mailer.Mailer)({}),
	schedules = Layer.mock(Schedules.Schedules)({}),
	search = Layer.mock(SearchBackend.SearchBackend)({ name: "fake" }),
	runs = Layer.mock(Runs.Runs)({}),
}: {
	policies?: readonly ToolPolicy.PolicySeed[];
	sender?: () => boolean;
	/** The sign-in addresses of the people with an active account, by id. */
	emails?: Record<string, string>;
	/** The people whose role is not "user", by id. */
	roles?: Record<string, Accounts.Role>;
	files?: Layer.Layer<Files.Files>;
	mailer?: Layer.Layer<Mailer.Mailer>;
	schedules?: Layer.Layer<Schedules.Schedules>;
	search?: Layer.Layer<SearchBackend.SearchBackend>;
	runs?: Layer.Layer<Runs.Runs>;
} = {}) {
	const status = Effect.sync((): EmailSettings.EmailStatus => ({
		source: sender() ? "cloudflare" : "none",
		smtp: null,
		cloudflareFrom: sender() ? "assistant@example.com" : null,
		defaultSenderName: "Acme Chat",
	}));
	const smtp = Effect.sync(() =>
		sender()
			? Option.some({
					provider: "custom" as const,
					host: "smtp.example.com",
					port: 587,
					tls: "starttls" as const,
					fromEmail: "assistant@example.com",
					username: "assistant@example.com",
					password: "secret",
					senderName: "Acme Chat",
				})
			: Option.none(),
	);
	const config = PonderConfig.layerFromEnv({ PONDER_HOSTS: "chat.example.com" });
	const services = Layer.mergeAll(
		ToolPolicy.memory(policies),
		RateLimits.layer,
		config,
		Layer.mock(EmailSettings.EmailSettings)({ status, smtp }),
		Layer.mock(Settings.Settings)({}),
		NetGuard.layer.pipe(Layer.provide(config)),
		Layer.mock(Accounts.Accounts)({
			onboarding: { seen: () => Effect.die("unused"), dismiss: () => Effect.die("unused") },
			roleOf: (id) => Effect.succeed(roles[id] ?? "user"),
			activeEmailOf: (id) => Effect.succeed(Option.fromNullishOr(emails[id])),
		}),
		files,
		mailer,
		schedules,
		search,
		runs,
	);
	return Builtins.layer.pipe(Layer.provideMerge(ToolRegistry.memory()), Layer.provideMerge(services));
}

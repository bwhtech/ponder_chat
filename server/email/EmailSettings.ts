import * as PgClient from "@effect/sql-pg/PgClient";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import type { SqlError } from "effect/sql/SqlError";
import * as SqlSchema from "effect/sql/SqlSchema";
import * as Branding from "../branding/Branding.ts";
import * as PonderConfig from "../config.ts";
import { pgCode } from "../runtime/Database.ts";
import * as Secrets from "../secrets/Secrets.ts";
import type { Email } from "./Mailer.ts";
import {
	DEFAULT_SENDER_NAME,
	EMAIL_PROVIDERS,
	PROVIDER_SERVERS,
	sendSmtp,
	SMTP_SECURITIES,
	stripPasswordWhitespace,
	verifySmtp,
	type EmailProvider,
	type SmtpConfig,
	type SmtpEndpoint,
	type SmtpError,
	type SmtpSecurity,
} from "./smtp.ts";

/**
 * Outgoing email settings that admins configure on /admin, Settings, Email: Outlook /
 * Microsoft 365, Gmail / Google Workspace, or a custom SMTP server, plus the sender name
 * shown in From headers and email copy (OTPs, invites, notifications). Stored in
 * `email_settings` with the password sealed (secrets/Secrets.ts).
 *
 * When saved, Mailer.ts sends through this SMTP server in place of Cloudflare's environment
 * variables. Decrypted credentials are cached in memory for a minute and invalidated at once
 * on save or removal.
 */
const SEAL_CONTEXT = "email_settings:smtp:password";
const CACHE_MS = 60_000;
const EMAIL_FORMAT = /^[^@\s<>]+@[^@\s<>]+\.[^@\s<>]+$/;
const HOST_FORMAT = /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/i;

export type EmailSettingsProblem = "host" | "port" | "from-email" | "username" | "password" | "auth-failed" | "unreachable" | "no-sender";

/** Why SMTP settings could not be saved or tested. Never names or echoes the password. */
export class InvalidEmailSettings extends Schema.TaggedError<InvalidEmailSettings>()("InvalidEmailSettings", {
	problem: Schema.Literals(["host", "port", "from-email", "username", "password", "auth-failed", "unreachable", "no-sender"]),
	provider: Schema.optional(Schema.Literals(EMAIL_PROVIDERS)),
}) {
	override get message() {
		switch (this.problem) {
			case "host":
				return "Enter a valid SMTP server host name.";
			case "port":
				return "Enter a port between 1 and 65535.";
			case "from-email":
				return "Enter a valid sender email address.";
			case "username":
				return "Enter a valid SMTP username.";
			case "password":
				return this.provider === "gmail" ? "Enter the Google App Password." : "Enter the SMTP password.";
			case "auth-failed":
				if (this.provider === "gmail") {
					return "Gmail did not accept this email address and app password. Turn on 2-Step Verification and use an App Password.";
				}
				if (this.provider === "outlook") {
					return "Microsoft 365 did not accept these credentials. Check the email, password, and that SMTP AUTH is enabled for this mailbox.";
				}
				return "The mail server did not accept these credentials. Check the username and password.";
			case "unreachable":
				return "Could not reach the SMTP server. Check the host, port and security setting, then try again.";
			case "no-sender":
				return "No email sender is set up yet. Configure an SMTP account first.";
		}
	}
}

export type SmtpStatus = {
	provider: EmailProvider;
	host: string;
	port: number;
	tls: SmtpSecurity;
	fromEmail: string;
	username: string;
	/** Configured sender display name, or empty string when using the default ("Ponder Chat"). */
	senderName: string;
	hasPassword: boolean;
	/** The saved password can't be decrypted, because BETTER_AUTH_SECRET or PONDER_ENCRYPTION_KEY changed. */
	passwordUnreadable: boolean;
	updatedAt: string | null;
	updatedBy: string | null;
};

export type EmailStatus = {
	/** What Ponder sends email with right now: SMTP from Settings, Cloudflare from the environment, or nothing (logged only). */
	source: "smtp" | "cloudflare" | "none";
	smtp: SmtpStatus | null;
	/** When Cloudflare is set on the server, its From address (used when SMTP is not set). */
	cloudflareFrom: string | null;
	/** Used whenever `senderName` is left blank. */
	defaultSenderName: string;
};

export type SaveSmtpInput = {
	provider: EmailProvider;
	host?: string;
	port?: number;
	tls?: SmtpSecurity;
	fromEmail: string;
	username?: string;
	password?: string;
	senderName?: string;
};

const SettingsRow = Schema.Struct({
	provider: Schema.Literals(EMAIL_PROVIDERS),
	host: Schema.String,
	port: Schema.Number,
	tls: Schema.Literals(SMTP_SECURITIES),
	from_email: Schema.String,
	username: Schema.String,
	password: Schema.String,
	sender_name: Schema.String,
	updated_at: Schema.Date,
	updated_by_name: Schema.NullOr(Schema.String),
});

export class EmailSettings extends Context.Service<
	EmailSettings,
	{
		/** Creates and updates the `email_settings` table. */
		readonly migrate: Effect.Effect<void, SqlError>;
		/** For /admin. Never the password, nor any part of it. */
		readonly status: Effect.Effect<EmailStatus, SqlError>;
		/** The saved SMTP config, if set and readable. Kept for a minute. */
		readonly smtp: Effect.Effect<Option.Option<SmtpConfig>, SqlError>;
		/**
		 * Checks the SMTP settings against the mail server, then saves them with the password sealed.
		 * Without a password, the saved one stays if the server and login username are unchanged.
		 */
		readonly saveSmtp: (input: SaveSmtpInput, by: string) => Effect.Effect<EmailStatus, InvalidEmailSettings | SqlError>;
		/** Removes the saved SMTP sender so Ponder falls back to Cloudflare (if set) or logs. */
		readonly removeSmtp: Effect.Effect<{ removed: Option.Option<{ provider: EmailProvider; fromEmail: string }>; status: EmailStatus }, SqlError>;
		/**
		 * Resolves an SMTP config for a test send: from `input` (reusing the saved password
		 * when the server & username match), or from the saved row when `input` is omitted.
		 */
		readonly resolveSmtp: (input?: SaveSmtpInput) => Effect.Effect<Option.Option<SmtpConfig>, InvalidEmailSettings | SqlError>;
		/** Sends one email through SMTP with the given config. */
		readonly sendSmtp: (config: SmtpConfig, email: Email) => Effect.Effect<void, SmtpError>;
	}
>()("ponder/email/EmailSettings") {}

const make = (overrideEndpoint?: SmtpEndpoint) =>
	Effect.gen(function* () {
		const sql = yield* PgClient.PgClient;
		const secrets = yield* Secrets.Secrets;
		const config = yield* PonderConfig.PonderConfig;
		const branding = yield* Branding.Branding;
		const cached = yield* Ref.make<{ version: number; entry: Option.Option<{ smtp: Option.Option<SmtpConfig>; at: number }> }>({
			version: 0,
			entry: Option.none(),
		});
		const cloudflareFrom = Option.match(config.email, { onNone: () => null, onSome: (email) => email.from });

		const migrate = Effect.gen(function* () {
			yield* sql`
				create table if not exists email_settings (
					id integer primary key default 1 check (id = 1),
					provider text not null,
					host text not null,
					port integer not null,
					tls text not null,
					from_email text not null,
					username text not null,
					password text not null,
					sender_name text not null default '',
					updated_by text,
					updated_at timestamptz not null default now()
				)`;
		});

		const findRow = SqlSchema.findOneOption({
			Request: Schema.Void,
			Result: SettingsRow,
			execute: () => sql`
				select e.provider, e.host, e.port, e.tls, e.from_email, e.username, e.password, e.sender_name,
					e.updated_at, coalesce(nullif(u.name, ''), u.email) as updated_by_name
				from email_settings e left join users u on u.id = e.updated_by
				where e.id = 1`,
		});

		const readRow = findRow(undefined).pipe(
			Effect.catchTags({
				SchemaError: Effect.die,
				// A script or a test on a database that has not run EmailSettings.migrate has no table: no SMTP is saved.
				SqlError: (error) => (pgCode(error) === "42P01" ? Effect.succeedNone : Effect.fail(error)),
			}),
		);

		const unsealSaved = (sealed: string) =>
			secrets.unseal(SEAL_CONTEXT, sealed).pipe(
				Effect.map(Option.some),
				Effect.catchTags({
					UnreadableSecret: (error) => Effect.as(Effect.logError("email: saved SMTP password can't be decrypted:", error.message), Option.none<string>()),
				}),
			);

		const loadSmtp = Effect.gen(function* () {
			const row = yield* readRow;
			if (Option.isNone(row)) return Option.none<SmtpConfig>();
			const password = yield* unsealSaved(row.value.password);
			return Option.map(password, (decrypted): SmtpConfig => ({
				provider: row.value.provider,
				host: row.value.host,
				port: row.value.port,
				tls: row.value.tls,
				fromEmail: row.value.from_email,
				username: row.value.username,
				password: decrypted,
				senderName: row.value.sender_name,
			}));
		});

		const smtp = Effect.gen(function* () {
			const now = yield* Clock.currentTimeMillis;
			const state = yield* Ref.get(cached);
			if (Option.isSome(state.entry) && now - state.entry.value.at < CACHE_MS) return state.entry.value.smtp;
			const loaded = yield* loadSmtp;
			const at = yield* Clock.currentTimeMillis;
			// Only write if no saveSmtp/removeSmtp invalidated the cache while loadSmtp was in flight.
			yield* Ref.update(cached, (current) => (current.version === state.version ? { version: current.version, entry: Option.some({ smtp: loaded, at }) } : current));
			return loaded;
		});

		const status = Effect.gen(function* () {
			const [row, defaultSenderName] = yield* Effect.all([readRow, branding.appName], { concurrency: "unbounded" });
			if (Option.isNone(row)) {
				return {
					source: cloudflareFrom ? "cloudflare" : "none",
					smtp: null,
					cloudflareFrom,
					defaultSenderName,
				} satisfies EmailStatus;
			}
			const readable = yield* secrets.unseal(SEAL_CONTEXT, row.value.password).pipe(Effect.as(true), Effect.catchTags({ UnreadableSecret: () => Effect.succeed(false) }));
			return {
				source: readable ? "smtp" : cloudflareFrom ? "cloudflare" : "none",
				smtp: {
					provider: row.value.provider,
					host: row.value.host,
					port: row.value.port,
					tls: row.value.tls,
					fromEmail: row.value.from_email,
					username: row.value.username,
					senderName: row.value.sender_name,
					hasPassword: true,
					passwordUnreadable: !readable,
					updatedAt: row.value.updated_at.toISOString(),
					updatedBy: row.value.updated_by_name,
				},
				cloudflareFrom,
				defaultSenderName,
			} satisfies EmailStatus;
		}).pipe(Effect.withSpan("EmailSettings.status"));

		const checkAndResolve = Effect.fnUntraced(function* (input: SaveSmtpInput) {
			const { provider } = input;
			const preset = provider === "custom" ? null : PROVIDER_SERVERS[provider];
			const host = preset ? preset.host : (input.host ?? "").trim().toLowerCase();
			if (!host || !HOST_FORMAT.test(host)) return yield* new InvalidEmailSettings({ problem: "host", provider });

			const port = preset ? preset.port : input.port;
			if (port === undefined || !Number.isInteger(port) || port < 1 || port > 65535) {
				return yield* new InvalidEmailSettings({ problem: "port", provider });
			}

			const tls: SmtpSecurity = preset ? preset.tls : (input.tls ?? "starttls");
			const fromEmail = input.fromEmail.trim().toLowerCase();
			if (!EMAIL_FORMAT.test(fromEmail)) return yield* new InvalidEmailSettings({ problem: "from-email", provider });

			const username = provider === "custom" ? input.username?.trim() || fromEmail : fromEmail;
			if (!username || /[\r\n]/.test(username)) return yield* new InvalidEmailSettings({ problem: "username", provider });

			const senderName = (input.senderName ?? "").replace(/[\r\n]+/g, " ").trim();

			const rawPassword = input.password ?? "";
			const entered = provider === "gmail" ? stripPasswordWhitespace(rawPassword) : rawPassword;
			if (entered) {
				return { provider, host, port, tls, fromEmail, username, password: entered, senderName } satisfies SmtpConfig;
			}

			const saved = yield* loadSmtp;
			if (
				Option.isSome(saved) &&
				saved.value.provider === provider &&
				saved.value.host === host &&
				saved.value.port === port &&
				saved.value.username.toLowerCase() === username.toLowerCase()
			) {
				return { provider, host, port, tls, fromEmail, username, password: saved.value.password, senderName } satisfies SmtpConfig;
			}

			return yield* new InvalidEmailSettings({ problem: "password", provider });
		});

		const withEndpoint = (cfg: SmtpConfig): SmtpConfig => (overrideEndpoint ? { ...cfg, ...overrideEndpoint } : cfg);

		const saveSmtp = Effect.fn("EmailSettings.saveSmtp")(function* (input: SaveSmtpInput, by: string) {
			const resolved = yield* checkAndResolve(input);
			yield* verifySmtp(withEndpoint(resolved)).pipe(
				Effect.catchTags({
					SmtpError: (error) =>
						Effect.fail(
							new InvalidEmailSettings({
								problem: error.reason === "unreachable" ? "unreachable" : "auth-failed",
								provider: resolved.provider,
							}),
						),
				}),
			);
			const sealed = yield* secrets.seal(SEAL_CONTEXT, resolved.password).pipe(Effect.catchTags({ UnreadableSecret: Effect.die }));
			yield* sql`
				insert into email_settings (id, provider, host, port, tls, from_email, username, password, sender_name, updated_by)
				values (1, ${resolved.provider}, ${resolved.host}, ${resolved.port}, ${resolved.tls}, ${resolved.fromEmail},
					${resolved.username}, ${sealed}, ${resolved.senderName}, ${by})
				on conflict (id) do update set provider = excluded.provider, host = excluded.host, port = excluded.port,
					tls = excluded.tls, from_email = excluded.from_email, username = excluded.username, password = excluded.password,
					sender_name = excluded.sender_name, updated_by = excluded.updated_by, updated_at = now()`;
			const at = yield* Clock.currentTimeMillis;
			yield* Ref.update(cached, (current) => ({ version: current.version + 1, entry: Option.some({ smtp: Option.some(resolved), at }) }));
			return yield* status;
		});

		const removeSmtp = Effect.gen(function* () {
			const rows = yield* sql<{ provider: EmailProvider; from_email: string }>`
				delete from email_settings where id = 1 returning provider, from_email`;
			const at = yield* Clock.currentTimeMillis;
			yield* Ref.update(cached, (current) => ({ version: current.version + 1, entry: Option.some({ smtp: Option.none(), at }) }));
			const removed = rows[0] ? Option.some({ provider: rows[0].provider, fromEmail: rows[0].from_email }) : Option.none();
			return { removed, status: yield* status };
		}).pipe(Effect.withSpan("EmailSettings.removeSmtp"));

		const resolveSmtp = Effect.fn("EmailSettings.resolveSmtp")(function* (input?: SaveSmtpInput) {
			if (input) return Option.some(yield* checkAndResolve(input));
			return yield* loadSmtp;
		});

		const send = (cfg: SmtpConfig, email: Email) => sendSmtp(withEndpoint(cfg), email);

		return EmailSettings.of({ migrate, status, smtp, saveSmtp, removeSmtp, resolveSmtp, sendSmtp: send });
	});

/** Production layer talking directly to the configured SMTP server (Outlook, Gmail or Custom). */
export const layer = Layer.effect(EmailSettings, make());

/** Layer overriding the SMTP host/port/tls for tests against a local fake SMTP server. */
export const layerWith = (server: SmtpEndpoint) => Layer.effect(EmailSettings, make(server));

/** Stand-in with no saved SMTP settings, for unit tests that run without Postgres. */
export const none = Layer.succeed(
	EmailSettings,
	EmailSettings.of({
		migrate: Effect.void,
		status: Effect.succeed({ source: "none", smtp: null, cloudflareFrom: null, defaultSenderName: DEFAULT_SENDER_NAME }),
		smtp: Effect.succeedNone,
		saveSmtp: () => Effect.die(new Error("EmailSettings.none does not save")),
		removeSmtp: Effect.die(new Error("EmailSettings.none does not remove")),
		resolveSmtp: () => Effect.succeedNone,
		sendSmtp: (cfg, email) => sendSmtp(cfg, email),
	}),
);

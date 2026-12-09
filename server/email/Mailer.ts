import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import { teamRoleName } from "../../shared/team-role.ts";
import * as Branding from "../branding/Branding.ts";
import * as PonderConfig from "../config.ts";
import * as EmailSettings from "./EmailSettings.ts";
import { DEFAULT_SENDER_NAME, type SmtpConfig } from "./smtp.ts";

/**
 * Email from Ponder: sign-in codes, schedules' runs, invites (to Ponder and to a team),
 * answers to requests for more credits, and the notice of an email change. Sent through
 * SMTP when an admin configured Outlook, Gmail or a custom SMTP server (/admin, Settings,
 * Email), or else with Cloudflare Email Service's REST API when set up via environment
 * variables; otherwise, as on a laptop, printed to the server log.
 *
 * All email templates default to "Ponder Chat", and automatically adopt the admin's
 * configured app name (Settings → Branding, cached in memory) when sent through Mailer.
 * For SMTP, the From header uses the configured Email sender name, falling back to the app name.
 *
 * CLOUDFLARE_API_URL points the calls at another server in place of Cloudflare's API,
 * such as the end-to-end tests' fake (e2e/fake/).
 */
export type Email = { to: string; subject: string; text: string; html: string };

/**
 * The mail server did not send the email: its status code, or none when it could not be reached
 * (the cause). Never includes raw replies that could name the address or credentials.
 */
export class EmailNotSent extends Schema.TaggedError<EmailNotSent>()("EmailNotSent", {
	status: Schema.optional(Schema.Number),
	cause: Schema.optional(Schema.Defect()),
}) {
	override get message() {
		return this.status === undefined ? "The email could not be sent." : `The email could not be sent (${this.status}).`;
	}
}

export class Mailer extends Context.Service<
	Mailer,
	{
		/** Sends the email, or prints it to the log when no sender is set up. */
		readonly send: (email: Email) => Effect.Effect<void, EmailNotSent>;
	}
>()("ponder/email/Mailer") {}

/** Keeps template builders for branded re-rendering when a custom sender name is set, without changing Email's JSON shape. */
const renderers = new WeakMap<Email, (senderName: string) => Email>();

function branded(build: (senderName: string) => Email, senderName = DEFAULT_SENDER_NAME): Email {
	const name = senderName.trim() || DEFAULT_SENDER_NAME;
	const email = build(name);
	if (name === DEFAULT_SENDER_NAME) renderers.set(email, build);
	return email;
}

/** Re-renders a template email with the configured sender name, leaving custom user text untouched. */
export function applySenderName(email: Email, senderName: string): Email {
	const name = senderName.trim() || DEFAULT_SENDER_NAME;
	if (name === DEFAULT_SENDER_NAME) return email;
	const render = renderers.get(email);
	return render ? render(name) : email;
}

const make = Effect.gen(function* () {
	const config = yield* PonderConfig.PonderConfig;
	const client = yield* HttpClient.HttpClient;
	const emailSettings = yield* EmailSettings.EmailSettings;
	const branding = yield* Branding.Branding;

	const send = Effect.fn("Mailer.send")(function* (email: Email) {
		const [smtp, appName] = yield* Effect.all(
			[
				emailSettings.smtp.pipe(
					Effect.catchTags({
						SqlError: (error) => Effect.as(Effect.logError("email: could not read SMTP settings:", error.message), Option.none<SmtpConfig>()),
					}),
				),
				branding.appName.pipe(
					Effect.catchTags({
						SqlError: (error) => Effect.as(Effect.logError("email: could not read app name:", error.message), Branding.DEFAULT_APP_NAME),
					}),
				),
			],
			{ concurrency: "unbounded" },
		);
		const rendered = applySenderName(email, appName);
		if (Option.isSome(smtp)) {
			const effectiveConfig: SmtpConfig = { ...smtp.value, senderName: smtp.value.senderName || appName };
			yield* emailSettings.sendSmtp(effectiveConfig, rendered).pipe(
				Effect.catchTags({
					SmtpError: (error) => Effect.fail(new EmailNotSent({ status: error.status, cause: error.cause })),
				}),
			);
			return;
		}
		if (Option.isNone(config.email)) {
			yield* Effect.log(`email (not sent, no sender set up) to ${rendered.to}: ${rendered.subject}\n${rendered.text}`);
			return;
		}
		const { from, accountId, token } = config.email.value;
		const request = HttpClientRequest.post(`${config.cloudflareApiUrl}/accounts/${accountId}/email/sending/send`).pipe(
			HttpClientRequest.setHeader("Authorization", `Bearer ${Redacted.value(token)}`),
			HttpClientRequest.bodyJsonUnsafe({ from, ...rendered }),
		);
		// The cause is fetch's own error: the client's names the address.
		const response = yield* client.execute(request).pipe(Effect.catchTags({ HttpClientError: (error) => Effect.fail(new EmailNotSent({ cause: error.reason.cause })) }));
		if (response.status < 200 || response.status >= 300) return yield* new EmailNotSent({ status: response.status });
	});

	return Mailer.of({ send });
});

export const layer = Layer.effect(Mailer, make);

/** A test email from /admin, Settings, Email, to check that sending works. */
export function testEmail(to: string, senderName = DEFAULT_SENDER_NAME): Email {
	return branded((app) => ({
		to,
		subject: `Test email from ${app}`,
		text: `This is a test email from ${app}. Email sending is working.`,
		html: `<p>This is a test email from ${escapeHtml(app)}.</p><p>Email sending is working.</p>`,
	}), senderName);
}

/**
 * The sign-in email: a 6-digit code, large so it is easy to read, and the link below it.
 * A code asked for on its own (auth.ts) comes without the link.
 */
export function signInEmail(to: string, code: string, url?: string, senderName = DEFAULT_SENDER_NAME): Email {
	return branded((app) => {
		const expiry = url ? "The code and the link expire in 15 minutes. Each works once." : "The code expires in 15 minutes and works once.";
		const ignore = "If you did not ask to sign in, ignore this email.";
		const linkText = url ? `\n\nOr open this link to sign in:\n\n${url}` : "";
		const linkHtml = url ? `<p>Or open this link to sign in:</p><p><a href="${url}">Sign in to ${escapeHtml(app)}</a></p>` : "";
		return {
			to,
			// The code in the subject, so it shows in the notification without opening the email.
			subject: `${code} is your OTP for ${app}.`,
			text: `Your code to sign in to ${app}:\n\n${code}\n\nType it on the sign-in page.${linkText}\n\n${expiry} ${ignore}`,
			html:
				`<p>Your code to sign in to ${escapeHtml(app)}:</p>` +
				`<p style="margin:16px 0;font-family:ui-monospace,Menlo,Consolas,monospace;font-size:32px;font-weight:600;letter-spacing:6px">${code}</p>` +
				`<p>Type it on the sign-in page.</p>${linkHtml}` +
				`<p style="color:#666">${expiry} ${ignore}</p>`,
		};
	}, senderName);
}

/** The team an email is about, and who invited or added the person, by name (teams/Teams.ts). */
export type TeamNotice = { team: string; by: string };

/**
 * An admin invited this email (/admin, People), or a team admin to their team. `url` is
 * Ponder's sign-in page. With `withMicrosoft`, sign-in by email is off and the person signs
 * in with Microsoft.
 */
export function inviteEmail(to: string, url: string, withMicrosoft = false, team?: TeamNotice, senderName = DEFAULT_SENDER_NAME): Email {
	return branded((app) => {
		const how = withMicrosoft ? `choose Sign in with Microsoft, and use your work account (${to}).` : `type this email address (${to}), and ${app} sends you a code to sign in.`;
		const howHtml = withMicrosoft ? `choose Sign in with Microsoft, and use your work account (${to}).` : `type this email address (${to}), and ${escapeHtml(app)} sends you a code to sign in.`;
		const note = withMicrosoft ? "You sign in as you do to Microsoft 365." : "You do not need a password.";
		const joins = team ? `${team.by} invited you to the team “${team.team}”. You join it when you first sign in.` : "";
		return {
			to,
			subject: `You are invited to ${app}`,
			text: `You are invited to ${app}.${joins ? `\n\n${joins}` : ""}\n\nOpen ${url}, ${how}\n\n${note}`,
			html:
				`<p>You are invited to ${escapeHtml(app)}.</p>` +
				(joins ? `<p>${escapeHtml(joins)}</p>` : "") +
				`<p>Open <a href="${url}">${url}</a>, ${howHtml}</p>` +
				`<p style="color:#666">${note}</p>`,
		};
	}, senderName);
}

/** A team admin or an org admin added a person who has an account to a team (teams/Teams.ts). */
export function addedToTeamEmail(to: string, url: string, { team, by, role }: TeamNotice & { role: string }, senderName = DEFAULT_SENDER_NAME): Email {
	return branded((app) => {
		const added = `You were added to ${team} as ${teamRoleName(role)} by ${by}.`;
		return {
			to,
			subject: `You were added to ${team}`,
			text: `${added}\n\nOpen ${app}: ${url}`,
			html: `<p>${escapeHtml(added)}</p><p><a href="${url}">Open ${escapeHtml(app)}</a></p>`,
		};
	}, senderName);
}

/** An admin answered the person's request for more credits. */
export function creditAnswerEmail(to: string, url: string, credits: number | null, senderName = DEFAULT_SENDER_NAME): Email {
	return branded((app) => {
		const answer = credits
			? `An admin gave you ${credits} more credits for today. They are added to today's limit.`
			: "An admin did not give you more credits today.";
		const refill = "Your credits refill at midnight UTC as usual.";
		return {
			to,
			subject: credits ? "You have more credits for today" : "About your request for more credits",
			text: `${answer} ${refill}\n\nOpen ${app}: ${url}`,
			html: `<p>${answer}</p><p>${refill}</p><p><a href="${url}">Open ${escapeHtml(app)}</a></p>`,
		};
	}, senderName);
}

/**
 * An admin changed the account's email (admin-auth-events.ts). Sent to the old address,
 * which no longer signs in, so the person can object if they did not expect it.
 */
export function emailChangedEmail(to: string, newEmail: string, admin: string, senderName = DEFAULT_SENDER_NAME): Email {
	return branded((app) => {
		const changed = `An admin, ${admin}, changed the email of your ${app} account from ${to} to ${newEmail}.`;
		const after = `You can no longer sign in with ${to}. Sign-in codes now go to ${newEmail}.`;
		const contact = "If you did not expect this, contact the admin.";
		return {
			to,
			subject: `The email of your ${app} account changed`,
			text: `${changed}\n\n${after}\n\n${contact}`,
			html: `<p>${escapeHtml(changed)}</p><p>${escapeHtml(after)}</p><p style="color:#666">${contact}</p>`,
		};
	}, senderName);
}

/**
 * What a schedule's email says about one of its runs (schedules/notify.ts): its title, how
 * it ended, when, and a link back into Ponder Chat. Never the prompt, a tool's input or
 * output, or the reply, except `reply`: the reply's text, which a finished run's email
 * carries only when the person asked for it (include_reply_email).
 */
export type ScheduleNotice = {
	title: string;
	status: "done" | "needs_approval" | "failed" | "paused";
	/** When the run ended, as the schedule's zone shows it. */
	at: string;
	/** The run's chat for done and needs_approval; the schedule's page in Settings otherwise. */
	url: string;
	/** Why it failed, or why Ponder paused it: Ponder's own words, never the chat's. */
	reason?: string;
	reply?: string;
};

const SCHEDULE_STATUS = { done: "Finished", needs_approval: "Waiting for approval", failed: "Failed", paused: "Paused" } as const;

/** A scheduled run finished, waits for an approval, failed, or paused its schedule. */
export function scheduleRunEmail(to: string, notice: ScheduleNotice, senderName = DEFAULT_SENDER_NAME): Email {
	return branded((app) => {
		const { title, status, at, url, reason, reply } = notice;
		const subject = {
			done: `“${title}” finished`,
			needs_approval: `“${title}” is waiting for your approval`,
			failed: `“${title}” failed`,
			paused: `“${title}” is paused`,
		}[status];
		const next = {
			done: ["Open the chat", `Open the chat in ${app}:`],
			needs_approval: ["Open the chat to approve", "It waits for you to approve a tool. Open the chat to approve it, and the run carries on:"],
			failed: ["Open the schedule", `Open the schedule in ${app}:`],
			paused: ["Open the schedule", `${app} paused it. Open the schedule to resume it:`],
		}[status];
		const facts: [string, string][] = [
			["Schedule", title],
			["Status", SCHEDULE_STATUS[status]],
			["When", at],
			...(reason ? [["Why", reason] satisfies [string, string]] : []),
		];
		const body = status === "done" && reply ? reply : undefined;
		return {
			to,
			subject,
			text:
				facts.map(([name, value]) => `${name}: ${value}`).join("\n") +
				(body ? `\n\nThe reply:\n\n${body}` : "") +
				`\n\n${next[1]}\n\n${url}`,
			html:
				`<p>${facts.map(([name, value]) => `<strong>${name}:</strong> ${escapeHtml(value)}`).join("<br>")}</p>` +
				(body ? `<p>The reply:</p><div style="white-space:pre-wrap;border-left:3px solid #ddd;padding-left:12px;margin:12px 0">${escapeHtml(body)}</div>` : "") +
				`<p><a href="${escapeHtml(url)}">${next[0]}</a></p>` +
				`<p style="color:#666">You get this email because of the schedule's notification setting. Change it in Settings, Schedules.</p>`,
		};
	}, senderName);
}

/** For text that a person can choose, such as an admin's name or sender name. */
function escapeHtml(text: string) {
	return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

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
import {
	type BadgeTone,
	emailAddress,
	emailAttachmentList,
	emailButton,
	emailFallbackLink,
	emailLabeledDivider,
	emailLink,
	emailMetaTable,
	emailOtpBox,
	emailParagraph,
	emailReplyBlock,
	emailSecurityNotice,
	emailStrong,
	escapeHtml,
	hostOf,
	renderEmail,
	renderSafeMarkdown,
} from "./layout.ts";
import { DEFAULT_SENDER_NAME, sanitizeAttachmentFilename, sanitizeMediaType, type SmtpConfig } from "./smtp.ts";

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
export type EmailAttachment = { filename: string; mediaType: string; content: Buffer };
export type Email = { to: string; subject: string; text: string; html: string; attachments?: ReadonlyArray<EmailAttachment> };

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
			const files = rendered.attachments?.length ? ` (${rendered.attachments.length} attachment${rendered.attachments.length === 1 ? "" : "s"})` : "";
			yield* Effect.log(`email (not sent, no sender set up) to ${rendered.to}: ${rendered.subject}${files}\n${rendered.text}`);
			return;
		}
		const { from, accountId, token } = config.email.value;
		const payload = {
			from,
			to: rendered.to,
			subject: rendered.subject,
			text: rendered.text,
			html: rendered.html,
			...(rendered.attachments?.length && {
				attachments: rendered.attachments.map((file) => ({
					content: file.content.toString("base64"),
					filename: sanitizeAttachmentFilename(file.filename),
					type: sanitizeMediaType(file.mediaType),
					disposition: "attachment" as const,
				})),
			}),
		};
		const request = HttpClientRequest.post(`${config.cloudflareApiUrl}/accounts/${accountId}/email/sending/send`).pipe(
			HttpClientRequest.setHeader("Authorization", `Bearer ${Redacted.value(token)}`),
			HttpClientRequest.bodyJsonUnsafe(payload),
		);
		// The cause is fetch's own error: the client's names the address.
		const response = yield* client.execute(request).pipe(Effect.catchTags({ HttpClientError: (error) => Effect.fail(new EmailNotSent({ cause: error.reason.cause })) }));
		if (response.status < 200 || response.status >= 300) return yield* new EmailNotSent({ status: response.status });
	});

	return Mailer.of({ send });
});

export const layer = Layer.effect(Mailer, make);

const creditPlural = new Intl.PluralRules("en");

function formatCredits(count: number): string {
	return `${count.toLocaleString("en")} ${creditPlural.select(count) === "one" ? "credit" : "credits"}`;
}

function teamRoleLabel(role: string): string {
	return role === "admin" ? "Team admin" : "Member";
}

function instanceFooter(app: string, url: string, prefix?: string): string {
	const host = hostOf(url);
	const parts = [prefix, app, host].filter((part): part is string => Boolean(part));
	return parts.join(" · ");
}

/** A test email from /admin, Settings, Email, to check that sending works. */
export function testEmail(to: string, senderName = DEFAULT_SENDER_NAME): Email {
	return branded((app) => {
		const subject = `Test email from ${app}`;
		return {
			to,
			subject,
			text: `This is a test email from ${app}. Email sending is working.`,
			html: renderEmail({
				appName: app,
				title: subject,
				preheader: `Email sending from ${app} is configured and working.`,
				badge: { label: "Test email", tone: "success" },
				heading: "Email sending is working",
				bodyHtml: emailParagraph(
					`This is a test email from ${emailStrong(app)}. Outbound email is configured and ready to send.`,
					{ marginBottom: 0 },
				),
				footerText: `Sent from ${app} · Admin Settings\u00A0→\u00A0Email`,
			}),
		};
	}, senderName);
}

/**
 * The sign-in email: a 6-digit code centered in an Espresso box as the primary visual focus,
 * with a subtle Espresso sign-in button below when a magic link is included. A code asked
 * for on its own (auth.ts) comes without the link.
 */
export function signInEmail(to: string, code: string, url?: string, senderName = DEFAULT_SENDER_NAME): Email {
	return branded((app) => {
		const subject = `${code} is your OTP for ${app}.`;
		const expiry = url ? "The code and the link expire in 15 minutes. Each works once." : "The code expires in 15 minutes and works once.";
		const security = "Do not share this code with anyone. Support will never ask you for it. If you did not ask to sign in, ignore this email.";
		const linkText = url ? `\n\nOr open this link to sign in:\n\n${url}` : "";
		const otpCaption = url ? "Code and link expire in 15 minutes · Works\u00A0once" : "Expires in 15 minutes · Works\u00A0once";
		const actionHtml = url
			? emailLabeledDivider("or") +
				emailButton("Sign in with a link", url, { align: "center", variant: "subtle", padTop: 14 })
			: "";
		return {
			to,
			// The code in the subject, so it shows in the notification without opening the email.
			subject,
			text: `Your code to sign in to ${app}:\n\n${code}\n\nEnter this code on the sign-in page.${linkText}\n\n${expiry} ${security}`,
			html: renderEmail({
				appName: app,
				title: subject,
				preheader: `Your sign-in code is ${code}. Expires in 15 minutes.`,
				heading: `Sign in to ${app}`,
				centered: true,
				bodyHtml:
					emailParagraph("Enter this code on the sign-in page.", { align: "center", marginBottom: 0 }) +
					emailOtpBox(code, otpCaption) +
					actionHtml,
				footerText: security,
			}),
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
		const subject = `You are invited to ${app}`;
		const howText = withMicrosoft
			? `Choose Sign in with Microsoft, and use your work account (${to}). You sign in as you do to Microsoft 365.`
			: `Enter ${to} on the sign-in page, and ${app} sends you a code to sign in. You do not need a password.`;
		const joins = team ? `${team.by} invited you to the team “${team.team}”. You join it when you first sign in.` : "";
		const introHtml = team
			? emailParagraph(`${emailStrong(team.by)} invited you to the team ${emailStrong(team.team)} on ${emailStrong(app)}. You join it when you first sign in.`)
			: "";
		const howBodyHtml = withMicrosoft
			? emailParagraph(
					`Choose ${emailStrong("Sign in with Microsoft")}, and use your work account (${emailAddress(to, { strong: true })}). You sign in as you do to Microsoft 365.`,
					{ marginBottom: 2 },
				)
			: emailParagraph(
					`Enter ${emailAddress(to, { strong: true })} on the sign-in page, and ${escapeHtml(app)} sends you a code to sign in. You do not need a password.`,
					{ marginBottom: 2 },
				);
		const host = hostOf(url);
		const footerHtml = `Sent to ${emailAddress(to)} because an admin invited you · ${escapeHtml(app)}${host ? ` · ${escapeHtml(host)}` : ""}`;
		return {
			to,
			subject,
			text: `You are invited to ${app}.${joins ? `\n\n${joins}` : ""}\n\nOpen ${url}.\n\n${howText}`,
			html: renderEmail({
				appName: app,
				title: subject,
				preheader: team ? `${team.by} invited you to ${team.team} on ${app}.` : `You are invited to ${app}.`,
				badge: team ? { label: "Team invite", tone: "neutral" } : undefined,
				heading: team ? `Join ${team.team} on ${app}` : `You are invited to ${app}`,
				bodyHtml:
					introHtml +
					howBodyHtml +
					emailButton(team ? `Join ${team.team}` : `Sign in to ${app}`, url, { padTop: 18 }) +
					emailFallbackLink(url),
				footerHtml,
			}),
		};
	}, senderName);
}

/** A team admin or an org admin added a person who has an account to a team (teams/Teams.ts). */
export function addedToTeamEmail(to: string, url: string, { team, by, role }: TeamNotice & { role: string }, senderName = DEFAULT_SENDER_NAME): Email {
	return branded((app) => {
		const added = `You were added to ${team} as ${teamRoleName(role)} by ${by}.`;
		const subject = `You were added to ${team}`;
		return {
			to,
			subject,
			text: `${added}\n\nOpen ${app}: ${url}`,
			html: renderEmail({
				appName: app,
				title: subject,
				preheader: `${by} added you to ${team} as ${teamRoleName(role)}.`,
				heading: `You were added to ${team}`,
				bodyHtml:
					emailParagraph(`You now have access to this team on ${escapeHtml(app)}.`) +
					emailMetaTable(
						[
							{ label: "Team", value: team },
							{ label: "Role", value: teamRoleLabel(role) },
							{ label: "Added by", value: by },
						],
						{ padBottom: 4 },
					) +
					emailButton(`Open ${app}`, url, { padTop: 18 }) +
					emailFallbackLink(url),
				footerText: instanceFooter(app, url, "Team membership update"),
			}),
		};
	}, senderName);
}

/** An admin answered the person's request for more credits. */
export function creditAnswerEmail(to: string, url: string, credits: number | null, senderName = DEFAULT_SENDER_NAME): Email {
	return branded((app) => {
		const formatted = credits ? formatCredits(credits) : "";
		const answer = credits
			? `An admin added ${formatted} to your limit for today.`
			: "An admin did not add extra credits to your account today.";
		const refill = "Your credits refill at midnight UTC as usual.";
		const subject = credits ? "You have more credits for today" : "About your request for more credits";
		return {
			to,
			subject,
			text: `${answer} ${refill}\n\nOpen ${app}: ${url}`,
			html: renderEmail({
				appName: app,
				title: subject,
				preheader: credits ? `An admin added ${formatted} to your limit for today.` : "An admin responded to your request for more credits.",
				badge: credits ? { label: "Approved", tone: "success" } : { label: "Not approved", tone: "neutral" },
				heading: credits ? "Extra credits added for today" : "About your request for more credits",
				bodyHtml:
					emailParagraph(
						credits
							? `An admin added ${emailStrong(formatted)} to your limit for today.`
							: "An admin did not add extra credits to your account today.",
					) +
					emailParagraph(escapeHtml(refill), { tone: "secondary", marginBottom: 2 }) +
					emailButton(`Open ${app}`, url, { padTop: 18 }) +
					emailFallbackLink(url),
				footerText: instanceFooter(app, url, "Credit request update"),
			}),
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
		const recoveryText = `Did not expect this change? Contact ${admin} or your organisation administrator right away.`;
		const subject = `The email of your ${app} account changed`;
		const adminAction = admin.includes("@")
			? `Contact ${emailLink(admin, `mailto:${admin}`, { inheritColor: true })} or your organisation administrator right away.`
			: `Contact ${emailStrong(admin)} or your organisation administrator right away.`;
		return {
			to,
			subject,
			text: `${changed}\n\n${after}\n\n${recoveryText}`,
			html: renderEmail({
				appName: app,
				title: subject,
				preheader: `${admin} changed your ${app} account email to ${newEmail}.`,
				badge: { label: "Security notice", tone: "warning" },
				heading: "Your account email changed",
				bodyHtml:
					emailParagraph(`${emailStrong(admin)}, an admin, changed the email address of your ${escapeHtml(app)} account.`) +
					emailMetaTable([
						{ label: "Previous email", value: to, noAutoLink: true },
						{ label: "New email", value: newEmail, noAutoLink: true },
					]) +
					emailParagraph("You can no longer sign in with the previous email. Sign-in codes now go to the new address.", { marginBottom: 0 }) +
					emailSecurityNotice("Did not expect this change?", adminAction),
				footerText: `Security notice from ${app}`,
			}),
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
const SCHEDULE_BADGE_TONE: Record<ScheduleNotice["status"], BadgeTone> = {
	done: "success",
	needs_approval: "warning",
	failed: "danger",
	paused: "neutral",
};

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
		const lead = {
			done: "",
			needs_approval: emailParagraph("This run waits for you to approve a tool call."),
			failed: "",
			paused: emailParagraph(`${escapeHtml(app)} paused this schedule. Open it to review and resume.`),
		}[status];
		const body = status === "done" && reply ? reply : undefined;
		const detailsHtml = reason
			? emailMetaTable(
					[
						{ label: "When", value: at },
						{ label: "Why", value: reason, tone: status === "failed" ? "danger" : "default" },
					],
					{ padBottom: body ? 14 : 4 },
				)
			: emailParagraph(`Ran ${escapeHtml(at)}`, { tone: "muted", marginBottom: body ? 14 : 4 });
		return {
			to,
			subject,
			text:
				facts.map(([name, value]) => `${name}: ${value}`).join("\n") +
				(body ? `\n\nThe reply:\n\n${body}` : "") +
				`\n\n${next[1]}\n\n${url}`,
			html: renderEmail({
				appName: app,
				title: subject,
				preheader: `${SCHEDULE_STATUS[status]} · ${title} (${at})`,
				badge: { label: SCHEDULE_STATUS[status], tone: SCHEDULE_BADGE_TONE[status] },
				heading: title,
				bodyHtml:
					lead +
					detailsHtml +
					(body ? emailReplyBlock("Reply", body) : "") +
					emailButton(next[0], url, { padTop: 18 }) +
					emailFallbackLink(url),
				footerText: instanceFooter(app, url, "Sent because of this schedule's notification setting. Change it in Settings\u00A0→\u00A0Schedules"),
			}),
		};
	}, senderName);
}

function formatAttachmentSize(bytes: number): string {
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
	return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export type ChatEmailInput = {
	subject: string;
	body: string;
	url: string;
	attachments?: ReadonlyArray<EmailAttachment>;
};

const CHAT_EMAIL_MARKDOWN_LIMITS = { maxCodePoints: 16_000, maxLines: 200, maxHtmlBytes: 48_000 } as const;

/** An email a person approved sending to themselves from a chat (email/tool-steps.ts). */
export function chatEmail(to: string, input: ChatEmailInput, senderName = DEFAULT_SENDER_NAME): Email {
	const subject = input.subject.replace(/[\r\n]+/g, " ").trim();
	const body = input.body.trim();
	const attachments = input.attachments ?? [];
	return branded((app) => {
		const { html: renderedBody, truncated } = renderSafeMarkdown(body, CHAT_EMAIL_MARKDOWN_LIMITS);
		const attachmentSummary = attachments.map((file) => ({
			filename: sanitizeAttachmentFilename(file.filename),
			sizeLabel: formatAttachmentSize(file.content.length),
		}));
		const preheaderText = body.replace(/\s+/g, " ").slice(0, 140);
		const preheader = attachmentSummary.length
			? `${attachmentSummary.length} attachment${attachmentSummary.length === 1 ? "" : "s"}${preheaderText ? ` · ${preheaderText}` : ""}`
			: preheaderText || `Sent from ${app}`;
		const truncatedNote = truncated ? emailParagraph("Preview shortened. Open the chat to read the full message.", { tone: "muted", marginBottom: 4 }) : "";
		const filesText = attachmentSummary.length ? `\n\nAttachments:\n${attachmentSummary.map((file) => `- ${file.filename} (${file.sizeLabel})`).join("\n")}` : "";
		return {
			to,
			subject,
			text: `${body}${filesText}\n\nOpen the chat in ${app}:\n\n${input.url}`,
			html: renderEmail({
				appName: app,
				title: subject,
				preheader,
				heading: subject,
				bodyHtml: renderedBody + truncatedNote + emailAttachmentList(attachmentSummary) + emailButton("Open chat", input.url, { padTop: 18 }) + emailFallbackLink(input.url),
				footerText: instanceFooter(app, input.url, "Sent from chat"),
			}),
			...(attachments.length > 0 && { attachments }),
		};
	}, senderName);
}

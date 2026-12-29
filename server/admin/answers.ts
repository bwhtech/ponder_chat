import { z } from "zod";
import { SIGN_UPS } from "../auth/microsoft.ts";
import { EMAIL_PROVIDERS, SMTP_SECURITIES } from "../email/smtp.ts";

/**
 * What the admin API answers with, for the routes made with defineHandler (hono/handler) in
 * routes.ts. Each schema lists the fields that may leave the server: a field the service
 * returns that is not here is dropped from the answer, so a secret added to a service's
 * answer, such as the SMTP password, does not reach the page. The typed client
 * (web/admin/api.ts) reads its types from these.
 *
 * An answer that does not fit is a 500, logged with its issues (onError in app.ts).
 */

/** Sign-in by email (AdminActions.EmailSignIn). */
const emailSignIn = z.object({ enabled: z.boolean(), signedInWithMicrosoft: z.boolean() });

/** Sign-in with Microsoft (auth/microsoft.ts MicrosoftStatus): whether a client secret is saved, never the secret. */
const microsoftStatus = z.object({
	enabled: z.boolean(),
	tenantId: z.string(),
	clientId: z.string(),
	signUps: z.enum(SIGN_UPS),
	allowedDomains: z.array(z.string()).readonly(),
	hasSecret: z.boolean(),
	secretUnreadable: z.boolean(),
	updatedAt: z.string().nullable(),
});

/** GET /sign-in. */
export const signInSettings = z.object({ email: emailSignIn, microsoft: microsoftStatus, redirectUris: z.array(z.string()) });

/** PUT /sign-in/microsoft: the settings after the save. */
export const savedMicrosoftSignIn = z.object({ microsoft: microsoftStatus, email: emailSignIn });

/** Outgoing email (email/EmailSettings.ts EmailStatus): whether a password is saved, never the password. */
export const emailStatus = z.object({
	source: z.enum(["smtp", "cloudflare", "none"]),
	smtp: z
		.object({
			provider: z.enum(EMAIL_PROVIDERS),
			host: z.string(),
			port: z.number(),
			tls: z.enum(SMTP_SECURITIES),
			fromEmail: z.string(),
			username: z.string(),
			senderName: z.string(),
			hasPassword: z.boolean(),
			passwordUnreadable: z.boolean(),
			updatedAt: z.string().nullable(),
			updatedBy: z.string().nullable(),
		})
		.nullable(),
	cloudflareFrom: z.string().nullable(),
	defaultSenderName: z.string(),
	chatEmailEnabled: z.boolean(),
});

import { renderSafeMarkdown } from "./markdown.ts";
import { ESPRESSO, escapeHtml, safeHref } from "./tokens.ts";

export { renderSafeMarkdown, type MarkdownLimits } from "./markdown.ts";
export { ESPRESSO, escapeHtml, safeHref } from "./tokens.ts";

/**
 * Standard base email layout and reusable HTML components styled with Frappe's Espresso
 * design tokens (frappe-ui/tailwind/tokens).
 *
 * Email-safe token adaptations (intentional):
 * - Color: email clients do not support `oklch()` or external stylesheets reliably, so every
 *   Espresso semantic token is resolved to its sRGB hex equivalent and applied inline on
 *   table-based structure. Dark-mode Espresso tokens are layered via `@media (prefers-color-scheme: dark)`
 *   (Apple Mail, iOS Mail, macOS Mail, modern webmail) and a dedicated `<style>` block with
 *   `[data-ogsc]`/`[data-ogsb]` selectors (Outlook.com and Outlook mobile apps).
 * - Typography: Inter with system sans fallbacks (`Segoe UI`, `Arial` for classic Outlook via
 *   MSO conditional CSS), tabular-nums sans for OTP digits (matching web/SignIn.vue and avoiding
 *   Courier fallbacks on Linux/Android), and explicit pixel line-heights for predictable Word spacing.
 * - Brand mark: CSS-only Espresso monogram square plus `appName` rather than a hosted
 *   `/api/brand/logo/*` image, because Ponder runs on private intranets where external mail
 *   proxies cannot fetch images and uploaded SVG logos are stripped by Gmail and Outlook.
 */

export type BadgeTone = "success" | "warning" | "danger" | "neutral";
export type ButtonVariant = "solid" | "subtle";

export type LayoutOptions = {
	/** Brand/organisation name shown in the header and footer (plain text; escaped here). */
	appName: string;
	/** Document <title> and email landmark label, usually the email subject (plain text). */
	title: string;
	/** Hidden inbox preview text shown beside the subject in mail clients. */
	preheader: string;
	/** Optional Espresso status badge shown above the heading. */
	badge?: { label: string; tone: BadgeTone };
	/** Main card heading (plain text; escaped here). */
	heading: string;
	/** Inner HTML content built from the helper blocks below. */
	bodyHtml: string;
	/** Quiet footer note below the card (plain text; escaped here, or pre-formatted safe HTML via footerHtml). */
	footerText?: string;
	/** Pre-escaped footer HTML (used when suppressing auto-linked email addresses inside the footer). */
	footerHtml?: string;
	/** Center-align header and heading (used for focused single-purpose cards like OTP). */
	centered?: boolean;
};

/** Extracts a clean hostname for footer attribution (e.g. `chat.example.com`), or empty when invalid. */
export function hostOf(url: string): string {
	try {
		return new URL(url).host;
	} catch {
		return "";
	}
}

/** First visible letter/digit for the CSS-only brand monogram square. */
function brandInitial(appName: string): string {
	const match = /[\p{L}\p{N}]/u.exec(appName);
	return (match ? match[0] : "P").toUpperCase();
}

function darkRules(selectorPrefix: string): string {
	const D = ESPRESSO.dark;
	const p = selectorPrefix ? `${selectorPrefix} ` : "";
	const bgTarget = selectorPrefix ? `${p}.e-bg` : `body, .e-bg`;
	return [
		`${bgTarget} { background-color: ${D.surfaceBase} !important; color: ${D.inkGray8} !important; }`,
		`${p}.e-card { background-color: ${D.surfaceGray1} !important; border-color: ${D.outlineGray2} !important; }`,
		`${p}.e-inset { background-color: ${D.surfaceGray2} !important; border-color: ${D.outlineGray2} !important; }`,
		`${p}.e-notice { background-color: ${D.surfaceAmber2} !important; border-color: ${D.outlineAmber3} !important; }`,
		`${p}.e-notice-text { color: ${D.inkAmber8} !important; }`,
		`${p}.e-brand-mark { background-color: ${D.surfaceGray10} !important; color: ${D.inkBase} !important; }`,
		`${p}.e-brand-name, ${p}.e-heading, ${p}.e-strong, ${p}.e-otp-code { color: ${D.inkGray9} !important; }`,
		`${p}.e-text { color: ${D.inkGray8} !important; }`,
		`${p}.e-secondary { color: ${D.inkGray7} !important; }`,
		`${p}.e-muted { color: ${D.inkGray6} !important; }`,
		`${p}.e-danger-text { color: ${D.inkRed8} !important; }`,
		`${p}.e-divider, ${p}.e-row-border { border-color: ${D.outlineGray2} !important; }`,
		`${p}.e-btn-solid-td { background-color: ${D.surfaceGray10} !important; }`,
		`${p}.e-btn-solid-a { background-color: ${D.surfaceGray10} !important; border-color: ${D.surfaceGray10} !important; color: ${D.inkBase} !important; }`,
		`${p}.e-btn-subtle-td { background-color: ${D.surfaceGray2} !important; }`,
		`${p}.e-btn-subtle-a { background-color: ${D.surfaceGray2} !important; border-color: ${D.outlineGray2} !important; color: ${D.inkGray9} !important; }`,
		`${p}.e-link { color: ${D.inkBlue7} !important; }`,
		`${p}.e-code { background-color: ${D.surfaceGray1} !important; border-color: ${D.outlineGray2} !important; color: ${D.inkGray9} !important; }`,
		`${p}.e-badge-success { background-color: ${D.surfaceGreen2} !important; border-color: ${D.outlineGreen3} !important; color: ${D.inkGreen8} !important; }`,
		`${p}.e-badge-warning { background-color: ${D.surfaceAmber2} !important; border-color: ${D.outlineAmber3} !important; color: ${D.inkAmber8} !important; }`,
		`${p}.e-badge-danger { background-color: ${D.surfaceRed2} !important; border-color: ${D.outlineRed3} !important; color: ${D.inkRed8} !important; }`,
		`${p}.e-badge-neutral { background-color: ${D.surfaceGray2} !important; border-color: ${D.outlineGray2} !important; color: ${D.inkGray7} !important; }`,
	].join("\n  ");
}

function renderBrandRow(appName: string, align: "left" | "center"): string {
	const L = ESPRESSO.light;
	const R = ESPRESSO.radius;
	const F = ESPRESSO.font;
	const tableAttrs = align === "center" ? `align="center" style="margin:0 auto;border-collapse:separate;border-spacing:0"` : `style="border-collapse:separate;border-spacing:0"`;
	return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" ${tableAttrs}><tr>
<td class="e-brand-mark" align="center" valign="middle" width="24" height="24" style="width:24px;height:24px;background-color:${L.surfaceGray10};color:${L.inkBase};border-radius:${R.sm};font-family:${F.sans};font-size:13px;font-weight:600;line-height:24px;text-align:center">${escapeHtml(brandInitial(appName))}</td>
<td width="9" style="width:9px;font-size:0;line-height:0">&nbsp;</td>
<td class="e-brand-name" valign="middle" style="font-family:${F.sans};font-size:14px;font-weight:600;line-height:20px;letter-spacing:-0.01em;color:${L.inkGray9};word-break:break-word;overflow-wrap:anywhere">${escapeHtml(appName)}</td>
</tr></table>`;
}

/** Renders the shared Espresso base email document. */
export function renderEmail(options: LayoutOptions): string {
	const { appName, title, preheader, badge, heading, bodyHtml, footerText, footerHtml, centered = false } = options;
	const L = ESPRESSO.light;
	const R = ESPRESSO.radius;
	const F = ESPRESSO.font;
	const align = centered ? "center" : "left";

	// Trailing invisible characters keep inbox previews from pulling card or footer copy into the snippet.
	const preheaderPad = "&nbsp;&zwnj;".repeat(48);

	const mainStyles = `
:root { color-scheme: light dark; supported-color-schemes: light dark; }
body { margin: 0; padding: 0; -webkit-text-size-adjust: 100%; -ms-text-size-adjust: 100%; }
table, td { mso-table-lspace: 0pt; mso-table-rspace: 0pt; }
a[x-apple-data-detectors] { color: inherit !important; text-decoration: none !important; font-size: inherit !important; font-family: inherit !important; font-weight: inherit !important; line-height: inherit !important; }
.e-no-link a, u + .e-body .e-no-link a { color: inherit !important; text-decoration: none !important; font-weight: inherit !important; }
@media only screen and (max-width: 600px) {
  .e-outer { padding: 20px 12px !important; }
  .e-card-pad { padding: 24px 20px !important; }
  .e-text, .e-secondary { font-size: 15px !important; line-height: 24px !important; }
  .e-reply-heading { font-size: 16px !important; line-height: 23px !important; }
  .e-otp-code { font-size: 30px !important; line-height: 36px !important; letter-spacing: 0.14em !important; padding-left: 0.14em !important; }
  .e-btn-wrap, .e-btn-td { width: 100% !important; }
  .e-btn-a { display: block !important; width: 100% !important; box-sizing: border-box !important; text-align: center !important; }
  .e-meta-label, .e-meta-value { display: block !important; width: 100% !important; box-sizing: border-box !important; }
  .e-meta-label { padding: 10px 14px 2px 14px !important; }
  .e-meta-value { padding: 0 14px 10px 14px !important; border-top: 0 !important; }
}
@media (prefers-color-scheme: dark) {
  ${darkRules("")}
}`.trim();

	// Isolated block so a client rejecting attribute selectors cannot discard the mobile or prefers-color-scheme rules above.
	const outlookDarkStyles = `${darkRules("[data-ogsc]")}\n${darkRules("[data-ogsb]")}`;

	const badgeHtml = badge ? `<div style="margin:0 0 12px 0;text-align:${align}">${emailBadge(badge.label, badge.tone)}</div>` : "";
	const renderedFooter = footerHtml ?? escapeHtml(footerText ?? "");

	return `<!doctype html>
<html lang="en" dir="ltr" xmlns="http://www.w3.org/1999/xhtml" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1.0">
<meta name="x-apple-disable-message-reformatting">
<meta name="color-scheme" content="light dark">
<meta name="supported-color-schemes" content="light dark">
<title>${escapeHtml(title)}</title>
<!--[if mso]>
<noscript><xml><o:OfficeDocumentSettings><o:PixelsPerInch>96</o:PixelsPerInch></o:OfficeDocumentSettings></xml></noscript>
<style>body,table,td,p,a,h1,h3,div,span,ul,ol,li,strong,em{font-family:'Segoe UI',Arial,sans-serif !important;}pre,code{font-family:Consolas,'Courier New',monospace !important;}</style>
<![endif]-->
<style>${mainStyles}</style>
<style>${outlookDarkStyles}</style>
</head>
<body class="e-bg e-body" style="margin:0;padding:0;background-color:${L.surfaceGray1};color:${L.inkGray8};font-family:${F.sans}">
<div role="article" aria-roledescription="email" aria-label="${escapeHtml(title)}" lang="en" dir="ltr">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all;font-size:1px;line-height:1px;color:${L.surfaceGray1}">${escapeHtml(preheader)}${preheaderPad}</div>
<table role="presentation" class="e-bg" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${L.surfaceGray1}" style="width:100%;background-color:${L.surfaceGray1};border-collapse:collapse">
<tr>
<td class="e-outer" align="center" style="padding:36px 16px">
<!--[if mso]><table role="presentation" width="520" align="center" cellpadding="0" cellspacing="0" border="0"><tr><td><![endif]-->
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:520px;width:100%;margin:0 auto;border-collapse:separate;border-spacing:0">
<tr>
<td style="padding:0 4px 16px 4px;text-align:${align}">${renderBrandRow(appName, align)}</td>
</tr>
<tr>
<td class="e-card e-card-pad" bgcolor="${L.surfaceBase}" style="background-color:${L.surfaceBase};border:1px solid ${L.outlineGray2};border-radius:${R.card};padding:32px;text-align:${align}">
${badgeHtml}<h1 class="e-heading" style="margin:0 0 12px 0;font-family:${F.sans};font-size:20px;font-weight:600;line-height:27px;letter-spacing:-0.015em;color:${L.inkGray9};text-align:${align};word-break:break-word;overflow-wrap:anywhere">${escapeHtml(heading)}</h1>
${bodyHtml}
</td>
</tr>
<tr>
<td class="e-muted" style="padding:18px 8px 0 8px;font-family:${F.sans};font-size:13px;line-height:20px;color:${L.inkGray6};text-align:center;word-break:break-word;overflow-wrap:anywhere">${renderedFooter}</td>
</tr>
</table>
<!--[if mso]></td></tr></table><![endif]-->
</td>
</tr>
</table>
</div>
</body>
</html>`;
}

/**
 * Standard body paragraph using symmetric Espresso ink tones:
 * - default (`primary`): `ink-gray-8` in both light and dark
 * - `secondary`: `ink-gray-7` in both light and dark
 * - `muted`: `ink-gray-6` in both light and dark
 */
export function emailParagraph(htmlContent: string, options?: { tone?: "primary" | "secondary" | "muted"; align?: "left" | "center"; marginBottom?: number }): string {
	const L = ESPRESSO.light;
	const F = ESPRESSO.font;
	const tone = options?.tone ?? "primary";
	const cls = tone === "muted" ? "e-muted" : tone === "secondary" ? "e-secondary" : "e-text";
	const color = tone === "muted" ? L.inkGray6 : tone === "secondary" ? L.inkGray7 : L.inkGray8;
	const fontSize = tone === "muted" ? "13px" : "14px";
	const lineHeight = tone === "muted" ? "20px" : "22px";
	const align = options?.align ?? "left";
	const mb = options?.marginBottom ?? 14;
	return `<p class="${cls}" style="margin:0 0 ${mb}px 0;font-family:${F.sans};font-size:${fontSize};line-height:${lineHeight};color:${color};text-align:${align};word-break:break-word;overflow-wrap:anywhere">${htmlContent}</p>`;
}

/** Emphasized inline span using Espresso ink-gray-9. */
export function emailStrong(text: string): string {
	return `<strong class="e-strong" style="font-weight:600;color:${ESPRESSO.light.inkGray9}">${escapeHtml(text)}</strong>`;
}

/** Plain email address wrapped so Gmail/Apple Mail do not turn non-actionable addresses into blue links. */
export function emailAddress(address: string, options?: { strong?: boolean }): string {
	const inner = options?.strong ? emailStrong(address) : escapeHtml(address);
	return `<span class="e-no-link" style="color:inherit;text-decoration:none">${inner}</span>`;
}

/** Inline anchor styled with Espresso ink-blue-7 (or inherited high-contrast ink inside tinted notices). */
export function emailLink(label: string, href: string, options?: { inheritColor?: boolean }): string {
	const style = options?.inheritColor ? "color:inherit;font-weight:600;text-decoration:underline" : `color:${ESPRESSO.light.inkBlue7};text-decoration:underline`;
	const cls = options?.inheritColor ? "e-notice-text" : "e-link";
	return `<a class="${cls}" href="${safeHref(href)}" target="_blank" rel="noopener noreferrer" style="${style}">${escapeHtml(label)}</a>`;
}

/** Espresso status pill badge (`surface-<color>-2` + `ink-<color>-8` + `outline-<color>-3`). */
export function emailBadge(label: string, tone: BadgeTone): string {
	const L = ESPRESSO.light;
	const palette: Record<BadgeTone, { bg: string; border: string; ink: string }> = {
		success: { bg: L.surfaceGreen2, border: L.outlineGreen3, ink: L.inkGreen8 },
		warning: { bg: L.surfaceAmber2, border: L.outlineAmber3, ink: L.inkAmber8 },
		danger: { bg: L.surfaceRed2, border: L.outlineRed3, ink: L.inkRed8 },
		neutral: { bg: L.surfaceGray2, border: L.outlineGray2, ink: L.inkGray7 },
	};
	const c = palette[tone];
	return `<span class="e-badge-${tone}" style="display:inline-block;padding:3px 10px;border-radius:${ESPRESSO.radius.pill};background-color:${c.bg};border:1px solid ${c.border};font-family:${ESPRESSO.font.sans};font-size:12px;font-weight:500;line-height:16px;color:${c.ink}">${escapeHtml(label)}</span>`;
}

/**
 * Centered Espresso OTP box: quiet inset surface (`surface-gray-1`), crisp `outline-gray-2`
 * border, `rounded-5` corners, tabular-nums Espresso sans digits (matching SignIn.vue and
 * avoiding Courier/MSO font mismatches), clean `user-select: all` copyability, and a concise
 * single expiry caption. No hidden screen-reader text is injected because Gmail strips
 * `position`/`clip` and would visibly duplicate the code.
 */
export function emailOtpBox(code: string, caption: string): string {
	const L = ESPRESSO.light;
	const F = ESPRESSO.font;
	const R = ESPRESSO.radius;
	return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;border-collapse:collapse">
<tr>
<td style="padding:18px 0 4px 0">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;border-collapse:separate;border-spacing:0">
<tr>
<td class="e-inset" align="center" bgcolor="${L.surfaceGray1}" style="background-color:${L.surfaceGray1};border:1px solid ${L.outlineGray2};border-radius:${R.inset};padding:26px 20px 22px 20px;text-align:center">
<div class="e-otp-code" style="margin:0;font-family:${F.sans};font-size:36px;font-weight:600;line-height:42px;letter-spacing:0.18em;padding-left:0.18em;font-variant-numeric:tabular-nums;color:${L.inkGray9};user-select:all;-webkit-user-select:all">${escapeHtml(code)}</div>
<div class="e-muted" style="margin:12px 0 0 0;font-family:${F.sans};font-size:13px;line-height:19px;color:${L.inkGray6}">${escapeHtml(caption)}</div>
</td>
</tr>
</table>
</td>
</tr>
</table>`;
}

/**
 * Outlook-safe Espresso button supporting `solid` (primary `surface-gray-10`) and `subtle`
 * (secondary `surface-gray-2` + `outline-gray-2`, used where another element like the OTP box
 * is the primary focus). Padding is 12px vertical to align with Outlook's 18pt/9pt MSO raise.
 */
export function emailButton(label: string, href: string, options?: { align?: "left" | "center"; variant?: ButtonVariant; padTop?: number; padBottom?: number }): string {
	const L = ESPRESSO.light;
	const F = ESPRESSO.font;
	const R = ESPRESSO.radius;
	const align = options?.align ?? "left";
	const variant = options?.variant ?? "solid";
	const pt = options?.padTop ?? 18;
	const pb = options?.padBottom ?? 0;
	const bg = variant === "solid" ? L.surfaceGray10 : L.surfaceGray2;
	const border = variant === "solid" ? L.surfaceGray10 : L.outlineGray2;
	const ink = variant === "solid" ? L.inkBase : L.inkGray8;
	const tdCls = variant === "solid" ? "e-btn-td e-btn-solid-td" : "e-btn-td e-btn-subtle-td";
	const aCls = variant === "solid" ? "e-btn-a e-btn-solid-a" : "e-btn-a e-btn-subtle-a";
	const linkHref = safeHref(href);
	const safeLabel = escapeHtml(label);
	return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;border-collapse:collapse">
<tr>
<td align="${align}" style="padding:${pt}px 0 ${pb}px 0">
<table role="presentation" class="e-btn-wrap" cellpadding="0" cellspacing="0" border="0" style="border-collapse:separate;border-spacing:0">
<tr>
<td class="${tdCls}" align="center" bgcolor="${bg}" style="background-color:${bg};border-radius:${R.control}">
<a class="${aCls}" href="${linkHref}" target="_blank" rel="noopener noreferrer" style="display:inline-block;padding:12px 22px;font-family:${F.sans};font-size:14px;font-weight:500;line-height:20px;color:${ink};background-color:${bg};border:1px solid ${border};border-radius:${R.control};text-decoration:none;mso-padding-alt:0"><!--[if mso]><i style="mso-font-width:150%;mso-text-raise:18pt" hidden>&emsp;</i><span style="mso-text-raise:9pt"><![endif]-->${safeLabel}<!--[if mso]></span><i style="mso-font-width:150%" hidden>&emsp;&#8203;</i><![endif]--></a>
</td>
</tr>
</table>
</td>
</tr>
</table>`;
}

/** Centered subtle divider with a label (e.g. "or" between the OTP code and magic-link button). */
export function emailLabeledDivider(label: string): string {
	const L = ESPRESSO.light;
	const F = ESPRESSO.font;
	return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;border-collapse:collapse">
<tr>
<td style="padding:18px 0 2px 0">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;border-collapse:collapse">
<tr>
<td valign="middle" width="44%" style="width:44%"><div class="e-divider" style="border-top:1px solid ${L.outlineGray1};font-size:0;line-height:0;height:1px">&nbsp;</div></td>
<td class="e-muted" valign="middle" align="center" style="padding:0 12px;font-family:${F.sans};font-size:13px;font-weight:500;line-height:18px;color:${L.inkGray6};white-space:nowrap">${escapeHtml(label)}</td>
<td valign="middle" width="44%" style="width:44%"><div class="e-divider" style="border-top:1px solid ${L.outlineGray1};font-size:0;line-height:0;height:1px">&nbsp;</div></td>
</tr>
</table>
</td>
</tr>
</table>`;
}

/** Clean Espresso key-value metadata table inside an inset surface (stacks on narrow mobile). */
export function emailMetaTable(
	rows: ReadonlyArray<{ label: string; value: string; tone?: "default" | "danger"; noAutoLink?: boolean }>,
	options?: { padTop?: number; padBottom?: number },
): string {
	const L = ESPRESSO.light;
	const F = ESPRESSO.font;
	const R = ESPRESSO.radius;
	const pt = options?.padTop ?? 6;
	const pb = options?.padBottom ?? 16;
	const renderedRows = rows
		.map((row, idx) => {
			const border = idx === 0 ? "" : `border-top:1px solid ${L.outlineGray2};`;
			const valueCls = row.tone === "danger" ? "e-meta-value e-danger-text e-row-border" : "e-meta-value e-strong e-row-border";
			const valueColor = row.tone === "danger" ? L.inkRed8 : L.inkGray9;
			const content = row.noAutoLink ? emailAddress(row.value) : escapeHtml(row.value);
			return `<tr>
<td class="e-meta-label e-muted e-row-border" valign="top" width="124" style="width:124px;${border}padding:10px 14px;font-family:${F.sans};font-size:13px;line-height:19px;color:${L.inkGray6};white-space:nowrap">${escapeHtml(row.label)}</td>
<td class="${valueCls}" valign="top" style="${border}padding:10px 14px 10px 0;font-family:${F.sans};font-size:13px;line-height:19px;font-weight:500;color:${valueColor};word-break:break-word;overflow-wrap:anywhere">${content}</td>
</tr>`;
		})
		.join("");

	return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;border-collapse:collapse">
<tr>
<td style="padding:${pt}px 0 ${pb}px 0">
<table role="presentation" class="e-inset" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${L.surfaceGray1}" style="width:100%;background-color:${L.surfaceGray1};border:1px solid ${L.outlineGray2};border-radius:${R.control};border-collapse:separate;border-spacing:0;overflow:hidden">
${renderedRows}
</table>
</td>
</tr>
</table>`;
}

/** Prominent Espresso amber notice box inside the card for actionable security guidance. */
export function emailSecurityNotice(title: string, bodyHtml: string): string {
	const L = ESPRESSO.light;
	const F = ESPRESSO.font;
	const R = ESPRESSO.radius;
	return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;border-collapse:collapse">
<tr>
<td style="padding:16px 0 0 0">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;border-collapse:separate;border-spacing:0">
<tr>
<td class="e-notice" bgcolor="${L.surfaceAmber2}" style="background-color:${L.surfaceAmber2};border:1px solid ${L.outlineAmber3};border-radius:${R.control};padding:14px 16px">
<div class="e-notice-text" style="margin:0 0 4px 0;font-family:${F.sans};font-size:13px;font-weight:600;line-height:19px;color:${L.inkAmber8}">${escapeHtml(title)}</div>
<div class="e-notice-text" style="margin:0;font-family:${F.sans};font-size:13px;line-height:20px;color:${L.inkAmber8};word-break:break-word;overflow-wrap:anywhere">${bodyHtml}</div>
</td>
</tr>
</table>
</td>
</tr>
</table>`;
}

/** Full-bordered Espresso inset block for scheduled run replies with safe Markdown rendering. */
export function emailReplyBlock(label: string, text: string): string {
	const L = ESPRESSO.light;
	const F = ESPRESSO.font;
	const R = ESPRESSO.radius;
	const { html, truncated } = renderSafeMarkdown(text);
	const note = truncated
		? `<div class="e-muted" style="margin:10px 0 0 0;padding-top:10px;border-top:1px solid ${L.outlineGray1};font-family:${F.sans};font-size:12px;line-height:18px;color:${L.inkGray6}">Preview shortened. Open the chat to read the full reply.</div>`
		: "";
	return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;border-collapse:collapse">
<tr>
<td style="padding:2px 0 4px 0">
<div class="e-muted" style="margin:0 0 6px 0;font-family:${F.sans};font-size:13px;font-weight:500;line-height:18px;color:${L.inkGray6}">${escapeHtml(label)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;border-collapse:separate;border-spacing:0">
<tr>
<td class="e-inset" bgcolor="${L.surfaceGray1}" style="background-color:${L.surfaceGray1};border:1px solid ${L.outlineGray2};border-radius:${R.control};padding:14px 16px">
${html}${note}
</td>
</tr>
</table>
</td>
</tr>
</table>`;
}

/** Espresso inset block listing files attached to a chat email. */
export function emailAttachmentList(attachments: ReadonlyArray<{ filename: string; sizeLabel: string }>): string {
	if (!attachments.length) return "";
	const L = ESPRESSO.light;
	const F = ESPRESSO.font;
	const R = ESPRESSO.radius;
	const label = attachments.length === 1 ? "Attachment" : `Attachments (${attachments.length})`;
	const rows = attachments
		.map((file, idx) => {
			const border = idx === 0 ? "" : `border-top:1px solid ${L.outlineGray2};`;
			return `<tr>
<td class="e-strong e-row-border" style="${border}padding:9px 14px;font-family:${F.sans};font-size:13px;line-height:19px;font-weight:500;color:${L.inkGray9};word-break:break-word;overflow-wrap:anywhere">${escapeHtml(file.filename)}</td>
<td class="e-muted e-row-border" align="right" style="${border}padding:9px 14px 9px 8px;font-family:${F.sans};font-size:12px;line-height:19px;color:${L.inkGray6};white-space:nowrap">${escapeHtml(file.sizeLabel)}</td>
</tr>`;
		})
		.join("");
	return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;border-collapse:collapse">
<tr>
<td style="padding:14px 0 4px 0">
<div class="e-muted" style="margin:0 0 6px 0;font-family:${F.sans};font-size:13px;font-weight:500;line-height:18px;color:${L.inkGray6}">${escapeHtml(label)}</div>
<table role="presentation" class="e-inset" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${L.surfaceGray1}" style="width:100%;background-color:${L.surfaceGray1};border:1px solid ${L.outlineGray2};border-radius:${R.control};border-collapse:separate;border-spacing:0;overflow:hidden">
${rows}
</table>
</td>
</tr>
</table>`;
}

/** Readable 13px fallback URL below a CTA button, with the full URL placed cleanly on its own line. */
export function emailFallbackLink(url: string, options?: { align?: "left" | "center" }): string {
	const L = ESPRESSO.light;
	const F = ESPRESSO.font;
	const align = options?.align ?? "left";
	const href = safeHref(url);
	return `<p class="e-muted" style="margin:16px 0 0 0;font-family:${F.sans};font-size:13px;line-height:20px;color:${L.inkGray6};text-align:${align};word-break:break-word;overflow-wrap:anywhere">Or copy this link into your browser:<br><a class="e-link" href="${href}" target="_blank" rel="noopener noreferrer" style="color:${L.inkBlue7};text-decoration:underline;word-break:break-all">${escapeHtml(url)}</a></p>`;
}

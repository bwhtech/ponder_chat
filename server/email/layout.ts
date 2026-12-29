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

/** Exact sRGB hex equivalents of Frappe Espresso semantic tokens (`frappe-ui/tailwind/tokens`). */
export const ESPRESSO = {
	light: {
		// Surfaces
		surfaceBase: "#ffffff", // --surface-base
		surfaceGray1: "#f8f8f8", // --surface-gray-1 (page canvas, inset blocks)
		surfaceGray2: "#f3f3f3", // --surface-gray-2 (subtle button, neutral pill)
		surfaceGray10: "#171717", // --surface-gray-10 (solid gray primary button)
		surfaceGreen2: "#e4faeb", // --surface-green-2
		surfaceAmber2: "#fff4d3", // --surface-amber-2
		surfaceRed2: "#ffe7e7", // --surface-red-2
		// Ink
		inkBase: "#ffffff", // --ink-base (inverse ink on solid gray button)
		inkGray6: "#525252", // --ink-gray-6 (labels, captions — >=7.5:1 on #fff & #f8f8f8)
		inkGray7: "#383838", // --ink-gray-7 (secondary body copy)
		inkGray8: "#171717", // --ink-gray-8 (primary body copy)
		inkGray9: "#0f0f0f", // --ink-gray-9 (headings, KPIs, OTP digits)
		inkBlue7: "#0475d3", // --ink-blue-7 (accessible links on white)
		inkGreen8: "#085e35", // --ink-green-8 (symmetric status text)
		inkAmber8: "#91400d", // --ink-amber-8 (symmetric status text)
		inkRed8: "#941f1f", // --ink-red-8 (symmetric status/danger text)
		// Outlines
		outlineGray1: "#ededed", // --outline-gray-1 (inner row hairlines)
		outlineGray2: "#e2e2e2", // --outline-gray-2 (card, inset, button borders)
		outlineGreen3: "#a8e6be", // --outline-green-3
		outlineAmber3: "#f3e3b4", // --outline-amber-3
		outlineRed3: "#fdc2c2", // --outline-red-3
	},
	dark: {
		surfaceBase: "#171717", // dark --surface-base
		surfaceGray1: "#1f1f1f", // dark --surface-gray-1
		surfaceGray2: "#292929", // dark --surface-gray-2
		surfaceGray10: "#f8f8f8", // dark --surface-gray-10
		surfaceGreen2: "#0e3521", // dark --surface-green-2
		surfaceAmber2: "#452608", // dark --surface-amber-2
		surfaceRed2: "#592222", // dark --surface-red-2
		inkBase: "#171717", // dark --ink-base
		inkGray6: "#999999", // dark --ink-gray-6
		inkGray7: "#afafaf", // dark --ink-gray-7
		inkGray8: "#d9d9d9", // dark --ink-gray-8
		inkGray9: "#f8f8f8", // dark --ink-gray-9
		inkBlue7: "#76bef9", // dark --ink-blue-7
		inkGreen8: "#9be6c1", // dark --ink-green-8
		inkAmber8: "#f4c25f", // dark --ink-amber-8
		inkRed8: "#ffc1c1", // dark --ink-red-8
		outlineGray1: "#242424", // dark --outline-gray-1
		outlineGray2: "#383838", // dark --outline-gray-2
		outlineGreen3: "#085934", // dark --outline-green-3
		outlineAmber3: "#753a08", // dark --outline-amber-3
		outlineRed3: "#852929", // dark --outline-red-3
	},
	radius: {
		sm: "6px", // rounded-3 (monogram badge)
		control: "8px", // rounded-4 (buttons, meta cards, reply inset)
		inset: "10px", // rounded-5 (OTP box)
		card: "12px", // rounded-6 (email card)
		pill: "999px", // rounded-full (status badges)
	},
	font: {
		sans: "'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif",
		mono: "ui-monospace, SFMono-Regular, 'SF Mono', Menlo, Consolas, 'Roboto Mono', 'DejaVu Sans Mono', 'Liberation Mono', monospace",
	},
} as const;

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

/**
 * Escapes HTML special characters for safe text nodes and double-quoted attributes.
 * Every attribute emitted by this module uses double quotes, so leaving `'` unescaped keeps
 * prose natural while remaining XSS-safe.
 */
export function escapeHtml(text: string): string {
	return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** Allows only http, https, or mailto links inside generated anchors. */
export function safeHref(url: string): string {
	const trimmed = url.trim();
	return /^(https?:|mailto:)/i.test(trimmed) ? escapeHtml(trimmed) : "#";
}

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

	const badgeHtml = badge
		? `<div style="margin:0 0 12px 0;text-align:${align}">${emailBadge(badge.label, badge.tone)}</div>`
		: "";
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
export function emailParagraph(
	htmlContent: string,
	options?: { tone?: "primary" | "secondary" | "muted"; align?: "left" | "center"; marginBottom?: number },
): string {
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
	const style = options?.inheritColor
		? "color:inherit;font-weight:600;text-decoration:underline"
		: `color:${ESPRESSO.light.inkBlue7};text-decoration:underline`;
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
export function emailButton(
	label: string,
	href: string,
	options?: { align?: "left" | "center"; variant?: ButtonVariant; padTop?: number; padBottom?: number },
): string {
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

const MAX_REPLY_CODEPOINTS = 1600;
const MAX_REPLY_LINES = 24;
const MAX_REPLY_HTML_BYTES = 16_384;

/** Truncates text at a Unicode code-point and whitespace boundary so surrogate pairs and words are not split. */
function truncateCodePoints(text: string, maxCodePoints: number): { text: string; truncated: boolean } {
	const cps = Array.from(text);
	if (cps.length <= maxCodePoints) return { text, truncated: false };
	let end = maxCodePoints;
	while (end > Math.floor(maxCodePoints * 0.75) && !/\s/.test(cps[end - 1]!)) end--;
	const sliced = cps.slice(0, end).join("").trimEnd();
	return { text: sliced, truncated: true };
}

const BOLD_RE = /(^|[^\w*])\*\*([^\s*](?:[^*]*?[^\s*])?)\*\*(?!\*)/g;
const EM_RE = /(^|[\s(])\*([^\s*](?:[^*]*?[^\s*])?)\*(?=[\s).,!?;:]|$)/g;
const CODE_RE = /`([^`\n]+)`/g;

/** Finds balanced `[label](url)` link spans in a single line (supporting balanced parens in URLs). */
function findMarkdownLinks(input: string): Array<{ open: number; closeBracket: number; end: number; label: string; url: string }> {
	const links: Array<{ open: number; closeBracket: number; end: number; label: string; url: string }> = [];
	let cursor = 0;
	while (cursor < input.length) {
		const open = input.indexOf("[", cursor);
		if (open === -1) break;
		const closeBracket = input.indexOf("]", open + 1);
		if (closeBracket === -1 || input[closeBracket + 1] !== "(") {
			cursor = open + 1;
			continue;
		}
		const label = input.slice(open + 1, closeBracket);
		if (!label || label.includes("\n")) {
			cursor = open + 1;
			continue;
		}
		let depth = 1;
		let pos = closeBracket + 2;
		let invalid = false;
		while (pos < input.length && depth > 0) {
			const ch = input[pos]!;
			if (/\s/.test(ch)) {
				invalid = true;
				break;
			}
			if (ch === "(") depth++;
			else if (ch === ")") depth--;
			pos++;
		}
		if (invalid || depth !== 0) {
			cursor = open + 1;
			continue;
		}
		const url = input.slice(closeBracket + 2, pos - 1);
		if (!url) {
			cursor = open + 1;
			continue;
		}
		links.push({ open, closeBracket, end: pos, label, url });
		cursor = pos;
	}
	return links;
}

/** Replaces `[label](url)` Markdown links while supporting balanced parentheses inside URLs (e.g. `v1_(stable)`). */
function replaceMarkdownLinks(input: string, replace: (label: string, url: string) => string): string {
	const links = findMarkdownLinks(input);
	if (links.length === 0) return input;
	let result = "";
	let cursor = 0;
	for (const link of links) {
		result += input.slice(cursor, link.open) + replace(link.label, link.url);
		cursor = link.end;
	}
	return result + input.slice(cursor);
}

/** Masks characters inside backtick code spans with spaces of identical length so link/bold/italic scans ignore literal code. */
function maskCodeSpans(text: string): string {
	return text.replace(CODE_RE, (_, inner: string) => `\`${" ".repeat(inner.length)}\``);
}

/**
 * Uses the original uncut line to repair only inline Markdown spans that were genuinely
 * opened before `kept.length` and closed after it — closing cut code spans so literal code
 * never becomes Markdown, unwrapping cut links/bold/italic, and preserving literal `*`, `*.ts`,
 * `2**3`, `x ** 2`, `arr[0]`, `terms*`, and stray backticks untouched.
 */
function stripCutInlineDelimiters(keptLine: string, fullLine: string): string {
	let kept = keptLine;
	let full = fullLine;
	if (kept.length >= full.length) return kept;

	for (const link of findMarkdownLinks(maskCodeSpans(full))) {
		if (link.open < kept.length && link.end > kept.length) {
			const realLabel = full.slice(link.open + 1, link.closeBracket);
			kept = kept.slice(0, link.open) + kept.slice(link.open + 1, Math.min(kept.length, link.closeBracket));
			full = full.slice(0, link.open) + realLabel + full.slice(link.end);
			break;
		}
	}

	for (const match of full.matchAll(CODE_RE)) {
		const start = match.index;
		const end = start + match[0].length;
		if (start < kept.length && end > kept.length) {
			// Close the truncated code span so its content stays literal code instead of parsing as Markdown.
			kept = `${kept}\``;
			full = `${full.slice(0, kept.length - 1)}\`${full.slice(end)}`;
			break;
		}
	}

	const maskedForBold = maskCodeSpans(full);
	for (const match of maskedForBold.matchAll(BOLD_RE)) {
		const openStar = match.index + match[1]!.length;
		const end = match.index + match[0].length;
		if (openStar < kept.length && end > kept.length) {
			// If truncation split the closing `**`, drop the single trailing `*` too.
			const trailingStar = Math.max(0, kept.length - (end - 2));
			kept = kept.slice(0, openStar) + kept.slice(openStar + 2, kept.length - trailingStar);
			full = full.slice(0, openStar) + full.slice(openStar + 2, end - 2) + full.slice(end);
			break;
		}
	}

	const maskedForEm = maskCodeSpans(full);
	for (const match of maskedForEm.matchAll(EM_RE)) {
		const openStar = match.index + match[1]!.length;
		const end = match.index + match[0].length;
		if (openStar < kept.length && end > kept.length) {
			kept = kept.slice(0, openStar) + kept.slice(openStar + 1);
			full = full.slice(0, openStar) + full.slice(openStar + 1, end - 1) + full.slice(end);
			break;
		}
	}

	return kept;
}

export type MarkdownLimits = {
	maxCodePoints?: number;
	maxLines?: number;
	maxHtmlBytes?: number;
};

/**
 * Renders assistant Markdown safely into email-safe inline HTML (`p`, `ul`, `ol`, `li`,
 * `strong`, `em`, `code`, `pre`, `h3`, `a`, `br`) after escaping raw HTML first. Enforces
 * code-point, line, and rendered-HTML byte budgets at complete block boundaries so replies
 * never trigger Gmail's 102 KB clip threshold or bury the primary CTA button.
 */
export function renderSafeMarkdown(markdown: string, limits?: MarkdownLimits): { html: string; truncated: boolean } {
	const maxCodePoints = limits?.maxCodePoints ?? MAX_REPLY_CODEPOINTS;
	const maxLines = limits?.maxLines ?? MAX_REPLY_LINES;
	const maxHtmlBytes = limits?.maxHtmlBytes ?? MAX_REPLY_HTML_BYTES;
	// Strip NUL bytes (disallowed in RFC 5322 bodies and used internally as placeholder sentinels).
	const trimmed = markdown.replace(/\u0000/g, "").trim();
	const cpBounded = truncateCodePoints(trimmed, maxCodePoints);
	let truncated = cpBounded.truncated;
	const L = ESPRESSO.light;
	const F = ESPRESSO.font;
	const R = ESPRESSO.radius;

	const applyEmphasis = (escapedText: string, inheritColor = false): string => {
		const strongAttr = inheritColor
			? `style="font-weight:600;color:inherit"`
			: `class="e-strong" style="font-weight:600;color:${L.inkGray9}"`;
		const withBold = escapedText.replace(BOLD_RE, `$1<strong ${strongAttr}>$2</strong>`);
		return withBold.replace(EM_RE, `$1<em>$2</em>`);
	};

	const formatInline = (raw: string, fullRaw?: string): string => {
		const input = fullRaw !== undefined ? stripCutInlineDelimiters(raw, fullRaw) : raw;
		const placeholders: string[] = [];
		const stash = (html: string) => {
			const idx = placeholders.push(html) - 1;
			return `\u0000P${idx}\u0000`;
		};
		const restore = (text: string): string => {
			let out = text;
			for (let pass = 0; pass < 4 && out.includes("\u0000P"); pass++) {
				out = out.replace(/\u0000P(\d+)\u0000/g, (_, idx: string) => placeholders[Number(idx)] ?? "");
			}
			return out;
		};

		// Extract inline code first so Markdown syntax inside code spans stays literal.
		const withCode = input.replace(CODE_RE, (_, code: string) =>
			stash(
				`<code class="e-code" style="font-family:${F.mono};font-size:12.5px;background-color:${L.surfaceBase};border:1px solid ${L.outlineGray2};border-radius:4px;padding:1px 5px;color:${L.inkGray9};word-break:break-word;overflow-wrap:anywhere">${escapeHtml(code)}</code>`,
			),
		);

		// Extract Markdown links [label](url) with balanced-parenthesis URL support (e.g. v1_(stable)).
		const withLinks = replaceMarkdownLinks(withCode, (label, url) => {
			const href = safeHref(url);
			const safeLabel = restore(applyEmphasis(escapeHtml(label), href !== "#"));
			if (href === "#") return stash(safeLabel);
			return stash(
				`<a class="e-link" href="${href}" target="_blank" rel="noopener noreferrer" style="color:${L.inkBlue7};text-decoration:underline;word-break:break-word;overflow-wrap:anywhere">${safeLabel}</a>`,
			);
		});

		return restore(applyEmphasis(escapeHtml(withLinks)));
	};

	const originalLines = trimmed.replace(/\r\n/g, "\n").split("\n");
	const allLines = cpBounded.text.replace(/\r\n/g, "\n").split("\n");
	let lines = allLines;
	if (lines.length > maxLines) {
		lines = lines.slice(0, maxLines);
		truncated = true;
	}

	const fullLineFor = (lineIndex: number, stripPrefix?: RegExp): string | undefined => {
		if (!(cpBounded.truncated && lines.length === allLines.length && lineIndex === lines.length - 1)) return undefined;
		const orig = originalLines[lineIndex];
		if (orig === undefined) return undefined;
		return stripPrefix ? orig.replace(stripPrefix, "") : orig;
	};

	type Block = { render: (isLast: boolean) => string };
	const builtBlocks: Block[] = [];
	let i = 0;

	while (i < lines.length) {
		const line = lines[i]!;
		if (!line.trim()) {
			i++;
			continue;
		}
		if (line.trimStart().startsWith("```")) {
			i++;
			const codeLines: string[] = [];
			while (i < lines.length && !lines[i]!.trimStart().startsWith("```")) {
				codeLines.push(lines[i]!);
				i++;
			}
			if (i < lines.length) i++;
			else truncated = true;
			const codeContent = escapeHtml(codeLines.join("\n"));
			builtBlocks.push({
				render: (isLast) =>
					`<pre class="e-code" style="margin:${isLast ? "0" : "0 0 10px 0"};padding:10px 12px;background-color:${L.surfaceBase};border:1px solid ${L.outlineGray2};border-radius:${R.sm};font-family:${F.mono};font-size:12.5px;line-height:18px;color:${L.inkGray9};white-space:pre-wrap;word-break:break-word;overflow-wrap:anywhere">${codeContent}</pre>`,
			});
			continue;
		}
		const headingMatch = /^#{1,6}\s+(.+)$/.exec(line.trim());
		if (headingMatch) {
			const content = formatInline(headingMatch[1]!, fullLineFor(i, /^\s*#{1,6}\s+/));
			builtBlocks.push({
				render: (isLast) =>
					`<h3 class="e-heading e-reply-heading" style="margin:${isLast ? "0" : "0 0 8px 0"};font-family:${F.sans};font-size:15px;font-weight:600;line-height:22px;color:${L.inkGray9};word-break:break-word;overflow-wrap:anywhere">${content}</h3>`,
			});
			i++;
			continue;
		}
		if (/^\s*[-*•]\s+/.test(line)) {
			const items: string[] = [];
			while (i < lines.length && /^\s*[-*•]\s+/.test(lines[i]!)) {
				items.push(
					`<li style="margin:0 0 4px 0;word-break:break-word;overflow-wrap:anywhere">${formatInline(lines[i]!.replace(/^\s*[-*•]\s+/, ""), fullLineFor(i, /^\s*[-*•]\s+/))}</li>`,
				);
				i++;
			}
			const listHtml = items.join("");
			builtBlocks.push({
				render: (isLast) =>
					`<ul class="e-text" style="margin:${isLast ? "0" : "0 0 10px 0"};padding:0 0 0 18px;font-family:${F.sans};font-size:14px;line-height:21px;color:${L.inkGray8};word-break:break-word;overflow-wrap:anywhere">${listHtml}</ul>`,
			});
			continue;
		}
		const orderedStart = /^\s*(\d+)\.\s+/.exec(line);
		if (orderedStart) {
			const startNum = Number(orderedStart[1]);
			const startAttr = startNum > 1 ? ` start="${startNum}"` : "";
			const items: string[] = [];
			while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i]!)) {
				items.push(
					`<li style="margin:0 0 4px 0;word-break:break-word;overflow-wrap:anywhere">${formatInline(lines[i]!.replace(/^\s*\d+\.\s+/, ""), fullLineFor(i, /^\s*\d+\.\s+/))}</li>`,
				);
				i++;
			}
			const listHtml = items.join("");
			builtBlocks.push({
				render: (isLast) =>
					`<ol${startAttr} class="e-text" style="margin:${isLast ? "0" : "0 0 10px 0"};padding:0 0 0 20px;font-family:${F.sans};font-size:14px;line-height:21px;color:${L.inkGray8};word-break:break-word;overflow-wrap:anywhere">${listHtml}</ol>`,
			});
			continue;
		}
		const paraLines: string[] = [];
		while (
			i < lines.length &&
			lines[i]!.trim() !== "" &&
			!lines[i]!.trimStart().startsWith("```") &&
			!/^#{1,6}\s+/.test(lines[i]!.trim()) &&
			!/^\s*[-*•]\s+/.test(lines[i]!) &&
			!/^\s*\d+\.\s+/.test(lines[i]!)
		) {
			paraLines.push(formatInline(lines[i]!, fullLineFor(i)));
			i++;
		}
		const paraHtml = paraLines.join("<br>");
		builtBlocks.push({
			render: (isLast) =>
				`<p class="e-text" style="margin:${isLast ? "0" : "0 0 10px 0"};font-family:${F.sans};font-size:14px;line-height:21px;color:${L.inkGray8};word-break:break-word;overflow-wrap:anywhere">${paraHtml}</p>`,
		});
	}

	// Enforce the rendered HTML byte budget at complete block boundaries.
	const accepted: Block[] = [];
	let byteTotal = 0;
	for (const block of builtBlocks) {
		const sample = block.render(false);
		const blockBytes = Buffer.byteLength(sample, "utf8");
		if (accepted.length > 0 && byteTotal + blockBytes > maxHtmlBytes) {
			truncated = true;
			break;
		}
		accepted.push(block);
		byteTotal += blockBytes;
		if (byteTotal > maxHtmlBytes) {
			// Single oversized block (e.g. hundreds of inline code spans in one paragraph): cap safely as
			// plain text while stripping only recognized Markdown delimiters and preserving literal `*` / `**`.
			const plain = trimmed
				.replace(/\r\n/g, "\n")
				.split("\n")
				.map((rawLine) => {
					const placeholders: string[] = [];
					const withCode = rawLine.replace(CODE_RE, (_, code: string) => {
						const idx = placeholders.push(code) - 1;
						return `\u0000F${idx}\u0000`;
					});
					const noLinks = replaceMarkdownLinks(withCode, (label) => label);
					const noEmphasis = noLinks.replace(BOLD_RE, "$1$2").replace(EM_RE, "$1$2");
					return noEmphasis.replace(/\u0000F(\d+)\u0000/g, (_, idx: string) => placeholders[Number(idx)] ?? "");
				})
				.join("\n");
			const fallbackText = truncateCodePoints(plain, 400).text;
			return {
				html: `<p class="e-text" style="margin:0;font-family:${F.sans};font-size:14px;line-height:21px;color:${L.inkGray8};word-break:break-word;overflow-wrap:anywhere">${escapeHtml(fallbackText).replace(/\n/g, "<br>")}…</p>`,
				truncated: true,
			};
		}
	}

	const html = accepted.map((block, idx) => block.render(idx === accepted.length - 1)).join("");
	return { html, truncated };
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

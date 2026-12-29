import { computed, reactive, ref } from "vue";
import { fromBoot } from "./boot";
import { isRecord } from "./json";

/**
 * The organisation's branding (Settings, Branding):
 * - App name (default "Ponder Chat"), shown in the sidebar, sign-in page, browser tab,
 *   and outgoing emails (server/branding/Branding.ts).
 * - Logos for light and dark mode, falling back to Ponder's (web/public/logo-light.svg and
 *   logo-dark.svg, drawn by scripts/logo.ts). Dark mode without its own logo shows the light one.
 *
 * The chat page has both in its boot data; /admin and `npm run dev` ask GET /api/brand.
 * Each logo version is in the image's address, so a browser keeps an image until the logo changes.
 */
export const DEFAULT_APP_NAME = "Ponder Chat";
export const DEFAULT_BRAND_NAME = "Ponder";
export const MAX_APP_NAME_LENGTH = 80;

export type Theme = "light" | "dark";
/** For each theme, when an admin set its logo (ms), or null for Ponder's. */
export type LogoVersions = Record<Theme, number | null>;

const PONDER: Record<Theme, string> = { light: "/logo-light.svg", dark: "/logo-dark.svg" };
/** Cached for web/admin.html's pre-mount shell so branded installs avoid a "Ponder" flash. */
const APP_NAME_STORAGE_KEY = "ponder-app-name";

export const logos = reactive<LogoVersions>({ light: null, dark: null });
export const appName = ref(DEFAULT_APP_NAME);
/** Short name for UI copy: "Ponder" on the default app name, or the configured app name. */
export const brandName = computed(() => (appName.value === DEFAULT_APP_NAME ? DEFAULT_BRAND_NAME : appName.value));
/** Admin sidebar and tab title: "Ponder Admin" on the default name, or "<App name> Admin". */
export const adminTitle = computed(() => `${brandName.value} Admin`);

/** The image for a theme. */
export function logoUrl(theme: Theme) {
	const own = theme === "dark" && logos.dark === null ? "light" : theme;
	const version = logos[own];
	return version === null ? PONDER[theme] : `/api/brand/logo/${own}?v=${version}`;
}

/** The tab's icon: the organisation's light logo, or Ponder's favicon. attention.ts draws its badge on it. */
export function faviconUrl() {
	return logos.light === null ? "/favicon.png" : logoUrl("light");
}

function isAdminPage() {
	return typeof location !== "undefined" && location.pathname.startsWith("/admin");
}

function syncDocumentTitle() {
	if (typeof document === "undefined") return;
	if (isAdminPage()) {
		document.title = adminTitle.value;
		return;
	}
	// Preserve any unread count prefix set by attention.ts, e.g. "(2) Acme AI".
	const badge = /^(\(\d+\+?\)\s+)/.exec(document.title)?.[1] ?? "";
	document.title = `${badge}${appName.value}`;
}

let loading: Promise<void> | undefined;

/** Reads branding (logos and app name), once. Never fails: without an answer the pages use Ponder's defaults. */
export function loadLogos() {
	loading ??= (async () => {
		const bootLogos = fromBoot("logos");
		const bootName = fromBoot("appName");
		if (bootLogos || typeof bootName === "string") {
			if (bootLogos) setLogos(bootLogos);
			if (typeof bootName === "string") setAppName(bootName);
			return;
		}
		try {
			const response = await fetch("/api/brand");
			const body: unknown = response.ok ? await response.json() : undefined;
			if (isRecord(body)) {
				if (isLogoVersions(body.logos)) setLogos(body.logos);
				if (typeof body.appName === "string") setAppName(body.appName);
			}
		} catch {
			// Offline: Ponder's defaults, which the page has already.
		}
	})();
	return loading;
}

/** After a change on /admin, or once loaded. Also updates the browser tab title. */
export function setAppName(next: string) {
	appName.value = next.trim() || DEFAULT_APP_NAME;
	try {
		if (appName.value === DEFAULT_APP_NAME) localStorage.removeItem(APP_NAME_STORAGE_KEY);
		else localStorage.setItem(APP_NAME_STORAGE_KEY, appName.value);
	} catch {
		// Private browsing or test environments without storage.
	}
	syncDocumentTitle();
}

/** After a change on /admin, or once loaded. Also points the tab's icon at the logo. */
export function setLogos(next: LogoVersions) {
	Object.assign(logos, next);
	const link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
	if (link) link.href = faviconUrl();
}

/** An answer's logos: /api/brand's, or an admin's change (BrandingSettings.vue). */
export function isLogoVersions(value: unknown): value is LogoVersions {
	return isRecord(value) && [value.light, value.dark].every((version) => version === null || typeof version === "number");
}

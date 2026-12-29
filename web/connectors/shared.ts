import type { AuthKind, Rule, SharedConnectorView, Transport } from "../../shared/connectors";
import { toast } from "../toasts";
import type { Header } from "./api";
import { goToSignIn, openSignInWindow, waitForSignIn } from "./sign-in";

/**
 * First-class shared connector template contract reused across scopes (workspaces today,
 * organization-wide templates tomorrow). Scope-specific modules provide an adapter with
 * their API endpoints and scope copy; the shared UI components render rows, forms, member
 * auth dialogs, and tool-rule configuration against this contract.
 */
export type SharedConnector = SharedConnectorView;

export type NewSharedConnectorInput = {
	name: string;
	url: string;
	transport: Transport;
	auth: AuthKind;
	headerNames?: string[];
	headers?: Header[];
	clientId?: string;
	clientSecret?: string;
};

export type SharedConnectorUpdate = {
	name?: string;
	headerNames?: string[];
	headers?: Header[];
	clientId?: string;
	clientSecret?: string;
};

export type SharedMemberSettingsChange = {
	enabled?: boolean;
	rules?: Record<string, Rule | null>;
	headers?: Header[];
};

export type SharedConnectorCopy = {
	/** Short noun used in labels and toasts, e.g. "workspace" or "organization". */
	scopeNoun: string;
	/** Phrase for scoped use, e.g. "in this workspace" or "across your organization". */
	inScope: string;
	/** Add dialog title, e.g. "Add workspace connector". */
	addTitle: string;
	/** Destructive action label for editors/admins, e.g. "Remove from workspace". */
	removeAction: string;
	/** Quiet empty-state subtitle shown to editors/admins. */
	emptyDescription: string;
	/** Done-step text for `auth === "none"` connectors. */
	readyDescription: string;
	/** Done-step text for OAuth / API-key connectors (`{name}` replaced by connector name). */
	addedDescription: (name: string) => string;
};

export type SharedConnectorAdapter = {
	copy: SharedConnectorCopy;
	add: (input: NewSharedConnectorInput) => Promise<SharedConnector>;
	update: (connectorId: string, change: SharedConnectorUpdate) => Promise<SharedConnector>;
	authenticateOAuth: (connector: SharedConnector, callbacks: { onUpdated: (fresh: SharedConnector[]) => void }) => Promise<boolean>;
	authenticateHeaders: (connectorId: string, headers: Header[]) => Promise<SharedConnector>;
	refresh: (connectorId: string) => Promise<SharedConnector>;
	changeSettings: (connectorId: string, change: SharedMemberSettingsChange) => Promise<SharedConnector>;
	confirmDisconnect: (connector: SharedConnector) => Promise<SharedConnector | null>;
	confirmRemove: (connector: SharedConnector) => Promise<boolean>;
};

/** One active OAuth popup across shared connectors, so a second click focuses it instead of blanking it. */
let currentAuth: { key: string; popup: Window | null; stop: AbortController } | undefined;

/**
 * Reusable popup OAuth sign-in flow for any shared connector template.
 * Opens the popup synchronously in the click handler so browsers never block it.
 */
export async function runSharedOAuthSignIn(options: {
	/** Unique lock key per template (e.g. `${workspaceId}:${connector.id}` or `org:${connector.id}`). */
	key: string;
	connector: Pick<SharedConnector, "id" | "name" | "connectionId">;
	start: () => Promise<string>;
	reload: () => Promise<SharedConnector[]>;
	onUpdated?: (fresh: SharedConnector[]) => void;
	/** Aborted before the sign-in page's address comes (the person left the page that asked): nothing opens, and this tab stays. */
	signal?: AbortSignal;
}): Promise<boolean> {
	if (currentAuth && currentAuth.key === options.key && !(currentAuth.popup?.closed ?? false)) {
		currentAuth.popup?.focus();
		return false;
	}
	currentAuth?.stop.abort();

	const popup = openSignInWindow();
	const stop = new AbortController();
	const attempt = { key: options.key, popup, stop };
	currentAuth = attempt;
	stop.signal.addEventListener("abort", () => popup?.close(), { once: true });
	// The page that asked was left: the next sign-in for this connector need not wait for this one.
	options.signal?.addEventListener("abort", () => currentAuth === attempt && (currentAuth = undefined), { once: true });

	try {
		const authorizeUrl = await options.start();
		if (stop.signal.aborted) return false;
		if (options.signal?.aborted) {
			popup?.close();
			if (currentAuth === attempt) currentAuth = undefined;
			return false;
		}
		goToSignIn(popup, authorizeUrl);
		if (!popup) return false;
		toast.info(`Authenticate with ${options.connector.name} in the new window.`);

		const finish = async (message: { ok: boolean; error?: string }) => {
			if (!message.ok) {
				toast.error(message.error ?? "Authentication did not finish.");
				return false;
			}
			try {
				const fresh = await options.reload();
				options.onUpdated?.(fresh);
			} catch {
				// The page re-reads on focus if this refresh failed.
			}
			toast.success(`Authenticated with ${options.connector.name}`);
			return true;
		};

		const end = await waitForSignIn(popup, {
			authorizeUrl,
			id: options.connector.connectionId ?? undefined,
			signal: stop.signal,
			onLate: (message) => void finish(message),
		});
		if (end.kind !== "closed" && currentAuth === attempt) currentAuth = undefined;
		if (stop.signal.aborted) return false;
		if (end.kind === "answered") return await finish(end.message);
		return false;
	} catch (error) {
		popup?.close();
		if (currentAuth === attempt) currentAuth = undefined;
		toast.error(error instanceof Error ? error.message : "Authentication did not start.");
		return false;
	}
}

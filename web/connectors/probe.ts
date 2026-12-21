import { debounce } from "frappe-ui";
import { computed, ref } from "vue";
import { probeServer, type Probe } from "./api";

/**
 * Debounced MCP server URL probe shared by both personal (AddConnectorDialog.vue) and
 * shared-template (AddSharedConnectorDialog.vue) connector dialogs. Each state carries
 * its URL so answers for older URLs are ignored.
 */
export type ProbeFound = Extract<Probe, { ok: true }>;
export type ProbeState =
	| { kind: "idle" }
	| { kind: "checking"; url: string }
	| { kind: "ok"; url: string; found: ProbeFound }
	| { kind: "failed"; url: string; message: string };

/** "mcp.linear.app" gives "Linear"; IP addresses give "". */
export function nameFromUrl(address: string) {
	try {
		const host = new URL(address).hostname;
		if (/^[\d.]+$|^\[|:/.test(host)) return "";
		const word = host.replace(/^(mcp|api|www)\./, "").split(".")[0] ?? "";
		return word ? word[0]!.toUpperCase() + word.slice(1) : "";
	} catch {
		return "";
	}
}

export function safeHost(url: string) {
	try {
		return new URL(url).hostname.replace(/^mcp\./, "");
	} catch {
		return url;
	}
}

export function useConnectorProbe(onFound: (url: string, answer: ProbeFound) => void) {
	const probe = ref<ProbeState>({ kind: "idle" });
	// Only answers that found a server are cached; failed checks always retry.
	const cache = new Map<string, ProbeFound>();
	let probes = 0;

	const run = debounce(async (url: string) => {
		const mine = ++probes;
		const current = () => mine === probes && probe.value.kind === "checking" && probe.value.url === url;
		try {
			const answer = await probeServer(url);
			if (!current()) return;
			if (!answer.ok) return void (probe.value = { kind: "failed", url, message: answer.message });
			cache.set(url, answer);
			apply(url, answer);
		} catch (problem) {
			if (current()) probe.value = { kind: "failed", url, message: problem instanceof Error ? problem.message : "Could not check the server." };
		}
	}, 600);

	function apply(url: string, answer: ProbeFound) {
		probe.value = { kind: "ok", url, found: answer };
		onFound(url, answer);
	}

	function checkUrl(rawUrl: string) {
		const url = rawUrl.trim();
		run.cancel();
		probes++;
		if (!url) return void (probe.value = { kind: "idle" });
		const known = cache.get(url);
		if (known) return apply(url, known);
		probe.value = { kind: "checking", url };
		run(url);
	}

	function cancel() {
		run.cancel();
		probes++;
	}

	function reset() {
		cancel();
		cache.clear();
		probe.value = { kind: "idle" };
	}

	function seed(url: string, found: ProbeFound) {
		cancel();
		cache.clear();
		probe.value = { kind: "ok", url, found };
	}

	const result = computed(() => (probe.value.kind === "ok" ? probe.value.found : null));
	const probeLine = computed(() => {
		const answer = probe.value;
		if (answer.kind !== "ok") return { icon: "lucide-circle-alert", tone: "text-ink-red-6" };
		return { icon: { oauth: "lucide-log-in", headers: "lucide-key-round", none: "lucide-circle-check" }[answer.found.auth], tone: "text-ink-gray-7" };
	});

	return { probe, result, probeLine, checkUrl, cancel, reset, seed };
}

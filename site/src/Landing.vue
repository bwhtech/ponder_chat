<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from "vue";
import { DEPLOY_URL, REPO_URL, SELF_HOST_URL, speedPoints } from "./tour";
import Wordmark from "./Wordmark.vue";
import Icon from "./Icon.vue";
import Features from "./Features.vue";
import AdminSection from "./AdminSection.vue";
import Screenshot from "./Screenshot.vue";

const menuOpen = ref(false);
const menuButton = ref<HTMLButtonElement>();
const copied = ref(false);
let copyTimer: number | undefined;

const installCommand = ["git clone https://github.com/bwhtech/ponder_chat.git", "cd ponder_chat", "npm install && npm run sandbox:setup", "npm run build && ./start.sh"].join("\n");

const stackSpecs = [
	["Single-VM stack", "Node, PostgreSQL 18 (pgvector), Caddy, and Deno/Pyodide for sandboxed Python."],
	["Model privacy", "Every model call requests OpenRouter Zero Data Retention endpoints. Secrets stay AES-256-GCM encrypted in Postgres."],
	["Optional ops console", "Add ponder-ops for automated age-encrypted nightly backups to S3 or R2, Sunday restore tests, and one-click upgrades."],
] as const;

const questions = [
	[
		"What do I need to self-host Ponder Chat?",
		"A Linux server (one Ubuntu VM is enough), Node, PostgreSQL with the pgvector extension, and an OpenRouter API key. Add Deno and uv for sandboxed Python, and RAG Max if you want PDF indexing in workspaces.",
	],
	[
		"How do daily credit limits work?",
		"Admins set an organisation-wide default allowance and credits-per-USD rate in /admin. You can give individual people custom limits, and anyone who runs out can request extra credits for the day right from chat.",
	],
	[
		"Can admins read people’s conversations?",
		"No. The admin console reads usage counts, model mix, dollar spend, active sessions, and total chat counts — never message contents, thread titles, or private workspaces.",
	],
	[
		"How do people sign in to our instance?",
		"Ponder is invite-only by default, sending a 6-digit code and magic link by email. Admins can also enable Microsoft 365 (Entra ID) SSO scoped to a single tenant and your organisation’s email domains.",
	],
	[
		"What makes Ponder feel so quick?",
		"The server streams the document head immediately and embeds your chats, workspaces, and credit balance in the same response. Your 30 most recent threads stay cached in IndexedDB for instant switching, and Postgres-backed workflows keep replies alive across reloads.",
	],
	[
		"Is the full platform open source?",
		"Yes. The chat web app, admin console, workflow server, single-VM deploy scripts, and optional ponder-ops console are all public on GitHub under the ISC license.",
	],
] as const;

function copyInstall() {
	void navigator.clipboard?.writeText(installCommand).then(() => {
		copied.value = true;
		if (copyTimer !== undefined) window.clearTimeout(copyTimer);
		copyTimer = window.setTimeout(() => {
			copied.value = false;
		}, 2000);
	});
}

onMounted(() => {
	// The HTML shell loads before Vue creates the fragment target.
	document.getElementById(location.hash.slice(1))?.scrollIntoView();
});

onBeforeUnmount(() => {
	if (copyTimer !== undefined) window.clearTimeout(copyTimer);
});
</script>

<template>
	<div id="top">
		<a class="skip" href="#main">Skip to content</a>
		<main>
			<div class="opening">
				<header
					class="wrap"
					@keydown.esc="
						menuOpen = false;
						menuButton?.focus();
					"
				>
					<Wordmark />
					<nav id="links" :class="{ open: menuOpen }" aria-label="On this page" @click="menuOpen = false">
						<a href="#features">Features</a>
						<a href="#admin">Admin</a>
						<a href="#speed">Speed</a>
						<a href="#self-host">Self-host</a>
					</nav>
					<a class="sign-in" :href="REPO_URL" target="_blank" rel="noopener noreferrer">GitHub <Icon name="upRight" /></a>
					<button
						type="button"
						ref="menuButton"
						class="menu-button"
						:aria-expanded="menuOpen"
						aria-controls="links"
						:aria-label="menuOpen ? 'Close menu' : 'Open menu'"
						@click="menuOpen = !menuOpen"
					>
						<Icon :name="menuOpen ? 'close' : 'menu'" />
					</button>
				</header>
				<div id="main" @click="menuOpen = false">
					<div class="alpine">
						<div class="intro">
							<h1>Own your org’s <em>AI chat.</em></h1>
							<p>Open-source software you self-host on one server. Control daily credit limits, govern shared workspaces, and feel how snappy AI chat should be.</p>
							<div class="actions">
								<a :href="SELF_HOST_URL" target="_blank" rel="noopener noreferrer" class="cta">Self-host on GitHub <Icon name="upRight" /></a>
								<a href="#admin" class="cta-secondary">See admin controls <Icon name="down" /></a>
							</div>
						</div>
						<div class="alpine-frame">
							<Screenshot screen="retreat" priority responsive />
						</div>
					</div>
				</div>
			</div>
			<Features />
			<AdminSection />
			<section id="speed" aria-label="Speed and reliability">
				<div class="wrap speed-layout">
					<div class="section-head">
						<span class="kicker">Engineered for snappiness</span>
						<h2>Built to feel <em>instant.</em></h2>
						<p>
							Most AI chat apps stall behind loading spinners and client waterfalls. Ponder is built from the wire up so switching threads, typing ahead, and staying in flow feels
							immediate.
						</p>
					</div>
					<ol class="speed-ledger">
						<li v-for="point in speedPoints" :key="point.title">
							<div class="speed-stat">
								<strong>{{ point.metric }}</strong>
								<span>{{ point.label }}</span>
							</div>
							<div class="speed-body">
								<h3>{{ point.title }}</h3>
								<p>{{ point.detail }}</p>
							</div>
						</li>
					</ol>
				</div>
			</section>
			<section id="self-host" aria-label="Self-hosting and ownership">
				<div class="wrap host-layout">
					<div class="host-copy">
						<span class="kicker">Open source · ISC license</span>
						<h2>Self-host on<br /><em>one server.</em></h2>
						<p>
							Inspect every line on GitHub and run Ponder Chat on infrastructure your organisation controls. One Node process, PostgreSQL, and Caddy handle chat, admin, durable
							workflows, and sandboxed Python.
						</p>
						<div class="actions">
							<a class="cta" :href="REPO_URL" target="_blank" rel="noopener noreferrer">Inspect on GitHub <Icon name="upRight" /></a>
							<a class="cta-secondary" :href="DEPLOY_URL" target="_blank" rel="noopener noreferrer">VM deploy guide <Icon name="upRight" /></a>
						</div>
					</div>
					<div class="host-terminal">
						<div class="code-card">
							<div class="code-bar">
								<span>Quick start · Ubuntu / Linux</span>
								<button type="button" class="copy-button" @click="copyInstall">
									<Icon :name="copied ? 'check' : 'copy'" />
									{{ copied ? "Copied" : "Copy" }}
								</button>
							</div>
							<pre><code>{{ installCommand }}</code></pre>
						</div>
						<dl class="stack-specs">
							<div v-for="[term, desc] in stackSpecs" :key="term">
								<dt>{{ term }}</dt>
								<dd>{{ desc }}</dd>
							</div>
						</dl>
					</div>
				</div>
			</section>
			<section id="faq" class="wrap">
				<h2>Questions</h2>
				<div>
					<details v-for="[question, answer] in questions" :key="question">
						<summary>{{ question }}<Icon name="plus" /></summary>
						<p>{{ answer }}</p>
					</details>
				</div>
			</section>
		</main>
		<footer>
			<div class="wrap">
				<div class="footer-brand">
					<Wordmark />
					<p class="footer-note">Open-source, self-hosted AI chat for organisations.</p>
				</div>
				<div class="footer-actions">
					<a class="footer-link" :href="DEPLOY_URL" target="_blank" rel="noopener noreferrer">Deploy guide <Icon name="upRight" /></a>
					<a class="cta" :href="SELF_HOST_URL" target="_blank" rel="noopener noreferrer">Self-host on GitHub <Icon name="upRight" /></a>
				</div>
			</div>
		</footer>
	</div>
</template>

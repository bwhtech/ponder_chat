/**
 * web_fetch's reader (fetch-page.ts). Only public http(s) on the usual ports can be read,
 * so a server of the test's own on 127.0.0.1 is refused before any request: undici's
 * fetch is the fake here, answering each address as the test says. The address checks,
 * the redirects, the reading and the tidying are the real code.
 */
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import { TestClock } from "effect/testing";
import { Response } from "undici";
import { vi } from "vitest";
import * as PonderConfig from "../config.ts";
import * as NetGuard from "../net/NetGuard.ts";

type Init = { signal: AbortSignal; redirect: string; dispatcher: unknown; headers: Record<string, string> };
type Answer = (url: URL, init: Init) => Promise<Response>;

const fake = vi.hoisted(() => ({ answer: undefined as Answer | undefined, asked: [] as { url: string; init: Init }[] }));

vi.mock("undici", async (importOriginal) => {
	const undici = await importOriginal<typeof import("undici")>();
	return {
		...undici,
		fetch: (url: URL, init: Init) => {
			fake.asked.push({ url: url.href, init });
			if (!fake.answer) throw new Error("No answer set");
			return fake.answer(url, init);
		},
	};
});

const { fetchPage, PageRefused, PageUnreachable, tidy } = await import("./fetch-page.ts");

const guard = NetGuard.layer.pipe(Layer.provide(PonderConfig.layerFromEnv({})));

/** Reads `address`, with undici answering each request with `answer`. */
const read = (address: string, answer: Answer = async () => new Response("unused")) =>
	Effect.suspend(() => {
		fake.answer = answer;
		fake.asked.length = 0;
		return fetchPage(address);
	}).pipe(Effect.provide(guard));

const page = (body: string | Uint8Array | ReadableStream<Uint8Array> | null, type: string | undefined, status = 200, headers: Record<string, string> = {}) =>
	new Response(body, { status, headers: { ...(type && { "content-type": type }), ...headers } });

const ARTICLE = `<!doctype html><html><head><title>Site title</title></head><body>
	<nav>Home | About | Contact</nav>
	<article><h1>Ramen in Pune</h1>
	${Array.from({ length: 8 }, (_, i) => `<p>Paragraph ${i} about the noodles,   the broth and the shops that serve them, with enough words to count as an article for the reader view.</p>`).join("\n\n\n")}
	</article><footer>© Footer</footer></body></html>`;

describe("fetchPage", () => {
	it.effect("refuses an address that is not public http(s) on the usual ports, before any request", () =>
		Effect.gen(function* () {
			const cases: [string, string, string][] = [
				["not a url", "invalid", "Invalid URL"],
				["ftp://example.com/file", "scheme", "Only http and https addresses can be read."],
				["https://example.com:8443/", "port", "Only the usual web ports (80 and 443) can be read."],
				["https://me:pw@example.com/", "credentials", "Addresses with a user name or password cannot be read."],
				["http://127.0.0.1/admin", "private", "That address is on a private network."],
				["http://[::1]/", "private", "That address is on a private network."],
				["https://169.254.169.254/latest/meta-data", "private", "That address is on a private network."],
			];
			for (const [address, reason, message] of cases) {
				const refused = yield* read(address).pipe(Effect.flip);
				assert.instanceOf(refused, PageRefused, address);
				assert.strictEqual(refused.reason, reason, address);
				assert.strictEqual(refused.message, message, address);
				assert.notInclude(refused.message, address);
			}
			assert.lengthOf(fake.asked, 0);
		}),
	);

	it.effect("reads an HTML page's article as a reader view does, with its title, and asks as Ponder", () =>
		Effect.gen(function* () {
			const fetched = yield* read("https://example.com:443/ramen", async () => page(ARTICLE, "text/html; charset=utf-8"));
			assert.strictEqual(fetched.url, "https://example.com:443/ramen");
			assert.match(fetched.title, /Ramen in Pune|Site title/);
			assert.include(fetched.text, "Paragraph 0 about the noodles, the broth");
			assert.notInclude(fetched.text, "   ");
			assert.notInclude(fetched.text, "\n\n\n");
			assert.isFalse(fetched.truncated);

			const [asked] = fake.asked;
			assert.strictEqual(asked?.init.redirect, "manual");
			assert.match(asked?.init.headers["user-agent"] ?? "", /^PonderChat\//);
			assert.isDefined(asked?.init.dispatcher);
		}),
	);

	it.effect("falls back to the document's title and body when there is no article", () =>
		Effect.gen(function* () {
			const fetched = yield* read("https://example.com/", async () => page("<html><head><title>Only a title</title></head><body><p>Hi</p></body></html>", "application/xhtml+xml"));
			assert.strictEqual(fetched.title, "Only a title");
			assert.strictEqual(fetched.text, "Hi");

			const empty = yield* read("https://example.com/", async () => page("<html><body></body></html>", "text/html"));
			assert.deepStrictEqual({ title: empty.title, text: empty.text }, { title: "", text: "" });
		}),
	);

	it.effect("gives plain text, Markdown, CSV and JSON as they are, tidied", () =>
		Effect.gen(function* () {
			for (const type of ["text/plain", "text/markdown", "text/csv", "application/json"]) {
				const fetched = yield* read("https://example.com/data", async () => page("  # Notes \t here\n\n\n\nline two  ", type));
				assert.deepStrictEqual(fetched, { url: "https://example.com/data", title: "", text: "# Notes here\n\nline two", truncated: false }, type);
			}
			const nothing = yield* read("https://example.com/none", async () => page(null, "text/plain"));
			assert.strictEqual(nothing.text, "");
		}),
	);

	it.effect("decodes the charset the page names, and UTF-8 when it names one there is not", () =>
		Effect.gen(function* () {
			const latin1 = Uint8Array.from([0x63, 0x61, 0x66, 0xe9]);
			assert.strictEqual((yield* read("https://example.com/", async () => page(latin1, 'text/plain; charset="ISO-8859-1"'))).text, "café");
			const utf8 = new TextEncoder().encode("café");
			assert.strictEqual((yield* read("https://example.com/", async () => page(utf8, "text/plain; charset=no-such-charset"))).text, "café");
		}),
	);

	it.effect("says what a file that is not text is, as a page: it exists", () =>
		Effect.gen(function* () {
			const image = yield* read("https://example.com/cat.png", async () => page(Uint8Array.from([137, 80, 78, 71]), "image/png; name=cat"));
			assert.strictEqual(image.text, "The address answers with image/png, not text, so it cannot be read. It exists.");
			assert.isFalse(image.truncated);
			const unknown = yield* read("https://example.com/blob", async () => page(Uint8Array.from([1, 2, 3]), undefined));
			assert.strictEqual(unknown.text, "The address answers with a file of an unknown type, not text, so it cannot be read. It exists.");
		}),
	);

	it.effect("gives the address the answer came from, when it has one", () =>
		Effect.gen(function* () {
			const fetched = yield* read("https://example.com/a", async () => {
				const answer = page("hello", "text/plain");
				Object.defineProperty(answer, "url", { value: "https://example.com/final" });
				return answer;
			});
			assert.strictEqual(fetched.url, "https://example.com/final");
		}),
	);

	it.effect("refuses a page that answers with an error status, by its status", () =>
		Effect.gen(function* () {
			for (const status of [404, 500, 302]) {
				const refused = yield* read("https://example.com/missing", async () => page("gone", "text/html", status)).pipe(Effect.flip);
				assert.instanceOf(refused, PageRefused);
				assert.deepStrictEqual({ reason: refused.reason, status: refused.status }, { reason: "status", status });
				assert.strictEqual(refused.message, `The page answered ${status}.`);
			}
		}),
	);

	it.effect("follows redirects, relative ones too, and checks each new address", () =>
		Effect.gen(function* () {
			const fetched = yield* read("http://example.com/start", async (url) => {
				if (url.pathname === "/start") return page(null, undefined, 301, { location: "/next" });
				if (url.pathname === "/next") return page(null, undefined, 307, { location: "https://www.example.org/end" });
				return page("arrived", "text/plain");
			});
			assert.strictEqual(fetched.text, "arrived");
			assert.deepStrictEqual(
				fake.asked.map((asked) => asked.url),
				["http://example.com/start", "http://example.com/next", "https://www.example.org/end"],
			);

			for (const [location, reason] of [
				["http://10.0.0.5/secret", "private"],
				["ftp://example.com/", "scheme"],
				["http://[nope", "invalid"],
			]) {
				const refused = yield* read("https://example.com/", async () => page(null, undefined, 302, { location: location ?? "" })).pipe(Effect.flip);
				assert.instanceOf(refused, PageRefused, location);
				assert.strictEqual(refused.reason, reason, location);
			}
		}),
	);

	it.effect("stops after five redirects", () =>
		Effect.gen(function* () {
			let hop = 0;
			const refused = yield* read("https://example.com/0", async () => page("moved", "text/plain", 302, { location: `/${++hop}` })).pipe(Effect.flip);
			assert.instanceOf(refused, PageRefused);
			assert.strictEqual(refused.reason, "redirects");
			assert.strictEqual(refused.message, "The page redirects too many times.");
			assert.lengthOf(fake.asked, 6);
		}),
	);

	it.effect("reads at most 3 MB, and gives the model at most 20,000 characters", () =>
		Effect.gen(function* () {
			const chunk = new TextEncoder().encode("word ".repeat(200_000));
			let sent = 0;
			const body = new ReadableStream<Uint8Array>({
				pull(controller) {
					sent++;
					controller.enqueue(chunk);
					// More than 3 MB, if it were all read.
					if (sent === 5) controller.close();
				},
			});
			const fetched = yield* read("https://example.com/huge.txt", async () => page(body, "text/plain"));
			assert.isTrue(fetched.truncated);
			assert.lengthOf(fetched.text, 20_000);
			assert.isAtMost(sent, 4);
		}),
	);

	it.effect("fails as unreachable, with undici's error as the cause, when the request fails", () =>
		Effect.gen(function* () {
			const cause = new TypeError("fetch failed");
			const failed = yield* read("https://example.com/", () => Promise.reject(cause)).pipe(Effect.flip);
			assert.instanceOf(failed, PageUnreachable);
			assert.isFalse(failed.timedOut);
			assert.strictEqual(failed.cause, cause);
			assert.strictEqual(failed.message, "The page could not be reached.");
		}),
	);

	it.effect("fails as timed out after 20 seconds, and aborts the request", () =>
		Effect.gen(function* () {
			let aborted = false;
			const fiber = yield* read(
				"https://example.com/slow",
				(_, init) =>
					new Promise((_resolve, reject) => {
						init.signal.addEventListener("abort", () => {
							aborted = true;
							reject(init.signal.reason);
						});
					}),
			).pipe(Effect.flip, Effect.forkChild);
			yield* TestClock.adjust("21 seconds");
			const failed = yield* Fiber.join(fiber);
			assert.instanceOf(failed, PageUnreachable);
			assert.isTrue(failed.timedOut);
			assert.strictEqual(failed.message, "The page took too long to answer.");
			assert.isTrue(aborted);
		}),
	);
});

describe("tidy", () => {
	it("makes runs of spaces one space, and two or more line breaks one empty line", () => {
		assert.strictEqual(tidy("  a \t\f\v b \n c\r\n\r\n\r\nd \n \n e  "), "a b \n c\n\nd\n\ne");
		assert.strictEqual(tidy("\n\n\n"), "");
		assert.strictEqual(tidy("one\ntwo"), "one\ntwo");
	});
});

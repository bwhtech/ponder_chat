/**
 * The bucket for attached files (ObjectStore.ts). aws4fetch signs each request and sends it
 * with the global fetch, which is the fake here: it answers as each test says, and keeps
 * the signed requests. A 5xx is retried by aws4fetch with a random wait, which the tests
 * make zero.
 */
import { afterEach, assert, beforeEach, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { vi } from "vitest";
import * as PonderConfig from "../config.ts";
import * as ObjectStore from "./ObjectStore.ts";

type Sent = { method: string; url: string; headers: Headers; body: string };
let sent: Sent[] = [];
let answer: (request: Request) => Promise<Response> = async () => new Response(null, { status: 200 });

beforeEach(() => {
	sent = [];
	vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
		const request = new Request(input, init);
		sent.push({ method: request.method, url: request.url, headers: request.headers, body: await request.clone().text() });
		return answer(request);
	});
	vi.spyOn(Math, "random").mockReturnValue(0);
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

const bucket = PonderConfig.layerFromEnv({
	PONDER_S3_BUCKET: "ponder-files",
	PONDER_S3_ENDPOINT: "https://account.r2.example.com/",
	PONDER_S3_ACCESS_KEY_ID: "AKIATEST",
	PONDER_S3_SECRET_ACCESS_KEY: "secret",
});
const withBucket = ObjectStore.layer.pipe(Layer.provide(bucket));
const withoutBucket = ObjectStore.layer.pipe(Layer.provide(PonderConfig.layerFromEnv({})));
const store = ObjectStore.ObjectStore;

describe("ObjectStore with a bucket", () => {
	it.effect("puts the bytes at the key's address, signed, with their type", () =>
		Effect.gen(function* () {
			const objects = yield* store;
			assert.isTrue(objects.enabled);
			yield* objects.put("p1/a b/café.txt", new TextEncoder().encode("hello"), "text/plain");
			const [put] = sent;
			assert.strictEqual(put?.method, "PUT");
			assert.strictEqual(put?.url, "https://account.r2.example.com/ponder-files/p1/a%20b/caf%C3%A9.txt");
			assert.strictEqual(put?.headers.get("content-type"), "text/plain");
			assert.match(put?.headers.get("authorization") ?? "", /^AWS4-HMAC-SHA256 Credential=AKIATEST\/\d{8}\/auto\/s3\/aws4_request/);
			assert.strictEqual(put?.body, "hello");
		}).pipe(Effect.provide(withBucket)),
	);

	it.effect("gives an object's bytes, and none for one that is not there", () =>
		Effect.gen(function* () {
			const objects = yield* store;
			answer = async (request) => (request.url.endsWith("/here") ? new Response("bytes", { status: 200 }) : new Response("NoSuchKey", { status: 404 }));
			const found = yield* objects.get("here");
			assert.strictEqual(Option.getOrThrow(found).toString(), "bytes");
			assert.isTrue(Option.isNone(yield* objects.get("gone")));
			assert.deepStrictEqual(
				sent.map((request) => request.method),
				["GET", "GET"],
			);
		}).pipe(Effect.provide(withBucket)),
	);

	it.effect("deletes an object, and takes one that is not there as deleted", () =>
		Effect.gen(function* () {
			const objects = yield* store;
			answer = async () => new Response(null, { status: 204 });
			yield* objects.remove("p1/file");
			answer = async () => new Response("NoSuchKey", { status: 404 });
			yield* objects.remove("p1/missing");
			assert.deepStrictEqual(
				sent.map((request) => `${request.method} ${new URL(request.url).pathname}`),
				["DELETE /ponder-files/p1/file", "DELETE /ponder-files/p1/missing"],
			);
		}).pipe(Effect.provide(withBucket)),
	);

	it.effect("fails with the status, never the bucket's answer, when the bucket refuses", () =>
		Effect.gen(function* () {
			const objects = yield* store;
			answer = async () => new Response("<Error>AccessDenied for p1/secret-name</Error>", { status: 403 });
			const put = yield* objects.put("p1/secret-name", new Uint8Array([1]), "application/octet-stream").pipe(Effect.flip);
			const get = yield* objects.get("p1/secret-name").pipe(Effect.flip);
			const remove = yield* objects.remove("p1/secret-name").pipe(Effect.flip);
			assert.deepStrictEqual(
				[put, get, remove].map((error) => [error.operation, error.status, error.message]),
				[
					["put", 403, "The file could not be stored (403)."],
					["get", 403, "The file could not be read (403)."],
					["delete", 403, "The file could not be deleted (403)."],
				],
			);
			answer = async () => new Response(null, { status: 409 });
			assert.strictEqual((yield* objects.put("k", new Uint8Array([1]), "text/plain").pipe(Effect.flip)).status, 409);
		}).pipe(Effect.provide(withBucket)),
	);

	it.effect("retries a 500 as aws4fetch does, then fails with it", () =>
		Effect.gen(function* () {
			const objects = yield* store;
			answer = async () => new Response("Internal", { status: 500 });
			const failed = yield* objects.get("p1/file").pipe(Effect.flip);
			assert.strictEqual(failed.status, 500);
			assert.lengthOf(sent, 11);
			// It answers after the retries: the get is read once it succeeds.
			let calls = 0;
			answer = async () => (++calls < 3 ? new Response(null, { status: 503 }) : new Response("late", { status: 200 }));
			assert.strictEqual(Option.getOrThrow(yield* objects.get("p1/file")).toString(), "late");
		}).pipe(Effect.provide(withBucket)),
	);

	it.effect("fails with the cause and no status when the bucket can't be reached", () =>
		Effect.gen(function* () {
			const objects = yield* store;
			const down = new TypeError("fetch failed");
			answer = () => Promise.reject(down);
			for (const failed of [
				yield* objects.put("k", new Uint8Array(), "text/plain").pipe(Effect.flip),
				yield* objects.get("k").pipe(Effect.flip),
				yield* objects.remove("k").pipe(Effect.flip),
			]) {
				assert.isUndefined(failed.status);
				assert.strictEqual(failed.cause, down);
			}
			assert.strictEqual(new ObjectStore.ObjectStoreError({ operation: "get" }).message, "The file could not be read.");
		}).pipe(Effect.provide(withBucket)),
	);

	it.effect("fails a get whose body can't be read", () =>
		Effect.gen(function* () {
			const objects = yield* store;
			const broken = new ReadableStream<Uint8Array>({
				pull(controller) {
					controller.error(new Error("connection reset"));
				},
			});
			answer = async () => new Response(broken, { status: 200 });
			const failed = yield* objects.get("k").pipe(Effect.flip);
			assert.strictEqual(failed.operation, "get");
			assert.isUndefined(failed.status);
		}).pipe(Effect.provide(withBucket)),
	);
});

describe("ObjectStore without a bucket", () => {
	it.effect("is off, and a call to it is a bug", () =>
		Effect.gen(function* () {
			const objects = yield* store;
			assert.isFalse(objects.enabled);
			const calls: Effect.Effect<unknown, ObjectStore.ObjectStoreError>[] = [objects.put("k", new Uint8Array(), "text/plain"), objects.get("k"), objects.remove("k")];
			for (const call of calls) {
				const exit = yield* Effect.exit(call);
				assert.isTrue(Exit.isFailure(exit));
				assert.match(String(Exit.isFailure(exit) ? exit.cause : ""), /No bucket is set up \(PONDER_S3_BUCKET\)/);
			}
			assert.lengthOf(sent, 0);
		}).pipe(Effect.provide(withoutBucket)),
	);
});

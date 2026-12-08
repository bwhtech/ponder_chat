/**
 * The app's route table, as Hono matches it: each route, and each middleware before it in
 * the order it runs, such as the admin guards. A change to a path, a method or a guard
 * shows in the pull request as a change to routes.snap.txt, so a reviewer sees it. Hono's
 * own changes to how it reads the routes show there too (its v5 upgrade, PR #139).
 *
 * After a change you mean: npx vitest run server/routes.test.ts -u. In CI a mismatch fails.
 */
import { describe, expect, it } from "@effect/vitest";
import { inspectRoutes } from "hono/dev";
import app from "./app.ts";

describe("the route table", () => {
	it("is the one in routes.snap.txt", async () => {
		const lines = inspectRoutes(app).map(({ method, path, name, isMiddleware }) => `${isMiddleware ? "use" : "   "} ${method.padEnd(7)} ${path}  ${name}`);
		await expect(`${lines.join("\n")}\n`).toMatchFileSnapshot("./routes.snap.txt");
	});
});

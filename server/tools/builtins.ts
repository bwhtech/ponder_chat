import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { writeArtifactTool } from "../artifacts/tool.ts";
import { makeSendEmailTool } from "../email/tool.ts";
import { makeSchedulesPack } from "../schedules/tools.ts";
import { makeWebPack } from "../search/pack.ts";
import { ToolRegistry, type ServerTool, type ToolPack } from "./ToolRegistry.ts";

/**
 * The built-in Tools of the app. A new one goes in this list, and nowhere else on the
 * server. Their order for the model is their own (`order`), not the list's.
 */
const makeBuiltins = Effect.gen(function* () {
	const entries: (ServerTool | ToolPack)[] = [yield* makeWebPack, writeArtifactTool, yield* makeSchedulesPack, yield* makeSendEmailTool];
	return entries;
});

/** Registers them in the registry. One that can't register is a mistake in the code: the server does not start. */
export const layer = Layer.effectDiscard(
	Effect.gen(function* () {
		const registry = yield* ToolRegistry;
		yield* Effect.forEach(yield* makeBuiltins, registry.register);
	}).pipe(Effect.orDie),
);

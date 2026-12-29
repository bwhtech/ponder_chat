import { webToolRegistry } from "./tools/builtins";
import type { ToolDisplay, WebTool } from "./tools/registry";

/** The registered Tool that a message part is a call of. */
export function toolOfPart(part: { type: string }): WebTool | undefined {
	return part.type.startsWith("tool-") ? webToolRegistry.get(part.type.slice("tool-".length)) : undefined;
}

/** How a step stands in a reply (tools/registry.ts). A step of no registered Tool, such as a connector's, is a plain line. */
export const displayOf = (part: { type: string }): ToolDisplay => toolOfPart(part)?.display ?? "folding";

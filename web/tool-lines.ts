/**
 * How the tools that Ponder draws itself (ToolContext.vue) stand in a reply. A plain line
 * folds with the steps around it ("Looked up 3 things"). The others keep their own place:
 * the person reads or answers them. Every other tool is a plain line.
 */
export const FOLDING_TOOLS = ["web_search", "web_fetch", "search_sources", "read_pages", "list_sources"] as const;
export const STANDING_TOOLS = ["run_python", "use_skill", "write_artifact", "show_ui", "offer_web_search", "ask_sources", "create_schedule", "send_email"] as const;
export type DrawnTool = (typeof FOLDING_TOOLS)[number] | (typeof STANDING_TOOLS)[number];

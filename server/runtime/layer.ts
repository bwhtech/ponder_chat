import type * as PgClient from "@effect/sql-pg/PgClient";
import type * as Config from "effect/Config";
import type * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import type * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";
import * as AdminActions from "../admin/AdminActions.ts";
import * as People from "../admin/layer.ts";
import * as Branding from "../branding/Branding.ts";
import * as CompactionStore from "../compaction/store.ts";
import * as Summarizer from "../compaction/summarize.ts";
import * as PonderConfig from "../config.ts";
import * as EmailSettings from "../email/EmailSettings.ts";
import * as Mailer from "../email/Mailer.ts";
import * as Mcp from "../mcp/layer.ts";
import * as McpServer from "../mcp-server/McpServer.ts";
import * as WorkspaceConnectors from "../mcp/WorkspaceConnectors.ts";
import * as Memory from "../memory.ts";
import type * as MemoryStore from "../memory/postgres.ts";
import * as ReplySuggestions from "../reply-suggestions.ts";
import * as ObjectStore from "../files/ObjectStore.ts";
import * as Files from "../files.ts";
import * as InternalControl from "../internal-control.ts";
import * as PdfText from "../pdf-text.ts";
import * as Sandbox from "../python/pyodide.ts";
import * as PythonState from "../python/state.ts";
import * as RunPython from "../python/tool.ts";
import * as SearchBackend from "../search/backend.ts";
import * as Skills from "../skills.ts";
import * as ThreadCache from "../thread-cache.ts";
import * as AutoRouter from "../models/AutoRouter.ts";
import * as Models from "../models/Models.ts";
import * as NetGuard from "../net/NetGuard.ts";
import * as Notify from "../notify/Notify.ts";
import * as OpenRouter from "../openrouter/OpenRouter.ts";
import * as OpenRouterKey from "../openrouter/OpenRouterKey.ts";
import * as Secrets from "../secrets/Secrets.ts";
import * as Settings from "../settings/Settings.ts";
import * as ModelCalls from "../telemetry/ModelCalls.ts";
import * as Runs from "../telemetry/Runs.ts";
import * as Telemetry from "../telemetry/Telemetry.ts";
import * as Rag from "../rag/Rag.ts";
import * as Teams from "../teams/Teams.ts";
import * as ReplyFeedback from "../threads/ReplyFeedback.ts";
import * as Threads from "../threads/Threads.ts";
import * as Builtins from "../tools/builtins.ts";
import * as ToolPolicy from "../tools/ToolPolicy.ts";
import * as ToolRegistry from "../tools/ToolRegistry.ts";
import * as Logger from "../tracing/Logger.ts";
import * as Tracing from "../tracing/Tracing.ts";
import * as ApprovalUses from "../workflow/approval-uses.ts";
import * as ChatModels from "../workflow/model.ts";
import * as Replies from "../workflow/replies.ts";
import * as Schedules from "../schedules/Schedules.ts";
import * as ThreadRuns from "../workflow/runs.ts";
import * as WorkflowRuns from "../workflow/WorkflowRuns.ts";
import * as Dashboards from "../workspaces/dashboards/Dashboards.ts";
import * as Documents from "../workspaces/documents/Documents.ts";
import * as Workspaces from "../workspaces/Workspaces.ts";
import * as Database from "./Database.ts";
import * as Http from "./Http.ts";

/** What an effect run by the runtime (route, runStep, runMain, the boundaries' runPromise) may require. */
export type Services =
	| McpServer.McpServer
	| AdminActions.AdminActions
	| ToolRegistry.ToolRegistry
	| ToolPolicy.ToolPolicy
	| Replies.Replies
	| ChatModels.ChatModels
	| Documents.Documents
	| Schedules.Schedules
	| WorkspaceConnectors.WorkspaceConnectors
	| Dashboards.Dashboards
	| Summarizer.Summarizer
	| RunPython.RunPython
	| SearchBackend.SearchBackend
	| Workspaces.Workspaces
	| Teams.Teams
	| ReplyFeedback.ReplyFeedback
	| ReplySuggestions.ReplySuggestions
	| InternalControl.InternalControl
	| Threads.Threads
	| AutoRouter.AutoRouter
	| ModelCalls.ModelCalls
	| Telemetry.Telemetry
	| Memory.Memory
	| MemoryStore.MemoryStore
	| CompactionStore.CompactionStore
	| Mcp.McpServices
	| Files.Files
	| Sandbox.Sandbox
	| PythonState.PythonState
	| Skills.Skills
	| ThreadCache.ThreadCache
	| People.PeopleServices
	| ThreadRuns.ThreadRuns
	| ApprovalUses.ApprovalUses
	| WorkflowRuns.WorkflowRuns
	| Mailer.Mailer
	| Models.Models
	| OpenRouterKey.OpenRouterKey
	| Runs.Runs
	| EmailSettings.EmailSettings
	| OpenRouter.OpenRouter
	| Secrets.Secrets
	| Settings.Settings
	| Branding.Branding
	| NetGuard.NetGuard
	| ObjectStore.ObjectStore
	| Notify.Notify
	| PdfText.PdfText
	| Rag.Rag
	| PgClient.PgClient
	| SqlClient.SqlClient
	| HttpClient.HttpClient
	| PonderConfig.PonderConfig;

/** How building the layer can fail: a bad config value, or the database client's setup. */
export type Errors = Config.ConfigError | SqlError;

/**
 * The app's layer: every service the server runs on, built once by runtime.ts. A new
 * service goes here, with what it needs provided below it.
 *
 * Tracing and the logger come last, so every layer above, and every effect the runtime
 * runs, logs and traces through them.
 */
export const layer: Layer.Layer<Services, Errors> = McpServer.layer.pipe(
	Layer.provideMerge(Layer.mergeAll(Builtins.layer, AdminActions.layer)),
	Layer.provideMerge(ToolRegistry.live),
	// Every service is below the registry, for the built-in Tools to use.
	Layer.provideMerge(Layer.mergeAll(Replies.layer, ChatModels.layer, Documents.layer, Schedules.layer, WorkspaceConnectors.layer)),
	// Replies reads a Dashboard for a chat turn from one (workflow/replies.ts).
	Layer.provideMerge(Dashboards.layer),
	Layer.provideMerge(
		Layer.mergeAll(Summarizer.layer, RunPython.layer, SearchBackend.layer, Workspaces.layer, Teams.layer, ReplyFeedback.layer, ReplySuggestions.layer, InternalControl.layer),
	),
	Layer.provideMerge(
		Layer.mergeAll(
			Threads.layer,
			AutoRouter.layer,
			ModelCalls.layer,
			Telemetry.layer,
			Memory.layer,
			CompactionStore.layer,
			Mcp.layer,
			Files.layer,
			Sandbox.layer,
			PythonState.layer,
			Skills.layer,
			ThreadCache.layer,
			People.layer,
			ThreadRuns.layer,
			ApprovalUses.layer,
			WorkflowRuns.layer,
		),
	),
	Layer.provideMerge(Mailer.layer),
	Layer.provideMerge(Layer.mergeAll(Models.layer, OpenRouterKey.layer, Runs.layer, EmailSettings.layer)),
	Layer.provideMerge(
		Layer.mergeAll(OpenRouter.layer, Secrets.layer, Settings.layer, ToolPolicy.postgres, Branding.layer, NetGuard.layer, ObjectStore.layer, Notify.layer, PdfText.layer, Rag.layer),
	),
	Layer.provideMerge(Layer.mergeAll(Database.layer, Http.layer)),
	Layer.provideMerge(PonderConfig.layer),
	Layer.provideMerge(Layer.mergeAll(Tracing.layer, Logger.layer)),
);

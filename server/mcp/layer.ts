import type * as PgClient from "@effect/sql-pg/PgClient";
import * as Layer from "effect/Layer";
import type * as PonderConfig from "../config.ts";
import type * as NetGuard from "../net/NetGuard.ts";
import type * as Secrets from "../secrets/Secrets.ts";
import * as ConnectorOAuth from "./ConnectorOAuth.ts";
import * as ConnectorStore from "./ConnectorStore.ts";
import * as Connectors from "./Connectors.ts";
import * as McpClients from "./McpClients.ts";
import * as SharedConnectors from "./SharedConnectors.ts";
import * as SharedConnectorStore from "./SharedConnectorStore.ts";

export type McpServices =
	| Connectors.Connectors
	| SharedConnectors.SharedConnectors
	| McpClients.McpClients
	| McpClients.McpTransport
	| ConnectorOAuth.ConnectorOAuth
	| ConnectorStore.ConnectorStore
	| SharedConnectorStore.SharedConnectorStore;

export type McpRequirements = PgClient.PgClient | Secrets.Secrets | NetGuard.NetGuard | PonderConfig.PonderConfig;

/**
 * Every connector service, for the app's layer (runtime/layer.ts), each with what it needs
 * of the others. Below it the app gives the database, Secrets, NetGuard and the config.
 */
export const layer: Layer.Layer<McpServices, never, McpRequirements> = Layer.mergeAll(Connectors.layer, SharedConnectors.layer).pipe(
	Layer.provideMerge(McpClients.layer),
	Layer.provideMerge(McpClients.transportLayer),
	Layer.provideMerge(ConnectorOAuth.layer),
	Layer.provideMerge(ConnectorStore.layer),
	Layer.provideMerge(SharedConnectorStore.layer),
);

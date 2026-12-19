import * as Layer from "effect/Layer";
import * as FrappeDashboards from "./FrappeDashboards.ts";
import * as FrappeStore from "./FrappeStore.ts";

/** The Frappe dashboard services, for the app's layer (runtime/layer.ts). Below it the app gives the database, Secrets, NetGuard and the config. */
export const layer = FrappeDashboards.layer.pipe(Layer.provideMerge(FrappeStore.layer));

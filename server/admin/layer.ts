import type * as PgClient from "@effect/sql-pg/PgClient";
import * as Layer from "effect/Layer";
import type * as SqlClient from "effect/sql/SqlClient";
import type * as Branding from "../branding/Branding.ts";
import type * as PonderConfig from "../config.ts";
import type * as EmailSettings from "../email/EmailSettings.ts";
import type * as Mailer from "../email/Mailer.ts";
import type * as ObjectStore from "../files/ObjectStore.ts";
import type * as Models from "../models/Models.ts";
import type * as Notify from "../notify/Notify.ts";
import type * as OpenRouterKey from "../openrouter/OpenRouterKey.ts";
import type * as Secrets from "../secrets/Secrets.ts";
import type * as Settings from "../settings/Settings.ts";
import * as AdminAuthEvents from "../auth/AdminAuthEvents.ts";
import * as Auth from "../auth/Auth.ts";
import * as SignInProviders from "../auth/SignInProviders.ts";
import * as Credits from "../credits/Credits.ts";
import * as ExtraCredits from "../credits/ExtraCredits.ts";
import * as RateLimits from "../limits/RateLimits.ts";
import * as Accounts from "../people/Accounts.ts";
import * as Invites from "../people/Invites.ts";
import * as WebBuild from "../web-build.ts";
import * as AdminWorkspaces from "../workspaces/admin.ts";
import * as AdminActions from "./AdminActions.ts";
import * as AdminEvents from "./AdminEvents.ts";
import * as AdminReports from "./AdminReports.ts";

export type PeopleServices =
	| AdminActions.AdminActions
	| Auth.Auth
	| Credits.Credits
	| AdminAuthEvents.AdminAuthEvents
	| AdminReports.AdminReports
	| AdminWorkspaces.AdminWorkspaces
	| ExtraCredits.ExtraCredits
	| Invites.Invites
	| Accounts.Accounts
	| AdminEvents.AdminEvents
	| RateLimits.RateLimits
	| WebBuild.WebBuild
	| SignInProviders.SignInProviders;

export type PeopleRequirements =
	| PgClient.PgClient
	| SqlClient.SqlClient
	| PonderConfig.PonderConfig
	| Secrets.Secrets
	| Settings.Settings
	| EmailSettings.EmailSettings
	| Mailer.Mailer
	| Notify.Notify
	| OpenRouterKey.OpenRouterKey
	| Models.Models
	| ObjectStore.ObjectStore
	| Branding.Branding;

/**
 * People and admin: sign-in (Better Auth, and the providers admins set up), accounts and invites, credits, rate limits, the
 * admin activity log and the admin API's services (with workspaces as admins see them),
 * and the web build for the chat page.
 * Each tier is provided by the ones below it. What they need from the platform (the
 * database, the config, Secrets, Settings, Mailer, Notify, OpenRouterKey, Models, ObjectStore) comes from the
 * app's layer (runtime/layer.ts).
 */
export const layer: Layer.Layer<PeopleServices, never, PeopleRequirements> = AdminActions.layer.pipe(
	Layer.provideMerge(Auth.layer),
	Layer.provideMerge(Layer.mergeAll(Credits.layer, AdminAuthEvents.layer, AdminReports.layer, AdminWorkspaces.layer)),
	Layer.provideMerge(Layer.mergeAll(ExtraCredits.layer, Invites.layer, Accounts.layer, AdminEvents.layer, RateLimits.layer, WebBuild.layer, SignInProviders.layer)),
);

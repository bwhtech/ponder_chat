import type { SignedIn } from "./auth/oauth-types.ts";

/**
 * Sign-in is Better Auth, in auth/Auth.ts. This is the type of the Hono apps behind the
 * session check in app.ts: `c.get("user")` is the signed-in person, and `c.get("sessionId")`
 * the id of their Better Auth session (its row in `sessions`). A Dashboard's embed session
 * holds that id, so signing out ends the frame too (Dashboards.ts, docs/adr/0002).
 */
export type SignedInEnv = { Variables: { user: SignedIn; sessionId: string } };

import app from "./app.ts";
import entry from "./entry.ts";

/**
 * Nitro's server entry (nitro.config.ts): the app with its listen options (entry.ts). The app
 * is in no `routes` of its own: beside an entry on the same route, Nitro would take a 404 from
 * the app as not handled, and answer with its own error page.
 */
export default { ...entry, fetch: app.fetch };

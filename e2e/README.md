# End-to-end tests

These tests use Ponder as a person does: a real browser on Ponder's build, with a real Postgres. A fake OpenRouter answers every model call, so the tests need no API key and spend nothing. CI runs them on every pull request (`.github/workflows/ci.yml`).

## Run the tests

You need Docker and Node 24.

1. Start a Postgres with pgvector. `--tmpfs` keeps its data in memory, which is faster, and nothing stays after you remove it.

   ```bash
   docker run -d --name ponder-e2e-pg --tmpfs /var/lib/postgresql -p 127.0.0.1:55433:5432 \
     -e POSTGRES_USER=ponder -e POSTGRES_PASSWORD=ponder pgvector/pgvector:pg18
   ```

2. Install Chromium for Playwright, once: `npx playwright install chromium`.

3. Build Ponder and run the tests: `npm run e2e`.

   After a change to the tests only, run `npx playwright test`. That skips the build.

Useful options:

| Command | What it does |
| --- | --- |
| `npx playwright test chat` | Runs the files whose name contains "chat". |
| `npx playwright test -g "Stop"` | Runs the tests whose title contains "Stop". |
| `npx playwright test --ui` | Opens Playwright's UI, to watch each step. |
| `npx playwright show-report` | Shows the last report, with a trace for each failed test. |

To use another Postgres, set `E2E_DATABASE_URL`. The database's name must end in `_e2e`, because each run drops it and makes it again.

## What runs

`playwright.config.ts` starts `e2e/start.ts` before the tests. It:

1. Drops the test database and makes it again.
2. Creates the workflow's tables (`npx bootstrap`).
3. Starts the fake OpenRouter (`e2e/fake/server.ts`) on port 3598.
4. Starts the test MCP servers (`e2e/mcp/server.ts`) on ports 3599, 3600, 3603 (`E2E_MCP_OAUTH2_PORT`) and 3604 (`E2E_MCP_NOT_FRAPPE_PORT`), and a stand-in for Microsoft's sign-in (`e2e/microsoft/server.ts`) on port 3601 (`E2E_MICROSOFT_PORT`). Ponder reaches it through `PONDER_MICROSOFT_AUTHORITY`, once a test sets up sign-in with Microsoft (`tests/microsoft-sign-in.spec.ts`).
5. Starts a stand-in for RAG Max (`server/rag/fake-rag-max.ts`) on port 3602 (`E2E_RAG_PORT`), which reads, searches and answers from workspace documents. It reads each PDF by itself in about a second. It fails the first reading of a PDF that holds `RAGMAX-FAIL`, keeps one that holds `RAGMAX-SLOW` Indexing, and finds no answer to a question that holds `RAGMAX-NOT-FOUND`. Its answer cites page 2 of the first ready document (`tests/workspaces-documents.spec.ts`).
6. Starts Ponder's build on port 3597. Ponder sends every OpenRouter call and every email to the fake, through `OPENROUTER_BASE_URL` and `CLOUDFLARE_API_URL`, and its documents to the stand-in for RAG Max, through `RAG_URL` and `RAG_API_KEY`. `MCP_ALLOW_PRIVATE_NETWORKS=1` lets connectors reach the test MCP servers on 127.0.0.1. Dashboards are on: their frames come from `http://embed.localhost:3597` (`PONDER_EMBED_HOST`), and Ponder listens on both loopback addresses (`HOST=::`), because `embed.localhost` resolves to `::1` first.

Tracing is on, and Ponder sends its traces to the fake, at `/v1/traces`. `fake.spans()` reads them (`tests/tracing.spec.ts`). To see the tests' traces in a local Jaeger instead, set `E2E_OTEL_ENDPOINT=http://127.0.0.1:4318` (README, "Tracing"). Then `tracing.spec.ts` fails, because the fake gets no spans.

The durability tests (`tests/durability-*.spec.ts`, helpers in `e2e/durability.ts`) stop a Ponder with SIGKILL and SIGTERM in the middle of a reply, and start it again. One server runs the workflow worker of a database, so each of these files starts its own Ponder, with its own database `ponder_durability_<name>_e2e` on the same Postgres. The first file's server is on port 3596 (`E2E_DURABILITY_PORT`), and the others are on the ports below it. A file's tests run one at a time. The files run side by side.

Python is off, because it needs Deno and Pyodide. To include it, run `npm run sandbox:setup` and set `E2E_PYTHON=1`.

To look at the app as the tests see it, run `npm run e2e:server` and open http://127.0.0.1:3597. Playwright uses that server while it runs, and does not start another one. Sign in with an invited email: the code is in the fake's outbox, at http://127.0.0.1:3598/__fake/emails?to=you@example.com. To invite an email, add it with `npx tsx scripts/invite.ts` and `DATABASE_URL` set to the test database.

## Write a test

Import `test` and `expect` from `e2e/fixtures.ts`. Its fixtures:

| Fixture | What it gives |
| --- | --- |
| `person` | Signs the page in as a new person, with no chats and a full day's credits. |
| `admin` | The same, with the admin role. |
| `fake` | Scripts the fake OpenRouter, and reads what Ponder sent to it, traces included. |
| `db` | Ponder's database, for setup that the app can't do, such as an invite. |

Each test gets a new person, so tests can run in parallel and in any order.

### Script a reply

A message that no script matches gets the reply "You said: <the message>". In a chat in a workspace, the reply also has the first line of the workspace's instructions, as "Workspace “<name>” says: <line>", so a test can see that they reached the model. For another reply, send a script before the message. The fake uses the newest script whose `match` is in the person's latest message, so a test can replace a script by sending another. Make each `match` unique to its test: a script stays in the fake until it stops, and a `match` that is part of another test's message would answer that message too. For example:

```ts
await fake.chat({ match: "planets", steps: [{ text: "| Planet | Moons |\n| --- | --- |\n| Mars | 2 |" }] });
await chat.send(page, "Show me the planets");
await expect(chat.reply(page).locator("table")).toContainText("Mars");
```

Each model call in a turn uses the next step. A reply that calls a tool has two steps: the tool call, then the answer after the tool ran:

```ts
await fake.chat({
	match: "packing list",
	steps: [
		{ toolCalls: [{ name: "write_artifact", input: { id: "packing-list", kind: "document", title: "Packing list", content: "- Sun hat" } }] },
		{ text: "I wrote a packing list." },
	],
});
```

A step can also have:

- `reasoning`: thinking, streamed before the text.
- `delayMs`: the time between streamed pieces. A large value keeps the reply open, such as to test Stop.
- `error`: an HTTP status and a message, in place of a reply.
- `failFirst`: only the first this many calls of the step fail. The calls after them answer. Ponder tries a failed model call again with the same messages, so each attempt is a call of the same step.
- `breakAfter`: a failing call streams this many pieces, then an error chunk, as a provider that fails in the middle of a reply does.
- `cost`: the cost in US dollars that OpenRouter reports. Credits are charged from it.

`fake.search()` sets the results of a web search. `fake.memory()` sets what memory saves from a turn. `e2e/fake/script.ts` describes each script.

### Check what the model was sent

`fake.calls(match)` returns each chat call for the messages that contain `match`: the model, the system prompt, the messages and the tools. For example, to check that an attached file reached the model:

```ts
const [call] = await fake.calls("attachment test");
expect(JSON.stringify(call.messages)).toContain("pear,7");
```

### Test a connector

`e2e/mcp/server.ts` has MCP servers made with the official MCP SDK (`@modelcontextprotocol/sdk`). Each one has the tools `find_order`, which only reads, and `add_note`, which changes something, so Ponder asks before it runs `add_note`.

| Address | Sign-in |
| --- | --- |
| `http://127.0.0.1:3599/open/mcp` | None. |
| `http://127.0.0.1:3599/key/mcp` | The header `Authorization: Bearer shop-key`. |
| `http://127.0.0.1:3600/mcp` | OAuth, with dynamic client registration. Its sign-in page says yes at once. |
| `http://127.0.0.1:3600/scoped/mcp` | The same, but its tokens have the scope `mcp`: the Frappe site below takes them for MCP only. |
| `http://127.0.0.1:3603/mcp` | OAuth, on a second Frappe site. |
| `http://127.0.0.1:3604/mcp` | OAuth, on a server that is not a Frappe site. |

The model calls a connector's tool through `connector_call`, with the tool's name `<slug>__<tool>`. The slug comes from the connector's name. For a connector named "Shop":

```ts
const call = { name: "connector_call", input: { tool: "shop__find_order", input: { order } } };
await fake.chat({ match: order, steps: [{ toolCalls: [call] }, { text: "It shipped." }] });
```

To search first, add a step with `{ name: "connector_search", input: { query: "find order" } }`.

`GET http://127.0.0.1:3599/__mcp/calls?match=<text>` lists the tool calls that the servers ran, with their arguments. All tests share the servers, so put a value that is unique to the test in the arguments, such as an order number, and match on it. `e2e/tests/connectors.spec.ts` has examples.

### Test a Dashboard

The OAuth servers on 3600 and 3603 are also stand-ins for stock Frappe sites (`e2e/mcp/frappe.ts`), for Workspace Dashboards. Each sign-in is a Frappe user of its own (`user1@frappe.test`, `user2@…`), so two people see two users. The site answers `ping`, `frappe.auth.get_logged_user`, `frappe.client.get_value` and `POST /api/method/demo.query`, and draws pages under `/insights/` and `/desk/`, with Frappe's own `X-Frame-Options` and Guest cookies. A page's script checks the cookies as Desk does, calls `demo.query`, changes its route with its "Q4 in APAC" button, and links to another site. `GET /__frappe/requests?since=&path=` lists what reached the site. `e2e/dashboards.ts` adds Connectors and Dashboards through the API, signs a person in to a Connector without its popup, and reads the page in the frame. `tests/workspace-dashboards*.spec.ts` have examples.

CI also runs `server/mcp.check.ts`, which checks what the browser can't reach, such as token refresh and the private-network guard.

### Choose good selectors

- Use roles and labels first: `page.getByRole("button", { name: "New chat" })`.
- For the chat, use the `chat` helpers in `fixtures.ts`, such as `chat.send()`, `chat.reply()` and `chat.idle()`. They use the `data-slot` attributes of frappe-ui-ai-elements.
- Each person's email has the test's title in it, and the account menu shows the email. So use `exact: true` for a button name that can be in a title, such as "Retry".

### Add an OpenRouter call to the fake

If Ponder starts to call another OpenRouter endpoint, add a route for it to `e2e/fake/server.ts`. Get its address with the `url()` of the `OpenRouter` service (`server/openrouter/OpenRouter.ts`), so that the tests can send it to the fake. The fake logs each request that it has no route for.

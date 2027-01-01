# Glossary

The words that Ponder's code, interface and documents use for its parts. Use these words, with these meanings, in code, copy and reviews. Where a word is not the right one, the list says which word to use.

## Workspace

A place for one team's work: instructions, Sources, Connectors, Dashboards, people and the chats that they have in it. Its people have a role: owner, can edit, or can ask. A team can have a role too, and an admin can open a Workspace to everyone in the organisation. Code: `server/workspaces/Workspaces.ts`.

## Source

A document of a Workspace that its chats answer from, such as a PDF. The interface says "Sources", not "Documents". Code: `server/workspaces/documents/`.

## Tool

A built-in capability that Ponder runs inside a reply, such as web search, Artifacts, Schedules, or sending email. Tools live in this repository and have direct access to Ponder's internal modules and presentation. Admins can turn each Tool on or off in Admin settings. Do not use "Tool" alone for an external MCP capability: call that a Connector tool. Code: `server/tools/`, `web/tools/`. Decisions: `docs/adr/0003-builtin-tool-registry-and-workflow-seam.md`.

## Connector

An MCP server that Ponder calls tools on. A personal Connector belongs to one person. A Workspace Connector belongs to a Workspace: its editors add it (a row in `shared_connectors`), and each member signs in to it as themselves (their own row in `mcp_connections`, with `shared_connector_id`). Code: `server/mcp/`.

## MCP Server

This app's own OAuth 2.1 Streamable HTTP endpoint at `/mcp` that exposes organisation-admin tools and SEP-2640 MCP skills to external agents. Do not confuse it with a Connector (an external MCP server that Ponder calls). Code: `server/mcp-server/`, `server/auth/oauth-mcp.ts`.

## Platform Skill

An organisation-wide Markdown instruction file that admins manage in `/admin` or via the `*_platform_skill(s)` MCP tools, loaded inside chats automatically (`use_skill`) or when a person types `$name`. Distinct from SEP-2640 MCP skills served over `/mcp` or discovered from a Connector. Code: `server/skills.ts`.

## Dashboard

A live page of a Frappe site that a Workspace shows next to its chats, such as an Insights dashboard or a Desk report. It uses one OAuth Connector of the Workspace, and each person sees the page as themselves, with their own sign-in to that Connector. A chat from a Dashboard knows which Dashboard it is and which page it shows. Do not call it a page, a web page, a view or a widget. Code: `server/workspaces/dashboards/`, `server/embed/`. Decisions: `docs/adr/0001-per-user-oauth-for-workspace-dashboards.md`, `docs/adr/0002-dedicated-embed-host-for-dashboard-proxy.md`.

## Embed host

The host that Dashboards' frames load from (`PONDER_EMBED_HOST`). It serves nothing but Dashboards, through a proxy to the Frappe site. Without it, there are no Dashboards. Code: `server/embed/`.

## Launch

The step that opens a Dashboard's frame: Ponder checks the person's sign-in with the Frappe site, then gives a URL on the embed host that is good once, for 60 seconds.

## Card

Figures, charts, tables, lists and buttons that a reply draws inside the chat (`show_ui`). A Card is part of a reply. It is not a Dashboard. Docs: `docs/cards.md`.

## Web page

An HTML artifact that a reply writes, which opens in the panel beside the chat. A Web page is part of a reply. It is not a Dashboard.

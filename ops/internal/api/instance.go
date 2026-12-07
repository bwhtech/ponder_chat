package api

import (
	"net/http"

	"github.com/bwhtech/ponder_chat/ops/internal/auth"
)

// DRItem is one entry of the disaster recovery checklist: state a pg_dump
// does not cover (docs/ops-console-plan.md, "Disaster recovery checklist").
type DRItem struct {
	ID       string   `json:"id"`
	Title    string   `json:"title"`
	Detail   string   `json:"detail"`
	Critical bool     `json:"critical"`
	Paths    []string `json:"paths,omitempty"`
	// Snippet is a command or SQL to copy, when the item has one.
	Snippet string `json:"snippet,omitempty"`
}

// RestoreSQL marks restored in-flight replies and queued jobs failed, so a
// restored database does not call OpenRouter again on first boot. Run it
// with ponder-chat stopped, right after pg_restore.
const RestoreSQL = `-- Run with ponder-chat stopped, right after pg_restore into ponder_chat.
begin;
-- Replies that were running when the dump was taken: mark them failed.
update thread_runs set finished_at = now(), failed = true where finished_at is null;
-- Queued workflow jobs: unlock them, then fail them for good.
update graphile_worker._private_jobs set locked_at = null, locked_by = null where locked_at is not null;
select graphile_worker.permanently_fail_jobs(
  array(select id from graphile_worker._private_jobs),
  'cancelled after restore from backup'
);
commit;`

// DRChecklist is served by GET /api/instance.
var DRChecklist = []DRItem{
	{
		ID:       "app-env",
		Title:    "Keep a copy of /etc/ponder-chat/env in the secret vault",
		Critical: true,
		Detail: "It holds BETTER_AUTH_SECRET and PONDER_ENCRYPTION_KEY, which decrypt the OpenRouter key, MCP connector credentials and " +
			"Microsoft sign-in secrets stored in the database. Without them a restored database cannot be used. It also holds " +
			"PONDER_S3_*, RAG_URL, RAG_API_KEY, CLOUDFLARE_* and PONDER_HOSTS. Save it in the team's password manager on provision " +
			"and after every change. Never store it next to the database dumps or under the same age key.",
		Paths: []string{"/etc/ponder-chat/env"},
	},
	{
		ID:       "ops-config",
		Title:    "Keep a copy of the ponder-ops and domain settings",
		Critical: true,
		Detail:   "Save /etc/ponder-ops/config.toml, /srv/ponder-chat/domain and the cloudflare flag in the secret vault with the app env.",
		Paths:    []string{"/etc/ponder-ops/config.toml", "/srv/ponder-chat/domain"},
	},
	{
		ID:    "files-bucket",
		Title: "Turn on versioning for the files bucket (PONDER_S3_BUCKET)",
		Detail: "Chat files are never deleted, so an older dump still finds them. Workspace documents are deleted when removed in " +
			"Ponder Chat: enable bucket versioning with 30-day noncurrent-version expiration so a point-in-time restore can still " +
			"recover recently deleted workspace files.",
	},
	{
		ID:    "rag",
		Title: "Reconcile RAG Max after a restore",
		Detail: "RAG Max (RAG_URL) is backed up by its own host. After a database restore, workspace documents added or deleted " +
			"after the dump time may be out of sync with RAG Max sources.",
	},
	{
		ID:     "disposable",
		Title:  "Jaeger traces and Caddy certificates need no backup",
		Detail: "Jaeger keeps 7 days of traces only, and Caddy gets new Let's Encrypt certificates by itself.",
	},
	{
		ID:       "in-flight-runs",
		Title:    "Stop in-flight replies after a restore",
		Critical: true,
		Detail: "On a new VM: stop ponder-chat, restore Postgres, set the ponder_chat role's password to match DATABASE_URL " +
			"(ALTER ROLE ponder_chat PASSWORD ...), then run this SQL so restored in-flight replies do not call OpenRouter again " +
			"on first boot. Start ponder-chat after it.",
		Snippet: RestoreSQL,
	},
}

func (h *Handler) instance(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"actor":       auth.ActorFromContext(r.Context()),
		"authMode":    h.d.Auth.Mode(),
		"config":      h.d.Config.PublicSummary(),
		"drChecklist": DRChecklist,
		"restoreSql":  RestoreSQL,
	})
}
